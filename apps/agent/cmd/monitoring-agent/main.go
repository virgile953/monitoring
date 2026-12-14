// Command monitoring-agent is the Go implementation of the monitoring agent.
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"

	"github.com/virgile953/monitoring/apps/agent/internal/agent"
	"github.com/virgile953/monitoring/apps/agent/internal/buildinfo"
	"github.com/virgile953/monitoring/apps/agent/internal/config"
	"github.com/virgile953/monitoring/apps/agent/internal/enrollment"
	"github.com/virgile953/monitoring/apps/agent/internal/logging"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	for _, arg := range args {
		switch arg {
		case "--version", "-version":
			if buildinfo.Commit != "" {
				fmt.Printf("Rackonte Agent monitoring-agent-go %s (%s)\n", buildinfo.Version, buildinfo.Commit)
			} else {
				fmt.Printf("Rackonte Agent monitoring-agent-go %s\n", buildinfo.Version)
			}
			return 0
		case "--help", "-help":
			fmt.Println("Rackonte Agent (monitoring-agent-go)\nUsage: rackonte-agent [--config PATH] [--version]")
			return 0
		}
	}
	logger := logging.New("info")
	path, err := config.PathFromArgs(args)
	if err != nil {
		logger.Error("agent failed to start", map[string]any{"error": err.Error()})
		return 1
	}
	cfg, err := config.Load(path)
	if err != nil {
		logger.Error("agent failed to start", map[string]any{"error": err.Error()})
		return 1
	}
	logger.SetLevel(cfg.LogLevel)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	signalChannel := make(chan os.Signal, 1)
	signal.Notify(signalChannel, syscall.SIGTERM, os.Interrupt)
	defer signal.Stop(signalChannel)
	var receivedSignal atomic.Int32
	go func() {
		if value, ok := <-signalChannel; ok {
			if unixSignal, ok := value.(syscall.Signal); ok {
				receivedSignal.Store(int32(unixSignal))
			}
			// A second SIGTERM/SIGINT should use the default action if graceful
			// shutdown ever stalls.
			signal.Stop(signalChannel)
			signal.Reset(syscall.SIGTERM, os.Interrupt)
			cancel()
		}
	}()

	if cfg.MachineID == "" || cfg.Credential == "" {
		if cfg.EnrollmentToken == "" {
			logger.Error("agent failed to start", map[string]any{"error": "No machine identity and no enrollment token available"})
			return 1
		}
		logger.Info("enrolling agent", map[string]any{"serverUrl": cfg.ServerURL})
		enrolled, enrollErr := enrollment.Enroll(ctx, cfg, path)
		if enrollErr != nil {
			if ctx.Err() != nil {
				logger.Info("enrollment canceled by shutdown signal", nil)
				return 0
			}
			logger.Error("agent failed to start", map[string]any{"error": enrollErr.Error()})
			return 1
		}
		cfg = enrolled
		logger.Info("agent enrolled", map[string]any{"machineId": cfg.MachineID})
	}

	runtime := agent.New(cfg, logger)
	if err := runtime.Start(ctx); err != nil {
		if ctx.Err() != nil {
			logger.Info("agent startup canceled by shutdown signal", nil)
			return 0
		}
		logger.Error("agent failed to start", map[string]any{"error": err.Error()})
		return 1
	}
	select {
	case <-ctx.Done():
	case <-runtime.Done():
	}
	reason := "manual"
	if syscall.Signal(receivedSignal.Load()) == syscall.SIGTERM {
		reason = "service-stop"
	} else if receivedSignal.Load() != 0 {
		reason = "signal"
	}
	// Stop is idempotent; it also handles the fatal/revoked path where the
	// runtime has already closed Done.
	runtime.Stop(reason)
	return 0
}
