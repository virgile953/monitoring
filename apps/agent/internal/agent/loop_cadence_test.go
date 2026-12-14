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

func TestLiveIntervalCadenceChanges(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{protocol.CollectorCPU}
	cfg.Intervals = map[string]int{"cpu": 2000, "heartbeat": 5000, "snapshot": 5000}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx
	ticks := make(chan time.Time, 128)
	runtime.loopProbe = func(name string) func(context.Context) error {
		if name == protocol.CollectorCPU {
			return func(ctx context.Context) error {
				if ctx.Err() != nil {
					return nil
				}
				ticks <- time.Now()
				return nil
			}
		}
		return func(ctx context.Context) error {
			<-ctx.Done()
			return nil
		}
	}
	collect := func(count int, timeout time.Duration) []time.Time {
		t.Helper()
		var collected []time.Time
		deadline := time.After(timeout)
		for len(collected) < count {
			select {
			case tick := <-ticks:
				collected = append(collected, tick)
			case <-deadline:
				t.Fatalf("collected %d of %d ticks", len(collected), count)
			}
		}
		return collected
	}
	drain := func() {
		for {
			select {
			case <-ticks:
			default:
				return
			}
		}
	}
	runtime.startLoops()
	initial := collect(2, 5*time.Second)
	if gap := initial[1].Sub(initial[0]); gap < 1500*time.Millisecond {
		t.Fatalf("2s CPU cadence ran too fast: %s", gap)
	}

	drain()
	runtime.applyServerConfig(protocol.CollectorConfig{Intervals: map[string]int{"cpu": 4000}})
	changed := collect(2, 7*time.Second)
	if gap := changed[1].Sub(changed[0]); gap < 3*time.Second {
		t.Fatalf("CPU collector kept its old cadence: %s", gap)
	}

	drain()
	empty := []string{}
	runtime.applyServerConfig(protocol.CollectorConfig{EnabledCollectors: &empty})
	time.Sleep(2300 * time.Millisecond)
	select {
	case <-ticks:
		t.Fatal("disabled CPU collector kept producing ticks")
	default:
	}
	runtime.Stop("manual")
}

func TestConfigurationChangeWaitsForRunningCollector(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{protocol.CollectorCPU}
	cfg.Intervals = map[string]int{"cpu": 10, "heartbeat": 5000, "snapshot": 5000}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx

	release := make(chan struct{})
	started := make(chan struct{}, 4)
	var mu sync.Mutex
	active := 0
	maxActive := 0
	runtime.loopProbe = func(name string) func(context.Context) error {
		if name != protocol.CollectorCPU {
			return func(ctx context.Context) error {
				<-ctx.Done()
				return nil
			}
		}
		return func(ctx context.Context) error {
			mu.Lock()
			active++
			if active > maxActive {
				maxActive = active
			}
			mu.Unlock()
			select {
			case started <- struct{}{}:
			default:
			}
			<-release
			mu.Lock()
			active--
			mu.Unlock()
			return nil
		}
	}
	runtime.startLoops()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("CPU collector did not start")
	}

	updated := make(chan struct{})
	go func() {
		runtime.applyServerConfig(protocol.CollectorConfig{Intervals: map[string]int{"cpu": 30}})
		close(updated)
	}()
	select {
	case <-updated:
		t.Fatal("configuration update completed while a stateful collector was still running")
	case <-time.After(40 * time.Millisecond):
	}
	close(release)
	select {
	case <-updated:
	case <-time.After(2 * time.Second):
		t.Fatal("configuration update did not finish after the collector returned")
	}
	mu.Lock()
	if maxActive > 1 {
		t.Fatalf("collector instances overlapped: max active %d", maxActive)
	}
	mu.Unlock()
	runtime.Stop("manual")
}

func TestShutdownDuringConfigurationChanges(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{protocol.CollectorCPU, protocol.CollectorMemory}
	cfg.Intervals = map[string]int{"cpu": 5, "memory": 5, "heartbeat": 1000, "snapshot": 1000}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx
	runtime.loopProbe = func(string) func(context.Context) error {
		return func(ctx context.Context) error {
			<-ctx.Done()
			return nil
		}
	}
	runtime.startLoops()
	done := make(chan struct{})
	go func() {
		for index := 0; index < 30; index++ {
			enabled := []string{protocol.CollectorCPU}
			if index%2 == 0 {
				enabled = []string{protocol.CollectorCPU, protocol.CollectorMemory}
			}
			runtime.applyServerConfig(protocol.CollectorConfig{EnabledCollectors: &enabled})
		}
		close(done)
	}()
	time.Sleep(2 * time.Millisecond)
	stopped := make(chan struct{})
	go func() {
		runtime.Stop("manual")
		close(stopped)
	}()
	for _, channel := range []chan struct{}{done, stopped} {
		select {
		case <-channel:
		case <-time.After(5 * time.Second):
			t.Fatal("shutdown or configuration updates did not complete")
		}
	}
	if generation := runtime.loopsGeneration.Load(); generation > 31 {
		t.Fatalf("configuration updates restarted loops after shutdown: generation %d", generation)
	}
}
