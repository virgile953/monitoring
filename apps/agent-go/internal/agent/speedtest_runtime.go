package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
	"github.com/virgile953/monitoring/apps/agent-go/internal/speedtest"
)

const (
	speedtestMinBytes           = 1 << 20
	speedtestMaxBytes           = 256 << 20
	speedtestMinDurationMs      = 1000
	speedtestMaxDurationMs      = 15000
	speedtestMinDurationSeconds = 3
	speedtestMaxDurationSeconds = 30
	speedtestMinTimeout         = 5000
	speedtestMaxTimeout         = 180000
)

type speedtestPayload struct {
	TestID             string `json:"testId"`
	Mode               string `json:"mode"`
	Target             string `json:"target"`
	TargetHost         string `json:"targetHost"`
	TargetPort         int    `json:"targetPort"`
	DurationSeconds    int    `json:"durationSeconds"`
	LatencyProbes      int    `json:"latencyProbes"`
	TotalTimeoutMs     int64  `json:"totalTimeoutMs"`
	LatencyURL         string `json:"latencyUrl"`
	DownloadURL        string `json:"downloadUrl"`
	UploadURL          string `json:"uploadUrl"`
	DownloadDurationMs int64  `json:"downloadDurationMs"`
	UploadDurationMs   int64  `json:"uploadDurationMs"`
	MaxDownloadBytes   int64  `json:"maxDownloadBytes"`
	MaxUploadBytes     int64  `json:"maxUploadBytes"`
}

func parseSpeedtestPayload(payload map[string]any) (speedtestPayload, error) {
	var parsed speedtestPayload
	encoded, err := json.Marshal(payload)
	if err != nil {
		return parsed, fmt.Errorf("invalid speedtest payload: %w", err)
	}
	decoder := json.NewDecoder(strings.NewReader(string(encoded)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&parsed); err != nil {
		return parsed, fmt.Errorf("invalid speedtest payload: %w", err)
	}
	if len(parsed.TestID) < 8 || len(parsed.TestID) > 128 {
		return parsed, fmt.Errorf("invalid speedtest testId")
	}
	if parsed.Mode == "" {
		// Older server payloads only carried the self-hosted HTTP URLs.
		if parsed.TargetHost != "" || parsed.TargetPort != 0 || parsed.DurationSeconds != 0 {
			parsed.Mode = "iperf3"
		} else {
			parsed.Mode = "http"
		}
	}
	switch parsed.Mode {
	case "iperf3":
		if err := speedtest.ValidateTarget(parsed.TargetHost, parsed.TargetPort); err != nil {
			return parsed, fmt.Errorf("invalid speedtest target: %w", err)
		}
		if parsed.DurationSeconds < speedtestMinDurationSeconds ||
			parsed.DurationSeconds > speedtestMaxDurationSeconds {
			return parsed, fmt.Errorf(
				"speedtest durationSeconds must be between %d and %d",
				speedtestMinDurationSeconds,
				speedtestMaxDurationSeconds,
			)
		}
	case "http":
		for name, value := range map[string]string{
			"latencyUrl":  parsed.LatencyURL,
			"downloadUrl": parsed.DownloadURL,
			"uploadUrl":   parsed.UploadURL,
		} {
			parsedURL, err := url.Parse(value)
			if err != nil || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") || parsedURL.Host == "" {
				return parsed, fmt.Errorf("invalid speedtest %s", name)
			}
		}
		if parsed.DownloadDurationMs < speedtestMinDurationMs ||
			parsed.DownloadDurationMs > speedtestMaxDurationMs {
			return parsed, fmt.Errorf(
				"speedtest downloadDurationMs must be between %d and %d",
				speedtestMinDurationMs,
				speedtestMaxDurationMs,
			)
		}
		if parsed.UploadDurationMs < speedtestMinDurationMs ||
			parsed.UploadDurationMs > speedtestMaxDurationMs {
			return parsed, fmt.Errorf(
				"speedtest uploadDurationMs must be between %d and %d",
				speedtestMinDurationMs,
				speedtestMaxDurationMs,
			)
		}
		if parsed.MaxDownloadBytes < speedtestMinBytes || parsed.MaxDownloadBytes > speedtestMaxBytes {
			return parsed, fmt.Errorf(
				"speedtest maxDownloadBytes must be between %d and %d",
				speedtestMinBytes,
				speedtestMaxBytes,
			)
		}
		if parsed.MaxUploadBytes < speedtestMinBytes || parsed.MaxUploadBytes > speedtestMaxBytes {
			return parsed, fmt.Errorf(
				"speedtest maxUploadBytes must be between %d and %d",
				speedtestMinBytes,
				speedtestMaxBytes,
			)
		}
	default:
		return parsed, fmt.Errorf("speedtest mode must be iperf3 or http")
	}
	if parsed.LatencyProbes < 3 || parsed.LatencyProbes > 10 {
		return parsed, fmt.Errorf("speedtest latencyProbes must be between 3 and 10")
	}
	if parsed.TotalTimeoutMs < speedtestMinTimeout || parsed.TotalTimeoutMs > speedtestMaxTimeout {
		return parsed, fmt.Errorf(
			"speedtest totalTimeoutMs must be between %d and %d",
			speedtestMinTimeout,
			speedtestMaxTimeout,
		)
	}
	if len(parsed.Target) > 320 {
		return parsed, fmt.Errorf("speedtest target is too long")
	}
	return parsed, nil
}

func (runtime *Runtime) runSpeedtestCommand(ctx context.Context, command protocol.AgentCommand) (map[string]any, error) {
	payload, err := parseSpeedtestPayload(command.Payload)
	if err != nil {
		return nil, err
	}
	timeout := time.Duration(payload.TotalTimeoutMs) * time.Millisecond
	if remaining := time.Duration(command.Deadline-runtime.nowMillis()) * time.Millisecond; remaining > 0 && remaining < timeout {
		timeout = remaining
	}
	if timeout < time.Second {
		return nil, fmt.Errorf("speedtest deadline is too short")
	}

	runtime.speedtestMu.Lock()
	if runtime.speedtestID != "" {
		runtime.speedtestMu.Unlock()
		return nil, fmt.Errorf("a speedtest is already running")
	}
	testCtx, cancel := context.WithCancelCause(ctx)
	runtime.speedtestID = payload.TestID
	runtime.speedtestStop = cancel
	runtime.speedtestMu.Unlock()

	timeoutCtx, timeoutCancel := context.WithTimeoutCause(testCtx, timeout, speedtest.ErrTimeout)
	defer timeoutCancel()
	defer func() {
		cancel(nil)
		runtime.speedtestMu.Lock()
		if runtime.speedtestID == payload.TestID {
			runtime.speedtestID = ""
			runtime.speedtestStop = nil
		}
		runtime.speedtestMu.Unlock()
	}()

	emit := func(event speedtest.Event) {
		progress := event.Progress
		if progress < 0 {
			progress = 0
		}
		if progress > 1 {
			progress = 1
		}
		runtime.sendRaw(protocol.SpeedtestProgressMessage{
			Type:         "speedtest_progress",
			BootID:       runtime.bootID,
			SessionID:    runtime.sessionID,
			TestID:       payload.TestID,
			ObservedAt:   runtime.nowMillis(),
			Phase:        event.Phase,
			Progress:     progress,
			CurrentMbps:  event.CurrentMbps,
			LatencyMs:    event.LatencyMs,
			JitterMs:     event.JitterMs,
			DownloadMbps: event.DownloadMbps,
			UploadMbps:   event.UploadMbps,
			Bytes:        event.Bytes,
			ElapsedMs:    event.ElapsedMs,
			Error:        nil,
		})
	}

	var result speedtest.Result
	if payload.Mode == "iperf3" {
		result = speedtest.RunIperf3(timeoutCtx, speedtest.Iperf3Options{
			Host:          payload.TargetHost,
			Port:          payload.TargetPort,
			Duration:      time.Duration(payload.DurationSeconds) * time.Second,
			LatencyProbes: payload.LatencyProbes,
			Binary:        runtime.iperf3Path,
		}, emit)
	} else {
		result = speedtest.Run(timeoutCtx, speedtest.Options{
			LatencyURL:       payload.LatencyURL,
			DownloadURL:      payload.DownloadURL,
			UploadURL:        payload.UploadURL,
			LatencyProbes:    payload.LatencyProbes,
			DownloadDuration: time.Duration(payload.DownloadDurationMs) * time.Millisecond,
			UploadDuration:   time.Duration(payload.UploadDurationMs) * time.Millisecond,
			MaxDownloadBytes: payload.MaxDownloadBytes,
			MaxUploadBytes:   payload.MaxUploadBytes,
			InsecureTLS:      runtime.cfg.Load().AllowInsecureTLS,
		}, emit)
	}
	var errorPointer *string
	if result.Error != "" {
		value := shared.TruncateBytes(result.Error, 500)
		errorPointer = &value
	}
	terminal := protocol.SpeedtestProgressMessage{
		Type:         "speedtest_progress",
		BootID:       runtime.bootID,
		SessionID:    runtime.sessionID,
		TestID:       payload.TestID,
		ObservedAt:   runtime.nowMillis(),
		Phase:        result.Status,
		Progress:     1,
		CurrentMbps:  nil,
		LatencyMs:    result.LatencyMs,
		JitterMs:     result.JitterMs,
		DownloadMbps: result.DownloadMbps,
		UploadMbps:   result.UploadMbps,
		Bytes:        result.Bytes,
		ElapsedMs:    result.Elapsed.Milliseconds(),
		Error:        errorPointer,
	}
	runtime.sendRaw(terminal)

	summary := map[string]any{
		"testId":          payload.TestID,
		"mode":            payload.Mode,
		"status":          result.Status,
		"latencyMs":       result.LatencyMs,
		"jitterMs":        result.JitterMs,
		"downloadMbps":    result.DownloadMbps,
		"uploadMbps":      result.UploadMbps,
		"bytes":           result.Bytes,
		"elapsedMs":       result.Elapsed.Milliseconds(),
		"target":          payload.Target,
		"targetHost":      payload.TargetHost,
		"targetPort":      payload.TargetPort,
		"durationSeconds": payload.DurationSeconds,
	}
	if result.Status != speedtest.StatusComplete {
		message := result.Error
		if message == "" {
			message = "Speedtest did not complete"
		}
		return summary, fmt.Errorf("%s", message)
	}
	if result.Error != "" {
		summary["warning"] = result.Error
	}
	return summary, nil
}

func (runtime *Runtime) cancelSpeedtest(testID string) bool {
	runtime.speedtestMu.Lock()
	matched := runtime.speedtestID == testID && runtime.speedtestStop != nil
	cancel := runtime.speedtestStop
	if matched {
		runtime.speedtestID = ""
		runtime.speedtestStop = nil
	}
	runtime.speedtestMu.Unlock()
	if !matched || cancel == nil {
		return false
	}
	cancel(speedtest.ErrCanceled)
	return true
}
