package speedtest

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// MaxExpandedPortsDefault bounds one port expression before it reaches the
// selection loop. The backend also validates this value.
const MaxExpandedPortsDefault = 128

// PortExpression is the parsed form of a registry port expression.
type PortExpression struct {
	Original   string
	Ports      []int
	Normalized string
}

// ParsePortExpression accepts single ports, comma lists, inclusive ranges and
// whitespace. It deduplicates overlaps while preserving first-seen order and
// rejects invalid syntax, reversed ranges and out-of-range ports.
func ParsePortExpression(expression string, maxPorts int) (PortExpression, error) {
	trimmed := strings.TrimSpace(expression)
	result := PortExpression{Original: expression}
	if trimmed == "" {
		return result, fmt.Errorf("a port expression is required")
	}
	if len(trimmed) > 2048 {
		return result, fmt.Errorf("port expression is too long")
	}
	if maxPorts <= 0 {
		maxPorts = MaxExpandedPortsDefault
	}
	seen := make(map[int]struct{})
	ports := make([]int, 0, 8)
	for _, rawSegment := range strings.Split(trimmed, ",") {
		segment := strings.TrimSpace(rawSegment)
		if segment == "" {
			return result, fmt.Errorf("port expression contains an empty entry")
		}
		start, end, err := parsePortSegment(segment)
		if err != nil {
			return result, err
		}
		if end-start+1 > maxPorts {
			return result, fmt.Errorf("port expression expands to more than %d ports", maxPorts)
		}
		for port := start; port <= end; port++ {
			if _, ok := seen[port]; ok {
				continue
			}
			seen[port] = struct{}{}
			ports = append(ports, port)
			if len(ports) > maxPorts {
				return result, fmt.Errorf("port expression expands to more than %d ports", maxPorts)
			}
		}
	}
	if len(ports) == 0 {
		return result, fmt.Errorf("port expression expands to no ports")
	}
	result.Ports = ports
	result.Normalized = NormalizePortList(ports)
	return result, nil
}

func parsePortSegment(segment string) (int, int, error) {
	parts := strings.Split(segment, "-")
	if len(parts) > 2 {
		return 0, 0, fmt.Errorf("invalid port expression segment %q", segment)
	}
	start, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return 0, 0, fmt.Errorf("invalid port expression segment %q", segment)
	}
	end := start
	if len(parts) == 2 {
		end, err = strconv.Atoi(strings.TrimSpace(parts[1]))
		if err != nil {
			return 0, 0, fmt.Errorf("invalid port expression segment %q", segment)
		}
	}
	if start < 1 || start > 65535 || end < 1 || end > 65535 {
		return 0, 0, fmt.Errorf("ports must be between 1 and 65535")
	}
	if end < start {
		return 0, 0, fmt.Errorf("reversed port range %q", segment)
	}
	return start, end, nil
}

// NormalizePortList sorts, deduplicates and compacts a port list.
func NormalizePortList(ports []int) string {
	if len(ports) == 0 {
		return ""
	}
	unique := make([]int, 0, len(ports))
	seen := make(map[int]struct{}, len(ports))
	for _, port := range ports {
		if _, ok := seen[port]; ok {
			continue
		}
		seen[port] = struct{}{}
		unique = append(unique, port)
	}
	sort.Ints(unique)
	var ranges []string
	for index := 0; index < len(unique); index++ {
		start := unique[index]
		end := start
		for index+1 < len(unique) && unique[index+1] == end+1 {
			index++
			end = unique[index]
		}
		if start == end {
			ranges = append(ranges, strconv.Itoa(start))
		} else {
			ranges = append(ranges, fmt.Sprintf("%d-%d", start, end))
		}
	}
	return strings.Join(ranges, ",")
}

// ValidPort reports whether a single port is in the TCP/UDP range.
func ValidPort(port int) bool {
	return port >= 1 && port <= 65535
}
