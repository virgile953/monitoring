// Package buildinfo carries immutable build metadata for the Go agent.
package buildinfo

// Version is the Go agent's release identifier. It is deliberately distinct
// from the Bun agent version so the control plane can tell the two
// implementations apart. Release builds may override it with:
//
//	go build -ldflags "-X github.com/virgile953/monitoring/apps/agent-go/internal/buildinfo.Version=..."
var Version = "0.4.0-go.1"
