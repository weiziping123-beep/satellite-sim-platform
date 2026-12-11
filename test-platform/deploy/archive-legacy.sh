#!/usr/bin/env bash
# archive-legacy.sh — 历史产物归档脚本（P2.9 交付物，维护窗口执行；移动归档，绝不删除）
# ============================================================
# 依据 P1 审计：以下内容不进入发行镜像，先归档（mv 到归档区）再制作 OVA：
#   ① /usr/local/bin/opensand.bak-*     16 个开发迭代备份二进制（约 640MB）
#   ② test-platform/data/testviz.db     历史测试可视化库（2.5GB；归档后新库由 db.py 自动建表）
#   ③ opensandLogs/ 下超过保留期的历史日志与 CSV（实体运行中的活动文件自动跳过）
#   ④ test-platform/archive/tasks/ 历史 E2E 任务（可选 --tasks；默认保留在位）
# 用法: sudo ./archive-legacy.sh [--archive-dir /opt/opensand-archive] [--logs-days 30] [--tasks]
set -euo pipefail

ARCHIVE_DIR="${OPENSAND_ARCHIVE_DIR:-/opt/opensand-archive}"
LOGS_DAYS=30; WITH_TASKS=0
while [ $# -gt 0 ]; do case "$1" in
  --archive-dir) ARCHIVE_DIR="$2"; shift 2 ;;
  --logs-days) LOGS_DAYS="$2"; shift 2 ;;
  --tasks) WITH_TASKS=1; shift ;;
  *) echo "未知参数 $1"; exit 1 ;;
esac; done

ROOT="${OPENSAND_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
[ -d "$ROOT/ethernet2" ] || { echo "FATAL: 项目根无效（$ROOT 下无 ethernet2/）"; exit 1; }
mkdir -p "$ARCHIVE_DIR"/{bin-backups,db,logs,tasks}
echo "== 归档目标: $ARCHIVE_DIR（只移动，不删除）=="

n=0
for f in /usr/local/bin/opensand.bak-*; do
  [ -f "$f" ] || continue
  mv "$f" "$ARCHIVE_DIR/bin-backups/"; n=$((n+1))
done
echo "  ✓ 引擎备份二进制归档 $n 个"

if [ -f "$ROOT/test-platform/data/testviz.db" ]; then
  mv "$ROOT/test-platform/data/testviz.db" "$ARCHIVE_DIR/db/testviz.$(date +%Y%m%d-%H%M%S).db"
  echo "  ✓ testviz.db 已归档（下次启动由 db.py 自动建空库；历史任务页将显示为空，属预期）"
fi

n=0
find "$ROOT/opensandLogs" -type f \( -name '*.log' -o -name '*_0.csv' \) -mmin +$((LOGS_DAYS*1440)) 2>/dev/null | while read -r f; do
  # 活动 CSV 判定：对应实体在运行则跳过（以进程为准，不靠猜测）
  ent=$(basename "$f")
  case "$ent" in gw6_0.csv|gw6.log) pgrep -f "ethernet2/gw/" >/dev/null && exit 0 ;; esac
  case "$ent" in st?_0.csv|st?.log) pgrep -f "ethernet2/st${ent:2:1}/" >/dev/null && exit 0 ;; esac
  mv "$f" "$ARCHIVE_DIR/logs/"; n=$((n+1))
done
echo "  ✓ 超过 ${LOGS_DAYS} 天的历史日志/CSV 归档（活动文件自动跳过）"

if [ "$WITH_TASKS" = 1 ]; then
  mv "$ROOT/test-platform/archive/tasks" "$ARCHIVE_DIR/tasks/tasks.$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$ROOT/test-platform/archive/tasks"
  echo "  ✓ 历史 E2E 任务已归档"
fi
echo "== 归档完成；OVA 制作清单请排除 $ARCHIVE_DIR 与 .temp/、releases/ =="
