#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""scenario_manager.py — 标准仿真场景管理（P2.4，2026-11-25）

场景定义与生产运行配置分离：定义文件位于 backend/scenarios/*.json（发行物），
生产运行配置仍为 ethernet2/*/*.xml 与运行时探针——两者互不覆盖。

安全约束（任务书 §六）：
  - 标准场景一律使用 3-12 兜底波形集合（含 fmt 3/4，规避 N1 深谷不可服务崩溃）；
  - 5-12 为 N1 崩溃变体，禁止作为标准可选场景——校验层直接拒绝；
  - N1 缺陷本身不修改（红线），仅通过配置集合规避；
  - 未验证场景不标注 verified；S3 仅在 group_id↔phy_id 位序双射校验通过时允许；
  - 所有校验只读生产配置与探针，不写任何文件。

apply 编排不在本模块执行（复用既有参数写入链 + warmup 编排 + 资源锁，
见 sim-manager CLI 与 server.py /api/sim/*）；本模块只做清单、校验与当前场景识别。
"""
import json
import os
import xml.etree.ElementTree as ET

import paths

SCENARIO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "scenarios")
# N1 规避口径：允许的标准波形集合（与 11-16 实机成功口径一致）；5-12 为崩溃变体禁用
FORBIDDEN_WAVE_SETS = {"5-12"}
ALLOWED_WAVE_SETS = {"3-12", "3-4"}       # 3-4 为单载波基线波形（S1 还原态），3-12 为多载波标准集合


def _load_defs() -> list:
    out = []
    for fn in sorted(os.listdir(SCENARIO_DIR)):
        if not fn.endswith(".json"):
            continue
        with open(os.path.join(SCENARIO_DIR, fn), encoding="utf-8") as fp:
            out.append(json.load(fp))
    return out


def list_scenarios() -> dict:
    """场景清单（只读）。status ∈ verified | restricted（未验证不冒充）。"""
    return {"scenarios": _load_defs(),
            "rules": {"allowed_wave_sets": sorted(ALLOWED_WAVE_SETS),
                      "forbidden_wave_sets": sorted(FORBIDDEN_WAVE_SETS),
                      "n1_note": "N1 引擎缺陷未修复：雨衰深谷两组波形均不可服务时 updateWaveForms 抛 range_error 致 GW 崩溃；"
                                 "标准场景以 3-12 集合（fmt 3/4 兜底）使该路径在正常雨衰内不可达。"}}


def _gw_topo() -> ET.ElementTree | None:
    p = os.path.join(paths.et2(), "gw", "topology_updated.xml")
    try:
        return ET.parse(p)
    except (OSError, ET.ParseError):
        return None


def _return_band_items(tree) -> list:
    """GW 返向载波项（按序号即 carrier_group_id 记账口径）。"""
    out = []
    for item in tree.getroot().iter("return_band"):
        for it in item.findall("item"):
            wf = it.findtext("wave_form")
            out.append({"index": len(out), "bandwidth": it.findtext("bandwidth"),
                        "type": it.findtext("type"), "wave_form": wf,
                        "group": it.findtext("group")})
    return out


def _adv_switch(tree, tag) -> bool | None:
    for el in tree.getroot().iter(tag):
        return (el.text or "").strip().lower() == "true"
    return None


def validate_scenario_apply(sid: str, current_states: dict | None = None) -> dict:
    """apply 前置校验（只读）。返回 {ok, scenario, checks[]}；任一失败 → ok=False 如实列明。"""
    sc = next((s for s in _load_defs() if s["id"] == sid), None)
    if not sc:
        return {"ok": False, "errors": [f"未知场景 '{sid}'（可选: " + ", ".join(s["id"] for s in _load_defs()) + ")"]}
    checks = []

    # 1) 波形集合红线（P2.4 修正：不做场景文本子串扫描——S1 基线"还原到 3-4/5-12"是历史
    #    还原目标值，非多载波可选配置；禁用检查只针对【写链目标值】与【多载波生产配置现状】）：
    #    S2/S3 写链固定写 3-12（sim-manager/页面部署链常量），此处断言场景拓扑要求与写链一致；
    #    5-12 为多载波 N1 崩溃变体——出现在多载波生产配置时由下方第 2 项检查拒绝。
    if sid == "S1":
        # S1 = 平台基线：无独立写链（从 S2/S3 返回 S1 走备份链整批还原），校验仅确认语义与还原指引
        checks.append({"check": "S1 基线场景语义（无独立写链）", "ok": True,
                       "detail": "apply 请使用还原链（sim-manager restore --batch … 或页面「一键还原」），"
                                 "还原目标为部署前基线（波形 3-4/5-12、开关移除、策略回传统）"})
    if sid in ("S2", "S3"):
        topo_multi = bool((sc.get("topology") or {}).get("return_multicarrier_mode"))
        checks.append({"check": "多载波场景写链波形集合 3-12（fmt 3/4 兜底，N1 规避口径；写链常量）",
                       "ok": topo_multi, "detail": "写链固定写 3-12，不接受 5-12"})

    # 2) 生产配置现状只读核对（拓扑开关与波形）
    tree = _gw_topo()
    if tree is None:
        checks.append({"check": "读取 gw/topology_updated.xml", "ok": False, "detail": "文件缺失或解析失败"})
        items = []
    else:
        items = _return_band_items(tree)
        multi_wf = {it["wave_form"] for it in items}
        for bad in FORBIDDEN_WAVE_SETS:
            if bad in multi_wf:
                checks.append({"check": f"当前生产返向载波含禁用波形 {bad}", "ok": False,
                               "detail": "需先还原基线或改配 3-12 后方可执行多载波场景"})
        if sid in ("S2", "S3") and multi_wf and multi_wf <= ALLOWED_WAVE_SETS:
            checks.append({"check": "当前返向载波波形均在允许集合内", "ok": True, "detail": str(sorted(multi_wf))})

    # 3) S3 受限场景：位序双射校验（配置级 + 运行态逐终端）
    if sid == "S3":
        ok_cfg = len(items) >= 2 and all(it["wave_form"] for it in items)
        checks.append({"check": "配置级位序结构（≥2 条返向载波、波形齐全，index 即 carrier_group_id）",
                       "ok": ok_cfg, "detail": f"载波项 {len(items)} 条" + ("" if ok_cfg else "——不满足多载波前提")})
        states = current_states or []
        n = len(states)
        if n == 0:
            checks.append({"check": "运行态逐终端 group↔phy 双射核对", "ok": False,
                           "detail": "无运行态终端数据（未运行/未入网）——如实拒绝 apply，不虚构通过"})
        else:
            pairs, dup = [], False
            for t in states:
                grp = t.get("carrier_group")
                pc = (t.get("phy_carrier") or {}).get("gw_allocated")
                if grp is None or pc is None:
                    checks.append({"check": f"运行态双射核对：{t.get('id')} 缺 group 或 phy 数据", "ok": False,
                                   "detail": "多载波会话未建立或探针未采集——如实拒绝"})
                    dup = True
                    break
                pairs.append((int(grp), int(pc)))
            if not dup:
                groups = [g for g, _ in pairs]
                phys = [p for _, p in pairs]
                bij = (sorted(groups) == sorted(set(groups))
                       and sorted(phys) == sorted(set(phys))
                       and set(groups) == set(phys)
                       and all(0 <= x < len(items) for x in groups + phys))
                checks.append({"check": "运行态 group_id↔phy_id 位序双射", "ok": bij,
                               "detail": str(pairs) + ("——双射成立" if bij else "——冲突/越位，拒绝 S3")})
    ok = all(c["ok"] for c in checks) and bool(checks)
    return {"ok": ok, "scenario": sc, "checks": checks}


def identify_current(slots_mode: dict | None = None, engine_strategy=None) -> dict:
    """当前运行场景识别（只读）：拓扑开关 + GW profile 策略 + 运行态探针三方交叉。"""
    tree = _gw_topo()
    rmc = _adv_switch(tree, "return_multicarrier_mode") if tree else None
    dcs = _adv_switch(tree, "dynamic_carrier_selection") if tree else None
    # GW profile 策略（与 v2_api.carrier_strategy 同读取口径，只取一个字段）
    strategy = None
    try:
        p = os.path.join(paths.et2(), "gw", "profile.xml")
        proot = ET.parse(p).getroot()
        el = proot.find("root/network/carrier_selection_strategy")
        if el is not None and el.text:
            strategy = el.text.strip()
    except (OSError, ET.ParseError):
        pass
    live = (slots_mode or {}).get("value")
    multi = bool(rmc) or live == "multicarrier"
    joint = (strategy == "joint_link_load") or (engine_strategy == 1)
    if not multi:
        sid = "S1"
    elif joint:
        sid = "S2"
    else:
        sid = "S3"
    return {"scenario": sid, "basis": {"topology_rmc": rmc, "topology_dcs": dcs,
                                       "gw_profile_strategy": strategy,
                                       "session_mode_probe": live, "engine_strategy": engine_strategy},
            "note": "识别依据为真实配置与探针；探针缺失时以配置文件为准，不虚构运行态。"}
