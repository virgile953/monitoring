package agent

import (
	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

// localMonitoringPolicy is the single place that decides whether centralized
// monitoring configuration may affect the agent and how local restrictions
// limit an accepted remote overlay. It keeps the original local configuration,
// cache state and effective runtime configuration separate.
type localMonitoringPolicy struct {
	local                 config.Config
	disableRemote         bool
	collectorAllowlist    map[string]bool
	hasCollectorAllowlist bool
	minimumIntervals      map[string]int
}

type monitoringResolution struct {
	effective         config.Config
	effectiveRemote   *protocol.MonitoringConfig
	limitations       []protocol.ConfigLimitation
	status            string
	reasonCode        string
	centralizedActive bool
}

func newLocalMonitoringPolicy(local config.Config) localMonitoringPolicy {
	policy := localMonitoringPolicy{local: local}
	if local.LocalRestrictions == nil {
		return policy
	}
	restrictions := local.LocalRestrictions
	policy.disableRemote = restrictions.DisableRemoteManagement
	if restrictions.AllowedCollectors != nil {
		policy.hasCollectorAllowlist = true
		policy.collectorAllowlist = make(map[string]bool, len(*restrictions.AllowedCollectors))
		for _, key := range *restrictions.AllowedCollectors {
			policy.collectorAllowlist[key] = true
		}
	}
	if restrictions.MinimumIntervalMs != nil {
		policy.minimumIntervals = make(map[string]int, len(restrictions.MinimumIntervalMs))
		for key, value := range restrictions.MinimumIntervalMs {
			policy.minimumIntervals[key] = value
		}
	}
	return policy
}

func (policy localMonitoringPolicy) centralizedPermitted() bool {
	return !policy.disableRemote
}

func (policy localMonitoringPolicy) collectorAllowed(key string) bool {
	// Legacy top-level dockerEnabled/updatesEnabled booleans configure the
	// local-mode baseline and are restored when returning to local ownership.
	// In centralized mode the desired enabledCollectors list governs collector
	// activation; only explicit localRestrictions.allowedCollectors opts out.
	if policy.hasCollectorAllowlist && !policy.collectorAllowlist[key] {
		return false
	}
	return true
}

// resolveLocal restores the original local monitoring configuration without
// touching installation identity or credentials.
func (policy localMonitoringPolicy) resolveLocal() monitoringResolution {
	return monitoringResolution{
		effective:  policy.local.Clone(),
		status:     "applied",
		reasonCode: "applied",
	}
}

// resolve computes the effective runtime configuration for a remote cache
// state under the current local policy. Callers must check centralizedPermitted
// before accepting a managed snapshot; resolve returns a rejected outcome when
// remote management is disabled so no code path can silently apply it.
func (policy localMonitoringPolicy) resolve(state *remoteCacheState) monitoringResolution {
	local := policy.resolveLocal()
	if policy.disableRemote {
		local.status = "rejected"
		local.reasonCode = "blocked_local"
		return local
	}
	if state == nil || state.Inactive || state.Mode == "local" || state.Config == nil {
		return local
	}
	remote := protocol.NormalizeMonitoringConfig(state.Config)
	limitations := make([]protocol.ConfigLimitation, 0)
	enabled := make([]string, 0, len(remote.EnabledCollectors))
	for _, key := range remote.EnabledCollectors {
		if !policy.collectorAllowed(key) {
			limitations = append(limitations, protocol.ConfigLimitation{
				Code:      "collector_blocked_by_local_restriction",
				Collector: key,
			})
			continue
		}
		enabled = append(enabled, key)
	}
	intervals := make(map[string]int, len(remote.Intervals))
	for key, value := range remote.Intervals {
		if minimum, ok := policy.minimumIntervals[key]; ok && minimum > value {
			value = minimum
			limitations = append(limitations, protocol.ConfigLimitation{
				Code:  "interval_raised_to_local_minimum",
				Field: "intervals." + key,
			})
		}
		intervals[key] = value
	}
	effectiveRemoteInput := protocol.MonitoringConfig{
		Intervals:            intervals,
		EnabledCollectors:    enabled,
		MonitoredServices:    copyStringSlice(remote.MonitoredServices),
		AccountingInterfaces: copyStringSlice(remote.AccountingInterfaces),
	}
	effectiveRemote := protocol.NormalizeMonitoringConfig(&effectiveRemoteInput)
	effective := local.effective.Clone()
	if effective.Intervals == nil {
		effective.Intervals = make(map[string]int, len(effectiveRemote.Intervals))
	}
	for key, value := range effectiveRemote.Intervals {
		effective.Intervals[key] = value
	}
	effective.EnabledCollectors = append([]string{}, effectiveRemote.EnabledCollectors...)
	effective.MonitoredServices = append([]string{}, effectiveRemote.MonitoredServices...)
	effective.AccountingInterfaces = append([]string{}, effectiveRemote.AccountingInterfaces...)
	effective.DockerEnabled = containsString(effective.EnabledCollectors, protocol.CollectorDocker)
	effective.UpdatesEnabled = containsString(effective.EnabledCollectors, protocol.CollectorUpdates)
	status := "applied"
	reasonCode := "applied"
	if len(limitations) > 0 {
		status = "limited"
		reasonCode = "local_restriction"
	}
	return monitoringResolution{
		effective:         effective,
		effectiveRemote:   &effectiveRemote,
		limitations:       limitations,
		status:            status,
		reasonCode:        reasonCode,
		centralizedActive: true,
	}
}
