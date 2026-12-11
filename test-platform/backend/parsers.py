#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""parsers.py — 原始输出 → 结构化指标（全部基于 2026-10-10 阶段0实测格式）"""
import json
import os
import re
from datetime import datetime

# ---------------- MODCOD 映射（来源 ethernet2/gw/topology.xml wave_forms，非硬编码猜测） ----------------
MODCOD_TABLE = {}

def load_modcod_table(topology_xml):
    global MODCOD_TABLE
    try:
        txt = open(topology_xml, encoding="utf-8", errors="replace").read()
    except OSError:
        return {}
    m = re.search(r"<dvb_s2>(.*?)</dvb_s2>", txt, re.S)
    if m:
        for it in re.finditer(
                r"<id>(\d+)</id>\s*<modulation>(\w+)</modulation>\s*<coding>([\d/]+)</coding>", m.group(1)):
            MODCOD_TABLE[int(it.group(1))] = f"{it.group(2)} {it.group(3)}"
    return MODCOD_TABLE

# ---------------- iperf3 JSON ----------------
def parse_iperf3(text):
    """解析 iperf3 -J 输出。返回 dict；ok=False 时给出原因（不抛异常）。"""
    out = {"ok": False, "error": None, "start_local": None, "intervals": [],
           "sent": None, "recv": None, "udp": None}
    try:
        d = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        err = ""
        m = re.search(r"\[stderr\]\s*(.+)", text or "")
        out["error"] = (m.group(1).strip() if m else "JSON 解析失败")
        return out
    if not isinstance(d, dict) or "end" not in d or "intervals" not in d:
        m = re.search(r"\[stderr\]\s*(.+)", text or "")
        out["error"] = (m.group(1).strip() if m else str(d.get("error", "结构不完整"))[:120])
        return out
    ts = (d.get("start", {}).get("timestamp", {}) or {}).get("timesecs")
    if ts:
        out["start_local"] = datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    end = d["end"] or {}
    sent = end.get("sum_sent")
    recv = end.get("sum_received")
    udp = end.get("sum")
    if sent:
        out["sent"] = sent
    if recv:
        out["recv"] = recv
    if udp and udp.get("jitter_ms") is not None:
        out["udp"] = udp
    for iv in d.get("intervals", []):
        s = iv.get("sum", {})
        if s:
            out["intervals"].append({
                "rel_start": s.get("start"), "rel_end": s.get("end"),
                "bps": s.get("bits_per_second"),
                "bytes": s.get("bytes"),
                "retransmits": s.get("retransmits"),
                "packets": s.get("packets"),
                "omitted": bool(s.get("omitted", False)),
            })
    out["ok"] = bool(out["intervals"] or out["sent"] or out["udp"])
    return out

def parse_iperf3_server_tcp(text):
    """从 server 文本提取 TCP receiver 汇总行（接收端真实到达吞吐）:
       [  5]   0.00-11.24  sec  1.25 MBytes   933 Kbits/sec                  receiver
    高 RTT 卫星链路（管道效应）下，客户端文本的 receiver 汇总常为 0（#19 已知），
    server 侧 receiver 行才是接收端权威来源。UDP 见 parse_iperf3_server_udp。"""
    if not text:
        return None
    m = re.search(
        r"([\d.]+)\s+(\w+Bytes)\s+([\d.]+)\s+([KMG]?bits/sec)\s+receiver", text)
    if not m:
        return None
    nbytes, nunit, rate, runit = m.group(1), m.group(2), m.group(3), m.group(4)
    bps = float(rate) * (1e9 if runit.startswith("G") else (1e6 if runit.startswith("M") else 1e3))
    mult = {"Bytes": 1, "KBytes": 1e3, "MBytes": 1e6, "GBytes": 1e9}.get(nunit, 1)
    try:
        by = int(float(nbytes) * mult)
    except (ValueError, TypeError):
        by = None
    return {"bits_per_second": bps, "bytes": by}

def parse_iperf3_server_udp(text):
    """从 server 文本提取 UDP receiver 汇总行（含真实到达吞吐/丢包/抖动）:
       [  5]   0.00-10.69   sec  2.35 MBytes  1.85 Mbits/sec  4.635 ms  0/1705 (0%)  receiver"""
    if not text:
        return None
    m = re.search(
        r"([\d.]+)\s+(\w+Bytes)\s+([\d.]+)\s+([KMG]?bits/sec)\s+"
        r"([\d.]+)\s*ms\s+(\d+)/(\d+)\s+\(([\d.]+)%\)\s+receiver", text)
    if not m:
        return None
    nbytes, nunit, rate, runit = m.group(1), m.group(2), m.group(3), m.group(4)
    bps = float(rate) * (1e9 if runit.startswith("G") else (1e6 if runit.startswith("M") else 1e3))
    mult = {"Bytes": 1, "KBytes": 1e3, "MBytes": 1e6, "GBytes": 1e9}.get(nunit, 1)
    try:
        by = int(float(nbytes) * mult)
    except (ValueError, TypeError):
        by = None
    return {"bits_per_second": bps, "bytes": by,
            "jitter_ms": float(m.group(5)),
            "lost": int(m.group(6)), "total": int(m.group(7)),
            "loss_pct": float(m.group(8))}

# ---- iperf3 文本实时输出解析（Web 测试用；未使用 -J 时的兜底结构化解析）----
# 文本格式（iperf3 -i 逐行）:
#   [  5]   0.00-1.00   sec  12.1 MBytes   101 Mbits/sec    ...      sender/receiver
#   [  5]   0.00-1.00   sec  12.1 MBytes   101 Mbits/sec   0  ...  retr   (TCP)
#   [  5]   0.00-1.00   sec  12.1 MBytes   101 Mbits/sec   1.234 ms  0/1234 (0%)  (UDP)
def parse_iperf3_text(text):
    """解析 iperf3 文本输出（客户端）。返回 dict；ok=False 时给出原因。"""
    out = {"ok": False, "error": None, "sent": None, "recv": None, "udp": None,
           "intervals": []}
    if not text:
        out["error"] = "无输出"
        return out
    # 每个 interval 行: 前导 [id] 区间 ... 传输 比特率 [抖动 丢包 (丢包率)] [重传] [sender|receiver]
    iv_re = re.compile(
        r"^\s*\[\s*\d+\]\s+([\d.]+)-([\d.]+)\s+sec\s+"
        r"([\d.]+)\s+(\w?Bytes)\s+([\d.]+)\s+([KMG]?bits/sec)\s+"
        r"(?:([\d.]+)\s*ms\s+)?(?:(\d+)/(\d+)\s+\(([\d.]+)%\)\s+)?"
        r"(?:(\d+)\s+)?"
        r"(?:([\d.]+)\s+(\w?Bytes)\s*)?"
        r"(sender|receiver)?\s*$")
    sent = recv = udp = None
    for ln in text.splitlines():
        m = iv_re.match(ln)
        if not m:
            continue
        start, end, nbytes, nunit, rate, runit = m.group(1), m.group(2), m.group(3), m.group(4), m.group(5), m.group(6)
        jitter, lost, total, loss_pct = m.group(7), m.group(8), m.group(9), m.group(10)
        retr = m.group(11)
        role = m.group(14)
        bps = float(rate) * (1e9 if runit.startswith("G") else (1e6 if runit.startswith("M") else 1e3))
        if not role:
            # 逐秒窗口行（无 sender/receiver 标记）→ 写入 intervals
            # 键名与 parse_iperf3(JSON) 一致: rel_start/rel_end/bps，便于 ingest 统一消费
            out["intervals"].append({"rel_start": float(start), "rel_end": float(end),
                                     "bps": bps, "bytes": _fmt_bytes(nbytes, nunit),
                                     "retransmits": int(retr) if retr else None,
                                     "packets": int(lost) + int(total) if lost and total else None,
                                     "jitter_ms": float(jitter) if jitter else None,
                                     "omitted": False})
            continue
        # 汇总行（带 sender/receiver 标记）→ 更新 sent/recv/udp，不进 intervals（避免与逐秒点重复）
        if role == "sender" and sent is None:
            sent = {"bits_per_second": bps, "bytes": _fmt_bytes(nbytes, nunit),
                    "retransmits": int(retr) if retr else None}
        if role == "receiver" and recv is None:
            recv = {"bits_per_second": bps, "bytes": _fmt_bytes(nbytes, nunit)}
        if role == "receiver" and lost and total:
            udp = {"jitter_ms": float(jitter), "lost_packets": int(lost),
                   "packets": int(total),
                   "lost_percent": round(int(lost) / int(total) * 100, 4) if int(total) else None}
    if not out["intervals"]:
        m = re.search(r"\[stderr\]\s*(.+)", text or "")
        out["error"] = (m.group(1).strip() if m else "无法解析 iperf3 文本输出")
        return out
    out["sent"] = sent
    out["recv"] = recv
    out["udp"] = udp
    out["ok"] = True
    return out

def _fmt_bytes(n, unit):
    mul = {"Bytes": 1, "KBytes": 1e3, "MBytes": 1e6, "GBytes": 1e9}.get(unit, 1)
    try:
        return int(float(n) * mul)
    except (ValueError, TypeError):
        return None

# ---------------- ping ----------------
_PKT = re.compile(r"icmp_seq=(\d+).*?time=([\d.]+)\s*ms")
_SUM = re.compile(r"(\d+)\s+packets transmitted,\s+(\d+)\s+(?:packets\s+)?received")
_ERR = re.compile(r"\+(\d+)\s+errors")
_RTT = re.compile(r"rtt min/avg/max/mdev\s*=\s*([\d.]+)/([\d.]+)/([\d.]+)/([\d.]+)")

def parse_ping(text):
    out = {"ok": False, "per_pkt": [], "stats": None}
    if not text:
        return out
    for m in _PKT.finditer(text):
        out["per_pkt"].append({"seq": int(m.group(1)), "rtt_ms": float(m.group(2))})
    sm = _SUM.search(text)
    if sm:
        tx, rx = int(sm.group(1)), int(sm.group(2))
        em = _ERR.search(text)
        rm = _RTT.search(text)
        stats = {"tx": tx, "rx": rx,
                 "loss_pct": round((tx - rx) / tx * 100, 4) if tx else None,
                 "errors": int(em.group(1)) if em else 0}
        if rm:
            stats.update(rtt_min=float(rm.group(1)), rtt_avg=float(rm.group(2)),
                         rtt_max=float(rm.group(3)), rtt_mdev=float(rm.group(4)))
        out["stats"] = stats
        out["ok"] = True
    return out

# ---------------- OpenSAND 探针 CSV ----------------
def read_probe_csv(path, t1=None, t2=None):
    """读取（可选窗口过滤）探针 CSV。返回 (header_cols, [ {ts, values(list or None)} ])
    性能路径：给定 t1 时走「尾部块读取 + 字典序预筛」——CSV 按时间升序追加，
    时间戳格式固定（YYYY-MM-DD HH:MM:SS[.ms]），字符串比较与时间序一致，可先按前缀秒级快筛
    跳过旧行，只对窗口附近行做 strptime；块不足覆盖窗口时按 3 倍扩块重读。"""
    try:
        f = open(path, "rb")
    except OSError:
        return [], []
    try:
        header = f.readline().decode("utf-8", errors="replace").rstrip("\n").split(";")
        rows = []
        if t1 is None:
            for raw in f:
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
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
                if (t2 and dt > t2):
                    continue
                rows.append({"ts": dt.strftime("%Y-%m-%d %H:%M:%S.%f")[:-3],
                             "vals": line.split(";")[1:], "dt": dt})
            return header, rows
        # ---- 快速路径：尾部块读取 + 秒级字典序过滤（不走 strptime）----
        # ts 输出保持原始行首字段（含毫秒）；下游分桶均用 ts[:19]。
        t1s = t1.strftime("%Y-%m-%d %H:%M:%S")[:19]
        t2s = t2.strftime("%Y-%m-%d %H:%M:%S")[:19] if t2 else None
        size = os.fstat(f.fileno()).st_size
        chunk = 6 * 1024 * 1024  # 起始 6MB ≈ ST 约 3 万行（约 27 分钟），足够 15 分钟窗口
        while True:
            start = max(0, size - chunk)
            f.seek(start)
            buf = f.read(size - start).decode("utf-8", errors="replace")
            lines = buf.split("\n")
            if start > 0:
                lines = lines[1:]  # 丢弃首行（可能被截断）
            rows = []
            for line in lines:
                line = line.rstrip("\r")
                if not line or ";" not in line:
                    continue
                head, _, rest = line.partition(";")
                ts = head.strip()
                if len(ts) < 19:
                    continue  # 非时间戳行
                sec = ts[:19]
                if sec < t1s:  # 字典序快筛：旧行只做 partition，不全列 split
                    continue
                if t2s and sec > t2s:
                    continue
                rows.append({"ts": ts, "vals": rest.split(";")})
            # 覆盖判断：块内首条数据行的秒级时间已早于 t1（窗口起点在块内）或已读到文件头，
            # 否则 3 倍扩块重读。注意不能用 rows[0]（它是过滤后的首行，恒 ≥ t1，判断失效）。
            covered = start == 0
            if not covered and lines:
                first_ts = lines[0].partition(";")[0].strip()
                covered = len(first_ts) >= 19 and first_ts[:19] < t1s
            if covered:
                break
            chunk *= 3
        return header, rows
    finally:
        f.close()

# 指标映射: (header 子串, metric 名, 单位, 聚合方式 mean|last)
# 聚合规则: mean=窗口内非空均值(速率型), last=窗口内最后非空值(水位型)
GW_METRICS = [
    ("phy.uplink_attenuation",        "uplink_attenuation_db",   "dB",     "last"),
    ("phy.downlink_attenuation",      "downlink_attenuation_db", "dB",     "last"),
    ("phy.total_cn",                  "total_cn_db",             "dB",     "mean"),
    ("phy.delay",                     "phy_delay_ms",            "ms",     "mean"),
    ("phy.drops",                     "phy_drops",               "帧",     "last"),
    ("global.st_number",              "st_number",               "个",     "last"),
    ("up_forward_modcod.sent_modcod", "fwd_modcod",              "modcod", "last"),  # GW 发送端视角（诊断用）；前向链路与 C/N 对应的主口径见 ST 的 fwd_recv_modcod
    ("rbdc.rbdc_requested_capacity",  "rbdc_requested_kbps",     "Kbit/s", "mean"),
    ("rbdc.rbdc_allocated",           "rbdc_allocated_kbps",     "Kbit/s", "mean"),
    ("standard.throughputs.l2_to_sat_after_sched.total", "gw_fwd_total_kbps", "Kbit/s", "mean"),
    ("throughputs.l2_from_sat",       "gw_ret_from_sat_kbps",    "Kbit/s", "mean"),
]
ST_METRICS = [
    ("up_return_modcod.sent_modcod",  "ret_modcod",              "modcod", "last"),
    ("down_forward_modcod.received_modcod", "fwd_recv_modcod",   "modcod", "last"),  # ST 前向接收端 MODCOD：GW-SAT-ST 前向链路与 C/N(phy.total_cn) 一一对应的主口径
    ("throughputs.l2_to_sat_after_sched.total", "st_up_total_kbps", "Kbit/s", "mean"),
    ("throughputs.l2_from_sat.total", "st_down_total_kbps",      "Kbit/s", "mean"),
    ("allocation.total",              "alloc_total_kbps",        "Kbit/s", "last"),
    ("request.rbdc",                  "st_rbdc_req_kbps",        "Kbit/s", "mean"),
    ("phy.uplink_attenuation",        "uplink_attenuation_db",   "dB",     "last"),
    ("phy.downlink_attenuation",      "downlink_attenuation_db", "dB",     "last"),
    ("phy.total_cn",                  "total_cn_db",             "dB",     "mean"),
    ("phy.delay",                     "phy_delay_ms",            "ms",     "mean"),
]

def col_index(header, key):
    """按 header 子串唯一匹配列号；歧义/缺失返回 None。"""
    hit = [i for i, h in enumerate(header) if key in h]
    return hit[0] if len(hit) == 1 else None

def aggregate_1s(header, rows, metric_map):
    """53ms/1Hz 行 → 1s 桶聚合。缺失桶跳过（不前值填充）。"""
    cols = {key: col_index(header, key) for key, _n, _u, _a in metric_map}
    buckets = {}
    for r in rows:
        sec = r["ts"][:19]  # 秒级
        b = buckets.setdefault(sec, {})
        for key, name, unit, agg in metric_map:
            ci = cols[key]
            # col_index 返回 header 0 基列号（header[0] 是 Date 列）；
            # read_probe_csv 产出的 vals 已去掉 Date 列，vals[i] 对应 header[i+1]，
            # 故取值须用 ci-1；ci==0（Date 列）视为无效。
            if ci is None or ci < 1:
                continue
            vi = ci - 1
            if vi >= len(r["vals"]):
                continue
            raw = r["vals"][vi].strip()
            if raw == "":
                continue
            try:
                v = float(raw)
            except ValueError:
                continue
            lst = b.setdefault(name, {"vals": [], "agg": agg})
            lst["vals"].append(v)
    out = {}
    for sec, b in buckets.items():
        secvals = {}
        for name, d in b.items():
            vs = d["vals"]
            secvals[name] = sum(vs) / len(vs) if d["agg"] == "mean" else vs[-1]
        out[sec] = secvals
    return [dict(ts=s, **out[s]) for s in sorted(out)]

# ---------------- OpenSAND 日志事件 ----------------
EVENT_PATTERNS = [
    (re.compile(r"the scheduling of a multicast frame failed", re.I), "multicast_sched_fail"),
    (re.compile(r"Tal_Id.*can not be retrieved", re.I),                "tal_id_missing"),
    (re.compile(r"failed to schedule encapsulation packets", re.I),    "fifo_sched_fail"),
    (re.compile(r"it seems NCC rebooted", re.I),                       "ncc_reboot"),
    (re.compile(r"rle failed to decaspulate|rle_log\(\)", re.I),       "rle_decap_fail"),
    (re.compile(r"Login sent to GW|Login complete|Logon request received|Logon response send", re.I), "logon"),
    (re.compile(r"Schemas validity error", re.I),                      "schema_validity"),
    (re.compile(r"failed to process event (\w+)"),                     "event_fail"),
]
_LOG = re.compile(
    r"^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\]\[(\w+)\]\[(\w+)\]\[([^\]]+)\]\[([^\]]+)\]\s?(.*)$")

def parse_log_line(line):
    m = _LOG.match(line)
    if not m:
        return None
    ts, level, entity, category, loc_, msg = m.groups()
    pattern = "other"
    for pat, name in EVENT_PATTERNS:
        pm = pat.search(line)
        if pm:
            pattern = name
            if name == "event_fail":
                pattern = f"event_{pm.group(1)}_fail"
            break
    return {"ts": ts, "level": level, "entity": entity, "category": category,
            "pattern": pattern, "raw": line.rstrip()}

def fmt_local(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
