#!/usr/bin/env bash
# Browser tests (Playwright + Chromium) against the local isolated stand: in-memory database, synthetic owner key.
# Usage:  bash tests/e2e/run.sh            — all scenarios
#         bash tests/e2e/run.sh full stock — chosen scenarios
# Screenshots go to tests/e2e/out/ (ignored by git). Needs: npm i -g playwright && npx playwright install chromium
set -u
cd "$(dirname "$0")/../.."
OUT="$PWD/tests/e2e/out"; mkdir -p "$OUT"
node -e "require('sharp')({create:{width:600,height:800,channels:3,background:'#8a3b2a'}}).jpeg().toFile(require('node:path').resolve('tests/e2e/out/own.jpg'))"
MANAGER_PHONE="+7 978 000-00-00" MANAGER_TELEGRAM=mirazh_test node scripts/dev-server.cjs > "$OUT/dev-server.log" 2>&1 &
SERVER=$!; trap 'kill $SERVER 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null http://localhost:4180/ && break; sleep 0.5; done
LIST=("$@"); [ ${#LIST[@]} -eq 0 ] && LIST=(audit full new altyn8 reload2 csp msel msel-owner leads stock reply interior room hover rows guide search)
export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
for t in "${LIST[@]}"; do echo "=== $t"; timeout 240 node "tests/e2e/$t.cjs" "$OUT" 2>&1 | grep -v -i "warning\|trace-warnings"; done
