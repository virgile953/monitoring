// Package latency implements the TCP, ICMP and Tailscale probes requested by
// the server's latency plan.
package latency

import (
	"context"
	"math"
	"net"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

var (
	icmpTimePattern = regexp.MustCompile(`(?i)\btime[=<]([\d.]+)\s*ms`)
	lossPattern     = regexp.MustCompile(`(?i)([\d.]+)%\s*packet loss`)
	tsTimePattern   = regexp.MustCompile(`(?i)\bin\s+([\d.]+)\s*ms`)
	viaPattern      = regexp.MustCompile(`(?i)\bvia\s+(\S+)`)
)

// Prober performs latency measurements without blocking the agent's WebSocket
// or heartbeat goroutines.
type Prober struct {
	Now      func() time.Time
	LookPath func(string) (string, error)
}

// New creates a prober using the host clock and PATH.
func New() *Prober {
	return &Prober{Now: time.Now, LookPath: exec.LookPath}
}

func (prober *Prober) nowMillis() int64 {
	if prober.Now == nil {
		return time.Now().UnixMilli()
	}
	return prober.Now().UnixMilli()
}

func (prober *Prober) lookPath(name string) (string, error) {
	if prober.LookPath == nil {
		return exec.LookPath(name)
	}
	return prober.LookPath(name)
}

func baseMeasurement(target protocol.LatencyPlanTarget, observedAt int64) protocol.LatencyMeasurement {
	return protocol.LatencyMeasurement{
		TargetMachineID: target.TargetMachineID,
		Transport:       target.Transport,
		Method:          target.Method,
		Address:         target.Address,
		ObservedAt:      observedAt,
		ProbeCount:      3,
		SuccessCount:    0,
		Reachable:       false,
	}
}

// Measure runs one target's probe and always returns a report, including
// explicit errors for unsupported or unavailable probe methods.
func (prober *Prober) Measure(ctx context.Context, target protocol.LatencyPlanTarget) protocol.LatencyMeasurement {
	base := baseMeasurement(target, prober.nowMillis())
	switch target.Method {
	case "tcp":
		if target.Port == nil {
			base.Error = shared.Ptr("unsupported: TCP port is not configured")
			return base
		}
		return prober.measureTCP(ctx, target, base)
	case "icmp":
		return prober.measureICMP(ctx, target, base)
	case "tailscale":
		return prober.measureTailscale(ctx, target, base)
	default:
		base.Error = shared.Ptr("unsupported: unknown latency method")
		return base
	}
}

func (prober *Prober) measureTCP(ctx context.Context, target protocol.LatencyPlanTarget, base protocol.LatencyMeasurement) protocol.LatencyMeasurement {
	address := net.JoinHostPort(target.Address, strconv.Itoa(*target.Port))
	samples := make([]float64, 0, 3)
	for attempt := 0; attempt < 3; attempt++ {
		dialer := net.Dialer{Timeout: 2 * time.Second}
		start := time.Now()
		connection, err := dialer.DialContext(ctx, "tcp", address)
		if err != nil {
			continue
		}
		samples = append(samples, float64(time.Since(start))/float64(time.Millisecond))
		_ = connection.Close()
	}
	base.ObservedAt = prober.nowMillis()
	base.MinRTTMs = minOf(samples)
	base.AvgRTTMs = averageOf(samples)
	base.MaxRTTMs = maxOf(samples)
	base.JitterMs = JitterOf(samples)
	loss := (float64(3-len(samples)) / 3) * 100
	base.PacketLossPct = &loss
	base.SuccessCount = len(samples)
	base.Reachable = len(samples) > 0
	if len(samples) == 0 {
		base.Error = shared.Ptr("TCP connection failed")
	}
	return base
}

func (prober *Prober) measureICMP(ctx context.Context, target protocol.LatencyPlanTarget, base protocol.LatencyMeasurement) protocol.LatencyMeasurement {
	ping, err := prober.lookPath("ping")
	if err != nil {
		base.Error = shared.Ptr("unsupported: ping executable is unavailable")
		return base
	}
	commandCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	output, _ := exec.CommandContext(commandCtx, ping, "-n", "-c", "3", "-W", "1", target.Address).CombinedOutput()
	text := string(output)
	samples := parseICMPTimes(text)
	loss := 100.0
	if match := lossPattern.FindStringSubmatch(text); match != nil {
		if parsed, err := strconv.ParseFloat(match[1], 64); err == nil {
			loss = parsed
		}
	} else if len(samples) > 0 {
		loss = 0
	}
	if loss < 0 {
		loss = 0
	}
	if loss > 100 {
		loss = 100
	}
	base.ObservedAt = prober.nowMillis()
	base.MinRTTMs = minOf(samples)
	base.AvgRTTMs = averageOf(samples)
	base.MaxRTTMs = maxOf(samples)
	base.JitterMs = JitterOf(samples)
	base.PacketLossPct = &loss
	base.SuccessCount = len(samples)
	base.Reachable = len(samples) > 0
	if len(samples) == 0 {
		errorText := strings.TrimSpace(text)
		if errorText == "" {
			errorText = "ICMP probe failed"
		}
		if len(errorText) > 200 {
			errorText = errorText[:200]
		}
		base.Error = &errorText
	}
	return base
}

func (prober *Prober) measureTailscale(ctx context.Context, target protocol.LatencyPlanTarget, base protocol.LatencyMeasurement) protocol.LatencyMeasurement {
	tailscale, err := prober.lookPath("tailscale")
	if err != nil {
		base.Error = shared.Ptr("unsupported: tailscale CLI is unavailable")
		return base
	}
	commandCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	output, _ := exec.CommandContext(commandCtx, tailscale, "ping", "--c", "3", target.Address).CombinedOutput()
	text := string(output)
	samples := parseTailscaleTimes(text)
	direct, relayed := tailscalePath(text)
	loss := (float64(3-len(samples)) / 3) * 100
	base.ObservedAt = prober.nowMillis()
	base.MinRTTMs = minOf(samples)
	base.AvgRTTMs = averageOf(samples)
	base.MaxRTTMs = maxOf(samples)
	base.JitterMs = JitterOf(samples)
	base.PacketLossPct = &loss
	base.SuccessCount = len(samples)
	base.Reachable = len(samples) > 0
	if len(samples) > 0 {
		base.DirectConnection = &direct
		base.Relayed = &relayed
	}
	if len(samples) == 0 {
		errorText := strings.TrimSpace(text)
		if errorText == "" {
			errorText = "Tailscale probe failed"
		}
		if len(errorText) > 200 {
			errorText = errorText[:200]
		}
		base.Error = &errorText
	}
	return base
}

func parseICMPTimes(output string) []float64 {
	samples := make([]float64, 0, 3)
	for _, match := range icmpTimePattern.FindAllStringSubmatch(output, -1) {
		if value, err := strconv.ParseFloat(match[1], 64); err == nil {
			samples = append(samples, value)
		}
	}
	return samples
}

func parseTailscaleTimes(output string) []float64 {
	samples := make([]float64, 0, 3)
	for _, match := range tsTimePattern.FindAllStringSubmatch(output, -1) {
		if value, err := strconv.ParseFloat(match[1], 64); err == nil {
			samples = append(samples, value)
		}
	}
	return samples
}

func tailscalePath(output string) (direct, relayed bool) {
	for _, match := range viaPattern.FindAllStringSubmatch(output, -1) {
		if strings.HasPrefix(strings.ToUpper(match[1]), "DERP") {
			relayed = true
		} else {
			direct = true
		}
	}
	return direct, relayed
}

// JitterOf is the mean absolute difference between consecutive samples.
func JitterOf(samples []float64) *float64 {
	if len(samples) < 2 {
		return nil
	}
	var total float64
	for index := 1; index < len(samples); index++ {
		total += math.Abs(samples[index] - samples[index-1])
	}
	value := total / float64(len(samples)-1)
	return &value
}

func minOf(samples []float64) *float64 {
	if len(samples) == 0 {
		return nil
	}
	value := samples[0]
	for _, sample := range samples[1:] {
		if sample < value {
			value = sample
		}
	}
	return &value
}

func maxOf(samples []float64) *float64 {
	if len(samples) == 0 {
		return nil
	}
	value := samples[0]
	for _, sample := range samples[1:] {
		if sample > value {
			value = sample
		}
	}
	return &value
}

func averageOf(samples []float64) *float64 {
	if len(samples) == 0 {
		return nil
	}
	var total float64
	for _, sample := range samples {
		total += sample
	}
	value := total / float64(len(samples))
	return &value
}
