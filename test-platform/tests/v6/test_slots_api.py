# -*- coding: utf-8 -*-
"""v6 时隙数据接入自动化测试（隔离环境，不依赖运行中的实体）

覆盖：
- 第一态：未注册（v5.1 无列 / CSV 缺失 / 列不完整）
- 第二态：已注册但无计划（列为空）
- 第三态：有计划（ST 隔离、半开区间、字段直通、frame_id=0 合法）
- stale 过期判断（GW 实测 ≈106ms/行，阈值 2s）
- 实体离线（gw_running=false）
- 均匀抽样与历史代表超帧
- monitor.METRICS 14 列登记 + collect 解析 + 空值不写 0
运行：python3 tests/v6/test_slots_api.py
"""
import csv
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta

BASE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND = os.path.join(BASE, "backend")
sys.path.insert(0, BACKEND)

import monitor  # noqa: E402
import v2_api   # noqa: E402

SLOT_FIELDS = ["ttp_superframe", "ttp_frame_id", "ttp_slot_start", "ttp_slot_count",
               "ttp_sym_start", "ttp_sym_count", "ttp_plan_kbit"]
UNIT = {"ttp_superframe": "superframe number", "ttp_frame_id": "frame id",
        "ttp_slot_start": "slot index", "ttp_slot_count": "slot count",
        "ttp_sym_start": "symbol index", "ttp_sym_count": "symbol count",
        "ttp_plan_kbit": "kbit"}


def slot_columns(st, order="alpha", drop=None):
    cols = [(f"spot_6.gw.{st}_allocation.{f} ({UNIT[f]})", f) for f in SLOT_FIELDS]
    cols.append((f"spot_6.gw.{st}_allocation.allocated_phy_carrier_id (phy carrier id)", "phy"))
    cols = [c for c in cols if c[1] != drop]
    if order == "alpha":
        cols.sort(key=lambda x: x[0])
    return cols


def make_header(with_ttp=True, order="alpha", drop=None):
    cols = ["spot_6.gw.global.st_number (terminals)"]
    for st in ("st1", "st2"):
        if with_ttp:
            cols += [c for c, _ in slot_columns(st, order=order, drop=drop)]
        else:
            cols.append(f"spot_6.gw.{st}_allocation.cra_allocation (Kbits/s)")
    return cols


def key_of(col):
    k = col.rsplit(" (", 1)[0].strip()
    return k[len("spot_6.gw."):] if k.startswith("spot_6.gw.") else k


def plan(st, sf, frame_id, slot_start, slot_count, sym_start, sym_count, kbit, phy):
    """返回按 CSV 短列名键控的 dict。"""
    d = {f"{st}_allocation.{f}": v for f, v in zip(
        SLOT_FIELDS, (sf, frame_id, slot_start, slot_count, sym_start, sym_count, kbit))}
    d[f"{st}_allocation.allocated_phy_carrier_id"] = phy
    return d


def write_fixture(path, with_ttp=True, rows=None, order="alpha", drop=None):
    """rows: [(ts, dict_short_key_to_value)]，按表头列名映射写入（列序无关）。"""
    header = make_header(with_ttp, order=order, drop=drop)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Date"] + header)
        for ts, row in (rows or []):
            vals = []
            for c in header:
                k = key_of(c)
                v = row.get(k, "")
                vals.append("" if v is None else str(v))
            w.writerow([ts] + vals)
    return header


def ts_now(offset_s=0.0):
    return (datetime.now() - timedelta(seconds=offset_s)).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def full_row(ts, st1=None, st2=None):
    d = {"global.st_number": 2}
    if st1:
        d.update(plan("st1", *st1))
    if st2:
        d.update(plan("st2", *st2))
    return (ts, d)


class SlotsApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="v6slots-")
        self._orig = monitor.LIVE_CSV["gw6"]

    def tearDown(self):
        monitor.LIVE_CSV["gw6"] = self._orig
        for f in os.listdir(self.tmp):
            os.unlink(os.path.join(self.tmp, f))
        os.rmdir(self.tmp)

    def use(self, name):
        p = os.path.join(self.tmp, name)
        monitor.LIVE_CSV["gw6"] = p
        return p

    # ---- 第一态 ----
    def test_state1_v51_no_columns(self):
        p = self.use("v51.csv")
        write_fixture(p, with_ttp=False, rows=[(ts_now(2), {"global.st_number": 2,
                                                            "st1_allocation.cra_allocation": 500,
                                                            "st2_allocation.cra_allocation": 100})])
        r = v2_api.slots({})
        self.assertFalse(r["available"])
        self.assertFalse(r["registered"])
        self.assertEqual(r["state"], 1)
        self.assertIn("引擎 v6 未安装", r["reason"])
        self.assertIn("required_probes", r)

    def test_state1_csv_missing(self):
        monitor.LIVE_CSV["gw6"] = os.path.join(self.tmp, "none.csv")
        r = v2_api.slots({})
        self.assertEqual(r["state"], 1)
        self.assertFalse(r["registered"])
        self.assertIn("CSV 不存在", r["reason"])

    def test_state1_partial_columns(self):
        p = self.use("partial.csv")
        write_fixture(p, rows=[full_row(ts_now(1), st1=(1, 0, 0, 10, 0, 10000, 500, 0),
                                        st2=(1, 0, 10, 10, 10000, 10000, 300, 1))], drop="ttp_sym_count")
        r = v2_api.slots({})
        self.assertEqual(r["state"], 1)
        self.assertFalse(r["registered"])
        self.assertTrue(any("sym_count" in m for m in r["missing_columns"]))

    # ---- 第二态 ----
    def test_state2_registered_no_plan(self):
        p = self.use("empty.csv")
        write_fixture(p, rows=[(ts_now(2), {"global.st_number": 2}),
                               (ts_now(1), {"global.st_number": 2})])
        r = v2_api.slots({})
        self.assertEqual(r["state"], 2)
        self.assertTrue(r["registered"])
        self.assertFalse(r["available"])
        # fix 2026-11-06：reason 改为模式感知文案（fixture 单载波表头）。
        # 插槽缺无计划的解释由 _mode_reason 按会话模式派生，不再笼统断言。
        self.assertIn("单载波会话", r["reason"])
        self.assertGreater(r["window"]["rows_scanned"], 0)

    # ---- 第三态 ----
    def test_state3_plans_isolation_and_semantics(self):
        p = self.use("plans.csv")
        rows = [full_row(ts_now(4 - i),
                         st1=(1000 + i, 0, 0, 10, 0, 10000, 500, 0),
                         st2=(1000 + i, 0, 10, 15, 10000, 15000, 300, 1)) for i in range(4)]
        write_fixture(p, rows=rows)
        r = v2_api.slots({"range": 5})
        self.assertEqual(r["state"], 3)
        self.assertTrue(r["available"])
        self.assertTrue(r["registered"])
        self.assertFalse(r["stale"])
        self.assertEqual(r["window"]["superframes_total"], 4)
        sfs = r["superframes"]
        self.assertEqual(len(sfs), 4)
        first = sfs[0]
        by_tal = {x["tal"]: x for x in first["plans"]}
        self.assertEqual(set(by_tal), {"st1", "st2"})
        self.assertEqual(by_tal["st1"]["slot_start"], 0)
        self.assertEqual(by_tal["st2"]["slot_start"], 10)
        self.assertEqual(by_tal["st1"]["phy_carrier_id"], 0)
        self.assertEqual(by_tal["st2"]["phy_carrier_id"], 1)
        self.assertEqual(by_tal["st1"]["plan_kbit"], 500)
        self.assertEqual(by_tal["st2"]["plan_kbit"], 300)
        # 半开区间：st1 [0,10) 与 st2 [10,25) 相邻不重叠
        st1_end = by_tal["st1"]["slot_start"] + by_tal["st1"]["slot_count"]
        self.assertEqual(st1_end, by_tal["st2"]["slot_start"])
        # 符号关系：sym_start = slot_start × 1000；sym_count = slot_count × 1000
        for p_ in by_tal.values():
            self.assertEqual(p_["sym_start"], p_["slot_start"] * 1000)
            self.assertEqual(p_["sym_count"], p_["slot_count"] * 1000)
        # frame_id=0 必须保留（0 合法，不是缺失）
        self.assertEqual(by_tal["st1"]["frame_id"], 0)
        self.assertIsInstance(by_tal["st1"]["slot_start"], int)

    def test_state3_st_order_independent(self):
        """CSV 列序与注册顺序不同（字母序/注册序）都必须按名解析。"""
        for order in ("alpha", "reg"):
            with self.subTest(order=order):
                p = self.use(f"order-{order}.csv")
                write_fixture(p, rows=[full_row(ts_now(1),
                                                st1=(7, 0, 3, 5, 3000, 5000, 111, 2),
                                                st2=(7, 0, 8, 6, 8000, 6000, 222, 3))], order=order)
                r = v2_api.slots({})
                self.assertEqual(r["state"], 3)
                by_tal = {x["tal"]: x for x in r["superframes"][0]["plans"]}
                self.assertEqual(by_tal["st1"]["slot_start"], 3)
                self.assertEqual(by_tal["st2"]["slot_start"], 8)
                self.assertEqual(by_tal["st1"]["phy_carrier_id"], 2)
                self.assertEqual(by_tal["st2"]["phy_carrier_id"], 3)

    def test_state3_st1_only(self):
        p = self.use("st1only.csv")
        write_fixture(p, rows=[full_row(ts_now(1), st1=(9, 0, 0, 4, 0, 4000, 100, 0))])
        r = v2_api.slots({})
        self.assertEqual(r["state"], 3)
        plans = r["superframes"][0]["plans"]
        self.assertEqual(len(plans), 1)
        self.assertEqual(plans[0]["tal"], "st1")

    def test_sampling_even_and_latest(self):
        p = self.use("many.csv")
        rows = [full_row(ts_now(100 - i), st1=(i, 0, 0, 1, 0, 1000, 10, 0)) for i in range(100)]
        write_fixture(p, rows=rows)
        r = v2_api.slots({"range": 5, "limit": 10})
        self.assertEqual(r["state"], 3)
        self.assertLessEqual(len(r["superframes"]), 10)
        self.assertTrue(r["window"]["sampled"])
        ts_list = [s["ts"] for s in r["superframes"]]
        self.assertEqual(ts_list, sorted(ts_list))
        self.assertEqual(r["superframes"][-1]["ts"], max(ts_list))

    # ---- 过期 / 离线 ----
    def test_stale_old_mtime(self):
        p = self.use("stale.csv")
        write_fixture(p, rows=[full_row(ts_now(30), st1=(1, 0, 0, 10, 0, 10000, 500, 0))])
        old = time.time() - 10
        os.utime(p, (old, old))
        r = v2_api.slots({})
        self.assertEqual(r["state"], 3)
        self.assertTrue(r["available"])
        self.assertTrue(r["stale"])
        self.assertGreater(r["age_s"], 2.0)
        self.assertEqual(r["fidelity"]["stale_after_s"], 2.0)

    def test_gw_offline_flag(self):
        p = self.use("offline.csv")
        write_fixture(p, rows=[full_row(ts_now(1), st1=(1, 0, 0, 10, 0, 10000, 500, 0))])
        orig = v2_api._entity_map
        v2_api._entity_map = lambda: ({"gw": {"running": False}}, {})
        try:
            r = v2_api.slots({})
            self.assertFalse(r["gw_running"])
        finally:
            v2_api._entity_map = orig


class MonitorMetricsTest(unittest.TestCase):
    def test_v6_metrics_registered(self):
        entries = [m for m in monitor.METRICS["gw6"] if ".ttp_" in m[0]]
        # fix 2026-11-10 TerminalLifecycle：实体集合目录发现动态化（生产已部署第 3 终端）——
        # 期望值按当前实体集合计算（每终端 7 字段）；断言意图不变：全部登记、类型正确
        exp_n = len(monitor.ST_TAL_IDS) * 7
        self.assertEqual(len(entries), exp_n,
                         f"应为 {len(monitor.ST_TAL_IDS)} 终端 × 7 字段 = {exp_n} 列")
        by_short = {m[0]: m for m in entries}
        for st in monitor.ST_KEYS:
            for f, unit in UNIT.items():
                key = f"{st}_allocation.{f}"
                self.assertIn(key, by_short)
                self.assertEqual(by_short[key][4], unit)
                self.assertEqual(by_short[key][5], "state", "SAMPLE_LAST 状态量 → kind=state")
                self.assertEqual(by_short[key][2], "dama")

    def test_collect_parses_v6_columns(self):
        tmp = tempfile.mkdtemp(prefix="v6collect-")
        orig = monitor.LIVE_CSV["gw6"]
        p = os.path.join(tmp, "gw.csv")
        rows = [full_row(ts_now(3 - i), st1=(100 + i, 0, 0, 10, 0, 10000, 500, 0),
                         st2=(100 + i, 0, 10, 15, 10000, 15000, 300, 1)) for i in range(4)]
        write_fixture(p, rows=rows)
        monitor.LIVE_CSV["gw6"] = p
        try:
            t2 = datetime.now() + timedelta(minutes=1)
            t1 = t2 - timedelta(minutes=10)
            rec = monitor.collect("gw6", ["dama"], t1, t2)
            self.assertTrue(rec["available"])
            s1 = rec["series"].get("st1_allocation.ttp_slot_start")
            s2 = rec["series"].get("st2_allocation.ttp_slot_start")
            self.assertIsNotNone(s1)
            self.assertIsNotNone(s2)
            self.assertTrue(all(v == 0 for v in s1["v"]))
            self.assertTrue(all(v == 10 for v in s2["v"]))
            self.assertIn("st1_allocation.ttp_plan_kbit", rec["series"])
            self.assertIn("st2_allocation.ttp_plan_kbit", rec["series"])
        finally:
            monitor.LIVE_CSV["gw6"] = orig
            for f in os.listdir(tmp):
                os.unlink(os.path.join(tmp, f))
            os.rmdir(tmp)

    def test_collect_empty_not_zero(self):
        tmp = tempfile.mkdtemp(prefix="v6empty-")
        orig = monitor.LIVE_CSV["gw6"]
        p = os.path.join(tmp, "gw.csv")
        write_fixture(p, rows=[(ts_now(1), {"global.st_number": 2})])
        monitor.LIVE_CSV["gw6"] = p
        try:
            t2 = datetime.now() + timedelta(minutes=1)
            t1 = t2 - timedelta(minutes=10)
            rec = monitor.collect("gw6", ["dama"], t1, t2)
            self.assertNotIn("st1_allocation.ttp_slot_start", rec["series"],
                             "空列不得生成 0 值序列（缺失≠0）")
        finally:
            monitor.LIVE_CSV["gw6"] = orig
            for f in os.listdir(tmp):
                os.unlink(os.path.join(tmp, f))
            os.rmdir(tmp)


if __name__ == "__main__":
    unittest.main(verbosity=2)