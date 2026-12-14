package agent

import (
	"context"
	"testing"
	"time"

	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/logging"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

// TestLiveIntervalReconfiguration verifies that repeated server configuration
// updates replace the previous collector loops instead of adding new ones. Each
// accepted update increments the loop generation; loops from older generations
// observe the mismatch and exit on their next tick.
func TestLiveIntervalReconfiguration(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx

	runtime.startLoops()
	initial := runtime.loopsGeneration.Load()

	enabled := []string{}
	update := func(value int) {
		runtime.applyServerConfig(protocol.CollectorConfig{
			Intervals:         map[string]int{"cpu": value},
			EnabledCollectors: &enabled,
		})
	}

	update(6000)
	update(7000)
	update(8000)

	final := runtime.loopsGeneration.Load()
	if final != initial+3 {
		t.Fatalf("expected 3 loop generations, got %d (initial %d)", final-initial, initial)
	}
	if got := runtime.Config().Intervals["cpu"]; got != 8000 {
		t.Fatalf("expected live interval 8000, got %d", got)
	}

	// Repeating the same values must be idempotent and must not restart loops.
	runtime.applyServerConfig(protocol.CollectorConfig{
		Intervals:         map[string]int{"cpu": 8000},
		EnabledCollectors: &enabled,
	})
	if got := runtime.loopsGeneration.Load(); got != final {
		t.Fatalf("equivalent update restarted loops: %d -> %d", final, got)
	}

	// A zero interval is not a valid live update and must leave both the
	// configuration and the running loops untouched.
	runtime.applyServerConfig(protocol.CollectorConfig{
		Intervals: map[string]int{"cpu": 0},
	})
	if got := runtime.loopsGeneration.Load(); got != final {
		t.Fatalf("invalid interval restarted loops: %d -> %d", final, got)
	}
	if got := runtime.Config().Intervals["cpu"]; got != 8000 {
		t.Fatalf("invalid interval changed configuration: %d", got)
	}

	cancel()
	time.Sleep(20 * time.Millisecond)
}

// TestLiveConfigurationCollectorSet verifies that the enabled collector list is
// replaced, not merged, and that an empty list disables optional collectors.
func TestLiveConfigurationCollectorSet(t *testing.T) {
	cfg := config.Defaults()
	cfg.EnabledCollectors = []string{"cpu"}
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runtime.rootCtx = ctx

	enabled := []string{"cpu", "memory", "network"}
	runtime.applyServerConfig(protocol.CollectorConfig{EnabledCollectors: &enabled})
	got := runtime.Config().EnabledCollectors
	if len(got) != 3 || got[0] != "cpu" || got[1] != "memory" || got[2] != "network" {
		t.Fatalf("unexpected collector set: %v", got)
	}

	empty := []string{}
	runtime.applyServerConfig(protocol.CollectorConfig{EnabledCollectors: &empty})
	if len(runtime.Config().EnabledCollectors) != 0 {
		t.Fatalf("collector set was not replaced: %v", runtime.Config().EnabledCollectors)
	}

	cancel()
	time.Sleep(20 * time.Millisecond)
}
