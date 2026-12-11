./open-v2.sh#!/usr/bin/env bash
set -u
cd "$(dirname "$0")"

OPENSAND_PYTHON="${OPENSAND_PYTHON:-/usr/bin/python3}"
PORT="${OPENSAND_PLATFORM_PORT:-8765}"
BASE="http://127.0.0.1:${PORT}"
TARGET_URL="${BASE}/v2"

# 1. server 未运行则后台秒起
if ! curl -s -o /dev/null -m 2 "${BASE}/api/overview"; then
  mkdir -p .temp
  LOG=".temp/server-v2-$(date +%Y%m%d-%H%M%S).log"
  setsid nohup "$OPENSAND_PYTHON" backend/server.py "$PORT" >"$LOG" 2>&1 </dev/null &
  for _ in $(seq 1 20); do
    sleep 0.5
    curl -s -o /dev/null -m 2 "${BASE}/api/overview" && break
  done
fi

# 2. 立刻打开浏览器直达 V2 网管（不阻塞、不等 3 分钟）
for c in xdg-open google-chrome firefox chromium-browser chromium; do
  if command -v "$c" >/dev/null 2>&1; then
    setsid nohup "$c" "$TARGET_URL" >/dev/null 2>&1 </dev/null &
    break
  fi
done

# 3. 后台幂等触发预热（若已就绪或正在预热则跳过；如只想进页面手动预热，可注释掉下面 5 行）
STATE=$(curl -s "${BASE}/api/warmup/status" | "$OPENSAND_PYTHON" -c "import json,sys; d=json.load(sys.stdin); print('skip' if d.get('ready') or d.get('status')=='running' else 'start')" 2>/dev/null || echo "skip")
if [ "$STATE" = "start" ]; then
  curl -s -X POST "${BASE}/api/warmup/start" -H "Content-Type: application/json" -d '{"confirm":true}' >/dev/null 2>&1 &
fi
