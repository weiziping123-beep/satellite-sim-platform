#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ingest.py — 归档任务 → 结构化入库（幂等：按 task_id 跳过已有记录）"""
import json
import os
import re
import sys
from datetime import datetime, timedelta

import db
import parsers
from parsers import parse_iperf3, parse_iperf3_text, parse_iperf3_server_udp, parse_iperf3_server_tcp, parse_ping, \
    read_probe_csv, aggregate_1s, parse_log_line, fmt_local, \
    GW_METRICS, ST_METRICS, load_modcod_table

import paths   # P2.1：统一路径解析
ROOT = paths.root()
ARCHIVE = f"{ROOT}/test-platform/archive/tasks"
TOPOLOGY_XML = f"{paths.et2()}/gw/topology_updated.xml"
PARSER_VERSION = "1.0.0"

# 默认业务阈值（可在 meta/params 覆盖）
PING_LOSS_MAX_PCT = 0.0
UDP_ACH_MIN_PCT = 80.0
UDP_LOSS_MAX_PCT = 1.0
TCP_MIN_MBPS = 0.01

ENT_CONF2NS = {"gw": "gw6", "sat": "sat0", "st1": "st1", "st2": "st2"}

def classify_ping(p, exit_code, timed_out):
    if timed_out:
        return "fail_process", "测试进程超时被终止"
    st = p["stats"]
    if st:
        if (st["loss_pct"] or 0) <= PING_LOSS_MAX_PCT:
            return "pass", ""
        reason = "目标不可达(100%丢包)" if st["rx"] == 0 else f"丢包率 {st['loss_pct']}% 超阈值 {PING_LOSS_MAX_PCT}%"
        return "fail_metric", reason
    if exit_code not in (0, None):
        return "fail_process", f"ping 退出码 {exit_code} 且无统计输出"
    return "fail_collect", "输出无法解析为统计结果"

def classify_iperf(p, exit_code, timed_out, kind, params):
    if timed_out:
        return "fail_process", "测试进程超时被终止"
    if p["ok"]:
        if kind == "iperf3_tcp":
            bps = (p["sent"] or {}).get("bits_per_second") or 0
            if bps / 1e6 >= TCP_MIN_MBPS:
                return "pass", ""
            return "fail_metric", f"TCP 吞吐 {bps/1e6:.3f} Mbps 低于 {TCP_MIN_MBPS} Mbps"
        # udp
        udp = p["udp"] or {}
        bps, total = udp.get("bits_per_second") or 0, udp.get("packets") or 0
        loss = udp.get("lost_percent")
        if loss is not None and loss > UDP_LOSS_MAX_PCT:
            return "fail_metric", f"UDP 丢包率 {loss:.2f}% 超阈值 {UDP_LOSS_MAX_PCT}%"
        target = params.get("rate_bps")
        ach = (bps / target * 100) if target else None
        if ach is None or ach >= UDP_ACH_MIN_PCT:
            return "pass", ""
        return "fail_metric", f"UDP 吞吐达成率 {ach:.1f}% 低于 {UDP_ACH_MIN_PCT}%"
    if exit_code not in (0, None):
        return "fail_process", f"iperf3 退出码 {exit_code}: {p['error']}"
    return "fail_collect", f"输出无法解析: {p['error']}" or "输出无法解析"

def parse_rate_bps(rate):
    if not rate:
        return 2e6
    m = re.match(r"([\d.]+)\s*([KMG]?)", str(rate))
    if not m:
        return None
    v = float(m.group(1))
    return v * {"": 1, "K": 1e3, "M": 1e6, "G": 1e9}[m.group(2)]

def entity_start_times(meta):
    """从 topology 快照提取实体启动时刻（用于瞬态错误判定）。"""
    out = {}
    for proc in (meta.get("topology", {}) or {}).get("opensand_procs", []):
        try:
            dt = datetime.strptime(proc["start_local"], "%a %b %d %H:%M:%S %Y")
        except ValueError:
            continue
        ent = ENT_CONF2NS.get(proc.get("conf_dir"))
        if ent:
            out[ent] = dt
    return out

def ingest_task(conn, tdir, force=False):
    meta_path = os.path.join(tdir, "meta.json")
    if not os.path.exists(meta_path):
        return None
    meta = json.load(open(meta_path, encoding="utf-8"))
    tid = meta["task_id"]
    cur = conn.execute("SELECT 1 FROM test_task WHERE task_id=?", (tid,)).fetchone()
    if cur and not force:
        return {"task_id": tid, "skipped": True}
    if cur:
        for tbl, key in [("test_task", "task_id"), ("test_task_summary", "task_id"),
                         ("metric_point", "task_id"), ("csv_probe_row", "task_id"),
                         ("anomaly_event", "task_id"), ("topology_snapshot", "task_id")]:
            conn.execute(f"DELETE FROM {tbl} WHERE {key}=?", (tid,))
    now = fmt_local(datetime.now())
    kind = meta["test_kind"]
    exit_code = meta.get("exit_code")
    timed_out = bool(meta.get("timed_out"))
    params = dict(meta.get("params", {}))
    result, reason = None, None
    summary = {"parser_version": PARSER_VERSION}
    biz_points = []   # (ts, entity='biz', metric, value, unit, src_col)
    t_start = datetime.strptime(meta["t_start"], "%Y-%m-%d %H:%M:%S.%f")
    summary["src_addr"] = meta.get("src_addr"); summary["dst_addr"] = meta.get("dst_addr")

    if kind == "ping":
        raw = open(os.path.join(tdir, "ping_raw.txt"), encoding="utf-8", errors="replace").read() \
            if os.path.exists(os.path.join(tdir, "ping_raw.txt")) else None
        p = parse_ping(raw)
        result, reason = classify_ping(p, exit_code, timed_out)
        st = p["stats"] or {}
        # 逐包 RTT: ts = t_start + (seq-1)*interval(默认1s，标注派生口径)
        # Slotted Aloha / CRDSA 副本会让同一 icmp_seq 多次到达（DUP 行），
        # 派生 ts 相同会触发 metric_point 唯一键冲突：每个 seq 只入一条（取首见）
        seen_seq = set()
        for pk in p["per_pkt"]:
            if pk["seq"] in seen_seq:
                continue
            seen_seq.add(pk["seq"])
            ts = fmt_local(t_start + timedelta(seconds=pk["seq"] - 1))
            biz_points.append((ts, "biz", "ping_rtt_ms", pk["rtt_ms"], "ms", "derived:icmp_seq*dt(1s)"))
        # DUP 副本数量记入 summary（随机接入多副本接收的自然效应）
        dup_count = max(0, len(p["per_pkt"]) - len(seen_seq))
        summary["ping"] = {"stats": st, "per_pkt": p["per_pkt"],
                           "duplicates": dup_count, "exit_code": exit_code}
    else:
        raw_txt = None
        ipath = os.path.join(tdir, "iperf3_client.json")
        itext = os.path.join(tdir, "iperf3_client.txt")
        if os.path.exists(ipath):
            raw_txt = open(ipath, encoding="utf-8", errors="replace").read()
        elif os.path.exists(itext):
            raw_txt = open(itext, encoding="utf-8", errors="replace").read()
        p = parse_iperf3(raw_txt)
        # 文本实时输出（Web 测试）兜底解析：无 JSON 时用文本解析
        if not p["ok"] and raw_txt and os.path.exists(itext):
            p = parse_iperf3_text(raw_txt)
        srv_txt = None
        spath = os.path.join(tdir, "iperf3_server.txt")
        if os.path.exists(spath):
            srv_txt = open(spath, encoding="utf-8", errors="replace").read()
        if p["ok"] and kind == "iperf3_udp":
            params["rate_bps"] = parse_rate_bps(meta.get("params", {}).get("rate", "2M"))
            # UDP 真实到达吞吐/丢包/抖动以接收端（server 侧 receiver）汇总为准；
            # 客户端 udp dict 通常无 bits_per_second，这里用 server 端补充，避免达成率恒 0
            _su = parse_iperf3_server_udp(srv_txt)
            if _su:
                # server 侧 receiver 是 UDP 到达的权威来源，用其指标覆盖 client 占位值
                p["udp"] = {
                    "bits_per_second": _su.get("bits_per_second"),
                    "jitter_ms": _su.get("jitter_ms"),
                    "lost_packets": _su.get("lost"),
                    "packets": _su.get("total"),
                    "lost_percent": _su.get("loss_pct"),
                }
        if p["ok"] and kind == "iperf3_tcp":
            # TCP 接收端吞吐：高 RTT 链路 client 文本 receiver 汇总常为 0（管道效应，#19），
            # server 端 receiver 才是接收端权威来源（反向任务 GW→ST 时尤其明显）
            _st = parse_iperf3_server_tcp(srv_txt)
            if _st and _st.get("bits_per_second") is not None:
                if not p["recv"] or not p["recv"].get("bits_per_second"):
                    p["recv"] = {"bits_per_second": _st["bits_per_second"], "bytes": _st.get("bytes")}
                else:
                    # 双源都有时保留 server 值并留 client 原值入 summary 备查
                    p["recv_client_view"] = p["recv"]
                    p["recv"] = {"bits_per_second": _st["bits_per_second"], "bytes": _st.get("bytes")}
        result, reason = classify_iperf(p, exit_code, timed_out, kind, params)
        # 逐秒 sender 吞吐（基时: p.start_local——iperf3 自身启动时刻，本地化；
        # 文本兜底解析无 start_local 时，用 tester 记录的 client_start 作基准）
        base = None
        _base_s = p.get("start_local") or meta.get("client_start")
        if _base_s:
            base = datetime.strptime(_base_s, "%Y-%m-%d %H:%M:%S.%f")
        prefix = "tcp" if kind == "iperf3_tcp" else "udp"
        for iv in p["intervals"]:
            if base and iv["rel_start"] is not None and not iv["omitted"]:
                ts = fmt_local(base + timedelta(seconds=iv["rel_start"]))
                metric = f"{prefix}_bps_sender" if kind == "iperf3_tcp" else f"{prefix}_bps"
                biz_points.append((ts, "biz", metric, iv["bps"], "bit/s", "iperf3:_intervals[].sum.bits_per_second"))
                if kind == "iperf3_tcp" and iv.get("retransmits") is not None:
                    biz_points.append((ts, "biz", "tcp_retrans", iv["retransmits"], "次/秒", "iperf3:retransmits"))
        summary["iperf3"] = {
            "ok": p["ok"], "error": p["error"], "start_local": p.get("start_local"),
            "client_start": meta.get("client_start"),
            "sent": p["sent"], "recv": p["recv"], "udp": p["udp"],
            "server_udp": parse_iperf3_server_udp(srv_txt) if kind == "iperf3_udp" else None,
            "server_tcp": parse_iperf3_server_tcp(srv_txt) if kind == "iperf3_tcp" else None,
            "exit_code": exit_code,
        }

    # ---- 网元联动: csv_window → 1s 聚合 → metric_point + raw 行 ----
    net_points = []
    cw = os.path.join(tdir, "csv_window")
    for ent_file, ent in (("gw6.csv", "gw6"), ("st1.csv", "st1"), ("st2.csv", "st2")):
        path = os.path.join(cw, ent_file)
        if not os.path.exists(path):
            continue
        header, rows = read_probe_csv(path)
        if not header:
            continue
        mmap = GW_METRICS if ent == "gw6" else ST_METRICS
        units = {name: unit for _k, name, unit, _a in mmap}
        aggs = {name: agg for _k, name, _u, agg in mmap}
        for r in rows:
            parsed = {}
            for i, h in enumerate(header):
                if i == 0:
                    continue
                v = r["vals"][i - 1].strip() if (i - 1) < len(r["vals"]) else ""
                if v not in ("", None):
                    try:
                        parsed[h] = float(v)
                    except ValueError:
                        parsed[h] = v
            conn.execute("INSERT OR REPLACE INTO csv_probe_row VALUES (?,?,?,?,?)",
                         (tid, r["ts"], ent, "", json.dumps(parsed, ensure_ascii=False)))
        # 更新 raw 字段（保原始行文本，可全文复算）
        raw_by_ts = {}
        with open(path, encoding="utf-8", errors="replace") as f:
            f.readline()
            for line in f:
                k = line.split(";", 1)[0].strip()
                if k:
                    raw_by_ts[k] = line.rstrip("\n")
        for k, v in raw_by_ts.items():
            conn.execute("UPDATE csv_probe_row SET raw=? WHERE task_id=? AND ts=? AND entity=?",
                         (v, tid, k, ent))
        for pt in aggregate_1s(header, rows, mmap):
            for name, val in pt.items():
                if name == "ts":
                    continue
                net_points.append((tid, pt["ts"], ent, name, val, units.get(name, ""), f"csv:{ent_file}:{name}({aggs.get(name,'?')}1s聚合)"))

    # ---- 日志切片 → 事件 ----
    starts = entity_start_times(meta)
    ev_count = 0
    sl = os.path.join(tdir, "syslogs_slice")
    for ent_file in os.listdir(sl) if os.path.isdir(sl) else []:
        ent = ent_file[:-4] if ent_file.endswith(".log") else None
        if not ent:
            continue
        for line in open(os.path.join(sl, ent_file), encoding="utf-8", errors="replace"):
            ev = parse_log_line(line)
            if not ev:
                continue
            try:
                ev_dt = datetime.strptime(ev["ts"], "%Y-%m-%d %H:%M:%S.%f")
            except ValueError:
                continue
            trans = 0
            ent_start = starts.get(ev["entity"]) or starts.get(ent)
            if ent_start and (ev_dt - ent_start).total_seconds() <= 5.0 and "fail" in ev["pattern"]:
                trans = 1
            conn.execute(
                "INSERT OR IGNORE INTO anomaly_event (ts,entity,level,category,pattern,is_transient,task_id,raw_line,file_path) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (ev["ts"], ev["entity"], ev["level"], ev["category"], ev["pattern"], trans, tid,
                 ev["raw"], f"archive:{tid}/syslogs_slice/{ent_file}"))
            ev_count += 1

    # ---- 拓扑快照 ----
    conn.execute("INSERT INTO topology_snapshot (ts,task_id,entities,discovered_from) VALUES (?,?,?,?)",
                 (now, tid, json.dumps(meta.get("topology", {}), ensure_ascii=False),
                  "capture_test.py"))

    # ---- 写库 ----
    status = "done"
    conn.execute(
        "INSERT INTO test_task (task_id,test_kind,src_entity,dst_entity,src_addr,dst_addr,params,"
        "status,result,result_reason,t_start,t_end,t_end_receiver,trigger_mode,exit_code,archive_dir,notes,created_at,updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, kind, meta["src_entity"], meta["dst_entity"], meta.get("src_addr"), meta.get("dst_addr"),
         json.dumps(params, ensure_ascii=False), status, result, reason,
         meta["t_start"], meta.get("t_end"), None, meta.get("trigger_mode", "manual"),
         exit_code, tdir, meta.get("notes", ""), now, now))
    conn.execute("DELETE FROM test_task_summary WHERE task_id=?", (tid,))
    sm = summary.get("iperf3", {})
    pg = summary.get("ping", {})
    st_ = pg.get("stats") or {}
    ips = sm.get("sent") or {}
    ipr = sm.get("recv") or {}
    iu = sm.get("udp") or {}
    srv = sm.get("server_udp") or {}
    ach = None
    if kind == "iperf3_udp" and iu.get("bits_per_second") is not None and params.get("rate_bps"):
        ach = round(iu["bits_per_second"] / params["rate_bps"] * 100, 2)
    # 吞吐稳定性 CV: 逐秒bps
    cv = None
    seq_bps = [x[3] for x in biz_points if x[2].endswith(("bps_sender", "udp_bps")) and x[3] is not None]
    if len(seq_bps) >= 2:
        mean = sum(seq_bps) / len(seq_bps)
        if mean > 0:
            var = sum((b - mean) ** 2 for b in seq_bps) / len(seq_bps)
            cv = round((var ** 0.5) / mean * 100, 2)
    conn.execute(
        "INSERT INTO test_task_summary VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid,
         ips.get("bits_per_second"), ipr.get("bits_per_second"),
         ips.get("seconds"), ipr.get("seconds"),
         ips.get("retransmits"), ips.get("bytes"),
         iu.get("bits_per_second"), iu.get("jitter_ms"),
         srv.get("lost", iu.get("lost_packets")), srv.get("total", iu.get("packets")),
         srv.get("loss_pct", iu.get("lost_percent")),
         params.get("rate_bps"),
         st_.get("rtt_min"), st_.get("rtt_avg"), st_.get("rtt_max"), st_.get("rtt_mdev"),
         st_.get("tx"), st_.get("rx"), st_.get("loss_pct"), st_.get("errors"),
         ach, cv, json.dumps(summary, ensure_ascii=False)))
    conn.execute("DELETE FROM metric_point WHERE task_id=?", (tid,))
    for ts, ent, metric, val, unit, src in biz_points:
        conn.execute("INSERT INTO metric_point VALUES (?,?,?,?,?,?,?)", (tid, ts, ent, metric, val, unit, src))
    for tid_, ts, ent, name, val, unit, src in net_points:
        conn.execute("INSERT OR REPLACE INTO metric_point VALUES (?,?,?,?,?,?,?)",
                     (tid_, ts, ent, name, val, unit, src))
    conn.commit()
    return {"task_id": tid, "result": result, "reason": reason,
            "biz_points": len(biz_points), "net_points": len(net_points), "events": ev_count}

def ingest_all(force_task=None):
    if force_task:
        tdirs = [os.path.join(ARCHIVE, force_task)]
    else:
        tdirs = sorted(os.path.join(ARCHIVE, d) for d in os.listdir(ARCHIVE)
                       if os.path.isdir(os.path.join(ARCHIVE, d))) if os.path.isdir(ARCHIVE) else []
    load_modcod_table(TOPOLOGY_XML)
    conn = db.connect()
    results = []
    for tdir in tdirs:
        try:
            r = ingest_task(conn, tdir, force=bool(force_task))
            if r:
                results.append(r)
        except Exception as e:  # 单任务失败不阻断其它任务
            results.append({"task_id": os.path.basename(tdir), "error": f"{type(e).__name__}: {e}"})
    conn.close()
    return results

if __name__ == "__main__":
    tasks = sys.argv[1] if len(sys.argv) > 1 else None
    print(json.dumps(ingest_all(tasks), ensure_ascii=False, indent=1))
