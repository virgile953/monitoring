package speedtest

import (
	"errors"
	"testing"
)

func TestClassifyIperf3Error(t *testing.T) {
	cases := []struct {
		stderr string
		code   string
	}{
		{"iperf3: error - the server is busy running a test. try again later", CodeServerBusy},
		{"iperf3: error - unable to connect to server: Connection refused", CodeConnectionRefused},
		{"connect failed: Connection timed out", CodeConnectionTimeout},
		{"No route to host", CodeHostUnreachable},
		{"Name or service not known", CodeDNSFailure},
		{"iperf3: error - control socket has closed unexpectedly: protocol mismatch", CodeProtocolMismatch},
		{"Authentication required", CodeAuthenticationRequired},
		{"iperf3: unrecognized option '--omit'", CodeServerRejectedParameters},
		{"iperf3: error - something odd happened", CodeUnknownError},
	}
	for _, testCase := range cases {
		failure := ClassifyIperf3Error(testCase.stderr, errors.New("exit status 1"))
		if failure.Code != testCase.code {
			t.Fatalf("%q code = %q, want %q (detail %q)", testCase.stderr, failure.Code, testCase.code, failure.Detail)
		}
	}
}

func TestClassifyJSONError(t *testing.T) {
	failure := ClassifyIperf3Error(`{"error":"the server is busy running a test"}`, nil)
	if failure.Code != CodeServerBusy {
		t.Fatalf("code = %q", failure.Code)
	}
}

func TestRetryPolicyClassification(t *testing.T) {
	policy := RetryPolicy{OnBusy: true, OnRefused: true, OnTimeout: true}
	busy := newFailure(CodeServerBusy, "busy")
	if !busy.RetryableOnPort(policy) || !busy.RetryableOnServer(policy) {
		t.Fatal("busy should retry on port and server")
	}
	unsupported := newFailure(CodeUnsupportedIperf3Version, "unsupported")
	if unsupported.RetryableOnPort(policy) || unsupported.RetryableOnServer(policy) {
		t.Fatal("unsupported versions are terminal")
	}
	traffic := newFailure(CodeServerBusy, "busy")
	traffic.Traffic = true
	if traffic.RetryableOnPort(policy) || traffic.RetryableOnServer(policy) {
		t.Fatal("traffic failures must never retry")
	}
	policy.OnBusy = false
	if busy.RetryableOnPort(policy) {
		t.Fatal("disabled busy retry must not retry")
	}
}
