#!/usr/bin/env bash
set -euo pipefail
# Installs system identities and service policy for the default Rackonte native
# coordinator. Run as root on a host that already has a Rackonte native release
# under /opt/rackonte/current and /etc/rackonte/rackonte.env.
if [[ ${EUID} -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi
release_dir=${RACKONTE_RELEASE_DIR:-/opt/rackonte/current}
bun_bin=${BUN_BIN:-/usr/bin/bun}
getent group rackonte >/dev/null || groupadd --system rackonte
getent passwd rackonte >/dev/null || useradd --system --gid rackonte --home-dir /var/lib/rackonte --shell /usr/sbin/nologin rackonte
getent group rackonte-control >/dev/null || groupadd --system rackonte-control
getent group rackonte-provisioner >/dev/null || groupadd --system rackonte-provisioner
getent passwd rackonte-provisioner >/dev/null || useradd --system --gid rackonte-provisioner --home-dir /var/lib/rackonte-provisioner --shell /usr/sbin/nologin rackonte-provisioner
getent passwd rackonte-updater >/dev/null || useradd --system --gid rackonte-control --home-dir /var/lib/rackonte-updater --shell /usr/sbin/nologin rackonte-updater
usermod -aG rackonte-control rackonte
usermod -aG rackonte rackonte-provisioner
install -d -o rackonte-updater -g rackonte -m 0750 /opt/rackonte /opt/rackonte/releases
install -d -o rackonte -g rackonte -m 2770 /var/lib/rackonte
install -d -o rackonte-provisioner -g rackonte-provisioner -m 0750 /var/lib/rackonte-provisioner
install -d -o root -g rackonte -m 0750 /etc/rackonte
install -d -o root -g rackonte-control -m 0750 /etc/rackonte/updater
if command -v setfacl >/dev/null 2>&1 && [[ -d /var/lib/rackonte ]]; then
  # SQLite read-only connections in WAL mode still need directory write access
  # to create WAL/SHM sidecars when they are absent after a clean stop.
  setfacl -m u:rackonte-updater:rwx /var/lib/rackonte
  setfacl -d -m u::rwx,g::rwx,o::---,u:rackonte-updater:rw-,m::rwx /var/lib/rackonte
  for state_file in /var/lib/rackonte/monitoring.sqlite /var/lib/rackonte/monitoring.sqlite-wal /var/lib/rackonte/monitoring.sqlite-shm; do
    [[ -e "$state_file" ]] && setfacl -m u:rackonte-updater:rw- "$state_file"
  done
fi
if [[ -f ${release_dir}/lib/rackonte-updater.js ]]; then
  install -o root -g root -m 0644 "${release_dir}/lib/rackonte-updater.js" /usr/local/lib/rackonte-updater.js
fi
install -o root -g root -m 0644 "${release_dir}/deploy/systemd/rackonte.service" /etc/systemd/system/rackonte.service
install -o root -g root -m 0644 "${release_dir}/deploy/systemd/rackonte-provisioner.service" /etc/systemd/system/rackonte-provisioner.service
install -o root -g root -m 0644 "${release_dir}/deploy/systemd/rackonte-updater.service" /etc/systemd/system/rackonte-updater.service
if [[ -f ${release_dir}/deploy/polkit/50-rackonte-updater.rules ]]; then
  install -d -o root -g polkitd -m 0750 /etc/polkit-1/rules.d
  install -o root -g root -m 0644 "${release_dir}/deploy/polkit/50-rackonte-updater.rules" /etc/polkit-1/rules.d/50-rackonte-updater.rules
fi
if [[ -f /etc/rackonte/rackonte.env && -f /etc/rackonte/provisioner.env ]]; then
  install -d -o root -g root -m 0755 /etc/systemd/system/rackonte.service.d
  install -o root -g root -m 0644 "${release_dir}/deploy/systemd/rackonte-db-sharing.conf" /etc/systemd/system/rackonte.service.d/provisioning-db.conf
fi
systemctl daemon-reload
systemctl enable rackonte.service rackonte-updater.service
if [[ -f /etc/rackonte/provisioner.env ]]; then systemctl enable rackonte-provisioner.service; fi
echo "Coordinator installed. Start rackonte.service, rackonte-provisioner.service (optional) and rackonte-updater.service."
