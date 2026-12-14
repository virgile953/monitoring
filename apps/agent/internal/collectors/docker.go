package collectors

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/shared"
)

const dockerAPIVersion = "v1.44"

type dockerCollector struct {
	mu       sync.Mutex
	previous map[string]dockerCPUPair
}

type dockerCPUPair struct {
	cpu    uint64
	system uint64
}

type dockerContainer struct {
	ID      string            `json:"Id"`
	Names   []string          `json:"Names"`
	Image   string            `json:"Image"`
	State   string            `json:"State"`
	Status  string            `json:"Status"`
	Created int64             `json:"Created"`
	Labels  map[string]string `json:"Labels"`
}

type dockerCPUStats struct {
	CPUUsage struct {
		TotalUsage uint64 `json:"total_usage"`
	} `json:"cpu_usage"`
	SystemCPUUsage uint64 `json:"system_cpu_usage"`
	OnlineCPUs     uint64 `json:"online_cpus"`
}

type dockerMemoryStats struct {
	Usage uint64            `json:"usage"`
	Limit uint64            `json:"limit"`
	Stats map[string]uint64 `json:"stats"`
}

type dockerNetworkStats struct {
	RxBytes uint64 `json:"rx_bytes"`
	TxBytes uint64 `json:"tx_bytes"`
}

type dockerBlkioEntry struct {
	Op    string `json:"op"`
	Value uint64 `json:"value"`
}

type dockerBlkioStats struct {
	IOServiceBytesRecursive []dockerBlkioEntry `json:"io_service_bytes_recursive"`
}

type dockerStats struct {
	Read        string                        `json:"read"`
	PreRead     string                        `json:"preread"`
	CPUStats    *dockerCPUStats               `json:"cpu_stats"`
	PreCPUStats *dockerCPUStats               `json:"precpu_stats"`
	MemoryStats *dockerMemoryStats            `json:"memory_stats"`
	Networks    map[string]dockerNetworkStats `json:"networks"`
	BlkioStats  *dockerBlkioStats             `json:"blkio_stats"`
}

func dockerSocketFromEnv() string {
	if host := os.Getenv("DOCKER_HOST"); strings.HasPrefix(host, "unix://") {
		return strings.TrimPrefix(host, "unix://")
	}
	if socket := os.Getenv("DOCKER_SOCKET"); socket != "" {
		return socket
	}
	return "/var/run/docker.sock"
}

// DockerSocketStatus explains why Docker collection is unavailable.
func (set *Set) DockerSocketStatus() error {
	if set.DockerSocket == "" {
		return fmt.Errorf("Docker socket is not configured")
	}
	info, err := os.Stat(set.DockerSocket)
	if err != nil {
		return fmt.Errorf("Docker socket is not available: %w", err)
	}
	if info.Mode()&os.ModeSocket == 0 {
		return fmt.Errorf("Docker socket path is not a Unix socket")
	}
	return nil
}

// DockerAvailable reports whether the configured Unix socket exists.
func (set *Set) DockerAvailable() bool {
	return set.DockerSocketStatus() == nil
}

func (set *Set) dockerRequest(ctx context.Context, timeout time.Duration, path string, target any) error {
	requestCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	transport := &http.Transport{
		DialContext: func(dialCtx context.Context, _, _ string) (net.Conn, error) {
			dialer := &net.Dialer{}
			return dialer.DialContext(dialCtx, "unix", set.DockerSocket)
		},
		DisableKeepAlives: true,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport}
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, "http://docker/"+dockerAPIVersion+path, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	const maxResponse = 8_000_000
	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
	if err != nil {
		return err
	}
	if len(body) > maxResponse {
		return fmt.Errorf("Docker response too large")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("Docker API responded %d", response.StatusCode)
	}
	if err := json.Unmarshal(body, target); err != nil {
		return fmt.Errorf("Docker API returned invalid JSON: %w", err)
	}
	return nil
}

func healthFromStatus(status string) *string {
	switch {
	case strings.Contains(status, "(healthy)"):
		return shared.Ptr("healthy")
	case strings.Contains(status, "(unhealthy)"):
		return shared.Ptr("unhealthy")
	case strings.Contains(status, "(health: starting)"):
		return shared.Ptr("starting")
	default:
		return nil
	}
}

// Containers reads the Docker API over its Unix socket. Socket access is never
// assumed: unavailable Docker is reported as an error for collector status.
func (set *Set) Containers(ctx context.Context) ([]protocol.Container, error) {
	if err := set.DockerSocketStatus(); err != nil {
		return nil, err
	}
	var listed []dockerContainer
	if err := set.dockerRequest(ctx, 5*time.Second, "/containers/json?all=1", &listed); err != nil {
		return nil, err
	}
	if len(listed) > 512 {
		listed = listed[:512]
	}
	stats := make([]*dockerStats, len(listed))
	semaphore := make(chan struct{}, 4)
	var wait sync.WaitGroup
	for index, item := range listed {
		if item.State != "running" {
			continue
		}
		wait.Add(1)
		go func(index int, id string) {
			defer wait.Done()
			semaphore <- struct{}{}
			defer func() { <-semaphore }()
			var value dockerStats
			if err := set.dockerRequest(ctx, 3*time.Second, "/containers/"+id+"/stats?stream=false", &value); err == nil {
				stats[index] = &value
			}
		}(index, listed[index].ID)
	}
	wait.Wait()
	collector := &set.docker
	collector.mu.Lock()
	defer collector.mu.Unlock()
	if collector.previous == nil {
		collector.previous = make(map[string]dockerCPUPair)
	}
	containers := make([]protocol.Container, 0, len(listed))
	seenIDs := make(map[string]struct{}, len(listed))
	for index, item := range listed {
		seenIDs[item.ID] = struct{}{}
		value := stats[index]
		name := item.ID
		if len(item.Names) > 0 {
			name = strings.TrimPrefix(item.Names[0], "/")
		} else if len(name) > 12 {
			name = name[:12]
		}
		container := protocol.Container{
			ID:           shared.TruncateBytes(item.ID, 128),
			Name:         shared.TruncateBytes(name, 256),
			Image:        shared.TruncateBytes(defaultString(item.Image, "unknown"), 512),
			State:        shared.TruncateBytes(defaultString(item.State, "unknown"), 64),
			Status:       shared.NilIfEmpty(shared.TruncateBytes(item.Status, 256)),
			Health:       healthFromStatus(item.Status),
			RestartCount: nil,
			CreatedAt:    nil,
			StartedAt:    nil,
		}
		if item.Created > 0 {
			created := item.Created * 1000
			container.CreatedAt = &created
		}
		if value != nil {
			if value.MemoryStats != nil {
				usage := value.MemoryStats.Usage
				cache := value.MemoryStats.Stats["inactive_file"]
				if cache == 0 {
					cache = value.MemoryStats.Stats["cache"]
				}
				memory := uint64(0)
				if usage >= cache {
					memory = usage - cache
				}
				container.MemoryBytes = shared.Ptr(int64(memory))
				limit := int64(value.MemoryStats.Limit)
				container.MemoryLimitBytes = &limit
			}
			if value.Networks != nil {
				var rx, tx uint64
				for _, network := range value.Networks {
					rx += network.RxBytes
					tx += network.TxBytes
				}
				container.NetworkRxBytes = shared.Ptr(int64(rx))
				container.NetworkTxBytes = shared.Ptr(int64(tx))
			}
			if value.BlkioStats != nil && value.BlkioStats.IOServiceBytesRecursive != nil {
				var readBytes, writeBytes uint64
				var sawRead, sawWrite bool
				for _, entry := range value.BlkioStats.IOServiceBytesRecursive {
					switch entry.Op {
					case "Read":
						readBytes += entry.Value
						sawRead = true
					case "Write":
						writeBytes += entry.Value
						sawWrite = true
					}
				}
				if sawRead {
					container.BlockReadBytes = shared.Ptr(int64(readBytes))
				}
				if sawWrite {
					container.BlockWriteBytes = shared.Ptr(int64(writeBytes))
				}
			}
			if value.CPUStats != nil && value.PreCPUStats != nil {
				total := value.CPUStats.CPUUsage.TotalUsage
				previous := value.PreCPUStats.CPUUsage.TotalUsage
				system := value.CPUStats.SystemCPUUsage
				previousSystem := value.PreCPUStats.SystemCPUUsage
				cpuDelta := total - previous
				systemDelta := system - previousSystem
				cpus := value.CPUStats.OnlineCPUs
				if cpus == 0 {
					cpus = 1
				}
				var percent *float64
				if systemDelta > 0 && total >= previous {
					value := (float64(cpuDelta) / float64(systemDelta)) * float64(cpus) * 100
					percent = &value
				} else if prior, ok := collector.previous[item.ID]; ok && system > prior.system && total >= prior.cpu {
					value := (float64(total-prior.cpu) / float64(system-prior.system)) * float64(cpus) * 100
					percent = &value
				}
				if percent != nil {
					rounded := round2(*percent)
					container.CPUPct = &rounded
				}
				collector.previous[item.ID] = dockerCPUPair{cpu: total, system: system}
			}
		}
		containers = append(containers, container)
	}
	for id := range collector.previous {
		if _, ok := seenIDs[id]; !ok {
			delete(collector.previous, id)
		}
	}
	return containers, nil
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func round2(value float64) float64 {
	return float64(int64(value*100+0.5)) / 100
}
