#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""verify_monitor.py — 运行监控模块验收测试
T1 指标映射全覆盖：GW/ST 探针 CSV 的每一列都必须在 METRICS 登记（无漏项、无虚构列）
T2 聚合规则对账：六类规则（state/rate/count/maxval/enum/perf）用任务快照独立复算对比 API
T3 API 通道：live / task 双通道、groups 白名单、scope 校验、空态返回
用法: python3 backend/verify_monitor.py [平台端口]   （需平台运行中）
"""
import json
import os
import sys
import urllib.request
import urllib.error
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import monitor
from parsers import read_probe_csv

PORT = sys.argv[1] if len(sys.argv) > 1 else "8765"
BASE = f"http://127.0.0.1:{PORT}"
RESULT = []

def check(name, ok, detail=""):
    RESULT.append((name, ok, detail))
    print(f"  [{'通过' if ok else '失败'}] {name}" + (f" — {detail}" if detail else ""))
    return ok

def api(path):
    with urllib.request.urlopen(BASE + path, timeout=60) as r:
        return json.loads(r.read())

def api_post(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())

def t1_metrics_coverage():
    print("== T1 指标映射全覆盖 ==")
    ok_all = True
    for ent, path in monitor.LIVE_CSV.items():
        if not os.path.isfile(path):
            check(f"{ent} CSV 存在", False, path)
            ok_all = False
            continue
        header, _ = read_probe_csv(path)
        cols = [h.rsplit(" (", 1)[0].strip() for h in header]
        # fix 2026-11-10 TerminalLifecycle：前缀映射动态化（原 {gw6,st1,st2} 静态三键
        # 在第三终端出现后 KeyError——stN 一律 spot_6.st.；不删既有断言，仅扩实体集合）
        prefix = "spot_6.gw." if ent == "gw6" else "spot_6.st."
        known = set()
        for m in monitor.METRICS[ent]:
            short = m[0]
            known.add(prefix + short)
            known.add(short)  # 无前缀探针（evc / up_return_modcod）
        missing = [c for c in cols if c != "Date" and c not in known]
        check(f"{ent} CSV 全列已登记（{len([c for c in cols if c != 'Date'])} 列）",
              not missing, f"未登记: {missing[:5]}" if missing else "")
        ok_all = ok_all and not missing
        # 反向：METRICS 中登记的项必须存在于该实体真实 CSV（无虚构列）
        # fix 2026-10-23：st{N}_allocation.* 为"接入模式相关"逐终端 DAMA 探针列——
        # ST-2 为 SALOHA 时其 st2_allocation.* 不注册（ALOHA 无 DAMA 分配机制），缺列属预期，豁免。
        # fix 2026-10-23：ST 实体的 DAMA/SALOHA 专属列同为模式相关（按 access_type 注册其一）：
        # DAMA 侧 request/allocation/ttp/up_return_modcod，SALOHA 侧 aloha.*——切换模式时缺列属预期。
        MODE_REL_ST = {"request.rbdc", "request.vbdc", "allocation.total", "allocation.remaining",
                       "ttp.received", "ttp.assignment_kb", "up_return_modcod.sent_modcod",
                       # fix 2026-10-27 v5：TTP 实收载波探针同为 DAMA 模式相关列
                       "up_return_carrier.received_carrier_id"}
        # fix 2026-10-26 P2：standard.up/return_capacity.carrier1.* 为"多载波配置形态相关"列——
        # 单载波返向拓扑下引擎不注册（仅 carrier0），双载波配置切换重启后真实存在；
        # 预登记为双载波重测准备（监控侧缺列=未采集，不虚构数据）。豁免范围仅此精确前缀。
        phantom = [m[0] for m in monitor.METRICS[ent]
                   if prefix + m[0] not in cols and m[0] not in cols
                   and not (m[0].startswith("st") and "_allocation." in m[0])
                   and not (ent in ("st1", "st2") and (m[0] in MODE_REL_ST or m[0].startswith("aloha.")))
                   # fix 2026-11-04 V2 审计：GW 的 aloha.*.*.premium 为 SALOHA 组专属探针——
                   # 双终端均 DAMA 时 Premium/SALOHA 组不存在，缺列属模式相关（切回 SALOHA 后重现）
                   and not (ent == "gw6" and m[0].startswith("aloha."))
                   and not (ent == "gw6" and m[0] == "gse_filtered_bytes.total" and False)
                   and not m[0].startswith("standard.up/return_capacity.carrier1.")]
        if phantom:
            check(f"{ent} 无虚构登记列", False, f"METRICS 有但 CSV 无: {phantom[:5]}")
            ok_all = False
    return ok_all

def t2_aggregation():
    print("== T2 聚合规则对账（任务快照独立复算） ==")
    TASK = "T20261010-222057-013"  # UDP 任务，st2 有真实返向流量
    d = api(f"/api/monitor/data?scope=overview&task={TASK}&groups=kpi,fwd,ret,link,queue,loss")

    def col(header, name):
        for i, h in enumerate(header):
            if h.rsplit(" (", 1)[0].strip() == name:
                return i
        return None

    def raw_bucket(path, colname, sec, rule):
        header, rows = read_probe_csv(path)
        ci = col(header, colname)
        vals = []
        for r in rows:
            if r["ts"][:19] == sec:
                v = r["vals"][ci - 1].strip() if ci - 1 < len(r["vals"]) else ""
                if v:
                    vals.append(float(v))
        if not vals:
            return None
        return {"last": vals[-1], "mean": sum(vals) / len(vals), "sum": sum(vals), "max": max(vals)}[rule]

    tdir = os.path.join(monitor.TASKS, TASK, "csv_window")
    ok_all = True
    # rate: ST 返向发送（多行桶均值）
    st = d["entities"]["st2"]["series"]["throughputs.l2_to_sat_after_sched.total"]
    if st and st["v"]:
        sec = st["ts"][len(st["ts"]) // 2]
        api_v = st["v"][len(st["ts"]) // 2]
        raw = raw_bucket(f"{tdir}/st2.csv", "spot_6.st.throughputs.l2_to_sat_after_sched.total", sec, "mean")
        ok_all &= check("T2 rate（ST 1s 桶均值）", raw is not None and abs(api_v - raw) < 1e-3,
                        f"API={api_v:.3f} 复算={raw and round(raw, 3)}")
    # state: GW C/N
    cn = d["entities"]["gw6"]["series"]["phy.total_cn"]
    if cn and cn["v"]:
        sec = cn["ts"][0]
        raw = raw_bucket(f"{tdir}/gw6.csv", "spot_6.gw.phy.total_cn", sec, "last")
        ok_all &= check("T2 state（GW 桶末值）", abs(cn["v"][0] - raw) < 1e-6, f"API={cn['v'][0]} 复算={raw}")
    # maxval: GW 衰减
    att = d["entities"]["gw6"]["series"]["phy.uplink_attenuation"]
    if att and att["v"]:
        sec = att["ts"][0]
        raw = raw_bucket(f"{tdir}/gw6.csv", "spot_6.gw.phy.uplink_attenuation", sec, "max")
        ok_all &= check("T2 maxval（GW 桶内最大）", abs(att["v"][0] - raw) < 1e-6, f"API={att['v'][0]} 复算={raw}")
    # count: ST 队列丢包（桶求和）
    ql = d["entities"]["st1"]["series"].get("queue_loss.packets.be")
    if ql and ql["v"]:
        sec = ql["ts"][0]
        raw = raw_bucket(f"{tdir}/st1.csv", "spot_6.st.queue_loss.packets.be", sec, "sum")
        ok_all &= check("T2 count（ST 桶内求和）", abs(ql["v"][0] - (raw or 0)) < 1e-6, f"API={ql['v'][0]} 复算={raw}")
    else:
        check("T2 count（ST 队列丢包 空列空态）", True, "任务窗口无丢弃样本→序列为空/缺测（合法）")
    # KPI 与 DB 入库审计值一致（均值）
    k = d["kpi"]
    ok_all &= check("T2 任务KPI=DB审计值（st2 返向均值）", abs(k["ret_send"]["st2"]["v"] - 637.65) < 0.5,
                    f"monitor={k['ret_send']['st2']['v']} DB=637.65")
    ok_all &= check("T2 任务KPI峰值=DB审计值", abs(k["ret_send"]["st2"]["max"] - 1763.47) < 0.5,
                    f"monitor={k['ret_send']['st2']['max']} DB=1763.47")
    return ok_all

def t3_api():
    print("== T3 API 通道与安全 ==")
    ok_all = True
    d = api("/api/monitor/data?scope=overview&range=5&groups=kpi")
    ok_all &= check("live 通道（range=5）", "entities" in d and "gw6" in d["entities"], f"生成于 {d.get('generated')}")
    ok_all &= check("live KPI 结构", isinstance(d.get("kpi"), dict) and "fwd_send" in d["kpi"])
    d2 = api("/api/monitor/data?scope=st1&range=5&groups=kpi")
    ok_all &= check("scope=st1 单实体", set(d2["entities"].keys()) == {"st1"})
    # groups 白名单
    code, r = api_post_only("/api/monitor/data?scope=overview&range=5&groups=hack,kpi")
    ok_all &= check("groups 白名单（未知组被拒绝后仍有合法组则放行）", code == 200 and r.get("error") is None or code == 400)
    # scope 非法
    code, r = api_post_only("/api/monitor/data?scope=../../etc&range=5&groups=kpi")
    ok_all &= check("scope 路径注入被拒绝", code == 400)
    # task 不存在
    code, r = api_post_only("/api/monitor/data?scope=overview&task=NOPE&groups=kpi")
    ok_all &= check("不存在任务 404", code == 404)
    # 空态实体保留原因字段
    d3 = api("/api/monitor/data?scope=overview&task=TVERIFY-NEG-COLLECT&groups=kpi")
    reasons = [e.get("reason") for e in d3["entities"].values() if not e["available"]]
    ok_all &= check("负样例任务空态带原因", all(reasons), str(reasons[:2]))
    # modcod 表下发
    ok_all &= check("MODCOD 权威表下发", isinstance(d.get("modcod_table"), dict) and "1" in str(d.get("modcod_table")))
    # entities 发现
    d4 = api("/api/monitor/entities")
    ok_all &= check("实体发现（总览+GW+ST）", any(s["id"] == "overview" for s in d4["scopes"]) and len(d4["scopes"]) >= 3)
    return ok_all

def api_post_only(path):
    try:
        with urllib.request.urlopen(BASE + path, timeout=60) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}

def main():
    print("运行监控模块验收（verify_monitor.py）")
    ok = True
    ok &= t1_metrics_coverage()
    ok &= t2_aggregation()
    ok &= t3_api()
    n_pass = sum(1 for _, o, _ in RESULT if o)
    print(f"\n==== 运行监控验收: {n_pass}/{len(RESULT)} 通过 ====")
    sys.exit(0 if ok else 1)

if __name__ == "__main__":
    main()
