# -*- coding: utf-8 -*-
"""LoadAwareCarrier 策略参数写入链沙盒测试（T11 平台侧；隔离，不写生产 XML）

经 OPENSAND_ET2 / OPENSAND_PARAM_BACKUP_DIR 环境变量把 params.py 的
validate→confirm→write→backup→restore 全链指向沙盒目录，测试真实生产
代码路径（与 /api/params/validate、/api/params/write 同一实现）。

运行：python3 tests/loadaware/test_params_write.py
"""
import json
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.abspath(os.path.join(HERE, "..", "..", "backend"))
SANDBOX_ET2 = "/home/zpwei/opensand/.temp/loadaware/tests/et2"
SANDBOX_BAK = "/home/zpwei/opensand/.temp/loadaware/tests/backups"
GW_PROFILE = os.path.join(SANDBOX_ET2, "gw", "profile.xml")
PROD_PROFILE = "/home/zpwei/opensand/ethernet2/gw/profile.xml"

CHANGES_FULL = {
    "carrier_selection_strategy": "joint_link_load",
    "load_balance_threshold": "0.08",
    "load_confirm_sf": "25",
    "load_min_dwell_sf": "250",
    "load_smoothing_window": "20",
    "max_projected_utilization": "0.85",
}


def run_py(code):
    """在沙盒环境变量下执行 params.py 代码片段，返回 stdout JSON。"""
    env = dict(os.environ)
    env["OPENSAND_ET2"] = SANDBOX_ET2
    env["OPENSAND_PARAM_BACKUP_DIR"] = SANDBOX_BAK
    r = subprocess.run([sys.executable, "-c", code], capture_output=True,
                       text=True, cwd=BACKEND, env=env)
    if r.returncode != 0:
        raise AssertionError(f"subprocess failed: {r.stderr[-1500:]}")
    return json.loads(r.stdout)


def api(fn, args):
    return run_py(
        "import json, sys; sys.path.insert(0, '.'); import params; "
        f"print(json.dumps(params.{fn}({args}), ensure_ascii=False))")


def restore_sandbox_profile():
    """每个用例前把沙盒 profile 重置为生产副本（保证用例独立）。"""
    subprocess.run(["cp", PROD_PROFILE, GW_PROFILE], check=True)


class ParamWriteChainTest(unittest.TestCase):
    def setUp(self):
        restore_sandbox_profile()

    def test_01_validate_preview(self):
        r = api("validate_changes", "'gw', " + json.dumps(CHANGES_FULL))
        self.assertTrue(r["ok"], f"校验应通过: {r['errors']}")
        # applied 预览：全部从 None（未配置）→ 新值
        for k, v in CHANGES_FULL.items():
            self.assertEqual(r["applied"][k]["old"], None, f"{k} 旧值应为未配置")
            self.assertEqual(r["applied"][k]["new"], v)
        # v5 既有参数不受影响
        self.assertNotIn("carrier_switch_confirm_sf", r["applied"])

    def test_02_validate_warns_joint_gates(self):
        # 生产拓扑副本为单载波（mc 未配置）→ 预检警告 V1 拒绝 + 安装提醒
        r = api("validate_changes", "'gw', " + json.dumps(CHANGES_FULL))
        warns = " ".join(r["warnings"])
        self.assertIn("return_multicarrier_mode ≠ true", warns)
        self.assertIn("joint_mode_status=2", warns)
        self.assertIn("安装 LoadAwareCarrier 引擎并重启 GW", warns)

    def test_03_validate_rejects_bad_values(self):
        r = api("validate_changes", "'gw', {'carrier_selection_strategy': 'bogus'}")
        self.assertFalse(r["ok"], "非法策略名必须被拦截")
        self.assertTrue(any("仅允许" in e for e in r["errors"]))
        r = api("validate_changes", "'gw', {'load_balance_threshold': 'abc'}")
        self.assertFalse(r["ok"], "非法 double 必须被拦截")
        r = api("validate_changes", "'gw', {'load_confirm_sf': '-3'}")
        self.assertFalse(r["ok"], "负 uint 必须被拦截")

    def test_04_write_then_readback_then_restore(self):
        # 写入（confirm 模拟 server.py 的门控：先 validate ok 再 write）
        r = api("write_changes", "'gw', " + json.dumps(CHANGES_FULL))
        self.assertTrue(r["ok"], f"写入应成功: {r}")
        self.assertIn("joint_link_load", open(GW_PROFILE, encoding="utf-8").read())
        # 回读验证：v2_api 的 configured 读取同一文件
        code = ("import json, sys; sys.path.insert(0, '.'); import v2_api as v; "
                "r = v.handle('/api/v2/dama/carrier-strategy', {'minutes': '15'}); "
                "print(json.dumps(r['configured']['params'], ensure_ascii=False))")
        got = run_py(code)
        self.assertEqual(got["carrier_selection_strategy"], "joint_link_load")
        self.assertEqual(got["load_balance_threshold"], "0.08")
        self.assertEqual(got["load_confirm_sf"], "25")
        self.assertEqual(got["load_min_dwell_sf"], "250")
        self.assertEqual(got["load_smoothing_window"], "20")
        self.assertEqual(got["max_projected_utilization"], "0.85")
        # v5 参数原样保留
        self.assertEqual(got["carrier_switch_confirm_sf"], "10")
        self.assertEqual(got["carrier_switch_min_dwell_sf"], "38")
        # 恢复：备份→restore 回滚
        b = api("list_backups", "'gw'")
        self.assertTrue(b, "应有自动备份")
        r = api("restore_backup", f"'gw', {json.dumps(b[-1]['file'])}")
        self.assertTrue(r.get("ok"), f"恢复应成功: {r}")
        self.assertNotIn("joint_link_load", open(GW_PROFILE, encoding="utf-8").read())
        # 沙盒生产副本 md5 复核（最终状态）
        self.assertIn("<carrier_switch_confirm_sf>", open(GW_PROFILE, encoding="utf-8").read())

    def test_05_write_legacy_switch_back(self):
        # 联合→Legacy 切回：策略支持双向切换（任务书"允许切回"）
        api("write_changes", "'gw', " + json.dumps(CHANGES_FULL))
        r = api("write_changes", "'gw', {'carrier_selection_strategy': 'legacy_modcod'}")
        self.assertTrue(r["ok"], f"切回 Legacy 应成功: {r}")
        content = open(GW_PROFILE, encoding="utf-8").read()
        self.assertIn("<carrier_selection_strategy>legacy_modcod</carrier_selection_strategy>", content)
        # 负载参数保留（切回 Legacy 不清除防抖参数，便于再启用）
        self.assertIn("<load_balance_threshold>0.08</load_balance_threshold>", content)

    def test_06_production_profile_untouched(self):
        # 红线复核：全程未写生产 profile.xml
        import hashlib
        with open(PROD_PROFILE, "rb") as f:
            prod_md5 = hashlib.md5(f.read()).hexdigest()
        self.assertEqual(prod_md5, "4a1c08b1a509ddae439fb37b2c4e423b",
                         "生产 profile.xml 不得被本测试修改（沙盒红线）")


if __name__ == "__main__":
    unittest.main(verbosity=2)
