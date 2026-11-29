#!/usr/bin/env bash
set -euo pipefail
# Manual enrollment for machines that cannot be reached over SSH.
# Usage: sudo APP_URL=https://agents.example.com TOKEN=enr_... ./enroll-agent.sh
if [[ ${EUID} -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi
: "${APP_URL:?Set APP_URL to the monitoring agent ingress URL}"
: "${TOKEN:?Set TOKEN to a short-lived enrollment token}"
if [[ ! "$APP_URL" =~ ^https?://[A-Za-z0-9._:-]+$ ]]; then
  echo "APP_URL must be a plain http(s) origin without a path." >&2
  exit 1
fi
if [[ ! "$TOKEN" =~ ^enr_[A-Za-z0-9_-]+$ ]]; then
  echo "Invalid enrollment token format." >&2
  exit 1
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl --fail --silent --show-error --proto '=https' --tlsv1.2 \
  "$APP_URL/install.sh?token=$TOKEN" -o "$tmp/install.sh"
bash "$tmp/install.sh"
echo "Agent installed. The single-use enrollment token is now invalid."
