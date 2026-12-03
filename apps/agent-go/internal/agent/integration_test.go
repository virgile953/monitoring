package agent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/virgile953/monitoring/apps/agent-go/internal/collectors"
	"github.com/virgile953/monitoring/apps/agent-go/internal/config"
	"github.com/virgile953/monitoring/apps/agent-go/internal/logging"
	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
)

func TestRuntimeAnnounceTelemetryAckAndCommand(t *testing.T) {
	root := t.TempDir()
	writeAgentTestFile(t, root, "proc/stat", `cpu  1000 0 500 8500 0 0 0 0 0 0
cpu0 500 0 250 4250 0 0 0 0 0 0
cpu1 500 0 250 4250 0 0 0 0 0 0
btime 1700000000
`)
	writeAgentTestFile(t, root, "proc/loadavg", "0.10 0.20 0.30 1/10 1\n")
	writeAgentTestFile(t, root, "proc/cpuinfo", `processor	: 0
model name	: Test CPU
physical id	: 0
core id		: 0

processor	: 1
model name	: Test CPU
physical id	: 0
core id		: 1
`)
	writeAgentTestFile(t, root, "proc/meminfo", "MemTotal: 8000000 kB\nMemAvailable: 6000000 kB\n")
	writeAgentTestFile(t, root, "proc/uptime", "1000.00 500.00\n")
	writeAgentTestFile(t, root, "proc/sys/kernel/random/boot_id", "boot-integration\n")
	writeAgentTestFile(t, root, "proc/sys/kernel/osrelease", "6.0-test\n")
	writeAgentTestFile(t, root, "etc/os-release", "NAME=\"TestOS\"\nVERSION_ID=\"1\"\n")
	writeAgentTestFile(t, root, "proc/self/mounts", "")
	writeAgentTestFile(t, root, "proc/diskstats", "")
	writeAgentTestFile(t, root, "proc/net/dev", "")

	bin := filepath.Join(t.TempDir(), "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	writeExecutable(t, filepath.Join(bin, "tailscale"), `#!/bin/sh
echo '{"BackendState":"Running","Self":{"ID":"node-1","HostName":"test","DNSName":"test.example.ts.net.","TailscaleIPs":["100.64.0.1"],"Online":true,"CurAddr":"192.0.2.1:41641"},"Peer":{}}'
`)
	writeExecutable(t, filepath.Join(bin, "nvidia-smi"), "#!/bin/sh\nexit 1\n")
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))

	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	serverConnection := make(chan *websocket.Conn, 1)
	serverDone := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		connection, err := upgrader.Upgrade(writer, request, nil)
		if err != nil {
			return
		}
		serverConnection <- connection
		<-serverDone
		_ = connection.Close()
	}))
	defer server.Close()
	defer close(serverDone)

	cfg := config.Defaults()
	cfg.ServerURL = "ws" + strings.TrimPrefix(server.URL, "http") + "/ws/agent"
	cfg.MachineID = "machine-integration"
	cfg.Credential = strings.Repeat("c", 48)
	cfg.EnabledCollectors = []string{protocol.CollectorCPU, protocol.CollectorMemory}
	cfg.DockerEnabled = false
	cfg.UpdatesEnabled = false
	cfg.LogLevel = "error"
	cfg.Intervals = map[string]int{"cpu": 2000, "memory": 2000, "heartbeat": 5000}
	logger := logging.New("error")
	runtime := New(cfg, logger)
	runtime.set = &collectors.Set{Root: root, MountsPath: filepath.Join(root, "proc/self/mounts")}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := runtime.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer runtime.Stop("signal")

	var connection *websocket.Conn
	select {
	case connection = <-serverConnection:
	case <-time.After(5 * time.Second):
		t.Fatal("agent did not connect")
	}
	_ = connection.SetReadDeadline(time.Now().Add(15 * time.Second))

	announcement := readServerMessage(t, connection)
	if announcement["type"] != "announce" {
		t.Fatalf("first message = %#v", announcement)
	}
	if announcement["machineId"] != "machine-integration" || announcement["protocolVersion"] != float64(1) {
		t.Fatalf("announcement = %#v", announcement)
	}
	if announcement["bootId"] != "boot-integration" {
		t.Fatalf("boot id = %#v", announcement["bootId"])
	}
	capabilities, ok := announcement["capabilities"].([]any)
	if !ok || len(capabilities) == 0 {
		t.Fatalf("capabilities = %#v", announcement["capabilities"])
	}
	if err := connection.WriteJSON(map[string]any{
		"type": "hello_ok", "protocolVersion": 1, "serverTime": time.Now().UnixMilli(),
		"machineId": "machine-integration", "config": map[string]any{},
	}); err != nil {
		t.Fatal(err)
	}
	var batch protocol.TelemetryBatchMessage
	for {
		message := readServerMessage(t, connection)
		if message["type"] != "telemetry_batch" {
			continue
		}
		encoded, _ := json.Marshal(message)
		if err := json.Unmarshal(encoded, &batch); err != nil {
			t.Fatal(err)
		}
		if len(batch.Items) == 0 {
			t.Fatal("empty telemetry batch")
		}
		break
	}
	if batch.Items[0].Snapshot.CPU.LogicalCores != 2 {
		t.Fatalf("cpu sample = %+v", batch.Items[0].Snapshot.CPU)
	}
	if batch.Items[0].Snapshot.Memory.TotalBytes != 8000000*1024 {
		t.Fatalf("memory sample = %+v", batch.Items[0].Snapshot.Memory)
	}
	lastSequence := batch.Items[len(batch.Items)-1].Seq
	if err := connection.WriteJSON(map[string]any{
		"type": "ack", "ackSeq": lastSequence, "serverTime": time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := connection.WriteJSON(map[string]any{
		"type": "command", "requestId": "request-integration-1", "command": "refresh_collectors",
		"payload": map[string]any{}, "deadline": time.Now().Add(10 * time.Second).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	var commandResult map[string]any
	for {
		message := readServerMessage(t, connection)
		if message["type"] == "command_result" {
			commandResult = message
			break
		}
	}
	if commandResult["ok"] != true || commandResult["requestId"] != "request-integration-1" {
		t.Fatalf("command result = %#v", commandResult)
	}
	result, ok := commandResult["result"].(map[string]any)
	if !ok || result["collectors"] == nil {
		t.Fatalf("command result payload = %#v", commandResult["result"])
	}
	runtime.Stop("signal")
	for {
		message := readServerMessage(t, connection)
		if message["type"] == "shutdown" {
			if message["reason"] != "signal" {
				t.Fatalf("shutdown reason = %#v", message["reason"])
			}
			break
		}
	}
}

func readServerMessage(t *testing.T, connection *websocket.Conn) map[string]any {
	t.Helper()
	_, data, err := connection.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	var message map[string]any
	if err := json.Unmarshal(data, &message); err != nil {
		t.Fatal(err)
	}
	return message
}

func writeAgentTestFile(t *testing.T, root, relative, content string) {
	t.Helper()
	path := filepath.Join(root, relative)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func writeExecutable(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
}
