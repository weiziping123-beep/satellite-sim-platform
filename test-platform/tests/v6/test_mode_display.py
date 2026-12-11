# -*- coding: utf-8 -*-
"""模式显示口径单元测试（fix 2026-11-06，双载波窗口后续修正）

背景：v2.js/v2_api.py 此前有 4 处硬编码"单载波模式"文案，多载波会话下口径错误。
本测试锁定新口径：
  - GW 会话模式仅由 CSV 表头结构派生（rx_from_sat_phy 列注册受引擎
    return_multicarrier_mode 门控；ttp 列为 v6 常驻），绝不看探针值——
    单/多载波下探针值语义不同（空值与 0 含义迥异）；
  - 新鲜度由 CSV mtime age（阈值 2.0s）派生，与模式正交；
  - 显示四态：单载波 / 多载波 / 模式未知 / 状态数据过期。

覆盖对象：v2_api._session_mode / _mode_reason / _phy_note、
slots().mode（state1/2/3 各注入）、_terminal_rows() 的 phy_carrier
透传（switch_count/capacity_exhausted/note）。
多载波表头用例使用 releases/v6-mc-window 双载波真实会话归档 CSV 表头。
运行：python3 tests/v6/test_mode_display.py
"""
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from unittest import mock

BASE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND = os.path.join(BASE, "backend")
sys.path.insert(0, BACKEND)

import monitor  # noqa: E402
import v2_api   # noqa: E402

MC_ARCHIVE = os.path.join(BACKEND, "..", "releases", "v6-mc-window", "evidence",
                          "gw6_0-mc-session.csv")

SLOT_FIELDS = ["ttp_superframe", "ttp_frame_id", "ttp_slot_start", "ttp_slot_count",
               "ttp_sym_start", "ttp_sym_count", "ttp_plan_kbit"]
UNIT = {"ttp_superframe": "superframe number", "ttp_frame_id": "frame id",
        "ttp_slot_start": "slot index", "ttp_slot_count": "slot count",
        "ttp_sym_start": "symbol index", "ttp_sym_count": "symbol count",
        "ttp_plan_kbit": "kbit"}


def ts_now(offset_s=0.0):
    return (datetime.now() - timedelta(seconds=offset_s)).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def _cols(st, with_ttp=True):
    cols = []
    if with_ttp:
        for f in SLOT_FIELDS:
            cols.append((f"spot_6.gw.{st}_allocation.{f} ({UNIT[f]})", f))
    cols.append((f"spot_6.gw.{st}_allocation.allocated_phy_carrier_id (phy carrier id)", "phy"))
    cols.append((f"spot_6.gw.{st}_allocation.cra_allocation (Kbits/s)", "cra"))
    return cols


def make_header(with_ttp=True, with_phy_probe=False):
    """单载波 v6 表头（缺 rx_from_sat_phy）/ 多载波表头（含)/ v5.1 表头（二者皆无）。"""
    cols = ["Date"]
    cols.append("spot_6.gw.global.st_number (terminals)")
    for st in ("st1", "st2"):
        cols += [c for c, _ in _cols(st, with_ttp=with_ttp)]
    if with_phy_probe:
        cols.append("spot_6.gw.service_bytes.rx_from_sat_phy0 (Bytes)")
        cols.append("spot_6.gw.service_bytes.rx_from_sat_phy1 (Bytes)")
    return cols


def write_fixture(path, with_ttp=True, with_phy_probe=False, rows=None):
    header = make_header(with_ttp, with_phy_probe)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(";".join(header) + "\n")
        for r in rows or []:
            f.write(";".join([str(x) for x in r]) + "\n")
    return header


class ModeDisplayTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="v6mode-")
        self._orig_gw6 = monitor.LIVE_CSV["gw6"]
        self._orig_st1 = monitor.LIVE_CSV.get("st1")
        self._orig_st2 = monitor.LIVE_CSV.get("st2")

    def tearDown(self):
        monitor.LIVE_CSV["gw6"] = self._orig_gw6
        if self._orig_st1: monitor.LIVE_CSV["st1"] = self._orig_st1
        if self._orig_st2: monitor.LIVE_CSV["st2"] = self._orig_st2
        for f in os.listdir(self.tmp):
            os.unlink(os.path.join(self.tmp, f))
        os.rmdir(self.tmp)

    def use(self, name, copy_from=None):
        p = os.path.join(self.tmp, name)
        monitor.LIVE_CSV["gw6"] = p
        if copy_from:
            # 只取归档文件表头（真实多载波会话结构），保持每用例独立
            with open(copy_from, encoding="utf-8", errors="replace") as f:
                header_line = f.readline()
            with open(p, "w", encoding="utf-8", newline="") as f:
                f.write(header_line)
                f.write(";".join([""] * (header_line.count(";") + 1)) + "\n")
        return p

    # ================= _session_mode 四态 =================
    def test_mode_single_fresh(self):
        """单载波：v6 表头（有 ttp 列、无 rx_from_sat_phy），mtime 新鲜。"""
        p = self.use("single.csv")
        write_fixture(p, rows=[[ts_now(1), 2, "", "", "", "", "", "", "", "", 0, 1, 536, ""],
                                [ts_now(0), 2, "", "", "", "", "", "", "", "", 0, 1, 536, ""]])
        os.utime(p, (time.time(), time.time()))
        m = v2_api._session_mode()
        self.assertEqual(m["value"], "single")
        self.assertEqual(m["freshness"], "fresh")
        self.assertLess(m["age_s"], 2.0)

    def test_mode_multicarrier_real_archive_header(self):
        """多载波：使用双载波真实归档 CSV 表头（165 列，含 rx_from_sat_phy0/1）。"""
        if not os.path.isfile(MC_ARCHIVE):
            self.skipTest("多载波归档 CSV 不存在")
        p = self.use("mc.csv", copy_from=MC_ARCHIVE)
        with open(p, encoding="utf-8") as f:
            header = f.readline()
        self.assertIn("rx_from_sat_phy0", header)
        os.utime(p, (time.time(), time.time()))
        m = v2_api._session_mode()
        self.assertEqual(m["value"], "multicarrier")
        self.assertEqual(m["freshness"], "fresh")

    def test_mode_stale(self):
        """状态数据过期：单载波表头但 mtime 旧；模式值仍按表头判定（正交设计）。"""
        p = self.use("stale.csv")
        write_fixture(p, rows=[[ts_now(0), 2]])
        old = time.time() - 30
        os.utime(p, (old, old))
        m = v2_api._session_mode()
        self.assertEqual(m["value"], "single")          # 表头证据不随过期消失
        self.assertEqual(m["freshness"], "stale")
        self.assertGreater(m["age_s"], 20)
        reason = v2_api._mode_reason(m)
        self.assertIn("状态数据过期", reason)
        self.assertIn("暂不可信", reason)

    def test_mode_unknown_v51_and_missing(self):
        """未知：v5.1 表头（无 ttp 无 phy 列）；CSV 缺失。"""
        p = self.use("v51.csv")
        write_fixture(p, with_ttp=False, rows=[[ts_now(1), 2, 500, 100, 0, 0]])
        os.utime(p, (time.time(), time.time()))
        m = v2_api._session_mode()
        self.assertEqual(m["value"], "unknown")
        self.assertIn("v5.1", m["basis"])
        # 缺失
        monitor.LIVE_CSV["gw6"] = os.path.join(self.tmp, "none.csv")
        m2 = v2_api._session_mode()
        self.assertEqual(m2["value"], "unknown")
        self.assertIn("不存在", m2["basis"])

    # ================= 探针值不参与判定（防回归锁） =================
    def test_probe_values_do_not_affect_mode(self):
        """allocated_phy 有/无值、ttp 有/无值行数据，均不改模式判定（只看表头）。"""
        p = self.use("values.csv")
        # 行 1：单载波表头但数据行 allocated_phy/ttp 全有值 → 仍 single
        write_fixture(p, rows=[[ts_now(1), 2, 33001, 0, 0, 14, 0, 7504, 14, 0, 536, 536]])
        os.utime(p, (time.time(), time.time()))
        self.assertEqual(v2_api._session_mode()["value"], "single")

    def test_probe_values_multicarrier_empty_values(self):
        """多载波表头、数据行全空 → 仍 multicarrier（值不参与）。"""
        if not os.path.isfile(MC_ARCHIVE):
            self.skipTest("多载波归档 CSV 不存在")
        p = self.use("mc_empty.csv", copy_from=MC_ARCHIVE)
        with open(p, "a", encoding="utf-8") as f:  # 已有空行
            pass
        os.utime(p, (time.time(), time.time()))
        self.assertEqual(v2_api._session_mode()["value"], "multicarrier")

    # ================= slots() 注入与文案 =================
    def test_slots_state2_single_reason(self):
        p = self.use("s2.csv")
        write_fixture(p, rows=[[ts_now(2), 2], [ts_now(1), 2]])
        os.utime(p, (time.time(), time.time()))
        r = v2_api.slots({})
        self.assertEqual(r["state"], 2)
        self.assertEqual(r["mode"]["value"], "single")
        self.assertIn("单载波会话", r["reason"])
        self.assertIn("buildTtpMulticarrier", r["reason"])

    def test_slots_state2_stale_reason(self):
        p = self.use("s2old.csv")
        write_fixture(p, rows=[[ts_now(2), 2]])
        old = time.time() - 30
        os.utime(p, (old, old))
        r = v2_api.slots({})
        self.assertEqual(r["state"], 2)
        self.assertEqual(r["mode"]["freshness"], "stale")
        self.assertIn("状态数据过期", r["reason"])

    def test_slots_state3_mode_multicarrier(self):
        """多载波表头 + 有计划行 → state3 且 mode=multicarrier（归档真实表头）。"""
        if not os.path.isfile(MC_ARCHIVE):
            self.skipTest("多载波归档 CSV 不存在")
        p = self.use("s3.csv", copy_from=MC_ARCHIVE)
        with open(p, encoding="utf-8") as f:
            header = f.readline().rstrip("\r\n").split(";")
        # 造计划行：按列名精确定位（归档表头为字母序，不可用偏移）。
        # 真实双载波窗口值：ST1 slot0..14@phy0；ST2 slot0..3@phy1
        row = [""] * len(header)
        row[0] = ts_now(1)

        def put(st, sf, slot_start, slot_count, sym_start, sym_count, kbit, phy):
            vals = {"ttp_superframe": sf, "ttp_frame_id": 0, "ttp_slot_start": slot_start,
                    "ttp_slot_count": slot_count, "ttp_sym_start": sym_start,
                    "ttp_sym_count": sym_count, "ttp_plan_kbit": kbit,
                    "allocated_phy_carrier_id": phy}
            for k, v in vals.items():
                i = next((i for i, h in enumerate(header) if f"{st}_allocation.{k}" in h), None)
                if i is not None:
                    row[i] = v
        put("st1", 32546, 0, 14, 0, 7504, 14, 0)
        put("st2", 32546, 0, 3, 0, 1608, 4, 1)
        with open(p, "a", encoding="utf-8", newline="") as f:
            f.write(";".join([str(x) for x in row]) + "\n")
        os.utime(p, (time.time(), time.time()))
        r = v2_api.slots({"range": 5})
        self.assertEqual(r["state"], 3)
        self.assertEqual(r["mode"]["value"], "multicarrier")
        plans = r["superframes"][0]["plans"]
        by_tal = {x["tal"]: x for x in plans}
        self.assertEqual(by_tal["st1"]["phy_carrier_id"], 0)
        self.assertEqual(by_tal["st2"]["phy_carrier_id"], 1)
        self.assertEqual(by_tal["st1"]["sym_count"], 7504)

    def test_slots_state1_mode_unknown(self):
        monitor.LIVE_CSV["gw6"] = os.path.join(self.tmp, "none.csv")
        r = v2_api.slots({})
        self.assertEqual(r["state"], 1)
        self.assertEqual(r["mode"]["value"], "unknown")

    # ================= _terminal_rows 的 phy_carrier 透传与 note =================
    # fix 2026-11-10 部署态感知：实体集合随生产目录动态发现（新增 ST-3 后
    # ST_KEYS=st1/st2/st3）。stub 按 monitor.ST_KEYS 逐键生成 gw 序列，
    # 保证每个 deployed 终端行都有相同的透传值可断言（st1 保留原 group0/cra500
    # 区分值，st2 与新增键沿用 group1/cra100）。
    def _stub_dama_panel(self, switch=3, exhausted=2, allocated=1):
        def series(v):
            return {"ts": [ts_now(1)], "v": [v]}
        gw = {}
        for key in monitor.ST_KEYS:
            group = 0 if key == "st1" else 1
            cra = 500 if key == "st1" else 100
            gw.update({
                f"{key}_served_modcod": series(4), f"{key}_required_modcod": series(4),
                f"{key}_carrier_group": series(group),
                f"{key}_carrier_candidate_group": series(group),
                f"{key}_carrier_switch_count": series(0),
                f"{key}_cra_alloc": series(cra), f"{key}_rbdc_alloc": series(0),
                f"{key}_allocated_phy": series(allocated),
                f"{key}_phy_switch_count": series(switch),
                f"{key}_capacity_exhausted": series(exhausted),
            })
        def st_series():
            return {
                "rbdc_requested_state": series(0), "alloc_total": series(500),
                "alloc_remaining": series(0), "ttp_frames": series(4),
                "ttp_kb": series(14), "sent_kbps": series(487),
                "queue_kbits": series(0), "queue_drop_kbits": series(0),
                "received_phy": series(allocated),
            }
        return {
            "series": {"gw": gw,
                       **{k: st_series() for k in monitor.ST_KEYS}},
            "config": {}, "available": True,
        }

    def test_terminal_phy_carrier_passthrough_single_note(self):
        """单载波会话：透传真实值；note 派生为单载波口径（不再出现旧硬编码）。"""
        p = self.use("st_passthrough.csv")
        write_fixture(p, rows=[[ts_now(1), 2]])
        os.utime(p, (time.time(), time.time()))
        with mock.patch.object(monitor, "dama_panel", side_effect=lambda **kw: self._stub_dama_panel()):
            t = v2_api._terminal_rows(5)
        self.assertEqual(t["session_mode"]["value"], "single")
        for r in t["terminals"]:
            phyc = r["phy_carrier"]
            self.assertEqual(phyc["gw_allocated"], 1)
            self.assertEqual(phyc["switch_count"], 3)
            self.assertEqual(phyc["capacity_exhausted"], 2)
            self.assertIn("单载波会话", phyc["note"])
            self.assertNotIn("单载波生产模式", phyc["note"])  # 旧硬编码文案必须消失
            self.assertNotIn("固定 phy0", phyc["note"])

    def test_terminal_phy_carrier_note_multicarrier(self):
        """多载波会话：note 为多载波口径。"""
        if not os.path.isfile(MC_ARCHIVE):
            self.skipTest("多载波归档 CSV 不存在")
        p = self.use("st_mc.csv", copy_from=MC_ARCHIVE)
        os.utime(p, (time.time(), time.time()))
        with mock.patch.object(monitor, "dama_panel", side_effect=lambda **kw: self._stub_dama_panel()):
            t = v2_api._terminal_rows(5)
        self.assertEqual(t["session_mode"]["value"], "multicarrier")
        for r in t["terminals"]:
            self.assertIn("多载波会话", r["phy_carrier"]["note"])
            self.assertIn("buildTtpMulticarrier", r["phy_carrier"]["note"])

    def test_terminal_phy_carrier_note_stale(self):
        p = self.use("st_stale.csv")
        write_fixture(p, rows=[[ts_now(1), 2]])
        old = time.time() - 30
        os.utime(p, (old, old))
        with mock.patch.object(monitor, "dama_panel", side_effect=lambda **kw: self._stub_dama_panel()):
            t = v2_api._terminal_rows(5)
        for r in t["terminals"]:
            self.assertIn("状态数据过期", r["phy_carrier"]["note"])

    def test_terminal_phy_carrier_note_unknown(self):
        monitor.LIVE_CSV["gw6"] = os.path.join(self.tmp, "none.csv")
        with mock.patch.object(monitor, "dama_panel", side_effect=lambda **kw: self._stub_dama_panel()):
            t = v2_api._terminal_rows(5)
        for r in t["terminals"]:
            self.assertIn("模式未知", r["phy_carrier"]["note"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
