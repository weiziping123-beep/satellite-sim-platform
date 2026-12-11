#!/usr/bin/env bash
# install.sh — OpenSAND 平台标准环境安装脚本（P2.6 交付物，维护窗口执行）
# ============================================================
# 作用：把 deploy/ 交付物安装到系统（特权代理 / sudoers / systemd / 桌面入口 /
#       ip_forward 持久化）。幂等：重复执行先备份既有文件再覆盖。
# 默认目标根 /opt/opensand、运行用户 opensand；当前生产环境迁移用：
#   sudo ./install.sh --root /home/zpwei/opensand --user zpwei --no-service
#   （--no-service：当前生产 server 由 warmup.sh/start.sh 管理，暂不接管 systemd）
#
# 红线：须 root 执行；只写下列路径，不触碰防火墙与其他系统配置；
#       代理白名单/防拼接机制零改动（仅注入 ROOT 路径）。
set -euo pipefail

ROOT="/opt/opensand"; USER_RUN="opensand"; NO_SERVICE=0
while [ $# -gt 0 ]; do case "$1" in
  --root) ROOT="$2"; shift 2 ;;
  --user) USER_RUN="$2"; shift 2 ;;
  --no-service) NO_SERVICE=1; shift ;;
  *) echo "未知参数 $1（可用: --root <路径> --user <用户> --no-service）"; exit 1 ;;
esac; done

[ "$(id -u)" = 0 ] || { echo "须 root 执行（sudo ./install.sh …）"; exit 1; }
[ -d "$ROOT/ethernet2" ] || { echo "FATAL: $ROOT 下无 ethernet2/（--root 指向项目根）"; exit 1; }
echo "== 安装目标: ROOT=$ROOT USER=$USER_RUN no_service=$NO_SERVICE =="

ts() { date +%Y%m%d-%H%M%S; }

# 1) 特权代理（源脚本注入固定 ROOT 后安装；行为等价 v1.4.0，仅路径解析变化）
install -d /usr/local/sbin
[ -f /usr/local/sbin/opensand-platform-agent ] && cp -a /usr/local/sbin/opensand-platform-agent "/usr/local/sbin/opensand-platform-agent.bak-$(ts)"
sed "s|^_P2_ROOT_DIR__=.*|_P2_ROOT_DIR__=\"$ROOT\"|" "$ROOT/test-platform/collector/agent.sh" > /tmp/opensand-platform-agent.$$
install -o root -g root -m 0755 /tmp/opensand-platform-agent.$$ /usr/local/sbin/opensand-platform-agent
rm -f /tmp/opensand-platform-agent.$$
echo "  ✓ 特权代理已安装（ROOT 注入 $ROOT；审计日志 /var/log/opensand-platform-agent.log）"

# 2) sudoers：单条 NOPASSWD 精确授权（最小权限；只授权代理二进制本身）
cat > /tmp/opensand-sudoers.$$ <<EOF
$USER_RUN ALL=(root) NOPASSWD: /usr/local/sbin/opensand-platform-agent
EOF
visudo -cf /tmp/opensand-sudoers.$$ >/dev/null || { echo "sudoers 语法校验失败，未安装"; exit 1; }
install -o root -g root -m 0440 /tmp/opensand-sudoers.$$ /etc/sudoers.d/opensand-platform-agent
rm -f /tmp/opensand-sudoers.$$
echo "  ✓ sudoers 已安装（$USER_RUN 单条 NOPASSWD：仅 opensand-platform-agent）"

# 3) ip_forward 持久化（P1 未决项 C6；不设则重启后 netns 转发失效）
install -d /etc/sysctl.d
cat > /etc/sysctl.d/99-opensand-forward.conf <<EOF
# OpenSAND 仿真平台：netns/veth 转发（P2.3 持久化）
net.ipv4.ip_forward = 1
EOF
sysctl -w net.ipv4.ip_forward=1 >/dev/null
echo "  ✓ ip_forward 已持久化（/etc/sysctl.d/99-opensand-forward.conf）"

# 4) systemd 服务（可选；--no-service 跳过——现网 warmup.sh 管理模式）
if [ "$NO_SERVICE" = 0 ]; then
  sed -e "s|^User=.*|User=$USER_RUN|" -e "s|^Group=.*|Group=$USER_RUN|" \
      -e "s|^WorkingDirectory=.*|WorkingDirectory=$ROOT/test-platform|" \
      -e "s|^Environment=OPENSAND_ROOT=.*|Environment=OPENSAND_ROOT=$ROOT|" \
      "$ROOT/test-platform/deploy/opensand-platform.service" > /tmp/opensand-platform.service.$$
  install -o root -g root -m 0644 /tmp/opensand-platform.service.$$ /etc/systemd/system/opensand-platform.service
  rm -f /tmp/opensand-platform.service.$$
  systemctl daemon-reload
  systemctl enable opensand-platform
  echo "  ✓ systemd 服务已安装并 enable（enable --now 须维护窗口执行）"
else
  echo "  - systemd 跳过（--no-service：warmup.sh 管理模式）"
fi

# 5) 桌面入口（登录用户级）
SUDO_USER_HOME="$(getent passwd "$SUDO_USER" | cut -d: -f6 || true)"
if [ -n "${SUDO_USER_HOME:-}" ]; then
  install -d "$SUDO_USER_HOME/.local/share/applications"
  sed "s|^Exec=.*|Exec=$ROOT/test-platform/warmup.sh|" \
      "$ROOT/test-platform/deploy/opensand-console.desktop" > "$SUDO_USER_HOME/.local/share/applications/opensand-console.desktop"
  chown "$SUDO_USER": "$SUDO_USER_HOME/.local/share/applications/opensand-console.desktop"
  echo "  ✓ 桌面入口已安装（$SUDO_USER 双击启动 warmup.sh）"
fi

echo "== 安装完成。验证：/usr/local/sbin/opensand-platform-agent selfcheck =="
