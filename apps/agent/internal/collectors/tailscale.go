package collectors

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

type tailscaleStatus struct {
	BackendState string `json:"BackendState"`
	Self         *struct {
		ID           string   `json:"ID"`
		HostName     string   `json:"HostName"`
		DNSName      string   `json:"DNSName"`
		TailscaleIPs []string `json:"TailscaleIPs"`
		Online       *bool    `json:"Online"`
		Relay        string   `json:"Relay"`
		CurAddr      string   `json:"CurAddr"`
	} `json:"Self"`
	Peer map[string]struct {
		Online bool `json:"Online"`
	} `json:"Peer"`
}

// Tailscale reports tailnet identity and peer reachability. Missing or stopped
// Tailscale is an error so the collector is marked unavailable rather than
// healthy with empty values.
func (set *Set) Tailscale(ctx context.Context) (*protocol.TailscaleInfo, error) {
	output, err := commandContext(ctx, 8*time.Second, "tailscale", "status", "--json")
	if err != nil {
		return nil, fmt.Errorf("tailscale status failed: %w", err)
	}
	var status tailscaleStatus
	if err := json.Unmarshal(output, &status); err != nil {
		return nil, fmt.Errorf("tailscale status returned invalid JSON: %w", err)
	}
	if status.Self == nil {
		return nil, fmt.Errorf("tailscale is installed but has no local node")
	}
	self := status.Self
	addresses := self.TailscaleIPs
	if addresses == nil {
		addresses = []string{}
	}
	if len(addresses) > 32 {
		addresses = addresses[:32]
	}
	for index, address := range addresses {
		addresses[index] = shared.TruncateBytes(address, 128)
	}
	dnsName := strings.TrimSuffix(self.DNSName, ".")
	var relayed *bool
	if self.Relay != "" {
		relayed = shared.Ptr(true)
	} else if self.CurAddr != "" {
		relayed = shared.Ptr(false)
	}
	var peersReachable *int
	if len(status.Peer) > 0 {
		count := 0
		for _, peer := range status.Peer {
			if peer.Online {
				count++
			}
		}
		peersReachable = &count
	}
	return &protocol.TailscaleInfo{
		Installed:      true,
		BackendState:   optionalTailscaleString(status.BackendState, 64),
		NodeID:         optionalTailscaleString(self.ID, 128),
		Hostname:       optionalTailscaleString(self.HostName, 255),
		DNSName:        optionalTailscaleString(dnsName, 255),
		Addresses:      addresses,
		Online:         self.Online,
		Relayed:        relayed,
		LatencyMs:      nil,
		PeersReachable: peersReachable,
	}, nil
}

func optionalTailscaleString(value string, max int) *string {
	if value == "" {
		return nil
	}
	truncated := shared.TruncateBytes(value, max)
	return &truncated
}
