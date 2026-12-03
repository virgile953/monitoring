#!/usr/bin/env bash
set -euo pipefail

app_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$app_dir"

default_version="$(sed -n 's/^var Version = "\(.*\)"/\1/p' internal/buildinfo/version.go)"
version="${VERSION:-$default_version}"
out_dir="${OUT_DIR:-$app_dir/dist}"
mkdir -p "$out_dir"

ldflags="-s -w -X github.com/virgile953/monitoring/apps/agent-go/internal/buildinfo.Version=${version}"

build() {
  local arch="$1"
  local output="$out_dir/monitoring-agent-go-${version}-linux-${arch}"
  echo "building ${output}"
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" \
    go build -trimpath -buildvcs=false -ldflags "$ldflags" \
    -o "$output" ./cmd/monitoring-agent
}

build amd64
build arm64

(
  cd "$out_dir"
  sha256sum "monitoring-agent-go-${version}-linux-amd64" "monitoring-agent-go-${version}-linux-arm64" >SHA256SUMS
)
if command -v file >/dev/null 2>&1; then
  file "$out_dir/monitoring-agent-go-${version}-linux-amd64" "$out_dir/monitoring-agent-go-${version}-linux-arm64"
fi
echo "artifacts written to $out_dir"
