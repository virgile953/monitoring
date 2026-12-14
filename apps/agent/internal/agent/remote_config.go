package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

const remoteConfigCacheFile = "monitoring-config-cache.json"

// remoteCacheState is the last accepted remote monitoring snapshot. It is
// persisted separately from the local agent.json and contains no secrets.
type remoteCacheState struct {
	FormatVersion int                        `json:"formatVersion"`
	MachineID     string                     `json:"machineId"`
	ServerURL     string                     `json:"serverUrl"`
	SchemaVersion int                        `json:"schemaVersion"`
	Mode          string                     `json:"mode"`
	Revision      int64                      `json:"revision"`
	Generation    string                     `json:"generation"`
	Digest        string                     `json:"digest"`
	Config        *protocol.MonitoringConfig `json:"config,omitempty"`
}

const remoteCacheFormatVersion = 1

func remoteCachePath(cfg config.Config) string {
	return filepath.Join(cfg.DataDir, remoteConfigCacheFile)
}

func writeAtomicFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	temporary, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	name := temporary.Name()
	cleanup := func() {
		_ = temporary.Close()
		_ = os.Remove(name)
	}
	if err := temporary.Chmod(0o600); err != nil {
		cleanup()
		return err
	}
	if _, err := temporary.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := temporary.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := temporary.Close(); err != nil {
		_ = os.Remove(name)
		return err
	}
	if err := os.Rename(name, path); err != nil {
		_ = os.Remove(name)
		return err
	}
	_ = os.Chmod(path, 0o600)
	return nil
}

func saveRemoteCache(cfg config.Config, state *remoteCacheState) error {
	if strings.TrimSpace(cfg.DataDir) == "" {
		return errors.New("agent dataDir is empty")
	}
	payload, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	payload = append(payload, '\n')
	return writeAtomicFile(remoteCachePath(cfg), payload)
}

// validateSnapshotShape validates the snapshot metadata and digest. It never
// clamps values: out-of-range intervals and unknown collectors are rejected.
func validateSnapshot(snapshot protocol.MonitoringConfigSnapshot) (normalized *protocol.MonitoringConfig, reason string, err error) {
	if snapshot.Mode != "managed" && snapshot.Mode != "local" {
		return nil, "invalid_snapshot", fmt.Errorf("invalid mode %q", snapshot.Mode)
	}
	if snapshot.SchemaVersion != protocol.MonitoringConfigSchemaVersion {
		return nil, "unsupported_schema_version", fmt.Errorf("unsupported schema version %d", snapshot.SchemaVersion)
	}
	if snapshot.Revision < 0 || (snapshot.Mode == "managed" && snapshot.Revision < 1) {
		return nil, "invalid_snapshot", fmt.Errorf("invalid revision %d", snapshot.Revision)
	}
	if strings.TrimSpace(snapshot.Generation) == "" || len(snapshot.Generation) > 64 {
		return nil, "invalid_snapshot", fmt.Errorf("invalid generation")
	}
	if !protocol.IsLowerHexDigest(snapshot.Digest) {
		return nil, "invalid_digest", fmt.Errorf("invalid digest")
	}
	if snapshot.Mode == "local" {
		if snapshot.Config != nil {
			return nil, "invalid_config", fmt.Errorf("local snapshot must not carry configuration")
		}
		expected, digestErr := protocol.MonitoringDigest("local", nil)
		if digestErr != nil || expected != snapshot.Digest {
			return nil, "invalid_digest", fmt.Errorf("digest does not match local snapshot")
		}
		return nil, "", nil
	}
	if snapshot.Config == nil {
		return nil, "invalid_config", fmt.Errorf("managed snapshot requires configuration")
	}
	raw := *snapshot.Config
	if code, err := protocol.ValidateMonitoringConfig(&raw); err != nil {
		return nil, code, err
	}
	norm := protocol.NormalizeMonitoringConfig(&raw)
	expected, digestErr := protocol.MonitoringDigest("managed", &norm)
	if digestErr != nil || expected != snapshot.Digest {
		return nil, "invalid_digest", fmt.Errorf("digest does not match configuration")
	}
	return &norm, "", nil
}

func buildCacheState(cfg config.Config, snapshot protocol.MonitoringConfigSnapshot, normalized *protocol.MonitoringConfig) *remoteCacheState {
	state := &remoteCacheState{
		FormatVersion: remoteCacheFormatVersion,
		MachineID:     cfg.MachineID,
		ServerURL:     cfg.ServerURL,
		SchemaVersion: snapshot.SchemaVersion,
		Mode:          snapshot.Mode,
		Revision:      snapshot.Revision,
		Generation:    snapshot.Generation,
		Digest:        snapshot.Digest,
	}
	if normalized != nil {
		copy := *normalized
		copy.EnabledCollectors = append([]string{}, normalized.EnabledCollectors...)
		copy.MonitoredServices = append([]string{}, normalized.MonitoredServices...)
		copy.AccountingInterfaces = append([]string{}, normalized.AccountingInterfaces...)
		copy.Intervals = make(map[string]int, len(normalized.Intervals))
		for key, value := range normalized.Intervals {
			copy.Intervals[key] = value
		}
		state.Config = &copy
	}
	return state
}

func validateCacheState(cfg config.Config, state remoteCacheState) error {
	if state.FormatVersion != remoteCacheFormatVersion {
		return fmt.Errorf("unsupported cache format")
	}
	if state.MachineID == "" || state.MachineID != cfg.MachineID {
		return fmt.Errorf("cache is bound to another machine identity")
	}
	if state.ServerURL == "" || state.ServerURL != cfg.ServerURL {
		return fmt.Errorf("cache is bound to another server URL")
	}
	snapshot := protocol.MonitoringConfigSnapshot{
		SchemaVersion: state.SchemaVersion,
		Mode:          state.Mode,
		Revision:      state.Revision,
		Generation:    state.Generation,
		Digest:        state.Digest,
		Config:        state.Config,
	}
	_, _, err := validateSnapshot(snapshot)
	return err
}

func loadRemoteCache(cfg config.Config) (*remoteCacheState, error) {
	path := remoteCachePath(cfg)
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read remote configuration cache: %w", err)
	}
	var state remoteCacheState
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, fmt.Errorf("decode remote configuration cache: %w", err)
	}
	if err := validateCacheState(cfg, state); err != nil {
		return nil, err
	}
	return &state, nil
}

func copyStringSlice(values []string) []string {
	if values == nil {
		return nil
	}
	result := make([]string, len(values))
	copy(result, values)
	return result
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

// effectiveFromRemote resolves the actual runtime configuration from the
// original local configuration plus the accepted remote state. Local
// restrictions always win and are reported as limitations rather than silent
// clamping.
func effectiveFromRemote(local config.Config, state *remoteCacheState) (config.Config, *protocol.MonitoringConfig, []protocol.ConfigLimitation, string) {
	effective := local.Clone()
	if state == nil || state.Mode == "local" || state.Config == nil {
		return effective, nil, nil, "applied"
	}
	remote := protocol.NormalizeMonitoringConfig(state.Config)
	limitations := make([]protocol.ConfigLimitation, 0)
	enabled := make([]string, 0, len(remote.EnabledCollectors))
	allowed := map[string]bool{}
	var allowedSet map[string]bool
	if local.LocalRestrictions != nil && local.LocalRestrictions.AllowedCollectors != nil {
		allowedSet = map[string]bool{}
		for _, key := range *local.LocalRestrictions.AllowedCollectors {
			allowedSet[key] = true
		}
	}
	for _, key := range remote.EnabledCollectors {
		if allowedSet != nil && !allowedSet[key] {
			limitations = append(limitations, protocol.ConfigLimitation{Code: "collector_blocked_by_local_restriction", Collector: key})
			continue
		}
		if key == protocol.CollectorDocker && !local.DockerEnabled {
			limitations = append(limitations, protocol.ConfigLimitation{Code: "collector_blocked_by_local_restriction", Collector: key})
			continue
		}
		if key == protocol.CollectorUpdates && !local.UpdatesEnabled {
			limitations = append(limitations, protocol.ConfigLimitation{Code: "collector_blocked_by_local_restriction", Collector: key})
			continue
		}
		allowed[key] = true
		enabled = append(enabled, key)
	}
	intervals := make(map[string]int, len(remote.Intervals))
	for key, value := range remote.Intervals {
		if local.LocalRestrictions != nil {
			if minimum, ok := local.LocalRestrictions.MinimumIntervalMs[key]; ok && minimum > value {
				value = minimum
				limitations = append(limitations, protocol.ConfigLimitation{Code: "interval_raised_to_local_minimum", Field: "intervals." + key})
			}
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
	if effective.Intervals == nil {
		effective.Intervals = make(map[string]int, len(effectiveRemote.Intervals)+len(local.Intervals))
	}
	for key, value := range local.Intervals {
		if _, exists := effective.Intervals[key]; !exists {
			effective.Intervals[key] = value
		}
	}
	for key, value := range effectiveRemote.Intervals {
		effective.Intervals[key] = value
	}
	effective.EnabledCollectors = append([]string{}, effectiveRemote.EnabledCollectors...)
	effective.MonitoredServices = append([]string{}, effectiveRemote.MonitoredServices...)
	effective.AccountingInterfaces = append([]string{}, effectiveRemote.AccountingInterfaces...)
	effective.DockerEnabled = local.DockerEnabled && containsString(effective.EnabledCollectors, protocol.CollectorDocker)
	effective.UpdatesEnabled = local.UpdatesEnabled && containsString(effective.EnabledCollectors, protocol.CollectorUpdates)
	status := "applied"
	if len(limitations) > 0 {
		status = "limited"
	}
	return effective, &effectiveRemote, limitations, status
}

func monitoringFieldsEqual(left, right config.Config) bool {
	if !reflect.DeepEqual(left.Intervals, right.Intervals) {
		return false
	}
	if !sameStrings(left.EnabledCollectors, right.EnabledCollectors) {
		return false
	}
	if !sameStrings(left.MonitoredServices, right.MonitoredServices) {
		return false
	}
	if !sameStrings(left.AccountingInterfaces, right.AccountingInterfaces) {
		return false
	}
	return left.DockerEnabled == right.DockerEnabled && left.UpdatesEnabled == right.UpdatesEnabled
}

func (runtime *Runtime) localBaseConfig() config.Config {
	runtime.remoteMu.Lock()
	defer runtime.remoteMu.Unlock()
	return runtime.localConfig.Clone()
}

// loadRemoteConfig applies a valid cached remote overlay during startup.
// Corrupt, unbound or invalid caches are ignored safely: the agent starts from
// its local configuration and will re-ack a fresh server snapshot when one is
// delivered.
func (runtime *Runtime) loadRemoteConfigAtStartup() {
	runtime.remoteMu.Lock()
	defer runtime.remoteMu.Unlock()
	local := runtime.cfg.Load().Clone()
	runtime.localConfig = local
	state, err := loadRemoteCache(local)
	if err != nil {
		runtime.log.Warn("ignoring remote monitoring configuration cache", map[string]any{"error": err.Error()})
		return
	}
	if state == nil {
		return
	}
	effective, _, limitations, status := effectiveFromRemote(local, state)
	runtime.remoteState = state
	runtime.cfg.Store(&effective)
	runtime.log.Info("loaded remote monitoring configuration cache", map[string]any{
		"mode": state.Mode, "revision": state.Revision, "generation": state.Generation, "status": status,
	})
	if len(limitations) > 0 {
		runtime.log.Warn("remote monitoring configuration limited by local restrictions", map[string]any{"limitations": limitations})
	}
}

func (runtime *Runtime) supportedCollectors() []string {
	catalog := protocol.SnapshotCatalog()
	keys := make([]string, 0, len(catalog.Collectors))
	for _, entry := range catalog.Collectors {
		keys = append(keys, entry.ID)
	}
	return keys
}

func (runtime *Runtime) activeCollectorKeys() []string {
	cfg := runtime.cfg.Load()
	active := make([]string, 0, len(protocol.CollectorKeys))
	for _, key := range protocol.CollectorKeys {
		if !runtime.isEnabled(key) {
			continue
		}
		if key == protocol.CollectorDocker && !cfg.DockerEnabled {
			continue
		}
		if key == protocol.CollectorUpdates && !cfg.UpdatesEnabled {
			continue
		}
		active = append(active, key)
	}
	return active
}

func (runtime *Runtime) sendConfigApplied(snapshot protocol.MonitoringConfigSnapshot, status, reason string, limitations []protocol.ConfigLimitation, effective *protocol.MonitoringConfig) bool {
	if limitations == nil {
		limitations = []protocol.ConfigLimitation{}
	}
	return runtime.sendWithSeq(func(seq int64) any {
		message := protocol.ConfigAppliedMessage{
			Type:                "config_applied",
			Seq:                 seq,
			BootID:              runtime.bootID,
			SessionID:           runtime.sessionID,
			SchemaVersion:       snapshot.SchemaVersion,
			Revision:            snapshot.Revision,
			Generation:          snapshot.Generation,
			Digest:              snapshot.Digest,
			AppliedAt:           runtime.nowMillis(),
			Status:              status,
			ReasonCode:          reason,
			Limitations:         limitations,
			EffectiveConfig:     effective,
			SupportedCollectors: runtime.supportedCollectors(),
			ActiveCollectors:    runtime.activeCollectorKeys(),
		}
		return message
	})
}

func (runtime *Runtime) rejectSnapshot(snapshot protocol.MonitoringConfigSnapshot, reason string) {
	runtime.sendConfigApplied(snapshot, "rejected", reason, nil, nil)
}

// applyMonitoringSnapshot validates, persists before applying, swaps runtime
// configuration atomically (restarting loops only when monitoring behavior
// changed) and sends a truthful config_applied acknowledgement.
func (runtime *Runtime) applyMonitoringSnapshot(snapshot protocol.MonitoringConfigSnapshot) {
	runtime.remoteMu.Lock()
	defer runtime.remoteMu.Unlock()

	normalized, reason, err := validateSnapshot(snapshot)
	if err != nil {
		runtime.log.Warn("rejected remote monitoring configuration", map[string]any{
			"reason": reason, "revision": snapshot.Revision, "error": err.Error(),
		})
		runtime.sendConfigApplied(snapshot, "rejected", reason, nil, nil)
		return
	}
	local := runtime.localConfig.Clone()
	if local.MachineID == "" {
		local = runtime.cfg.Load().Clone()
	}

	if runtime.remoteState != nil && runtime.remoteState.Generation == snapshot.Generation {
		current := runtime.remoteState
		if snapshot.Revision < current.Revision {
			runtime.sendConfigApplied(snapshot, "rejected", "stale_revision", nil, nil)
			return
		}
		if snapshot.Revision == current.Revision && snapshot.Digest != current.Digest {
			runtime.sendConfigApplied(snapshot, "rejected", "revision_conflict", nil, nil)
			return
		}
		if snapshot.Revision == current.Revision && snapshot.Digest == current.Digest && snapshot.Mode == current.Mode {
			// Duplicate delivery: idempotently recompute the effective view
			// under current local restrictions and re-ack without a restart.
			effectiveCfg, effectiveMonitoring, limitations, status := effectiveFromRemote(local, current)
			if !monitoringFieldsEqual(*runtime.cfg.Load(), effectiveCfg) {
				runtime.cfg.Store(&effectiveCfg)
				runtime.syncDisabledCollectors()
				runtime.queueCollectorStatus()
				runtime.startLoops()
			}
			reasonCode := "applied"
			if status == "limited" {
				reasonCode = "local_restriction"
			}
			runtime.sendConfigApplied(snapshot, status, reasonCode, limitations, effectiveMonitoring)
			return
		}
	}

	if snapshot.Mode == "local" {
		nextState := buildCacheState(local, snapshot, nil)
		if err := saveRemoteCache(local, nextState); err != nil {
			runtime.log.Error("persisting remote monitoring configuration failed", map[string]any{"error": err.Error()})
			runtime.sendConfigApplied(snapshot, "rejected", "persistence_failure", nil, nil)
			return
		}
		effective := local.Clone()
		changed := !monitoringFieldsEqual(*runtime.cfg.Load(), effective)
		runtime.remoteState = nextState
		if changed {
			runtime.cfg.Store(&effective)
			runtime.log.Info("restored local monitoring configuration", map[string]any{"revision": snapshot.Revision})
			runtime.syncDisabledCollectors()
			runtime.queueCollectorStatus()
			runtime.startLoops()
		}
		runtime.sendConfigApplied(snapshot, "applied", "applied", nil, nil)
		return
	}

	if local.LocalRestrictions != nil && local.LocalRestrictions.DisableRemoteManagement {
		runtime.sendConfigApplied(snapshot, "rejected", "blocked_local", nil, nil)
		return
	}
	nextState := buildCacheState(local, snapshot, normalized)
	effective, effectiveMonitoring, limitations, status := effectiveFromRemote(local, nextState)
	if status == "limited" {
		for _, limitation := range limitations {
			if limitation.Code == "collector_blocked_by_local_restriction" {
				// Partial local restrictions are reported as limitations; the
				// remote configuration still applies for the allowed subset.
				_ = limitation
			}
		}
	}
	if err := saveRemoteCache(local, nextState); err != nil {
		runtime.log.Error("persisting remote monitoring configuration failed", map[string]any{"error": err.Error()})
		runtime.sendConfigApplied(snapshot, "rejected", "persistence_failure", nil, nil)
		return
	}
	changed := !monitoringFieldsEqual(*runtime.cfg.Load(), effective)
	runtime.remoteState = nextState
	if changed {
		runtime.cfg.Store(&effective)
		runtime.log.Info("applying remote monitoring configuration", map[string]any{
			"revision": snapshot.Revision, "generation": snapshot.Generation, "status": status,
		})
		runtime.syncDisabledCollectors()
		runtime.queueCollectorStatus()
		runtime.startLoops()
	} else {
		runtime.log.Info("remote monitoring configuration is equivalent; keeping active loops", map[string]any{
			"revision": snapshot.Revision, "generation": snapshot.Generation,
		})
	}
	reasonCode := "applied"
	if status == "limited" {
		reasonCode = "local_restriction"
		runtime.log.Warn("remote monitoring configuration limited by local restrictions", map[string]any{"limitations": limitations})
	}
	runtime.sendConfigApplied(snapshot, status, reasonCode, limitations, effectiveMonitoring)
}

// currentEffectiveMonitoring returns the actual monitoring settings currently
// in effect, used by tests and status inspection.
func (runtime *Runtime) currentEffectiveMonitoring() protocol.MonitoringConfig {
	cfg := runtime.cfg.Load()
	intervals := make(map[string]int, len(cfg.Intervals))
	for key, value := range cfg.Intervals {
		intervals[key] = value
	}
	enabled := copyStringSlice(cfg.EnabledCollectors)
	if enabled == nil {
		enabled = append([]string{}, protocol.CollectorKeys...)
	}
	// Keep catalog order for deterministic comparisons.
	set := map[string]bool{}
	for _, key := range enabled {
		set[key] = true
	}
	ordered := make([]string, 0, len(set))
	for _, key := range protocol.CollectorKeys {
		if set[key] {
			ordered = append(ordered, key)
		}
	}
	input := protocol.MonitoringConfig{
		Intervals:            intervals,
		EnabledCollectors:    ordered,
		MonitoredServices:    append([]string{}, cfg.MonitoredServices...),
		AccountingInterfaces: append([]string{}, cfg.AccountingInterfaces...),
	}
	return protocol.NormalizeMonitoringConfig(&input)
}
