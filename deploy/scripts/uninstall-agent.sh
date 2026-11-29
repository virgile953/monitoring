#!/usr/bin/env bash
set -euo pipefail
# Removes the agent service and binary. Pass --purge to also delete local buffered data.
if [[ ${EUID} -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi
systemctl disable --now monitoring-agent.service 2>/dev/null || true
rm -f /etc/systemd/system/monitoring-agent.service /usr/local/bin/monitoring-agent
systemctl daemon-reload
if [[ ${1:-} == "--purge" ]]; then
  rm -rf /var/lib/monitoring-agent /etc/monitoring-agent
  userdel monitoring-agent 2>/dev/null || true
  echo "Agent, configuration and buffered telemetry removed."
else
  echo "Agent removed. Identity files remain in /var/lib/monitoring-agent; pass --purge to delete them."
fi
