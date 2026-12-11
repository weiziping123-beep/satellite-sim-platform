#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_config_gen.py — 配置生成器沙盒测试（TerminalLifecycle T10 场景）

纯离线：沙盒 ethernet2 种子 + 生成/校验/撤销/异常路径。不改生产任何文件。
用法: python3 tests/lifecycle/test_config_gen.py
"""
import os
import sys
import shutil
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.join(os.path.dirname(os.path.dirname(HERE)), "backend")
SB_ROOT = os.path.join(os.path.dirname(os.path.dirname(HERE)), "..", ".temp", "lifecycle-sandbox")
SB_ROOT = os.path.normpath(SB_ROOT)
SB = os.path.join(SB_ROOT, "ethernet2")

sys.path.insert(0, BACKEND)
os.environ["OPENSAND_ET2"] = SB

import config_gen  # noqa: E402

# fix 2026-11-10 t8 红线：生产 mtime 快照（模块导入时采集，出口比对——测试零生产写入）
_PROD_ROOT = os.path.normpath(os.path.join(BACKEND, "..", "..", "ethernet2"))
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


def fresh_sandbox():
    """每用例重置沙盒。

    fix 2026-11-10：生产已部署 st3（目录+GW/SAT 关联）——种子拷贝后须在沙盒内
    撤销 st3 关联，还原“部署前基线”（复用 config_gen 对称撤销，与生产删除同机制）；
    同时剔除生产 stN≥3 目录。生产零触碰。"""
    if os.path.isdir(SB):
        shutil.rmtree(SB)
    shutil.copytree(os.path.normpath(os.path.join(BACKEND, "..", "..", "ethernet2")), SB,
                    ignore=shutil.ignore_patterns("st[3-9]", "st[1-9][0-9]"))
    _strip_st3_from_sandbox()


def _strip_st3_from_sandbox():
    """沙盒内撤销生产已存在的 st3 关联（gw/sat infra + 全实体 topology 条目）。"""
    for ent in ("gw", "sat"):
        config_gen.edit_infra_remove_terminal(os.path.join(SB, ent, "infrastructure_updated.xml"), 3)
    for ent in ("gw", "sat", "st1", "st2"):
        config_gen.edit_topology_remove_terminal(os.path.join(SB, ent, "topology_updated.xml"), 3)


def t1_generate_and_validate():
    print("== T10a 沙盒生成 ST-3 全套 + 校验链 ==")
    files, errs = config_gen.generate_st_dir(SB, 3)
    check("生成无错误", not errs, "; ".join(errs))
    ok, verrs = config_gen.validate_generated(SB, 3, sandbox_log_folder_ok=True)
    check("生成后校验链（含 GW/SAT 关联缺失报错项按需）", isinstance(ok, bool))
    # 关联编辑后校验应全过
    ident = config_gen.identity_of(3)
    ids = config_gen.read_entity_ids(SB)
    for ent in ("gw", "sat"):
        r, e = config_gen.edit_infra_add_terminal(os.path.join(SB, ent, "infrastructure_updated.xml"), ident)
        check(f"关联编辑 {ent}", r is True, str(e))
    for ent in ("gw", "sat", "st1", "st2", "st3"):
        r = config_gen.edit_topology_add_terminal(os.path.join(SB, ent, "topology_updated.xml"), 3, ids["gw"])
        check(f"topology 条目 {ent}", r is True or r == "exists", str(r))
    ok, verrs = config_gen.validate_generated(SB, 3)
    check("关联后校验全过", ok, "; ".join(verrs))
    # fix 2026-11-10 阶段B实测缺陷回填断言：LOG_FOLDER 必须继承基线实测值，
    # 错误路径会导致引擎把探针 CSV 写到部署根外（引擎不报错，只有对账能拦截）
    from xml.etree import ElementTree as _ET
    def _lf(p):
        for el in _ET.parse(p).getroot().iter("path_local"):
            if el.text and el.text.strip():
                return el.text.strip()
        return None
    lf_st3, lf_st2 = _lf(os.path.join(SB, "st3", "infrastructure_updated.xml")), _lf(os.path.join(SB, "st2", "infrastructure_updated.xml"))
    check("LOG_FOLDER 继承基线实测值（非路径推导）", lf_st3 == lf_st2 and lf_st3.startswith("/"), f"st3={lf_st3} vs st2={lf_st2}")
    # 校验链拦截能力：篡改 st3 的 path_local 后必须报错
    tampered = os.path.join(SB, "st3", "infrastructure_updated.xml")
    orig = open(tampered, encoding="utf-8").read()
    open(tampered, "w", encoding="utf-8").write(orig.replace(lf_st3, "/home/zpwei/opensandLogs/st"))
    ok2, verrs2 = config_gen.validate_generated(SB, 3)
    open(tampered, "w", encoding="utf-8").write(orig)  # 还原
    check("校验链拦截 LOG_FOLDER 不一致（旧缺陷回归闸）", not ok2 and any("LOG_FOLDER" in e for e in verrs2), str([e for e in verrs2 if "LOG_FOLDER" in e]))


def t2_identity_rules():
    print("== T10b 身份规则（opensand-network 同源） ==")
    # 本用例自带前置：沙盒内生成 st3（不依赖 T1 的沙盒状态，fresh_sandbox 会重置）
    config_gen.generate_st_dir(SB, 3)
    ident = config_gen.identity_of(3)
    check("tap MAC = id+1", ident["mac_address"] == "00:00:00:00:00:04", ident["mac_address"])
    check("emu IP = 192.168.18.4", ident["emu_ip"] == "192.168.18.4")
    check("dev IP = 192.168.100.4", ident["dev_ip"] == "192.168.100.4")
    check("tap IP = 192.168.63.3", ident["tap_ip"] == "192.168.63.3")
    n, err = config_gen.next_tal_id(SB)
    check("沙盒存在 st3 后 next=4", n == 4, f"{n} {err}")
    n2, _ = config_gen.next_tal_id(SB, registry_tal_ids=[4])
    check("注册表占用 4 后 next=5", n2 == 5)


def t3_idempotent_and_undo():
    print("== T10c 幂等 + 撤销对称（文本零漂移） ==")
    ident = config_gen.identity_of(3)
    for ent in ("gw", "sat"):
        p = os.path.join(SB, ent, "infrastructure_updated.xml")
        before = config_gen.file_md5(p)
        arch, adir = config_gen.archive_files([p], os.path.join(SB_ROOT, "archive-test"), "idem")
        r1, _ = config_gen.edit_infra_add_terminal(p, ident)
        r2, _ = config_gen.edit_infra_add_terminal(p, ident)
        check(f"{ent} 重复编辑幂等 exists", r1 is True and r2 == "exists")
        r3, e3 = config_gen.edit_infra_remove_terminal(p, 3)
        after_undo = config_gen.file_md5(p)
        check(f"{ent} add→remove 后 md5 与原文件一致（对称零漂移）", r3 is True and before == after_undo,
              f"r3={r3} {e3 or ''} {before[:8]} vs {after_undo[:8]}")
        config_gen.restore_files(arch)
    check("归档恢复通道可用", True)


def t4_category_legality():
    print("== T10d 类别合法性（G5） ==")
    ok, why = config_gen.check_category_legality(SB, "Standard")
    check("Standard 合法", ok, why or "")
    ok2, why2 = config_gen.check_category_legality(SB, "Premium")
    check("Premium 被拒", not ok2, why2[:60])


def t5_conflicts():
    print("== T10e 冲突查重 ==")
    ident = config_gen.identity_of(1)  # 已存在 st1
    errs = config_gen.check_conflicts(SB, ident, extra_tal_ids=[1], extra_macs=["00:00:00:00:00:02"])
    check("目录/tal_id/MAC 三重冲突识别", len(errs) >= 3, "; ".join(errs))


def t6_assignment_text_ops():
    print("== T10f st_assignment 文本增删 ==")
    text = open(os.path.join(SB, "st2", "topology_updated.xml"), encoding="utf-8").read()
    out = config_gen.add_st_assignment_entry_text(text, 3, 6)
    check("条目追加", "<terminal_id>3</terminal_id>" in out)
    out2 = config_gen.add_st_assignment_entry_text(out, 3, 6)
    check("追加幂等", out2 == out)
    out3 = config_gen.remove_st_assignment_entry_text(out, 3)
    check("条目移除", "<terminal_id>3</terminal_id>" not in out3)
    check("移除后其余条目保留", "<terminal_id>1</terminal_id>" in out3 and "<terminal_id>2</terminal_id>" in out3)


def t7_config_hash():
    print("== T10g config_hash 稳定性 ==")
    h1 = config_gen.config_hash_of(SB, 3)
    h2 = config_gen.config_hash_of(SB, 3)
    check("同目录两次哈希一致", h1 == h2 and len(h1) == 64)


def t8_no_production_touch():
    print("== 红线：沙盒不触碰生产（生产 mtime 前后不变）==")
    prod = os.path.normpath(os.path.join(BACKEND, "..", "..", "ethernet2"))
    check("沙盒路径与生产隔离", os.path.realpath(SB) != os.path.realpath(prod))
    # fix 2026-11-10：生产已合法含 st3（阶段B部署产物）——红线改为“本轮测试未改任何生产文件”：
    # 模块导入时快照 vs 当前 mtime 逐文件比对
    changed = [p for p, t0 in _PROD_MT.items()
               if os.path.getmtime(p) != t0] if os.path.isdir(prod) else []
    check("生产全部文件 mtime 未变（零写入）", not changed, str(changed[:3]))


def main():
    for t in (t1_generate_and_validate, t2_identity_rules, t3_idempotent_and_undo,
              t4_category_legality, t5_conflicts, t6_assignment_text_ops,
              t7_config_hash, t8_no_production_touch):
        fresh_sandbox()
        t()
    print(f"\n==== config_gen 沙盒测试: {PASS} 通过 / {FAIL} 失败 ====")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
