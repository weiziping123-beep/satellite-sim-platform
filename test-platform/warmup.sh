#!/usr/bin/env bash
# warmup.sh — OpenSAND 仿真平台一键启动
# ============================================================
# 用法：
#   ./warmup.sh            # server 未运行则拉起 → 发起预热 → 等就绪 → 打开浏览器进入控制台
#   ./warmup.sh --no-web   # 同上但不自动开浏览器（headless/远程）
#   ./warmup.sh --status   # 只查状态不开任何东西
#
# 幂等：server 已在跑不重复拉起；预热由后端编排（已在运行的实体自动跳过，不会重启/杀进程）。
# 出口码：0=就绪（或已就绪）  2=预热失败  3=server 启动失败
set -u
cd "$(dirname "$0")"
# P2.2（2026-11-25）Python 标准化：显式系统解释器，不依赖 PATH 搜索结果
#（当前 PATH 首位为 TeleAgent 运行时 3.12，标准镜像/纯净环境以 /usr/bin/python3=3.10 为准）。
OPENSAND_PYTHON="${OPENSAND_PYTHON:-/usr/bin/python3}"



PORT="${OPENSAND_PLATFORM_PORT:-8765}"
BASE="http://127.0.0.1:${PORT}"
OPEN_WEB=1
[ "${1:-}" = "--no-web" ] && OPEN_WEB=0
BROWSER_CMD=""

for c in xdg-open firefox google-chrome chromium-browser chromium; do
  command -v "$c" >/dev/null 2>&1 && { BROWSER_CMD="$c"; break; }
done

c_info()  { printf '\033[1;34m[%s]\033[0m %s\n' "$(date +%H:%M:%S)" "$*"; }
c_ok()    { printf '\033[1;32m[%s] ✓\033[0m %s\n' "$(date +%H:%M:%S)" "$*"; }
c_err()   { printf '\033[1;31m[%s] ✗\033[0m %s\n' "$(date +%H:%M:%S)" "$*"; }

# ---------- 1. server 存活检查（未运行则后台拉起） ----------
if curl -s -o /dev/null -m 2 "${BASE}/api/overview"; then
  c_ok "测试平台 server 已在运行（:${PORT}）"
else
  c_info "server 未运行，后台拉起…"
  LOG=".temp/server-warmup-$(date +%Y%m%d-%H%M%S).log"
  mkdir -p .temp
  nohup "$OPENSAND_PYTHON" backend/server.py "$PORT" >"$LOG" 2>&1 &
  SRV_PID=$!
  SRV_PID=$!
  ok=0
  for i in $(seq 1 20); do
    sleep 0.5
    if curl -s -o /dev/null -m 2 "${BASE}/api/overview"; then ok=1; break; fi
  done
  if [ "$ok" = 1 ]; then
    c_ok "server 已拉起（PID $SRV_PID，日志 $LOG）"
  else
    c_err "server 启动失败，日志尾部："; tail -20 "$LOG"
    exit 3
  fi
fi

# ---------- 2. 状态查询模式 ----------
if [ "${1:-}" = "--status" ]; then
  curl -s "${BASE}/api/warmup/status" | "$OPENSAND_PYTHON" -m json.tool
  exit 0
fi

# ---------- 3. 特权代理授权检查（未授权时给出指引，不硬闯） ----------
AUTH=$(curl -s "${BASE}/api/console/agents-status" | "$OPENSAND_PYTHON" -c "import json,sys; d=json.load(sys.stdin); print(1 if (d.get('agent') or {}).get('agent_authorized') else 0)" 2>/dev/null || echo 0)
if [ "$AUTH" != 1 ]; then
  c_info "特权代理未授权或状态未知；预热如失败请按控制台页指引添加 NOPASSWD 条目后重试。"
fi

# ---------- 4. 发起预热（后端编排：netns → 实体 → 注册 → ping 冒烟 → 探针确认） ----------
READY=$(curl -s "${BASE}/api/warmup/status" | "$OPENSAND_PYTHON" -c "import json,sys; print(1 if json.load(sys.stdin).get('ready') else 0)" 2>/dev/null || echo 0)
if [ "$READY" = 1 ]; then
  c_ok "系统已就绪（实体在线 · 探针数据新鲜），无需预热"
else
  c_info "发起预热编排（命名空间 → SAT → GW → ST×2 → 等注册 → ping 3s → 探针确认）…"
  R=$(curl -s -X POST "${BASE}/api/warmup/start" -H "Content-Type: application/json" -d '{"confirm":true}')
  echo "$R" | grep -q '"ok": *true' || { c_err "预热发起失败: $R"; exit 2; }

  # 轮询预热状态（最长 ~3.5 分钟：实体启动 4×(5~12s) + 注册 45s + ping 30s + 探针）
  deadline=$((SECONDS + 220))
  last_step=""
  while [ $SECONDS -lt $deadline ]; do
    sleep 3
    S=$(curl -s "${BASE}/api/warmup/status")
    ST=$(echo "$S" | "$OPENSAND_PYTHON" -c "import json,sys; print(json.load(sys.stdin).get('status',''))" 2>/dev/null)
    STEP=$(echo "$S" | "$OPENSAND_PYTHON" -c "import json,sys; print(json.load(sys.stdin).get('step',''))" 2>/dev/null)
    [ "$STEP" != "$last_step" ] && { c_info "… $STEP"; last_step="$STEP"; }
    if [ "$ST" = "done" ]; then break; fi
    if [ "$ST" = "failed" ]; then
      c_err "预热失败："
      curl -s "${BASE}/api/warmup/status" | "$OPENSAND_PYTHON" -c "
import json,sys
d=json.load(sys.stdin)
print('  失败步骤:', d.get('step'))
print('  原因:', d.get('error'))
print('  已完成步骤:')
for s in d.get('steps',[]): print('   ', '✓' if s['status']=='ok' else '·', s['name'], '—', s.get('detail','')[:80])"
      exit 2
    fi
  done
  if [ "$ST" != "done" ]; then c_err "预热超时（220s），可刷新页面查看状态"; exit 2; fi
  c_ok "预热完成：系统就绪"
fi

# ---------- 5. 打开浏览器进入平台 ----------
if [ "$OPEN_WEB" = 1 ]; then
  if [ -n "$BROWSER_CMD" ]; then
    c_info "打开浏览器：${BASE}/#/console"
    "$BROWSER_CMD" "${BASE}/#/console" >/dev/null 2>&1 || true
  else
    c_info "未找到浏览器命令，请手动访问：${BASE}/#/console"
  fi
fi

c_ok "完成。平台地址：${BASE}/ （控制台 #/console · 监控 #/monitor · 配置 #/params）"
exit 0
