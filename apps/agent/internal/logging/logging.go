// Package logging emits structured JSON lines compatible with the existing
// agent's log shape.
package logging

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

type Level int

const (
	Debug Level = 10
	Info  Level = 20
	Warn  Level = 30
	Error Level = 40
)

var levels = map[string]Level{
	"debug": Debug,
	"info":  Info,
	"warn":  Warn,
	"error": Error,
}

// Logger is safe for concurrent use by collectors, the WebSocket reader and
// scheduler goroutines.
type Logger struct {
	mu     sync.Mutex
	level  Level
	fields map[string]any
}

// New creates a logger at the requested level.
func New(level string) *Logger {
	parsed, ok := levels[strings.ToLower(level)]
	if !ok {
		parsed = Info
	}
	return &Logger{level: parsed}
}

// SetLevel changes the threshold.
func (logger *Logger) SetLevel(level string) {
	if parsed, ok := levels[strings.ToLower(level)]; ok {
		logger.mu.Lock()
		logger.level = parsed
		logger.mu.Unlock()
	}
}

func (logger *Logger) Debug(message string, fields map[string]any) {
	logger.write(Debug, "debug", message, fields)
}

func (logger *Logger) Info(message string, fields map[string]any) {
	logger.write(Info, "info", message, fields)
}

func (logger *Logger) Warn(message string, fields map[string]any) {
	logger.write(Warn, "warn", message, fields)
}

func (logger *Logger) Error(message string, fields map[string]any) {
	logger.write(Error, "error", message, fields)
}

func (logger *Logger) write(level Level, name, message string, fields map[string]any) {
	logger.mu.Lock()
	defer logger.mu.Unlock()
	if level < logger.level {
		return
	}
	line := make(map[string]any, len(fields)+4)
	line["time"] = time.Now().UTC().Format(time.RFC3339Nano)
	line["level"] = name
	line["component"] = "agent"
	line["message"] = message
	for key, value := range fields {
		line[key] = normalize(value)
	}
	payload, err := json.Marshal(line)
	if err != nil {
		payload = []byte(fmt.Sprintf(`{"time":%q,"level":%q,"component":"agent","message":%q}`, line["time"], name, message))
	}
	stream := os.Stdout
	if level >= Warn {
		stream = os.Stderr
	}
	_, _ = stream.Write(append(payload, '\n'))
}

func normalize(value any) any {
	if err, ok := value.(error); ok {
		return err.Error()
	}
	return value
}
