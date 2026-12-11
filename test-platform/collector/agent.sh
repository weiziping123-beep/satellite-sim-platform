#!/bin/bash
# opensand-platform-agent — OpenSAND 控制台受限特权代理（源脚本）
#
# 安装（审查后由管理员执行）:
#   sudo install -o root -g root -m 0755 collector/agent.sh /usr/local/sbin/opensand-platform-agent
# sudoers（审查后由管理员手动添加，单条精确授权）:
#   zpwei ALL=(root) NOPASSWD: /usr/local/sbin/opensand-platform-agent
#
# 安全设计:
#  - set -euo pipefail；全程无 eval、无任意命令字符串；外部命令一律数组参数
#  - 动作白名单: selfcheck | init-netns | launch | stop
#                | netip | test-ping | test-server | test-client | test-stop
#                | video-start | video-stop | video-stats
#  - 测试动作只根据白名单实体 netns + 校验过的 IP/时长/间隔/报文/速率/端口构造固定数组命令，
#    在对应 netns 内执行；绝不执行用户传入的任意命令、绝无 shell 拼接
#  - 每个测试动作把启动的 PID 记入 /var/run/opensand-test-<task_id>.pids（root 0600）；
#    test-stop 只按该记录 TERM 对应 PID，绝不 pkill/killall，杜绝误杀
#  - 实体 stop 仅对确证包含 ethernet2/<confdir>/ 的 opensand 进程发 TERM
#  - 全部动作写审计日志 /var/log/opensand-platform-agent.log
#
# v1.6.0-video（P4-V1 视频链路传输对比）:
#  - 新增白名单动作 video-start / video-stop / video-stats
# v1.6.1-link（P4-V1 修订）:
#  - video-start 签名改为 <src_netns> <dst_netns> <mode> <loop> <video_path>：
#    发送端/接收端为任意在册实体（gw6 或 stN），两侧 netns + opensand_tap IP 真实在场校验
#    （动态发现 tap 地址，不硬编码）；src≠dst；dst_label 由实体名派生
#    单会话互斥（pidfile 存活检测）；FFmpeg 命令为固定数组（视频路径/码率/循环为仅有的变量，
#    且均已枚举/白名单化），输出走固定 FIFO/日志/UDP 目的，无任何用户可控片段进入命令行
#  - video-stop：只按 /var/run/opensand-video.pids 记录 TERM→2s→KILL→复验，绝不 pkill；
#    确保停止/超时后零僵尸残留
#  - video-stats：只读，各实体 opensand_tap 收发字节/包计数 + 视频进程存活（验收数据源）
#
# v1.4.0（TerminalLifecycle，docs/TerminalLifecycle/04）:
#  - 新增单实体网络资源白名单动作 add-st-netns <id> / del-st-netns <id>
#  - add 严格校验（id 1~254、目录存在、netns 不存在、opensand_dev/emu 桥存在）后
#    按 opensand-network create_entity 同规则建 netns/dev/emu veth/tap/管理路由；
#    逐步执行，任一步失败自动逆序回滚已建资源
#  - del 仅对确证 netns 存在且其内无 opensand 进程的 ST 执行；只删本实体资源，
#    不触碰 ip_forward、桥、其他 netns
set -euo pipefail
umask 077

readonly AGENT_VERSION="1.6.2"   # v1.5.0-p2 基础上新增 video-start/stop/stats 白名单动作（P4-V1）
# v1.6.2 修复（2026-12-04）：video-start 编码进程 txe 未重定向 stdout——继承代理 stdout
#   管道，subprocess.run 等 EOF 至会话结束 → 服务端 call_agent 60s 超时 → 启动必败。
#   txe 输出走 UDP（mpegts），stdout 无用途，重定向 /dev/null。
# P2.1（2026-11-25）：ROOT_DIR 解耦个人路径——
#   源脚本形态：OPENSAND_ROOT 环境变量优先；未设置时按本文件相对布局自动推断
#   （collector/ 位于 test-platform/ 下，项目根 = 上两级）。
#   安装形态：install.sh 安装到 /usr/local/sbin/ 时将 __P2_ROOT_DIR__ 占位符替换为
#   标准镜像路径（OVA 标准 /opt/opensand；当前生产环境安装脚本按需替换为现状路径）。
#   sudo 调用会重置环境变量（env_reset），安装版不依赖 env，以替换后的固定值为准。
_P2_ROOT_DIR__="${OPENSAND_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
if [[ ! -d "$_P2_ROOT_DIR__/ethernet2" ]]; then
  printf 'agent: 项目根 %s 无效（缺少 ethernet2/，OPENSAND_ROOT=%s）\n' "$_P2_ROOT_DIR__" "${OPENSAND_ROOT:-未设置}" >&2
  printf '{"status":"error","action":"selfcheck","reason":"ROOT_DIR invalid: %s"}\n' "$_P2_ROOT_DIR__"
  exit 2
fi
readonly ROOT_DIR="$_P2_ROOT_DIR__"
readonly ET2="$ROOT_DIR/ethernet2"
readonly NET_AGENT="/usr/local/bin/opensand-network"
readonly OPENSAND_BIN="/usr/local/bin/opensand"
readonly AUDIT_LOG="/var/log/opensand-platform-agent.log"
readonly MGMT_NET="192.168.240.0/24"
readonly MGMT_GW="192.168.100.100"
readonly TEST_RUN_DIR="/var/run/opensand-test"

readonly TEST_PORT_MIN=1024  TEST_PORT_MAX=49150
readonly TEST_MAX_COUNT=3600
readonly TEST_MAX_DURATION_S=3600
readonly TEST_MIN_DURATION_S=1
readonly TEST_MAX_SIZE=1400
readonly TEST_MAX_INTERVAL_S=60
readonly TEST_MIN_INTERVAL_S=1
readonly TEST_UDP_LEN_MAX=1472   # 以太网 MTU1500 − IP/UDP 头 28，不 IP 分片安全范围
readonly TEST_TCP_LEN_MAX=65536  # TCP 写块（-l）上限（保守白名单；iperf3 默认 128K）
readonly TEST_MAX_RATE="100M"    # rate 传 0 时的回退速率（对齐 tester.py UDP_RATE_LIMIT 上限）

# ---- P4-V1 视频链路传输对比（受控动作常量；端口/IP 为任务规定的固定值，不开放任意端口/地址）----
readonly VIDEO_PORT=5600
readonly VIDEO_SHM="/dev/shm/opensand-video"
readonly VIDEO_PIDFILE="/var/run/opensand-video.pids"
readonly VIDEO_UPLOADS="$ROOT_DIR/test-platform/.temp/video-demo/uploads"
readonly VIDEO_FONT="/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
readonly VIDEO_MAX_BYTES=104857600   # 100MB 上限（与后端 video.py MAX_UPLOAD 一致）

log() { { printf '%s agent[%s] %s\n' "$(date '+%F %T')" "$$" "$*" >>"$AUDIT_LOG"; } 2>/dev/null || true; }
json_arr() { local out="" e; for e in "$@"; do out+="${out:+,}\"$e\""; done; printf '[%s]' "$out"; }
json_err() { log "ERROR($ACTION): $1"; printf '{"status":"error","action":"%s","reason":"%s"}\n' "${ACTION:-?}" "$1"; exit 1; }
require_root() { [[ ${EUID:-$(id -u)} -eq 0 ]] || json_err "agent requires root (via sudo)"; }
netns_exists() { ip netns list | awk '{print $1}' | grep -qx "$1"; }
int_is() { [[ "$1" =~ ^[0-9]+$ ]]; }
float_is() { [[ "$1" =~ ^[0-9]+(\.[0-9]+)?$ ]]; }
pidfile_of() { echo "$TEST_RUN_DIR/$1.pids"; }

# ---- 实体 ID 发现 ----
gw_id="$(grep -a '^GW_ID=' "$ET2/gw/Makefile" 2>/dev/null | head -1 | cut -d= -f2 || true)"
sat_id="$(grep -a '^SAT_ID=' "$ET2/sat/Makefile" 2>/dev/null | head -1 | cut -d= -f2 || true)"
[[ "$gw_id"  =~ ^[0-9]+$ ]] || { printf '{"status":"error","reason":"cannot read GW_ID"}\n'; exit 1; }
[[ "$sat_id" =~ ^[0-9]+$ ]] || { printf '{"status":"error","reason":"cannot read SAT_ID"}\n'; exit 1; }
GW_NETNS="gw${gw_id}"; SAT_NETNS="sat${sat_id}"
st_dirs() { ls -d "$ET2"/st[0-9]* 2>/dev/null | xargs -r -n1 basename; }
test_netns_list() { { printf '%s\n' "$GW_NETNS"; st_dirs; } | grep -v '^$'; }
netns_in_test() { local n="$1"; [[ -n "$n" ]] && netns_exists "$n" && test_netns_list | grep -qx "$n"; }

netns_ips_of() { ip netns exec "$1" ip -4 -o addr show 2>/dev/null \
    | awk '{for(i=1;i<=NF;i++) if($i=="inet"){gsub(/\/.*/,"",$(i+1)); print $(i+1)}}'; }
valid_ip_dst() { local ip="$1" n
  [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  for n in $(test_netns_list); do
    netns_ips_of "$n" | grep -qx "$ip" && return 0
  done
  return 1
}

# ---- 实体启动/停止（既有能力）----
ENT_CONFDIR=""; ENT_NETNS=""; ENT_FAIL=""
resolve_entity() { ENT_CONFDIR=""; ENT_NETNS=""; ENT_FAIL=""
  case "$1" in
    sat) if [[ "$2" == "$sat_id" ]]; then ENT_CONFDIR="sat"; ENT_NETNS="$SAT_NETNS"; return 0; fi ;;
    gw)  if [[ "$2" == "$gw_id" ]];  then ENT_CONFDIR="gw";  ENT_NETNS="$GW_NETNS";  return 0; fi ;;
    st)  if [[ "$2" =~ ^[0-9]+$ ]] && [[ -d "$ET2/st$2" ]]; then ENT_CONFDIR="st$2"; ENT_NETNS="st$2"; return 0; fi ;;
    *)   ENT_FAIL="kind 必须是 sat|gw|st"; return 1 ;;
  esac
  ENT_FAIL="非法实体 $1 id '$2'"; return 1
}
running_pid() { local pid args
  for pid in $(ip netns pids "$1" 2>/dev/null); do
    args="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    if [[ "$args" == "$OPENSAND_BIN -v"* && "$args" == *"ethernet2/$2/"* ]]; then echo "$pid"; return 0; fi
  done; return 0
}
preflight_files() { local d="$ET2/$1"
  [[ -f "$d/topology_updated.xml" ]]       || json_err "missing $d/topology_updated.xml"
  [[ -f "$d/infrastructure_updated.xml" ]] || json_err "missing $d/infrastructure_updated.xml"
  [[ -x "$OPENSAND_BIN" ]]                 || json_err "opensand binary missing"
}
launch_entity() { local kind="$1" id="$2" confdir netns pid
  resolve_entity "$kind" "$id" || json_err "$ENT_FAIL"
  confdir="$ENT_CONFDIR"; netns="$ENT_NETNS"
  netns_exists "$netns" || json_err "netns $netns 不存在（先执行 init-netns）"
  preflight_files "$confdir"
  pid="$(running_pid "$netns" "$confdir")"
  if [[ -n "$pid" ]]; then printf '{"status":"skipped","action":"launch-%s%s","reason":"already running","pid":%s}\n' "$kind" "$id" "$pid"; return 0; fi
  local cmdline=(env -u SUDO_USER "$NET_AGENT" launch "$kind" "$id" \
    "$ET2/$confdir/topology_updated.xml" "$ET2/$confdir/infrastructure_updated.xml")
  local prof="$ET2/$confdir/profile.xml"
  [[ "$kind" != "sat" && -f "$prof" ]] && cmdline+=("$prof")
  local llog="/tmp/opensand-launch-$netns.log"
  ( umask 022; setsid nohup "${cmdline[@]}" >"$llog" 2>&1 </dev/null & )
  local i; for i in 1 2 3 4 5; do sleep 1; pid="$(running_pid "$netns" "$confdir")"; [[ -n "$pid" ]] && break; done
  if [[ -n "$pid" ]]; then log "launched $kind$id pid=$pid log=$llog"
    printf '{"status":"ok","action":"launch-%s%s","pid":%s,"log":"%s"}\n' "$kind" "$id" "$pid" "$llog"
  else log "launch FAILED $kind$id"; printf '{"status":"error","action":"launch-%s%s","reason":"process not running after 5s"}\n' "$kind" "$id"; exit 1; fi
}
stop_entity() { local kind="$1" id="$2" confdir netns pid i
  resolve_entity "$kind" "$id" || json_err "$ENT_FAIL"
  netns_exists "$ENT_NETNS" || json_err "netns $ENT_NETNS 不存在"
  pid="$(running_pid "$ENT_NETNS" "$ENT_CONFDIR")"
  if [[ -z "$pid" ]]; then printf '{"status":"skipped","action":"stop-%s%s","reason":"not running"}\n' "$kind" "$id"; return 0; fi
  kill -TERM "$pid"
  for i in 1 2 3 4 5; do sleep 1; ps -p "$pid" -o pid= >/dev/null 2>&1 || break; done
  if ps -p "$pid" -o pid= >/dev/null 2>&1; then
    log "stop: TERM 未生效 pid=$pid（未强杀）"
    printf '{"status":"error","action":"stop-%s-%s","reason":"进程在 SIGTERM 后 5 秒仍在运行，未强杀","pid":%s}\n' "$kind" "$id" "$pid"; exit 1
  fi
  log "stopped $kind-$id pid=$pid"
  printf '{"status":"ok","action":"stop-%s-%s","pid":%s}\n' "$kind" "$id" "$pid"
}
init_netns() { local present=() absent=() n st_id st_ids=()
  while read -r n; do if netns_exists "$n"; then present+=("$n"); else absent+=("$n"); fi; done \
    < <(printf '%s\n%s\n' "$SAT_NETNS" "$GW_NETNS"; st_dirs)
  if (( ${#absent[@]} == 0 )); then printf '{"status":"skipped","action":"init-netns","reason":"all netns already present"}\n'; return 0; fi
  if (( ${#present[@]} > 0 )); then
    printf '{"status":"blocked","action":"init-netns","reason":"部分命名空间已存在，拒绝自动补建，需人工确认","present":%s,"absent":%s}\n' \
      "$(json_arr "${present[@]}")" "$(json_arr "${absent[@]}")"; exit 1
  fi
  for n in $(st_dirs); do st_ids+=("${n#st}"); done
  sysctl -w net.ipv4.ip_forward=1 >/dev/null
  local setup_args=(setup -g "$gw_id" -s "$sat_id" -t); setup_args+=("${st_ids[@]}")
  "$NET_AGENT" "${setup_args[@]}" >/dev/null
  local all=("sat${sat_id}" "gw${gw_id}") created=()
  for n in "${all[@]}" $(st_dirs); do
    ip netns exec "$n" ip route replace "$MGMT_NET" via "$MGMT_GW"
    netns_exists "$n" && created+=("$n") || json_err "netns $n 创建后校验失败"
  done
  log "init-netns done: created=${created[*]}"
  printf '{"status":"ok","action":"init-netns","created":%s,"routes_added":true,"ip_forward":true}\n' "$(json_arr "${created[@]}")"
}

# ---- v1.4.0 TerminalLifecycle：单实体网络资源增删（docs/TerminalLifecycle/04 §2）----
st_netns_sanity() { # <id> —— id 基础校验（数字/范围/预留/目录）
  local id="$1"
  int_is "$id" || json_err "st_id 必须是数字"
  (( id >= 1 && id <= 254 )) || json_err "st_id 超范围（1~254）"
  [[ "$id" != "$gw_id" && "$id" != "$sat_id" ]] || json_err "st_id 与 GW/SAT 预留冲突"
  [[ -d "$ET2/st$id" ]] || json_err "目录 ethernet2/st$id 不存在（先完成配置生成）"
}

add_st_netns() { local id="$1" n dev_lo emu_lo mac dev_ip emu_ip tap_ip done_steps
  require_root
  st_netns_sanity "$id"
  n="st$id"
  netns_exists "$n" && json_err "netns $n 已存在（如需全量重建用 init-netns）"
  ip link show opensand_dev  >/dev/null 2>&1 || json_err "opensand_dev 桥不存在（先执行 init-netns）"
  ip link show opensand_emu >/dev/null 2>&1 || json_err "opensand_emu 桥不存在（先执行 init-netns）"
  dev_lo="dev_lo_$n"; emu_lo="emu_lo_$n"
  mac="$(printf '00:00:00:00:00:%02X' "$((id + 1))")"
  dev_ip="192.168.100.$((id + 1))"; emu_ip="192.168.18.$((id + 1))"; tap_ip="192.168.63.$id"
  done_steps=("")
  netns_add_rollback() { local s
    for s in $(printf '%s\n' "${done_steps[@]:-}" | tac); do
      case "$s" in
        route)   ip -n "$n" route del "$MGMT_NET" via "$MGMT_GW" 2>/dev/null || true ;;
        tap)     ip -n "$n" link del opensand_tap 2>/dev/null || true ;;
        emu_ns)  ip -n "$n" link del "emu_$n" 2>/dev/null || true ;;
        emu_lo)  ip link del "$emu_lo" 2>/dev/null || true ;;
        dev_ns)  ip -n "$n" link del "dev_$n" 2>/dev/null || true ;;
        dev_lo)  ip link del "$dev_lo" 2>/dev/null || true ;;
        netns)   ip netns del "$n" 2>/dev/null || true ;;
      esac
    done
    log "add-st-netns id=$id FAILED+rolled_back"
  }
  step() { # <标签> <cmd...> —— 逐步执行，失败即回滚
    local tag="$1"; shift
    if ! "$@"; then netns_add_rollback; json_err "步骤 $tag 失败（已逆序回滚已建资源）"
    fi
    done_steps+=("$tag")
  }
  # 执行序列（与 opensand-network create_entity 同规则；数组参数零拼接）
  step netns    ip netns add "$n"
  step lo_up   ip -n "$n" link set lo up
  step dev_pair ip link add "dev_$n" type veth peer name "$dev_lo"
  step dev_move ip link set "dev_$n" netns "$n"
  step dev_addr ip -n "$n" addr add "$dev_ip/24" dev "dev_$n"
  step dev_br   ip link set "$dev_lo" master opensand_dev
  step dev_lo_up ip link set "$dev_lo" up
  step dev_up   ip -n "$n" link set "dev_$n" up
  step emu_pair ip link add "emu_$n" type veth peer name "$emu_lo"
  step emu_move ip link set "emu_$n" netns "$n"
  step emu_addr ip -n "$n" addr add "$emu_ip/24" dev "emu_$n"
  step emu_br   ip link set "$emu_lo" master opensand_emu
  step emu_lo_up ip link set "$emu_lo" up
  step emu_up   ip -n "$n" link set "emu_$n" up
  step tap_add ip -n "$n" tuntap add mode tap opensand_tap
  step tap_mac ip -n "$n" link set opensand_tap address "$mac"
  step tap_addr ip -n "$n" addr add "$tap_ip/24" dev opensand_tap
  step tap_up   ip -n "$n" link set opensand_tap up
  step route    ip -n "$n" route replace "$MGMT_NET" via "$MGMT_GW"
  # 成功校验：接口与地址齐备
  netns_exists "$n" || json_err "校验失败：netns 未建成"
  ip -n "$n" link show "dev_$n" >/dev/null 2>&1 || json_err "校验失败：dev 接口缺失"
  ip -n "$n" link show "emu_$n" >/dev/null 2>&1 || json_err "校验失败：emu 接口缺失"
  ip -n "$n" link show opensand_tap >/dev/null 2>&1 || json_err "校验失败：tap 缺失"
  ip -n "$n" addr show dev "dev_$n" | grep -q "$dev_ip" || json_err "校验失败：dev 地址缺失"
  ip -n "$n" addr show dev "emu_$n" | grep -q "$emu_ip" || json_err "校验失败：emu 地址缺失"
  ip -n "$n" addr show dev opensand_tap | grep -q "$tap_ip" || json_err "校验失败：tap 地址缺失"
  log "add-st-netns id=$id ok (dev=$dev_ip emu=$emu_ip tap=$tap_ip mac=$mac)"
  printf '{"status":"ok","action":"add-st-netns","netns":"%s","dev_ip":"%s","emu_ip":"%s","tap_ip":"%s","mac":"%s"}\n' \
    "$n" "$dev_ip" "$emu_ip" "$tap_ip" "$mac"
}

del_st_netns() { local id="$1" n p args
  require_root
  st_netns_sanity "$id"
  n="st$id"
  netns_exists "$n" || { printf '{"status":"skipped","action":"del-st-netns","reason":"netns %s 不存在"}\n' "$n"; return 0; }
  for p in $(ip netns pids "$n" 2>/dev/null); do
    args="$(ps -o args= -p "$p" 2>/dev/null || true)"
    if [[ "$args" == "$OPENSAND_BIN -v"* ]]; then
      json_err "netns $n 内有 opensand 进程（pid $p）——先执行 stop"
    fi
  done
  ip netns del "$n"
  ip link del "dev_lo_$n" 2>/dev/null || true   # netns 删除后根侧对端可能自动消失，幂等清理
  ip link del "emu_lo_$n" 2>/dev/null || true
  netns_exists "$n" && json_err "校验失败：netns 仍存在"
  ip link show "dev_lo_$n" >/dev/null 2>&1 && json_err "校验失败：dev_lo 残留"
  ip link show "emu_lo_$n" >/dev/null 2>&1 && json_err "校验失败：emu_lo 残留"
  log "del-st-netns id=$id ok"
  printf '{"status":"ok","action":"del-st-netns","netns":"%s"}\n' "$n"
}

# ==================== 业务测试（root 侧，受控动作）====================
netip() { require_root; local n out="" first=1
  for n in $(test_netns_list); do
    local ips; ips="$(netns_ips_of "$n" | paste -sd, -)"
    [[ $first -eq 1 ]] && first=0 || out="$out,"
    out="$out\"$n\":\"$ips\""
  done
  printf '{"status":"ok","action":"netip","entities":{%s}}\n' "$out"
}

# 校验 0<interval<=上限（支持小数）
interval_ok() { float_is "$1" || return 1; awk -v v="$1" -v hi="$TEST_MAX_INTERVAL_S" 'BEGIN{exit !(v>0 && v<=hi)}'; }

test_ping() { # <task> <netns> <dst_ip> <count> <interval_s> <size> <outfile>
  require_root
  mkdir -p "$TEST_RUN_DIR" 2>/dev/null || json_err "无法创建测试记录目录 $TEST_RUN_DIR"
  local task="$1" netns="$2" dst="$3" count="$4" iv="$5" size="$6" out="$7"
  int_is "$count" && (( count >= 1 && count <= TEST_MAX_COUNT )) || json_err "count 非法/超上限"
  interval_ok "$iv" || json_err "interval 非法"
  int_is "$size" && (( size >= 0 && size <= TEST_MAX_SIZE )) || json_err "size 非法/超上限"
  netns_in_test "$netns" || json_err "netns '$netns' 不在测试实体白名单"
  valid_ip_dst "$dst" || json_err "目标 IP '$dst' 不在已知实体地址内"
  local pid
  ip netns exec "$netns" ping -c "$count" -i "$iv" -s "$size" -W 3 "$dst" >"$out" 2>&1 &
  pid=$!; echo "$pid" >> "$(pidfile_of "$task")"
  chmod 0644 "$out" 2>/dev/null || true
  log "test-ping task=$task netns=$netns dst=$dst count=$count pid=$pid"
  printf '{"status":"ok","action":"test-ping","task":"%s","pid":%s,"outfile":"%s"}\n' "$task" "$pid" "$out"
}

test_server() { require_root  # <task> <netns> <port> <tcp|udp> <outfile>
  mkdir -p "$TEST_RUN_DIR" 2>/dev/null || json_err "无法创建测试记录目录 $TEST_RUN_DIR"
  local task="$1" netns="$2" port="$3" proto="$4" outfile="$5"
  int_is "$port" && (( port >= TEST_PORT_MIN && port <= TEST_PORT_MAX )) || json_err "port 非法/超范围"
  [[ "$proto" == "tcp" || "$proto" == "udp" ]] || json_err "proto 仅 tcp|udp"
  netns_in_test "$netns" || json_err "netns '$netns' 不在测试实体白名单"
  local pid cmd=(ip netns exec "$netns" iperf3 -s -p "$port")
  # 注意: -u/--udp 是 iperf3 的 client-only 选项；UDP server 无需也不可加。
  #       client 以 -u 连接时，server 自动切到 UDP 模式。
  cmd+=(-1 --forceflush)
  "${cmd[@]}" >"$outfile" 2>&1 &
  pid=$!; echo "$pid" >> "$(pidfile_of "$task")"
  chmod 0644 "$outfile" 2>/dev/null || true
  log "test-server task=$task netns=$netns port=$port proto=$proto pid=$pid"
  printf '{"status":"ok","action":"test-server","task":"%s","pid":%s,"outfile":"%s"}\n' "$task" "$pid" "$outfile"
}

test_client() { require_root  # <task> <netns> <dst_ip> <port> <tcp|udp> <dur_s> <rate> <report_interval> <outfile> [len]
  mkdir -p "$TEST_RUN_DIR" 2>/dev/null || json_err "无法创建测试记录目录 $TEST_RUN_DIR"
  local task="$1" netns="$2" dst="$3" port="$4" proto="$5" dur="$6" rate="$7" rep="$8" outfile="$9" len="${10:-}"
  int_is "$port" && (( port >= TEST_PORT_MIN && port <= TEST_PORT_MAX )) || json_err "端口非法"
  int_is "$dur" && (( dur >= TEST_MIN_DURATION_S && dur <= TEST_MAX_DURATION_S )) || json_err "duration 非法/超上限"
  int_is "$rep" && (( rep >= TEST_MIN_INTERVAL_S && rep <= TEST_MAX_INTERVAL_S )) || json_err "interval 非法"
  netns_in_test "$netns" || json_err "netns '$netns' 不在测试实体白名单"
  valid_ip_dst "$dst" || json_err "目标 IP '$dst' 不在已知实体地址内"
  [[ "$proto" == "tcp" || "$proto" == "udp" ]] || json_err "proto 仅 tcp|udp"
  local cmd=(ip netns exec "$netns" iperf3 -c "$dst" -p "$port" -t "$dur" -i "$rep")
  if [[ "$proto" == "udp" ]]; then
    if [[ "$rate" == "0" ]]; then rate="$TEST_MAX_RATE"; fi
    cmd+=(-u -b "$rate")
  fi
  # v1.3.0: 显式报文长度（-l）：UDP = 单个 UDP 报文净荷（8~1472，避免 IP 分片）；
  # TCP = 应用层写块大小（8~65536，非空口报文长——空口报文长由 MSS/分片决定）。
  # 空 = iperf3 默认（UDP 动态适配 / TCP 128K）。
  if [[ -n "$len" ]]; then
    if [[ "$proto" == "udp" ]]; then
      int_is "$len" && (( len >= 8 && len <= TEST_UDP_LEN_MAX )) || json_err "udp 报文长度非法（8~1472 字节）"
    else
      int_is "$len" && (( len >= 8 && len <= TEST_TCP_LEN_MAX )) || json_err "tcp 写块长度非法（8~65536 字节）"
    fi
    cmd+=(-l "$len")
  fi
  cmd+=(--forceflush)
  "${cmd[@]}" >"$outfile" 2>&1 &
  pid=$!; echo "$pid" >> "$(pidfile_of "$task")"
  chmod 0644 "$outfile" 2>/dev/null || true
  log "test-client task=$task netns=$netns dst=$dst port=$port proto=$proto dur=${dur}s len=${len:-default} pid=$pid"
  printf '{"status":"ok","action":"test-client","task":"%s","pid":%s,"outfile":"%s"}\n' "$task" "$pid" "$outfile"
}

test_stop() { require_root  # <task_id>
  local task="$1" pf pid
  local left=""
  pf="$(pidfile_of "$task")"
  [[ -d "$TEST_RUN_DIR" ]] || { printf '{"status":"ok","action":"test-stop","task":"%s","reason":"无记录目录"}\n' "$task"; return 0; }
  if [[ ! -f "$pf" ]]; then printf '{"status":"ok","action":"test-stop","task":"%s","reason":"无进程记录"}\n' "$task"; return 0; fi
  # 先 TERM 全部记录 PID（只针对本任务；绝不 pkill）
  while read -r pid; do int_is "$pid" || continue
    ps -p "$pid" -o pid= >/dev/null 2>&1 && kill -TERM "$pid" 2>/dev/null || true
  done < "$pf"
  sleep 3
  # 复查是否全部退出
  while read -r pid; do int_is "$pid" || continue
    ps -p "$pid" -o pid= >/dev/null 2>&1 && left+="$pid "
  done < "$pf"
  if [[ -n "${left:-}" ]]; then log "test-stop: 未退 pid=$left"; printf '{"status":"error","action":"test-stop","task":"%s","reason":"进程未退，未强杀","remaining":"%s"}\n' "$task" "${left% }"; exit 1; fi
  rm -f "$pf"
  log "test-stop task=$task done"
  printf '{"status":"ok","action":"test-stop","task":"%s"}\n' "$task"
}

# ==================== P4-V1 视频链路传输对比（root 侧，受控动作）====================
video_tap_ip_ok() { # <netns> <ip> —— netns 存在且其 opensand_tap 真实持有该 IP
  [[ -n "$1" && -n "$2" ]] || return 1
  netns_exists "$1" || return 1
  ip -n "$1" addr show opensand_tap 2>/dev/null | grep -qw "$2"
}
netns_tap_ip() { # <netns> —— 输出 opensand_tap 的 192.168.63.x 地址（无则空）
  [[ -n "$1" ]] || return 0
  ip -n "$1" addr show opensand_tap 2>/dev/null \
    | grep -o '192\.168\.63\.[0-9]*' | head -1 || true
}
known_video_netns() { # <netns> —— 视频实体白名单（gw6 或 stN 且配置目录在册）
  [[ "$1" == "$GW_NETNS" ]] && return 0
  [[ "$1" =~ ^st[0-9]+$ ]] && [[ -d "$ET2/$1" ]] && return 0
  return 1
}
video_label_of() { # <netns> —— 实体显示名（GW-6 / ST-N）
  if [[ "$1" == "$GW_NETNS" ]]; then printf 'GW-%s' "${GW_NETNS#gw}"; return 0; fi
  printf 'ST-%s' "${1#st}"
}

video_pids_alive() { # 输出存活视频进程 PID 列表（按 pidfile 记录，绝不 pkill）
  local pid out=""
  [[ -f "$VIDEO_PIDFILE" ]] || { printf ''; return 0; }
  while read -r pid; do int_is "$pid" || continue
    ps -p "$pid" -o pid= >/dev/null 2>&1 && out+="$pid "
  done < "$VIDEO_PIDFILE"
  printf '%s' "${out% }"
}

video_start() { # <src_netns> <dst_netns> <mode> <loop> <video_path>
  require_root
  local src_netns="$1" dst_netns="$2" mode="$3" loop="$4" vpath="$5"
  local src_ip dst_ip src_label dst_label
  known_video_netns "$src_netns" || json_err "非法发送端 '$src_netns'（白名单: gw6 或 stN 实体）"
  known_video_netns "$dst_netns" || json_err "非法接收端 '$dst_netns'（白名单: gw6 或 stN 实体）"
  [[ "$src_netns" != "$dst_netns" ]] || json_err "发送端与接收端不能相同"
  src_ip="$(netns_tap_ip "$src_netns")"
  dst_ip="$(netns_tap_ip "$dst_netns")"
  [[ -n "$src_ip" ]] || json_err "发送端 $src_netns 未运行或 opensand_tap 无 192.168.63.x 地址（先预热并启动实体）"
  [[ -n "$dst_ip" ]] || json_err "接收端 $dst_netns 未运行或 opensand_tap 无 192.168.63.x 地址（先预热并启动实体）"
  src_label="$(video_label_of "$src_netns")"; dst_label="$(video_label_of "$dst_netns")"
  case "$mode" in
    h264-300|h264-800|h264-1500|h264-3000|h264-5000|h265-500|h265-800|h265-3000|h265-5000|crf-lossless) ;;
    *) json_err "非法压缩策略 '$mode'（白名单: h264-300|h264-800|h264-1500|h264-3000|h264-5000|h265-500|h265-800|h265-3000|h265-5000|crf-lossless）" ;;
  esac
  [[ "$loop" == "0" || "$loop" == "1" ]] || json_err "loop 需为 0|1"
  # 视频路径：realpath 后必须落在 uploads 白名单目录内且为 .mp4（防穿越/symlink 逃逸）
  local real sz
  real="$(realpath -m -- "$vpath" 2>/dev/null || true)"
  [[ "$real" == "$VIDEO_UPLOADS"/*.mp4 ]] || json_err "视频路径必须在 $VIDEO_UPLOADS 内且为 .mp4"
  [[ -f "$real" && -r "$real" ]] || json_err "视频文件不存在或不可读: $real"
  sz="$(stat -c%s -- "$real" 2>/dev/null || echo 0)"
  (( sz > 0 && sz <= VIDEO_MAX_BYTES )) || json_err "视频大小需在 (0, 100MB] 区间"
  # 单会话互斥
  local alive; alive="$(video_pids_alive)"
  [[ -n "$alive" ]] && json_err "已有视频会话运行中（PID: $alive），先执行 video-stop"
  # 运行时目录/FIFO/水印文件（幂等；后端读线程已先打开 FIFO 读端，写端 open 不会阻塞）
  mkdir -p "$VIDEO_SHM" 2>/dev/null || json_err "无法创建 $VIDEO_SHM"
  chmod 0777 "$VIDEO_SHM" 2>/dev/null || true
  [[ -p "$VIDEO_SHM/tx.fifo" ]] || mkfifo -m 0666 "$VIDEO_SHM/tx.fifo" || json_err "mkfifo tx 失败"
  [[ -p "$VIDEO_SHM/rx.fifo" ]] || mkfifo -m 0666 "$VIDEO_SHM/rx.fifo" || json_err "mkfifo rx 失败"
  rm -f -- "$VIDEO_SHM"/*.tmp "$VIDEO_SHM/rx.ts" "$VIDEO_SHM/tx.jpg" "$VIDEO_SHM/rx.jpg" 2>/dev/null || true
  printf 'T %%{localtime:%%H\\:%%M\\:%%S}  +ms %%{eif:trunc(t*1000):d}  frame %%{n}' >"$VIDEO_SHM/wm.txt"
  # 发送端拆分双进程（P4-V1 修订：预览与编码独立——链路断/拥塞时预览不受牵连，
  # 发射端始终显示本地画面；两进程各自独立 drawtext 同一水印）
  local txp_log="$VIDEO_SHM/txp.log" txe_log="$VIDEO_SHM/txe.log" rx_log="$VIDEO_SHM/rx.log"
  : >"$txp_log"; : >"$txe_log"; : >"$rx_log"
  # 进程①：预览帧 —— 原速(-re)读取 + 水印 → 640 宽 mjpeg → image2pipe → FIFO
  local -a txp=(ip netns exec "$src_netns" ffmpeg -hide_banner -nostdin -loglevel warning)
  [[ "$loop" == "1" ]] && txp+=(-stream_loop -1)
  txp+=(-re -i "$real"
    -filter_complex "[0:v]drawtext=fontfile=$VIDEO_FONT:textfile=$VIDEO_SHM/wm.txt:x=12:y=12:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8[wm];[wm]fps=15,scale=640:-2[txpf]"
    -map "[txpf]" -c:v mjpeg -q:v 4 -f image2pipe pipe:1)
  # 进程②：编码流 —— 独立读取同一源 + 同一水印 → H.264/H.265 → MPEG-TS over UDP
  local -a txe=(ip netns exec "$src_netns" ffmpeg -hide_banner -nostdin -loglevel warning)
  [[ "$loop" == "1" ]] && txe+=(-stream_loop -1)
  txe+=(-re -i "$real"
    -filter_complex "[0:v]drawtext=fontfile=$VIDEO_FONT:textfile=$VIDEO_SHM/wm.txt:x=12:y=12:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8[wm]"
    -map "[wm]")
  # 压缩策略（mode 枚举驱动；链路容量由 DAMA 载波 MODCOD 决定，本命令只决定"发什么压缩"）
  case "$mode" in
    h264-300|h264-800|h264-1500|h264-3000|h264-5000)
      txe+=(-c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -g 30
        -b:v "${mode#h264-}"k -maxrate "${mode#h264-}"k -bufsize "${mode#h264-}"k -an
        -f mpegts "udp://${dst_ip}:${VIDEO_PORT}?pkt_size=1316&localaddr=${src_ip}") ;;
    h265-500|h265-800|h265-3000|h265-5000)
      txe+=(-c:v libx265 -preset medium -pix_fmt yuv420p -g 30
        -b:v "${mode#h265-}"k -maxrate "${mode#h265-}"k -bufsize "${mode#h265-}"k -an
        -f mpegts "udp://${dst_ip}:${VIDEO_PORT}?pkt_size=1316&localaddr=${src_ip}") ;;
    crf-lossless)
      txe+=(-c:v libx264 -preset veryfast -tune zerolatency -pix_fmt yuv420p -g 30
        -crf 18 -an
        -f mpegts "udp://${dst_ip}:${VIDEO_PORT}?pkt_size=1316&localaddr=${src_ip}") ;;
  esac
  # 接收端：对端 netns 内 FFmpeg —— 仅监听固定端口，低延迟容错解码（保留真实丢包花屏/卡顿）→
  #   一路 640 宽 mjpeg 实收帧(FIFO→rx.jpg)、一路 -c copy 落 rx.ts（后端按字节增量实测实收码率）
  local -a rx=(ip netns exec "$dst_netns" ffmpeg -y -hide_banner -nostdin -loglevel warning
    -fflags nobuffer -flags low_delay -probesize 32768 -analyzeduration 0
    -i "udp://@${dst_ip}:${VIDEO_PORT}?fifo_size=50000&overrun_nonfatal=1"
    -map 0:v:0 -vf "fps=15,scale=640:-2,format=yuvj420p"
    -c:v mjpeg -q:v 4 -f image2pipe pipe:1
    -map 0 -c copy -f mpegts "$VIDEO_SHM/rx.ts")
  : >"$VIDEO_PIDFILE"; chmod 0644 "$VIDEO_PIDFILE" 2>/dev/null || true
  "${rx[@]}" >"$VIDEO_SHM/rx.fifo" 2>"$rx_log" </dev/null &
  local rx_pid=$!
  "${txp[@]}" >"$VIDEO_SHM/tx.fifo" 2>"$txp_log" </dev/null &
  local txp_pid=$!
  "${txe[@]}" >/dev/null 2>"$txe_log" </dev/null &
  local txe_pid=$!
  printf '%s\n%s\n%s\n' "$txp_pid" "$txe_pid" "$rx_pid" >>"$VIDEO_PIDFILE"
  chmod 0644 "$txp_log" "$txe_log" "$rx_log" 2>/dev/null || true
  # 存活校验（2s 内三进程存活才算启动成功；任一死亡回滚其余并如实报错）
  sleep 2
  local fail=""
  ps -p "$txp_pid" -o pid= >/dev/null 2>&1 || fail="tx预览"
  ps -p "$txe_pid" -o pid= >/dev/null 2>&1 || fail="$fail tx编码"
  ps -p "$rx_pid" -o pid= >/dev/null 2>&1 || fail="$fail rx接收"
  if [[ -n "$fail" ]]; then
    for p in "$txp_pid" "$txe_pid" "$rx_pid"; do
      ps -p "$p" -o pid= >/dev/null 2>&1 && kill -TERM "$p" 2>/dev/null || true
    done
    sleep 1
    for p in "$txp_pid" "$txe_pid" "$rx_pid"; do
      ps -p "$p" -o pid= >/dev/null 2>&1 && kill -KILL "$p" 2>/dev/null || true
    done
    rm -f -- "$VIDEO_PIDFILE"
    local etx etxe; etx="$(tail -n 3 -- "$txp_log" 2>/dev/null | tr '\n' ' ' | cut -c1-150)"
    etxe="$(tail -n 3 -- "$txe_log" 2>/dev/null | tr '\n' ' ' | cut -c1-150)"
    log "video-start FAILED($fail) src=$src_netns dst=$dst_netns mode=$mode"
    json_err "FFmpeg 启动失败($fail): 预览[${etx:-无日志}] 编码[${etxe:-无日志}]"
  fi
  log "video-start ok src=$src_netns dst=$dst_netns mode=$mode loop=$loop video=$(basename -- "$real") txp=$txp_pid txe=$txe_pid rx=$rx_pid"
  printf '{"status":"ok","action":"video-start","src":"%s","dst":"%s","mode":"%s","loop":%s,"dst_label":"%s","tx_preview_pid":%s,"tx_encode_pid":%s,"rx_pid":%s,"shm":"%s"}\n' \
    "$src_netns" "$dst_netns" "$mode" "$loop" "$dst_label" "$txp_pid" "$txe_pid" "$rx_pid" "$VIDEO_SHM"
}

video_stop() {
  require_root
  if [[ ! -f "$VIDEO_PIDFILE" ]]; then
    printf '{"status":"ok","action":"video-stop","reason":"无进程记录"}\n'; return 0
  fi
  local pid term="" kill_ed="" still=""
  # TERM 全部记录进程（只按记录，绝不 pkill）
  while read -r pid; do int_is "$pid" || continue
    if ps -p "$pid" -o pid= >/dev/null 2>&1; then kill -TERM "$pid" 2>/dev/null || true; term+="$pid "; fi
  done < "$VIDEO_PIDFILE"
  sleep 2
  # 复验：未退者 KILL（FFmpeg 长稳态下 TERM 偶有迟滞，KILL 兑底保证零残留）
  while read -r pid; do int_is "$pid" || continue
    if ps -p "$pid" -o pid= >/dev/null 2>&1; then kill -KILL "$pid" 2>/dev/null || true; kill_ed+="$pid "; fi
  done < "$VIDEO_PIDFILE"
  sleep 1
  while read -r pid; do int_is "$pid" || continue
    ps -p "$pid" -o pid= >/dev/null 2>&1 && still+="$pid "
  done < "$VIDEO_PIDFILE"
  rm -f -- "$VIDEO_PIDFILE"
  if [[ -n "${still:-}" ]]; then
    log "video-stop FAILED still=${still% }"
    printf '{"status":"error","action":"video-stop","reason":"进程清理失败仍存活","remaining":"%s"}\n' "${still% }"
    exit 1
  fi
  log "video-stop done term=${term% } kill=${kill_ed% }"
  printf '{"status":"ok","action":"video-stop","term":"%s","killed":"%s"}\n' "${term% }" "${kill_ed% }"
}

video_stats() { # 只读：各实体 opensand_tap 收发字节/包计数 + 视频进程存活（验收数据源）
  require_root
  local n out="" first=1 row
  for n in "$GW_NETNS" $(st_dirs); do
    netns_exists "$n" || continue
    row="$(ip netns exec "$n" awk '$1=="opensand_tap:"{gsub(/:/,"",$1); print $2, $3, $10, $11}' /proc/net/dev 2>/dev/null || true)"
    [[ -n "$row" ]] || continue
    [[ $first -eq 1 ]] && first=0 || out="$out,"
    out="$out\"$n\":{\"rx_bytes\":$(cut -d' ' -f1 <<<"$row"),\"rx_pkts\":$(cut -d' ' -f2 <<<"$row"),\"tx_bytes\":$(cut -d' ' -f3 <<<"$row"),\"tx_pkts\":$(cut -d' ' -f4 <<<"$row")}"
  done
  local alive; alive="$(video_pids_alive)"
  printf '{"status":"ok","action":"video-stats","entities":{%s},"video_pids_alive":"%s"}\n' "$out" "$alive"
}

ACTION="${1:-}"
[[ $# -ge 1 ]] || { printf '{"status":"error","reason":"missing action (selfcheck|init-netns|launch|stop|add-st-netns|del-st-netns|netip|test-ping|test-server|test-client|test-stop|video-start|video-stop|video-stats)"}\n'; exit 1; }
case "$ACTION" in
  selfcheck)   [[ $# -eq 1 ]] || json_err "selfcheck 不接受参数"
                printf '{"status":"ok","action":"selfcheck","version":"%s","euid":%s,"script":"%s"}\n' "$AGENT_VERSION" "$(id -u)" "$0" ;;
  init-netns)  [[ $# -eq 1 ]] || json_err "init-netns 不接受参数"; init_netns ;;
  launch)      [[ $# -eq 3 ]] || json_err "用法: launch <sat|gw|st> <id>"; launch_entity "$2" "$3" ;;
  stop)        [[ $# -eq 3 ]] || json_err "用法: stop <sat|gw|st> <id>"; stop_entity "$2" "$3" ;;
  add-st-netns) [[ $# -eq 2 ]] || json_err "用法: add-st-netns <st_id>"; add_st_netns "$2" ;;
  del-st-netns) [[ $# -eq 2 ]] || json_err "用法: del-st-netns <st_id>"; del_st_netns "$2" ;;
  netip)       [[ $# -eq 1 ]] || json_err "netip 不接受参数"; netip ;;
  test-ping)   [[ $# -eq 8 ]] || json_err "用法: test-ping <task> <netns> <dst_ip> <count> <interval_s> <size> <outfile>"; test_ping "$2" "$3" "$4" "$5" "$6" "$7" "$8" ;;
  test-server) [[ $# -eq 6 ]] || json_err "用法: test-server <task> <netns> <port> <tcp|udp> <outfile>"; test_server "$2" "$3" "$4" "$5" "$6" ;;
  test-client) [[ $# -eq 10 || $# -eq 11 ]] || json_err "用法: test-client <task> <netns> <dst_ip> <port> <tcp|udp> <dur_s> <rate> <interval> <outfile> [len]"; test_client "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9" "${10}" "${11:-}" ;;
  test-stop)   [[ $# -eq 2 ]] || json_err "用法: test-stop <task_id>"; test_stop "$2" ;;
  video-start) [[ $# -eq 6 ]] || json_err "用法: video-start <src_netns> <dst_netns> <h264-300|h264-800|h264-1500|h264-3000|h264-5000|h265-500|h265-800|h265-3000|h265-5000|crf-lossless> <0|1> <video_path>"; video_start "$2" "$3" "$4" "$5" "$6" ;;
  video-stop)  [[ $# -eq 1 ]] || json_err "video-stop 不接受参数"; video_stop ;;
  video-stats) [[ $# -eq 1 ]] || json_err "video-stats 不接受参数"; video_stats ;;
  *)           json_err "未知动作 '$ACTION'（白名单: selfcheck|init-netns|launch|stop|add-st-netns|del-st-netns|netip|test-ping|test-server|test-client|test-stop|video-start|video-stop|video-stats）" ;;
esac