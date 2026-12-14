package shared

import (
	"regexp"
	"testing"
	"time"
)

func TestBackoffBounds(t *testing.T) {
	uuidPattern := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	for attempt := 0; attempt < 25; attempt++ {
		delay := BackoffDelay(attempt, 1000, 60000, 0.3)
		if delay < 250*time.Millisecond || delay > 60*time.Second {
			t.Fatalf("attempt %d delay = %s", attempt, delay)
		}
	}
	if delay := BackoffDelay(-5, 1000, 60000, 0); delay != time.Second {
		t.Fatalf("negative attempt delay = %s", delay)
	}
	if !uuidPattern.MatchString(NewUUID()) {
		t.Fatalf("UUID format invalid: %s", NewUUID())
	}
}

func TestInterfaceClassification(t *testing.T) {
	cases := map[string]string{
		"lo":         ClassLoopback,
		"tailscale0": ClassTailscale,
		"docker0":    ClassDocker,
		"br-abcdef":  ClassDocker,
		"veth123":    ClassDocker,
		"virbr0":     ClassVirtual,
		"wg0":        ClassTunnel,
		"wlp2s0":     ClassWireless,
		"eth0":       ClassEthernet,
		"enp3s0":     ClassEthernet,
		"bond0":      ClassEthernet,
		"weird-dev":  ClassUnknown,
	}
	for name, expected := range cases {
		if actual := ClassifyInterface(name); actual != expected {
			t.Fatalf("%s classified %s, want %s", name, actual, expected)
		}
	}
}

func TestIntervalsAndTruncation(t *testing.T) {
	if value := CollectionInterval(map[string]int{"cpu": 1}, "cpu"); value != IntervalMin {
		t.Fatalf("clamped interval = %d", value)
	}
	if value := CollectionInterval(nil, "cpu"); value != 5000 {
		t.Fatalf("default interval = %d", value)
	}
	if value := HeartbeatInterval(map[string]int{"heartbeat": 1}); value != 5*time.Second {
		t.Fatalf("heartbeat clamp = %s", value)
	}
	if value := SnapshotInterval(map[string]int{"cpu": 5000, "memory": 20000}); value != 5*time.Second {
		t.Fatalf("snapshot interval = %s", value)
	}
	if value := SnapshotInterval(map[string]int{"cpu": 1000, "memory": 5000}); value != 2*time.Second {
		t.Fatalf("snapshot floor = %s", value)
	}
	if value := TruncateBytes("héllo", 2); value != "h" {
		t.Fatalf("truncate = %q", value)
	}
}
