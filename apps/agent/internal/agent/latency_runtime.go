package agent

import (
	"context"
	"strconv"
	"sync"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

type latencyState struct {
	revision string
	targets  []protocol.LatencyPlanTarget
	due      map[string]int64
	reports  []protocol.LatencyMeasurement
}

func latencyKeyString(target protocol.LatencyPlanTarget) string {
	base := target.TargetMachineID + ":" + target.Method + ":" + target.Address + ":"
	if target.Port != nil {
		base += strconv.Itoa(*target.Port)
	}
	return base
}

func (runtime *Runtime) applyLatencyPlan(targets []protocol.LatencyPlanTarget, revision string) {
	runtime.mu.Lock()
	defer runtime.mu.Unlock()
	if revision == runtime.latency.revision {
		return
	}
	runtime.latency.revision = revision
	if len(targets) > protocol.MaxLatencyTargets {
		targets = targets[:protocol.MaxLatencyTargets]
	}
	runtime.latency.targets = append([]protocol.LatencyPlanTarget(nil), targets...)
	previousDue := runtime.latency.due
	due := make(map[string]int64, len(targets))
	now := runtime.nowMillis()
	for _, target := range targets {
		key := latencyKeyString(target)
		if existing, ok := previousDue[key]; ok {
			due[key] = existing
			continue
		}
		interval := target.IntervalSeconds
		if interval < 30 {
			interval = 30
		}
		offset := target.OffsetSeconds % interval
		due[key] = now + int64(offset)*1000
	}
	runtime.latency.due = due
	runtime.log.Info("latency plan applied", map[string]any{
		"revision": revision, "targets": len(targets),
	})
}

func (runtime *Runtime) runDueLatencyProbes(ctx context.Context, force bool) int {
	runtime.latencyRunMu.Lock()
	defer runtime.latencyRunMu.Unlock()
	now := runtime.nowMillis()
	runtime.mu.Lock()
	targets := make([]protocol.LatencyPlanTarget, 0, len(runtime.latency.targets))
	for _, target := range runtime.latency.targets {
		key := latencyKeyString(target)
		dueAt, ok := runtime.latency.due[key]
		if force || !ok || dueAt <= now {
			targets = append(targets, target)
		}
	}
	limit := 3
	if force {
		limit = 16
	}
	if len(targets) > limit {
		targets = targets[:limit]
	}
	for _, target := range targets {
		interval := target.IntervalSeconds
		if interval < 30 {
			interval = 30
		}
		runtime.latency.due[latencyKeyString(target)] = now + int64(interval)*1000
	}
	runtime.mu.Unlock()
	if len(targets) == 0 {
		return 0
	}
	measurements := make([]protocol.LatencyMeasurement, len(targets))
	var wait sync.WaitGroup
	for index, target := range targets {
		wait.Add(1)
		go func(index int, target protocol.LatencyPlanTarget) {
			defer wait.Done()
			probeCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			defer cancel()
			measurements[index] = runtime.prober.Measure(probeCtx, target)
		}(index, target)
	}
	wait.Wait()
	runtime.mu.Lock()
	runtime.latency.reports = append(runtime.latency.reports, measurements...)
	if len(runtime.latency.reports) > protocol.MaxLatencyMeasurements {
		runtime.latency.reports = runtime.latency.reports[len(runtime.latency.reports)-protocol.MaxLatencyMeasurements:]
	}
	runtime.mu.Unlock()
	runtime.flushLatencyReports()
	return len(measurements)
}

func (runtime *Runtime) flushLatencyReports() {
	runtime.mu.Lock()
	session := runtime.session
	if session == nil || !session.announced.Load() || len(runtime.latency.reports) == 0 {
		runtime.mu.Unlock()
		return
	}
	measurements := append([]protocol.LatencyMeasurement{}, runtime.latency.reports...)
	runtime.latency.reports = runtime.latency.reports[:0]
	runtime.mu.Unlock()
	message := protocol.LatencyReportMessage{
		Type:         "latency_report",
		BootID:       runtime.bootID,
		SessionID:    runtime.sessionID,
		BatchID:      shared.NewUUID(),
		ObservedAt:   runtime.nowMillis(),
		Measurements: measurements,
	}
	if !runtime.sendRaw(message) && !runtime.stopping.Load() {
		runtime.mu.Lock()
		runtime.latency.reports = append(measurements, runtime.latency.reports...)
		if len(runtime.latency.reports) > protocol.MaxLatencyMeasurements {
			runtime.latency.reports = runtime.latency.reports[len(runtime.latency.reports)-protocol.MaxLatencyMeasurements:]
		}
		runtime.mu.Unlock()
	}
}
