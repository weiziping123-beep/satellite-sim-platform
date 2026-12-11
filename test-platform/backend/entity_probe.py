#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""entity_probe.py — OpenSAND 运行状态发现与实时数据读取（全部只读，无 root）

P2.2（2026-11-25）改名自 platform.py：原文件名与 Python 标准库 platform 同名遮蔽——
纯净 Python 3.10 下 uuid 模块 import platform 调 platform.system() 会命中本文件并崩溃
（AttributeError: module 'platform' has no attribute 'system'，副本 8766 实测复现）；
生产 3.12 恰未在 import 期触发属侥幸。改名消除遮蔽，行为零变化（import 侧统一 as plat 别名）。"""
import json
import os
import re
import subprocess
import threading
import time
from datetime import datetime, timedelta

import db
from parsers import read_probe_csv, aggregate_1s, parse_log_line, GW_METRICS, ST_METRICS, \
    load_modcod_table, MODCOD_TABLE

import paths   # P2.1（2026-11-25）：统一路径解析（OPENSAND_ROOT env → 自动推断，fail-fast）

ROOT = paths.root()
LOGS = paths.logs()
# fix 2026-11-10 阶段B事故：ETHERNET2 硬编码生产路径导致沙盒测试（OPENSAND_ET2 指向
# .temp/lifecycle-sandbox）中 apply_delete 的"停进程"步骤发现到真实生产进程并误杀
# ST-3（09:41:36 Simulation stopped）。改为与 v2_api/terminal_registry 同款 env 覆盖
# ——沙盒环境下实体发现/进程扫描均在沙盒内进行（沙盒内无进程→无停止动作）；
# CSV/日志路径保持生产根（监控只读面不变）。生产缺省行为不变。
# P2.1：改经 paths.et2() 统一解析（env 覆盖语义不变，缺目录 fail-fast）。
ETHERNET2 = paths.et2()
# fix 2026-11-09 TerminalLifecycle：ST 的 CSV/日志路径按目录动态生成（目录即实体，
# 与 agent st_dirs/monitor.ST_KEYS 同口径）；gw/sat 为固定实体
_st_dirs = sorted((d for d in os.listdir(ETHERNET2)
                   if re.fullmatch(r"st\d+", d) and os.path.isdir(os.path.join(ETHERNET2, d))),
                  key=lambda d: int(d[2:]))
CSV_PATH = {"gw6": f"{LOGS}/gw/gw6_0.csv", "sat0": f"{LOGS}/sat/sat0_0.csv"}
LOG_PATH = {"gw6": f"{LOGS}/gw/gw6.log", "sat0": f"{LOGS}/sat/sat0.log"}
for _d in _st_dirs:
    CSV_PATH[_d] = f"{LOGS}/st/{_d}_0.csv"
    LOG_PATH[_d] = f"{LOGS}/st/{_d}.log"

# 明确标注的数据源可用性（未经实测验证的不得展示为可用）
SOURCE_AVAILABILITY = [
    {"source": "sat 探针 CSV (sat0_0.csv)", "status": "不可用",
     "note": "透明转发模式 SAT 无统计输出，实测仅表头 5 字节。若需 SAT 指标须改再生模式重建拓扑（本期约束不改）"},
    {"source": "GW 返向接收吞吐 (gw.throughputs.l2_from_sat)", "status": "待验证",
     "note": "当前窗口实测为空值；需返向(终端→GW)大流量测试时再验证"},
    {"source": "返向 MODCOD（rejected/received）", "status": "待验证",
     "note": "当前窗口实测为空值，随返向流量验证"},
    {"source": "GW 探针 CSV 69 列", "status": "可用", "note": "实测 1 秒/行，业务流量在吞吐/MODCOD/RBDC 列均有联动"},
    {"source": "ST 探针 CSV 52 列", "status": "可用", "note": "实测 ~53ms/行，经 1s 聚合后使用；原始空值不填充"},
    {"source": "实体事件日志 *.log", "status": "可用", "note": "EVENT/WARNING/ERROR/CRITICAL 四级，7 类模式已归一化"},
    {"source": "Collector/Logstash/Grafana 链路", "status": "不可用",
     "note": "服务未安装（实测 dpkg 无记录、无端口监听），XML 中 enable_collector=true 无效，数据仅落本地 CSV"},
]

def read_entity_ids():
    """从 Makefile/目录名发现实体 ID（与 agent.sh 同源逻辑，不硬编码）。"""
    def _id_from(makefile, key):
        try:
            for line in open(makefile, encoding="utf-8", errors="replace"):
                m = re.match(rf"^{key}=(\d+)\s*$", line.strip())
                if m:
                    return m.group(1)
        except OSError:
            pass
        return None
    gw = _id_from(f"{ETHERNET2}/gw/Makefile", "GW_ID")
    sat = _id_from(f"{ETHERNET2}/sat/Makefile", "SAT_ID")
    if gw is None or sat is None:
        return None
    sts = sorted(int(d[2:]) for d in os.listdir(ETHERNET2)
                 if re.fullmatch(r"st\d+", d) and os.path.isdir(os.path.join(ETHERNET2, d)))
    return {"sat": sat, "gw": gw, "sts": [str(s) for s in sts]}

def entity_table():
    """统一实体表: [(kind, id, conf_dir, netns, display)] —— 全部动态发现。"""
    ids = read_entity_ids()
    if not ids:
        return []
    rows = [("sat", ids["sat"], "sat", f"sat{ids['sat']}", "SAT-" + ids["sat"]),
            ("gw", ids["gw"], "gw", f"gw{ids['gw']}", "GW-" + ids["gw"])]
    for s in ids["sts"]:
        rows.append(("st", s, f"st{s}", f"st{s}", f"ST-{s}"))
    return rows

def discover_entities():
    """实体自动发现：ps 进程 ← netns ← 配置目录三方核对（发现值而非硬编码）。"""
    entities = []
    # 配置目录（终端数量以此为准）
    conf_dirs = sorted(d for d in os.listdir(ETHERNET2)
                       if os.path.isdir(os.path.join(ETHERNET2, d)) and not d.startswith("."))
    # netns
    try:
        out = subprocess.run(["ip", "netns", "list"], capture_output=True, text=True, timeout=5).stdout
        netns = {l.split()[0] for l in out.splitlines() if l.strip()}
    except Exception:
        netns = set()
    # 进程
    procs = {}
    try:
        ps = subprocess.run(["ps", "-eo", "pid,lstart,args"], capture_output=True, text=True, timeout=5).stdout
        for line in ps.splitlines():
            if "/usr/local/bin/opensand " in line and "opensand-network" not in line:
                parts = line.strip().split(None, 5)
                m = re.search(r"ethernet2/(\w+)/", parts[5])
                if m:
                    procs[m.group(1)] = {"pid": int(parts[0]), "start": parts[1] + " " + parts[2] + " " +
                                        parts[3] + " " + parts[4]}
    except Exception:
        pass
    ent_of = {row[2]: row[3] for row in entity_table()}
    kinds = {row[2]: (row[0], row[1], row[4]) for row in entity_table()}
    for d in conf_dirs:
        ns = ent_of.get(d, d)
        ent = {"conf_dir": d, "netns": ns if ns in netns else None,
               "proc": procs.get(d)}
        if d in kinds:
            ent["kind"], ent["entity_id"], ent["display"] = kinds[d]
        csvp = CSV_PATH.get(ns)
        if csvp and os.path.exists(csvp):
            st = os.stat(csvp)
            ent["csv"] = {"path": csvp, "size_bytes": st.st_size,
                          "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                          "age_s": round(datetime.now().timestamp() - st.st_mtime, 1)}
        elif csvp:
            ent["csv"] = {"path": csvp, "exists": False}
        entities.append(ent)
    return entities

def csv_probe_tail(entity, minutes=10):
    """实时诊断: 最近 N 分钟探针 → 1s 聚合序列。"""
    path = CSV_PATH.get(entity)
    if not path or not os.path.exists(path):
        return {"entity": entity, "error": "csv 不存在"}
    t2 = datetime.now()
    t1 = t2 - timedelta(minutes=minutes)
    header, rows = read_probe_csv(path, t1, t2)
    mmap = GW_METRICS if entity == "gw6" else ST_METRICS
    data = aggregate_1s(header, rows, mmap)
    return {"entity": entity, "columns": len(header), "raw_rows": len(rows),
            "metric_defs": {name: unit for _k, name, unit, _a in mmap},
            "series": data}

def scan_events(minutes=30):
    """扫描实体日志最近窗口 → 事件入库（幂等）并返回。"""
    t2 = datetime.now()
    t1 = t2 - timedelta(minutes=minutes)
    conn = db.connect()
    found = []
    for ent, path in LOG_PATH.items():
        if not os.path.exists(path):
            continue
        try:
            f = open(path, encoding="utf-8", errors="replace")
        except OSError:
            continue
        for line in f:
            ev = parse_log_line(line)
            if not ev:
                continue
            try:
                dt = datetime.strptime(ev["ts"], "%Y-%m-%d %H:%M:%S.%f")
            except ValueError:
                continue
            if dt < t1 or dt > t2:
                continue
            found.append(dict(ev, file=path))
        f.close()
    for ev in found:
        conn.execute(
            "INSERT OR IGNORE INTO anomaly_event (ts,entity,level,category,pattern,is_transient,task_id,raw_line,file_path) "
            "VALUES (?,?,?,?,?,0,NULL,?,?)",
            (ev["ts"], ev["entity"], ev["level"], ev["category"], ev["pattern"], ev["raw"], ev["file"]))
    conn.commit()
    rows = conn.execute(
        "SELECT * FROM anomaly_event WHERE ts >= ? ORDER BY ts DESC LIMIT 400",
        ((t2 - timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M:%S"),)).fetchall()
    conn.close()
    return [dict(r) for r in rows]

def modcod_table():
    load_modcod_table(f"{ETHERNET2}/gw/topology_updated.xml")
    return {"table": MODCOD_TABLE, "source": "ethernet2/gw/topology_updated.xml wave_forms/dvb_s2"}

# ==================== 控制台（阶段1）====================
AGENT_PATH = "/usr/local/sbin/opensand-platform-agent"   # 审查后安装的固定路径
AGENT_SRC = f"{ROOT}/test-platform/collector/agent.sh"   # 项目内源脚本（不直接授权执行）

# fix 2026-11-12：agent_status / console_state 轮询读 TTL 缓存（读写分离，动作路径 fresh=True）
_AGENT_STATUS_TTL = 15.0
_agent_status_cache = (0.0, None)          # (ts, payload)
_agent_status_lock = threading.Lock()
_CONSOLE_STATE_TTL = 3.0
_console_state_cache = (0.0, None)
_console_state_lock = threading.Lock()

def call_agent(*args, timeout=60):
    """经 sudo -n 调用固定路径代理（shell=False）。未安装/未授权如实返回，不伪装成功。"""
    if not os.path.exists(AGENT_PATH):
        return {"status": "error", "reason": "特权代理未安装（Web 后端拒绝调用项目内可写脚本）",
                "agent_path": AGENT_PATH,
                "hint": f"安装命令: sudo install -o root -g root -m 0755 {AGENT_SRC} {AGENT_PATH}"}
    try:
        r = subprocess.run(["sudo", "-n", AGENT_PATH, *args],
                           capture_output=True, text=True, timeout=timeout, shell=False)
    except subprocess.TimeoutExpired:
        return {"status": "error", "reason": f"代理执行超时({timeout}s)", "action": args[0] if args else "?"}
    if r.returncode != 0 and "a password is required" in (r.stderr or ""):
        return {"status": "unauthorized", "reason": "sudo 未授权：代理的 NOPASSWD 条目未配置"}
    out = (r.stdout or "").strip()
    for line in reversed(out.splitlines()):
        if line.startswith("{"):
            try:
                d = json.loads(line)
                d.setdefault("status", "ok" if r.returncode == 0 else "error")
                return d
            except ValueError:
                break
    return {"status": "error", "reason": f"代理输出异常 rc={r.returncode}",
            "stdout": out[:400], "stderr": (r.stderr or "")[:400]}

def agent_status(fresh=False):
    """代理安装/授权状态（真实探测：selfcheck 必须以 root 返回才算授权可用）。
    fix 2026-11-12 读写分离 TTL 缓存（15s）：本函数逐次真实 spawn `sudo -n … selfcheck`
    （root 子进程，timeout 15s），控制台页每 10s 轮询 agents-status × 常驻多个标签页 =
    sudo/PAM 子进程风暴（GIL 内 fork 烧核主源之一）。授权/安装状态秒级不变，轮询读
    15s 内复用；启停/init/test/warmup 等用户手动触发的门控与复核传 fresh=True 保语义。"""
    global _agent_status_cache
    if not fresh:
        ts, cached = _agent_status_cache
        if cached is not None and time.time() - ts < _AGENT_STATUS_TTL:
            return cached
    with _agent_status_lock:
        if not fresh:
            ts, cached = _agent_status_cache
            if cached is not None and time.time() - ts < _AGENT_STATUS_TTL:
                return cached
        st = _agent_status_compute()
        _agent_status_cache = (time.time(), st)
        return st


def _agent_status_compute():
    installed = os.path.exists(AGENT_PATH)
    st = {"agent_installed": installed, "agent_path": AGENT_PATH, "agent_source": AGENT_SRC,
          "agent_authorized": False, "selfcheck": None, "reason": None}
    r = call_agent("selfcheck", timeout=15)
    st["selfcheck"] = r
    st["agent_authorized"] = (r.get("status") == "ok" and str(r.get("euid")) == "0")
    if not installed:
        st["reason"] = "代理未安装到 root 所有目录；按安全约束，不能授权执行项目内 zpwei 可写脚本"
    elif not st["agent_authorized"]:
        st["reason"] = "未授权，暂不可执行（需管理员为本代理添加单条 NOPASSWD 条目）"
    return st

def read_ip_forward():
    try:
        return open("/proc/sys/net/ipv4/ip_forward").read().strip() == "1"
    except OSError:
        return None

def netns_present():
    try:
        out = subprocess.run(["ip", "netns", "list"], capture_output=True, text=True, timeout=5).stdout
        return {l.split()[0] for l in out.splitlines() if l.strip()}
    except Exception:
        return set()

def console_state(fresh=False):
    """控制台首页数据：实体三态 + 依赖 + 可启动性判定（全部来自实测）。
    fix 2026-11-12 读写分离 TTL 缓存（3s）：本函数每次 spawn `ip netns list` + `ps` 两个
    子进程，控制台页每 10s 轮询 agents-status/console/status/warmup/status 三处调用，
    多标签页并发下 fork/exec 在 GIL 内拷贝页表烧满一核、SQLite 轻端点饿死（实测
    terminal-registry 12.8s）。轮询读 3s 内复用；启停/init 的前置校验与复核
    （verified_running/verified_stopped）必须真实，动作路径传 fresh=True 旁路并刷新。"""
    global _console_state_cache
    if not fresh:
        ts, cached = _console_state_cache
        if cached is not None and time.time() - ts < _CONSOLE_STATE_TTL:
            return cached
    with _console_state_lock:
        if not fresh:   # 双检：排队等锁期间可能已被其他线程刷新
            ts, cached = _console_state_cache
            if cached is not None and time.time() - ts < _CONSOLE_STATE_TTL:
                return cached
        cs = _console_state_compute()
        _console_state_cache = (time.time(), cs)
        return cs


def _console_state_compute():
    ents = discover_entities()
    fwd = read_ip_forward()
    rows = entity_table()
    def find(confdir):
        return next((x for x in ents if x["conf_dir"] == confdir), {})
    sat_run = bool(find("sat").get("proc"))
    gw_run = bool(find("gw").get("proc"))
    out = {"ip_forward": fwd, "ip_forward_required": True,
           "netns_present": sorted(netns_present()), "entities": []}
    for kind, eid, confdir, netns, disp in rows:
        e = find(confdir)
        missing = []
        if kind == "gw" and not sat_run:
            missing.append("SAT 未运行")
        if kind == "st":
            if not sat_run: missing.append("SAT 未运行")
            if not gw_run: missing.append("GW 未运行")
        reasons = list(missing)
        if e.get("netns") is None: reasons.append("netns 不存在（需 init-netns）")
        if e.get("proc"): reasons.append("已在运行")
        xml_ok = os.path.exists(f"{ETHERNET2}/{confdir}/topology_updated.xml") and \
                 os.path.exists(f"{ETHERNET2}/{confdir}/infrastructure_updated.xml")
        if not xml_ok: reasons.append("XML 未生成（需 make generate-xml）")
        out["entities"].append({
            "kind": kind, "id": eid, "conf_dir": confdir, "netns": netns, "display": disp,
            "running": bool(e.get("proc")), "pid": (e.get("proc") or {}).get("pid"),
            "start_time": (e.get("proc") or {}).get("start"),
            "netns_ok": e.get("netns") is not None,
            "csv": e.get("csv"),
            "deps": ["sat"] if kind == "gw" else (["sat", "gw"] if kind == "st" else []),
            "xml_ok": xml_ok,
            "can_start": (not e.get("proc")) and e.get("netns") is not None and not missing and xml_ok,
            "block_reasons": reasons,
        })
    return out

def topology_plan():
    """只读预览：网络初始化与启动计划。不执行任何创建/启动/清理。"""
    cs = console_state()
    ids = read_entity_ids() or {"gw": "?", "sat": "?", "sts": []}
    all_ns_ok = all(e["netns_ok"] for e in cs["entities"])
    fwd = cs["ip_forward"]
    init = {
        "needed": (not all_ns_ok) or (not fwd),
        "ip_forward": fwd,
        "agent_rule": "部分 netns 缺失而部分存在 → blocked 拒绝自动补建；全部存在 → skipped",
        "steps": [
            {"step": "开启 IPv4 转发", "state": "已完成" if fwd else "将执行（当前为 0）"},
            {"step": "opensand-network setup -g {gw} -s {sat} -t {sts}".format(
                gw=ids["gw"], sat=ids["sat"], sts=" ".join(ids["sts"])),
             "state": "跳过（全部 netns 已存在）" if all_ns_ok else "将创建缺失命名空间"},
            {"step": "为各 netns 配置管理面路由（collector 回传）",
             "state": "将执行（ip route replace 幂等）",
             "note": "路由存在性核对需要 root；无授权时页面无法预检，代理执行前以此计划为准"},
        ],
    }
    start_plan = [{"order": i + 1, "display": e["display"], "kind": e["kind"], "id": e["id"],
                   "deps": e["deps"], "running": e["running"], "ready": e["can_start"],
                   "block_reasons": e["block_reasons"]}
                  for i, e in enumerate(cs["entities"])]
    return {"netns": [{"netns": e["netns"], "exists": e["netns_ok"],
                      "action": "已存在" if e["netns_ok"] else "将由 init-netns 创建"}
                     for e in cs["entities"]],
            "init": init, "start_order": "SAT → GW → ST（依赖校验）",
            "start_plan": start_plan,
            "note": "本接口仅生成预览，不执行任何变更"}
