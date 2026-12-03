package collectors

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

// parseOSRelease parses the simple KEY=value format used by os-release.
func parseOSRelease(raw string) map[string]string {
	result := make(map[string]string)
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, found := strings.Cut(line, "=")
		if !found || key == "" {
			continue
		}
		if len(value) >= 2 {
			if (value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'') {
				value = value[1 : len(value)-1]
			}
		}
		result[key] = value
	}
	return result
}

func normalizedArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x86_64"
	case "arm64":
		return "aarch64"
	case "386":
		return "i386"
	default:
		return runtime.GOARCH
	}
}

func detectTimezone(set *Set) *string {
	timezone := strings.TrimSpace(os.Getenv("TZ"))
	timezone = strings.TrimPrefix(timezone, ":")
	if timezone != "" && timezone != "/etc/localtime" {
		return &timezone
	}
	if raw, err := readTrimmed(set.path("/etc/timezone")); err == nil && raw != "" {
		return &raw
	}
	link, err := os.Readlink(set.path("/etc/localtime"))
	if err == nil {
		const marker = "/zoneinfo/"
		if index := strings.Index(link, marker); index >= 0 {
			value := link[index+len(marker):]
			if value != "" {
				return &value
			}
		}
	}
	return nil
}

// System collects static OS identity and boot information.
func (set *Set) System() (protocol.SystemInventory, error) {
	releaseRaw, err := readFile(set.path("/etc/os-release"))
	if err != nil {
		releaseRaw, _ = readFile(set.path("/usr/lib/os-release"))
	}
	release := parseOSRelease(releaseRaw)
	distribution := release["NAME"]
	if distribution == "" {
		distribution = "Linux"
	}
	version := release["VERSION_ID"]
	if version == "" {
		version = release["VERSION"]
	}
	hostname, hostnameErr := os.Hostname()
	if hostnameErr != nil || hostname == "" {
		hostname, _ = readTrimmed(set.path("/proc/sys/kernel/hostname"))
	}
	if hostname == "" {
		hostname = "unknown"
	}
	kernel, err := readTrimmed(set.path("/proc/sys/kernel/osrelease"))
	if err != nil || kernel == "" {
		kernel = "unknown"
	}
	var bootTime *int64
	if uptime, uptimeErr := ReadUptime(set.Root); uptimeErr == nil {
		value := set.nowMillis() - uptime*1000
		bootTime = &value
	}
	processCount, processErr := countProcesses(set.path("/proc"))
	if processErr != nil {
		processCount = nil
	}
	timezone := detectTimezone(set)
	if timezone != nil {
		truncated := shared.TruncateBytes(*timezone, 128)
		timezone = &truncated
	}
	return protocol.SystemInventory{
		Hostname:            shared.TruncateBytes(hostname, 255),
		Distribution:        shared.TruncateBytes(distribution, 128),
		DistributionVersion: shared.TruncateBytes(version, 128),
		Kernel:              shared.TruncateBytes(kernel, 256),
		Arch:                normalizedArch(),
		BootTime:            bootTime,
		Timezone:            timezone,
		ProcessCount:        processCount,
	}, nil
}

func countProcesses(procPath string) (*int, error) {
	entries, err := os.ReadDir(procPath)
	if err != nil {
		return nil, err
	}
	count := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if _, err := strconv.Atoi(entry.Name()); err == nil {
			count++
		}
	}
	return &count, nil
}

// BootID returns the persistent kernel boot identifier for this set's root.
func (set *Set) BootID() string {
	path := "/proc/sys/kernel/random/boot_id"
	if set.Root != "" && set.Root != "/" {
		path = filepath.Join(set.Root, path)
	}
	if value, err := readTrimmed(path); err == nil && value != "" {
		return value
	}
	return "unknown-boot"
}
