#!/bin/bash
# DVB-RCS2 卫星通信业务测试与性能分析平台 — 启动脚本（普通用户运行，无需 root）
# 用法:  ./start.sh [端口]     默认 8765
# 停止:  pkill -f "server.py $PORT"
cd "$(dirname "$0")"
# P2.2（2026-11-25）Python 标准化：显式系统解释器，不依赖 PATH 搜索结果
#（当前 PATH 首位为 TeleAgent 运行时 3.12，标准镜像/纯净环境以 /usr/bin/python3=3.10 为准）。
OPENSAND_PYTHON="${OPENSAND_PYTHON:-/usr/bin/python3}"


PORT="${1:-8765}"
if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/api/overview"; then
  echo "平台已在运行: http://127.0.0.1:$PORT"
  exit 0
fi
mkdir -p data
nohup "$OPENSAND_PYTHON" backend/server.py "$PORT" > .temp/server.log 2>&1 &
echo "启动中… PID=$! 端口=$PORT"
sleep 2
if curl -s -m 3 -o /dev/null "http://127.0.0.1:$PORT/api/overview"; then
  echo "平台已就绪: http://127.0.0.1:$PORT"
  echo "数据导入:  python3 backend/ingest.py   （自动扫描 archive/tasks，幂等）"
  echo "执行测试:  sudo python3 collector/capture_test.py <ping|iperf3_tcp|iperf3_udp> <src> <dst> [时长] [速率]"
  echo "           随后重启平台或 POST /api/ingest 即可在页面看到新任务"
else
  echo "启动失败，查看 .temp/server.log"; exit 1
fi
