#!/bin/bash
# Install the independent audit on the VPS; does not change stock timer schedule.
set -euo pipefail
test "$(id -u)" -eq 0
test -r /opt/kilim/scripts/audit-catalog-live.cjs
runuser -u kilim -- test -w /opt/kilim/data
install -d /etc/systemd/system/kilim-stock.service.d
unit=/etc/systemd/system/kilim-catalog-audit.service
drop=/etc/systemd/system/kilim-stock.service.d/90-catalog-audit.conf
test ! -e "$unit" && test ! -e "$drop" || { echo "Existing configuration; inspect before replacing"; exit 1; }
cat > "$unit" <<'EOF'
[Unit]
Description=Kilim read-only catalog audit
[Service]
Type=oneshot
User=kilim
WorkingDirectory=/opt/kilim
Environment=SITE_URL=https://kilim.site
Environment=AUDIT_REPORT=/opt/kilim/data/.catalog-audit.json
ExecStart=/usr/bin/node /opt/kilim/scripts/audit-catalog-live.cjs
TimeoutStartSec=3h
Nice=10
EOF
cat > "$drop" <<'EOF'
[Service]
ExecStartPost=/usr/bin/systemctl --no-block start kilim-catalog-audit.service
EOF
systemd-analyze verify kilim-catalog-audit.service kilim-stock.service
systemctl daemon-reload
systemctl start --no-block kilim-catalog-audit.service
systemctl show kilim-stock.service -p ExecStartPost
systemctl show kilim-catalog-audit.service -p ActiveState -p SubState -p MainPID
