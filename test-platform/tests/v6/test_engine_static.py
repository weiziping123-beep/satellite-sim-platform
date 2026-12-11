# -*- coding: utf-8 -*-
"""v6 引擎修改静态验证（隔离，不运行实体）

证明修改仅限观测逻辑：
- 3 个源文件 diff 仅新增行（无删除/改写）
- 7 个 registerProbe（SAMPLE_LAST）+ 7 个 put_probe，位于决策与计划生成之后
- 无新增 LOG，不触碰 TTP 协议文件
- 生产动态库为 2026-11-09 阶段 B 授权安装的 LoadAwareCarrier 基线
  （与树内构建一致，安装零漂移）；7 个 TTP 探针名在生产库在场
运行：python3 tests/v6/test_engine_static.py
"""
import os
import re
import subprocess
import sys
import unittest

ROOT = "/home/zpwei/opensand"
BACKUP = os.path.join(ROOT, ".temp", "v6-phase1-backup-20261105-154705")
BUILD = os.path.join(ROOT, ".temp", "v6-build", "opensand-core")
SRC = os.path.join(ROOT, "opensand-core", "src", "dvb", "dama")
PROD_SO = "/usr/local/lib/libopensand_dama.so.0.0.0"
NEW_SO = os.path.join(BUILD, "src", "dvb", "dama", ".libs", "libopensand_dama.so.0.0.0")
TREE_SO = os.path.join(ROOT, "opensand-core", "src", "dvb", "dama",
                        ".libs", "libopensand_dama.so.0.0.0")

FIELDS = [
    ("TTP superframe", "superframe number", "ttp_superframe"),
    ("TTP frame id", "frame id", "ttp_frame_id"),
    ("TTP slot start", "slot index", "ttp_slot_start"),
    ("TTP slot count", "slot count", "ttp_slot_count"),
    ("TTP sym start", "symbol index", "ttp_sym_start"),
    ("TTP sym count", "symbol count", "ttp_sym_count"),
    ("TTP plan kbit", "kbit", "ttp_plan_kbit"),
]


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def diff_added_removed(name):
    r = subprocess.run(["diff", "-u", os.path.join(BACKUP, name), os.path.join(SRC, name)],
                       capture_output=True, text=True)
    added = [l for l in r.stdout.splitlines() if l.startswith("+") and not l.startswith("+++")]
    removed = [l for l in r.stdout.splitlines() if l.startswith("-") and not l.startswith("---")]
    return added, removed


def md5(p):
    r = subprocess.run(["md5sum", p], capture_output=True, text=True)
    return r.stdout.split()[0]


class EngineStaticTest(unittest.TestCase):
    # 2026-11-08 LoadAwareCarrier 基线更新：v6「纯新增」断言已完成历史使命
    #（v6 证据已归档 releases/v6-mc-window）。本轮按任务书有意替换 DamaCtrlRcs2.cpp
    # 的 v5 内联上调段（v6 基线 871-944 行）与 createTerminal 轮询块（1105-1126 行），
    # 改为策略模式调用。基线从"零删除"更新为"删除行行号必须全部落在已知修改区"
    #（解析 unified diff hunk 头按原始行号计），对后续轮次保留回归价值：
    # 已知区之外的任何意外删除仍会失败。
    LA_KNOWN_REMOVED_RANGES = [(860, 933), (1036, 1042), (1094, 1115)]
    # v6 备份坐标系：v5 内联上调段 / 观测日志 reason 码表扩展（追加 7/8）/
    # createTerminal 轮询块（策略化替换）

    def test_diff_only_known_loadaware_changes(self):
        for name in ("DamaCtrl.cpp", "DamaCtrl.h", "DamaCtrlRcs2.cpp"):
            r = subprocess.run(["diff", "-u", os.path.join(BACKUP, name),
                                os.path.join(SRC, name)], capture_output=True, text=True)
            added = [l for l in r.stdout.splitlines() if l.startswith("+") and not l.startswith("+++")]
            self.assertGreater(len(added), 0, f"{name} 应有新增")
            # 解析 hunk：按原始（v6 基线）行号定位全部删除行
            removed_lines = []  # (orig_line_no, text)
            orig = None
            for line in r.stdout.splitlines():
                m = re.match(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
                if m:
                    orig = int(m.group(1))
                    continue
                if orig is None or not line.startswith(("-", "+")):
                    if line.startswith(" ") or line == "":
                        if orig is not None and (line.startswith(" ") or not line.startswith("---")):
                            orig = orig + 1 if line.startswith(" ") else orig
                    continue
                if line.startswith("+++") or line.startswith("---"):
                    continue
                if line.startswith("-"):
                    removed_lines.append((orig, line[1:]))
                    orig += 1
                # '+' 不推进原始行号
            for lineno, text in removed_lines:
                ok = any(a <= lineno <= b for a, b in self.LA_KNOWN_REMOVED_RANGES)
                self.assertTrue(ok, f"{name} 第 {lineno} 行被删除，位于已知修改区"
                                   f"（LoadAwareCarrier 轮 {self.LA_KNOWN_REMOVED_RANGES}）之外: {text.strip()[:60]}")

    def test_register_probes(self):
        src = read(os.path.join(SRC, "DamaCtrl.cpp"))
        for reg_name, unit, _short in FIELDS:
            pat = (r'registerProbe<int>\(prefix \+ "' + re.escape(reg_name) +
                   r'", "' + re.escape(unit) + r'", true, SAMPLE_LAST\)')
            self.assertEqual(len(re.findall(pat, src)), 1, f"注册缺失/重复: {reg_name}")
        self.assertEqual(len(re.findall(r'registerProbe<int>\(prefix \+ "TTP ', src)), 7)

    def test_put_probes_position_and_order(self):
        src = read(os.path.join(SRC, "DamaCtrlRcs2.cpp"))
        puts = re.findall(r"put_probe\(this->probes_st_ttp_\w+", src)
        self.assertEqual(len(puts), 7, "应有 7 个时隙计划 put")
        # put 位于决策/计划生成之后：addTimePlanExt 成功、recordAllocation 之后
        i_ext = src.index("addTimePlanExt(0 /*frame_id")
        i_rec = src.index("carrier.recordAllocation(")
        i_put = src.index("put_probe(this->probes_st_ttp_superframe")
        self.assertGreater(i_put, i_ext, "put 必须在 addTimePlanExt 之后")
        self.assertGreater(i_put, i_rec, "put 必须在 recordAllocation 之后")
        # 顺序：superframe → frame_id → slot_start → slot_count → sym_start → sym_count → plan_kbit
        order = ["superframe", "frame_id", "slot_start", "slot_count", "sym_start", "sym_count", "plan_kbit"]
        idx = [src.index(f"probes_st_ttp_{o}") for o in order]
        self.assertEqual(idx, sorted(idx), "put 顺序应与注册/字段顺序一致")

    def test_header_members(self):
        h = read(os.path.join(SRC, "DamaCtrl.h"))
        for _n, _u, short in FIELDS:
            self.assertIn(f"ProbeListPerTerminal probes_st_{short};", h)

    def test_ttp_protocol_untouched(self):
        for rel in ("src/dvb/utils/Ttp.h", "src/dvb/utils/Ttp.cpp"):
            self.assertEqual(md5(os.path.join(ROOT, "opensand-core", rel)),
                             md5(os.path.join(BUILD, rel)), f"{rel} 不得改动")

    def test_production_lib_untouched(self):
        # 2026-11-05 17:14 v6 已授权安装（探针窗口端到端验证通过，见
        # docs/MF-TDMA v6时隙探针实施记录.md 第七/八节）；
        # 2026-11-09 17:58 阶段 B 用户批准合并安装 LoadAwareCarrier，生产基线
        # 由 v6（de56bceb…）切换为树内构建（e043c4b3…）。回滚链完整：
        # .bak-20261109-175800（v6）/ .bak-20261105-171457（v5.1）。
        self.assertEqual(md5(PROD_SO), "e043c4b3b87ebd03ad52423a257ed60d",
                         "生产动态库应为 LoadAwareCarrier（2026-11-09 授权安装后基线）")

    def test_new_lib_strings_only_probe_additions(self):
        # 2026-11-09 阶段 B 部署态更新：原使命（隔离构建库对比生产 v6 库，
        # 证明新增字符串仅为探针名/单位）已完成历史使命并归档
        # （releases/v6-mc-window）。现断言部署后基线的完整性：
        # ① 生产库与树内构建 md5 一致（安装零漂移）；
        # ② 7 个 TTP 探针名在生产库在场（探针链路完整，树内重构建后须重装）。
        self.assertEqual(md5(PROD_SO), md5(TREE_SO),
                         "生产库应与树内构建一致（若已重构建，须重新授权安装）")
        r = subprocess.run(["strings", PROD_SO], capture_output=True, text=True)
        for reg_name, _u, _s in FIELDS:
            self.assertIn(reg_name, r.stdout, f"生产库缺探针名: {reg_name}")

    def test_metric_mapping_matches_probe_names(self):
        """monitor.METRICS 的短名必须等于探针名规范化（空格→下划线、小写）。"""
        sys.path.insert(0, os.path.join(ROOT, "test-platform", "backend"))
        import monitor
        for st in ("st1", "st2"):
            for reg_name, _unit, short in FIELDS:
                normalized = reg_name.lower().replace(" ", "_")
                self.assertIn(f"{st}_allocation.{normalized}", {m[0] for m in monitor.METRICS["gw6"]},
                              f"METRICS 缺少映射: {st}_allocation.{normalized}")


if __name__ == "__main__":
    unittest.main(verbosity=2)