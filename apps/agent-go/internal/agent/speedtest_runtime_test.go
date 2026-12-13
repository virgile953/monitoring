package agent

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/config"
	"github.com/virgile953/monitoring/apps/agent-go/internal/logging"
	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
	"github.com/virgile953/monitoring/apps/agent-go/internal/speedtest"
)

func validSpeedtestPayload() map[string]any {
	return map[string]any{
		"testId":             "12345678-1234-4234-8234-123456789012",
		"latencyUrl":         "http://127.0.0.1:3001/speedtest/latency?test=t&token=a",
		"downloadUrl":        "http://127.0.0.1:3001/speedtest/download?test=t&token=a",
		"uploadUrl":          "http://127.0.0.1:3001/speedtest/upload?test=t&token=a",
		"latencyProbes":      float64(6),
		"downloadDurationMs": float64(6000),
		"uploadDurationMs":   float64(5000),
		"maxDownloadBytes":   float64(64 << 20),
		"maxUploadBytes":     float64(64 << 20),
		"totalTimeoutMs":     float64(30000),
		"target":             "Monitoring server",
	}
}

func TestParseSpeedtestPayload(t *testing.T) {
	parsed, err := parseSpeedtestPayload(validSpeedtestPayload())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if parsed.LatencyProbes != 6 || parsed.TotalTimeoutMs != 30000 {
		t.Fatalf("unexpected parsed payload: %+v", parsed)
	}

	invalidProbes := validSpeedtestPayload()
	invalidProbes["latencyProbes"] = float64(99)
	if _, err := parseSpeedtestPayload(invalidProbes); err == nil {
		t.Fatal("expected invalid probe count")
	}

	invalidScheme := validSpeedtestPayload()
	invalidScheme["downloadUrl"] = "ftp://example.com/file"
	if _, err := parseSpeedtestPayload(invalidScheme); err == nil {
		t.Fatal("expected invalid URL scheme")
	}

	unknownField := validSpeedtestPayload()
	unknownField["unexpected"] = true
	if _, err := parseSpeedtestPayload(unknownField); err == nil {
		t.Fatal("expected unknown field rejection")
	}

	shortID := validSpeedtestPayload()
	shortID["testId"] = "short"
	if _, err := parseSpeedtestPayload(shortID); err == nil {
		t.Fatal("expected invalid test id")
	}
}

func TestRunSpeedtestCommandRejectsInvalidPayloadWithoutSession(t *testing.T) {
	runtime := New(config.Config{}, logging.New("error"))
	_, err := runtime.runSpeedtestCommand(context.Background(), protocol.AgentCommand{
		Payload: map[string]any{"testId": "short"},
	})
	if err == nil {
		t.Fatal("expected payload validation error")
	}
}

func TestRunSpeedtestCommandCompletesAgainstLocalServer(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/latency", func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("ok\n"))
	})
	mux.HandleFunc("/download", func(writer http.ResponseWriter, _ *http.Request) {
		chunk := make([]byte, 32*1024)
		deadline := time.Now().Add(1200 * time.Millisecond)
		for time.Now().Before(deadline) {
			if _, err := writer.Write(chunk); err != nil {
				return
			}
			if flusher, ok := writer.(http.Flusher); ok {
				flusher.Flush()
			}
		}
	})
	mux.HandleFunc("/upload", func(writer http.ResponseWriter, request *http.Request) {
		_, _ = io.Copy(io.Discard, request.Body)
		writer.WriteHeader(http.StatusOK)
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	runtime := New(config.Config{}, logging.New("error"))
	payload := validSpeedtestPayload()
	payload["latencyUrl"] = server.URL + "/latency"
	payload["downloadUrl"] = server.URL + "/download"
	payload["uploadUrl"] = server.URL + "/upload"
	payload["downloadDurationMs"] = float64(1000)
	payload["uploadDurationMs"] = float64(1000)
	payload["maxDownloadBytes"] = float64(1 << 20)
	payload["maxUploadBytes"] = float64(1 << 20)
	started := time.Now()
	result, err := runtime.runSpeedtestCommand(context.Background(), protocol.AgentCommand{
		Payload:  payload,
		Deadline: time.Now().Add(15 * time.Second).UnixMilli(),
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result["status"] != "complete" {
		t.Fatalf("unexpected result: %#v", result)
	}
	if elapsed := time.Since(started); elapsed > 8*time.Second {
		t.Fatalf("speedtest took too long: %s", elapsed)
	}
}

func TestCancelSpeedtestOnlyMatchesActiveID(t *testing.T) {
	runtime := New(config.Config{}, logging.New("error"))
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	runtime.speedtestID = "test-1234"
	runtime.speedtestStop = cancel

	if runtime.cancelSpeedtest("other-test") {
		t.Fatal("unrelated test id must not cancel")
	}
	if ctx.Err() != nil {
		t.Fatal("context was cancelled by an unrelated id")
	}
	if !runtime.cancelSpeedtest("test-1234") {
		t.Fatal("expected matching test id to cancel")
	}
	if !errors.Is(context.Cause(ctx), speedtest.ErrCanceled) {
		t.Fatalf("unexpected cancel cause: %v", context.Cause(ctx))
	}
	if runtime.cancelSpeedtest("test-1234") {
		t.Fatal("second cancel call should not match after the run has ended")
	}
}
