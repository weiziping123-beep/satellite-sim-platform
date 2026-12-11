#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""terminal_registry.py — TerminalLifecycle 注册表 + 流程引擎（doc 02）

唯一写路径：注册表 CRUD / 状态机 / 新增删除事务 / 并发锁 / 审计 / 回滚。
特权操作一律经 platform.call_agent（固定路径 sudo -n，shell=False）。
"""
import os
import json
import re
import threading
import sqlite3
from datetime import datetime
from xml.etree import ElementTree as ET

import db
import config_gen
from config_gen import identity_of

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))          # test-platform
OS_ROOT = os.path.dirname(BASE)                                              # opensand
ET2_BASE = os.environ.get("OPENSAND_ET2", os.path.join(OS_ROOT, "ethernet2"))
ARCHIVE_DIR = os.environ.get("LIFECYCLE_ARCHIVE",
                             os.path.join(BASE, "archive", "terminals"))

# 全局写锁（server 为单进程多线程；doc 02 §5）
_REG_LOCK = threading.RLock()
# key → 进行中操作标记（防重复点击）
_BUSY = {}
_BUSY_MAX_AGE_S = 600


def _now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _op_audit(op, key, detail, outcome, actor="web-v2"):
    try:
        conn = db.connect()
        conn.execute("INSERT INTO terminal_registry_op (ts,op,terminal_key,actor,detail,outcome) "
                     "VALUES (?,?,?,?,?,?)", (_now(), op, key, actor,
                                              json.dumps(detail, ensure_ascii=False)[:20000], outcome))
        conn.commit()
        conn.close()
    except sqlite3.Error:
        pass  # 审计失败不阻断主流程，但流程结果照实返回


def _busy_acquire(key, op):
    """同 key 串行：进行中则拒绝（409 语义）。"""
    with _REG_LOCK:
        cur = _BUSY.get(key)
        if cur:
            age = (datetime.now() - cur["t"]).total_seconds()
            if age < _BUSY_MAX_AGE_S:
                return False, f"终端 {key} 有进行中操作（{cur['op']}，始于 {cur['t'].strftime('%H:%M:%S')}）"
            del _BUSY[key]
        _BUSY[key] = {"op": op, "t": datetime.now()}
        return True, None


def _busy_release(key):
    with _REG_LOCK:
        _BUSY.pop(key, None)


# ==================== 读 API ====================
def rows(include_deleted=True):
    conn = db.connect()
    out = [dict(r) for r in conn.execute(
        "SELECT * FROM terminal_registry" + ("" if include_deleted else " WHERE deleted_at IS NULL") +
        " ORDER BY tal_id")]
    conn.close()
    return out


def active_rows():
    return [r for r in rows() if not r["deleted_at"]]


def _dir_only_sts():
    """目录存在但未入注册表的 ST（历史实体 st1/st2 迁移前兼容）。"""
    reg_keys = {r["terminal_key"] for r in rows()}
    out = []
    for d in sorted(os.listdir(ET2_BASE)):
        if re.fullmatch(r"st\d+", d) and os.path.isdir(os.path.join(ET2_BASE, d)) and d not in reg_keys:
            m = re.match(r"st(\d+)$", d)
            out.append((d, int(m.group(1))))
    return out


def migrate_legacy():
    """st1/st2 等历史目录实体首次自动入册（幂等；身份从 infrastructure 实测读出）。"""
    created = []
    for key, tal in _dir_only_sts():
        ident = identity_of(tal)
        path = os.path.join(ET2_BASE, key, "infrastructure_updated.xml")
        mac = emu = None
        try:
            root = ET.parse(path).getroot()
            for st in root.find("root/entity").findall("entity_st"):
                mac = (st.findtext("mac_address") or "").strip()
                emu = (st.findtext("emu_address") or "").strip()
            for term in root.iter("terminals"):
                for it in term.findall("item"):
                    if (it.findtext("entity_id") or "").strip() == str(tal):
                        mac = (it.findtext("mac_address") or mac or "").strip()
                        emu = (it.findtext("emu_address") or emu or "").strip()
        except (OSError, ET.ParseError):
            pass
        if not create_row(ident, category="Standard", status="离线",
                          note="历史实体自动入册（实测 infrastructure 身份）"):
            continue
        created.append(key)
    return created


def create_row(ident, category="Standard", status="未创建", link_profile="ideal",
               carrier_profile=None, phy_binding=None, note=None):
    key = ident["netns"]
    conn = db.connect()
    try:
        conn.execute(
            "INSERT INTO terminal_registry (terminal_key,display,tal_id,mac_address,emu_ip,dev_ip,tap_ip,"
            "category,carrier_profile,phy_binding,link_profile,status,enabled,pinned,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,0,?,?)",
            (key, ident["display"], ident["tal_id"], ident["mac_address"], ident["emu_ip"],
             ident["dev_ip"], ident["tap_ip"], category, carrier_profile, phy_binding,
             link_profile, status, _now(), _now()))
        conn.commit()
        conn.close()
        _op_audit("register", key, {"identity": ident, "note": note or "注册行创建"}, "ok")
        return True
    except sqlite3.IntegrityError as e:
        conn.close()
        _op_audit("register", key, {"identity": ident, "error": str(e)}, "failed")
        return False
    except sqlite3.Error:
        conn.close()
        return False


def st_entities():
    """动态 ST 实体集合（monitor/v2_api/前端统一数据源）。

    返回 [{key, tal_id, conf_dir, netns, display, mac, emu_ip, dev_ip, tap_ip,
           category, registered, deleted}]——以注册表为权威、目录为兜底。"""
    out = []
    for r in rows(include_deleted=False):
        out.append({
            "key": r["terminal_key"], "tal_id": r["tal_id"],
            "conf_dir": r["terminal_key"], "netns": r["terminal_key"],
            "display": r["display"], "mac": r["mac_address"],
            "emu_ip": r["emu_ip"], "dev_ip": r["dev_ip"], "tap_ip": r["tap_ip"],
            "category": r["category"], "registered": True, "deleted": False,
            "status": r["status"], "enabled": bool(r["enabled"]),
        })
    # 目录兜底（未迁移完成前保证不丢实体）
    known = {e["key"] for e in out}
    for key, tal in _dir_only_sts():
        if key in known:
            continue
        ident = identity_of(tal)
        out.append({**ident, "key": key, "display": f"ST-{tal}", "mac": None,
                     "category": None, "registered": False, "deleted": False,
                     "status": "未入册（目录实体）", "enabled": True})
    return sorted(out, key=lambda e: e["tal_id"])


def status_of(key):
    for r in rows(include_deleted=False):
        if r["terminal_key"] == key:
            return r["status"]
    return None


# ==================== 新增流程（doc 02 §6 8 步） ====================
def plan_create(category="Standard", link_profile="ideal", tal_id=None):
    """步 1-2：身份分配 + 预览（含类别合法性、重启影响面）。只读不写。"""
    preview = {"category": category, "link_profile": link_profile, "steps": [], "restart_required": []}
    errs = []
    # 类别合法性（G5）
    ok, why = config_gen.check_category_legality(ET2_BASE, category)
    if not ok:
        errs.append(f"类别非法: {why}")
    # 身份
    if tal_id is None:
        reg_ids = [r["tal_id"] for r in rows()]          # 含 tombstone（防复用）
        tal_id, err = config_gen.next_tal_id(ET2_BASE, reg_ids)
        if tal_id is None:
            errs.append(err)
        ident = identity_of(tal_id) if tal_id else None
    else:
        ident = identity_of(tal_id)
    if ident:
        errs += config_gen.check_conflicts(ET2_BASE, ident,
                                           extra_tal_ids=[r["tal_id"] for r in rows()],
                                           extra_macs=[r["mac_address"] for r in rows()])
        errs += config_gen.check_conflicts(ET2_BASE, ident,
                                            extra_tal_ids=config_gen.gw_infra_terminal_ids(ET2_BASE))
        preview["identity"] = {k: ident[k] for k in
                               ("tal_id", "netns", "conf_dir", "display", "mac_address", "emu_ip", "dev_ip", "tap_ip")}
        preview["network"] = {
            "netns": ident["netns"],
            "dev_veth": [f"dev_{ident['netns']}", f"dev_lo_{ident['netns']}"],
            "emu_veth": [f"emu_{ident['netns']}", f"emu_lo_{ident['netns']}"],
            "tap": {"iface": "opensand_tap", "ip": ident["tap_ip"], "mac": ident["mac_address"]},
            "routes": [f"192.168.240.0/24 via 192.168.100.100"],
        }
        preview["config_files"] = [f"ethernet2/{ident['conf_dir']}/infrastructure.xml",
                                   f"ethernet2/{ident['conf_dir']}/infrastructure_updated.xml",
                                   f"ethernet2/{ident['conf_dir']}/topology.xml",
                                   f"ethernet2/{ident['conf_dir']}/topology_updated.xml",
                                   f"ethernet2/{ident['conf_dir']}/profile.xml",
                                   f"ethernet2/{ident['conf_dir']}/Makefile"]
        # fix 2026-11-13：重启影响面与关联编辑按目录现有 ST 动态列出（此前写死 ST-1/ST-2，
        # ST-3 上线后预览漏列其重启与 topology 关联）
        _exist_sts = sorted((d for d in os.listdir(ET2_BASE)
                             if re.fullmatch(r"st\d+", d) and os.path.isdir(os.path.join(ET2_BASE, d))
                             and d != ident["conf_dir"]),
                            key=lambda d: int(d[2:]))
        _st_label = " / ".join("ST-" + s[2:] for s in _exist_sts) or "（无既有终端）"
        preview["assoc_edits"] = [
            "ethernet2/gw/infrastructure_updated.xml（entity_st 块 + terminals item）",
            "ethernet2/sat/infrastructure_updated.xml（同上）",
            f"ethernet2/{{gw,sat,{','.join(_exist_sts) if _exist_sts else 'st*'}}}/topology_updated.xml（st_assignment 条目）",
        ]
        preview["restart_required"] = [
            {"entity": "SAT-0", "reason": "spot 拓扑/SARP 需含新终端（启动时读入）", "order": 1},
            {"entity": "GW-6", "reason": "SARP 表/DAMA 组归属需含新终端", "order": 2},
            {"entity": _st_label, "reason": "GW 重启期间会话中断，需各自重启进程重新 logon", "order": 3,
             "optional": False, "note": "页面控制台「逆序停止全部」→「按序启动全部」"},
            {"entity": f"ST-{ident['tal_id']}", "reason": "新终端 launch + logon", "order": 4},
        ]
        preview["agent_actions"] = [f"页面「补建网络」（agent add-st-netns {ident['tal_id']}，需代理 ≥ v1.4.0）",
                                    f"launch st {ident['tal_id']}"]
    preview["errors"] = errs
    preview["ok"] = not errs
    return preview


def apply_create(category="Standard", link_profile="ideal", tal_id=None):
    """步 3-7：配置生成→关联编辑→注册表提交（网络/启动/重启在批准窗口，doc 02 §7）。

    本函数完成【无生产影响的全部步骤】（新目录文件 + GW/SAT XML 关联编辑 + 归档 + 注册表）。
    返回 (ok, report)。GW/SAT 重启与 launch 属阶段 B，不在此执行。"""
    preview = plan_create(category, link_profile, tal_id)
    if not preview["ok"]:
        return False, {"stage": "plan", "errors": preview["errors"]}
    ident = identity_of(preview["identity"]["tal_id"])
    key = ident["netns"]

    got, err = _busy_acquire(key, "create")
    if not got:
        return False, {"stage": "busy", "errors": [err]}
    report = {"identity": preview["identity"], "steps": [], "rollback": []}
    try:
        # 步 3a：ST 目录生成（沙盒内先试写验证，再落生产）
        files, errs = config_gen.generate_st_dir(ET2_BASE, ident["tal_id"], dry_run=True)
        if errs:
            report["steps"].append({"step": "st_dir_dryrun", "status": "failed", "detail": errs})
            _op_audit("create", key, report, "failed")
            return False, report
        report["steps"].append({"step": "st_dir_dryrun", "status": "ok"})
        # 步 3b：关联编辑前归档 GW/SAT/四 topology
        assoc = [os.path.join(ET2_BASE, e, f) for e in ("gw", "sat", "st1", "st2")
                 for f in ("infrastructure_updated.xml", "topology_updated.xml")]
        mapping, arch_dir = config_gen.archive_files(assoc, ARCHIVE_DIR, f"{key}-create")
        report["archive_dir"] = arch_dir
        report["steps"].append({"step": "archive", "status": "ok", "files": len(mapping)})
        # 步 3c：落盘（目录 + 关联编辑）——顺序：先 ST 目录（无人依赖）再 GW/SAT
        files, errs = config_gen.generate_st_dir(ET2_BASE, ident["tal_id"], overwrite=False)
        if errs:
            report["steps"].append({"step": "st_dir", "status": "failed", "detail": errs})
            return _rollback_create(key, ident, mapping, report)
        report["steps"].append({"step": "st_dir", "status": "ok", "dir": files["_dir"]})
        ids = config_gen.read_entity_ids(ET2_BASE)
        for ent in ("gw", "sat"):
            r, e = config_gen.edit_infra_add_terminal(
                os.path.join(ET2_BASE, ent, "infrastructure_updated.xml"), ident)
            if r is False:
                report["steps"].append({"step": f"assoc_{ent}", "status": "failed", "detail": e})
                return _rollback_create(key, ident, mapping, report)
            report["steps"].append({"step": f"assoc_{ent}", "status": "ok" if r is True else "exists"})
        topo_edits = []
        for ent in ("gw", "sat", "st1", "st2", ident["conf_dir"]):
            # 新 st 目录自身的 topology_updated 已含条目（生成时写入）；跳过
            if ent == ident["conf_dir"]:
                continue
            r = config_gen.edit_topology_add_terminal(
                os.path.join(ET2_BASE, ent, "topology_updated.xml"), ident["tal_id"], ids["gw"], category)
            if r is False:
                report["steps"].append({"step": f"topo_{ent}", "status": "failed"})
                return _rollback_create(key, ident, mapping, report)
            topo_edits.append(ent)
            report["steps"].append({"step": f"topo_{ent}", "status": "ok" if r is True else "exists"})
        # 步 3d：校验链
        ok, errs = config_gen.validate_generated(ET2_BASE, ident["tal_id"])
        if not ok:
            report["steps"].append({"step": "validate", "status": "failed", "detail": errs})
            return _rollback_create(key, ident, mapping, report)
        report["steps"].append({"step": "validate", "status": "ok"})
        # 步 7：注册表提交
        if not create_row(ident, category=category, link_profile=link_profile,
                         carrier_profile=f"{category} 组载波（frequency_plan 派生）",
                         note="create 流程自动注册"):
            report["steps"].append({"step": "register", "status": "failed",
                                    "detail": "注册表写入失败（唯一约束冲突？）"})
            return _rollback_create(key, ident, mapping, report)
        _set_status(key, "已配置（待网络准备/待重启生效）")
        chash = config_gen.config_hash_of(ET2_BASE, ident["tal_id"])
        _set_config_hash(key, chash)
        report["steps"].append({"step": "register", "status": "ok", "config_hash": chash})
        # 阶段 B 剩余操作清单（doc 04 §5）
        report["pending_production_ops"] = [
            "若代理 < v1.4.0：sudo install -o root -g root -m 0755 collector/agent.sh /usr/local/sbin/opensand-platform-agent",
            "页面：终端管理页「补建网络」（agent add-st-netns %d；幂等，已存在则跳过）" % ident["tal_id"],
            "页面：控制台「逆序停止全部」→「按序启动全部」（SAT→GW→ST 顺序内置；业务短暂中断，请在无测试任务时执行）",
            "验证（新终端 logon / CSV / 业务）→ 注册表状态推进为在线（人工）",
        ]
        _op_audit("create", key, report, "ok")
        return True, report
    finally:
        _busy_release(key)


def _set_status(key, status):
    conn = db.connect()
    conn.execute("UPDATE terminal_registry SET status=?, updated_at=? WHERE terminal_key=?",
                 (status, _now(), key))
    conn.commit()
    conn.close()


def _set_config_hash(key, chash):
    conn = db.connect()
    conn.execute("UPDATE terminal_registry SET config_hash=?, updated_at=? WHERE terminal_key=?",
                 (chash, _now(), key))
    conn.commit()
    conn.close()


def _rollback_create(key, ident, mapping, report):
    """失败自动回滚（doc 02 §5）：恢复归档 XML → 删新目录 → 删注册行。"""
    rb = []
    try:
        restored = config_gen.restore_files(mapping)
        rb.append({"action": "restore_archived_xml", "files": len(restored), "status": "ok"})
    except OSError as e:
        rb.append({"action": "restore_archived_xml", "status": "failed", "error": str(e)})
    d = os.path.join(ET2_BASE, ident["conf_dir"])
    if os.path.isdir(d):
        import shutil
        try:
            shutil.rmtree(d)
            rb.append({"action": "remove_st_dir", "dir": d, "status": "ok"})
        except OSError as e:
            rb.append({"action": "remove_st_dir", "status": "failed", "error": str(e)})
    conn = db.connect()
    conn.execute("DELETE FROM terminal_registry WHERE terminal_key=?", (key,))
    conn.commit()
    conn.close()
    rb.append({"action": "drop_registry_row", "status": "ok"})
    report["rollback"] = rb
    report["rolled_back"] = all(x.get("status") == "ok" for x in rb)
    _op_audit("create", key, {"report": report, "rollback": rb}, "rolled_back")
    return False, report


# ==================== 删除流程（doc 02 §7 / doc 04 §4） ====================
def plan_delete(key):
    """删除预览：影响范围 + 剩余生产操作 + 历史保留说明。只读。"""
    r = next((x for x in rows(include_deleted=False) if x["terminal_key"] == key), None)
    if not r:
        return {"ok": False, "errors": [f"终端 {key} 不在注册表"]}
    import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
    ents = plat.discover_entities()
    me = next((e for e in ents if e["conf_dir"] == key), {})
    preview = {
        "ok": True, "errors": [],
        "terminal": r,
        "running": bool(me.get("proc")),
        "impact": [
            "停止 ST 进程（agent stop，TERM）",
            "删除 netns/veth×2/tap（页面「清理网络」→ agent del-st-netns，需 ≥ v1.4.0）",
            "归档并移除 ethernet2/%s/ 目录" % key,
            "撤销 GW/SAT infrastructure 条目 + 四实体 topology 条目（先归档）",
            "注册表置 tombstone（历史数据全部保留：CSV/日志/任务记录）",
        ],
        "gw_side_note": ("GW 侧该终端 DAMA 上下文与 CRA 容量占用保留至 GW 重启才释放"
                         "（引擎无运行时 logoff 通道，doc 01 §4.2）；重启 SAT→GW 列入批准窗口"),
        "restart_required": [
            {"entity": "SAT-0", "order": 1}, {"entity": "GW-6", "order": 2},
            {"entity": "ST-1 / ST-2", "order": 3, "note": "GW 重启期间会话中断后需重启"},
        ],
        "history_kept": ["opensandLogs/st/%s_0.csv" % key, "opensandLogs/st/%s.log" % key,
                        "任务记录（test_task 等）", "归档目录 archive/terminals/"],
    }
    return preview


def apply_delete(key, confirm_token=None):
    """执行删除（阶段 A 部分无生产影响；进程停止/网络删除/重启在批准窗口）。

    本函数完成：停进程尝试（若在跑且代理授权）→ 归档 → 撤销 XML 条目 → 目录归档移除
    → tombstone。返回 (ok, report)；失败自动回滚已执行步。"""
    preview = plan_delete(key)
    if not preview["ok"]:
        return False, preview
    r = preview["terminal"]
    tal = r["tal_id"]
    got, err = _busy_acquire(key, "delete")
    if not got:
        return False, {"stage": "busy", "errors": [err]}
    report = {"steps": [], "rollback": []}
    try:
        # 步 1：安全退出（引擎无运行时 logoff，进程停止后如实标注 GW 残留）
        # fix 2026-11-10 阶段B事故双保险：停进程前核验目标进程确属本注册表的部署根
        # （读 /proc/<pid>/cmdline，配置路径必须位于 ET2_BASE 下）——防御 platform
        # 发现根与本模块部署根不一致时（历史沙盒误杀事故）错误停止外部实体。
        import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
        ents = plat.discover_entities()
        me = next((e for e in ents if e["conf_dir"] == key), {})
        if me.get("proc"):
            pid = (me.get("proc") or {}).get("pid")
            belongs = False
            try:
                cmdline = open(f"/proc/{pid}/cmdline", "rb").read().decode("utf-8", "replace")
                belongs = os.path.realpath(ET2_BASE) in cmdline
            except OSError:
                belongs = False
            if not belongs:
                report["steps"].append({"step": "stop_process", "status": "skipped",
                                        "detail": f"检测到同名实体进程（pid {pid}）但配置路径不在本部署根"
                                                  f"{ET2_BASE} 下——跨根保护，跳过停止（隔离守卫）"})
            else:
                ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
                if not ast["agent_authorized"]:
                    report["steps"].append({"step": "stop_process", "status": "blocked",
                                            "detail": "终端在运行且代理未授权——删除中止，需先停进程或授权代理"})
                    _op_audit("delete", key, report, "failed")
                    return False, report
                res = plat.call_agent("stop", "st", str(tal), timeout=60)
                report["steps"].append({"step": "stop_process", "agent": res,
                                        "status": res.get("status") if res.get("status") != "ok" else "ok"})
                if res.get("status") != "ok":
                    report["gw_side_note"] = preview["gw_side_note"]
                    _op_audit("delete", key, report, "failed")
                    return False, report
        else:
            report["steps"].append({"step": "stop_process", "status": "skipped", "detail": "进程未运行"})
        # 步 2：归档关联 XML + 目录
        assoc = [os.path.join(ET2_BASE, e, f) for e in ("gw", "sat", "st1", "st2")
                 for f in ("infrastructure_updated.xml", "topology_updated.xml")]
        mapping, arch_dir = config_gen.archive_files(assoc, ARCHIVE_DIR, f"{key}-delete")
        st_dir = os.path.join(ET2_BASE, key)
        dir_arch = os.path.join(ARCHIVE_DIR, f"{key}-dir-{datetime.now().strftime('%Y%m%d-%H%M%S')}")
        if os.path.isdir(st_dir):
            import shutil
            shutil.copytree(st_dir, dir_arch)
            report["steps"].append({"step": "archive", "status": "ok",
                                    "xml": len(mapping), "dir": dir_arch})
        # 步 3：撤销 XML 条目
        ident = identity_of(tal)
        ids = config_gen.read_entity_ids(ET2_BASE)
        for ent in ("gw", "sat"):
            rr, e2 = config_gen.edit_infra_remove_terminal(
                os.path.join(ET2_BASE, ent, "infrastructure_updated.xml"), tal)
            if rr is False:
                report["steps"].append({"step": f"undo_assoc_{ent}", "status": "failed", "detail": e2})
                return _rollback_delete(key, tal, mapping, dir_arch, report)
            report["steps"].append({"step": f"undo_assoc_{ent}", "status": "ok" if rr is True else "absent"})
        for ent in ("gw", "sat", "st1", "st2"):
            rr = config_gen.edit_topology_remove_terminal(
                os.path.join(ET2_BASE, ent, "topology_updated.xml"), tal)
            if rr is False:
                report["steps"].append({"step": f"undo_topo_{ent}", "status": "failed"})
                return _rollback_delete(key, tal, mapping, dir_arch, report)
            report["steps"].append({"step": f"undo_topo_{ent}", "status": "ok" if rr is True else "absent"})
        # 步 4：目录移除 + tombstone
        import shutil
        if os.path.isdir(st_dir):
            shutil.rmtree(st_dir)
            report["steps"].append({"step": "remove_dir", "status": "ok"})
        conn = db.connect()
        conn.execute("UPDATE terminal_registry SET deleted_at=?, enabled=0, status='已删除', "
                     "history_ref=?, updated_at=? WHERE terminal_key=?",
                     (_now(), dir_arch, _now(), key))
        conn.commit()
        conn.close()
        report["steps"].append({"step": "tombstone", "status": "ok"})
        report["pending_production_ops"] = [
            "页面：已删除行「清理网络」（agent del-st-netns %d；幂等，netns 尚存则执行）" % tal,
            "页面：控制台「逆序停止全部」→「按序启动全部」（释放 GW 侧 DAMA/CRA 占用；业务短暂中断）",
        ]
        report["gw_side_note"] = preview["gw_side_note"]
        _op_audit("delete", key, report, "ok")
        return True, report
    finally:
        _busy_release(key)


def _rollback_delete(key, tal, mapping, dir_arch, report):
    rb = []
    try:
        restored = config_gen.restore_files(mapping)
        rb.append({"action": "restore_archived_xml", "files": len(restored), "status": "ok"})
    except OSError as e:
        rb.append({"action": "restore_archived_xml", "status": "failed", "error": str(e)})
    st_dir = os.path.join(ET2_BASE, key)
    if not os.path.isdir(st_dir) and dir_arch and os.path.isdir(dir_arch):
        import shutil
        try:
            shutil.copytree(dir_arch, st_dir)
            rb.append({"action": "restore_st_dir", "status": "ok"})
        except OSError as e:
            rb.append({"action": "restore_st_dir", "status": "failed", "error": str(e)})
    rb.append({"action": "registry_row_kept", "status": "ok", "note": "行未置 tombstone（删除未提交）"})
    report["rollback"] = rb
    report["rolled_back"] = all(x.get("status") == "ok" for x in rb)
    _op_audit("delete", key, {"report": report, "rollback": rb}, "rolled_back")
    return False, report


# ==================== 重启恢复预览（doc 02 §8） ====================
def recovery_plan():
    """enabled 集合 vs netns 实测 → 恢复计划（只读）。已删除终端不得复活。"""
    import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
    netns = plat.netns_present()
    out = {"registered": [], "missing_netns": [], "deleted_kept_off": [], "next_steps": []}
    for r in active_rows():
        if not r["enabled"]:
            continue
        out["registered"].append({"key": r["terminal_key"], "display": r["display"],
                                  "netns": r["terminal_key"],
                                  "netns_ok": r["terminal_key"] in netns,
                                  "status": r["status"]})
        if r["terminal_key"] not in netns:
            out["missing_netns"].append(r["terminal_key"])
    for r in rows():
        if r["deleted_at"]:
            out["deleted_kept_off"].append({"key": r["terminal_key"], "deleted_at": r["deleted_at"],
                                            "note": "已删除（tombstone），恢复计划不含、不复活"})
    if out["missing_netns"]:
        out["next_steps"].append("agent init-netns（全量重建，动态跟随目录——已删除终端无目录不会复活）")
    out["next_steps"].append("启动顺序 SAT → GW → ST（控制台 start 链）")
    return out
