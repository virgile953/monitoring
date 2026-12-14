package agent

import (
	"sort"

	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

// mergeServerConfig applies a live server configuration update to a copy of
// the current local configuration. It reports whether anything semantically
// changed and which interval entries were ignored.
//
// Policy:
//   - nil collections are absent and leave the local value untouched;
//   - non-nil collections replace the local value, including empty ones;
//   - non-positive intervals are ignored individually so a malformed entry
//     cannot discard the rest of a valid update;
//   - list ordering is not semantically meaningful for change detection, and
//     an equivalent update keeps the existing list order as well.
func mergeServerConfig(current config.Config, update protocol.CollectorConfig) (config.Config, bool, []string) {
	next := current.Clone()
	changed := false
	var ignored []string
	if update.Intervals != nil {
		for key, value := range update.Intervals {
			if value <= 0 {
				ignored = append(ignored, key)
				continue
			}
			if next.Intervals[key] == value {
				continue
			}
			if next.Intervals == nil {
				next.Intervals = make(map[string]int, len(update.Intervals))
			}
			next.Intervals[key] = value
			changed = true
		}
		sort.Strings(ignored)
	}
	if update.EnabledCollectors != nil && !sameStrings(next.EnabledCollectors, *update.EnabledCollectors) {
		next.EnabledCollectors = copyStrings(*update.EnabledCollectors)
		changed = true
	}
	if update.MonitoredServices != nil && !sameStrings(next.MonitoredServices, *update.MonitoredServices) {
		next.MonitoredServices = copyStrings(*update.MonitoredServices)
		changed = true
	}
	if update.AccountingInterfaces != nil && !sameStrings(next.AccountingInterfaces, *update.AccountingInterfaces) {
		next.AccountingInterfaces = copyStrings(*update.AccountingInterfaces)
		changed = true
	}
	if update.DockerEnabled != nil && next.DockerEnabled != *update.DockerEnabled {
		next.DockerEnabled = *update.DockerEnabled
		changed = true
	}
	if update.UpdatesEnabled != nil && next.UpdatesEnabled != *update.UpdatesEnabled {
		next.UpdatesEnabled = *update.UpdatesEnabled
		changed = true
	}
	return next, changed, ignored
}

// sameStrings compares string lists as multisets: order does not affect
// collector or service behaviour, while duplicate counts are still preserved.
func sameStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	counts := make(map[string]int, len(left))
	for _, value := range left {
		counts[value]++
	}
	for _, value := range right {
		counts[value]--
		if counts[value] < 0 {
			return false
		}
	}
	return true
}

func copyStrings(values []string) []string {
	clone := make([]string, len(values))
	copy(clone, values)
	return clone
}

// applyServerConfig merges a live server configuration update. Only collector
// settings can change; identity, server URL and buffering stay local.
func (runtime *Runtime) applyServerConfig(update protocol.CollectorConfig) {
	current := runtime.cfg.Load()
	next, changed, ignored := mergeServerConfig(*current, update)
	if len(ignored) > 0 {
		runtime.log.Warn("ignored invalid server intervals", map[string]any{"keys": ignored})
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
