package collectors

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

const (
	userHZ               = 100
	maxPerProcessRanking = 80
	maxProcessSamples    = 160
	lazyHalfLifeMS       = 30000
)

type processCounters struct {
	ticks      int64
	observedAt int64
	lazyPct    *float64
}

type processCollector struct {
	mu       sync.Mutex
	counters map[string]processCounters
	cpuTotal *cpuTimes
	pageSize int
}

// ParsedProcessStat is the privacy-safe subset of /proc/<pid>/stat that is read.
type ParsedProcessStat struct {
	PID        int
	Name       string
	State      string
	Ticks      int64
	Threads    int
	StartTicks int64
	RSSPages   int64
}

// ParseProcessStat parses /proc/<pid>/stat without guessing where a command
// name ends. The command may contain spaces and parentheses.
func ParseProcessStat(raw string) (ParsedProcessStat, bool) {
	open := strings.IndexByte(raw, '(')
	close := strings.LastIndexByte(raw, ')')
	if open < 0 || close <= open {
		return ParsedProcessStat{}, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(raw[:open]))
	if err != nil || pid <= 0 {
		return ParsedProcessStat{}, false
	}
	name := raw[open+1 : close]
	fields := strings.Fields(raw[close+1:])
	if len(fields) < 22 {
		return ParsedProcessStat{}, false
	}
	parse := func(index int) (int64, bool) {
		value, err := strconv.ParseInt(fields[index], 10, 64)
		return value, err == nil
	}
	userTicks, ok1 := parse(11)
	systemTicks, ok2 := parse(12)
	threads, ok3 := parse(17)
	startTicks, ok4 := parse(19)
	rssPages, ok5 := parse(21)
	if !(ok1 && ok2 && ok3 && ok4 && ok5) {
		return ParsedProcessStat{}, false
	}
	if threads < 0 {
		threads = 0
	}
	if startTicks < 0 {
		startTicks = 0
	}
	if rssPages < 0 {
		rssPages = 0
	}
	return ParsedProcessStat{
		PID:        pid,
		Name:       name,
		State:      fields[0],
		Ticks:      userTicks + systemTicks,
		Threads:    int(threads),
		StartTicks: startTicks,
		RSSPages:   rssPages,
	}, true
}

// ProcessCPUPct converts process tick deltas to top-style CPU percentage where
// 100% means one logical core.
func ProcessCPUPct(previousTicks *int64, currentTicks int64, totalTicksDelta float64, logicalCores int) *float64 {
	if previousTicks == nil || totalTicksDelta <= 0 {
		return nil
	}
	delta := currentTicks - *previousTicks
	if delta < 0 {
		return nil
	}
	value := (float64(delta) / totalTicksDelta) * float64(maxInt(1, logicalCores)) * 100
	rounded := round2(value)
	return &rounded
}

func nextLazy(previous, current *float64, elapsedMS int64) *float64 {
	if current == nil {
		return previous
	}
	if previous == nil {
		return current
	}
	if elapsedMS < 1 {
		elapsedMS = 1
	}
	alpha := 1 - pow2(-float64(elapsedMS)/lazyHalfLifeMS)
	value := round2(*previous + alpha*(*current-*previous))
	return &value
}

// pow2 uses the standard library via a tiny wrapper to keep the EMA expression
// readable. math.Pow(2, x) is exactly what the Bun collector uses.
func pow2(exponent float64) float64 {
	return math.Pow(2, exponent)
}

func parseProcStatTotals(raw string) (total *cpuTimes, btime *int64, logical int) {
	for _, line := range strings.Split(raw, "\n") {
		if strings.HasPrefix(line, "cpu ") {
			_, times, ok := parseProcStatLine(line)
			if ok {
				total = &times
			}
		} else if strings.HasPrefix(line, "cpu") {
			if _, _, ok := parseProcStatLine(line); ok {
				logical++
			}
		} else if strings.HasPrefix(line, "btime ") {
			if value, err := strconv.ParseInt(strings.TrimSpace(strings.TrimPrefix(line, "btime ")), 10, 64); err == nil {
				btime = &value
			}
		}
	}
	return total, btime, logical
}

// ProcessCollection is the bounded, privacy-safe process report.
type ProcessCollection struct {
	ObservedAt        int64
	TotalProcessCount int
	Processes         []protocol.ProcessSample
}

// Processes reads /proc/<pid>/stat and /proc/<pid>/exe. It never reads
// /proc/<pid>/cmdline, /proc/<pid>/environ, or any other argument/environment
// source. Command is always an executable basename.
func (set *Set) Processes(ctx context.Context) (ProcessCollection, error) {
	observedAt := set.nowMillis()
	statRaw, err := readFile(set.path("/proc/stat"))
	if err != nil {
		return ProcessCollection{}, err
	}
	total, btime, logical := parseProcStatTotals(statRaw)
	collector := &set.processes
	collector.mu.Lock()
	totalDelta := 0.0
	if collector.cpuTotal != nil && total != nil {
		totalDelta = totalCPU(*total) - totalCPU(*collector.cpuTotal)
	}
	collector.cpuTotal = total
	if collector.pageSize == 0 {
		collector.pageSize = os.Getpagesize()
	}
	pageSize := collector.pageSize
	collector.mu.Unlock()
	if logical < 1 {
		logical = 1
	}
	entries, err := os.ReadDir(set.path("/proc"))
	if err != nil {
		return ProcessCollection{}, err
	}
	pids := make([]int, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(entry.Name())
		if err == nil && pid > 0 {
			pids = append(pids, pid)
		}
	}
	sort.Ints(pids)
	totalProcessCount := len(pids)
	type parsedProcess struct {
		process ParsedProcessStat
		command string
	}
	parsed := make([]*parsedProcess, len(pids))
	semaphore := make(chan struct{}, 64)
	var wait sync.WaitGroup
	for index, pid := range pids {
		if ctx.Err() != nil {
			return ProcessCollection{}, ctx.Err()
		}
		wait.Add(1)
		go func(index, pid int) {
			defer wait.Done()
			semaphore <- struct{}{}
			defer func() { <-semaphore }()
			raw, err := readFile(set.path("/proc/" + strconv.Itoa(pid) + "/stat"))
			if err != nil {
				return
			}
			process, ok := ParseProcessStat(raw)
			if !ok {
				return
			}
			command := process.Name
			if executable, err := os.Readlink(set.path("/proc/" + strconv.Itoa(pid) + "/exe")); err == nil {
				executable = strings.TrimSuffix(executable, " (deleted)")
				if base := filepath.Base(executable); base != "" && base != "." && base != "/" {
					command = base
				}
			}
			parsed[index] = &parsedProcess{process: process, command: command}
		}(index, pid)
	}
	wait.Wait()
	totalMemory := setTotalMemory(set.path("/proc/meminfo"))
	collector.mu.Lock()
	if collector.counters == nil {
		collector.counters = make(map[string]processCounters)
	}
	processes := make([]protocol.ProcessSample, 0, len(parsed))
	seen := make(map[string]struct{}, len(parsed))
	for _, entry := range parsed {
		if entry == nil {
			continue
		}
		process := entry.process
		key := strconv.Itoa(process.PID) + ":" + strconv.FormatInt(process.StartTicks, 10)
		seen[key] = struct{}{}
		previous, exists := collector.counters[key]
		var previousTicks *int64
		if exists {
			value := previous.ticks
			previousTicks = &value
		}
		cpuPct := ProcessCPUPct(previousTicks, process.Ticks, totalDelta, logical)
		previousLazy := (*float64)(nil)
		elapsed := int64(0)
		if exists {
			previousLazy = previous.lazyPct
			elapsed = observedAt - previous.observedAt
		}
		lazyPct := nextLazy(previousLazy, cpuPct, elapsed)
		collector.counters[key] = processCounters{ticks: process.Ticks, observedAt: observedAt, lazyPct: lazyPct}
		memoryBytes := process.RSSPages * int64(pageSize)
		memoryPct := 0.0
		if totalMemory > 0 {
			memoryPct = round2(math.Min(100, (float64(memoryBytes)/float64(totalMemory))*100))
		}
		startedAt := int64(0)
		if btime != nil {
			startedAt = *btime*1000 + process.StartTicks*(1000/userHZ)
		}
		name := process.Name
		if name == "" {
			name = "unknown"
		}
		command := entry.command
		if command == "" {
			command = name
		}
		state := process.State
		if state == "" {
			state = "?"
		}
		processes = append(processes, protocol.ProcessSample{
			PID:         process.PID,
			StartedAt:   startedAt,
			Name:        shared.TruncateBytes(name, 128),
			Command:     shared.TruncateBytes(command, 256),
			State:       shared.TruncateBytes(state, 16),
			Threads:     process.Threads,
			CPUPct:      cpuPct,
			CPULazyPct:  lazyPct,
			MemoryBytes: memoryBytes,
			MemoryPct:   memoryPct,
		})
	}
	for key := range collector.counters {
		if _, ok := seen[key]; !ok {
			delete(collector.counters, key)
		}
	}
	collector.mu.Unlock()
	selected := make(map[string]protocol.ProcessSample)
	byCPU := append([]protocol.ProcessSample(nil), processes...)
	sort.SliceStable(byCPU, func(left, right int) bool {
		leftCPU, rightCPU := -1.0, -1.0
		if byCPU[left].CPUPct != nil {
			leftCPU = *byCPU[left].CPUPct
		}
		if byCPU[right].CPUPct != nil {
			rightCPU = *byCPU[right].CPUPct
		}
		if leftCPU != rightCPU {
			return leftCPU > rightCPU
		}
		return byCPU[left].MemoryBytes > byCPU[right].MemoryBytes
	})
	for index := 0; index < len(byCPU) && index < maxPerProcessRanking; index++ {
		process := byCPU[index]
		selected[strconv.Itoa(process.PID)+":"+strconv.FormatInt(process.StartedAt, 10)] = process
	}
	byMemory := append([]protocol.ProcessSample(nil), processes...)
	sort.SliceStable(byMemory, func(left, right int) bool {
		return byMemory[left].MemoryBytes > byMemory[right].MemoryBytes
	})
	for index := 0; index < len(byMemory) && index < maxPerProcessRanking; index++ {
		process := byMemory[index]
		selected[strconv.Itoa(process.PID)+":"+strconv.FormatInt(process.StartedAt, 10)] = process
	}
	result := make([]protocol.ProcessSample, 0, len(selected))
	for _, process := range selected {
		result = append(result, process)
	}
	sort.SliceStable(result, func(left, right int) bool {
		leftCPU, rightCPU := -1.0, -1.0
		if result[left].CPUPct != nil {
			leftCPU = *result[left].CPUPct
		}
		if result[right].CPUPct != nil {
			rightCPU = *result[right].CPUPct
		}
		if leftCPU != rightCPU {
			return leftCPU > rightCPU
		}
		return result[left].MemoryBytes > result[right].MemoryBytes
	})
	if len(result) > maxProcessSamples {
		result = result[:maxProcessSamples]
	}
	return ProcessCollection{ObservedAt: observedAt, TotalProcessCount: totalProcessCount, Processes: result}, nil
}

func setTotalMemory(meminfoPath string) int64 {
	raw, err := readFile(meminfoPath)
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(raw, "\n") {
		if !strings.HasPrefix(line, "MemTotal:") {
			continue
		}
		fields := strings.Fields(strings.TrimPrefix(line, "MemTotal:"))
		if len(fields) == 0 {
			return 0
		}
		value, err := strconv.ParseInt(fields[0], 10, 64)
		if err != nil {
			return 0
		}
		return value * 1024
	}
	return 0
}

func maxInt(left, right int) int {
	if left > right {
		return left
	}
	return right
}
