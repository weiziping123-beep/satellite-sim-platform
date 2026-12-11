# -*- coding: utf-8 -*-
"""video.py — V2 视频链路传输对比（P4-V1 新增模块，Python 标准库零外部依赖）

功能闭环：上传/选择本地 mp4 → ST-1 netns 内 FFmpeg 按原速读入并叠加水印，
一路本地预览帧、一路 H.264/MPEG-TS over UDP 发往对端实体（真卫星链路）；
对端 netns 内 FFmpeg 容错解码实收流，输出实收帧。前端同屏左右对比原画与实收。

架构红线（严格遵守）：
1. 严禁 MJPEG 长连接占用 HTTP 工作线程（BoundedThreadingHTTPServer 默认 16 线程池，
   过载即断连）。帧端点 GET /api/v2/video/frame?side=tx|rx 每次毫秒级返回；
   前端单飞守卫 15fps（上帧未返回不发下帧），由 v2-video.js 保证，后端不做长轮询。
2. 帧文件原子替换：FFmpeg 输出 image2pipe（连续 JPEG）→ /dev/shm FIFO →
   本模块读线程解析出完整 JPEG 帧，write .tmp + os.replace() 原子落为 tx.jpg / rx.jpg。
   绝不让 HTTP 线程读到半幅帧。
3. 本模块只做纯新增，不改动任何现有 DAMA/探针/场景基线逻辑；
   特权操作全部经 opensand-platform-agent 白名单新增动作 video-start / video-stop / video-stats
   （sudo -n、shell=False、参数严格校验，见 collector/agent.sh v1.6.0）。
4. 实收码率 = 接收端 FFmpeg `-c copy` 落盘 rx.ts（tmpfs）的字节增量实测；
   实收帧率 = 读线程解析出的帧计数窗口实测；断帧告警 = 实收帧超时未更新。
   全部真实测量，不补零不虚构。
5. 生命周期：会话硬上限 30 分钟、页面关闭（120s 无拉取）自动停、发送端停止产帧自动停；
   停止/超时/退出 → agent video-stop 按 PID 记录 TERM→核实→KILL 清理，防僵尸进程。
"""
import atexit
import collections
import json
import os
import re
import subprocess
import threading
import time
from urllib.parse import urlparse, parse_qs

import entity_probe as plat   # call_agent / agent_status（既有模块，只调用不修改）
import tester                 # test_entities()（既有模块，只调用不修改）

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # test-platform/
VID_DIR = os.path.join(BASE, ".temp", "video-demo")
UPLOAD_DIR = os.path.join(VID_DIR, "uploads")
SHM_DIR = "/dev/shm/opensand-video"
TX_FIFO = os.path.join(SHM_DIR, "tx.fifo")
RX_FIFO = os.path.join(SHM_DIR, "rx.fifo")
TX_JPG = os.path.join(SHM_DIR, "tx.jpg")
RX_JPG = os.path.join(SHM_DIR, "rx.jpg")
RX_TS = os.path.join(SHM_DIR, "rx.ts")

MAX_UPLOAD = 100 * 1024 * 1024          # 100MB 上限（任务要求）
SESSION_MAX_S = 30 * 60                 # 会话硬上限 30 分钟
CLIENT_GONE_S = 120                     # 无任何拉取（页面已关）自动停
FPS_WINDOW_S = 3.0                      # 帧率统计窗口
RX_STALL_ALARM_MS = 2500                # 实收帧超此龄 → 断帧告警
TX_STALL_STOP_S = 15                    # 发送端停止产帧判定（源播放结束/进程退出）
AGENT_MIN_VERSION = (1, 6, 0)            # 需要含 video-* 白名单动作的代理版本
VIDEO_PORT = 5600                       # 任务规定的 UDP 端口

# 链路实体白名单（与前端一致；IP/端口为任务规定的固定值，不开放任意端口）
# 压缩策略枚举（用户可见语义：对比不同压缩方法经卫星链路的影响；
# 链路容量由 DAMA 载波 MODCOD 决定——平台既有能力，视频页不触碰）
MODES = ("h264-300", "h264-800", "h264-1500", "h264-3000", "h264-5000",
         "h265-500", "h265-800", "h265-3000", "h265-5000", "crf-lossless")
MODE_LABELS = {
    "h264-300": "H.264 · 300kbps（高压缩）",
    "h264-800": "H.264 · 800kbps（标准）",
    "h264-1500": "H.264 · 1500kbps（高画质）",
    "h264-3000": "H.264 · 3000kbps（超链路容量）",
    "h264-5000": "H.264 · 5000kbps（严重超容量）",
    "h265-500": "H.265 · 500kbps（高效压缩，画质≈H.264 800k）",
    "h265-800": "H.265 · 800kbps（高画质）",
    "h265-3000": "H.265 · 3000kbps（超链路容量）",
    "h265-5000": "H.265 · 5000kbps（严重超容量）",
    "crf-lossless": "视觉无损（CRF 18，码率随画面浮动）",
}
_SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.mp4$")

_LOCK = threading.Lock()
_S = {"session": None, "last": None}          # 会话状态（last=最近一次已结束会话摘要）
_READERS = {}                                  # {side: {"stop": Event, "thread": T}}


class _Side:
    """单侧帧统计：读线程写（seq/last_at/times），HTTP 线程只读（GIL 原子够用）。"""
    def __init__(self, side):
        self.side = side
        self.fifo = TX_FIFO if side == "tx" else RX_FIFO
        self.jpg = TX_JPG if side == "tx" else RX_JPG
        self.tmp = self.jpg + ".tmp"
        self.seq = 0
        self.last_at = 0.0
        self.last_size = 0
        self.times = collections.deque(maxlen=120)   # 每帧时间戳（~8s @15fps）

    def reset(self):
        self.seq = 0
        self.last_at = 0.0
        self.last_size = 0
        self.times.clear()


_SIDES = {"tx": _Side("tx"), "rx": _Side("rx")}


# ==================== 帧解析与原子落盘（读线程） ====================
def _reader_loop(side, stop_event):
    """FIFO 读线程：非阻塞打开（写端未出现时 read 返回空 → 短暂等待重试），
    解析连续 JPEG（SOI FFD8FF…EOI FFD9，熵编码区不会出现裸 FFD9），完整帧原子落盘。"""
    st = _SIDES[side]
    try:
        fd = os.open(st.fifo, os.O_RDONLY | os.O_NONBLOCK)
    except OSError:
        return
    buf = bytearray()
    try:
        while not stop_event.is_set():
            try:
                data = os.read(fd, 262144)
            except (BlockingIOError, InterruptedError):
                time.sleep(0.02)
                continue
            except OSError:
                break
            if not data:                      # 无写端/写端未开：等待，不退出
                time.sleep(0.05)
                continue
            buf += data
            while True:
                eoi = buf.find(b"\xff\xd9")
                if eoi < 0:
                    if len(buf) > 4_000_000:  # 异常垃圾流：只留尾部防内存膨胀
                        del buf[:len(buf) - 3]
                    break
                soi = buf.rfind(b"\xff\xd8\xff", 0, eoi)
                if soi < 0:
                    del buf[:eoi + 2]
                    continue
                frame = bytes(buf[soi:eoi + 2])
                del buf[:eoi + 2]
                _on_frame(st, frame)
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


def _on_frame(st, frame):
    """完整帧 → tmpfs 临时文件 + os.replace 原子替换（读端永远只见完整 JPEG）。"""
    try:
        with open(st.tmp, "wb") as f:
            f.write(frame)
        os.replace(st.tmp, st.jpg)
    except OSError:
        return
    now = time.time()
    st.seq += 1
    st.last_at = now
    st.last_size = len(frame)
    st.times.append(now)


def _start_readers():
    for side, st in _SIDES.items():
        st.reset()
        ev = threading.Event()
        t = threading.Thread(target=_reader_loop, args=(side, ev), daemon=True,
                             name=f"video-reader-{side}")
        t.start()
        _READERS[side] = {"stop": ev, "thread": t}


def _stop_readers():
    for side, r in list(_READERS.items()):
        r["stop"].set()
        r["thread"].join(timeout=1.0)
        del _READERS[side]


# ==================== 环境准备 ====================
def _prepare_runtime():
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    os.makedirs(SHM_DIR, exist_ok=True)
    try:
        os.chmod(SHM_DIR, 0o777)
    except OSError:
        pass
    for fifo in (TX_FIFO, RX_FIFO):
        if not os.path.exists(fifo):
            os.mkfifo(fifo, 0o666)
        try:
            os.chmod(fifo, 0o666)
        except OSError:
            pass
    for junk in (TX_JPG, RX_JPG, RX_TS, _SIDES["tx"].tmp, _SIDES["rx"].tmp):
        try:
            os.remove(junk)
        except OSError:
            pass


def _cleanup_files():
    """停止后清理 tmpfs 中间产物；保留 tx.jpg/rx.jpg 最后一帧供停止后查看。"""
    for junk in (RX_TS, _SIDES["tx"].tmp, _SIDES["rx"].tmp):
        try:
            os.remove(junk)
        except OSError:
            pass


def _list_videos():
    out = []
    try:
        for name in sorted(os.listdir(UPLOAD_DIR)):
            p = os.path.join(UPLOAD_DIR, name)
            if name.endswith(".mp4") and os.path.isfile(p):
                try:
                    st = os.stat(p)
                    out.append({"name": name, "size": st.st_size, "mtime": int(st.st_mtime)})
                except OSError:
                    pass
    except OSError:
        pass
    return out


def _agent_ready():
    """代理安装/授权/版本三重前置（手动动作 fresh=True，走真实探测）。"""
    st = plat.agent_status(fresh=True)
    if not st.get("agent_installed"):
        return None, {"status": "error",
                      "error": "特权代理未安装",
                      "hint": f"安装命令: sudo install -o root -g root -m 0755 {st.get('agent_source')} {st.get('agent_path')}"}
    if not st.get("agent_authorized"):
        return None, {"status": "error",
                      "error": "特权代理 sudo 未授权（NOPASSWD 条目未配置）",
                      "reason": st.get("reason") or ""}
    ver = str(((st.get("selfcheck") or {}).get("version")) or "")
    try:
        vt = tuple(int(x) for x in re.findall(r"\d+", ver)[:3])
    except Exception:
        vt = (0, 0, 0)
    if vt < AGENT_MIN_VERSION:
        return None, {"status": "error",
                      "error": f"特权代理版本过旧（当前 {ver}，需 ≥ 1.6.0 含 video-* 白名单动作）",
                      "hint": f"升级命令: sudo install -o root -g root -m 0755 {st.get('agent_source')} {st.get('agent_path')}"}
    return st, None


def _entity_gate(src, dst):
    """链路两端实体必须真实运行（与测试页同一数据源 tester.test_entities）；
    本功能绝不为演示启停实体——不满足即如实拒绝。"""
    try:
        ents = {e.get("netns"): e for e in tester.test_entities()}
    except Exception:
        ents = {}
    down = [n for n in (src, dst) if not (ents.get(n) or {}).get("running")]
    return down


def _ent_label(netns):
    if netns == "gw6":
        return "GW-6"
    return "ST-" + netns[2:]


def _fps_of(side, window=FPS_WINDOW_S):
    st = _SIDES[side]
    now = time.time()
    c = sum(1 for t in st.times if t > now - window)
    return round(c / window, 1) if c else 0.0


def _side_view(side):
    st = _SIDES[side]
    age_ms = int((time.time() - st.last_at) * 1000) if st.last_at else None
    return {"fps": _fps_of(side), "seq": st.seq, "last_size": st.last_size,
            "last_frame_age_ms": age_ms}


# ==================== 会话控制 ====================
def _session_brief(s=None):
    s = s if s is not None else _S.get("session")
    if not s:
        return None
    return {"id": s["id"], "src": s["src"], "dst": s["dst"],
            "src_label": _ent_label(s["src"]), "dst_label": _ent_label(s["dst"]),
            "mode": s["mode"], "loop": s["loop"],
            "video": s["video"], "started_at": s["started_at"],
            "uptime_s": round(time.time() - s["started_at"], 1),
            "tx_preview_pid": s.get("tx_preview_pid"), "tx_encode_pid": s.get("tx_encode_pid"),
            "rx_pid": s.get("rx_pid")}


def _do_stop(reason):
    """停止会话：先经 agent video-stop 清理 root 侧 FFmpeg（TERM→核实→KILL），
    再停读线程、清理 tmpfs 中间产物。agent 结果如实返回。"""
    r = plat.call_agent("video-stop", timeout=60)
    _stop_readers()
    with _LOCK:
        s = _S.pop("session", None)
        _S["last"] = {"stopped_at": time.time(), "reason": reason,
                      "session": _session_brief(s) if s else None,
                      "agent": r,
                      "final": {"tx": _side_view("tx"), "rx": _side_view("rx")} if s else None}
    _cleanup_files()
    return r


def api_start(payload):
    payload = payload or {}
    src = str(payload.get("src", "st1"))
    dst = str(payload.get("dst", "st2"))
    if not re.match(r"^(gw6|st[0-9]+)$", src) or not re.match(r"^(gw6|st[0-9]+)$", dst):
        return {"status": "error", "error": "非法实体（仅支持 gw6 或 stN）"}
    if src == dst:
        return {"status": "error", "error": "发送端与接收端不能相同"}
    mode = str(payload.get("mode", "h264-800"))
    if mode not in MODES:
        return {"status": "error", "error": f"非法压缩策略（可选: {'/'.join(MODES)}）"}
    loop = bool(payload.get("loop", True))
    video = str(payload.get("video", ""))
    if not _SAFE_NAME.match(video):
        return {"status": "error", "error": "视频文件名非法（仅限字母数字点横杠下划线的 .mp4）"}
    vpath = os.path.join(UPLOAD_DIR, video)
    if not os.path.isfile(vpath):
        return {"status": "error", "error": f"视频不存在: {video}", "videos": _list_videos()}
    if os.path.getsize(vpath) > MAX_UPLOAD or os.path.getsize(vpath) <= 0:
        return {"status": "error", "error": "视频文件大小需在 (0, 100MB] 区间"}

    with _LOCK:
        if _S.get("session"):
            return {"status": "error", "error": "已有视频会话运行中，请先停止",
                    "session": _session_brief()}

    down = _entity_gate(src, dst)
    if down:
        return {"status": "error", "error": f"链路实体未运行: {', '.join(down)}",
                "hint": "请先在仿真控制台执行一键预热并启动实体（本功能不为演示启停实体）"}
    st_ag, err = _agent_ready()
    if err:
        return err

    _prepare_runtime()
    _start_readers()
    r = plat.call_agent("video-start", src, dst, mode, "1" if loop else "0", vpath, timeout=60)
    if r.get("status") != "ok":
        _stop_readers()
        # agent 输出解析失败/执行失败时，FFmpeg 可能已被 agent 启动（输出畸形但进程在跑）——
        # 必须经 agent video-stop 清理 root 侧进程，防泄漏（2026-12-03 残留会话实锤）
        try:
            plat.call_agent("video-stop", timeout=30)
        except Exception:
            pass
        out = {"status": "error", "error": r.get("reason") or "video-start 执行失败", "agent": r}
        if "未知动作" in str(r.get("reason")) or "白名单" in str(r.get("reason")):
            out["hint"] = (f"已安装代理不含 video-start：sudo install -o root -g root -m 0755 "
                           f"{st_ag.get('agent_source')} {st_ag.get('agent_path')} 后重试")
        _cleanup_files()
        return out

    with _LOCK:
        _S["session"] = {
            "id": "video", "src": src, "dst": dst,
            "mode": mode, "loop": loop,
            "video": video, "started_at": time.time(),
            "last_poll": time.time(),
            "tx_preview_pid": r.get("tx_preview_pid"), "tx_encode_pid": r.get("tx_encode_pid"),
            "rx_pid": r.get("rx_pid"),
            "rx_ts": collections.deque(maxlen=16),   # (t, size) 实收字节采样
        }
    threading.Thread(target=_watchdog, args=(dict(_S["session"]),), daemon=True,
                     name="video-watchdog").start()
    return {"status": "ok", "session": _session_brief()}


def api_stop(payload):
    payload = payload or {}
    reason = str(payload.get("reason") or "manual")
    if not _S.get("session"):
        # 无会话也执行 agent 清理：覆盖后端重启后 root 侧 FFmpeg 残留（pidfile 仍在）的自愈路径
        r = plat.call_agent("video-stop", timeout=60)
        _cleanup_files()
        return {"status": "ok", "reason": "无进行中会话（已顺带执行 agent 侧清理）", "agent": r}
    r = _do_stop(reason)
    return {"status": "ok", "reason": reason, "agent": r, "last": _S["last"]}


def api_status(payload=None):
    with _LOCK:
        s = _S.get("session")
        last = _S["last"]
        brief = _session_brief() if s else None
    if s:
        s["last_poll"] = time.time()
        now = time.time()
        try:
            size = os.path.getsize(RX_TS)
            s["rx_ts"].append((now, size))
        except OSError:
            size = None
        # 实收码率 = rx.ts 字节增量（窗口 ≥4s 的首末样本）
        rx_kbps = 0.0
        samples = list(s["rx_ts"])
        if len(samples) >= 2:
            (t0, b0), (t1, b1) = samples[0], samples[-1]
            if t1 > t0 and b1 >= b0 and (t1 - t0) >= 1.0:
                for (ta, ba) in reversed(samples):
                    if now - ta >= 4.0:
                        b0, t0 = ba, ta
                        break
                rx_kbps = round((b1 - b0) * 8.0 / 1000.0 / (t1 - t0), 1) if t1 > t0 else 0.0

        rx = _side_view("rx")
        tx = _side_view("tx")
        alarms = {}
        if rx["last_frame_age_ms"] is not None and rx["last_frame_age_ms"] > RX_STALL_ALARM_MS:
            alarms["rx_stall"] = True
        if tx["last_frame_age_ms"] is not None and tx["last_frame_age_ms"] > RX_STALL_ALARM_MS:
            alarms["tx_stall"] = True
        if s["started_at"] and time.time() - s["started_at"] > 8 and _SIDES["rx"].seq == 0:
            alarms["rx_no_frame"] = True
        return {"status": "ok", "running": True, "session": brief,
                "tx": tx, "rx": {**rx, "kbps": rx_kbps, "bytes_total": size},
                "alarms": alarms, "last": None,
                "threads": threading.active_count()}
    # 停止态：保留最后一帧可查 + 最近会话摘要
    return {"status": "ok", "running": False, "session": None,
            "tx": _side_view("tx"), "rx": _side_view("rx"),
            "alarms": {}, "last": last, "threads": threading.active_count()}


def api_library(payload=None):
    with _LOCK:
        brief = _session_brief() if _S.get("session") else None
    ents = []
    try:
        ents = tester.test_entities()
    except Exception:
        pass
    return {"status": "ok",
            "videos": _list_videos(),
            "session": brief,
            "limits": {"max_mb": MAX_UPLOAD // (1024 * 1024)},
            "modes": [{"value": m, "label": MODE_LABELS[m]} for m in MODES],
            "port": VIDEO_PORT,
            "entities": ents}


# ==================== HTTP 端点（server.py 特例分发） ====================
def frame_response(h, qs):
    """GET /api/v2/video/frame?side=tx|rx —— 短请求毫秒级返回（红线核心）。
    200=最新完整帧（附 X-Video-Seq/X-Video-Age-Ms）；会话运行中尚无帧=204；
    无会话且无帧=404。"""
    side = str(qs.get("side", "")).lower()
    if side not in ("tx", "rx"):
        h._json({"error": "side 需为 tx|rx"}, 400)
        return None
    with _LOCK:
        if _S.get("session"):
            _S["session"]["last_poll"] = time.time()
    st = _SIDES[side]
    try:
        with open(st.jpg, "rb") as f:
            data = f.read()
    except OSError:
        if _S.get("session"):
            h.send_response(204)
            h.send_header("Content-Length", "0")
            h.send_header("Cache-Control", "no-store")
            h.end_headers()
        else:
            h._json({"error": "no frame", "side": side}, 404)
        return None
    age_ms = int((time.time() - st.last_at) * 1000) if st.last_at else -1
    h.send_response(200)
    h.send_header("Content-Type", "image/jpeg")
    h.send_header("Content-Length", str(len(data)))
    h.send_header("Cache-Control", "no-store")
    h.send_header("X-Video-Seq", str(st.seq))
    h.send_header("X-Video-Age-Ms", str(age_ms))
    h.end_headers()
    h.wfile.write(data)
    return None


def upload_response(h):
    """POST /api/v2/video/upload?name=xxx.mp4 —— 原始请求体流式落盘（≤100MB）。
    响应毫秒~秒级（仅本上传占用一个工作线程，瞬时释放）。"""
    try:
        qs = {k: v[0] for k, v in parse_qs(urlparse(h.path).query).items()}
    except Exception:
        qs = {}
    name = str(qs.get("name", ""))
    if not _SAFE_NAME.match(name):
        return h._json({"error": "文件名非法：仅字母数字开头、点横杠下划线、.mp4 结尾（≤81 字符）"}, 400)
    try:
        cl = int(h.headers.get("Content-Length", 0) or 0)
    except ValueError:
        cl = 0
    if cl <= 0:
        return h._json({"error": "缺少请求体（Content-Length）"}, 400)
    if cl > MAX_UPLOAD:
        return h._json({"error": f"文件超过 100MB 上限（{cl} 字节）"}, 413)
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    part = os.path.join(UPLOAD_DIR, ".upload.part")
    written = 0
    try:
        with open(part, "wb") as f:
            remaining = cl
            while remaining > 0:
                chunk = h.rfile.read(min(262144, remaining))
                if not chunk:
                    break
                f.write(chunk)
                written += len(chunk)
                remaining -= len(chunk)
        if written != cl:
            raise OSError("body short read")
        if written > MAX_UPLOAD:
            raise ValueError("oversize")
        final = os.path.join(UPLOAD_DIR, name)
        os.replace(part, final)
    except (OSError, ValueError) as e:
        try:
            os.remove(part)
        except OSError:
            pass
        return h._json({"error": f"上传失败: {e}", "written": written}, 400)
    return h._json({"status": "ok", "name": name, "size": written,
                    "videos": _list_videos()})


# ==================== 看门狗与会话自愈 ====================
def _watchdog(session_ref):
    """每 5s：rx.ts 字节采样（实收码率）；超时/页面关闭/发送端停帧 → 自动停止。"""
    while True:
        time.sleep(5.0)
        with _LOCK:
            s = _S.get("session")
            if not s or s["id"] != session_ref["id"]:
                return
            now = time.time()
            try:
                size = os.path.getsize(RX_TS)
                s["rx_ts"].append((now, size))
            except OSError:
                pass
            up = now - s["started_at"]
            no_poll = now - s["last_poll"]
            tx_age = (now - _SIDES["tx"].last_at) if _SIDES["tx"].last_at else None
            if up > SESSION_MAX_S:
                reason = f"会话超时自动停止（>{SESSION_MAX_S // 60} 分钟）"
            elif no_poll > CLIENT_GONE_S:
                reason = "页面已关闭（>120s 无帧/状态拉取），自动停止"
            elif up > 25 and tx_age is not None and tx_age > TX_STALL_STOP_S:
                reason = "发送端停止产出帧（源播放结束或进程退出），自动停止"
            else:
                continue
        try:
            _do_stop(reason)
        except Exception:
            pass
        return


def _atexit_cleanup():
    """服务正常退出时的尽力清理（SIGKILL 场景由 agent pidfile + 手动停止/下次启动自愈）。"""
    if _S.get("session"):
        try:
            plat.call_agent("video-stop", timeout=15)
        except Exception:
            pass


atexit.register(_atexit_cleanup)
