#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tester.py — 业务测试执行管理器（Web 一键执行）

复用：collector/agent.sh 特权代理执行 netns 内 ping/iperf3；archive/ 目录 + ingest.ingest_task 归档入库。
安全：命令全部由代理按白名单实体/校验过的参数构造；单活动任务；超时兜底；stop 仅 TERM 本任务 PID。
"""
import json
import os
import re
import socket
import threading
import time
from datetime import datetime, timedelta

import db
import ingest
import parsers
import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe

ARCHIVE = f"{plat.ROOT}/test-platform/archive/tasks"

ACTIVE_LOCK = threading.Lock()
JOB_LOCK = threading.Lock()
JOBS = {}          # task_id -> dict
ACTIVE = set()  # 并发活动任务集合（多终端同时打流为正式评估实验形态；上限 MAX_CONCURRENT）

MAX_DURATION_S = 3600
MIN_DURATION_S = 1
MAX_PING_SIZE = 1400
MAX_INTERVAL_S = 60
TCP_LEN_MAX = 65536     # TCP 写块（-l）上限，与 agent.sh TEST_TCP_LEN_MAX 对齐
AGENT_MIN_LEN = (1, 3, 0)  # 报文长度（-l）需代理 ≥1.3.0；旧版静默忽略 → 门禁明确拒绝
PORT_MIN, PORT_MAX = 1024, 49150
UDP_RATE_LIMIT = 100e6

def now_ms():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]

def read_file(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""

def _sha256(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for ch in iter(lambda: f.read(65536), b""):
            h.update(ch)
    return h.hexdigest()

# ================= 实体与输入校验 =================
def test_entities():
    rows = plat.entity_table()
    out = []
    for kind, eid, confdir, netns, disp in rows:
        if kind == "sat":
            continue
        out.append({"kind": kind, "id": eid, "conf_dir": confdir, "netns": netns,
                    "display": disp, "ip": None, "running": False})
    cs = plat.console_state()
    by_conf = {e["conf_dir"]: e for e in cs["entities"]}
    for e in out:
        ce = by_conf.get(e["conf_dir"], {})
        e["running"] = bool(ce.get("running"))
        e["netns_ok"] = bool(ce.get("netns_ok"))
    try:
        r = plat.call_agent("netip", timeout=20)
        if r.get("status") == "ok":
            m = r.get("entities", {}) or {}
            for e in out:
                raw = m.get(e["netns"], "") or ""
                ips = [x for x in raw.split(",") if x]
                e["ips"] = ips
                # 选择业务端点：优先 192.168.63.x（TAP 业务网段），其次 192.168.100.x/192.168.18.x，
                # 排除回环 127.0.0.1；真实业务测量基于实际 TAP 地址
                e["ip"] = _pick_endpoint_ip(ips)
    except Exception:
        pass
    return out

def _pick_endpoint_ip(ips):
    if not ips:
        return None
    # 白名单业务网段（TAP 192.168.63.x 优先）
    for ip in ips:
        if ip.startswith("192.168.63."):
            return ip
    for ip in ips:
        if ip.startswith("192.168.18.") or ip.startswith("192.168.100."):
            return ip
    for ip in ips:
        if not ip.startswith("127."):
            return ip
    return None

def resolve_entity(name):
    for e in test_entities():
        if name in (e["netns"], e["display"], e["conf_dir"]):
            return e
    return None

def validate(kind, src_name, dst_name, params):
    ents = {e["netns"]: e for e in test_entities()}
    src, dst = ents.get(src_name), ents.get(dst_name)
    if not src or not dst:
        return None, f"端点必须是已发现实体（可用: {', '.join(ents)}）"
    if src_name == dst_name:
        return None, "源与目的不能相同"
    if not src["running"]:
        return None, f"源 {src['display']} 未运行"
    if not dst["running"]:
        return None, f"目的 {dst['display']} 未运行"
    if not dst["ip"]:
        return None, f"无法获取 {dst['display']} 的 netns IP，不能作为测试目的"
    kind = str(kind)
    try:
        dur = int(params.get("duration", 10))
    except (TypeError, ValueError):
        return None, "时长必须是整数"
    if not (MIN_DURATION_S <= dur <= MAX_DURATION_S):
        return None, f"时长必须在 {MIN_DURATION_S}~{MAX_DURATION_S}s"
    if kind == "ping":
        try:
            interval = float(params.get("interval", 1))
            size = int(params.get("size", 64))
        except (TypeError, ValueError):
            return None, "探测间隔/报文大小必须为数字"
        if not (0.1 <= interval <= MAX_INTERVAL_S):
            return None, f"探测间隔必须在 0.1~{MAX_INTERVAL_S}s"
        if not (0 <= size <= MAX_PING_SIZE):
            return None, f"报文大小必须在 0~{MAX_PING_SIZE} 字节"
        count = max(1, int(dur / interval))
        return {"kind": kind, "src": src["netns"], "dst": dst["netns"],
                "src_display": src["display"], "dst_display": dst["display"],
                "src_ip": src.get("ip"), "dst_ip": dst["ip"],
                "duration_s": dur, "interval": interval,
                "size": size, "count": count}, None
    try:
        interval = int(params.get("interval", 1))
    except (TypeError, ValueError):
        return None, "统计间隔必须为整数"
    if not (MIN_DURATION_S <= interval <= MAX_INTERVAL_S):
        return None, f"统计间隔必须在 {MIN_DURATION_S}~{MAX_INTERVAL_S}s"
    job = {"kind": kind, "src": src["netns"], "dst": dst["netns"],
           "src_display": src["display"], "dst_display": dst["display"],
           "dst_ip": dst["ip"], "duration_s": dur, "interval": interval}
    if kind == "iperf3_udp":
        rate = str(params.get("rate", "10M"))
        m = re.match(r"^(\d+(?:\.\d+)?)([KMG]?)$", rate)
        if not m:
            return None, "UDP 速率格式非法（例: 10M）"
        mult = {"": 1, "K": 1e3, "M": 1e6, "G": 1e9}[m.group(2)]
        if float(m.group(1)) * mult > UDP_RATE_LIMIT:
            return None, f"UDP 目标速率超过安全上限 {int(UDP_RATE_LIMIT/1e6)}Mbps"
        job["rate"] = rate
        # v1.3.0: UDP 报文长度（字节，iperf3 -l）。小包高 pps 实验用；不传 = iperf3 默认动态长度。
        if params.get("size") not in (None, ""):
            try:
                usize = int(params.get("size"))
            except (TypeError, ValueError):
                return None, "UDP 报文大小必须为整数"
            if not (8 <= usize <= 1472):
                return None, "UDP 报文大小必须在 8~1472 字节（以太网 MTU 内不 IP 分片）"
            err = _agent_len_gate()
            if err:
                return None, err
            job["size"] = usize
    elif kind == "iperf3_tcp":
        # v1.3.0: TCP 写块长度（iperf3 -l，字节）。注意语义：这是应用层单次写入块大小，
        # 非空口报文长（空口报文长由 MSS/分片决定）；小写块用于应用层 IO 模式实验。
        if params.get("size") not in (None, ""):
            try:
                tsize = int(params.get("size"))
            except (TypeError, ValueError):
                return None, "TCP 写块大小必须为整数"
            if not (8 <= tsize <= TCP_LEN_MAX):
                return None, f"TCP 写块大小必须在 8~{TCP_LEN_MAX} 字节"
            err = _agent_len_gate()
            if err:
                return None, err
            job["size"] = tsize
    return job, None

def _agent_len_gate():
    """代理版本门禁：-l 需代理 ≥1.3.0；旧版会静默忽略该参数 → 明确拒绝避免伪实验数据"""
    sc = plat.call_agent("selfcheck", timeout=15)
    try:
        av = tuple(int(x) for x in str(sc.get("version", "")).split(".")[:3])
    except (ValueError, AttributeError):
        av = (0, 0, 0)
    if av < AGENT_MIN_LEN:
        return (f"指定报文长度需特权代理 ≥1.3.0（当前 {sc.get('version', '未知')}）；"
                f"请在桌面授权 pkexec 安装 collector/agent.sh，或去掉此项使用默认长度")
    return None

# ================= 任务生命周期（并发版：多终端同时打流为正式评估实验形态） =================
MAX_CONCURRENT = 4


def start(kind, src_name, dst_name, params):
    global ACTIVE
    with ACTIVE_LOCK:
        if len(ACTIVE) >= MAX_CONCURRENT:
            return {"ok": False, "error": f"已有 {len(ACTIVE)} 个并发任务（上限 {MAX_CONCURRENT}），请等待完成或先停止"}
        job, err = validate(kind, src_name, dst_name, params)
        if err:
            return {"ok": False, "error": err}
        base_id = f"T{datetime.now().strftime('%Y%m%d-%H%M%S')}-web"
        task_id, n = base_id, 0
        while os.path.exists(f"{ARCHIVE}/{task_id}"):
            n += 1
            task_id = f"{base_id}-{n}"  # 同秒多任务（并发双 ST）ID 防碰撞
        tdir = f"{ARCHIVE}/{task_id}"
        try:
            os.makedirs(tdir, exist_ok=False)
        except OSError as e:
            return {"ok": False, "error": f"归档目录创建失败: {e}"}
        j = {"task_id": task_id, "kind": kind, **job, "status": "preparing",
             "logs": [], "t_start": now_ms(), "t_dir": tdir, "port": None,
             "log_file": f"{tdir}/test_log.txt", "meta": {}}
        with JOB_LOCK:
            JOBS[task_id] = j
        ACTIVE.add(task_id)
        threading.Thread(target=_run, args=(task_id,), daemon=True).start()
        return {"ok": True, "task_id": task_id, "concurrent": len(ACTIVE)}

def log(task_id, line):
    with JOB_LOCK:
        j = JOBS.get(task_id)
        if not j:
            return
        j["logs"].append(line)
        if len(j["logs"]) > 5000:
            j["logs"] = j["logs"][-5000:]
        try:
            with open(j["log_file"], "a", encoding="utf-8") as f:
                f.write(line.rstrip("\n") + "\n")
        except OSError:
            pass

def set_status(task_id, status):
    with JOB_LOCK:
        j = JOBS.get(task_id)
        if j:
            j["status"] = status

def status(task_id):
    with JOB_LOCK:
        j = JOBS.get(task_id)
        if not j:
            return None
        return {"task_id": task_id, "kind": j["kind"], "src": j["src_display"],
                "dst": j["dst_display"], "status": j["status"], "t_start": j["t_start"],
                "logs": list(j["logs"]), "port": j.get("port")}

def _run(task_id):
    j = JOBS.get(task_id)
    try:
        if j["kind"] == "ping":
            _exec_ping(j)
        else:
            _exec_iperf(j)
    except Exception as e:
        log(task_id, f"✗ 测试异常: {type(e).__name__}: {e}")
        set_status(task_id, "failed")
    finally:
        try:
            plat.call_agent("test-stop", task_id, timeout=40)
        except Exception:
            pass
        with ACTIVE_LOCK:
            ACTIVE.discard(task_id)

def _exec_ping(j):
    tid = j["task_id"]
    log(tid, f"任务 {tid}：Ping {j['src_display']}→{j['dst_display']}（{j['count']}包/间隔{j['interval']}s/报文{j['size']}B）")
    set_status(tid, "testing")
    outfile = f"{j['t_dir']}/ping_raw.txt"
    r = plat.call_agent("test-ping", tid, j["src"], j["dst_ip"], str(j["count"]),
                        str(j["interval"]), str(j["size"]), outfile, timeout=30)
    if r.get("status") != "ok":
        log(tid, f"✗ 代理启动 Ping 失败: {r.get('reason')}")
        set_status(tid, "failed")
        return
    log(tid, f"● Ping 已启动 → {j['dst_ip']}，逐包实时写入")
    _poll_ping(tid, j, outfile, j["duration_s"] + 30)
    set_status(tid, "collecting")
    _archive(j, "ping")

def _exec_iperf(j):
    tid = j["task_id"]
    proto = "udp" if j["kind"] == "iperf3_udp" else "tcp"
    port = _free_port()
    j["port"] = port
    srv_out = f"{j['t_dir']}/iperf3_server.txt"
    cli_out = f"{j['t_dir']}/iperf3_client.txt"
    log(tid, f"任务 {tid}：iperf3 {proto} {j['src_display']}→{j['dst_display']}（端口{port} 时长{j['duration_s']}s）")
    set_status(tid, "starting_server")
    log(tid, f"● 启动接收端 {j['dst_display']} iperf3 服务端（{proto} :{port}）")
    r = plat.call_agent("test-server", tid, j["dst"], str(port), proto, srv_out, timeout=30)
    if r.get("status") != "ok":
        log(tid, f"✗ 服务端启动失败: {r.get('reason')}")
        set_status(tid, "failed")
        return
    time.sleep(1.0)
    set_status(tid, "testing")
    rate = j.get("rate", "0")
    size_note = f" 报文{j['size']}B" if j.get("size") else ""
    log(tid, f"● 启动发送端 {j['src_display']} iperf3 客户端（→ {j['dst_ip']}:{port} {proto} {rate if rate != '0' else ''}{size_note}）")
    client_args = [tid, j["src"], j["dst_ip"], str(port), proto,
                   str(j["duration_s"]), rate, str(j.get("interval", 1)), cli_out]
    if j.get("size"):
        client_args.append(str(j["size"]))  # v1.3.0: -l 长度（UDP 报文 / TCP 写块），空=默认
    r2 = plat.call_agent("test-client", *client_args, timeout=30)
    if r2.get("status") != "ok":
        log(tid, f"✗ 客户端启动失败: {r2.get('reason')}")
        set_status(tid, "failed")
        return
    # 记录客户端实际启动时刻（文本兜底解析的逐秒吞吐时间基准）
    j["client_start"] = now_ms()
    _poll_client(tid, cli_out, j["duration_s"] + 8)
    # server 端 receiver 汇总只在 server 被 TERM 时落盘，故先主动 stop 触发 flush，再等待汇总，最后归档
    log(tid, "● 停止测试进程以收集 server 端汇总…")
    try:
        plat.call_agent("test-stop", tid, timeout=40)
    except Exception as e:
        log(tid, f"⚠ 提前清理异常: {type(e).__name__}: {e}")
    _wait_server_receiver(tid, srv_out, 6)
    set_status(tid, "collecting")
    log(tid, "● 测试结束，汇总结果…")
    _archive(j, "iperf")

def _free_port():
    for _ in range(30):
        s = socket.socket()
        try:
            s.bind(("0.0.0.0", 0))
            p = s.getsockname()[1]
            if PORT_MIN <= p <= PORT_MAX:
                s.close()
                return p
        except OSError:
            pass
        s.close()
    return 5201 + int(time.time()) % 500

def _tail_new(txt, last):
    """返回 txt 相对 last 新增的行列表。"""
    if last is None:
        last = ""
    if txt == last:
        return [], last
    if txt.startswith(last):
        return [l for l in txt[len(last):].splitlines() if l.strip()], txt
    return [l for l in txt.splitlines() if l.strip()], txt

def _poll_ping(tid, j, outfile, wait_s):
    deadline = time.time() + wait_s
    last = ""
    while time.time() < deadline:
        time.sleep(0.5)
        txt = read_file(outfile)
        new, last = _tail_new(txt, last)
        for ln in new:
            log(tid, "  " + ln.rstrip())
        if re.search(r"packets transmitted", txt):
            break

def _poll_client(tid, outfile, wait_s):
    deadline = time.time() + wait_s
    last = ""
    while time.time() < deadline:
        time.sleep(0.6)
        txt = read_file(outfile)
        new, last = _tail_new(txt, last)
        for ln in new:
            log(tid, "  " + ln.rstrip())
        if re.search(r"\bsender\s*$|\breceiver\s*$", txt.rstrip(), re.M):
            return

def _wait_server_receiver(tid, srv_out, wait_s):
    """等待 server 端 receiver 汇总行落盘（UDP 到达吞吐/丢包/抖动取自此处）。"""
    deadline = time.time() + wait_s
    while time.time() < deadline:
        time.sleep(0.3)
        if re.search(r"\breceiver\s*$", read_file(srv_out).rstrip(), re.M):
            return True
    log(tid, "⚠ 等待 server 端 receiver 汇总超时（接收端指标可能缺失）")
    return False

def _snapshot_csv_window(task_id, t_dir, t_start, t_end):
    """抓业务任务窗口（前后各 4 秒）探针 CSV 快照 → csv_window/{gw6,st1,st2}.csv。
    此前快照仅 collector 批量模式生成，web 触发任务无快照 → 详情页联动图无网元数据
    （与页面“任务前后 4 秒快照”文案不符）。原始行原样落盘，不做任何加工。"""
    try:
        t1 = datetime.strptime(t_start, "%Y-%m-%d %H:%M:%S.%f") - timedelta(seconds=4)
        t2 = datetime.strptime(t_end, "%Y-%m-%d %H:%M:%S.%f") + timedelta(seconds=4)
    except ValueError:
        log(task_id, "⚠ csv_window 快照跳过：时间戳解析失败")
        return
    cw = os.path.join(t_dir, "csv_window")
    os.makedirs(cw, exist_ok=True)
    # fix 2026-11-09 TerminalLifecycle：快照实体集动态化（sat0 无数据行自动跳过，
    # 与历史三文件行为一致；新增终端自动纳入）
    for ent in plat.CSV_PATH:
        if ent == "sat0":
            continue
        fname = f"{ent}.csv"
        src = plat.CSV_PATH.get(ent)
        if not src or not os.path.exists(src):
            continue
        try:
            with open(src, encoding="utf-8", errors="replace") as f:
                out = [f.readline().rstrip("\n")]
                for line in f:
                    line = line.rstrip("\n")
                    if not line:
                        continue
                    ts = line.split(";", 1)[0].strip()
                    try:
                        dt = datetime.strptime(ts, "%Y-%m-%d %H:%M:%S.%f")
                    except ValueError:
                        try:
                            dt = datetime.strptime(ts, "%Y-%m-%d %H:%M:%S")
                        except ValueError:
                            continue
                    if t1 <= dt <= t2:
                        out.append(line)
            if len(out) > 1:  # 窗口内有数据才落盘（空快照无意义）
                with open(os.path.join(cw, fname), "w", encoding="utf-8") as f:
                    f.write("\n".join(out) + "\n")
        except OSError as e:
            log(task_id, f"⚠ csv_window 快照失败 {ent}: {e}")

def _archive(j, raw_kind):
    tid = j["task_id"]
    t_end = now_ms()
    meta = {
        "task_id": tid, "test_kind": j["kind"],
        "src_entity": j["src"], "dst_entity": j["dst"],
        "src_addr": j.get("src_ip"), "dst_addr": j["dst_ip"],
        "params": {"duration_s": j["duration_s"]},
        "t_start": j["t_start"], "t_end": t_end,
        "exit_code": 0, "timed_out": False,
        "trigger_mode": "web", "notes": "",
        "client_start": j.get("client_start"),
        "files": {}, "parser_contract": "v1",
        "topology": {"ts": now_ms(), "opensand_procs": [], "csv": {}, "netns": []},
    }
    if j["kind"] == "ping":
        meta["params"].update({"count": j["count"], "interval": j["interval"], "size": j["size"]})
    if j["kind"] == "iperf3_udp":
        meta["params"]["rate"] = j.get("rate", "0")
        if j.get("size"):
            meta["params"]["size"] = j["size"]
    _snapshot_csv_window(tid, j["t_dir"], j["t_start"], t_end)
    files = {}
    for root, _d, fs in os.walk(j["t_dir"]):
        for fn in fs:
            if fn == "meta.json" or fn.endswith(".tmp"):
                continue
            fp = os.path.join(root, fn)
            try:
                files[os.path.relpath(fp, j["t_dir"])] = {"sha256": _sha256(fp),
                                                          "bytes": os.path.getsize(fp)}
            except OSError:
                pass
    meta["files"] = files
    with open(f"{j['t_dir']}/meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    try:
        conn = db.connect()
        res = ingest.ingest_task(conn, j["t_dir"], force=True)
        conn.close()
        log(tid, f"✓ 已归档入库: {res}")
    except Exception as e:
        log(tid, f"⚠ 归档失败: {type(e).__name__}: {e}")
    set_status(tid, "done")

def stop(task_id):
    """用户主动停止：TERM 本任务 PID，标记 stopped。返回 agent 结果。"""
    if task_id not in JOBS:
        return {"ok": False, "error": "任务不存在或已结束"}
    log(task_id, "● 收到停止请求，正在终止本次测试进程…")
    r = plat.call_agent("test-stop", task_id, timeout=40)
    if r.get("status") != "ok":
        log(task_id, f"✗ 停止失败: {r.get('reason')}")
    set_status(task_id, "stopped")
    with ACTIVE_LOCK:
        ACTIVE.discard(task_id)
    return {"ok": True, "agent": r, "status": "stopped"}