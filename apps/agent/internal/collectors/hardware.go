package collectors

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

var excludedStorage = regexp.MustCompile(`^(loop|ram|zram|dm-|md|sr|fd)`)

func parseCPUInfo(raw string) (model *string, logical int, physical *int) {
	coreKeys := make(map[string]struct{})
	physicalID := ""
	for _, line := range strings.Split(raw, "\n") {
		key, value, found := strings.Cut(line, ":")
		if !found {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		switch key {
		case "model name":
			if model == nil && value != "" {
				model = &value
			}
		case "processor":
			logical++
		case "physical id":
			physicalID = value
		case "core id":
			coreKeys[physicalID+":"+value] = struct{}{}
		}
	}
	if len(coreKeys) > 0 {
		physical = shared.Ptr(len(coreKeys))
	}
	return model, logical, physical
}

func (set *Set) hardwareStorage() []protocol.StorageDevice {
	entries, err := os.ReadDir(set.path("/sys/block"))
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if excludedStorage.MatchString(entry.Name()) {
			continue
		}
		names = append(names, entry.Name())
	}
	sort.Strings(names)
	devices := make([]protocol.StorageDevice, 0, len(names))
	for _, name := range names {
		base := set.path("/sys/block/" + name)
		model := readOptionalTrimmed(base + "/device/model")
		var size *int64
		if raw, err := readTrimmed(base + "/size"); err == nil {
			if sectors, parseErr := strconv.ParseInt(strings.Fields(raw)[0], 10, 64); parseErr == nil {
				bytes := sectors * 512
				size = &bytes
			}
		}
		var rotational *bool
		if raw, err := readTrimmed(base + "/queue/rotational"); err == nil {
			value := raw == "1"
			rotational = &value
		}
		devices = append(devices, protocol.StorageDevice{
			Name:         shared.TruncateBytes(name, 128),
			Model:        model,
			SizeBytes:    size,
			Rotational:   rotational,
			SmartHealthy: nil,
		})
		if len(devices) >= 128 {
			break
		}
	}
	return devices
}

func (set *Set) hardwareGPUInventory(ctx context.Context) []protocol.HardwareGPU {
	gpus := make([]protocol.HardwareGPU, 0, 2)
	base := set.path("/proc/driver/nvidia/gpus")
	if entries, err := os.ReadDir(base); err == nil {
		for _, entry := range entries {
			information, err := readFile(filepath.Join(base, entry.Name(), "information"))
			if err != nil {
				continue
			}
			model := ""
			for _, line := range strings.Split(information, "\n") {
				if value, found := strings.CutPrefix(strings.TrimSpace(line), "Model:"); found {
					model = strings.TrimSpace(value)
					break
				}
			}
			if model != "" {
				gpus = append(gpus, protocol.HardwareGPU{
					Name: shared.TruncateBytes(model, 256), Vendor: shared.Ptr("NVIDIA"), MemoryBytes: nil, Driver: shared.Ptr("nvidia"),
				})
			}
		}
	}
	if len(gpus) == 0 {
		if output, err := commandContext(ctx, 3*time.Second, "nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"); err == nil {
			for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
				parts := strings.Split(line, ",")
				if len(parts) < 3 {
					continue
				}
				name := strings.TrimSpace(parts[0])
				if name == "" {
					continue
				}
				var memory *float64
				if value, parseErr := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64); parseErr == nil && !math.IsNaN(value) && !math.IsInf(value, 0) {
					bytes := value * 1024 * 1024
					memory = &bytes
				}
				driver := strings.TrimSpace(parts[2])
				gpus = append(gpus, protocol.HardwareGPU{
					Name: shared.TruncateBytes(name, 256), Vendor: shared.Ptr("NVIDIA"), MemoryBytes: memory,
					Driver: shared.NilIfEmpty(shared.TruncateBytes(driver, 128)),
				})
			}
		}
	}
	if len(gpus) == 0 {
		if entries, err := os.ReadDir(set.path("/sys/class/drm")); err == nil {
			names := make([]string, 0, len(entries))
			for _, entry := range entries {
				if regexp.MustCompile(`^card\d+$`).MatchString(entry.Name()) {
					names = append(names, entry.Name())
				}
			}
			sort.Strings(names)
			for _, name := range names {
				vendorRaw := readOptionalTrimmed(set.path("/sys/class/drm/" + name + "/device/vendor"))
				if vendorRaw == nil {
					continue
				}
				gpus = append(gpus, protocol.HardwareGPU{
					Name: shared.TruncateBytes(name, 256), Vendor: vendorName(*vendorRaw), MemoryBytes: nil, Driver: nil,
				})
			}
		}
	}
	if len(gpus) > 16 {
		gpus = gpus[:16]
	}
	return gpus
}

func vendorName(vendor string) *string {
	switch vendor {
	case "0x10de":
		return shared.Ptr("NVIDIA")
	case "0x1002", "0x1022":
		return shared.Ptr("AMD")
	case "0x8086":
		return shared.Ptr("Intel")
	default:
		return nil
	}
}

func (set *Set) detectVirtualization() *string {
	product := readOptionalTrimmed(set.path("/sys/class/dmi/id/product_name"))
	if product != nil && regexp.MustCompile(`(?i)kvm|vmware|virtualbox|qemu|openstack|amazon ec2|oraclecloud|google compute`).MatchString(*product) {
		return product
	}
	return readOptionalTrimmed(set.path("/sys/hypervisor/type"))
}

// Hardware collects the static hardware inventory.
func (set *Set) Hardware(ctx context.Context) (protocol.HardwareInventory, error) {
	cpuinfo, _ := readFile(set.path("/proc/cpuinfo"))
	model, logical, physical := parseCPUInfo(cpuinfo)
	var totalMemory *int64
	if raw, err := readFile(set.path("/proc/meminfo")); err == nil {
		for _, line := range strings.Split(raw, "\n") {
			if !strings.HasPrefix(line, "MemTotal:") {
				continue
			}
			fields := strings.Fields(strings.TrimPrefix(line, "MemTotal:"))
			if len(fields) > 0 {
				if value, parseErr := strconv.ParseInt(fields[0], 10, 64); parseErr == nil {
					bytes := value * 1024
					if bytes > 0 {
						totalMemory = &bytes
					}
				}
			}
			break
		}
	}
	temperatures, _ := set.Temperatures()
	thermalSensors := make([]string, 0, len(temperatures))
	for _, sample := range temperatures {
		if sample.Label != nil {
			thermalSensors = append(thermalSensors, shared.TruncateBytes(*sample.Label, 128))
			if len(thermalSensors) >= 128 {
				break
			}
		}
	}
	gpus := set.hardwareGPUInventory(ctx)
	storageDevices := set.hardwareStorage()
	if storageDevices == nil {
		storageDevices = []protocol.StorageDevice{}
	}
	motherboard := &protocol.Motherboard{
		Vendor:  truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/board_vendor")), 256),
		Name:    truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/board_name")), 256),
		Version: truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/board_version")), 256),
	}
	bios := &protocol.BIOS{
		Vendor:  truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/bios_vendor")), 256),
		Version: truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/bios_version")), 256),
		Date:    truncateOptional(readOptionalTrimmed(set.path("/sys/class/dmi/id/bios_date")), 64),
	}
	return protocol.HardwareInventory{
		CPUModel:         truncateOptional(model, 512),
		PhysicalCores:    physical,
		LogicalCores:     optionalPositive(logical),
		TotalMemoryBytes: totalMemory,
		Motherboard:      motherboard,
		BIOS:             bios,
		GPUs:             gpus,
		StorageDevices:   storageDevices,
		ThermalSensors:   thermalSensors,
		Virtualization:   truncateOptional(set.detectVirtualization(), 128),
	}, nil
}

func truncateOptional(value *string, max int) *string {
	if value == nil {
		return nil
	}
	truncated := shared.TruncateBytes(*value, max)
	return &truncated
}

func optionalPositive(value int) *int {
	if value <= 0 {
		return nil
	}
	return &value
}

// HardwareSummary returns the compact announcement summary.
func HardwareSummary(hardware protocol.HardwareInventory) protocol.HardwareSummary {
	return protocol.HardwareSummary{
		CPUModel:         hardware.CPUModel,
		PhysicalCores:    hardware.PhysicalCores,
		LogicalCores:     hardware.LogicalCores,
		TotalMemoryBytes: hardware.TotalMemoryBytes,
	}
}
