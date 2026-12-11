#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v2_api.py — V2 网管界面只读聚合适配层（2026-11-04）

设计约束：
- 只读取现有 CSV / 配置 / SQLite，不改变任何调度、采集、实体状态；
- 所有派生值在返回体中带 basis/source/note，前端不得把缺失当 0；
- 本模块不启动/停止实体，不写 profile/topology。
"""
import os
import csv
import json
import time
from datetime import datetime, timedelta
from xml.etree import ElementTree as ET

import monitor as monitor_mod
import scenario_manager   # P2.4：标准场景清单与校验（只读）
import params as params_mod
import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
import terminal_registry as termreg
import video                   # P4-V1 视频链路传输对比（纯新增端点；帧/上传二进制端点在 server.py 特例分发）

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # test-platform
OS_ROOT = os.path.dirname(BASE)  # opensand
# fix 2026-11-08 LoadAwareCarrier：与 params.py 同源的实体配置根（沙盒测试可覆盖；缺省生产路径）
ET2_BASE = os.environ.get("OPENSAND_ET2", os.path.join(OS_ROOT, "ethernet2"))

# fix 2026-11-09 TerminalLifecycle：ST_META 动态化——注册表为权威、目录兜底；
# 新增/删除完成后自动反映（每次请求实时构建，目录扫描成本可忽略）。
def _st_meta():
    out = {}
    try:
        for e in termreg.st_entities():
            out[e["key"]] = {"id": e["display"], "tal_id": e["tal_id"], "conf": e["conf_dir"]}
    except Exception:
        pass
    if not out:
        for k in getattr(monitor_mod, "ST_KEYS", ("st1", "st2")):
            out[k] = {"id": "ST-" + k[2:], "tal_id": int(k[2:]), "conf": k}
    return out

ST_META = _st_meta()


def _now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _last(series, key):
    """取序列最后一个非 None 值；无序列/全空 → None（缺失语义，不是 0）。"""
    s = (series or {}).get(key)
    if not s:
        return None
    for v in reversed(s.get("v") or []):
        if v is not None:
            return v
    return None


def _series(series, key):
    s = (series or {}).get(key)
    return s if isinstance(s, dict) and s.get("ts") else None


def _dama(minutes):
    t2 = datetime.now()
    t1 = t2 - timedelta(minutes=minutes)
    return monitor_mod.dama_panel(t1=t1, t2=t2)


def _st_mac(conf):
    path = os.path.join(OS_ROOT, "ethernet2", conf, "infrastructure_updated.xml")
    try:
        root = ET.parse(path).getroot()
        for el in root.iter("entity_st"):
            mac = (el.findtext("mac_address") or "").strip()
            if mac:
                return mac
    except (OSError, ET.ParseError):
        pass
    return None


def _entity_map():
    try:
        state = plat.console_state()
    except Exception:
        return {}, {}
    emap = {e["conf_dir"]: e for e in state.get("entities", [])}
    return emap, state


def _modcod_labels():
    try:
        table = plat.modcod_table().get("table", {})
        return {str(k): v for k, v in table.items()}
    except Exception:
        return {}


def _modcod_obj(mid, labels):
    if mid is None:
        return {"id": None, "label": None}
    try:
        n = int(mid)
    except (TypeError, ValueError):
        return {"id": None, "label": None}
    if n == 0:
        return {"id": 0, "label": "无（未发射）"}
    return {"id": n, "label": labels.get(str(n))}


def _csv_tail_values(ent, suffixes, tail_bytes=262144):
    path = (getattr(monitor_mod, "LIVE_CSV", {}) or {}).get(ent)
    out = {s: None for s in suffixes}
    if not path or not os.path.isfile(path):
        return out
    try:
        with open(path, "r", encoding="utf-8", errors="replace", newline="") as f:
            header_line = f.readline()
            if not header_line:
                return out
            header = header_line.rstrip("\r\n").split(";")
            idx = {}
            for s in suffixes:
                for i, c in enumerate(header):
                    if s in c:
                        idx[s] = i
                        break
            f.seek(0, os.SEEK_END)
            size = f.tell()
            start = max(0, size - tail_bytes)
            f.seek(start)
            chunk = f.read()
    except OSError:
        return out
    lines = chunk.splitlines()
    if start > 0 and lines:
        lines = lines[1:]
    remaining = {s for s in suffixes if s in idx}
    for line in reversed(lines):
        if not line.strip():
            continue
        parts = line.split(";")
        for s in list(remaining):
            i = idx[s]
            if i < len(parts) and parts[i].strip() != "":
                try:
                    out[s] = float(parts[i])
                except ValueError:
                    out[s] = None
                remaining.discard(s)
        if not remaining:
            break
    return out


_SCAN_CACHE = {}


def _csv_last_nonempty(ent, suffix, max_scan_bytes=24 * 1024 * 1024, ttl=120.0):
    """从 CSV 末尾向前分块扫描，取该列最近一个非空值（带 mtime/size 缓存）。
    用于只在状态变化时写入的稀疏探针（如前向接收 MODCOD）。返回 (value, note)。"""
    path = (getattr(monitor_mod, "LIVE_CSV", {}) or {}).get(ent)
    if not path or not os.path.isfile(path):
        return None, "CSV 不存在"
    try:
        st = os.stat(path)
    except OSError:
        return None, "CSV 不可读"
    key = (path, suffix)
    cached = _SCAN_CACHE.get(key)
    now = time.time()
    if cached and cached[0] == st.st_mtime and cached[1] == st.st_size and now - cached[2] < ttl:
        return cached[3], cached[4]
    val, note = None, "整列无有效值"
    try:
        with open(path, "r", encoding="utf-8", errors="replace", newline="") as f:
            header = f.readline().rstrip("\r\n").split(";")
            idx = next((i for i, c in enumerate(header) if suffix in c), None)
            if idx is None:
                note = "CSV 无该列"
            else:
                f.seek(0, os.SEEK_END)
                end = f.tell()
                start = f.tell()
                carry = ""
                scanned = 0
                chunk_size = 1024 * 1024
                while end > 0 and scanned < max_scan_bytes:
                    begin = max(0, end - chunk_size)
                    f.seek(begin)
                    data = f.read(end - begin)
                    text = data + carry
                    lines = text.splitlines()
                    carry = lines[0] if begin > 0 and lines else ""
                    body = lines[1:] if begin > 0 and lines else lines
                    for line in reversed(body):
                        if not line.strip():
                            continue
                        parts = line.split(";")
                        if idx < len(parts) and parts[idx].strip() != "":
                            try:
                                val = float(parts[idx])
                                note = "CSV 全文件最近非空值"
                            except ValueError:
                                pass
                            break
                    if val is not None:
                        break
                    scanned += end - begin
                    end = begin
    except OSError:
        note = "CSV 读取失败"
    _SCAN_CACHE[key] = (st.st_mtime, st.st_size, now, val, note)
    return val, note


def _efficiency_map():
    try:
        topo = params_mod.topology_readonly()
        return {int(w["id"]): float(w["efficiency"]) for w in topo.get("waveforms_dvb_s2", [])
                if w.get("id") is not None and w.get("efficiency") is not None}
    except Exception:
        return {}


def _st_collect(ent, t2):
    """轻量采集：链路 C/N + MODCOD（最近 3 分钟）。"""
    t1 = t2 - timedelta(minutes=3)
    try:
        return monitor_mod.collect(ent, ["link", "modcod"], t1, t2)
    except Exception:
        return {"series": {}}


def _terminal_rows(minutes=5):
    t2 = datetime.now()
    dama = _dama(minutes)
    gw = dama.get("series", {}).get("gw", {}) or {}
    cfg_sts = (dama.get("config") or {}).get("sts", {}) or {}
    emap, state = _entity_map()
    labels = _modcod_labels()
    effs = _efficiency_map()

    rows = []
    mode = _session_mode()
    for key, meta in _st_meta().items():
        st_series = dama.get("series", {}).get(key, {}) or {}
        ent = emap.get(key) or {}
        # fix 2026-11-14 DAMA_UI V2.2：GW 侧数据新鲜度维度（03 文档状态机输入）。
        # online 判定本身不变（进程+netns+探针在场）；过期仅叠加标注，不改判。
        gw_ent = emap.get("gw") or {}
        gw_csv_age = (gw_ent.get("csv") or {}).get("age_s")
        gw_data_stale = (gw_csv_age is None) or (gw_csv_age > SLOT_STALE_S)
        tail = _csv_tail_values(key, ["phy.total_cn",
                                      "down_forward_modcod.received_modcod",
                                      "up_return_modcod.sent_modcod",
                                      "up_return_carrier.received_phy_carrier_id"])
        cn = tail.get("phy.total_cn")
        fwd_modcod, fwd_modcod_note = _csv_last_nonempty(key, "down_forward_modcod.received_modcod")
        st_sent_modcod = tail.get("up_return_modcod.sent_modcod")
        gw_modcod = _last(gw, f"{key}_served_modcod")
        required_modcod = _last(gw, f"{key}_required_modcod")
        group = _last(gw, f"{key}_carrier_group")
        cand_group = _last(gw, f"{key}_carrier_candidate_group")
        switch_count = _last(gw, f"{key}_carrier_switch_count")

        cra_alloc = _last(gw, f"{key}_cra_alloc")
        rbdc_alloc = _last(gw, f"{key}_rbdc_alloc")
        requested = _last(st_series, "rbdc_requested_state")
        alloc_total = _last(st_series, "alloc_total")
        alloc_remaining = _last(st_series, "alloc_remaining")
        ttp_frames = _last(st_series, "ttp_frames")
        ttp_kb = _last(st_series, "ttp_kb")
        sent = _last(st_series, "sent_kbps")
        recv = _last(gw, f"rx_from_{key}_rate")
        queue_kbits = _last(st_series, "queue_kbits")
        queue_drop = _last(st_series, "queue_drop_kbits")
        received_phy = _last(st_series, "received_phy")
        if tail.get("up_return_carrier.received_phy_carrier_id") is not None:
            received_phy = tail.get("up_return_carrier.received_phy_carrier_id")
        allocated_phy = _last(gw, f"{key}_allocated_phy")
        phy_switch = _last(gw, f"{key}_phy_switch_count")
        capacity_exhausted = _last(gw, f"{key}_capacity_exhausted")

        cfg = cfg_sts.get(key, {}) or {}
        rbdc_cfg = cfg.get("rbdc", {}) or {}

        running = bool(ent.get("running"))
        netns_ok = bool(ent.get("netns_ok"))
        context_ready = _series(gw, f"{key}_cra_alloc") is not None
        if running and netns_ok and context_ready:
            online = "已入网"
        elif running and netns_ok:
            online = "进程在线·入网上下文未确认"
        elif running:
            online = "进程在线·命名空间异常"
        else:
            online = "离线"

        frame_ms = 26.5
        ttp_rate = None
        if ttp_frames and ttp_kb is not None and frame_ms:
            per_frame_kb = ttp_kb / ttp_frames if ttp_frames else None
            if per_frame_kb is not None:
                ttp_rate = round(per_frame_kb * 1000.0 / frame_ms, 3)

        served_id = gw_modcod if gw_modcod is not None else st_sent_modcod
        rows.append({
            "key": key,
            "id": meta["id"],
            "tal_id": meta["tal_id"],
            "mac": _st_mac(meta["conf"]),
            "type": "DVB-RCS2 双向终端",
            "running": running,
            "netns_ok": netns_ok,
            "online": online,
            "online_basis": "ST 进程+netns 运行；GW 逐终端 DAMA 探针（cra_alloc）在场=入网上下文已建",
            "gw_csv_age_s": round(gw_csv_age, 3) if isinstance(gw_csv_age, (int, float)) else None,
            "gw_data_stale": bool(gw_data_stale),
            "pid": ent.get("pid"),
            "csv_age_s": (ent.get("csv") or {}).get("age_s"),
            "mode": cfg.get("mode"),
            "group": cfg.get("group"),
            "carrier_group": group,
            "carrier_group_label": f"组 {int(group)}" if group is not None else None,
            "candidate_group": cand_group,
            "cra_kbps": _num(cfg.get("cra_kbps")),
            "rbdc_max_kbps": _num(rbdc_cfg.get("max_kbps")),
            "rbdc_enabled": rbdc_cfg.get("enabled"),
            "requested_kbps": requested,
            "allocated_kbps": alloc_total,
            "allocated_remaining_kbps": alloc_remaining,
            "cra_alloc_kbps": cra_alloc,
            "rbdc_alloc_kbps": rbdc_alloc,
            "ttp_frames": ttp_frames,
            "ttp_kb": ttp_kb,
            "ttp_rate_kbps": ttp_rate,
            "sent_kbps": sent,
            "received_kbps": recv,
            "queue_kbits": queue_kbits,
            "queue_drop_kbits": queue_drop,
            "cn_db": cn,
            "forward_modcod": dict(_modcod_obj(fwd_modcod, labels), note=fwd_modcod_note),
            "return_modcod_gw": _modcod_obj(gw_modcod, labels),
            "return_modcod_st": _modcod_obj(st_sent_modcod, labels),
            "required_modcod": _modcod_obj(required_modcod, labels),
            "served_modcod": dict(_modcod_obj(gw_modcod, labels),
                                  efficiency=effs.get(int(gw_modcod)) if gw_modcod is not None and int(gw_modcod) in effs else None),
            "switch_count": switch_count,
            "session_mode": _session_mode(),
            "phy_carrier": {
                "gw_allocated": allocated_phy,
                "st_received": received_phy,
                "available": allocated_phy is not None,
                "switch_count": phy_switch,
                "capacity_exhausted": capacity_exhausted,
                "note": _phy_note(mode),
            },
        })
    return {"generated": _now(), "range_min": minutes, "terminals": rows,
            "session_mode": _session_mode(),
            "frame_ms": 26.5, "dama_available": bool(dama.get("available")),
            "dama_reason": dama.get("reason") or ""}


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def terminals(payload):
    try:
        minutes = min(max(float(payload.get("range", 5)), 1), 1440)
    except (TypeError, ValueError):
        minutes = 5
    return _terminal_rows(minutes)


def events(payload):
    try:
        minutes = min(max(float(payload.get("minutes", 30)), 1), 720)
    except (TypeError, ValueError):
        minutes = 30
    try:
        limit = min(max(int(payload.get("limit", 100)), 1), 500)
    except (TypeError, ValueError):
        limit = 100
    out = []
    try:
        rows = plat.scan_events(minutes)
    except Exception:
        rows = []
    for e in rows or []:
        out.append({
            "ts": e.get("ts"),
            "entity": e.get("entity"),
            "level": e.get("level") or "INFO",
            "category": e.get("category") or "日志",
            "text": e.get("pattern") or "",
            "detail": (e.get("raw_line") or "")[:400],
            "source": "engine-log",
            "transient": bool(e.get("is_transient")),
            "task_id": e.get("task_id"),
        })
    try:
        dama = _dama(min(minutes, 60))
        for e in dama.get("events") or []:
            out.append({
                "ts": e.get("ts"),
                "entity": e.get("ent") or "GW",
                "level": "INFO",
                "category": e.get("cls") or "DAMA",
                "text": e.get("type") or "",
                "value": e.get("value"),
                "unit": e.get("unit"),
                "detail": e.get("note") or "",
                "source": "dama-window",
                "transient": False,
                "task_id": None,
            })
    except Exception:
        pass
    out.sort(key=lambda x: (x.get("ts") or ""), reverse=True)
    return {"generated": _now(), "minutes": minutes, "events": out[:limit]}


SLOT_FIELDS = (
    ("sf", "ttp_superframe"),
    ("frame_id", "ttp_frame_id"),
    ("slot_start", "ttp_slot_start"),
    ("slot_count", "ttp_slot_count"),
    ("sym_start", "ttp_sym_start"),
    ("sym_count", "ttp_sym_count"),
    ("plan_kbit", "ttp_plan_kbit"),
)
SLOT_STALE_S = 2.0  # GW CSV 实测中位行间隔 ≈106ms；>2s（≈19 行）视为过期


def _session_mode():
    """GW 会话工作模式派生（只读，fix 2026-11-06 双载波窗口后续）。

    判据（引擎 v6 既有行为，非探针值判断）：
      - 表头含 rx_from_sat_phy 列 → multicarrier：该探针注册受
        return_multicarrier_mode 门控，仅多载波会话注册（表头级证据）；
      - 含 ttp_slot_start 列而无 rx_from_sat_phy 列 → single（v6 单载波会话）；
      - 二者皆无 → unknown（v5.1 或更早引擎，或表头不可读）；
    freshness：GM CSV mtime age > SLOT_STALE_S → stale（与 slots() 的 stale 同阈值）。
    明确不看任何探针值：单/多载波下探针值语义不同（如空值/0），
    只看列注册结构与文件时间（会话级证据）。
    """
    path = (getattr(monitor_mod, "LIVE_CSV", {}) or {}).get("gw6")
    base = {"value": "unknown", "freshness": "unknown", "phy_count": None,
            "age_s": None, "csv": path, "basis": "GW 会话 CSV 不可读，模式未知"}
    if not path or not os.path.isfile(path):
        return dict(base, basis="GW 会话 CSV 不存在，模式未知")
    header, _ = _slot_header()
    if header is None:
        return dict(base)
    has_phy = any("rx_from_sat_phy" in h for h in header)
    has_ttp = any("ttp_slot_start" in h for h in header)
    phy_count = sum(1 for h in header if "rx_from_sat_phy" in h)
    if has_phy:
        value = "multicarrier"
        basis = ("GW 会话表头含 rx_from_sat_phy 探针列（注册受 "
                 "return_multicarrier_mode 门控，仅多载波会话注册）")
    elif has_ttp:
        value = "single"
        phy_count = 1
        basis = "GW 会话表头含 ttp 时隙列而无 rx_from_sat_phy 列（v6 单载波会话）"
    else:
        value = "unknown"
        phy_count = None
        basis = "GW 会话表头不含模式判别列（v5.1 或更早引擎）"
    try:
        age_s = max(0.0, time.time() - os.path.getmtime(path))
    except OSError:
        age_s = None
    stale = age_s is None or age_s > SLOT_STALE_S
    return {"value": value,
            "freshness": "stale" if stale else "fresh",
            "age_s": round(age_s, 3) if age_s is not None else None,
            "phy_count": phy_count,
            "csv": path, "basis": basis}


def _mode_reason(mode):
    """依据会话模式/新鲜度生成 slots 空态 reason 补充段（fix 2026-11-06）。"""
    v, f = mode.get("value"), mode.get("freshness")
    age = mode.get("age_s")
    if f == "stale":
        return ("探针已注册，但状态数据过期（GW CSV age {}，阈值 {}s）："
                "模式与计划判断暂不可信。").format(
                    round(age, 1) if age is not None else "未知", int(SLOT_STALE_S))
    if v == "single":
        return ("单载波会话：协议层仍按 CRA/RBDC 产生时隙分配（见 A 区 TTP 获配），"
                "但引擎仅多载波 buildTtpMulticarrier 分支将逐时隙计划写入探针 CSV，"
                "本接口因此无时隙明细可展示。")
    if v == "multicarrier":
        return "探针已注册；多载波会话但窗口内无有效时隙计划（可能窗口内无分配）。"
    return "探针已注册；会话模式未知（表头缺少判别列），无法解释计划缺失原因。"


def _phy_note(mode):
    """依据会话模式/新鲜度生成 terminal.phy_carrier.note（fix 2026-11-06）。"""
    v, f = mode.get("value"), mode.get("freshness")
    age = mode.get("age_s")
    if f == "stale":
        return ("状态数据过期（GW CSV age {} 秒，阈值 {}s）：物理载波显示暂不可信。"
                ).format(round(age, 1) if age is not None else "未知", int(SLOT_STALE_S))
    if v == "multicarrier":
        return ("多载波会话：allocated_phy_carrier_id 为引擎 buildTtpMulticarrier "
                "分支真实输出；received_phy 为 ST 侧 up_return_carrier 探针。")
    if v == "single":
        return ("单载波会话：引擎仅在多载波 buildTtpMulticarrier 分支写 "
                "allocated_phy_carrier_id，本会话该列不产生。")
    return "会话模式未知（表头缺少判别列）：物理载波显示暂不可用。"


def _slot_header():
    path = (getattr(monitor_mod, "LIVE_CSV", {}) or {}).get("gw6")
    if not path or not os.path.isfile(path):
        return None, path
    try:
        with open(path, newline="", encoding="utf-8", errors="replace") as f:
            header = next(csv.reader(f, delimiter=";"))
    except (OSError, StopIteration):
        return None, path
    return header, path


def _col_idx(header, suffix):
    for i, h in enumerate(header):
        if suffix in h:
            return i
    return None


def _even_sample(items, limit):
    """均匀抽样（保留首尾），避免大窗口返回过大 payload；条数 ≤ limit 时原样返回。"""
    if len(items) <= limit:
        return items
    if limit <= 1:
        return items[-1:]
    step = (len(items) - 1) / float(limit - 1)
    return [items[int(round(i * step))] for i in range(limit)]


def _gw_running():
    """GW 实体进程运行状态（只读；None=无法判定）。用于离线优先级显示（03 文档状态机）。"""
    try:
        emap, _ = _entity_map()
        return bool((emap.get("gw") or {}).get("running"))
    except Exception:
        return None


def slots(payload):
    try:
        minutes = min(max(float(payload.get("range", 5)), 1), 1440)
    except (TypeError, ValueError):
        minutes = 5
    try:
        limit = min(max(int(payload.get("limit", 600)), 10), 2000)
    except (TypeError, ValueError):
        limit = 600

    header, path = _slot_header()
    if header is None:
        return {
            "available": False, "registered": False, "state": 1,
            "state_effective": "unregistered",
            "gw_running": _gw_running(),
            "generated": _now(),
            "mode": _session_mode(),
            "reason": "GW 探针 CSV 不存在：实体未运行或尚未生成探针文件。",
            "required_probes": ["st{N}_allocation.ttp_slot_start (slot index)"],
            "note": "V2 不以静态示意图替代真实时隙数据。",
            "csv": path,
        }
    if not any("ttp_slot_start" in h for h in header):
        return {
            "available": False, "registered": False, "state": 1,
            "state_effective": "unregistered",
            "gw_running": _gw_running(),
            "generated": _now(),
            "mode": _session_mode(),
            "reason": "引擎 v6 未安装：CSV 无 ttp_slot_start 时隙探针列（v5.1 仅将计划保存在 PhyCarrier::plan 内存）。",
            "required_probes": [
                "st{N}_allocation.ttp_superframe (superframe number)",
                "st{N}_allocation.ttp_frame_id (frame id)",
                "st{N}_allocation.ttp_slot_start (slot index)",
                "st{N}_allocation.ttp_slot_count (slot count)",
                "st{N}_allocation.ttp_sym_start (symbol index)",
                "st{N}_allocation.ttp_sym_count (symbol count)",
                "st{N}_allocation.ttp_plan_kbit (kbit)",
            ],
            "note": "V2 不以静态示意图替代真实时隙数据；引擎 v6 探针安装并产生 CSV 列后，本接口自动切换状态。",
            "csv": path,
        }

    # 逐终端列索引（动态实体集合：按 st{N}_allocation. 前缀严格分离）
    # fix 2026-11-10 阶段B：实体集含尚未产生探针列的 ST（未 logon/SALOHA 模式/表头
    # 尚无该终端）——"零列"属合法状态跳过该实体；"残缺列"（有部分 ttp_* 但不齐）才是
    # 引擎升级异常/列名变更，维持拒绝错误映射的严格行为。
    idx_map = {}
    missing = []
    for st in monitor_mod.ST_KEYS:
        m = {}
        st_cols_found = 0
        for name, suffix in SLOT_FIELDS:
            i = _col_idx(header, f"{st}_allocation.{suffix}")
            if i is not None:
                st_cols_found += 1
            m[name] = i
        m["phy"] = _col_idx(header, f"{st}_allocation.allocated_phy_carrier_id")
        if m["phy"] is not None:
            st_cols_found += 1
        if st_cols_found == 0:
            continue  # 该终端无任何时隙列 → 不纳入（合法缺列）
        if st_cols_found < len(SLOT_FIELDS) + 1:
            for name, i in m.items():
                if i is None:
                    missing.append(f"{st}_allocation.{name if name != 'phy' else 'allocated_phy_carrier_id'}")
        idx_map[st] = m
    if missing:
        return {
            "available": False, "registered": False, "state": 1,
            "state_effective": "unregistered",
            "gw_running": _gw_running(),
            "generated": _now(),
            "mode": _session_mode(),
            "reason": "检测到时隙列但字段不完整（引擎升级异常或列名变更），拒绝错误映射。",
            "missing_columns": missing[:20],
            "columns_present": [h for h in header if "ttp_" in h][:20],
            "note": "需核对引擎版本与 CSV 表头；不猜测列语义。",
            "csv": path,
        }
    if not idx_map:
        # 表头无任何终端的时隙列 → 未注册态（沿用 state1 口径）
        return {
            "available": False, "registered": False, "state": 1,
            "state_effective": "unregistered",
            "gw_running": _gw_running(),
            "generated": _now(),
            "mode": _session_mode(),
            "reason": "CSV 表头无任何终端的 ttp 时隙计划列（引擎版本未含该探针或未启用）。",
            "columns_present": [h for h in header if "ttp_" in h][:20],
            "csv": path,
        }

    t2 = datetime.now()
    t1 = t2 - timedelta(minutes=minutes)
    try:
        from parsers import read_probe_csv
        _, rows = read_probe_csv(path, t1, t2)
    except Exception:
        rows = []
    try:
        age_s = max(0.0, time.time() - os.path.getmtime(path))
    except OSError:
        age_s = None
    stale = (age_s is None) or (age_s > SLOT_STALE_S)
    emap, _ = _entity_map()
    gw_running = bool((emap.get("gw") or {}).get("running"))

    superframes = []
    for row in rows or []:
        vals = row.get("vals") or []
        plans = []
        # fix 2026-11-10 阶段B：遍历 idx_map（有列实体）而非全实体集合（跳过的无列实体不在此）
        for st in idx_map:
            m = idx_map[st]
            ok = True
            rec = {"tal": st}
            for name, _suffix in SLOT_FIELDS:
                i = m[name]
                if i is None or (i - 1) >= len(vals):
                    ok = False
                    break
                cell = vals[i - 1].strip()
                if cell == "":
                    ok = False
                    break
                try:
                    rec[name] = int(float(cell))
                except ValueError:
                    ok = False
                    break
            if not ok:
                continue
            i = m["phy"]
            cell = vals[i - 1].strip() if i is not None and (i - 1) < len(vals) else ""
            if cell == "":
                continue
            try:
                rec["phy_carrier_id"] = int(float(cell))
            except ValueError:
                continue
            plans.append(rec)
        if plans:
            superframes.append({"ts": row.get("ts"), "sf": plans[0].get("sf"), "plans": plans})

    superframes.sort(key=lambda x: (x.get("ts") or ""))
    sampled = _even_sample(superframes, limit)
    window = {
        "minutes": minutes,
        "start": t1.strftime("%Y-%m-%d %H:%M:%S"),
        "end": t2.strftime("%Y-%m-%d %H:%M:%S"),
        "rows_scanned": len(rows or []),
        "superframes_total": len(superframes),
        "superframes_returned": len(sampled),
        "sampled": len(superframes) > len(sampled),
    }
    fidelity = {
        "representative": "CSV 每行 = GW 输出周期末的代表超帧（实测 ≈106ms/行，约 4 个超帧取末值）",
        "limitation": "周期内中间超帧的计划不落盘；不支持逐超帧全保真回放，图表按代表超帧口径展示。",
        "stale_after_s": SLOT_STALE_S,
        "cadence_ms_measured": 106,
    }
    common = {
        "generated": _now(), "registered": True,
        "stale": stale, "age_s": round(age_s, 3) if age_s is not None else None,
        "gw_running": gw_running,
        "window": window, "fidelity": fidelity,
        "csv": path,
        # fix 2026-11-14 DAMA_UI V2.2：stale 优先级降级（03 文档 §1.2）——数据过期时
        # “当前无计划”不可判断，前端按 state_effective 显示；state 保留原始语义不变。
        "stale_reason": (f"数据过期（CSV 更新于 {round(age_s,1) if age_s is not None else '?'} 秒前，阈值 {SLOT_STALE_S}s），"
                         "无法判断当前是否有计划；以下为最后已知状态") if stale else None,
        "columns": {
            "superframe": "ttp_superframe (superframe number)",
            "frame_id": "ttp_frame_id (frame id)",
            "slot_start": "ttp_slot_start (slot index)",
            "slot_count": "ttp_slot_count (slot count)",
            "sym_start": "ttp_sym_start (symbol index)",
            "sym_count": "ttp_sym_count (symbol count)",
            "plan_kbit": "ttp_plan_kbit (kbit)",
            "phy_carrier_id": "allocated_phy_carrier_id (phy carrier id)",
        },
    }
    if not sampled:
        mode = _session_mode()
        common.update({
            "available": False, "state": 2,
            "state_effective": "stale" if stale else "registered_no_data",
            "mode": mode,
            "reason": _mode_reason(mode),
            "note": "列存在=引擎 v6 已安装；无值≠未注册。",
        })
        return common
    common.update({
        "available": True, "state": 3,
        "state_effective": "stale" if stale else "has_plans",
        "mode": _session_mode(),
        "reason": "",
        "superframes": sampled,
        "note": "时隙区间半开 [slot_start, slot_start+slot_count)；结束位置由消费端计算。frame_id 当前恒 0（既有 FIXME 语义）。",
    })
    return common


def _collect_last(entity, groups, minutes=3):
    t2 = datetime.now()
    t1 = t2 - timedelta(minutes=minutes)
    try:
        rec = monitor_mod.collect(entity, groups, t1, t2)
    except Exception:
        return {}, {}
    return rec.get("series", {}) or {}, rec


def channels(payload):
    try:
        minutes = min(max(float(payload.get("range", 5)), 1), 1440)
    except (TypeError, ValueError):
        minutes = 5
    topo = {}
    try:
        topo = params_mod.topology_readonly()
    except Exception:
        topo = {}
    links = (topo.get("advanced") or {}).get("links", {}) or {}
    try:
        frame_fwd = float(links.get("forward_duration") or 10.0)
    except (TypeError, ValueError):
        frame_fwd = 10.0
    try:
        frame_ret = float(links.get("return_duration") or 26.5)
    except (TypeError, ValueError):
        frame_ret = 26.5

    dama = _dama(minutes)
    gw_series = dama.get("series", {}).get("gw", {}) or {}
    gw_res, _ = _collect_last("gw6", ["resource", "fwd", "link"], minutes)
    labels = _modcod_labels()
    effs = _efficiency_map()
    trows = _terminal_rows(minutes)["terminals"]
    st_by_key = {t["key"]: t for t in trows}

    bands = (topo.get("bands") or {}).get("gw", [])
    fwd_bands = [b for b in bands if b.get("band") == "前向"]
    ret_bands = [b for b in bands if b.get("band") == "返向"]

    # fix 2026-11-14 DAMA_UI V2.2：频带项波形 MODCOD 集合（02 文档 §九-4，B1 卡"支持 MODCOD"字段）。
    # wave_form 为 id 区间串（实测 "3-4"/"5-12"/"1-28"）；标签取自 topology 波形表
    # （前向 dvb_s2 / 返向 dvb_rcs2，只读直读）。解析失败保留原始串并注明，不虚构集合。
    def _wf_table(family):
        out = {}
        try:
            _root = ET.parse(os.path.join(ET2_BASE, "gw", "topology_updated.xml")).getroot()
            for it in _root.find("root/wave_forms/" + family) or []:
                mid = (it.findtext("id") or "").strip()
                if not mid:
                    continue
                out[mid] = {
                    "id": int(mid),
                    "modulation": (it.findtext("modulation") or "").strip(),
                    "coding": (it.findtext("coding") or "").strip(),
                    "efficiency": _num((it.findtext("efficiency") or "").strip()),
                }
        except (OSError, ET.ParseError, ValueError, TypeError):
            out = {}
        return out

    _s2_table = _wf_table("dvb_s2")
    _rcs2_table = _wf_table("dvb_rcs2")

    def _wf_ids(spec):
        ids = []
        for part in str(spec or "").split(","):
            part = part.strip()
            if not part:
                continue
            if "-" in part:
                a, _, b = part.partition("-")
                try:
                    ids.extend(range(int(a), int(b) + 1))
                except ValueError:
                    return None
            else:
                try:
                    ids.append(int(part))
                except ValueError:
                    return None
        return ids or None

    def _enrich_carrier(c, table):
        d = dict(c)
        ids = _wf_ids(c.get("wave_form"))
        d["modcod_ids"] = ids
        labels = []
        if ids:
            for m in ids:
                v = table.get(str(m))
                if not v:
                    continue
                eff = v["efficiency"]
                labels.append({"id": m, "label": "%s %s%s" % (
                    v["modulation"], v["coding"],
                    (" · eff %.2f" % eff) if eff is not None else "")})
        d["modcods"] = labels if ids else None
        d["modcod_source"] = ("wave_form 区间解析 + topology 波形表" if ids else
                              "wave_form 原始值「%s」无法解析为 id 区间" % (c.get("wave_form"),))
        d["category"] = c.get("group")
        return d

    fwd_bands = [_enrich_carrier(c, _s2_table) for c in fwd_bands]
    ret_bands = [_enrich_carrier(c, _rcs2_table) for c in ret_bands]

    # ---- 前向容量：Standard + Premium 每帧可用符号（探针实测） ----
    fwd_keys = [k for k in gw_res if k.endswith("down/forward_capacity.total.available")]
    fwd_sym = sum(v for v in (_last(gw_res, k) for k in fwd_keys) if v is not None) if fwd_keys else None
    fwd_modcods = []
    for key, t in st_by_key.items():
        mid = (t.get("forward_modcod") or {}).get("id")
        if mid is not None:
            fwd_modcods.append(mid)
    fwd_effs = [effs[m] for m in fwd_modcods if m in effs]
    fwd_avg_eff = sum(fwd_effs) / len(fwd_effs) if fwd_effs else None
    fwd_net = None
    if fwd_sym is not None and fwd_avg_eff is not None:
        fwd_net = fwd_sym * fwd_avg_eff / (frame_fwd / 1000.0) / 1000.0  # kbps
    fwd_actual = 0.0
    fwd_actual_keys = [k for k in gw_res if "down/forward_capacity" not in k and "throughputs.l2_to_sat_after_sched.total" in k]
    if fwd_actual_keys:
        vals = [_last(gw_res, k) for k in fwd_actual_keys]
        fwd_actual = sum(v for v in vals if v is not None)
    else:
        fwd_actual = None

    # ---- 返向容量：DAMA 容量池（符号/帧）----
    ret_sym = _last(gw_series, "cap_total_available")
    ret_remaining = _last(gw_series, "cap_total_remaining")
    # 按当前分配 MODCOD 加权效率（权重=每帧分配符号数）
    num = 0.0
    den = 0.0
    for t in trows:
        mid = (t.get("served_modcod") or {}).get("id")
        eff = effs.get(mid)
        ttp_kb = t.get("ttp_kb")
        frames = t.get("ttp_frames")
        if eff and ttp_kb is not None and frames:
            per_frame_kb = ttp_kb / frames
            sym = per_frame_kb * 1000.0 / eff
            num += per_frame_kb * 1000.0
            den += sym
    ret_avg_eff = (num / den) if den > 0 else (sum(fwd_effs) / len(fwd_effs) if fwd_effs else None)
    ret_net = None
    if ret_sym is not None and ret_avg_eff is not None:
        ret_net = ret_sym * ret_avg_eff / (frame_ret / 1000.0) / 1000.0
    ret_actual = None
    # fix 2026-11-09 TerminalLifecycle：返向实收按动态终端集合求和
    _rx_vals = [_last(gw_series, f"rx_from_{_k}_rate") for _k in monitor_mod.ST_KEYS]
    if any(v is not None for v in _rx_vals):
        ret_actual = sum(v or 0.0 for v in _rx_vals)

    def cap_block(carriers, frame_ms, sym, net, actual, avg_eff, basis):
        return {
            "carriers": carriers,
            "config_bandwidth_kbps": sum(_num(c.get("bandwidth_kbps")) or 0 for c in carriers),
            "frame_ms": frame_ms,
            "symbol_capacity": {
                "sym_per_frame": sym,
                "msym_per_s": round(sym / (frame_ms / 1000.0) / 1e6, 4) if sym is not None else None,
                "source": "容量探针（CSV 1s 桶末值）",
                "formula": "符号容量 = Σ 每帧可用符号数；MSym/s = 符号/帧 ÷ 帧长",
            },
            "net_capacity": {
                "kbps": round(net, 2) if net is not None else None,
                "avg_efficiency": round(avg_eff, 4) if avg_eff is not None else None,
                "formula": "净有效容量 = Σ(符号/帧 × 当前 MODCOD 调制效率) ÷ 帧长",
                "basis": basis,
                "warning": "调制效率含编码率，未扣除帧头/导频/封装开销；不是 IP 净吞吐承诺值。",
            },
            "actual_ip": {
                "kbps": round(actual, 2) if actual is not None else None,
                "source": "应用层吞吐探针（1s 桶均值）",
                "basis": "GW 前向发送 / GW 返向接收（calcDeliver 口径）",
            },
            "cn_by_st": {k: (v.get("cn_db")) for k, v in st_by_key.items()},
            "modcod_by_st": {k: {
                "forward": v.get("forward_modcod"),
                "return_gw": v.get("return_modcod_gw"),
                "return_st": v.get("return_modcod_st"),
            } for k, v in st_by_key.items()},
        }

    return {
        "generated": _now(),
        "range_min": minutes,
        "forward": cap_block(fwd_bands, frame_fwd, fwd_sym, fwd_net, fwd_actual, fwd_avg_eff,
                             "按各终端前向接收 MODCOD 的平均效率折算（观测口径）"),
        "return": cap_block(ret_bands, frame_ret, ret_sym, ret_net, ret_actual, ret_avg_eff,
                            "按各终端 TTP 每帧分配 KB 反推符号数加权（当前实际分配组合）"),
        "notes": [
            "三种容量口径严格分开：①理论符号容量（Sym/帧、MSym/s）②物理层帧结构折算净有效容量（按当前 MODCOD 效率）③实际 IP 吞吐（应用层探针）。",
            "净有效容量不是 IP 吞吐上限承诺：未扣除帧头、导频、封装与重传开销。",
            "配置带宽来自 topology 频带项，与探针实测符号容量并列展示，不互相替代。",
            "单载波生产模式不产生物理载波切换探针；相关字段返回 null 并标注原因。",
        ],
        "gateway_cn_db": _last(gw_res, "phy.total_cn"),
        "topology_available": bool(topo),
        "modcod_labels": labels,
    }


# ---------------- fix 2026-11-08 LoadAwareCarrier：载波选择策略聚合端点 ----------------
# GET /api/v2/dama/carrier-strategy
# 聚合三层数据（全部真实来源，禁止互相冒充）：
#   configured  —— GW profile.xml network 块策略参数（配置层，参数页/本页可写）
#   session     —— topology 多载波会话事实（基础设施层：return_multicarrier_mode/
#                  dynamic_carrier_selection/载波数/绑定表）
#   engine      —— GW CSV 新探针列检测（调度层真实生效状态：carrier_selection.
#                  strategy / joint_mode_status；未安装新引擎 → 探针缺失 → 待生效）
#   state       —— 五态推导（未启用/待生效/运行中/降级运行/不可用）+ 原因
#   load        —— 物理载波负载面板：v6 真实探针（ttp_sym_count 按 allocated_phy
#                  聚合 + 组池容量探针）；策略内部量（预测负载/候选）未安装引擎
#                  时如实标注不可用（红线：不用 Kbps 冒充符号负载、不造数据）
# 红线遵守：本端点只读；写配置走既有 /api/params/validate + /api/params/write
#（confirm 门控 + 自动备份），本端点不提供旁路写入。

LA_PROFILE_PARAMS = [
    ("carrier_selection_strategy", "legacy_modcod"),
    ("load_balance_threshold", "0.05"),
    ("load_confirm_sf", "38"),
    ("load_min_dwell_sf", "380"),
    ("load_smoothing_window", "38"),
    ("max_projected_utilization", "0.90"),
    ("carrier_switch_confirm_sf", "0"),   # v5 上调确认（既有）
    ("carrier_switch_min_dwell_sf", "0"),  # v5 上调驻留（既有）
]

LA_STATUS_CODES = {
    0: ("运行中", "位序双射校验通过，两级联合感知生效（探针 joint_mode_status=0）"),
    1: ("降级运行", "组↔phy 位序校验失败（1a 数量/1b fmt 集合/1c 容量，明细见 GW ERROR 日志），算法已回退 Legacy"),
    2: ("不可用", "非多载波会话（return_multicarrier_mode=false 或 phy 资源为空）"),
    3: ("不可用", "物理载波数不足（<2，无均衡空间）"),
    4: ("不可用", "负载数据不可用（预留状态码）"),
    5: ("不可用", "与显式 static_carrier_binding 配置冲突（默认拒绝启用）"),
    6: ("不可用", "需 topology dynamic_carrier_selection=true（组切换必须物理执行）"),
    -2: ("不可用", "策略对象构造失败（内存不足，上调评估停用）"),
}


def _gw_csv_path():
    """GW 探针 CSV 路径（monitor.LIVE_CSV 同源）。"""
    return monitor_mod.LIVE_CSV.get("gw6")


def _detect_la_probes():
    """检测新引擎探针列并读末值。返回 {available, strategy, joint_status, reason, csv}。
    列名 = spot_6.gw.carrier_selection.{strategy,joint_mode_status}（探针注册名规范化）。
    末值读尾部 64KB（5s 轮询下避免全量扫描大 CSV）。"""
    out = {"available": False, "strategy": None, "joint_status": None,
           "reason": None, "csv": None}
    path = _gw_csv_path()
    if not path or not os.path.isfile(path):
        out["reason"] = f"GW 探针 CSV 不存在（{path}）——实体未运行或未启用探针"
        return out
    out["csv"] = path
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            header = f.readline().decode("utf-8", "replace").rstrip("\n").split(";")
            f.seek(max(0, size - 65536))
            if size > 65536:
                f.readline()  # 丢弃半行
            tail = f.read().decode("utf-8", "replace")
        lines = [l for l in tail.splitlines() if l.strip()]
        last = lines[-1] if lines else None
        # fix 2026-11-10：表头列名为「探针名 (单位)」，LA 探针单位为作者留空 → " ()"；
        # 精确匹配会漏检已安装的引擎（误报"未安装"）。按 monitor 同口径剥离单位后缀。
        cols = {h.rsplit(" (", 1)[0].strip(): i for i, h in enumerate(header)}
        i_strat = cols.get("spot_6.gw.carrier_selection.strategy")
        i_stat = cols.get("spot_6.gw.carrier_selection.joint_mode_status")
        if i_strat is None and i_stat is None:
            out["reason"] = ("CSV 无 carrier_selection 探针列——运行中引擎不含 LoadAwareCarrier 代码"
                             "（生产库未安装新版本）；安装并重启 GW 后生效")
            return out
        if last:
            cells = last.rstrip("\n").split(";")

            def _val(idx):
                if idx is None or idx >= len(cells):
                    return None
                s = cells[idx].strip()
                return float(s) if s else None
            out["strategy"] = _val(i_strat)
            out["joint_status"] = _val(i_stat)
        if out["strategy"] is None and out["joint_status"] is None:
            out["reason"] = "探针列存在但近期无值（实体可能刚启动或探针未 put）"
            return out
        out["available"] = True
        out["reason"] = None
        return out
    except OSError as e:
        out["reason"] = f"CSV 读取失败: {e}"
        return out


def _la_load_panel(minutes):
    """物理载波负载面板（真实 v6 探针聚合；策略内部量如实标注不可用）。"""
    dama = _dama(minutes)
    gw = dama.get("series", {}).get("gw", {}) or {}
    terminals = []
    for st_key in monitor_mod.ST_KEYS:
        tal = "ST-" + st_key[2:]
        terminals.append({
            "id": tal,
            "group_id": _last(gw, f"{st_key}_carrier_group"),
            "phy_id": _last(gw, f"{st_key}_allocated_phy"),
            "alloc_sym": _last(gw, f"{st_key}_ttp_sym_count"),
            "rbdc_requested_kbps": _last(gw, f"{st_key}_rbdc_req"),
        })
    # 物理载波负载：Σ ttp_sym_count（按 allocated_phy 聚合；缺任一维度则该终端不计入）
    per_phy = {}
    for t in terminals:
        if t["phy_id"] is None or t["alloc_sym"] is None:
            continue
        slot = per_phy.setdefault(int(t["phy_id"]), {"allocated_sym": 0.0, "terminals": []})
        slot["allocated_sym"] += float(t["alloc_sym"])
        slot["terminals"].append(t["id"])
    # 组池容量（组容量探针；carrierN = 组序号）
    group_caps = {}
    for gidx, key in ((0, "cap_c0_available"), (1, "cap_c1_available")):
        v = _last(gw, key)
        if v is not None:
            group_caps[gidx] = v
    groups = []
    for gidx in sorted(set(list(group_caps.keys())
                          + [t["group_id"] for t in terminals if t["group_id"] is not None])):
        cap = group_caps.get(gidx)
        members = [t["id"] for t in terminals if t["group_id"] == gidx]
        # 组负载 = 组内终端符号分配之和（终端当前组的符号记账）
        alloc = sum(float(t["alloc_sym"]) for t in terminals
                    if t["group_id"] == gidx and t["alloc_sym"] is not None)
        groups.append({
            "group_id": gidx,
            "capacity_sym": cap,
            "allocated_sym": alloc if alloc > 0 else None,
            "utilization": round(alloc / cap, 4) if cap and alloc > 0 else None,
            "terminals": members,
        })
    # 近期载波组切换事件（组决策序列变化点；reason 为 1s 桶末值近似）
    switches = []
    reason_cn = {1: "当前组可服务保持", 2: "切至可满足所需格式的组", 3: "回退最近可用组",
                 4: "无可行组本超帧不分配", 5: "上调切换已确认", 6: "上调待确认",
                 7: "负载迁移已确认", 8: "负载迁移待确认"}
    for st_key in monitor_mod.ST_KEYS:
        tal = "ST-" + st_key[2:]
        s = gw.get(f"{st_key}_carrier_group")
        rs = gw.get(f"{st_key}_carrier_switch_reason")
        if not isinstance(s, dict):
            continue
        ts, vs = s.get("ts") or [], s.get("v") or []
        prev = None
        for i, v in enumerate(vs):
            if v is None:
                continue
            if prev is not None and v != prev:
                reason = None
                if isinstance(rs, dict):
                    for j in range(i, -1, -1):
                        rv = (rs.get("v") or [None] * (i + 1))[j]
                        if rv is not None:
                            reason = rv
                            break
                switches.append({
                    "ts": ts[i] if i < len(ts) else None,
                    "terminal": tal,
                    "from_group": int(prev),
                    "to_group": int(v),
                    "reason_code": int(reason) if reason is not None else None,
                    "reason": reason_cn.get(int(reason)) if reason is not None else None,
                })
            prev = v
    switches.reverse()
    return {
        "available": bool(per_phy or group_caps),
        "basis": ("GW TTP 时隙计划符号记账（v6 探针 stN_allocation.ttp_sym_count）按 allocated_phy_carrier_id "
                  "聚合；组池容量=组容量探针（carrierN.available）。全部为引擎符号记账，无 Kbps 折算。"),
        "per_phy": [{"phy_id": k, **v,
                     "note": "phy 容量与组池容量按位序双射对应（±1 舍入差，见 02 文档）"}
                    for k, v in sorted(per_phy.items())],
        "groups": groups,
        "recent_switches": switches[:10],
        "strategy_internal": {
            "available": False,
            "fields": ["projected_util（候选组预测负载率）", "current_util（当前组平滑负载率）",
                       "candidate_group（候选组）"],
            "reason": "联合感知算法内部观测量（projected_util/current_util/candidate_group）未设计独立探针——"
                      "引擎仅上报 carrier_selection.strategy/joint_mode_status 两探针（2026-11-09 已装）；"
                      "此三项如实标注不可用；上表负载为 v6 真实符号记账，可先行观测。",
        },
        "notes": [
            "联合策略的 S_j/S_term 与本面板同源（PhyCarrier 每超帧符号记账），引擎安装后口径一致。",
            "终端任一维度缺失（组/phy/符号）不计入聚合——缺失不当 0（红线）。",
            "切换事件 reason 为 1s 桶末值（秒内多超帧时为桶内最后超帧的原因码，近似值）；原因码 7/8 为联合感知负载迁移（需新引擎）。",
            *( ["当前会话为单载波模式（return_multicarrier_mode ≠ true）：物理载波级记账探针 "
                "（allocated_phy_carrier_id / ttp_sym_count）未上报，per_phy 与符号聚合为空——"
                "属真实缺失非故障；多载波会话后自动出现。"
                "组池容量探针仍有效，组级容量/成员归属如实展示。" ]
               if not per_phy else [] ),
        ],
    }


def carrier_strategy(qs):
    minutes = int(qs.get("minutes", "15"))
    minutes = max(1, min(minutes, 24 * 60))
    # ---- configured：GW profile.xml network 块真实读取 ----
    profile_path = os.path.join(ET2_BASE, "gw", "profile.xml")
    configured = {"file": profile_path, "present": os.path.isfile(profile_path), "params": {}}
    if configured["present"]:
        try:
            tree = ET.parse(profile_path)
            node = tree.getroot().find("root")
            node = node.find("network") if node is not None else None
            for tag, default in LA_PROFILE_PARAMS:
                if node is not None:
                    el = node.find(tag)
                    configured["params"][tag] = (el.text.strip() if el is not None and el.text else None)
                else:
                    configured["params"][tag] = None
        except (OSError, ET.ParseError) as e:
            configured["present"] = False
            configured["error"] = str(e)
    for tag, default in LA_PROFILE_PARAMS:
        configured["params"].setdefault(tag, None)
    # ---- session：topology 多载波会话事实 ----
    topo_path = os.path.join(ET2_BASE, "gw", "topology_updated.xml")
    session = {"return_multicarrier_mode": None, "dynamic_carrier_selection": None,
               "static_carrier_binding": None, "dama_carriers": None, "file": topo_path}
    try:
        tree = ET.parse(topo_path)
        root = tree.getroot()

        def _adv_text(tag):
            node = root.find("root")
            for part in ("advanced_settings", tag):
                node = node.find(part) if node is not None else None
            return node.text.strip() if node is not None and node.text else None
        session["return_multicarrier_mode"] = _adv_text("return_multicarrier_mode")
        session["dynamic_carrier_selection"] = _adv_text("dynamic_carrier_selection")
        session["static_carrier_binding"] = _adv_text("static_carrier_binding")
        n_dama = 0
        for band in root.iter("return_band"):
            for item in band.findall("item"):
                if (item.findtext("type") or "").strip().upper() == "DAMA":
                    n_dama += 1
        session["dama_carriers"] = n_dama
    except (OSError, ET.ParseError) as e:
        session["error"] = str(e)
    # ---- engine：新探针检测 ----
    engine = _detect_la_probes()
    # fix 2026-11-14 DAMA_UI V2.2：GW 探针 CSV 新鲜度（03 文档 §1.2 数据过期优先级）。
    # 引擎已上报但 CSV 过期时 joint_status 为末值不可信 → 状态"数据过期"（仅 joint 配置时）。
    gw_age = None
    try:
        _gp = _gw_csv_path()
        if _gp and os.path.isfile(_gp):
            gw_age = max(0.0, time.time() - os.path.getmtime(_gp))
    except OSError:
        gw_age = None
    engine_stale = bool(engine["available"]) and (gw_age is None or gw_age > SLOT_STALE_S)
    # ---- state：七态推导（未启用/待生效/运行中/降级运行/不可用/数据过期/状态未知） ----
    strat_cfg = (configured["params"].get("carrier_selection_strategy") or "").strip() or "legacy_modcod"
    state = {"configured_strategy": strat_cfg, "state": None, "reason": None,
             "joint_mode_status": None, "status_label": None}
    if strat_cfg != "joint_link_load":
        state["state"] = "未启用"
        state["reason"] = ("配置为 legacy_modcod（或缺省）——传统 MODCOD 自适应；"
                           "联合感知未配置（如需启用，在下方选择 joint_link_load 并保存）")
    else:
        if not engine["available"]:
            state["state"] = "待生效"
            state["reason"] = engine["reason"] or "引擎探针未上报"
        else:
            status = engine["joint_status"]
            state["joint_mode_status"] = int(status) if status is not None else None
            label, why = LA_STATUS_CODES.get(int(status) if status is not None else -99,
                                             ("未知", f"未知状态码 {status}"))
            state["status_label"] = label
            if engine_stale:
                state["state"] = "数据过期"
                state["reason"] = ("GW 探针 CSV 数据过期（更新于 %s 秒前，阈值 %ds）——"
                                   "joint_mode_status 为末值不可信，待数据恢复后自动重判；"
                                   "最后已知状态码 %s（%s）" % (
                                       ("%.1f" % gw_age) if gw_age is not None else "?",
                                       SLOT_STALE_S, status, label))
            else:
                state["state"] = label
                state["reason"] = why
    # ---- 联合感知前置条件清单（02 文档 §六-3：任一未满足不得显示"运行中"） ----
    sm = _session_mode()
    load_panel = _la_load_panel(minutes)
    sym_avail = any((g or {}).get("allocated_sym") is not None
                    for g in ((load_panel or {}).get("groups") or []))
    js = engine.get("joint_status")
    js_int = int(js) if js is not None else None
    strat_val = engine.get("strategy")
    strat_int = int(strat_val) if strat_val is not None else None
    # joint_mode_status=-1 为引擎探针注册先行占位（源码注释："先行占位 -1，首个超帧 tick
    # 策略构造/校验后逐超帧 put"）；legacy 策略下联合校验不执行、保持占位——非位序失败。
    if js_int == 0:
        _map_ok, _map_ev = True, "引擎运行时位序校验通过（joint_mode_status=0）"
    elif js_int == 1:
        _map_ok, _map_ev = False, "引擎位序校验失败（joint_mode_status=1，已回退 Legacy）"
    elif js_int == -1:
        _map_ok, _map_ev = None, "探针占位值 -1（注册时先行写入；legacy 策略或首超帧前联合校验未执行，无法验证）"
    elif js_int is not None:
        _lbl = LA_STATUS_CODES.get(js_int, ("未知", "未知状态码 %s" % js_int))[0]
        _map_ok, _map_ev = False, "引擎上报不可用原因码 %s（%s）" % (js_int, _lbl)
    else:
        _map_ok, _map_ev = None, "引擎未上报 joint_mode_status，无法验证"
    # “引擎真正加载”判据：strategy 探针脱离占位值 -1（引擎已运行并逐超帧写入）。
    if strat_int is None:
        _load_ok, _load_ev = None, "strategy 探针无值，无法判定"
    elif strat_int == -1:
        _load_ok, _load_ev = False, "strategy 探针仍为占位值 -1（引擎未启动或未到首超帧 tick）"
    else:
        _load_ok = True
        _load_ev = ("strategy 探针已脱离占位值（当前 %s = legacy 路径运行）" % strat_int
                    if strat_int == 0 else
                    "strategy 探针已脱离占位值（当前 %s = joint 路径运行）" % strat_int)
    def _chk(item, ok, evidence, unknown=False):
        return {"item": item, "ok": bool(ok) if ok is not None else None,
                "unknown": bool(unknown), "evidence": evidence}
    checklist = [
        _chk("多载波会话开启", sm.get("value") == "multicarrier",
             sm.get("basis") or "会话模式未判定", unknown=sm.get("value") == "unknown"),
        _chk("物理载波数 ≥2", (sm.get("phy_count") or 0) >= 2,
             "表头证据 phy_count=%s" % (sm.get("phy_count"),), unknown=sm.get("phy_count") is None),
        _chk("组↔物理载波唯一映射", _map_ok, _map_ev, unknown=(_map_ok is None)),
        _chk("LoadAwareCarrier 引擎已安装", bool(engine.get("available")),
             engine.get("reason") or "GW CSV 含 carrier_selection 探针列（已安装）"),
        _chk("引擎真正加载生效", _load_ok, _load_ev, unknown=(_load_ok is None)),
        _chk("负载数据可用", sym_avail,
             "v6 ttp_sym_count 按组聚合有值" if sym_avail else
             "v6 符号记账无值（单载波会话不产生逐时隙符号计划）"),
    ]
    return {
        "generated": _now(),
        "range_min": minutes,
        "configured": configured,
        "session": session,
        "engine": engine,
        "state": state,
        "session_mode": sm,
        "gw_csv_age_s": (round(gw_age, 3) if gw_age is not None else None),
        "checklist": checklist,
        "load": load_panel,
        "notes": [
            "三态数据分层呈现（任务书 §2.4）：是否启用多物理载波（session）≠ 载波选择算法（configured）≠ 当前真实生效状态（engine）；禁止互相冒充。",
            "写配置走既有 /api/params/validate → /api/params/write（confirm 门控+自动备份）；本端点只读。",
            "策略为调度层参数：写入后需安装 LoadAwareCarrier 引擎并重启 GW 才实际生效（探针出现即生效）。",
        ],
    }


def _agent_version_gate(action_name):
    """新增/删除网络动作的代理版本门：如实报告，不伪装可执行。"""
    st = plat.agent_status(fresh=True)   # 动作门控：真实探测（fix 2026-11-12 读写分离）
    sc = st.get("selfcheck") or {}
    ver = str(sc.get("version") or "?")
    try:
        ok_ver = tuple(int(x) for x in ver.split(".") if x.isdigit()) >= (1, 4, 0)
    except Exception:
        ok_ver = False
    if not st.get("agent_authorized"):
        return {"status": "unauthorized", "reason": st.get("reason") or "特权代理未授权"}
    if not ok_ver:
        return {"status": "agent_version_low",
                "reason": f"特权代理版本 {ver} < 1.4.0，无 {action_name} 动作——"
                          "需 sudo install -o root -g root -m 0755 collector/agent.sh "
                          "/usr/local/sbin/opensand-platform-agent 后重试（列入批准窗口）"}
    return None


def terminal_registry_view(payload):
    """终端注册表全量视图：活动行 + tombstone + 恢复计划 + 操作审计尾部。"""
    reg = termreg
    view = {
        "generated": _now(),
        "migrated": reg.migrate_legacy(),
        "active": [_row_public(r) for r in reg.rows(include_deleted=False)],
        "tombstones": [_row_public(r) for r in reg.rows() if r["deleted_at"]],
        "recovery": reg.recovery_plan(),
        "notes": [
            "注册表为管理面权威（doc 02）；监控/前端实体集合以目录发现同源动态化。",
            "tombstone 行的 tal_id/MAC 不可被新终端复用；已删除终端不参与恢复计划。",
            "历史实体（st1/st2）首次访问自动入册，身份按 infrastructure 实测值。",
        ],
    }
    try:
        import db as _db
        conn = _db.connect()
        ops = [dict(r) for r in conn.execute(
            "SELECT * FROM terminal_registry_op ORDER BY op_id DESC LIMIT 50")]
        conn.close()
        for o in ops:
            try:
                o["detail"] = json.loads(o["detail"]) if o["detail"] else {}
            except ValueError:
                pass
        view["recent_ops"] = ops
    except Exception:
        view["recent_ops"] = []
    return view


def _row_public(r):
    return {k: r[k] for k in ("terminal_key", "display", "tal_id", "mac_address", "emu_ip",
                              "dev_ip", "tap_ip", "category", "carrier_profile", "phy_binding",
                              "link_profile", "status", "enabled", "pinned", "config_hash",
                              "created_at", "updated_at", "deleted_at", "history_ref")}


def terminal_provision_plan(payload):
    """新增终端预览（只读）：身份分配 + 类别合法性 + 重启影响面（doc 02 §6 步 1-2）。"""
    category = str(payload.get("category", "Standard")) if isinstance(payload, dict) else "Standard"
    tal_id = payload.get("tal_id") if isinstance(payload, dict) else None
    if tal_id is not None:
        try:
            tal_id = int(tal_id)
        except (TypeError, ValueError):
            return {"error": "tal_id 必须是整数"}
    preview = termreg.plan_create(category=category, tal_id=tal_id)
    preview["agent_gate"] = _agent_version_gate("add-st-netns")
    preview["confirm_required"] = True
    preview["notes"] = [
        "预览零写入；确认后 create 执行【无生产影响的全部步骤】（目录+关联 XML+注册表）。",
        "GW/SAT 重启与 launch 属阶段 B 批准窗口（doc 02 §7），清单在 create 返回的 pending_production_ops。",
        "类别合法性在生成前校验：Premium 无返向 DAMA 载波会被拒绝（ST-2 历史失败同因）。",
    ]
    return preview


def terminal_provision_create(payload):
    """执行新增（confirm 门控）。阶段 A 全部步骤；失败自动回滚。"""
    if not isinstance(payload, dict) or payload.get("confirm") is not True:
        return {"error": "需要 confirm=true 才执行（受控操作；请先查看 plan 预览）", "confirm_required": True}
    category = str(payload.get("category", "Standard"))
    tal_id = payload.get("tal_id")
    if tal_id is not None:
        try:
            tal_id = int(tal_id)
        except (TypeError, ValueError):
            return {"error": "tal_id 必须是整数"}
    ok, report = termreg.apply_create(category=category, tal_id=tal_id)
    if ok:
        termreg.migrate_legacy()  # 注册表刷新（含目录兜底同步）
        try:
            monitor_mod.refresh_entity_sets()
        except Exception:
            pass
    report["generated"] = _now()
    report["status"] = "ok" if ok else "failed"
    return report


def terminal_delete_plan(payload):
    key = str(payload.get("key", "")) if isinstance(payload, dict) else ""
    if not key or not termreg.status_of(key):
        return {"error": f"终端 {key} 不在注册表"}
    preview = termreg.plan_delete(key)
    preview["agent_gate"] = _agent_version_gate("del-st-netns")
    preview["confirm_required"] = True
    return preview


def terminal_delete_execute(payload):
    if not isinstance(payload, dict) or payload.get("confirm") is not True:
        return {"error": "需要 confirm=true 才执行（受控操作；请先查看 plan 预览）", "confirm_required": True}
    key = str(payload.get("key", ""))
    ok, report = termreg.apply_delete(key)
    try:
        monitor_mod.refresh_entity_sets()
    except Exception:
        pass
    report["generated"] = _now()
    report["status"] = "ok" if ok else "failed"
    return report


def dama_raw(payload):
    """专家诊断原始数据视图（GET /api/v2/dama/raw，只读，02 文档 §九-5）。

    返回：GW 探针 CSV 表头全列清单/列数/文件路径/尾部龄期/stale 判定、会话模式表头证据、
    时隙探针注册要求、LA 探针检测三态、stale 阈值与采样语义 notes。
    红线：只读，不改采集/调度行为；不返回 CSV 行数据（表头与文件元信息足够诊断列注册问题）。
    """
    path = _gw_csv_path()
    out = {"generated": _now(), "csv": path,
           "exists": bool(path and os.path.isfile(path)),
           "stale_threshold_s": SLOT_STALE_S,
           "sampling": {
               "gw_cadence": "≈1 行/秒（GW 输出周期）",
               "st_cadence": "≈53ms（后端统一 1 秒重采样桶：速率均值/计数求和/状态末值）",
               "sample_semantics": "SAMPLE_LAST=窗口末值；SAMPLE_MAX=1s 桶内最大（时隙取整后分配类）",
               "slot_fidelity": "CSV 每行 = GW 输出周期末的代表超帧（实测 ≈106ms/行，周期内中间超帧不落盘）",
           },
           "notes": [
               "本端点只读；不为诊断目的扫描 CSV 数据行，仅读表头与文件时间戳。",
               "列在场 = 探针已注册；列在场值恒空 ≠ 未注册（01 审计 §口径）。",
               "列不在场 = 引擎版本未含该探针或未安装（如实显示，不猜测）。",
           ]}
    if out["exists"]:
        try:
            size = os.path.getsize(path)
            with open(path, "rb") as f:
                header = f.readline().decode("utf-8", "replace").rstrip("\r\n").split(";")
            out["columns"] = header
            out["column_count"] = len(header)
            out["size_bytes"] = size
            age = max(0.0, time.time() - os.path.getmtime(path))
            out["age_s"] = round(age, 3)
            out["stale"] = age > SLOT_STALE_S
        except OSError as e:
            out["columns"] = None
            out["read_error"] = str(e)
        out["mode"] = _session_mode()
        # 关注列分类（诊断列注册问题用；全部来自真实表头，不做语义猜测）
        if out.get("columns"):
            cols = out["columns"]
            out["columns_of_interest"] = {
                "ttp_slot": [c for c in cols if "ttp_slot" in c or "ttp_sym" in c
                             or "ttp_superframe" in c or "ttp_frame_id" in c or "ttp_plan_kbit" in c],
                "allocation": [c for c in cols if "_allocation." in c][:60],
                "carrier_selection": [c for c in cols if "carrier_selection" in c],
                "capacity_pools": [c for c in cols if "_capacity" in c],
                "session_evidence": [c for c in cols if "rx_from_sat_phy" in c],
            }
        out["slot_required_probes"] = [
            "st{N}_allocation.ttp_superframe (superframe number)",
            "st{N}_allocation.ttp_frame_id (frame id)",
            "st{N}_allocation.ttp_slot_start (slot index)",
            "st{N}_allocation.ttp_slot_count (slot count)",
            "st{N}_allocation.ttp_sym_start (symbol index)",
            "st{N}_allocation.ttp_sym_count (symbol count)",
            "st{N}_allocation.ttp_plan_kbit (kbit)",
            "st{N}_allocation.allocated_phy_carrier_id (phy carrier id)",
        ]
    out["la_probes"] = _detect_la_probes()
    return out


def handle(path, payload):
    # P2.4（2026-11-25）标准仿真场景：清单 + 当前识别 + apply 前置校验（全部只读）
    if path == "/api/v2/scenarios":
        out = scenario_manager.list_scenarios()
        out["current"] = scenario_manager.identify_current()
        return out
    if path == "/api/v2/scenario/validate":
        q = payload or {}
        states = q.get("terminal_states") or []
        return scenario_manager.validate_scenario_apply(str(q.get("id", "")), states)
    if path == "/api/v2/terminals":
        return terminals(payload)
    if path == "/api/v2/events":
        return events(payload)
    if path == "/api/v2/slots":
        return slots(payload)
    if path == "/api/v2/channels":
        return channels(payload)
    if path == "/api/v2/dama/carrier-strategy":
        return carrier_strategy(payload)
    if path == "/api/v2/dama/raw":
        return dama_raw(payload or {})
    # P4-V1 视频链路传输对比（纯新增端点；帧/上传为二进制，不走本 JSON 分发）
    if path == "/api/v2/video/library":
        return video.api_library(payload or {})
    if path == "/api/v2/video/start":
        return video.api_start(payload or {})
    if path == "/api/v2/video/stop":
        return video.api_stop(payload or {})
    if path == "/api/v2/video/status":
        return video.api_status(payload or {})
    # fix 2026-11-09 TerminalLifecycle：终端生命周期端点（GET=视图/预览，POST=执行，doc 02 §10）
    if path == "/api/v2/terminal-registry":
        return terminal_registry_view(payload or {})
    if path == "/api/v2/terminal-provision/plan":
        return terminal_provision_plan(payload or {})
    if path == "/api/v2/terminal-provision/create":
        return terminal_provision_create(payload or {})
    if path == "/api/v2/terminal-delete/plan":
        return terminal_delete_plan(payload or {})
    if path == "/api/v2/terminal-delete/execute":
        return terminal_delete_execute(payload or {})
    return {"error": "unknown v2 endpoint"}