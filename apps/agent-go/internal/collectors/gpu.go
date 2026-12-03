package collectors

import (
	"context"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

// GPUs collects live NVIDIA GPU metrics. It reports an error when nvidia-smi
// is unavailable; it never invents zero utilization.
func (set *Set) GPUs(ctx context.Context) ([]protocol.GpuSample, error) {
	output, err := commandContext(ctx, 5*time.Second,
		"nvidia-smi",
		"--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
		"--format=csv,noheader,nounits",
	)
	if err != nil {
		return nil, err
	}
	samples := make([]protocol.GpuSample, 0, 2)
	trimmed := strings.TrimSpace(string(output))
	if trimmed == "" {
		return samples, nil
	}
	for _, line := range strings.Split(trimmed, "\n") {
		parts := strings.Split(line, ",")
		if len(parts) < 7 {
			continue
		}
		for index := range parts {
			parts[index] = strings.TrimSpace(parts[index])
		}
		index, _ := strconv.Atoi(parts[0])
		name := parts[1]
		if name == "" {
			name = "GPU"
		}
		memoryUsed := nvidiaNumber(parts[3])
		memoryTotal := nvidiaNumber(parts[4])
		if memoryUsed != nil {
			value := *memoryUsed * 1024 * 1024
			memoryUsed = &value
		}
		if memoryTotal != nil {
			value := *memoryTotal * 1024 * 1024
			memoryTotal = &value
		}
		samples = append(samples, protocol.GpuSample{
			Index:            index,
			Name:             shared.TruncateBytes(name, 256),
			UtilizationPct:   nvidiaNumber(parts[2]),
			MemoryUsedBytes:  memoryUsed,
			MemoryTotalBytes: memoryTotal,
			TemperatureC:     nvidiaNumber(parts[5]),
			PowerWatts:       nvidiaNumber(parts[6]),
		})
		if len(samples) >= 32 {
			break
		}
	}
	return samples, nil
}

func nvidiaNumber(value string) *float64 {
	if value == "" || value == "[N/A]" || value == "[Not Supported]" || value == "N/A" {
		return nil
	}
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return nil
	}
	return &parsed
}
