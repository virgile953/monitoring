package agent

import (
	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
)

// applyServerConfig merges a live server configuration update. Only collector
// settings can change; identity, server URL and buffering stay local.
func (runtime *Runtime) applyServerConfig(update protocol.CollectorConfig) {
	current := runtime.cfg.Load()
	next := current.Clone()
	changed := false
	if update.Intervals != nil {
		if next.Intervals == nil {
			next.Intervals = make(map[string]int, len(update.Intervals))
		}
		for key, value := range update.Intervals {
			if value <= 0 {
				continue
			}
			next.Intervals[key] = value
			changed = true
		}
	}
	if update.EnabledCollectors != nil {
		next.EnabledCollectors = make([]string, len(*update.EnabledCollectors))
		copy(next.EnabledCollectors, *update.EnabledCollectors)
		changed = true
	}
	if update.MonitoredServices != nil {
		next.MonitoredServices = make([]string, len(*update.MonitoredServices))
		copy(next.MonitoredServices, *update.MonitoredServices)
		changed = true
	}
	if update.AccountingInterfaces != nil {
		next.AccountingInterfaces = make([]string, len(*update.AccountingInterfaces))
		copy(next.AccountingInterfaces, *update.AccountingInterfaces)
		changed = true
	}
	if update.DockerEnabled != nil {
		next.DockerEnabled = *update.DockerEnabled
		changed = true
	}
	if update.UpdatesEnabled != nil {
		next.UpdatesEnabled = *update.UpdatesEnabled
		changed = true
	}
	if !changed {
		return
	}
	runtime.cfg.Store(&next)
	runtime.log.Info("applying server collector configuration", map[string]any{
		"enabledCollectors": next.EnabledCollectors,
	})
	runtime.syncDisabledCollectors()
	runtime.queueCollectorStatus()
	runtime.startLoops()
}
