export function systemdUnit(): string {
  return `[Unit]
Description=Rackonte Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=monitoring-agent
Group=monitoring-agent
ExecStart=/usr/local/bin/monitoring-agent --config /etc/monitoring-agent/agent.json
Restart=always
RestartSec=5
TimeoutStopSec=20
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=no
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
MemoryDenyWriteExecute=no
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
ReadWritePaths=/var/lib/monitoring-agent /etc/monitoring-agent
CapabilityBoundingSet=
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
Alias=rackonte-agent.service
`
}
