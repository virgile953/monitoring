package speedtest

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	Iperf3PortMin          = 1
	Iperf3PortMax          = 65535
	Iperf3MinDuration      = 1 * time.Second
	Iperf3MaxDuration      = 60 * time.Second
	Iperf3MinLatencyProbes = 3
	iperf3ProbeTimeout     = 5 * time.Second
	iperf3ErrorLimit       = 320
)

// ErrIperf3Unavailable is reported when the iperf3 executable cannot be found.
var ErrIperf3Unavailable = errors.New("iperf3 executable not found")

// Iperf3Options describes an external iperf3 run against a TCP control port.
type Iperf3Options struct {
	Host          string
	Port          int
	Duration      time.Duration
	LatencyProbes int
	// Binary is an explicit iperf3 path. It is normally empty, which makes the
	// agent resolve iperf3 from PATH. Tests use it to point at a fake binary.
	Binary string
}

type iperf3Report struct {
	Start    float64
	End      float64
	Bytes    int64
	Mbps     float64
	Summary  bool
	Interval bool
}

type iperf3PhaseResult struct {
	Mbps      float64
	Bytes     int64
	Intervals int
	Parsed    bool
}

var iperf3ResultLine = regexp.MustCompile(
	`^\s*\[\s*\d+\]\s+([0-9]+(?:\.[0-9]+)?)\s*-\s*([0-9]+(?:\.[0-9]+)?)\s+sec\s+` +
		`([0-9]+(?:\.[0-9]+)?)\s+([KMGTPE]?Bytes)\s+` +
		`([0-9]+(?:\.[0-9]+)?)\s+([KMGTPE]?bits/sec)`,
)

// ValidateTarget checks an iperf3 host and TCP port before it reaches exec.
func ValidateTarget(host string, port int) error {
	if host == "" || len(host) > 253 {
		return errors.New("iperf3 target hostname is required")
	}
	if host != strings.TrimSpace(host) || strings.ContainsAny(host, " \t\r\n/?#") {
		return fmt.Errorf("invalid iperf3 target hostname %q", host)
	}
	if strings.HasPrefix(host, "-") {
		return fmt.Errorf("invalid iperf3 target hostname %q", host)
	}
	if net.ParseIP(host) == nil {
		for _, label := range strings.Split(host, ".") {
			if label == "" || len(label) > 63 {
				return fmt.Errorf("invalid iperf3 target hostname %q", host)
			}
			if strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
				return fmt.Errorf("invalid iperf3 target hostname %q", host)
			}
			for _, character := range label {
				if (character >= 'a' && character <= 'z') ||
					(character >= 'A' && character <= 'Z') ||
					(character >= '0' && character <= '9') ||
					character == '-' {
					continue
				}
				return fmt.Errorf("invalid iperf3 target hostname %q", host)
			}
		}
	}
	if port < Iperf3PortMin || port > Iperf3PortMax {
		return fmt.Errorf("iperf3 target port must be between %d and %d", Iperf3PortMin, Iperf3PortMax)
	}
	return nil
}

// RunIperf3 measures TCP latency to the server, then runs a reverse (download)
// and a forward (upload) iperf3 test of the requested duration. It streams one
// progress event per iperf3 interval line (~1 s) and returns the final summary.
func RunIperf3(ctx context.Context, options Iperf3Options, emit Emitter) Result {
	started := time.Now()
	result := Result{Status: StatusFailed}
	var emitMu sync.Mutex
	lockedEmit := func(event Event) {
		if emit == nil {
			return
		}
		emitMu.Lock()
		defer emitMu.Unlock()
		event.ElapsedMs = time.Since(started).Milliseconds()
		emit(event)
	}
	fail := func(message string) Result {
		result.Status = statusFromContext(ctx)
		result.Error = message
		result.Elapsed = time.Since(started)
		return result
	}

	if err := ValidateTarget(options.Host, options.Port); err != nil {
		return fail(err.Error())
	}
	duration := options.Duration
	if duration < Iperf3MinDuration || duration > Iperf3MaxDuration {
		return fail(fmt.Sprintf(
			"iperf3 duration must be between %d and %d seconds",
			int(Iperf3MinDuration/time.Second),
			int(Iperf3MaxDuration/time.Second),
		))
	}
	probes := options.LatencyProbes
	if probes < Iperf3MinLatencyProbes {
		probes = Iperf3MinLatencyProbes
	}
	if probes > 10 {
		probes = 10
	}
	binary := strings.TrimSpace(options.Binary)
	if binary == "" {
		found, err := exec.LookPath("iperf3")
		if err != nil {
			result.Error = "iperf3 is not installed on this machine (not found in PATH); install iperf3 (for example: apt install iperf3) to run external server speedtests"
			result.Elapsed = time.Since(started)
			return result
		}
		binary = found
	} else if resolved, err := exec.LookPath(binary); err == nil {
		binary = resolved
	} else {
		result.Error = fmt.Sprintf("iperf3 is not installed on this machine (%s); install iperf3 to run external server speedtests", err)
		result.Elapsed = time.Since(started)
		return result
	}
	target := net.JoinHostPort(options.Host, strconv.Itoa(options.Port))

	// Phase 1: TCP connect latency and jitter.
	var rtts []time.Duration
	var lastProbeError error
	for index := 0; index < probes; index++ {
		if ctx.Err() != nil {
			return fail(contextError(ctx).Error())
		}
		dialer := net.Dialer{Timeout: iperf3ProbeTimeout}
		begin := time.Now()
		connection, err := dialer.DialContext(ctx, "tcp", target)
		if err != nil {
			lastProbeError = err
			if ctx.Err() != nil {
				return fail(contextError(ctx).Error())
			}
			continue
		}
		_ = connection.Close()
		rtts = append(rtts, time.Since(begin))
		latency := milliseconds(averageDuration(rtts))
		jitter := milliseconds(jitterDuration(rtts))
		lockedEmit(Event{
			Phase:     "latency",
			Progress:  0.02 + 0.13*float64(index+1)/float64(probes),
			LatencyMs: latency,
			JitterMs:  jitter,
			Bytes:     0,
		})
	}
	if ctx.Err() != nil {
		return fail(contextError(ctx).Error())
	}
	if len(rtts) == 0 {
		message := fmt.Sprintf("TCP latency to %s failed", target)
		if lastProbeError != nil {
			message += ": " + lastProbeError.Error()
		}
		return fail(message)
	}
	result.LatencyMs = milliseconds(averageDuration(rtts))
	result.JitterMs = milliseconds(jitterDuration(rtts))
	if len(rtts) < probes {
		result.Error = fmt.Sprintf("%d of %d latency probes failed", probes-len(rtts), probes)
	}

	// Phase 2: download (iperf3 reverse mode).
	download, err := runIperf3Phase(
		ctx,
		binary,
		options.Host,
		options.Port,
		duration,
		true,
		"download",
		0.15,
		0.45,
		result.LatencyMs,
		result.JitterMs,
		nil,
		0,
		lockedEmit,
	)
	if err != nil {
		return fail(err.Error())
	}
	downloadMbps := download.Mbps
	result.DownloadMbps = &downloadMbps
	result.Bytes += download.Bytes

	// Phase 3: upload.
	upload, err := runIperf3Phase(
		ctx,
		binary,
		options.Host,
		options.Port,
		duration,
		false,
		"upload",
		0.6,
		0.38,
		result.LatencyMs,
		result.JitterMs,
		result.DownloadMbps,
		download.Bytes,
		lockedEmit,
	)
	if err != nil {
		return fail(err.Error())
	}
	uploadMbps := upload.Mbps
	result.UploadMbps = &uploadMbps
	result.Bytes += upload.Bytes
	result.Status = StatusComplete
	result.Elapsed = time.Since(started)
	return result
}

func runIperf3Phase(
	ctx context.Context,
	binary string,
	host string,
	port int,
	duration time.Duration,
	reverse bool,
	phase string,
	progressBase float64,
	progressSpan float64,
	latencyMs *float64,
	jitterMs *float64,
	downloadMbps *float64,
	priorBytes int64,
	emit func(Event),
) (iperf3PhaseResult, error) {
	args := []string{
		"-c", host,
		"-p", strconv.Itoa(port),
		"-t", strconv.Itoa(int(math.Ceil(duration.Seconds()))),
		"-i", "1",
		"--forceflush",
	}
	if reverse {
		args = append(args, "-R")
	}
	durationSeconds := math.Ceil(duration.Seconds())

	attempt := func(arguments []string) (iperf3PhaseResult, string, error) {
		return iperf3Attempt(
			ctx,
			binary,
			arguments,
			durationSeconds,
			phase,
			progressBase,
			progressSpan,
			latencyMs,
			jitterMs,
			downloadMbps,
			priorBytes,
			emit,
		)
	}
	phaseResult, stderr, err := attempt(args)
	if err == nil {
		return phaseResult, nil
	}
	if ctx.Err() != nil {
		return iperf3PhaseResult{}, contextError(ctx)
	}
	if forceflushUnsupported(stderr) {
		// Old iperf3 builds (before 3.1.3) do not know --forceflush. Retry once
		// without it; output may arrive in chunks but the test still completes.
		fallback := make([]string, 0, len(args))
		for _, argument := range args {
			if argument != "--forceflush" {
				fallback = append(fallback, argument)
			}
		}
		phaseResult, stderr, err = attempt(fallback)
		if err == nil {
			return phaseResult, nil
		}
		if ctx.Err() != nil {
			return iperf3PhaseResult{}, contextError(ctx)
		}
	}
	detail := iperf3ErrorDetail(stderr, err)
	return iperf3PhaseResult{}, fmt.Errorf("iperf3 %s failed: %s", phase, detail)
}

func iperf3Attempt(
	ctx context.Context,
	binary string,
	args []string,
	durationSeconds float64,
	phase string,
	progressBase float64,
	progressSpan float64,
	latencyMs *float64,
	jitterMs *float64,
	downloadMbps *float64,
	priorBytes int64,
	emit func(Event),
) (iperf3PhaseResult, string, error) {
	command := exec.Command(binary, args...) // #nosec G204 -- validated host/port and fixed arguments.
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	command.Env = iperf3Environment()
	stdout, err := command.StdoutPipe()
	if err != nil {
		return iperf3PhaseResult{}, "", fmt.Errorf("iperf3 stdout pipe failed: %w", err)
	}
	stderrPipe, err := command.StderrPipe()
	if err != nil {
		return iperf3PhaseResult{}, "", fmt.Errorf("iperf3 stderr pipe failed: %w", err)
	}
	if err := command.Start(); err != nil {
		return iperf3PhaseResult{}, "", fmt.Errorf("iperf3 could not start: %w", err)
	}

	finished := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			if command.Process != nil {
				// iperf3 does not normally spawn children, but killing the whole
				// process group guarantees cleanup of any helper it started.
				_ = syscall.Kill(-command.Process.Pid, syscall.SIGKILL)
			}
		case <-finished:
		}
	}()

	var waitGroup sync.WaitGroup
	waitGroup.Add(2)
	var stderrBuilder strings.Builder
	var intervalRate float64
	var intervalBytes int64
	var summaryRate float64
	var summaryBytes int64
	var parsed bool
	var intervals int
	var haveSummary bool

	go func() {
		defer waitGroup.Done()
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 64*1024), 1024*1024)
		for scanner.Scan() {
			report, ok := parseIperf3Line(scanner.Text(), durationSeconds)
			if !ok {
				continue
			}
			parsed = true
			if report.Summary {
				summaryRate = report.Mbps
				summaryBytes = report.Bytes
				haveSummary = true
				continue
			}
			intervals++
			intervalRate = report.Mbps
			intervalBytes += report.Bytes
			if emit == nil {
				continue
			}
			current := report.Mbps
			event := Event{
				Phase:        phase,
				Progress:     progressBase + progressSpan*math.Min(1, report.End/durationSeconds),
				CurrentMbps:  &current,
				LatencyMs:    latencyMs,
				JitterMs:     jitterMs,
				DownloadMbps: downloadMbps,
				Bytes:        priorBytes + intervalBytes,
			}
			if phase == "upload" {
				event.UploadMbps = &current
			} else {
				event.DownloadMbps = &current
			}
			emit(event)
		}
	}()
	go func() {
		defer waitGroup.Done()
		scanner := bufio.NewScanner(stderrPipe)
		scanner.Buffer(make([]byte, 64*1024), 1024*1024)
		for scanner.Scan() {
			if stderrBuilder.Len() < iperf3ErrorLimit*4 {
				stderrBuilder.WriteString(scanner.Text())
				stderrBuilder.WriteByte('\n')
			}
		}
	}()

	waitGroup.Wait()
	// The process has exited (or its pipes are closed); stop the cancellation
	// watcher before Wait reaps the PID so it can never signal a recycled group.
	close(finished)
	waitError := command.Wait()

	if ctx.Err() != nil {
		return iperf3PhaseResult{}, stderrBuilder.String(), contextError(ctx)
	}
	if waitError != nil {
		return iperf3PhaseResult{}, stderrBuilder.String(), waitError
	}
	if !parsed {
		return iperf3PhaseResult{}, stderrBuilder.String(), errors.New("could not parse iperf3 output")
	}
	phaseResult := iperf3PhaseResult{
		Mbps:      intervalRate,
		Bytes:     intervalBytes,
		Intervals: intervals,
		Parsed:    true,
	}
	if haveSummary {
		phaseResult.Mbps = summaryRate
		phaseResult.Bytes = summaryBytes
	}
	if emit != nil {
		current := phaseResult.Mbps
		event := Event{
			Phase:        phase,
			Progress:     progressBase + progressSpan,
			CurrentMbps:  &current,
			LatencyMs:    latencyMs,
			JitterMs:     jitterMs,
			DownloadMbps: downloadMbps,
			Bytes:        priorBytes + phaseResult.Bytes,
		}
		if phase == "upload" {
			event.UploadMbps = &current
		} else {
			event.DownloadMbps = &current
		}
		emit(event)
	}
	return phaseResult, stderrBuilder.String(), nil
}

// parseIperf3Line parses an interval or summary line from iperf3's text output.
// Summary lines start at 0 and span the whole requested duration.
func parseIperf3Line(line string, durationSeconds float64) (iperf3Report, bool) {
	match := iperf3ResultLine.FindStringSubmatch(line)
	if match == nil {
		return iperf3Report{}, false
	}
	start, err := strconv.ParseFloat(match[1], 64)
	if err != nil {
		return iperf3Report{}, false
	}
	end, err := strconv.ParseFloat(match[2], 64)
	if err != nil {
		return iperf3Report{}, false
	}
	transfer, err := strconv.ParseFloat(match[3], 64)
	if err != nil {
		return iperf3Report{}, false
	}
	rate, err := strconv.ParseFloat(match[5], 64)
	if err != nil {
		return iperf3Report{}, false
	}
	report := iperf3Report{
		Start: start,
		End:   end,
		Bytes: int64(transfer * byteMultiplier(match[4])),
		Mbps:  rate * rateMultiplier(match[6]),
	}
	report.Summary = start <= 0.001 && end >= durationSeconds-0.25
	report.Interval = !report.Summary && end > start
	return report, true
}

func byteMultiplier(unit string) float64 {
	switch strings.TrimSuffix(unit, "Bytes") {
	case "K":
		return 1024
	case "M":
		return 1024 * 1024
	case "G":
		return 1024 * 1024 * 1024
	case "T":
		return 1024 * 1024 * 1024 * 1024
	case "P":
		return 1024 * 1024 * 1024 * 1024 * 1024
	case "E":
		return 1024 * 1024 * 1024 * 1024 * 1024 * 1024
	default:
		return 1
	}
}

func rateMultiplier(unit string) float64 {
	switch strings.TrimSuffix(unit, "bits/sec") {
	case "K":
		return 1e-3
	case "M":
		return 1
	case "G":
		return 1e3
	case "T":
		return 1e6
	case "P":
		return 1e9
	default:
		return 1e-6
	}
}

func iperf3Environment() []string {
	environment := make([]string, 0, len(os.Environ())+1)
	for _, entry := range os.Environ() {
		if strings.HasPrefix(entry, "LC_ALL=") ||
			strings.HasPrefix(entry, "LC_NUMERIC=") ||
			strings.HasPrefix(entry, "LANG=") {
			continue
		}
		environment = append(environment, entry)
	}
	return append(environment, "LC_ALL=C")
}

func forceflushUnsupported(stderr string) bool {
	lower := strings.ToLower(stderr)
	return strings.Contains(lower, "forceflush") &&
		(strings.Contains(lower, "unrecognized option") ||
			strings.Contains(lower, "unknown option") ||
			strings.Contains(lower, "illegal option") ||
			strings.Contains(lower, "invalid option"))
}

func iperf3ErrorDetail(stderr string, waitError error) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	for index := len(lines) - 1; index >= 0; index-- {
		line := strings.TrimSpace(lines[index])
		if line == "" {
			continue
		}
		if strings.Contains(strings.ToLower(line), "error") {
			return truncateError(line)
		}
	}
	for index := len(lines) - 1; index >= 0; index-- {
		line := strings.TrimSpace(lines[index])
		if line != "" {
			return truncateError(line)
		}
	}
	if waitError != nil {
		return truncateError(waitError.Error())
	}
	return "iperf3 exited with an error"
}

func truncateError(value string) string {
	if len(value) <= iperf3ErrorLimit {
		return value
	}
	return value[:iperf3ErrorLimit] + "…"
}
