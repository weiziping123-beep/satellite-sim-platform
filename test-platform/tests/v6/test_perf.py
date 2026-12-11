# -*- coding: utf-8 -*-
"""v6 性能与体积测试（隔离）

- 5 分钟窗口（~2830 行 × 2 终端）slots() 解析耗时
- monitor.collect 采集耗时（含新列）
- CSV 行体积增量（空值态 / 有值态）
- 探针 put 频率与写放大分析（解析值 + 实测行节奏）
运行：python3 tests/v6/test_perf.py
"""
import csv
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta

BASE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND = os.path.join(BASE, "backend")
sys.path.insert(0, BACKEND)

import monitor  # noqa: E402
import v2_api   # noqa: E402

GW_REAL = os.path.join("/home/zpwei/opensand/opensandLogs/gw/gw6_0.csv")
SLOT_FIELDS = ["ttp_superframe", "ttp_frame_id", "ttp_slot_start", "ttp_slot_count",
               "ttp_sym_start", "ttp_sym_count", "ttp_plan_kbit"]


def build_fixture(path, rows=2830):
    header = ["Date", "spot_6.gw.global.st_number (terminals)"]
    for st in ("st1", "st2"):
        for f in SLOT_FIELDS:
            header.append(f"spot_6.gw.{st}_allocation.{f} (unit)")
        header.append(f"spot_6.gw.{st}_allocation.allocated_phy_carrier_id (phy carrier id)")
    # 列序按字母序（引擎内部 map 序），验证解析不依赖列序
    header = [header[0]] + sorted(header[1:])
    now = datetime.now()
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(header)
        for i in range(rows):
            ts = (now - timedelta(seconds=(rows - i) * 0.106)).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
            rec = {"spot_6.gw.global.st_number (terminals)": "2"}
            for st, phy in (("st1", 0), ("st2", 1)):
                vals = {"ttp_superframe": 1000 + i, "ttp_frame_id": 0,
                        "ttp_slot_start": 0 if st == "st1" else 10,
                        "ttp_slot_count": 10 if st == "st1" else 15,
                        "ttp_sym_start": 0 if st == "st1" else 10000,
                        "ttp_sym_count": 10000 if st == "st1" else 15000,
                        "ttp_plan_kbit": 500 if st == "st1" else 300}
                for k, v in vals.items():
                    rec[f"spot_6.gw.{st}_allocation.{k} (unit)"] = str(v)
                rec[f"spot_6.gw.{st}_allocation.allocated_phy_carrier_id (phy carrier id)"] = str(phy)
            w.writerow([ts] + [rec.get(c, "") for c in header[1:]])
    return header


def main():
    tmp = tempfile.mkdtemp(prefix="v6perf-")
    path = os.path.join(tmp, "gw.csv")
    valued_row = ""
    print("== 构造 2830 行（5 分钟 @106ms）v6 夹具 ==")
    build_fixture(path)
    print(f"  文件大小: {os.path.getsize(path)/1024/1024:.2f} MB, 行数: {sum(1 for _ in open(path))-1}")

    orig = monitor.LIVE_CSV["gw6"]
    monitor.LIVE_CSV["gw6"] = path
    try:
        t0 = time.time()
        r = v2_api.slots({"range": 5})
        dt_api = time.time() - t0
        print(f"  slots() 耗时: {dt_api*1000:.0f} ms, state={r['state']}, 返回代表超帧 {len(r.get('superframes', []))} 条")
        assert r["state"] == 3 and dt_api < 2.0, "slots() 性能或状态异常"

        t2 = datetime.now() + timedelta(minutes=1)
        t1 = t2 - timedelta(minutes=10)
        t0 = time.time()
        rec = monitor.collect("gw6", ["dama"], t1, t2)
        dt_col = time.time() - t0
        n = len(rec.get("series", {}))
        print(f"  monitor.collect() 耗时: {dt_col*1000:.0f} ms, 序列数={n}")
        assert dt_col < 3.0, "collect() 性能异常"
    finally:
        monitor.LIVE_CSV["gw6"] = orig
        valued_row = open(path, "r", encoding="utf-8").read().splitlines()[1] if os.path.exists(path) else ""
        os.unlink(path)
        os.rmdir(tmp)

    # ---- CSV 体积增量 ----
    with open(GW_REAL, newline="", encoding="utf-8", errors="replace") as f:
        reader = csv.reader(f, delimiter=";")
        header = next(reader)
        first = next(reader)
    base_bytes = len(";".join(first))
    empty_extra = 14 * len(";")  # 14 个空字段各增加一个分隔符（含末尾? csv 行末尾无分号 → 14 个）
    empty_bytes = base_bytes + 14
    print("== CSV 体积增量 ==")
    print(f"  当前 GW 行均字节: {base_bytes} B（{len(header)} 列）")
    print(f"  +14 空列（单载波态）: {empty_bytes} B/行 → +{14/base_bytes*100:.1f}%")
    if valued_row:
        new_seg = valued_row.split(";")[2:]
        print(f"  有值态新列段实测: {sum(len(x)+1 for x in new_seg)} B/行（14 个有值字段）")
        print(f"  有值态整行估算: {base_bytes + sum(len(x)+1 for x in new_seg)} B/行 → +{sum(len(x)+1 for x in new_seg)/base_bytes*100:.1f}%")

    # ---- put 频率 ----
    sf_per_s = 1000.0 / 26.5
    print("== put 频率分析 ==")
    print(f"  超帧率: {sf_per_s:.1f} SF/s；2 终端 × 7 字段 × {sf_per_s:.1f} = {2*7*sf_per_s:.0f} 次 int 内存 put/s")
    print("  CSV 写放大: 0（输出周期不变；每次 flush 仅多 14 个字段）")
    print("== 性能与体积测试 PASS ==")


if __name__ == "__main__":
    main()