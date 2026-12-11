# -*- coding: utf-8 -*-
"""LoadAwareCarrier 引擎修改静态验证（隔离，不运行实体）

证明本轮修改的形态与红线遵守：
- 部署态基线：生产动态库为 2026-11-09 阶段 B 用户批准合并安装的
  LoadAwareCarrier（与树内构建一致），回滚链（v6/v5.1 .bak）完整可校验；
  TTP 协议文件零改动；Makefile.am 零改动（策略 header-only）；热路径无逐超帧 LOG。
- 形态：策略模式完整接线（注册/注入/惰性构造/校验门/双射/状态机保留）；
  既有降级回退段原样保留；回滚备份完整可校验。

运行：python3 tests/loadaware/test_loadaware_static.py
"""
import os
import re
import subprocess
import unittest

ROOT = "/home/zpwei/opensand"
ENGINE = os.path.join(ROOT, "opensand-core", "src", "dvb")
DAMA = os.path.join(ENGINE, "dama")
CORE = os.path.join(ROOT, "opensand-core")
BACKUP = os.path.join(ROOT, ".temp", "loadaware", "src-backup")
V6_BUILD = os.path.join(ROOT, ".temp", "v6-build", "opensand-core")
PROD_SO = "/usr/local/lib/libopensand_dama.so.0.0.0"
# fix 2026-11-14：备份迁移至 ldconfig 不扫描的子目录（opensand-backup/）。
# 事故根治（doc 05 缺陷 12 复发链）：unattended-upgrade 升级 libc-bin 触发 ldconfig
# 重扫 /usr/local/lib，曾因 .bak 备份文件同 SONAME 导致软链被重建指向旧库（11-12/11-14
# 两次开机即复坏，GW SIGSEGV）；子目录不在 ld.so.conf 扫描范围，永久免疫。
BAK_DIR = "/usr/local/lib/opensand-backup"

BACKUP_MD5 = {
    "DamaCtrl.cpp": "ddc15f1905450a9ed6fac85e7479e03a",
    "DamaCtrl.h": "a68dd918a17f9d1c0c198fdc1bb4eaee",
    "DamaCtrlRcs2.cpp": "2d8d5adf370c848e4d5c66b79a6c6f4f",
    "DamaCtrlRcs2.h": "9fdbeb9d14f55ba6f9ecaa81671b37d8",
    "Makefile.am": "8aae12acd04388678d4fec44ddd81cd2",
    "SpotDownward.cpp": "41e4b574aeeb82d640464023736fcb12",
}


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def md5(p):
    r = subprocess.run(["md5sum", p], capture_output=True, text=True)
    return r.stdout.split()[0]


class LoadAwareStaticTest(unittest.TestCase):
    # ---------- 红线 ----------

    def test_production_lib_installed_baseline(self):
        # 部署态更新（2026-11-09 17:58 阶段 B）：用户批准的合并安装已完成
        #（安装实录与软链修复见 doc 05/08），生产基线由 v6（de56bceb…）
        # 切换为 LoadAwareCarrier 树内构建（e043c4b3…，与源码树构建一致）。
        # 本断言同时兼作回滚验证器：两级 .bak 链必须在位且 md5 可校验
        #（fix 2026-11-14 起备份位于 opensand-backup/ 子目录）。
        self.assertEqual(md5(PROD_SO), "e043c4b3b87ebd03ad52423a257ed60d",
                         "生产动态库应为 LoadAwareCarrier 授权安装后基线")
        # 回滚链：逐级备份在位（v6 → v5.1）
        self.assertEqual(md5(os.path.join(BAK_DIR, "libopensand_dama.so.0.0.0.bak-20261109-175800")),
                         "de56bceb787d935caa71cc472e0a5b99",
                         "v6 回滚备份缺失或不符（应位于 opensand-backup/）")
        self.assertEqual(md5(os.path.join(BAK_DIR, "libopensand_dama.so.0.0.0.bak-20261105-171457")),
                         "bdcd19654f2cce01cd4ad57eaa6a0628",
                         "v5.1 回滚备份缺失或不符（应位于 opensand-backup/）")

    def test_ldconfig_scan_dir_no_backup_elf(self):
        # fix 2026-11-14 新增红线：ldconfig 扫描目录（/usr/local/lib 根）不得存在
        # 同 SONAME 的 .bak ELF 文件——否则 libc-bin 升级触发 ldconfig 重扫时
        # 会把 SONAME 软链重建指向旧库，GW 启动段错误（11-12/11-14 两次事故）。
        # 备份只能放 opensand-backup/ 子目录。
        leftovers = [f for f in os.listdir(os.path.dirname(PROD_SO))
                     if f.startswith("libopensand_dama.so.0.0.0.bak")
                     and os.path.isfile(os.path.join(os.path.dirname(PROD_SO), f))]
        self.assertEqual(leftovers, [],
                         f"/usr/local/lib 根存在 .bak ELF（会被 ldconfig 重扫）：{leftovers}——应移至 opensand-backup/")
        self.assertEqual(os.readlink("/usr/local/lib/libopensand_dama.so.0"),
                         "libopensand_dama.so.0.0.0",
                         "SONAME 软链必须指向当前库")

    def test_ttp_protocol_untouched(self):
        for rel in ("src/dvb/utils/Ttp.h", "src/dvb/utils/Ttp.cpp"):
            self.assertEqual(md5(os.path.join(CORE, rel)),
                            md5(os.path.join(V6_BUILD, rel)),
                            f"{rel} TTP 协议文件不得改动")

    def test_makefile_unchanged(self):
        # 策略实现 header-only：构建系统零改动；生产 Makefile.am 与回滚备份一致
        self.assertEqual(md5(os.path.join(DAMA, "Makefile.am")),
                         md5(os.path.join(BACKUP, "Makefile.am")),
                         "Makefile.am 不得改动（header-only 红线）")

    def test_backup_integrity(self):
        # 回滚备份与记录的 md5 一致（回退可用性）
        for name, expect in BACKUP_MD5.items():
            self.assertEqual(md5(os.path.join(BACKUP, name)), expect,
                             f"回滚备份 {name} md5 不符")

    def test_hot_path_no_per_sf_log(self):
        # 热路径方法不得含 LOG（红线：无高频逐超帧日志；新日志全部事件驱动）
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        for method in ("observeJointLoads", "terminalAllocatedSymLastSf"):
            body = re.search(r"::" + method + r"\([^)]*\)\n\{(.*?)\n\}",
                             src, re.S).group(1)
            self.assertNotIn("LOG(", body,
                             f"{method} 热路径不得含 LOG")

    # ---------- 策略模式接线 ----------

    def test_strategy_files_and_includes(self):
        for name in ("CarrierSelectionStrategy.h", "LegacyModcodCarrierSelection.h",
                     "JointLinkLoadCarrierSelection.h"):
            self.assertTrue(os.path.exists(os.path.join(DAMA, name)),
                            f"策略头文件缺失: {name}")
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        self.assertIn('#include "LegacyModcodCarrierSelection.h"', src)
        self.assertIn('#include "JointLinkLoadCarrierSelection.h"', src)
        h = read(os.path.join(DAMA, "DamaCtrlRcs2.h"))
        self.assertIn('#include "CarrierSelectionStrategy.h"', h)

    def test_probes_registered(self):
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        self.assertEqual(len(re.findall(
            r'registerProbe<int>\(this->output_prefix\s*\+\s*"Carrier selection\.Strategy",\s*"", true, SAMPLE_LAST\)', src)), 1)
        self.assertEqual(len(re.findall(
            r'registerProbe<int>\(this->output_prefix\s*\+\s*"Carrier selection\.Joint mode status",\s*"", true, SAMPLE_LAST\)', src)), 1)
        h = read(os.path.join(DAMA, "DamaCtrlRcs2.h"))
        self.assertIn("probe_selection_strategy", h)
        self.assertIn("probe_joint_status", h)

    def test_update_wave_forms_hook_and_strategy_call(self):
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        # 顶部钩子（惰性构造 + 探针 + 负载观测，位于终端循环前）
        i_func = src.index("bool DamaCtrlRcs2::updateWaveForms()")
        i_loop = src.index("for (auto &&terminal_it: this->terminals)", i_func)
        i_ready = src.index("this->ensureStrategyReady();", i_func)
        i_obs = src.index("this->observeJointLoads();", i_func)
        self.assertLess(i_ready, i_loop, "策略构造须在终端循环前")
        self.assertLess(i_obs, i_loop, "负载观测须在终端循环前")
        # 策略调用 + v5 状态机保留（候选登记/确认/驻留在新块中逐字保留）
        self.assertIn("this->carrier_strategy->evaluate(sel_in)", src)
        for pattern in (r"terminal->setCarrierCandidate\(sel_dec\.candidate_group, 1\)",
                        r"terminal->incCarrierCandidate\(\)",
                        r"carrierCandidateCount\(\) >= sel_dec\.confirm_sf_required",
                        r">= sel_dec\.dwell_sf_required",
                        r"terminal->clearCarrierCandidate\(\);"):
            self.assertRegex(src, pattern, f"状态机契约缺失: {pattern}")
        # 原因码 7/8 已加入观测日志码表
        self.assertIn("7=load-migration-confirmed 8=load-migration-pending", src)

    def test_joint_mapping_gates_and_bijection(self):
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        i = src.index("bool DamaCtrlRcs2::ensureJointMapping()")
        body = src[i:src.index("\n}", i) + 2]
        # 校验门按 02 文档顺序：V1 多载波 → V2 载波数 → 前置 dcs → 前置绑定 → V3/V4/V5
        for token, label in (
                ("V1:not-multicarrier-session", "V1 多载波门"),
                ("V2:phy-carriers-lt-2", "V2 载波数门"),
                ("PRE:dynamic_carrier_selection-off", "前置 dynamic 门"),
                ("PRE:static_carrier_binding-conflict", "前置静态绑定冲突门"),
                ("V3:group/phy id not positional", "V3 位序门"),
                ("V4:fmt set mismatch", "V4 fmt 集合门"),
                ("V5:capacity mismatch", "V5 容量门"),
                ("group_id==phy_id", "G1 位序双射")):
            self.assertIn(token, body, f"校验门缺失: {label}")
        # 单次尝试 + 失败不静默（ERROR + 状态码） + 成功置 group_map_built 抑制旧构建器
        self.assertIn("joint_mapping_attempted", body)
        self.assertIn("joint mode REFUSED", body)
        self.assertIn("this->group_map_built = true;", body)
        # 双射构建公式
        self.assertRegex(body, r"group_to_phy\[static_cast<unsigned int>\(i\)\]")

    def test_old_greedy_builder_suppressed_only_in_joint(self):
        # 既有 fmt 匹配构建器原样保留，仅被 group_map_built 门抑制（Legacy 零变化）
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        self.assertIn("if (this->dynamic_carrier_selection && !this->group_map_built)",
                      src, "旧构建器门控必须原样保留")
        self.assertIn("group_fmts == phy_fmts", src, "旧 fmt 匹配逻辑原样保留")

    def test_downgrade_fallback_intact(self):
        # 既有降级/回退段（reason 2/3/4）与 TTP 扩展字段写入原样保留
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        for token in ("switched to group serving required MODCOD",
                      "fallback, served with closest lower MODCOD",
                      "no feasible carriers group this superframe",
                      "take the closest FMT id (i.e. the bigger value)"):
            self.assertIn(token, src, f"降级回退段缺失: {token}")

    def test_create_terminal_joint_branch(self):
        src = read(os.path.join(DAMA, "DamaCtrlRcs2.cpp"))
        self.assertIn("pickInitialGroup(group_infos)", src, "T3 联合初始落位缺失")
        self.assertIn("(joint load-aware placement, fix LoadAwareCarrier)", src)
        self.assertIn("(round-robin over %zu groups, fix v5)", src, "v5 轮询回退保留")

    def test_dama_ctrl_params(self):
        h = read(os.path.join(DAMA, "DamaCtrl.h"))
        for member in ("carrier_selection_joint{false}", "load_balance_threshold{0.05}",
                       "load_confirm_sf{38}", "load_min_dwell_sf{380}",
                       "load_smoothing_window{38}", "max_projected_utilization{0.90}"):
            self.assertIn(member, h, f"参数成员缺失: {member}")
        self.assertIn('strategy == "joint_link_load"', h)
        self.assertIn("setLoadAwareParams", h)
        # v5 参数成员原样
        self.assertIn("carrier_switch_confirm_sf;", h)
        self.assertIn("carrier_switch_dwell_sf;", h)

    def test_spot_downward_chain(self):
        src = read(os.path.join(ENGINE, "core", "SpotDownward.cpp"))
        for param in ("carrier_selection_strategy", "load_balance_threshold",
                      "load_confirm_sf", "load_min_dwell_sf",
                      "load_smoothing_window", "max_projected_utilization"):
            self.assertIn(f'addParameter("{param}"', src, f"参数注册缺失: {param}")
        # initDama 读取 + 注入（缺省回退 + 非法值回退）
        self.assertIn('getParameter("carrier_selection_strategy")', src)
        self.assertIn("falling back to legacy_modcod", src)
        self.assertIn("setCarrierSelectionStrategy(strategy_name)", src)
        self.assertIn("setLoadAwareParams(load_threshold, load_confirm", src)
        # v5 注入原样
        self.assertIn("setCarrierSwitchPolicy(carrier_confirm_sf, carrier_dwell_sf)", src)

    def test_status_code_table_documented_in_header(self):
        h = read(os.path.join(DAMA, "DamaCtrlRcs2.h"))
        for code_doc in ("-2 策略构造失败", "0 运行中",
                         "1 位序校验失败", "2 非多载波会话",
                         "5 与显式 static_carrier_binding 冲突",
                         "6 需 dynamic_carrier_selection=true"):
            self.assertIn(code_doc, h, f"状态码文档缺失: {code_doc}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
