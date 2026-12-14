package agent

import (
	"encoding/json"

	"github.com/virgile953/monitoring/apps/agent-go/internal/protocol"
)

// telemetryQueue is the bounded, sequence-numbered telemetry buffer. Items stay
// queued until the server acknowledges the last sequence of the batch that
// contained them. On an overflow the oldest sample is discarded, matching the
// Bun agent.
type telemetryQueue struct {
	limit   int
	items   []protocol.TelemetryItem
	dropped int64
}

func newTelemetryQueue(limit int) *telemetryQueue {
	if limit < 1 {
		limit = 1
	}
	return &telemetryQueue{limit: limit, items: make([]protocol.TelemetryItem, 0, limit)}
}

func (queue *telemetryQueue) push(item protocol.TelemetryItem) {
	if len(queue.items) >= queue.limit {
		copy(queue.items, queue.items[1:])
		queue.items = queue.items[:len(queue.items)-1]
		queue.dropped++
	}
	queue.items = append(queue.items, item)
}

func (queue *telemetryQueue) len() int { return len(queue.items) }

// batch selects at most maxItems and approximately maxBytes, without removing
// anything. It always returns at least the first item; the caller checks the
// actual encoded message size before sending.
func (queue *telemetryQueue) batch(maxItems, maxBytes int) []protocol.TelemetryItem {
	if len(queue.items) == 0 {
		return nil
	}
	if maxItems <= 0 {
		maxItems = protocol.MaxTelemetryBatchItems
	}
	if maxItems > protocol.MaxTelemetryBatchItems {
		maxItems = protocol.MaxTelemetryBatchItems
	}
	batch := make([]protocol.TelemetryItem, 0, minInt(len(queue.items), maxItems))
	accounted := 256 // message envelope allowance
	for _, item := range queue.items {
		if len(batch) >= maxItems {
			break
		}
		encoded, err := json.Marshal(item)
		if err != nil {
			continue
		}
		size := len(encoded) + 1
		if len(batch) > 0 && maxBytes > 0 && accounted+size > maxBytes {
			break
		}
		batch = append(batch, item)
		accounted += size
	}
	return batch
}

// ack removes every queued item whose sequence is at or below ackSeq. The
// caller only invokes this when ackSeq is the outstanding batch's last
// sequence; heartbeat/inventory acknowledgements must not advance this queue.
func (queue *telemetryQueue) ack(ackSeq int64) int {
	remove := 0
	for remove < len(queue.items) && queue.items[remove].Seq <= ackSeq {
		remove++
	}
	if remove == 0 {
		return 0
	}
	queue.items = queue.items[remove:]
	return remove
}

// dropSeq removes a single oversized, unsendable sample. It returns false when
// the sequence is not at the head of the queue, which should not happen because
// only the head is ever selected first.
func (queue *telemetryQueue) dropSeq(seq int64) bool {
	if len(queue.items) == 0 || queue.items[0].Seq != seq {
		return false
	}
	queue.items = queue.items[1:]
	return true
}

func (queue *telemetryQueue) takeDropped() int64 {
	value := queue.dropped
	queue.dropped = 0
	return value
}

func minInt(left, right int) int {
	if left < right {
		return left
	}
	return right
}
