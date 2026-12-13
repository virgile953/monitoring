package speedtest

import (
	"reflect"
	"testing"
)

func TestParsePortExpressionValid(t *testing.T) {
	cases := []struct {
		expression string
		ports      []int
		normalized string
	}{
		{"5200", []int{5200}, "5200"},
		{"5200-5202", []int{5200, 5201, 5202}, "5200-5202"},
		{"5200-5202, 5201, 5215", []int{5200, 5201, 5202, 5215}, "5200-5202,5215"},
		{"5215,5200-5202", []int{5215, 5200, 5201, 5202}, "5200-5202,5215"},
		{" 9201 - 9203 ", []int{9201, 9202, 9203}, "9201-9203"},
	}
	for _, testCase := range cases {
		parsed, err := ParsePortExpression(testCase.expression, 128)
		if err != nil {
			t.Fatalf("%q: %v", testCase.expression, err)
		}
		if !reflect.DeepEqual(parsed.Ports, testCase.ports) {
			t.Fatalf("%q ports = %v, want %v", testCase.expression, parsed.Ports, testCase.ports)
		}
		if parsed.Normalized != testCase.normalized {
			t.Fatalf("%q normalized = %q, want %q", testCase.expression, parsed.Normalized, testCase.normalized)
		}
	}
}

func TestParsePortExpressionInvalid(t *testing.T) {
	invalid := []string{
		"", "abc", "5202-5200", "0", "65536", "1-2-3", "5200,,5201", "5200-", "-5200",
	}
	for _, expression := range invalid {
		if _, err := ParsePortExpression(expression, 128); err == nil {
			t.Fatalf("expected invalid expression %q", expression)
		}
	}
	if _, err := ParsePortExpression("1-200", 128); err == nil {
		t.Fatal("expected excessive expansion to fail")
	}
}
