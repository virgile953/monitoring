package collectors

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
)

var (
	diskExcluded = regexp.MustCompile(`^(loop|ram|zram|fd|sr|dm-|md|nbd)`)
	diskAccepted = []*regexp.Regexp{
		regexp.MustCompile(`^nvme\d+n\d+$`),
		regexp.MustCompile(`^sd[a-z]+$`),
		regexp.MustCompile(`^vd[a-z]+$`),
		regexp.MustCompile(`^xvd[a-z]+$`),
		regexp.MustCompile(`^mmcblk\d+$`),
	}
)

type diskCounters struct {
	readBytes  int64
	writeBytes int64
	readOps    int64
	writeOps   int64
	ioTimeMs   int64
	at         int64
}

type diskCollector struct {
	mu       sync.Mutex
	previous map[string]diskCounters
}

type diskStatEntry struct {
	device     string
	readBytes  int64
	writeBytes int64
	readOps    int64
	writeOps   int64
	ioTimeMs   int64
}

func parseDiskstats(raw string) []diskStatEntry {
	entries := make([]diskStatEntry, 0, 16)
	for _, line := range strings.Split(raw, "\n") {
		parts := strings.Fields(line)
		if len(parts) < 14 {
			continue
		}
		device := parts[2]
		if diskExcluded.MatchString(device) {
			continue
		}
		accepted := false
		for _, pattern := range diskAccepted {
			if pattern.MatchString(device) {
				accepted = true
				break
			}
		}
		if !accepted {
			continue
		}
		number := func(index int) (int64, bool) {
			if index >= len(parts) {
				return 0, false
			}
			value, err := strconv.ParseInt(parts[index], 10, 64)
			return value, err == nil
		}
		// Linux /proc/diskstats: reads completed, sectors read, writes
		// completed, sectors written, milliseconds spent doing I/O.
		readOps, ok1 := number(3)
		sectorsRead, ok2 := number(5)
		writeOps, ok3 := number(7)
		sectorsWritten, ok4 := number(9)
		ioTime, ok5 := number(12)
		if !(ok1 && ok2 && ok3 && ok4 && ok5) {
			continue
		}
		entries = append(entries, diskStatEntry{
			device:     device,
			readBytes:  sectorsRead * 512,
			writeBytes: sectorsWritten * 512,
			readOps:    readOps,
			writeOps:   writeOps,
			ioTimeMs:   ioTime,
		})
	}
	sort.Slice(entries, func(left, right int) bool { return entries[left].device < entries[right].device })
	return entries
}

// Disks reads /proc/diskstats and derives per-device rates from the previous
// sample. Counters are cumulative; rates are null until two samples exist.
func (set *Set) Disks() ([]protocol.DiskSample, error) {
	raw, err := readFile(set.path("/proc/diskstats"))
	if err != nil {
		return nil, err
	}
	entries := parseDiskstats(raw)
	now := set.nowMillis()
	collector := &set.disk
	collector.mu.Lock()
	defer collector.mu.Unlock()
	if collector.previous == nil {
		collector.previous = make(map[string]diskCounters)
	}
	samples := make([]protocol.DiskSample, 0, len(entries))
	for _, entry := range entries {
		previous, exists := collector.previous[entry.device]
		var readBps, writeBps, utilization, latency *float64
		if exists {
			elapsed := float64(now-previous.at) / 1000
			if elapsed > 0 {
				readDelta := entry.readBytes - previous.readBytes
				writeDelta := entry.writeBytes - previous.writeBytes
				ioDelta := entry.ioTimeMs - previous.ioTimeMs
				opsDelta := (entry.readOps + entry.writeOps) - (previous.readOps + previous.writeOps)
				if readDelta >= 0 {
					readBps = floatPtr(float64(readDelta) / elapsed)
				}
				if writeDelta >= 0 {
					writeBps = floatPtr(float64(writeDelta) / elapsed)
				}
				if ioDelta >= 0 {
					value := (float64(ioDelta) / (elapsed * 1000)) * 100
					if value > 100 {
						value = 100
					}
					utilization = floatPtr(value)
					if opsDelta > 0 {
						latency = floatPtr(float64(ioDelta) / float64(opsDelta))
					}
				}
			}
		}
		collector.previous[entry.device] = diskCounters{
			readBytes: entry.readBytes, writeBytes: entry.writeBytes,
			readOps: entry.readOps, writeOps: entry.writeOps,
			ioTimeMs: entry.ioTimeMs, at: now,
		}
		model := readOptionalTrimmed(set.path("/sys/block/" + entry.device + "/device/model"))
		samples = append(samples, protocol.DiskSample{
			Device:         entry.device,
			ReadBytes:      entry.readBytes,
			WriteBytes:     entry.writeBytes,
			ReadOps:        entry.readOps,
			WriteOps:       entry.writeOps,
			ReadBps:        readBps,
			WriteBps:       writeBps,
			UtilizationPct: utilization,
			LatencyMs:      latency,
			Model:          model,
		})
		if len(samples) >= 256 {
			break
		}
	}
	return samples, nil
}

func floatPtr(value float64) *float64 { return &value }
