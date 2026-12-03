package collectors

import (
	"context"
	"testing"
)

func TestParseSystemctlServices(t *testing.T) {
	output := `ssh.service loaded active running OpenBSD Secure Shell server
● broken.service loaded failed failed A broken unit with spaces
not-a-service.timer loaded active waiting Timer
masked.service masked inactive dead Masked service
`
	services := parseSystemctlServices(output)
	if len(services) != 3 {
		t.Fatalf("services = %+v", services)
	}
	if services[0].Name != "ssh.service" || services[0].Description == nil || *services[0].Description != "OpenBSD Secure Shell server" {
		t.Fatalf("first service wrong: %+v", services[0])
	}
	if services[1].Name != "broken.service" || !services[1].Failed || services[1].Description == nil || *services[1].Description != "A broken unit with spaces" {
		t.Fatalf("failed service wrong: %+v", services[1])
	}
	if services[2].Name != "masked.service" || services[2].ActiveState != "inactive" {
		t.Fatalf("masked service wrong: %+v", services[2])
	}
}

func TestParseAptSimulation(t *testing.T) {
	output := `Reading package lists...
Inst base-files [12.4] (12.5 Ubuntu:24.04/noble-updates [amd64])
Inst libssl3 [3.0.1] (3.0.2 Ubuntu:24.04/noble-security [amd64])
Inst curl [8.0] (8.1 Ubuntu:24.04/noble-updates [amd64])
Conf base-files (12.5 ...)
`
	pending, security := parseAptSimulation(output)
	if pending != 3 || security != 1 {
		t.Fatalf("pending=%d security=%d", pending, security)
	}
}

func TestDockerHelpers(t *testing.T) {
	if health := healthFromStatus("Up 2 hours (healthy)"); health == nil || *health != "healthy" {
		t.Fatalf("healthy = %+v", health)
	}
	if health := healthFromStatus("Up 2 hours (unhealthy)"); health == nil || *health != "unhealthy" {
		t.Fatalf("unhealthy = %+v", health)
	}
	if health := healthFromStatus("Up 2 hours"); health != nil {
		t.Fatalf("health should be null: %+v", health)
	}
	if round2(12.3456) != 12.35 {
		t.Fatalf("round2 = %v", round2(12.3456))
	}
}

func TestDockerSocketUnavailable(t *testing.T) {
	set := &Set{DockerSocket: t.TempDir() + "/missing.sock"}
	if set.DockerAvailable() {
		t.Fatal("missing Docker socket reported available")
	}
	if _, err := set.Containers(context.Background()); err == nil {
		t.Fatal("expected an unavailable Docker socket error")
	}
}
