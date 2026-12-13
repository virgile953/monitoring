// Package buildinfo carries immutable build metadata for the Go agent.
package buildinfo

// Version is the Go agent's release identifier. It distinguishes this
// implementation from the legacy 0.3.0 TypeScript agent and is embedded in the
// signed release manifest. Release builds may override it with:
//
//	go build -ldflags "-X github.com/virgile953/monitoring/apps/agent-go/internal/buildinfo.Version=..."
var Version = "0.4.0-go.1"
