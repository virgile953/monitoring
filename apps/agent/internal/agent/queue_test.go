package agent

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/virgile953/monitoring/apps/agent-go/internal/config"
	"github.com/virgile953/monitoring/apps/agent-go/internal/logging"
	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
)

func testItem(seq int64) protocol.TelemetryItem {
	return protocol.TelemetryItem{Seq: seq, ObservedAt: seq}
}

func TestTelemetryQueueBoundedAndAck(t *testing.T) {
	queue := newTelemetryQueue(3)
	for seq := int64(1); seq <= 4; seq++ {
		queue.push(testItem(seq))
	}
	if queue.len() != 3 {
		t.Fatalf("queue length = %d", queue.len())
	}
	if queue.takeDropped() != 1 {
		t.Fatal("expected one dropped sample")
	}
	batch := queue.batch(2, 1<<20)
	if len(batch) != 2 || batch[0].Seq != 2 || batch[1].Seq != 3 {
		t.Fatalf("batch = %+v", batch)
	}
	if removed := queue.ack(2); removed != 1 {
		t.Fatalf("ack removed %d", removed)
	}
	if queue.len() != 2 || queue.items[0].Seq != 3 {
		t.Fatalf("queue after ack = %+v", queue.items)
	}
	if removed := queue.ack(1); removed != 0 {
		t.Fatal("older ack should not remove anything")
	}
	if !queue.dropSeq(3) || queue.len() != 1 || queue.items[0].Seq != 4 {
		t.Fatalf("dropSeq failed: %+v", queue.items)
	}
}

func TestTelemetryQueueBatchLimits(t *testing.T) {
	queue := newTelemetryQueue(200)
	for seq := int64(1); seq <= 150; seq++ {
		queue.push(testItem(seq))
	}
	batch := queue.batch(protocol.MaxTelemetryBatchItems, 1<<20)
	if len(batch) != protocol.MaxTelemetryBatchItems {
		t.Fatalf("batch length = %d", len(batch))
	}
	small := queue.batch(120, 600)
	if len(small) < 1 || len(small) > 10 {
		t.Fatalf("byte-limited batch length = %d", len(small))
	}
}

func TestHandleAckOnlyAdvancesOutstandingBatch(t *testing.T) {
	cfg := config.Defaults()
	cfg.BufferLimit = 10
	runtime := New(cfg, logging.New("error"))
	runtime.queue.push(testItem(1))
	runtime.queue.push(testItem(2))
	runtime.outstandingSeq = 1
	runtime.handleAck(2)
	if runtime.queue.len() != 2 {
		t.Fatal("ack for a non-outstanding sequence advanced the queue")
	}
	runtime.handleAck(1)
	if runtime.queue.len() != 1 || runtime.queue.items[0].Seq != 2 {
		t.Fatalf("ack did not remove acknowledged items: %+v", runtime.queue.items)
	}
	if runtime.outstandingSeq != 0 {
		t.Fatal("outstanding sequence not cleared")
	}
}

func TestRunBoundedReturnsDespiteBlockedCollector(t *testing.T) {
	blocked := make(chan struct{})
	defer close(blocked)
	start := time.Now()
	err := runBounded(context.Background(), 30*time.Millisecond, func(context.Context) error {
		<-blocked
		return nil
	})
	if err == nil {
		t.Fatal("expected deadline error")
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("runBounded waited %s", elapsed)
	}
}

func TestPeriodicHeartbeatContinuesWhileCollectorIsBlocked(t *testing.T) {
	cfg := config.Defaults()
	runtime := New(cfg, logging.New("error"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	blocked := make(chan struct{})
	defer close(blocked)
	var heartbeats atomic.Int64
	generation := runtime.loopsGeneration.Load()
	go runtime.runPeriodic(ctx, generation, "blocked-collector", 5*time.Millisecond, true, func(taskCtx context.Context) error {
		return runBounded(taskCtx, 20*time.Millisecond, func(context.Context) error {
			<-blocked
			return nil
		})
	})
	go runtime.runPeriodic(ctx, generation, "heartbeat", 5*time.Millisecond, true, func(context.Context) error {
		heartbeats.Add(1)
		return nil
	})
	time.Sleep(80 * time.Millisecond)
	if heartbeats.Load() == 0 {
		t.Fatal("heartbeat loop did not run while collector loop was blocked")
	}
}
