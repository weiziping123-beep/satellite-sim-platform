#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""server.py — DVB-RCS2 卫星通信业务测试与性能分析平台 后端
Python 3 标准库实现（http.server + sqlite3），无第三方依赖，非 root 运行。
启动: python3 server.py [port]   默认 127.0.0.1:8765
"""
import json
import os
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta

import paths   # P2.1：统一路径解析（engine log 根等）
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import db
import ingest
import monitor as monitor_mod
import params as params_mod
import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
import tester
import v2_api
import video                  # P4-V1 视频链路传输对比（纯新增模块；帧/上传为二进制端点，在 _do_get/_do_post 特例分发）
import warmup
import resource_lock          # P2.5：仿真资源独占锁（租约 + token 豁免）
import scenario_manager     # P2.4：标准场景清单与校验（只读）

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRONTEND = os.path.join(BASE, "frontend")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("TESTVIZ_PORT", "8765"))
HOST = os.environ.get("TESTVIZ_HOST", "127.0.0.1")

_lock = threading.Lock()

# fix 2026-11-11：/api/monitor/data live 模式 TTL 缓存（3s，最多 4 键）+ 计算互斥 + 有界线程池。
# 背景：三终端运行态下该端点 collect+序列化 ≈5s，超过监控页 5s 自动刷新间隔；用户浏览器
# 常年积存多个旧标签页（实测 127 个连接）各带不同 range，自动刷新风暴使 ThreadingHTTPServer
# 无界线程池堆积死亡螺旋（实测 RSS 4.6GB / 115 线程，静态页 16s）。三层防线：
# ① 有界线程池：超额连接立即关闭，客户端下一轮刷新自然恢复（GIL 竞争有上限）；
# ② 多键小缓存：不同 range/groups 各自命中，互不驱逐；
# ③ 计算互斥：同键并发只算一次，等待者取新鲜缓存。
_MON_DATA_LOCK = threading.Lock()
_MON_DATA_CACHE = {}          # {key: (ts, payload_bytes)}，live 模式专用
_MON_DATA_CACHE_MAX = 8        # fix 2026-11-12：4→8——多标签页各带不同 range/scope 时 4 键易驱逐抖动
_MON_DATA_TTL = 3.0

# fix 2026-11-12：访问日志（时长/状态码）——log_message 既有设计静默，性能劣化时
# 只能靠外部计时猜测，无法归因到具体端点。轮转：超 4MB 保留一代（access.log.1）。
# 断连记 code=-1（客户端放弃等待是资源饱和的直观证据）。
_ACCESS_LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".temp", "access.log")
_ACCESS_LOG_MAX = 4 * 1024 * 1024
_ACCESS_LOCK = threading.Lock()

def _access_log(path, dur_ms, code):
    try:
        with _ACCESS_LOCK:
            try:
                if os.path.getsize(_ACCESS_LOG) > _ACCESS_LOG_MAX:
                    os.replace(_ACCESS_LOG, _ACCESS_LOG + ".1")
            except OSError:
                pass
            with open(_ACCESS_LOG, "a", encoding="utf-8") as f:
                f.write(f"{datetime.now().strftime('%Y-%m-%d %H:%M:%S.%f')[:-3]}\t"
                        f"{dur_ms:.0f}\t{code}\t{path}\n")
    except OSError:
        pass   # 日志失败不影响请求


class BoundedThreadingHTTPServer(ThreadingHTTPServer):
    """fix 2026-11-11：有界工作线程池（默认 16）。无界 per-connection 线程在自动刷新
    风暴下堆积死亡螺旋；超额请求立即断连，浏览器下轮刷新自动重试。"""
    daemon_threads = True

    def __init__(self, addr, handler, max_workers=16):
        super().__init__(addr, handler)
        self._sem = threading.BoundedSemaphore(max_workers)

    def process_request(self, request, client_address):
        if not self._sem.acquire(blocking=False):
            self.shutdown_request(request)   # 过载：立即断连（比排队拖垮全局更优）
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._sem.release()

def q(sql, args=(), one=False):
    with _lock:
        conn = db.connect()
        try:
            cur = conn.execute(sql, args)
            rows = [dict(r) for r in cur.fetchall()]
            conn.close()
            return (rows[0] if rows else None) if one else rows
        except sqlite3.Error:
            conn.close()
            raise

TASK_COLS = "t.task_id,t.test_kind,t.src_entity,t.dst_entity,t.params,t.status,t.result,t.result_reason," \
            "t.t_start,t.t_end,t.exit_code,t.notes"
SUM_COLS = "s.tcp_bps_sender,s.tcp_bps_receiver,s.tcp_retransmits,s.tcp_seconds_sender,s.tcp_seconds_receiver," \
           "s.udp_bps,s.udp_jitter_ms,s.udp_loss_pct,s.udp_rate_target,s.udp_lost,s.udp_total," \
           "s.rtt_min_ms,s.rtt_avg_ms,s.rtt_max_ms,s.rtt_mdev_ms,s.pkt_sent,s.pkt_recv,s.icmp_loss_pct," \
           "s.achievement_pct,s.stability_cv_pct"

def task_rows(filters):
    sql = f"SELECT {TASK_COLS},{SUM_COLS} FROM test_task t LEFT JOIN test_task_summary s USING(task_id) WHERE 1=1"
    args = []
    if filters.get("type"):
        sql += " AND t.test_kind=?"; args.append(filters["type"])
    if filters.get("src"):
        sql += " AND t.src_entity=?"; args.append(filters["src"])
    if filters.get("dst"):
        sql += " AND t.dst_entity=?"; args.append(filters["dst"])
    if filters.get("result"):
        sql += " AND t.result=?"; args.append(filters["result"])
    if filters.get("date"):
        sql += " AND t.t_start LIKE ?"; args.append(filters["date"] + "%")
    sql += " ORDER BY t.t_start DESC LIMIT ?"
    args.append(int(filters.get("limit", 200)))
    return q(sql, args)

def overview_payload():
    tasks = task_rows({"limit": 500})
    total = len(tasks)
    passed = sum(1 for t in tasks if t["result"] == "pass")
    def latest(kind, src=None, field=None):
        for t in tasks:
            if t["test_kind"] == kind and (src is None or t["src_entity"] == src):
                if field is None or t.get(field):
                    return t
        return None
    tcp = latest("iperf3_tcp", None, "tcp_bps_sender")
    tcp2 = latest("iperf3_tcp", "st2", "tcp_bps_sender")
    udp = latest("iperf3_udp", None, "udp_bps")
    ping = latest("ping", None, "rtt_avg_ms")
    kpis = {
        "total_today": total,
        "pass_rate": round(passed / total * 100, 1) if total else None,
        "tcp_sender_mbps": round(tcp["tcp_bps_sender"] / 1e6, 3) if tcp and tcp["tcp_bps_sender"] else None,
        "tcp_receiver_mbps": round(tcp["tcp_bps_receiver"] / 1e6, 3) if tcp and tcp["tcp_bps_receiver"] else None,
        "tcp_task": tcp["task_id"] if tcp else None,
        "udp_mbps": round(udp["udp_bps"] / 1e6, 3) if udp and udp["udp_bps"] else None,
        "udp_jitter_ms": udp["udp_jitter_ms"] if udp else None,
        "udp_loss_pct": udp["udp_loss_pct"] if udp else None,
        "udp_task": udp["task_id"] if udp else None,
        "ping_avg_ms": ping["rtt_avg_ms"] if ping else None,
        "ping_path": f'{ping["src_entity"]}→{ping["dst_entity"]}' if ping else None,
        "ping_task": ping["task_id"] if ping else None,
    }
    events = q("SELECT ts,entity,level,category,pattern,is_transient FROM anomaly_event "
               "WHERE level IN ('ERROR','CRITICAL') ORDER BY ts DESC LIMIT 8")
    err_total = q("SELECT COUNT(*) c, SUM(level IN ('ERROR','CRITICAL')) e FROM anomaly_event",
                  one=True)
    return {"kpis": kpis, "entities": plat.discover_entities(),
            "recent": tasks[:10], "recent_errors": events,
            "anomaly_total": err_total or {"c": 0, "e": 0},
            "modcod_table": plat.modcod_table()["table"],
            "tcp_st": {"st1_sender_mbps": round(tcp["tcp_bps_sender"] / 1e6, 3) if tcp and tcp["tcp_bps_sender"] else None,
                       "st2_sender_mbps": round(tcp2["tcp_bps_sender"] / 1e6, 3) if tcp2 and tcp2["tcp_bps_sender"] else None}}

def task_detail(task_id):
    t = q(f"SELECT {TASK_COLS},t.src_addr,t.dst_addr,t.t_end_receiver,t.trigger_mode,t.archive_dir "
          f"FROM test_task t WHERE t.task_id=?", (task_id,), one=True)
    if not t:
        return None
    s = q(f"SELECT {SUM_COLS} FROM test_task_summary s WHERE s.task_id=?", (task_id,), one=True)
    mps = q("SELECT ts,entity,metric,value,unit,src_col FROM metric_point WHERE task_id=? ORDER BY ts,entity,metric",
            (task_id,))
    evs = q("SELECT ts,entity,level,category,pattern,is_transient,raw_line FROM anomaly_event WHERE task_id=? ORDER BY ts",
            (task_id,))
    # 组织成序列
    series = {}
    for r in mps:
        key = f"{r['entity']}.{r['metric']}"
        series.setdefault(key, {"ts": [], "value": [], "unit": r["unit"], "src_col": r["src_col"],
                                "entity": r["entity"], "metric": r["metric"]})
        series[key]["ts"].append(r["ts"])
        series[key]["value"].append(r["value"])
    files = []
    tdir = t["archive_dir"]
    if os.path.isdir(tdir):
        for root, _d, fs in os.walk(tdir):
            for fn in fs:
                fp = os.path.join(root, fn)
                files.append({"name": os.path.relpath(fp, tdir), "bytes": os.path.getsize(fp)})
    t.update(summary=s or {}, series=series, events=evs, files=sorted(files, key=lambda x: x["name"]))
    return t

def compare_payload(ids):
    tasks = []
    for tid in ids[:8]:
        d = task_detail(tid)
        if d:
            tasks.append({"task_id": d["task_id"], "test_kind": d["test_kind"],
                          "src_entity": d["src_entity"], "dst_entity": d["dst_entity"],
                          "t_start": d["t_start"], "summary": d["summary"],
                          "series": {k: v for k, v in d["series"].items() if "bps" in k or "rtt" in k}})
    return {"tasks": tasks}

def export_csv(ids):
    import csv, io
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["task_id", "测试类型", "源", "目的", "开始时间", "结束时间", "结果", "结果说明",
                "TCP发送吞吐Mbps", "TCP接收吞吐Mbps", "TCP重传", "UDP吞吐Mbps", "UDP抖动ms", "UDP丢包率%",
                "UDP达成率%", "RTTmin_ms", "RTTavg_ms", "RTTmax_ms", "RTTmdev_ms", "发包数", "收包数", "ICMP丢包率%"])
    for tid in ids:
        t = q(f"SELECT {TASK_COLS},{SUM_COLS} FROM test_task t LEFT JOIN test_task_summary s USING(task_id) "
              f"WHERE t.task_id=?", (tid,), one=True)
        if not t:
            continue
        w.writerow([t["task_id"], t["test_kind"], t["src_entity"], t["dst_entity"],
                    t["t_start"], t["t_end"], t["result"], t["result_reason"] or "",
                    round(t["tcp_bps_sender"] / 1e6, 4) if t["tcp_bps_sender"] is not None else "",
                    round(t["tcp_bps_receiver"] / 1e6, 4) if t["tcp_bps_receiver"] is not None else "",
                    t["tcp_retransmits"] if t["tcp_retransmits"] is not None else "",
                    round(t["udp_bps"] / 1e6, 4) if t["udp_bps"] is not None else "",
                    t["udp_jitter_ms"] if t["udp_jitter_ms"] is not None else "",
                    t["udp_loss_pct"] if t["udp_loss_pct"] is not None else "",
                    t["achievement_pct"] if t["achievement_pct"] is not None else "",
                    t["rtt_min_ms"] if t["rtt_min_ms"] is not None else "",
                    t["rtt_avg_ms"] if t["rtt_avg_ms"] is not None else "",
                    t["rtt_max_ms"] if t["rtt_max_ms"] is not None else "",
                    t["rtt_mdev_ms"] if t["rtt_mdev_ms"] is not None else "",
                    t["pkt_sent"] if t["pkt_sent"] is not None else "",
                    t["pkt_recv"] if t["pkt_recv"] is not None else "",
                    t["icmp_loss_pct"] if t["icmp_loss_pct"] is not None else ""])
    return buf.getvalue()

class Handler(BaseHTTPRequestHandler):
    server_version = "TestViz/1.0"

    def log_message(self, fmt, *args):
        pass  # 静默访问日志（fix 2026-11-12：请求时长/状态改由 _access_log 记录）

    def log_request(self, code='-', size='-'):
        self._last_code = code   # 供访问日志取真实状态码（send_response 时触发）

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._json_bytes(body, code)

    def _json_bytes(self, body, code=200):
        """直接发送已序列化的 JSON 字节（缓存命中路径免重复 dumps，fix 2026-11-11）。"""
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _raw(self, body, ctype, filename=None, code=200):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        """fix 2026-11-12：访问日志包装（时长/状态码/断连）——原实现移入 _do_get。
        客户端断开（旧标签页超时放弃）吞掉 BrokenPipe 只记 code=-1，不再让线程抛栈。"""
        t0 = time.time()
        self._last_code = 0
        try:
            self._do_get()
        except (BrokenPipeError, ConnectionResetError):
            self._last_code = -1
        finally:
            _access_log(self.path, (time.time() - t0) * 1000.0, self._last_code or "ERR")

    def _do_get(self):
        u = urlparse(self.path)
        p = u.path
        qs = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            # fix 2026-11-11：favicon 快速 204——此前无路由 404，浏览器每页加载都报
            # “Failed to load resource”（平台既有现象，非数据错误），控制台噪音污染零 JS 错误验收。
            if p == "/favicon.ico":
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            # ---- V2 只读聚合适配层（不改变任何采集/调度行为）----
            # P4-V1：视频帧端点为二进制短请求（毫秒级返回，前端单飞 15fps），不走 JSON 分发
            if p == "/api/v2/video/frame":
                return video.frame_response(self, qs)
            if p.startswith("/api/v2/"):
                return self._json(v2_api.handle(p, qs))
            if p == "/api/sim/lock/status":
                return self._json({"holder": resource_lock.holder_info()})
            if p == "/api/console/agents-status":
                st = plat.agent_status()
                cs = plat.console_state()
                return self._json({
                    "agent": st,
                    "ip_forward": cs["ip_forward"],
                    "netns_present": cs["netns_present"],
                    "netns_expected": [e["netns"] for e in cs["entities"]],
                    "init_needed": (not all(e["netns_ok"] for e in cs["entities"])) or (not cs["ip_forward"]),
                })
            if p == "/api/console/topology-plan":
                return self._json(plat.topology_plan())
            if p == "/api/console/status":
                return self._json(plat.console_state())
            if p == "/api/params/inventory":
                inv = params_mod.inventory()
                # 附带实体运行状态（判断“已修改待重启”与重启依赖说明）
                cs = plat.console_state()
                for e in cs["entities"]:
                    if e["conf_dir"] in inv["entities"]:
                        inv["entities"][e["conf_dir"]]["running"] = e["running"]
                        inv["entities"][e["conf_dir"]]["display"] = e["display"]
                        inv["entities"][e["conf_dir"]]["entity_start"] = e.get("start_time")
                        inv["entities"][e["conf_dir"]]["deps"] = e.get("deps", [])
                        pr = inv["entities"][e["conf_dir"]]
                        pr["modified_since_start"] = bool(pr["running"] and e.get("start_time") and pr["mtime"] > e["start_time"])
                # SAT 提示
                sat_dir = [e for e in cs["entities"] if e["conf_dir"] == "sat"]
                if sat_dir:
                    inv["sat_display"] = sat_dir[0]["display"]
                return self._json(inv)
            if p == "/api/monitor/entities":
                # 动态发现监控实体（总览 + ethernet2 目录发现的 GW/ST）
                scopes = [{"id": "overview", "label": "平台总览"}]
                for e in plat.console_state()["entities"]:
                    sid = "gw6" if e["conf_dir"] == "gw" else (e["conf_dir"] if e["conf_dir"].startswith("st") else None)
                    if sid and sid in monitor_mod.LIVE_CSV:
                        scopes.append({"id": sid, "label": e["display"], "running": e["running"]})
                return self._json({"scopes": scopes, "live": monitor_mod.entities_available()})
            if p == "/api/monitor/data":
                scope = qs.get("scope", "overview")
                groups = {g for g in qs.get("groups", "kpi,fwd,ret,link").split(",") if g in monitor_mod.GROUPS}
                if not groups:
                    return self._json({"error": "groups 参数不合法（白名单: " + ",".join(monitor_mod.GROUPS) + ")"}, 400)
                if scope != "overview" and scope not in monitor_mod.LIVE_CSV:
                    return self._json({"error": "scope 参数不合法"}, 400)
                # fix 2026-11-11 TerminalLifecycle：overview 实体清单动态化（此前硬编码 gw6/st1/st2，
                # 新增终端 st3+ 的监控数据不随总览下发，前端即使动态化也拿不到序列）
                ents = ["gw6", *monitor_mod.ST_KEYS] if scope == "overview" else [scope]
                task_id = qs.get("task") or None
                data = {}
                # 查询模式：任务快照 / 时间窗口(start-end, 本地时区, ≤24h) / 相对分钟
                query = {"mode": "live", "start": None, "end": None, "task": None}

                def _parse_ws(s):
                    """'YYYY-MM-DD HH:MM:SS'（可带 T 分隔）→ datetime；不合法返回 None。CSV 时间戳即实体本机本地时间。"""
                    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
                        try:
                            return datetime.strptime(s, fmt)
                        except ValueError:
                            continue
                    return None
                if task_id:
                    t_exists = q("SELECT task_id FROM test_task WHERE task_id=?", (task_id,), one=True)
                    if not t_exists:
                        return self._json({"error": f"任务不存在: {task_id}"}, 404)
                    for ent in ents:
                        data[ent] = monitor_mod.collect(ent, groups, task_id=task_id)
                    query = {"mode": "task", "start": None, "end": None, "task": task_id}
                elif qs.get("start") or qs.get("end"):
                    t1 = _parse_ws(qs.get("start", ""))
                    t2 = _parse_ws(qs.get("end", ""))
                    if t1 is None or t2 is None:
                        return self._json({"error": "start/end 格式不合法（需 YYYY-MM-DD HH:MM:SS，服务器本地时区）"}, 400)
                    if t1 >= t2:
                        return self._json({"error": "开始时间必须早于结束时间"}, 400)
                    if (t2 - t1) > timedelta(hours=24):
                        return self._json({"error": "查询窗口最大 24 小时；更大范围请分段查询或使用 CSV 导出"}, 400)
                    for ent in ents:
                        data[ent] = monitor_mod.collect(ent, groups, t1=t1, t2=t2)
                    query = {"mode": "window", "start": t1.strftime("%Y-%m-%d %H:%M:%S"),
                             "end": t2.strftime("%Y-%m-%d %H:%M:%S"), "task": None}
                else:
                    minutes = min(float(qs.get("range", 15)), 1440)
                    # fix 2026-11-11：live 模式 TTL 缓存 + 计算互斥——三终端运行态下本端点
                    # collect+序列化实测 ≈5s，超过监控页 5s 自动刷新间隔，开着的浏览器页会把
                    # ThreadingHTTPServer 无界线程池拖入堆积螺旋（实测 9 分钟 RSS 4.6GB / 125 线程，
                    # 静态页也要 16s）。缓存 3s + 互斥后，并发自动刷新坍缩为每 ≤3s 一次重计算，
                    # 排队中的请求取新鲜缓存立即返回；缓存只留最新一键，内存有界（单响应 ≈2.7MB）。
                    live_key = (scope, minutes, tuple(sorted(groups)))
                    with _MON_DATA_LOCK:
                        _ent = _MON_DATA_CACHE.get(live_key)
                        if _ent and time.time() - _ent[0] < _MON_DATA_TTL:
                            return self._json_bytes(_ent[1])
                        t2 = datetime.now()
                        t1 = t2 - timedelta(minutes=minutes)
                        for ent in ents:
                            data[ent] = monitor_mod.collect(ent, groups, t1=t1, t2=t2)
                        query = {"mode": "live", "start": t1.strftime("%Y-%m-%d %H:%M:%S"),
                                 "end": t2.strftime("%Y-%m-%d %H:%M:%S"), "task": None}
                        for ent in ents:
                            data[ent].pop("csv", None)
                        query["samples"] = sum((e or {}).get("rows", 0) for e in data.values())
                        query["no_data"] = not any((e or {}).get("available") for e in data.values())
                        kpi = monitor_mod.kpi_summary(data, window="live") if "kpi" in groups else None
                        if kpi is not None:
                            # 在线终端 = 平台实体运行状态（进程 + 命名空间真实在线，实时）；
                            # 引擎探针 global.st_number 仅在动态 LOGON 事件时计数（DamaCtrl.cpp:348），
                            # 静态配置仿真下恒 0 属预期——两口径并列展示，互不冒充
                            kpi["st_online"] = sum(1 for e in tester.test_entities()
                                                   if e["kind"] == "st" and e["running"])
                        body = {
                            "scope": scope, "range": qs.get("range", "15"), "task": None,
                            "query": query,
                            "generated": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                            "entities": data, "kpi": kpi,
                            "modcod_table": plat.modcod_table()["table"],
                        }
                        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
                        while len(_MON_DATA_CACHE) >= _MON_DATA_CACHE_MAX:   # 多键小缓存：不同 range 各自命中，淘汰最旧
                            _MON_DATA_CACHE.pop(next(iter(_MON_DATA_CACHE)))
                        _MON_DATA_CACHE[live_key] = (time.time(), payload)
                        return self._json_bytes(payload)
                for ent in ents:
                    data[ent].pop("csv", None)
                query["samples"] = sum((e or {}).get("rows", 0) for e in data.values())
                query["no_data"] = not any((e or {}).get("available") for e in data.values())
                kpi = monitor_mod.kpi_summary(data, window="task" if task_id else "live") if "kpi" in groups else None
                if kpi is not None:
                    # 在线终端 = 平台实体运行状态（进程 + 命名空间真实在线，实时）；
                    # 引擎探针 global.st_number 仅在动态 LOGON 事件时计数（DamaCtrl.cpp:348），
                    # 静态配置仿真下恒 0 属预期——两口径并列展示，互不冒充
                    kpi["st_online"] = sum(1 for e in tester.test_entities()
                                           if e["kind"] == "st" and e["running"])
                return self._json({
                    "scope": scope, "range": qs.get("range", "15"), "task": task_id,
                    "query": query,
                    "generated": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                    "entities": data, "kpi": kpi,
                    "modcod_table": plat.modcod_table()["table"],
                })
            # ---- 运行监控长表导出（CSV；实际采样记录，缺测不填充）----
            if p == "/api/monitor/export":
                scope = qs.get("scope", "overview")
                if scope != "overview" and scope not in monitor_mod.LIVE_CSV:
                    return self._json({"error": "scope 参数不合法"}, 400)
                task_id = qs.get("task") or None
                # 筛选：实体 / 方向 / 指标组（缺省=当前 scope 全部）
                ents_ok = {"gw6", *monitor_mod.ST_KEYS} if scope == "overview" else {scope}  # fix 2026-11-11：动态终端
                ent_filter = {x for x in qs.get("ents", "").split(",") if x in ents_ok}
                dir_filter = {x for x in qs.get("dirs", "").split(",") if x in monitor_mod.EXPORT_DIR_CN} \
                    if qs.get("dirs") else set(monitor_mod.EXPORT_DIR_CN)
                group_filter = {x for x in qs.get("groups", "").split(",") if x in monitor_mod.GROUPS}
                if qs.get("dirs") and not dir_filter:
                    return self._json({"error": "dirs 参数不合法（白名单: " + ",".join(monitor_mod.EXPORT_DIR_CN) + ")"}, 400)

                def _parse_ws(s):
                    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
                        try:
                            return datetime.strptime(s, fmt)
                        except ValueError:
                            continue
                    return None
                t1 = t2 = None
                if task_id:
                    if not q("SELECT task_id FROM test_task WHERE task_id=?", (task_id,), one=True):
                        return self._json({"error": f"任务不存在: {task_id}"}, 404)
                    span_text = f"任务 {task_id} 采集快照"
                elif qs.get("start") or qs.get("end"):
                    t1, t2 = _parse_ws(qs.get("start", "")), _parse_ws(qs.get("end", ""))
                    if t1 is None or t2 is None:
                        return self._json({"error": "start/end 格式不合法（需 YYYY-MM-DD HH:MM:SS，服务器本地时区）"}, 400)
                    if t1 >= t2:
                        return self._json({"error": "开始时间必须早于结束时间"}, 400)
                    if (t2 - t1) > timedelta(hours=24):
                        return self._json({"error": "导出窗口最大 24 小时，请分段导出"}, 400)
                    span_text = f"{t1:%Y-%m-%d %H:%M:%S} ~ {t2:%Y-%m-%d %H:%M:%S}（本地时区）"
                else:
                    try:
                        minutes = min(float(qs.get("range", 15)), 1440)
                    except ValueError:
                        return self._json({"error": "range 参数须为数字（分钟）"}, 400)
                    t2 = datetime.now()
                    t1 = t2 - timedelta(minutes=minutes)
                    span_text = f"最近 {int(minutes)} 分钟（{t1:%Y-%m-%d %H:%M:%S} ~ {t2:%Y-%m-%d %H:%M:%S}）"
                # 逐实体取数写行（单实体内存峰值可控）；行数上限保护
                import csv, io
                buf = io.StringIO()
                w = csv.writer(buf)
                w.writerow(["# OpenSAND 探针采样导出（长表，1 秒桶对齐）"])
                w.writerow([f"# 时间范围: {span_text}"])
                w.writerow(["# 口径: ST 原始 ~53ms 行 / GW 原始 ≈1s 行，按指标统计方式聚为 1s 桶（见『统计方式』列）；"
                            "缺测秒不输出（缺失≠零值），不做插值"])
                w.writerow(["# 生成: %s 时区: 服务器本地" % datetime.now().strftime("%Y-%m-%d %H:%M:%S")])
                w.writerow(["时间戳", "实体", "指标组", "方向", "指标名称", "指标键", "数值", "单位", "统计方式", "数据来源"])
                count, truncated = 0, False
                ent_info = {}
                all_groups = set(monitor_mod.GROUPS) if not group_filter else group_filter
                for ent in (sorted(ent_filter) if ent_filter else sorted(ents_ok)):
                    c = monitor_mod.collect(ent, all_groups, t1=t1, t2=t2, task_id=task_id)
                    ent_info[ent] = {"available": c.get("available"), "reason": c.get("reason", "")}
                    if not c.get("available"):
                        continue
                    src = c.get("source", "")
                    for short in sorted(c.get("series") or {}):
                        m = (c.get("meta") or {}).get(short)
                        if not m:
                            continue
                        if dir_filter and m["dir"] not in dir_filter:
                            continue
                        s = c["series"][short]
                        for i, t in enumerate(s["ts"]):
                            w.writerow([t, monitor_mod.EXPORT_ENT_CN.get(ent, ent),
                                        monitor_mod.GROUPS.get(m["group"], m["group"]),
                                        monitor_mod.EXPORT_DIR_CN.get(m["dir"], m["dir"]),
                                        m["cn"], short, s["v"][i], m["unit"] or "",
                                        monitor_mod.EXPORT_KIND_CN.get(m["kind"], m["kind"]), src])
                            count += 1
                            if count >= monitor_mod.EXPORT_ROW_LIMIT:
                                truncated = True
                                break
                        if truncated:
                            break
                    if truncated:
                        break
                if count == 0:
                    reasons = "; ".join(f"{monitor_mod.EXPORT_ENT_CN.get(k, k)}: {v['reason']}" for k, v in ent_info.items() if v["reason"]) or "筛选组合无匹配指标"
                    return self._json({"error": f"选定范围内无采样记录，不导出空文件（{reasons}）"}, 404)
                if truncated:
                    w.writerow([f"# 截断：已达行数上限 {monitor_mod.EXPORT_ROW_LIMIT}，请缩小时间范围或减少实体/指标组后分批导出"])
                fn = f"monitor_{scope}_{datetime.now().strftime('%Y%m%d_%H%M%S')}.csv"
                self._raw("\ufeff" + buf.getvalue(), "text/csv; charset=utf-8", filename=fn)
                return
            # ---- 返向 DAMA 闭环面板（只读，fix 2026-10-22；口径见 monitor.dama_panel 注释）----
            if p == "/api/monitor/dama":
                task_id = qs.get("task") or None
                if task_id:
                    if not q("SELECT task_id FROM test_task WHERE task_id=?", (task_id,), one=True):
                        return self._json({"error": f"任务不存在: {task_id}"}, 404)
                    rec = monitor_mod.dama_panel(task_id=task_id)
                else:
                    try:
                        minutes = min(float(qs.get("range", 15)), 1440)
                    except ValueError:
                        return self._json({"error": "range 参数须为数字（分钟）"}, 400)
                    t2 = datetime.now()
                    t1 = t2 - timedelta(minutes=minutes)
                    rec = monitor_mod.dama_panel(t1=t1, t2=t2)
                rec["generated"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                rec["range"] = qs.get("range", "15")
                rec["task"] = task_id
                return self._json(rec)
            # ---- 返向 ALOHA 流量对账（只读，来源探针 CSV；口径见 monitor.aloha_recon 注释）----
            if p == "/api/monitor/aloha-recon":
                scope = qs.get("scope", "overview")
                if scope != "overview" and scope not in monitor_mod.ST_KEYS:  # fix 2026-11-11：动态终端
                    return self._json({"error": "scope 必须是 overview 或已发现终端（stN）"}, 400)
                try:
                    frag = float(qs.get("frag", 771)) if qs.get("frag") else 771.0
                except ValueError:
                    return self._json({"error": "frag 参数须为数字（估算分片长 B）"}, 400)
                if not (32 <= frag <= 2048):
                    return self._json({"error": "frag 超出合理范围（32~2048B）"}, 400)
                task_id = qs.get("task") or None
                if task_id:
                    if not q("SELECT task_id FROM test_task WHERE task_id=?", (task_id,), one=True):
                        return self._json({"error": f"任务不存在: {task_id}"}, 404)
                    rec = monitor_mod.aloha_recon(scope, task_id=task_id, frag_bytes=frag)
                else:
                    try:
                        minutes = min(float(qs.get("range", 15)), 1440)
                    except ValueError:
                        return self._json({"error": "range 参数须为数字（分钟）"}, 400)
                    t2 = datetime.now()
                    t1 = t2 - timedelta(minutes=minutes)
                    rec = monitor_mod.aloha_recon(scope, t1=t1, t2=t2, frag_bytes=frag)
                rec["generated"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                rec["range"] = qs.get("range", "15")
                rec["task"] = task_id
                return self._json(rec)
            if p == "/api/monitor/aloha-recon/export":
                scope = qs.get("scope", "overview")
                if scope != "overview" and scope not in monitor_mod.ST_KEYS:  # fix 2026-11-11：动态终端
                    return self._json({"error": "scope 参数不合法"}, 400)
                try:
                    frag = float(qs.get("frag", 771)) if qs.get("frag") else 771.0
                except ValueError:
                    return self._json({"error": "frag 参数须为数字"}, 400)
                task_id = qs.get("task") or None
                if task_id:
                    if not q("SELECT task_id FROM test_task WHERE task_id=?", (task_id,), one=True):
                        return self._json({"error": f"任务不存在: {task_id}"}, 404)
                    rec = monitor_mod.aloha_recon(scope, task_id=task_id, frag_bytes=frag)
                else:
                    try:
                        minutes = min(float(qs.get("range", 15)), 1440)
                    except ValueError:
                        return self._json({"error": "range 参数须为数字（分钟）"}, 400)
                    t2 = datetime.now()
                    t1 = t2 - timedelta(minutes=minutes)
                    rec = monitor_mod.aloha_recon(scope, t1=t1, t2=t2, frag_bytes=frag)
                if not rec.get("available"):
                    return self._json({"error": rec.get("reason") or "无可导出数据"}, 404)
                import csv, io
                buf = io.StringIO()
                w = csv.writer(buf)
                for row in monitor_mod.recon_csv_rows(rec):
                    w.writerow(row)
                fn = f"aloha-recon_{scope}_{datetime.now().strftime('%Y%m%d_%H%M%S')}.csv"
                self._raw("\ufeff" + buf.getvalue(), "text/csv; charset=utf-8", filename=fn)
                return
            if p == "/api/monitor/enginelog":
                # 只读日志摘录：供对账指标「查看原始日志」入口。白名单文件+子串匹配+行数上限，
                # 无正则、无路径参数，仅取文件尾部窗口（百万行级 SA-DBG 日志不可全量）
                # V2.2.2 动态终端一致性（docs/V2.2.2/01 §二.B1/B2）：
                #   - 实体白名单动态化：gw6/sat0 固定 + stN(N∈1..254) 按命名模板构造路径（纯数字校验，
                #     无路径注入面）；已删除终端的日志文件按生命周期 history_kept 保留，仍可查询历史；
                #   - entity=all：按文件存在性发现全部实体，逐实体前缀聚合；
                #   - 参数名双兼容：keyword|q、lines|limit（V2 前端发 lines/keyword，V1 与对账入口发 q/limit）。
                LOGS_ROOT = paths.logs()   # P2.1：统一路径解析
                def _st_num(e):
                    s = str(e or "")
                    if s.startswith("st") and s[2:].isdigit() and 1 <= int(s[2:]) <= 254:
                        return int(s[2:])
                    return None
                def _ent_files(e):
                    n = _st_num(e)
                    if n is not None:
                        return [f"/tmp/opensand-launch-st{n}.log", f"{LOGS_ROOT}/st/st{n}.log"]
                    if e == "gw6":
                        return ["/tmp/opensand-launch-gw6.log", f"{LOGS_ROOT}/gw/gw6.log"]
                    if e == "sat0":
                        return ["/tmp/opensand-launch-sat0.log"]  # SAT 透明转发，仅启动日志
                    return None
                def _ent_label(e):
                    n = _st_num(e)
                    return f"ST-{n}" if n is not None else {"gw6": "GW-6", "sat0": "SAT-0"}.get(e, str(e))
                def _scan_one(e, limit, kw):
                    """返回 (匹配行列表, 扫描行数, 命中文件路径)；只扫每个文件尾部窗口。"""
                    found, scanned, used = [], 0, ""
                    for path in _ent_files(e) or []:
                        if not os.path.isfile(path):
                            continue
                        used = path
                        try:
                            size = os.path.getsize(path)
                            with open(path, "rb") as f:
                                if size > 8 * 1024 * 1024:
                                    f.seek(size - 8 * 1024 * 1024)
                                    f.readline()  # 跳过截断的半行
                                chunk = f.read()
                            text = chunk.decode("utf-8", errors="replace")
                            lines = text.splitlines()
                            scanned = len(lines)
                            for ln in reversed(lines):
                                if not kw or kw in ln:
                                    found.append(ln)
                                    if len(found) >= limit:
                                        break
                        except OSError:
                            continue
                        if found:
                            break
                    found.reverse()  # 时间正序展示
                    return found, scanned, used
                ent = qs.get("entity", "")
                kw = (qs.get("keyword", qs.get("q", "")) or "")[:120]
                try:
                    limit = max(1, min(int(qs.get("lines", qs.get("limit", "30"))), 500))
                except ValueError:
                    limit = 30
                if ent == "all":
                    keys = ["gw6", "sat0"]
                    seen = {"gw6", "sat0"}
                    for d, pat in ((f"{LOGS_ROOT}/st", "st"), ("/tmp", "opensand-launch-st")):
                        try:
                            for name in os.listdir(d):
                                base = name[:-4] if name.endswith(".log") else name
                                if not base.startswith(pat):
                                    continue
                                suf = base[len(pat):]
                                if not (suf.isdigit() and 1 <= int(suf) <= 254):
                                    continue
                                k = "st" + suf
                                if k not in seen:
                                    seen.add(k)
                                    keys.append(k)
                        except OSError:
                            continue
                    keys.sort(key=lambda x: (0 if x in ("gw6", "sat0") else 1, _st_num(x) or 0, x))
                    all_lines, total_scanned, files_hit = [], 0, []
                    for k in keys:
                        got, sc, used = _scan_one(k, limit, kw)
                        total_scanned += sc
                        if used:
                            files_hit.append(used)
                        all_lines.extend(f"[{_ent_label(k)}] {ln}" for ln in got)
                    return self._json({"entity": "all", "entities": keys, "files": files_hit,
                                       "keyword": kw, "scanned_lines": total_scanned,
                                       "tail_bytes": 8 * 1024 * 1024, "lines": all_lines,
                                       "note": f"全部实体聚合（发现 {len(keys)} 个，每实体至多 {limit} 行）；仅扫描各文件尾部 8MB；子串匹配，非正则；找不到=尾部窗口内无该关键字（不代表全文件无）"})
                if _ent_files(ent) is None:
                    return self._json({"error": "entity 仅支持 gw6/sat0/stN(1-254)/all"}, 400)
                TAIL_BYTES = 8 * 1024 * 1024  # 只扫尾部 8MB
                found, scanned, used = _scan_one(ent, limit, kw)
                return self._json({"entity": ent, "file": used, "keyword": kw,
                                   "scanned_lines": scanned, "tail_bytes": TAIL_BYTES,
                                   "lines": found[:limit],
                                   "note": f"仅扫描日志尾部 {TAIL_BYTES // 1024 // 1024}MB；子串匹配，非正则；找不到=尾部窗口内无该关键字（不代表全文件无）"})
            if p == "/api/params/topology":
                return self._json(params_mod.topology_readonly())
            if p == "/api/params/backups":
                ent = qs.get("entity", "")
                if ent not in params_mod._conf_dirs():
                    return self._json({"error": "实体不存在或无 profile.xml"}, 400)
                return self._json({"entity": ent, "backups": params_mod.list_backups(ent)})
            if p == "/api/params/diff":
                ent = qs.get("entity", "")
                ret = params_mod.diff_backup(ent, qs.get("file", ""))
                return self._json(ret, 200 if ret.get("ok") else 400)
            # ---- 前向与返向载波（topology；审计 docs/carrier-audit.md）----
            if p == "/api/params/carrier":
                return self._json(params_mod.carrier_inventory())
            if p == "/api/params/carrier/backups":
                return self._json({"batches": params_mod.list_carrier_backups()})
            if p == "/api/params/carrier/diff":
                ret = params_mod.diff_carrier_batch(qs.get("batch", ""))
                return self._json(ret, 200 if ret.get("ok") else 400)
            # ---- 网络拓扑（topology advanced_settings）----
            if p == "/api/params/nettopo":
                return self._json(params_mod.nettopo_inventory())
            if p == "/api/overview":
                return self._json(overview_payload())
            if p == "/api/entities":
                return self._json(plat.discover_entities())
            if p == "/api/warmup/status":
                # 预热状态（含实时就绪核查，不缓存）——顶栏绿灯数据源，开机自启后自动亮灯
                return self._json(warmup.status())
            if p == "/api/warmup/log":
                # 预热日志尾部（只读，路径固定）
                try:
                    with open(warmup.LOG_PATH, encoding="utf-8", errors="replace") as f:
                        lines = f.read().splitlines()[-200:]
                except OSError:
                    lines = []
                return self._json({"lines": lines})
            if p == "/api/test/entities":
                return self._json({"entities": tester.test_entities()})
            if p == "/api/test/status":
                tid = qs.get("task", "")
                if not tid:
                    return self._json({"error": "缺少 task_id"}, 400)
                # 运行中的任务从内存读实时状态/日志；已归档任务回退 DB 详情
                st = tester.status(tid)
                if st:
                    return self._json(st)
                d = task_detail(tid)
                if d is None:
                    return self._json({"error": f"任务不存在: {tid}"}, 404)
                return self._json({"task_id": tid, "kind": d["test_kind"],
                                   "src": d["src_entity"], "dst": d["dst_entity"],
                                   "status": "done", "result": d["result"],
                                   "reason": d["result_reason"], "t_start": d["t_start"],
                                   "logs": ["任务已完成（归档后不再有实时流）"]})
            if p == "/api/tasks":
                return self._json({"tasks": task_rows(qs)})
            m = None
            if p.startswith("/api/tasks/"):
                parts = p[len("/api/tasks/"):].split("/")
                if len(parts) == 1:
                    d = task_detail(parts[0])
                    return self._json(d, 404 if d is None else 200)
                if len(parts) == 3 and parts[1] == "raw":
                    d = task_detail(parts[0])
                    fn = parts[2]
                    if d:
                        for f in d["files"]:
                            if f["name"] == fn:
                                fp = os.path.join(d["archive_dir"], fn)
                                return self._raw(open(fp, "rb").read(),
                                                 "application/octet-stream")
                    return self._json({"error": "文件不存在（白名单校验失败）"}, 404)
            if p == "/api/compare":
                ids = [i for i in qs.get("ids", "").split(",") if i]
                return self._json(compare_payload(ids))
            if p == "/api/export":
                ids = [i for i in qs.get("ids", "").split(",") if i]
                csv_body = "\ufeff" + export_csv(ids)
                return self._raw(csv_body, "text/csv; charset=utf-8",
                                 f"testviz-export-{datetime.now():%Y%m%d-%H%M%S}.csv")
            if p == "/api/diagnostics":
                return self._json({
                    "entities": plat.discover_entities(),
                    "availability": plat.SOURCE_AVAILABILITY,
                    "modcod_table": plat.modcod_table()["table"],
                })
            if p == "/api/probe_live":
                ent = qs.get("entity", "gw6")
                mins = min(float(qs.get("minutes", 10)), 60)
                return self._json(plat.csv_probe_tail(ent, mins))
            if p == "/api/events":
                mins = min(float(qs.get("minutes", 30)), 720)
                return self._json({"events": plat.scan_events(mins)})
            if p == "/api/ingest" and False:
                pass
            # ---- 静态文件 ----
            if p == "/":
                # P3-U1（2026-11-27）：V2 成为唯一入口（302 → /v2）；V1 保留 /index.html 过渡期可访问
                self.send_response(302)
                self.send_header("Location", "/v2")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if p == "/index.html":
                fp = os.path.join(FRONTEND, "index.html")
                ct = "text/html; charset=utf-8"
            elif p == "/style.css":
                fp = os.path.join(FRONTEND, "css", "style.css"); ct = "text/css; charset=utf-8"
            elif p == "/app.js":
                fp = os.path.join(FRONTEND, "js", "app.js"); ct = "application/javascript; charset=utf-8"
            elif p == "/echarts.min.js":
                fp = os.path.join(FRONTEND, "vendor", "echarts.min.js"); ct = "application/javascript; charset=utf-8"
            elif p == "/v2":
                fp = os.path.join(FRONTEND, "v2.html"); ct = "text/html; charset=utf-8"
            elif p == "/v2.js":
                fp = os.path.join(FRONTEND, "js", "v2.js"); ct = "application/javascript; charset=utf-8"
            elif p == "/v2-port.js":
                # V2.1 port：V1 参数配置页 + DAMA 板块迁入模块（v2.js 之前加载）
                fp = os.path.join(FRONTEND, "js", "v2-port.js"); ct = "application/javascript; charset=utf-8"
            elif p == "/v2-video.js":
                # P4-V1 视频链路传输对比页模块（v2.js 之前加载，零侵入现有页面模块）
                fp = os.path.join(FRONTEND, "js", "v2-video.js"); ct = "application/javascript; charset=utf-8"
            elif p == "/v2.css":
                fp = os.path.join(FRONTEND, "css", "v2.css"); ct = "text/css; charset=utf-8"
            else:
                return self._json({"error": "not found"}, 404)
            if not os.path.exists(fp):
                return self._json({"error": "file missing"}, 404)
            return self._raw(open(fp, "rb").read(), ct)
        except BrokenPipeError:
            pass
        except Exception as e:
            return self._json({"error": f"{type(e).__name__}: {e}"}, 500)

    def _read_body(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        if n <= 0 or n > 4096:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def _entity_seq(self, name):
        """把前端实体名映射为受控启动序列 [(kind,id,display)...]；未知名直接拒绝。"""
        rows = plat.entity_table()
        by_disp = {"sat": "sat", "gw": "gw", "sat-gw": "sat-gw", "all-st": "all-st", "all": "all"}
        if name in by_disp:
            key = by_disp[name]
            sat = next((r for r in rows if r[0] == "sat"), None)
            gw = next((r for r in rows if r[0] == "gw"), None)
            sts = [r for r in rows if r[0] == "st"]
            if key == "sat":
                return [sat]
            if key == "gw":
                return [gw]
            if key == "sat-gw":
                return [sat, gw]
            if key == "all-st":
                return sts
            if key == "all":
                return [sat, gw] + sts  # 启动顺序：SAT → GW → 全部 ST；停止按逆序由 stop 分支处理
        # stN 形式
        if name.startswith("st") and name[2:].isdigit():
            r = next((x for x in rows if x[0] == "st" and x[1] == name[2:]), None)
            if r:
                return [r]
        return None

    def do_POST(self):
        """fix 2026-11-12：访问日志包装（同 do_GET）——原实现移入 _do_post。"""
        t0 = time.time()
        self._last_code = 0
        try:
            self._do_post()
        except (BrokenPipeError, ConnectionResetError):
            self._last_code = -1
        finally:
            _access_log(self.path, (time.time() - t0) * 1000.0, self._last_code or "ERR")

    def _do_post(self):
        u = urlparse(self.path)
        try:
            # P2.5（2026-11-25）仿真资源独占锁：拓扑修改/实体启停/环境恢复/终端生命周期写端点
            # 在编排租约期间（token 不匹配）统一拒绝 409，只读 GET 完全不受影响。
            _SIM_MUTATING = (u.path.startswith("/api/params/") and u.path.split("?")[0] in (
                "/api/params/write", "/api/params/restore", "/api/params/carrier/write",
                "/api/params/carrier/restore", "/api/params/nettopo/write", "/api/params/nettopo/restore")) or \
                u.path in ("/api/console/start", "/api/console/stop", "/api/warmup/start") or \
                (u.path.startswith("/api/v2/") and u.path.split("?")[0] in (
                    "/api/v2/terminal-provision/create", "/api/v2/terminal-delete/execute"))
            if _SIM_MUTATING:
                _tok = (self.headers.get("X-Sim-Token") or "").strip()
                _h = resource_lock.guard_write(_tok)
                if _h:
                    return self._json({"error": "仿真资源被编排任务独占锁定（409）",
                                       "reason": "sim-lock-held", "holder": {k: _h.get(k) for k in ("pid", "user", "reason", "acquired", "expiry")},
                                       "hint": "等待当前编排完成或锁租约过期自愈；只读查看不受影响"}, 409)
            if u.path == "/api/sim/lock":
                body = self._read_body()
                action = str(body.get("action", ""))
                if action == "acquire":
                    reason = str(body.get("reason", ""))[:120] or "sim-manager"
                    ttl = int(body.get("ttl_s", resource_lock.DEFAULT_TTL_S) or resource_lock.DEFAULT_TTL_S)
                    return self._json(resource_lock.acquire(reason, ttl))
                if action == "release":
                    return self._json(resource_lock.release(str(body.get("token", ""))))
                if action == "status":
                    return self._json({"holder": resource_lock.holder_info()})
                return self._json({"error": "action 需为 acquire|release|status"}, 400)
            # P4-V1 视频上传：原始二进制请求体流式落盘（≤100MB，超出 JSON 体 4096 限制，须在此特例分发）
            if u.path == "/api/v2/video/upload":
                return video.upload_response(self)
            # fix 2026-11-09 TerminalLifecycle：/api/v2/ 的 POST（执行类端点）经 v2_api 分发
            if u.path.startswith("/api/v2/"):
                return self._json(v2_api.handle(u.path, self._read_body()))
            if u.path == "/api/params/validate":
                body = self._read_body()
                ent = str(body.get("entity", ""))
                changes = body.get("changes")
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                changes = {str(k): v for k, v in changes.items() if len(str(k)) < 64 and len(str(v)) < 256}
                return self._json(params_mod.validate_changes(ent, changes))
            if u.path == "/api/params/write":
                body = self._read_body()
                ent = str(body.get("entity", ""))
                changes = body.get("changes")
                if ent not in params_mod._conf_dirs():
                    return self._json({"error": f"实体不存在或无 profile.xml: {ent}"}, 400)
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                if not body.get("confirm"):
                    return self._json({"error": "需要先校验预览并传 confirm=true 才执行写入"}, 400)
                changes = {str(k): v for k, v in changes.items() if len(str(k)) < 64 and len(str(v)) < 256}
                return self._json(params_mod.write_changes(ent, changes))
            if u.path == "/api/params/backup":
                body = self._read_body()
                ent = str(body.get("entity", ""))
                if ent not in params_mod._conf_dirs():
                    return self._json({"error": f"实体不存在或无 profile.xml: {ent}"}, 400)
                r = params_mod.backup_profile(ent, reason=str(body.get("reason", "manual-api"))[:128])
                return self._json({"ok": True, "backup": r["file"]})
            if u.path == "/api/params/restore":
                body = self._read_body()
                ent = str(body.get("entity", ""))
                fn = str(body.get("file", ""))
                if not body.get("confirm"):
                    return self._json({"error": "恢复会覆盖当前 profile.xml（先自动备份），需 confirm=true"}, 400)
                r = params_mod.restore_backup(ent, fn)
                return self._json(r, 200 if r.get("ok") else 400)
            # ---- 前向与返向载波：校验 / 写入 / 恢复（需 confirm）----
            if u.path == "/api/params/carrier/validate":
                body = self._read_body()
                changes = body.get("changes")
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                if len(json.dumps(changes)) > 20000:
                    return self._json({"error": "changes 过大"}, 400)
                return self._json(params_mod.carrier_validate(changes))
            if u.path == "/api/params/carrier/write":
                body = self._read_body()
                changes = body.get("changes")
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                if not body.get("confirm"):
                    return self._json({"error": "需先校验预览并传 confirm=true 才执行写入"}, 400)
                if len(json.dumps(changes)) > 20000:
                    return self._json({"error": "changes 过大"}, 400)
                return self._json(params_mod.carrier_write(changes))
            if u.path == "/api/params/carrier/restore":
                body = self._read_body()
                batch = str(body.get("batch", ""))
                if not body.get("confirm"):
                    return self._json({"error": "整批恢复会覆盖四实体运行文件与模板（先自动再备份），需 confirm=true"}, 400)
                r = params_mod.restore_carrier_batch(batch)
                return self._json(r, 200 if r.get("ok") else 400)
            # ---- 网络拓扑参数（topology advanced_settings）：校验 / 写入（需 confirm；备份/恢复复用载波整批接口）----
            if u.path == "/api/params/nettopo/validate":
                body = self._read_body()
                changes = body.get("changes")
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                if len(json.dumps(changes)) > 20000:
                    return self._json({"error": "changes 过大"}, 400)
                return self._json(params_mod.nettopo_validate(changes))
            if u.path == "/api/params/nettopo/write":
                body = self._read_body()
                changes = body.get("changes")
                if not isinstance(changes, dict) or not changes:
                    return self._json({"error": "changes 需为非空对象"}, 400)
                if not body.get("confirm"):
                    return self._json({"error": "需先校验预览并传 confirm=true 才执行写入"}, 400)
                if len(json.dumps(changes)) > 20000:
                    return self._json({"error": "changes 过大"}, 400)
                return self._json(params_mod.nettopo_write(changes))
            if u.path == "/api/ingest":
                r = ingest.ingest_all()
                return self._json({"ingested": r})
            if u.path == "/api/warmup/start":
                body = self._read_body()
                if not body.get("confirm"):
                    return self._json({"error": "预热会启动实体并跑一次 ping 冒烟测试，需 confirm=true"}, 400)
                ast = plat.agent_status(fresh=True)   # 动作门控：真实探测（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "特权代理未授权，暂不可执行"}, 403)
                return self._json(warmup.start())
            if u.path == "/api/test/start":
                body = self._read_body()
                kind = str(body.get("kind", ""))
                src = str(body.get("src", ""))
                dst = str(body.get("dst", ""))
                params = body.get("params") or {}
                if not isinstance(params, dict):
                    return self._json({"error": "params 需为对象"}, 400)
                if kind not in ("ping", "iperf3_tcp", "iperf3_udp"):
                    return self._json({"error": "kind 必须是 ping|iperf3_tcp|iperf3_udp"}, 400)
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "特权代理未授权，暂不可执行"}, 403)
                params = {k: str(v) for k, v in params.items() if len(str(k)) < 64 and len(str(v)) < 64}
                return self._json(tester.start(kind, src, dst, params))
            if u.path == "/api/test/stop":
                body = self._read_body()
                tid = str(body.get("task", ""))
                if not tid or not body.get("confirm"):
                    return self._json({"error": "需要 task 与 confirm=true 才执行停止"}, 400)
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "error",
                                       "reason": ast.get("reason") or "特权代理未授权，不可执行"}, 403)
                return self._json(tester.stop(tid))
            if u.path == "/api/console/start":
                body = self._read_body()
                name = str(body.get("entity", ""))
                seq = self._entity_seq(name)
                if seq is None:
                    return self._json({"error": f"未知实体 '{name}'（白名单: sat|gw|stN|sat-gw|all-st|all）"}, 400)
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "未授权，暂不可执行",
                                       "results": []}, 403)
                results = []
                for kind, eid, confdir, netns, disp in seq:
                    # 前置校验（依赖 + 未运行），逐个真实执行并复核；fresh=True：
                    # 启停链内前后状态必须真实，缓存会误判"已在运行/未运行"
                    cs = plat.console_state(fresh=True)
                    me = next((e for e in cs["entities"] if e["conf_dir"] == confdir), None)
                    if me is None:
                        results.append({"entity": disp, "status": "error", "reason": "实体发现失败"})
                        break
                    if me["running"]:
                        results.append({"entity": disp, "status": "skipped", "reason": "已在运行", "pid": me["pid"]})
                        continue
                    blocker = [x for x in me["block_reasons"] if x != "已在运行"]
                    if blocker:
                        results.append({"entity": disp, "status": "blocked", "reason": "；".join(blocker)})
                        break  # 顺序链后续依赖本实体，停止
                    r = plat.call_agent("launch", kind, eid, timeout=90)
                    # 复核：命令成功后用真实状态确认（不只看返回码；fresh 绕过缓存）
                    cs2 = plat.console_state(fresh=True)
                    me2 = next((e for e in cs2["entities"] if e["conf_dir"] == confdir), None)
                    running = bool(me2 and me2["running"])
                    results.append({"entity": disp, "agent": r,
                                    "status": r.get("status") if r.get("status") != "ok" or running
                                    else "error",
                                    "reason": r.get("reason") if r.get("status") != "ok"
                                    else ("" if running else "代理返回成功但进程未运行"),
                                    "verified_running": running, "pid": me2["pid"] if me2 else None})
                return self._json({"results": results})
            if u.path == "/api/console/stop":
                body = self._read_body()
                name = str(body.get("entity", ""))
                if not body.get("confirm"):
                    return self._json({"error": "需要 confirm=true 才执行停止（受控操作）"}, 400)
                if name == "all":
                    # 一键停止全部：逆序 ST → GW → SAT，逐个经代理受控停止并复核；
                    # 某个实体停止失败则中断链避免留下半停状态；未运行的自动跳过
                    seq = self._entity_seq("all")
                    if seq is None:
                        return self._json({"error": "实体发现失败"}, 404)
                    ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                    if not ast["agent_authorized"]:
                        return self._json({"status": "unauthorized",
                                           "reason": ast.get("reason") or "未授权，暂不可执行",
                                           "results": []}, 403)
                    results = []
                    for kind, eid, confdir, netns, disp in reversed(seq):
                        cs = plat.console_state(fresh=True)   # 启停链内状态必须真实
                        me = next((e for e in cs["entities"] if e["conf_dir"] == confdir), None)
                        if me is None:
                            results.append({"entity": disp, "status": "error", "reason": "实体发现失败"})
                            break
                        if not me["running"]:
                            results.append({"entity": disp, "status": "skipped", "reason": "未运行"})
                            continue
                        r = plat.call_agent("stop", kind, eid, timeout=60)
                        cs2 = plat.console_state(fresh=True)   # 复核必须真实，绕过缓存
                        me2 = next((e for e in cs2["entities"] if e["conf_dir"] == confdir), None)
                        stopped = bool(me2 and not me2["running"])
                        ok = r.get("status") == "ok" and stopped
                        results.append({"entity": disp, "agent": r,
                            "status": "ok" if ok else "error",
                            "reason": r.get("reason") or ("" if stopped else "停止命令返回成功但进程仍在"),
                            "verified_stopped": stopped})
                        if not ok:
                            break
                    return self._json({"results": results})
                seq = self._entity_seq(name if not name.startswith("st") else name)
                if seq is None or name in ("sat-gw", "all-st"):
                    return self._json({"error": "stop 仅支持单实体（sat|gw|stN）或 all（逆序一键全部）"}, 400)
                kind, eid, confdir, netns, disp = seq[0]
                cs = plat.console_state(fresh=True)   # 动作路径：依赖保护判定需真实（fix 2026-11-12）
                me = next((e for e in cs["entities"] if e["conf_dir"] == confdir), None)
                if me is None:
                    return self._json({"error": "实体发现失败"}, 404)
                if not me["running"]:
                    return self._json({"results": [{"entity": disp, "status": "skipped", "reason": "未运行"}]})
                # 依赖保护：SAT 停止需 GW/ST 全停；GW 停止需 ST 全停
                if kind == "sat":
                    downs = [e["display"] for e in cs["entities"] if e["running"] and e["conf_dir"] != "sat"]
                    if downs:
                        return self._json({"results": [{"entity": disp, "status": "blocked",
                           "reason": f"下级实体仍在运行: {', '.join(downs)}，请先逐个停止"}]}, 409)
                if kind == "gw":
                    downs = [e["display"] for e in cs["entities"] if e["running"] and e["kind"] == "st"]
                    if downs:
                        return self._json({"results": [{"entity": disp, "status": "blocked",
                           "reason": f"下级实体仍在运行: {', '.join(downs)}，请先逐个停止"}]}, 409)
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "未授权，暂不可执行",
                                       "results": []}, 403)
                r = plat.call_agent("stop", kind, eid, timeout=60)
                cs2 = plat.console_state(fresh=True)   # 复核必须真实
                me2 = next((e for e in cs2["entities"] if e["conf_dir"] == confdir), None)
                stopped = bool(me2 and not me2["running"])
                return self._json({"results": [{"entity": disp, "agent": r,
                    "status": r.get("status") if r.get("status") != "ok" or stopped else "error",
                    "reason": r.get("reason") or ("" if stopped else "停止命令返回成功但进程仍在"),
                    "verified_stopped": stopped}]})
            # fix 2026-11-13：单实体 netns 动作页面化（add/del-st-netns，代理 v1.4.0 白名单已就位）。
            # 此前需用户在终端手敲 sudo agent 命令；现由页面按钮经本端点调用（confirm 门控 + 真实复核）。
            # 安全守卫：① 沙盒环境（OPENSAND_ET2 覆盖）一律拒绝——agent 按 netns 名字操作宿主机，
            # 沙盒目录≠宿主机网络，防 2026-11-10 误杀类事故；② add 仅限已注册且未删除终端；
            # ③ del 仅限 tombstone（已删除）终端，活动终端必须先走删除流程。
            if u.path in ("/api/console/add-st-netns", "/api/console/del-st-netns"):
                body = self._read_body()
                action = "add-st-netns" if u.path.endswith("add-st-netns") else "del-st-netns"
                if not body.get("confirm"):
                    return self._json({"error": f"需要 confirm=true 才执行 {action}（受控网络操作）"}, 400)
                if os.environ.get("OPENSAND_ET2"):
                    return self._json({"error": "测试沙盒（OPENSAND_ET2）环境禁止真机 netns 动作"}, 403)
                try:
                    tal = int(body.get("tal"))
                except (TypeError, ValueError):
                    return self._json({"error": "tal 必须是整数"}, 400)
                if not (1 <= tal <= 254):
                    return self._json({"error": "tal 超出范围（1~254，TAL ID 上限）"}, 400)
                key = f"st{tal}"
                row = q("SELECT terminal_key, deleted_at FROM terminal_registry WHERE terminal_key=?", (key,), one=True)
                if action == "add-st-netns":
                    if not row or row["deleted_at"]:
                        return self._json({"error": f"终端 {key} 未注册或已删除——请先完成新增向导（tombstone 不允许补建）"}, 404)
                else:
                    if not row or not row["deleted_at"]:
                        return self._json({"error": f"仅允许清理已删除终端（{key} 仍在活动注册表；请先走删除流程）"}, 400)
                ast = plat.agent_status(fresh=True)
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "未授权，暂不可执行"}, 403)
                # fix 2026-11-13：幂等预检——netns 目标态已满足时直接 skipped（省一次 sudo 调用；
                # agent 层 add 对已存在 netns 返回错误而非跳过，平台层补齐端到端幂等语义）
                present_before = key in plat.netns_present()
                if (action == "add-st-netns" and present_before) or \
                   (action == "del-st-netns" and not present_before):
                    return self._json({"results": [{
                        "action": action, "terminal": key,
                        "status": "skipped",
                        "reason": ("netns %s 已存在，无需补建" % key) if action == "add-st-netns"
                                  else ("netns %s 不存在，无需清理" % key),
                        "verified": {"netns_present": present_before}}]})
                r = plat.call_agent(action, str(tal), timeout=90 if action == "add-st-netns" else 60)
                present = key in plat.netns_present()
                ok = (present if action == "add-st-netns" else (not present))
                return self._json({"results": [{
                    "action": action, "terminal": key, "agent": r,
                    "status": r.get("status") if r.get("status") != "ok" or ok else "error",
                    "reason": r.get("reason") or ("" if ok else
                              ("代理返回成功但 netns 未出现" if action == "add-st-netns" else "代理返回成功但 netns 仍存在")),
                    "verified": {"netns_present": present}}]})
            if u.path == "/api/console/init-netns":
                body = self._read_body()
                cs = plat.console_state(fresh=True)   # 判定是否需要变更必须真实（fix 2026-11-12）
                all_ns = all(e["netns_ok"] for e in cs["entities"])
                fwd = cs["ip_forward"]
                if all_ns and fwd:
                    return self._json({"results": [{"action": "init-netns", "status": "skipped",
                        "reason": "全部命名空间已存在且转发已开启，无需变更"}]})
                if not body.get("confirm"):
                    plan = plat.topology_plan()
                    return self._json({"status": "plan_required",
                        "reason": "检测到需要网络变更，请先查看计划并 confirm=true",
                        "plan": plan["init"]}, 409)
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    return self._json({"status": "unauthorized",
                                       "reason": ast.get("reason") or "未授权，暂不可执行"}, 403)
                r = plat.call_agent("init-netns", timeout=120)
                cs2 = plat.console_state(fresh=True)   # 复核必须真实
                ok = all(e["netns_ok"] for e in cs2["entities"]) and cs2["ip_forward"]
                return self._json({"results": [{"action": "init-netns", "agent": r,
                    "status": r.get("status") if r.get("status") != "ok" or ok else "error",
                    "verified": {"all_netns": all(e["netns_ok"] for e in cs2["entities"]),
                                 "ip_forward": cs2["ip_forward"]}}]})
            return self._json({"error": "not found"}, 404)
        except Exception as e:
            return self._json({"error": f"{type(e).__name__}: {e}"}, 500)

def main():
    print(f"[testviz] 数据库: {db.DB_PATH}")
    print(f"[testviz] 预导入归档任务 ...")
    r = ingest.ingest_all()
    ok = [x for x in r if x and not x.get("skipped") and not x.get("error")]
    print(f"[testviz] 本次导入 {len(ok)} 个任务")
    for x in r:
        if x.get("error"):
            print("  [错误]", x["task_id"], x["error"])
    srv = BoundedThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[testviz] http://{HOST}:{PORT}  （进程非 root，PID={os.getpid()}）")
    srv.serve_forever()

if __name__ == "__main__":
    main()
