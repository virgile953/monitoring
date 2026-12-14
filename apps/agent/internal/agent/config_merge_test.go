package agent

import (
	"testing"

	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

func stringPointer(values ...string) *[]string {
	return &values
}

func boolPointer(value bool) *bool {
	return &value
}

func TestMergeServerConfigSemantics(t *testing.T) {
	current := config.Config{
		Intervals:            map[string]int{"cpu": 5000, "memory": 10000},
		EnabledCollectors:    []string{"cpu", "memory"},
		MonitoredServices:    []string{"ssh.service", "nginx.service"},
		AccountingInterfaces: []string{"eth0"},
		DockerEnabled:        false,
		UpdatesEnabled:       true,
	}

	t.Run("equivalent values do not change anything", func(t *testing.T) {
		next, changed, ignored := mergeServerConfig(current, protocol.CollectorConfig{
			Intervals:            map[string]int{"cpu": 5000, "memory": 10000},
			EnabledCollectors:    stringPointer("memory", "cpu"),
			MonitoredServices:    stringPointer("nginx.service", "ssh.service"),
			AccountingInterfaces: stringPointer("eth0"),
			DockerEnabled:        boolPointer(false),
			UpdatesEnabled:       boolPointer(true),
		})
		if changed {
			t.Fatal("equivalent update reported a change")
		}
		if len(ignored) != 0 {
			t.Fatalf("unexpected ignored keys: %v", ignored)
		}
		if got := next.EnabledCollectors; got[0] != "cpu" || got[1] != "memory" {
			t.Fatalf("equivalent update reordered collectors: %v", got)
		}
	})

	t.Run("absent fields leave local values untouched", func(t *testing.T) {
		next, changed, _ := mergeServerConfig(current, protocol.CollectorConfig{})
		if changed {
			t.Fatal("empty update reported a change")
		}
		if next.DockerEnabled || !next.UpdatesEnabled || len(next.MonitoredServices) != 2 {
			t.Fatalf("empty update altered config: %+v", next)
		}
	})

	t.Run("explicit empty collections replace values", func(t *testing.T) {
		empty := []string{}
		next, changed, _ := mergeServerConfig(current, protocol.CollectorConfig{
			EnabledCollectors: &empty,
			MonitoredServices: &empty,
		})
		if !changed {
			t.Fatal("empty collections were not treated as a change")
		}
		if next.EnabledCollectors == nil || len(next.EnabledCollectors) != 0 {
			t.Fatalf("enabled collectors not replaced with empty: %#v", next.EnabledCollectors)
		}
		if next.MonitoredServices == nil || len(next.MonitoredServices) != 0 {
			t.Fatalf("services not replaced with empty: %#v", next.MonitoredServices)
		}
	})

	t.Run("explicit false differs from absent", func(t *testing.T) {
		next, changed, _ := mergeServerConfig(current, protocol.CollectorConfig{UpdatesEnabled: boolPointer(false)})
		if !changed || next.UpdatesEnabled {
			t.Fatalf("explicit false not applied: changed=%v config=%+v", changed, next)
		}
	})

	t.Run("invalid intervals are ignored individually", func(t *testing.T) {
		next, changed, ignored := mergeServerConfig(current, protocol.CollectorConfig{
			Intervals: map[string]int{"cpu": 0, "memory": 15000, "diskio": -1},
		})
		if !changed {
			t.Fatal("valid interval was discarded with invalid entries")
		}
		if got := next.Intervals["cpu"]; got != 5000 {
			t.Fatalf("invalid update changed cpu interval: %d", got)
		}
		if got := next.Intervals["memory"]; got != 15000 {
			t.Fatalf("valid update did not change memory interval: %d", got)
		}
		if len(ignored) != 2 || ignored[0] != "cpu" || ignored[1] != "diskio" {
			t.Fatalf("unexpected ignored keys: %v", ignored)
		}
	})

	t.Run("only invalid intervals is a rejected update", func(t *testing.T) {
		next, changed, ignored := mergeServerConfig(current, protocol.CollectorConfig{
			Intervals: map[string]int{"cpu": 0},
		})
		if changed {
			t.Fatal("invalid update reported a change")
		}
		if len(ignored) != 1 || ignored[0] != "cpu" {
			t.Fatalf("unexpected ignored keys: %v", ignored)
		}
		if got := next.Intervals["cpu"]; got != 5000 {
			t.Fatalf("rejected update changed cpu interval: %d", got)
		}
	})

	t.Run("duplicate list entries are preserved as a difference", func(t *testing.T) {
		next, changed, _ := mergeServerConfig(current, protocol.CollectorConfig{
			EnabledCollectors: stringPointer("cpu", "cpu", "memory"),
		})
		if !changed {
			t.Fatal("duplicate collector entry was not treated as a change")
		}
		if len(next.EnabledCollectors) != 3 {
			t.Fatalf("duplicate entries not preserved: %v", next.EnabledCollectors)
		}
	})
}

func TestIntAndBoolPointersAreNotAliased(t *testing.T) {
	interval := 9000
	current := config.Config{Intervals: map[string]int{"cpu": 5000}}
	next, changed, _ := mergeServerConfig(current, protocol.CollectorConfig{
		Intervals: map[string]int{"cpu": interval},
	})
	if !changed || next.Intervals["cpu"] != 9000 {
		t.Fatalf("interval not applied: changed=%v value=%d", changed, next.Intervals["cpu"])
	}
	interval = 1000
	if got := next.Intervals["cpu"]; got != 9000 {
		t.Fatalf("merged config aliased caller map: %d", got)
	}
	// The original config must never be mutated.
	if got := current.Intervals["cpu"]; got != 5000 {
		t.Fatalf("source config mutated: %d", got)
	}
}
