#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_registry.py — 注册表与流程引擎沙盒测试（TerminalLifecycle T10）

沙盒 ethernet2 + 临时 SQLite + 临时归档目录；平台 agent 调用路径如实跳过
（沙盒内 platform.py 的 call_agent 会走生产安装代理——本测试仅验证无特权依赖的
阶段 A 全链与失败回滚；agent 版本门在 v2_api 层已由 API 测试覆盖）。
用法: python3 tests/lifecycle/test_registry.py
"""
import os
import sys
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
TESTS = os.path.dirname(HERE)
PLATFORM = os.path.dirname(TESTS)
SB_ROOT = os.path.normpath(os.path.join(PLATFORM, "..", ".temp", "lifecycle-sandbox"))
SB = os.path.join(SB_ROOT, "ethernet2")
TMP = os.path.join(SB_ROOT, "runtime")
DB = os.path.join(TMP, "registry-test.db")
ARCH = os.path.join(TMP, "archive")

os.environ["OPENSAND_ET2"] = SB
os.environ["TESTVIZ_DB"] = DB
os.environ["LIFECYCLE_ARCHIVE"] = ARCH

sys.path.insert(0, os.path.join(PLATFORM, "backend"))
import terminal_registry as reg  # noqa: E402
import config_gen  # noqa: E402

# fix 2026-11-10 t8 红线：生产 mtime 快照（模块导入时采集，出口比对——测试零生产写入）
_PROD_ROOT = os.path.normpath(os.path.join(PLATFORM, "..", "ethernet2"))
_PROD_MT = {}
for _root, _dirs, _files in os.walk(_PROD_ROOT):
    for _fn in _files:
        _fp = os.path.join(_root, _fn)
        try:
            _PROD_MT[_fp] = os.path.getmtime(_fp)
        except OSError:
            pass

PASS = 0
FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    PASS += 1 if ok else 0
    FAIL += 0 if ok else 1
    print(f"  [{'通过' if ok else '失败'}] {name}" + (f" — {detail}" if detail else ""))


def fresh():
    """重置沙盒/库/归档（种子拷贝生产 ethernet2；生产零触碰）。

    fix 2026-11-10：剔除生产 stN≥3 目录并在沙盒内撤销生产已有的 st3 关联，
    还原"部署前基线"；同时采集基线 md5（t5 对比基准——生产现已含 st3，
    不可再用生产文件作对照）。"""
    global _SEED_MD5
    for p in (SB, TMP):
        if os.path.isdir(p):
            shutil.rmtree(p)
    os.makedirs(TMP, exist_ok=True)
    os.makedirs(ARCH, exist_ok=True)
    shutil.copytree(os.path.normpath(os.path.join(PLATFORM, "..", "ethernet2")), SB,
                    ignore=shutil.ignore_patterns("st[3-9]", "st[1-9][0-9]"))
    for ent in ("gw", "sat"):
        config_gen.edit_infra_remove_terminal(os.path.join(SB, ent, "infrastructure_updated.xml"), 3)
    for ent in ("gw", "sat", "st1", "st2"):
        config_gen.edit_topology_remove_terminal(os.path.join(SB, ent, "topology_updated.xml"), 3)
    _SEED_MD5 = {}
    for ent in ("gw", "sat"):
        _SEED_MD5[f"{ent}/infrastructure_updated.xml"] = config_gen.file_md5(
            os.path.join(SB, ent, "infrastructure_updated.xml"))
    for ent in ("gw", "sat", "st1", "st2"):
        _SEED_MD5[f"{ent}/topology_updated.xml"] = config_gen.file_md5(
            os.path.join(SB, ent, "topology_updated.xml"))


_SEED_MD5 = {}   # 沙盒基线 md5（fresh 时采集）


def t1_migrate():
    print("== T1 历史实体自动入册 ==")
    created = reg.migrate_legacy()
    check("st1/st2 入册", sorted(created) == ["st1", "st2"], str(created))
    check("幂等（再次迁移为空）", reg.migrate_legacy() == [])
    rows = {r["terminal_key"]: r for r in reg.active_rows()}
    check("st1 身份（tal 1 / MAC 02）", rows["st1"]["tal_id"] == 1 and rows["st1"]["mac_address"] == "00:00:00:00:00:02")
    check("st2 身份（tal 2 / MAC 03）", rows["st2"]["tal_id"] == 2 and rows["st2"]["mac_address"] == "00:00:00:00:00:03")


def t2_plan():
    print("== T2 预览（身份分配 + 类别校验 + 影响面） ==")
    p = reg.plan_create()
    check("分配 tal_id=3", p["ok"] and p["identity"]["tal_id"] == 3, str(p.get("errors")))
    check("MAC 规则 id+1", p["identity"]["mac_address"] == "00:00:00:00:00:04")
    check("重启影响面含 GW/SAT 顺序", [r["entity"] for r in p["restart_required"]][:2] == ["SAT-0", "GW-6"])
    p2 = reg.plan_create(category="Premium")
    check("Premium 预览拒绝", not p2["ok"])


def t3_apply_create():
    print("== T3 新增全链（阶段 A） ==")
    ok, report = reg.apply_create()
    check("create 成功", ok, str(report.get("errors") or report.get("steps", [])[-1:] if not ok else ""))
    check("目录生成", os.path.isdir(os.path.join(SB, "st3")))
    ok_v, verrs = config_gen.validate_generated(SB, 3)
    check("生成后校验链全过", ok_v, "; ".join(verrs))
    rows = {r["terminal_key"]: r for r in reg.active_rows()}
    check("注册表行（tal 3 / 已配置态）", rows.get("st3", {}).get("tal_id") == 3
          and "已配置" in (rows.get("st3", {}).get("status") or ""), str(rows.get("st3", {}).get("status")))
    check("config_hash 落库", bool(rows.get("st3", {}).get("config_hash")))
    check("归档目录创建", os.path.isdir(report.get("archive_dir", "")) if report.get("archive_dir") else False)
    check("pending 生产清单存在", bool(report.get("pending_production_ops")))


def t4_duplicate_and_conflict():
    print("== T4 重复操作与冲突（防重复点击/占用） ==")
    # 显式指定已占用 tal_id=3（目录+注册表双占用）→ 冲突拒绝（自动分配模式下会跳过，语义不同）
    p3 = reg.plan_create(tal_id=3)
    check("指定已占用 tal_id=3 拒绝", not p3["ok"] and any("st3" in str(e) for e in p3["errors"]), str(p3["errors"][:1]))
    # 显式指定占用 tal_id=1 → 冲突
    p1 = reg.plan_create(tal_id=1)
    check("指定已占用 tal_id=1 拒绝", not p1["ok"])


def t5_apply_delete():
    print("== T5 删除全链（阶段 A）+ 回滚安全 ==")
    pv = reg.plan_delete("st3")
    check("删除预览含 GW 残留说明", "GW 侧" in (pv.get("gw_side_note") or ""))
    check("预览含历史保留清单", bool(pv.get("history_kept")))
    ok, report = reg.apply_delete("st3")
    check("delete 成功", ok, str(report.get("steps", [])[-1:]) if not ok else "")
    check("st3 目录已移除", not os.path.isdir(os.path.join(SB, "st3")))
    rows = {r["terminal_key"]: r for r in reg.rows()}
    check("tombstone 行保留", rows.get("st3", {}).get("deleted_at") is not None)
    check("归档目录留存（历史配置可回查）", bool(rows.get("st3", {}).get("history_ref")) and
          os.path.isdir(rows["st3"]["history_ref"]))
    # GW/SAT infrastructure 撤销后与部署前基线一致（fix 2026-11-10：基准=沙盒种子态 md5）
    same = config_gen.file_md5(os.path.join(SB, "gw", "infrastructure_updated.xml")) == _SEED_MD5["gw/infrastructure_updated.xml"]
    check("GW infrastructure 撤销后与基线一致", same)
    # topology 条目撤销（gw/sat/st1/st2 与基线逐文件一致）
    all_same = True
    for ent in ("gw", "sat", "st1", "st2"):
        all_same = all_same and config_gen.file_md5(
            os.path.join(SB, ent, "topology_updated.xml")) == _SEED_MD5[f"{ent}/topology_updated.xml"]
    check("四实体 topology 撤销后与基线一致", all_same)


def t6_tombstone_no_reuse():
    print("== T6 tombstone 不复用 + 恢复计划不复活 ==")
    p = reg.plan_create()
    check("tombstone 后 next 跳过 3（→4）", p["ok"] and p["identity"]["tal_id"] == 4, str(p.get("errors") or p.get("identity")))
    rc = reg.recovery_plan()
    check("恢复计划不含已删除终端", "st3" not in [x["key"] for x in rc.get("registered", [])]
          and any(x["key"] == "st3" for x in rc.get("deleted_kept_off", [])))


def t7_rollback_on_failure():
    print("== T7 失败自动回滚（真实写入后校验失败注入） ==")
    # 场景 A：不存在的终端删除被拒（入口拒绝）
    ok, rep = reg.apply_delete("st9")
    check("不存在的终端删除被拒", not ok)
    # 场景 B：预置目录 + 显式指定 tal_id=4 → 生成阶段拒绝（无写入，无需回滚）
    os.makedirs(os.path.join(SB, "st4"), exist_ok=True)
    ok_a, rep_a = reg.apply_create(tal_id=4)
    check("指定冲突 tal_id 时 create 被拒", not ok_a)
    check("被拒时无任何落盘（st4 目录保持空）", os.listdir(os.path.join(SB, "st4")) == [])
    shutil.rmtree(os.path.join(SB, "st4"))
    # 场景 C：写入后校验失败（注入）→ 全链自动回滚（doc 02 §5）
    import hashlib
    orig = config_gen.validate_generated
    config_gen.validate_generated = lambda et2, tal, **kw: (False, ["注入的校验失败（测试）"])
    try:
        ok_c, rep_c = reg.apply_create()      # 自动分配 tal=4
    finally:
        config_gen.validate_generated = orig
    check("校验失败时 create 失败", not ok_c)
    check("rolled_back 标记为真", rep_c.get("rolled_back") is True)
    rb = rep_c.get("rollback") or []
    check("回滚三步全 ok（XML 恢复/目录删除/注册行删除）",
          [x.get("action") for x in rb] == ["restore_archived_xml", "remove_st_dir", "drop_registry_row"],
          str(rb))
    check("回滚后无 st4 目录", not os.path.isdir(os.path.join(SB, "st4")))
    check("回滚后注册表无 st4 行", not any(r["terminal_key"] == "st4" for r in reg.rows()))
    check("回滚后 GW infrastructure 与基线一致",
          config_gen.file_md5(os.path.join(SB, "gw", "infrastructure_updated.xml")) == _SEED_MD5["gw/infrastructure_updated.xml"])


def t8_no_production_touch():
    print("== 红线：全程零生产触碰（生产 mtime 前后不变）==")
    prod = os.path.normpath(os.path.join(PLATFORM, "..", "ethernet2"))
    # fix 2026-11-10：生产已合法含 st3（阶段B部署产物，且沙盒种子已撤销其关联）——
    # 红线改为“本轮测试未改任何生产文件”（模块导入时快照 vs 当前比对）
    changed = [p for p, t0 in _PROD_MT.items() if os.path.getmtime(p) != t0]
    check("生产全部文件 mtime 未变（零写入）", not changed, str([os.path.basename(p) for p in changed[:3]]))
    check("生产 st3 目录存在且未被测试改动（部署产物）", os.path.isdir(os.path.join(prod, "st3")))


def main():
    fresh()
    for t in (t1_migrate, t2_plan, t3_apply_create, t4_duplicate_and_conflict,
              t5_apply_delete, t6_tombstone_no_reuse, t7_rollback_on_failure,
              t8_no_production_touch):
        t()
    print(f"\n==== registry 沙盒测试: {PASS} 通过 / {FAIL} 失败 ====")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
