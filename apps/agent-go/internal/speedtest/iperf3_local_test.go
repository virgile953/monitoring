package speedtest

import (
	"context"
	"net"
	"os/exec"
	"strconv"
	"testing"
	"time"
)

func TestRunIperf3AgainstLocalRealServer(t *testing.T) {
	if _, err := exec.LookPath("iperf3"); err != nil {
		t.Skip("iperf3 not installed")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	_ = listener.Close()

	server := exec.Command("iperf3", "-s", "-p", strconv.Itoa(port))
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = server.Process.Kill()
		_ = server.Wait()
	}()
	ready := false
	for attempt := 0; attempt < 50; attempt++ {
		connection, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 100*time.Millisecond)
		if err == nil {
			_ = connection.Close()
			ready = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !ready {
		t.Fatal("local iperf3 server did not start")
	}
	ctx, cancel := context.WithTimeoutCause(context.Background(), 20*time.Second, ErrTimeout)
	defer cancel()
	result := RunIperf3(ctx, Iperf3Options{
		Host:          "127.0.0.1",
		Port:          port,
		Duration:      time.Second,
		LatencyProbes: 3,
	}, nil)
	if result.Status != StatusComplete {
		t.Fatalf("status=%s error=%s", result.Status, result.Error)
	}
	if result.DownloadMbps == nil || result.UploadMbps == nil || result.Bytes <= 0 {
		t.Fatalf("metrics=%+v", result)
	}
}
