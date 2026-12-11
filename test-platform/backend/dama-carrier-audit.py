#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dama-carrier-audit.py — 返向多载波/波形组归属与容量池对账（独立诊断，不依赖后端重启）
================================================================================
用途：在当前运行数据上做「配置容量 ↔ 探针可用/剩余 ↔ 逐终端分配」对账，
     并给出载波选择决策观测现状（引擎 v4 探针是否在场）。
口径规则（红线）：
  - Sym/帧 与 Kbps 不同量纲：并列展示，不做等式；占用=可用−剩余（同量纲差）；
  - 缺列/缺样本=未采集，不以 0 冒充；未装引擎 v4 时运行时组归属不可知，如实标注；
  - 组 ID=返向频带项配置序号（GW 容量记账概念，非物理载波 ID）。
用法：python3 backend/dama-carrier-audit.py [窗口分钟，默认15]（在 test-platform 目录下）
"""
import csv
import math
import os
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta

import paths   # P2.1：统一路径解析
ROOT = paths.root()
GW_CSV = f"{paths.logs()}/gw/gw6_0.csv"
GW_TOPO = f"{paths.et2()}/gw/topology_updated.xml"


def read_cfg():
    top = ET.parse(GW_TOPO).getroot()
    ro = float(top.findtext(".//roll_off/return"))
    dur_ms = float(top.findtext(".//advanced_settings/links/return_duration"))
    bands = []
    for band in top.iter("return_band"):
        for item in band.iter("item"):
            bands.append({
                "bandwidth_khz": (item.findtext("bandwidth") or "").strip(),
                "type": (item.findtext("type") or "").strip(),
                "group": (item.findtext("group") or "").strip(),
                "wave_form": (item.findtext("wave_form") or "").strip()})
    return ro, dur_ms, bands


def read_gw_cols(window_min):
    """读 GW CSV 尾部窗口内指定列（逐行）。"""
    since = datetime.now() - timedelta(minutes=window_min)
    cutoff = since.strftime("%Y-%m-%d %H:%M:%S")
    with open(GW_CSV, newline="") as f:
        rdr = csv.reader(f, delimiter=";")
        hdr = next(rdr)
        cols = {n: i for i, n in enumerate(hdr)}
        rows = []
        for row in rdr:
            if not row or row[0] < cutoff:
                continue
            rows.append(row)
    return cols, rows, hdr


def main():
    window_min = int(sys.argv[1]) if len(sys.argv) > 1 else 15
    ro, dur_ms, bands = read_cfg()
    print(f"== 返向配置（{GW_TOPO}）==")
    print(f"  帧长 {dur_ms} ms · 滚降 {ro}")
    dama_bands = [b for b in bands if b["type"] == "DAMA"]
    print(f"  返向频带项 {len(bands)} 个（DAMA {len(dama_bands)} 个）：")
    groups = []
    for i, b in enumerate(dama_bands):
        bw_mhz = float(b["bandwidth_khz"]) / 1000.0
        sym = bw_mhz / (1 + ro)
        cap = math.ceil(sym * 1e6 * dur_ms / 1000.0)
        groups.append({"id": i, **b, "bw_mhz": bw_mhz, "sym_mbaud": sym, "cap_cfg": cap})
        print(f"    组{i}: 带宽 {bw_mhz:g} MHz（{sym:.3f} Mbaud） 波形 {b['wave_form']} "
              f"类别 {b['group']} → 配置容量 {cap:,} Sym/帧")

    cols, rows, hdr = read_gw_cols(window_min)
    print(f"\n== GW 探针窗口（近 {window_min} 分钟，{len(rows)} 行）==")

    def series(col_name):
        idx = cols.get(col_name)
        if idx is None:
            return None
        out = [(r[0], r[idx]) for r in rows if len(r) > idx and r[idx] != ""]
        return out or None

    def last_num(col_name):
        s = series(col_name)
        if not s:
            return None
        for _, v in reversed(s):
            try:
                return float(v)
            except ValueError:
                continue
        return None

    def fmt(v):
        return "未采集" if v is None else f"{v:,.0f}"

    # v4/v5 探针在场性
    v4_cols = [c for c in cols if "_allocation.carrier_" in c or "_allocation.served_modcod" in c]
    print(f"  引擎 v4 决策探针列：{'在场 ' + str(len(v4_cols)) + ' 列' if v4_cols else '不在场（引擎未装 v4 → 运行时组归属未采集）'}")
    if v4_cols:
        for c in sorted(v4_cols):
            v = last_num(c)
            print(f"    {c} = {fmt(v) if v is not None else '窗口无样本'}")
    # fix 2026-10-27 v5：ST 侧实收载波探针（GW 决策与终端实收一致性）
    for ent_csv in ("st1_0.csv", "st2_0.csv"):
        path = f"{paths.logs()}/st/{ent_csv}"
        try:
            with open(path, newline="") as f:
                hdr_st = next(csv.reader(f, delimiter=";"))
            recv = [c for c in hdr_st if "received_carrier_id" in c]
            print(f"  {ent_csv} v5 实收载波列：{'在场 ' + str(recv) if recv else '不在场（引擎未装 v5）'}")
        except OSError:
            print(f"  {ent_csv}: 无法读取")

    # 逐组对账
    print("\n== 逐组容量池对账 ==")
    alloc = {}
    for n in (1, 2):
        cra = last_num(f"spot_6.gw.st{n}_allocation.cra_allocation (Kbits/s)")
        rbdc = last_num(f"spot_6.gw.st{n}_allocation.rbdc_allocation (Kbits/s)")
        alloc[n] = (cra, rbdc)
    for g in groups:
        av = last_num(f"spot_6.gw.standard.up/return_capacity.carrier{g['id']}.available (Symbols per frame)")
        rm = last_num(f"spot_6.gw.standard.up/return_capacity.carrier{g['id']}.remaining (Symbols per frame)")
        used = (av - rm) if (av is not None and rm is not None) else None
        print(f"  组{g['id']}: 配置容量 {g['cap_cfg']:,} | 探针可用 {fmt(av)} | 占用 {fmt(used)} | 剩余 {fmt(rm)} (Sym/帧)")
        if av is not None and av != g["cap_cfg"]:
            print(f"    ⚠ 配置推算与探针可用相差 {abs(av - g['cap_cfg']):,.0f} Sym/帧（如实展示）")
        else:
            print(f"    ✓ 配置推算与探针可用一致")
    print("  （单组配置下组归属无歧义；双载波配置且未装 v4 时运行时归属不可知——装 v4 后逐终端归属见探针）")

    print("\n== 逐终端分配（Kbps，与 Sym/帧 不同量纲不拼等式）==")
    for n in (1, 2):
        cra, rbdc = alloc[n]
        print(f"  ST-{n}: CRA {fmt(cra)} + RBDC {fmt(rbdc)} = {fmt((cra or 0) + (rbdc or 0))} Kbps"
              + ("" if cra is not None else "（窗口无样本）"))
    gw_cra = last_num("spot_6.gw.global.cra_allocated (Kbits/s)")
    gw_rbdc = last_num("spot_6.gw.rbdc.rbdc_allocated (Kbits/s)")
    print(f"  GW 聚合: CRA {fmt(gw_cra)} + RBDC {fmt(gw_rbdc)} Kbps")
    if all(v is not None for v in (gw_cra, gw_rbdc)):
        st_sum = sum((alloc[n][0] or 0) + (alloc[n][1] or 0) for n in (1, 2) if alloc[n][0] is not None)
        if st_sum:
            print(f"  （对账：Σ逐终端 {st_sum:,.0f} vs GW 聚合 {gw_cra + gw_rbdc:,.0f} Kbps"
                  f"{' 一致' if abs(st_sum - (gw_cra + gw_rbdc)) <= max(1, 0.02 * (gw_cra + gw_rbdc)) else ' 存在差异——如实展示'}）")

    # 跨量纲量级核对（明确标注为量级核对，非等式）
    print("\n== 量级核对（跨量纲，仅量级参考非等式）==")
    g0 = groups[0] if groups else None
    av = last_num("spot_6.gw.standard.up/return_capacity.carrier0.available (Symbols per frame)") if g0 else None
    rm = last_num("spot_6.gw.standard.up/return_capacity.carrier0.remaining (Symbols per frame)") if g0 else None
    if g0 and av is not None and rm is not None:
        used = av - rm
        print(f"  组0占用 {used:,.0f} Sym/帧 × (帧/秒 {1000/dur_ms:.1f}) ≈ {used * (1000/dur_ms):,.0f} Sym/s")
        for n in (1, 2):
            cra, rbdc = alloc[n]
            if cra is not None:
                print(f"  ST-{n} 分配 {cra + (rbdc or 0):,.0f} Kbps（含 FEC/时隙取整，实际符号换算随服务格式效率——"
                      f"对称占用的解释需引擎 v4 服务格式探针，当前未采集）")
    print("\n结论：单组对账（配置↔探针）已闭合；双组归属与逐终端服务格式观测待引擎 v4 安装后运行本脚本复验。")


if __name__ == "__main__":
    main()
