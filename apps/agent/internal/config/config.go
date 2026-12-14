// Package config loads, validates and atomically persists the agent
// configuration. It is wire-compatible with the Bun agent's agent.json.
package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/virgile953/monitoring/apps/agent/internal/protocol"
)

const DefaultPath = "/etc/monitoring-agent/agent.json"

// LocalRestrictions are local administrative constraints that always win over
// centrally managed monitoring settings. They live only in the local config
// file and are never accepted from the server.
type LocalRestrictions struct {
	AllowedCollectors       *[]string      `json:"allowedCollectors,omitempty"`
	MinimumIntervalMs       map[string]int `json:"minimumIntervalMs,omitempty"`
	DisableRemoteManagement bool           `json:"disableRemoteManagement,omitempty"`
}

// Config is the persisted agent configuration. Field names and JSON keys match
// the retired TypeScript agent, so existing agent.json files keep working.
type Config struct {
	ServerURL            string             `json:"serverUrl"`
	MachineID            string             `json:"machineId,omitempty"`
	Credential           string             `json:"credential,omitempty"`
	EnrollmentToken      string             `json:"enrollmentToken,omitempty"`
	DataDir              string             `json:"dataDir"`
	Intervals            map[string]int     `json:"intervals,omitempty"`
	EnabledCollectors    []string           `json:"enabledCollectors,omitempty"`
	MonitoredServices    []string           `json:"monitoredServices,omitempty"`
	AccountingInterfaces []string           `json:"accountingInterfaces,omitempty"`
	DockerEnabled        bool               `json:"dockerEnabled"`
	UpdatesEnabled       bool               `json:"updatesEnabled"`
	AllowInsecureTLS     bool               `json:"allowInsecureTls"`
	BufferLimit          int                `json:"bufferLimit"`
	LogLevel             string             `json:"logLevel"`
	LocalRestrictions    *LocalRestrictions `json:"localRestrictions,omitempty"`
}

// Defaults returns the configuration defaults applied by the Bun agent.
func Defaults() Config {
	return Config{
		DataDir:        "/var/lib/monitoring-agent",
		DockerEnabled:  true,
		UpdatesEnabled: true,
		BufferLimit:    720,
		LogLevel:       "info",
	}
}

// PathFromArgs resolves --config PATH, --config=PATH, AGENT_CONFIG, then the
// default path. The path is made absolute.
func PathFromArgs(args []string) (string, error) {
	for index := 0; index < len(args); index++ {
		arg := args[index]
		var value string
		switch {
		case arg == "--config" || arg == "-config":
			if index+1 >= len(args) {
				return "", fmt.Errorf("%s requires a path", arg)
			}
			value = args[index+1]
			index++
		case strings.HasPrefix(arg, "--config="):
			value = strings.TrimPrefix(arg, "--config=")
		case strings.HasPrefix(arg, "-config="):
			value = strings.TrimPrefix(arg, "-config=")
		default:
			continue
		}
		if strings.TrimSpace(value) == "" {
			return "", fmt.Errorf("agent configuration path is empty")
		}
		return filepath.Abs(value)
	}
	if value := os.Getenv("AGENT_CONFIG"); strings.TrimSpace(value) != "" {
		return filepath.Abs(value)
	}
	return filepath.Abs(DefaultPath)
}

// Load reads and validates the configuration file.
func Load(path string) (Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return Config{}, fmt.Errorf("Agent configuration not found at %s. Run the installer or provide --config", path)
		}
		return Config{}, fmt.Errorf("Unable to read agent configuration: %w", err)
	}
	cfg := Defaults()
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return Config{}, fmt.Errorf("Unable to read agent configuration: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, fmt.Errorf("Invalid agent configuration: %w", err)
	}
	return cfg, nil
}

// Validate applies the schema constraints from the Bun agent and the protocol.
func (cfg *Config) Validate() error {
	if strings.TrimSpace(cfg.ServerURL) == "" {
		return fmt.Errorf("serverUrl is required")
	}
	if cfg.MachineID != "" && len(cfg.MachineID) < 1 {
		return fmt.Errorf("machineId is invalid")
	}
	if cfg.Credential != "" && len(cfg.Credential) < 20 {
		return fmt.Errorf("credential must be at least 20 characters")
	}
	if cfg.EnrollmentToken != "" && len(cfg.EnrollmentToken) < 8 {
		return fmt.Errorf("enrollmentToken must be at least 8 characters")
	}
	if cfg.DataDir == "" {
		cfg.DataDir = "/var/lib/monitoring-agent"
	}
	if cfg.BufferLimit == 0 {
		cfg.BufferLimit = 720
	}
	if cfg.BufferLimit < 30 || cfg.BufferLimit > 20000 {
		return fmt.Errorf("bufferLimit must be between 30 and 20000")
	}
	if cfg.LogLevel == "" {
		cfg.LogLevel = "info"
	}
	switch cfg.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("logLevel must be debug, info, warn or error")
	}
	for key, value := range cfg.Intervals {
		if strings.TrimSpace(key) == "" || value <= 0 {
			return fmt.Errorf("intervals.%s must be a positive integer", key)
		}
	}
	if err := ValidateLocalRestrictions(cfg.LocalRestrictions); err != nil {
		return err
	}
	if cfg.MachineID == "" && cfg.EnrollmentToken == "" {
		return fmt.Errorf("requires machineId/credential or an enrollmentToken")
	}
	if cfg.MachineID != "" && cfg.Credential == "" && cfg.EnrollmentToken == "" {
		return fmt.Errorf("has machineId but no credential or enrollment token")
	}
	return nil
}

// Enrolled updates a configuration with a persisted server identity and drops
// the single-use enrollment token.
func (cfg Config) Enrolled(machineID, credential string) Config {
	cfg.MachineID = machineID
	cfg.Credential = credential
	cfg.EnrollmentToken = ""
	return cfg
}

// Clone returns a deep-enough copy for live configuration updates. Non-nil
// empty slices are preserved because an explicit empty enabledCollectors list
// means "no collectors", while a missing list means "all collectors".
func (cfg Config) Clone() Config {
	clone := cfg
	if cfg.Intervals != nil {
		clone.Intervals = make(map[string]int, len(cfg.Intervals))
		for key, value := range cfg.Intervals {
			clone.Intervals[key] = value
		}
	}
	clone.EnabledCollectors = cloneStrings(cfg.EnabledCollectors)
	clone.MonitoredServices = cloneStrings(cfg.MonitoredServices)
	clone.AccountingInterfaces = cloneStrings(cfg.AccountingInterfaces)
	if cfg.LocalRestrictions != nil {
		copied := &LocalRestrictions{DisableRemoteManagement: cfg.LocalRestrictions.DisableRemoteManagement}
		copied.AllowedCollectors = cloneStringsPointer(cfg.LocalRestrictions.AllowedCollectors)
		if cfg.LocalRestrictions.MinimumIntervalMs != nil {
			copied.MinimumIntervalMs = make(map[string]int, len(cfg.LocalRestrictions.MinimumIntervalMs))
			for key, value := range cfg.LocalRestrictions.MinimumIntervalMs {
				copied.MinimumIntervalMs[key] = value
			}
		}
		clone.LocalRestrictions = copied
	}
	return clone
}

func cloneStringsPointer(values *[]string) *[]string {
	if values == nil {
		return nil
	}
	clone := cloneStrings(*values)
	return &clone
}

// ValidateLocalRestrictions checks local-only bounds without silently changing them.
func ValidateLocalRestrictions(restrictions *LocalRestrictions) error {
	if restrictions == nil {
		return nil
	}
	if restrictions.AllowedCollectors != nil {
		if len(*restrictions.AllowedCollectors) > len(protocol.CollectorKeys) {
			return fmt.Errorf("localRestrictions.allowedCollectors has too many entries")
		}
		seen := make(map[string]bool, len(*restrictions.AllowedCollectors))
		for _, key := range *restrictions.AllowedCollectors {
			if !protocol.IsKnownCollector(key) {
				return fmt.Errorf("localRestrictions.allowedCollectors contains unsupported collector %q", key)
			}
			if seen[key] {
				return fmt.Errorf("localRestrictions.allowedCollectors contains duplicate collector %q", key)
			}
			seen[key] = true
		}
	}
	for key, value := range restrictions.MinimumIntervalMs {
		min, max, ok := protocol.IntervalBounds(key)
		if !ok {
			return fmt.Errorf("localRestrictions.minimumIntervalMs contains unknown setting %q", key)
		}
		if value < min || value > max {
			return fmt.Errorf("localRestrictions.minimumIntervalMs.%s must be between %d and %d", key, min, max)
		}
	}
	return nil
}

func cloneStrings(values []string) []string {
	if values == nil {
		return nil
	}
	clone := make([]string, len(values))
	copy(clone, values)
	return clone
}

// MarshalJSON preserves the distinction between a missing enabledCollectors
// list (all collectors) and an explicitly empty list (no collectors). Plain
// omitempty would erase the latter while null would be invalid for the Bun
// agent's Zod schema.
func (cfg Config) MarshalJSON() ([]byte, error) {
	var enabled *[]string
	if cfg.EnabledCollectors != nil {
		value := cfg.EnabledCollectors
		enabled = &value
	}
	wire := struct {
		ServerURL            string             `json:"serverUrl"`
		MachineID            string             `json:"machineId,omitempty"`
		Credential           string             `json:"credential,omitempty"`
		EnrollmentToken      string             `json:"enrollmentToken,omitempty"`
		DataDir              string             `json:"dataDir"`
		Intervals            map[string]int     `json:"intervals,omitempty"`
		EnabledCollectors    *[]string          `json:"enabledCollectors,omitempty"`
		MonitoredServices    []string           `json:"monitoredServices,omitempty"`
		AccountingInterfaces []string           `json:"accountingInterfaces,omitempty"`
		DockerEnabled        bool               `json:"dockerEnabled"`
		UpdatesEnabled       bool               `json:"updatesEnabled"`
		AllowInsecureTLS     bool               `json:"allowInsecureTls"`
		BufferLimit          int                `json:"bufferLimit"`
		LogLevel             string             `json:"logLevel"`
		LocalRestrictions    *LocalRestrictions `json:"localRestrictions,omitempty"`
	}{
		ServerURL:            cfg.ServerURL,
		MachineID:            cfg.MachineID,
		Credential:           cfg.Credential,
		EnrollmentToken:      cfg.EnrollmentToken,
		DataDir:              cfg.DataDir,
		Intervals:            cfg.Intervals,
		EnabledCollectors:    enabled,
		MonitoredServices:    cfg.MonitoredServices,
		AccountingInterfaces: cfg.AccountingInterfaces,
		DockerEnabled:        cfg.DockerEnabled,
		UpdatesEnabled:       cfg.UpdatesEnabled,
		AllowInsecureTLS:     cfg.AllowInsecureTLS,
		BufferLimit:          cfg.BufferLimit,
		LogLevel:             cfg.LogLevel,
		LocalRestrictions:    cfg.LocalRestrictions,
	}
	return json.Marshal(wire)
}

// Save writes the configuration atomically with 0600 permissions. The parent
// directory is created with 0700 when needed.
func Save(path string, cfg Config) error {
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("refusing to save invalid configuration: %w", err)
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create configuration directory: %w", err)
	}
	payload, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	payload = append(payload, '\n')
	temporary, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	temporaryName := temporary.Name()
	cleanup := func() {
		_ = temporary.Close()
		_ = os.Remove(temporaryName)
	}
	if err := temporary.Chmod(0o600); err != nil {
		cleanup()
		return err
	}
	if _, err := temporary.Write(payload); err != nil {
		cleanup()
		return err
	}
	if err := temporary.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := temporary.Close(); err != nil {
		_ = os.Remove(temporaryName)
		return err
	}
	if err := os.Rename(temporaryName, path); err != nil {
		_ = os.Remove(temporaryName)
		return err
	}
	// Filesystems without POSIX permissions still get an atomic rename; the
	// chmod is best-effort, exactly like the Bun agent.
	_ = os.Chmod(path, 0o600)
	return nil
}
