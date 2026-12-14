package agent

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/logging"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

func TestRunPeriodicTicksAndStops(t *testing.T) {
	runtime := New(config.Defaults(), logging.New("error"))
	runtime.rootCtx = context.Background()
	ctx, cancel := context.WithCancel(context.Background())
	generation := runtime.loopsGeneration.Add(1)
	ticks := make(chan time.Time, 8)
	task := func(context.Context) error {
		ticks <- time.Now()
		return nil
	}
	go runtime.runPeriodic(ctx, generation, "probe", 15*time.Millisecond, false, task)

	var times []time.Time
	deadline := time.After(2 * time.Second)
	for len(times) < 3 {
		select {
		case tick := <-ticks:
			times = append(times, tick)
		case <-deadline:
			t.Fatalf("task ran %d times, want at least 3", len(times))
		}
	}
	for index := 1; index < len(times); index++ {
		if gap := times[index].Sub(times[index-1]); gap < 5*time.Millisecond {
			t.Fatalf("tick gap %s is too short for a 15ms interval", gap)
		}
	}

	cancel()
	time.Sleep(50 * time.Millisecond)
	select {
	case <-ticks:
		t.Fatal("task kept running after cancellation")
	default:
	}
}

func TestRunPeriodicStopsOnGenerationChange(t *testing.T) {
	runtime := New(config.Defaults(), logging.New("error"))
	runtime.rootCtx = context.Background()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	generation := runtime.loopsGeneration.Load()
	ticks := make(chan int, 8)
	task := func(context.Context) error {
		ticks <- 1
		return nil
	}
	go runtime.runPeriodic(ctx, generation, "probe", 10*time.Millisecond, true, task)
	select {
	case <-ticks:
	case <-time.After(time.Second):
		t.Fatal("task did not run")
	}
	runtime.loopsGeneration.Add(1)
	time.Sleep(60 * time.Millisecond)
	select {
	case <-ticks:
		t.Fatal("task with a stale generation kept running")
	default:
	}
}

func TestStartLoopsReplacesCollectorsWithoutAccumulation(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{protocol.CollectorCPU, protocol.CollectorMemory}
	cfg.Intervals = map[string]int{
		"cpu":       10,
		"memory":    10,
		"heartbeat": 1000,
		"snapshot":  1000,
	}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx

	var mu sync.Mutex
	active := map[string]int{}
	starts := map[string]int{}
	runtime.loopProbe = func(name string) func(context.Context) error {
		return func(ctx context.Context) error {
			mu.Lock()
			active[name]++
			starts[name]++
			mu.Unlock()
			<-ctx.Done()
			mu.Lock()
			active[name]--
			mu.Unlock()
			return nil
		}
	}
	snapshot := func() (map[string]int, map[string]int) {
		mu.Lock()
		defer mu.Unlock()
		activeCopy := make(map[string]int, len(active))
		for key, value := range active {
			activeCopy[key] = value
		}
		startsCopy := make(map[string]int, len(starts))
		for key, value := range starts {
			startsCopy[key] = value
		}
		return activeCopy, startsCopy
	}
	waitForCounts := func(name string, activeCount, startCount int) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			currentActive, currentStarts := snapshot()
			if currentActive[name] == activeCount && currentStarts[name] == startCount {
				return
			}
			time.Sleep(2 * time.Millisecond)
		}
		currentActive, currentStarts := snapshot()
		t.Fatalf("%s: active=%d starts=%d, want active=%d starts=%d", name, currentActive[name], currentStarts[name], activeCount, startCount)
	}

	runtime.startLoops()
	waitForCounts(protocol.CollectorCPU, 1, 1)
	waitForCounts(protocol.CollectorMemory, 1, 1)
	generation := runtime.loopsGeneration.Load()

	// An equivalent update is a semantic no-op.
	runtime.applyServerConfig(protocol.CollectorConfig{
		Intervals: map[string]int{"cpu": 10, "memory": 10},
	})
	waitForCounts(protocol.CollectorCPU, 1, 1)
	if got := runtime.loopsGeneration.Load(); got != generation {
		t.Fatalf("equivalent update restarted loops: %d -> %d", generation, got)
	}

	// A real interval change restarts the generation; the old instance must
	// exit before the new one starts.
	runtime.applyServerConfig(protocol.CollectorConfig{
		Intervals: map[string]int{"cpu": 20},
	})
	waitForCounts(protocol.CollectorCPU, 1, 2)
	waitForCounts(protocol.CollectorMemory, 1, 2)

	// Disabling a collector stops its loop and leaves the other one running.
	runtime.applyServerConfig(protocol.CollectorConfig{
		EnabledCollectors: stringPointer(protocol.CollectorCPU),
	})
	waitForCounts(protocol.CollectorCPU, 1, 3)
	waitForCounts(protocol.CollectorMemory, 0, 2)

	// Repeated alternating updates do not accumulate active loops.
	for index := 0; index < 100; index++ {
		enabled := []string{protocol.CollectorCPU}
		if index%2 == 0 {
			enabled = []string{protocol.CollectorCPU, protocol.CollectorMemory}
		}
		runtime.applyServerConfig(protocol.CollectorConfig{EnabledCollectors: &enabled})
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		currentActive, _ := snapshot()
		if currentActive[protocol.CollectorCPU] == 1 && currentActive[protocol.CollectorMemory] == 0 {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	if currentActive, _ := snapshot(); currentActive[protocol.CollectorCPU] != 1 || currentActive[protocol.CollectorMemory] != 0 {
		t.Fatalf("loops accumulated after alternating updates: %v", currentActive)
	}

	runtime.Stop("manual")
	if currentActive, _ := snapshot(); currentActive[protocol.CollectorCPU] != 0 || currentActive[protocol.CollectorMemory] != 0 {
		t.Fatalf("shutdown left active loops: %v", currentActive)
	}
}

func TestStartLoopsDoesNotRunDisabledCollectors(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{protocol.CollectorCPU}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx
	var mu sync.Mutex
	started := map[string]bool{}
	runtime.loopProbe = func(name string) func(context.Context) error {
		return func(ctx context.Context) error {
			mu.Lock()
			started[name] = true
			mu.Unlock()
			<-ctx.Done()
			return nil
		}
	}
	runtime.startLoops()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		_, cpu := started[protocol.CollectorCPU]
		_, memory := started[protocol.CollectorMemory]
		mu.Unlock()
		if cpu && !memory {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	mu.Lock()
	defer mu.Unlock()
	if !started[protocol.CollectorCPU] {
		t.Fatal("enabled CPU collector did not start")
	}
	if started[protocol.CollectorMemory] {
		t.Fatal("disabled memory collector started")
	}
}
