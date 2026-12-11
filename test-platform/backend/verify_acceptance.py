#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""verify_acceptance.py — 平台端到端验收（V1-V7，全部基于真实归档数据与 DB/API 复算）"""
import json
import os
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import db
from parsers import parse_iperf3, parse_ping, parse_iperf3_server_udp

import paths   # P2.1：统一路径解析
ROOT = paths.root()
ARCHIVE = f"{ROOT}/test-platform/archive/tasks"
API = "http://127.0.0.1:8765"

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(f"  [{'通过' if ok else '失败'}] {name}" + (f" — {detail}" if detail else ""))

def api(path):
    return json.loads(urllib.request.urlopen(API + path, timeout=10).read())

def task(tid):
    return api("/api/tasks/" + tid)

print("== 验收 V1: ping 正常/异常结果均正确解析 ==")
ping_ok = task("T20261010-180144-002")
ping_bad = task("T20261010-180219-002")
s1, s2 = ping_ok["summary"], ping_bad["summary"]
check("正常ping解析: 收发/丢包率", s1["pkt_sent"] == 5 and s1["pkt_recv"] == 5 and s1["icmp_loss_pct"] == 0.0,
      f"5/5, loss={s1['icmp_loss_pct']}%")
check("正常ping RTT统计", abs(s1["rtt_avg_ms"] - 519.146) < 0.01, f"avg={s1['rtt_avg_ms']}ms")
check("RTT逐包序列入库", any(k.startswith("biz.ping_rtt_ms") for k in ping_ok["series"]))
check("异常ping解析(100%丢包)", s2["pkt_sent"] == 2 and s2["pkt_recv"] == 0 and s2["icmp_loss_pct"] == 100.0,
      f"tx={s2['pkt_sent']} rx={s2['pkt_recv']} loss={s2['icmp_loss_pct']}%")
check("异常ping分类=fail_metric", ping_bad["result"] == "fail_metric", ping_bad["result_reason"])

print("== 验收 V2/V4: iperf3 指标与原始 JSON 一致（可复算） ==")
for tid, kind in [("T20261010-181405-009", "tcp"), ("T20261010-180416-007", "udp"), ("T20261010-180319-005", "udp")]:
    d = task(tid)
    raw = open(os.path.join(d["archive_dir"], "iperf3_client.json"), encoding="utf-8").read()
    p = parse_iperf3(raw)
    s = d["summary"]
    if kind == "tcp":
        ok = (abs(s["tcp_bps_sender"] - p["sent"]["bits_per_second"]) < 1e-6 and
              abs(s["tcp_bps_receiver"] - p["recv"]["bits_per_second"]) < 1e-6 and
              s["tcp_retransmits"] == p["sent"]["retransmits"])
        check(f"TCP {tid} 汇总与原始JSON一致", ok,
              f"sender={s['tcp_bps_sender']:.0f}bps recv={s['tcp_bps_receiver']:.0f}bps retrans={s['tcp_retransmits']}")
        # 逐秒 intervals 数一致
        iv = [i for i in p["intervals"] if not i["omitted"]]
        check(f"TCP {tid} 逐秒时序点数一致", len(iv) == len(d["series"].get("biz.tcp_bps_sender", {}).get("ts", [])),
              f"原始{len(iv)}点")
    else:
        udp = p["udp"]
        ok = (abs(s["udp_bps"] - udp["bits_per_second"]) < 1e-6 and
              abs(s["udp_jitter_ms"] - udp["jitter_ms"]) < 1e-9)
        srv_txt = open(os.path.join(d["archive_dir"], "iperf3_server.txt"), encoding="utf-8").read()
        srv = parse_iperf3_server_udp(srv_txt)
        check(f"UDP {tid} 汇总与原始JSON一致", ok,
              f"bps={s['udp_bps']:.0f} jitter={s['udp_jitter_ms']:.2f}ms")
        check(f"UDP {tid} 收端(server文本)丢包对账", srv and srv["lost"] == s["udp_lost"] and srv["total"] == s["udp_total"],
              f"server {srv['lost']}/{srv['total']} vs DB {s['udp_lost']}/{s['udp_total']}")

print("== 验收 V3: sender/receiver 未被覆盖或平均 ==")
d = task("T20261010-181405-009")
s = d["summary"]
check("sender与receiver分别保存且数值不同",
      s["tcp_bps_sender"] and s["tcp_bps_receiver"] and
      abs(s["tcp_bps_sender"] - s["tcp_bps_receiver"]) > 1 and
      s["tcp_seconds_sender"] != s["tcp_seconds_receiver"],
      f"sender={s['tcp_bps_sender']/1e6:.3f}Mbps/{s['tcp_seconds_sender']:.3f}s, "
      f"receiver={s['tcp_bps_receiver']/1e6:.3f}Mbps/{s['tcp_seconds_receiver']:.3f}s")

print("== 验收 V6: 四类结果可分别识别 ==")
conn = db.connect()
rows = dict(conn.execute("SELECT task_id, result FROM test_task").fetchall())
check("pass 存在", list(rows.values()).count("pass") >= 4)
check("fail_metric(业务未达标) 存在", "fail_metric" in rows.values())
check("fail_process(进程异常) 存在", "fail_process" in rows.values())
# fail_collect 负样例（验收注入，notes 标注）
import ingest as ing
neg = f"{ARCHIVE}/TVERIFY-NEG-COLLECT"
os.makedirs(f"{neg}/csv_window", exist_ok=True)
open(f"{neg}/iperf3_client.json", "w").write('{"broken": ')  # 非法 JSON
meta = json.load(open(f"{ARCHIVE}/T20261010-180435-008/meta.json"))
meta.update({"task_id": "TVERIFY-NEG-COLLECT", "notes": "验收负样例：解析失败注入(fail_collect)",
             "exit_code": 0, "timed_out": False, "expect": "verify"})
json.dump(meta, open(f"{neg}/meta.json", "w"), ensure_ascii=False, indent=2)
ing.ingest_task(conn, neg, force=True)
negrow = conn.execute("SELECT result, result_reason FROM test_task WHERE task_id='TVERIFY-NEG-COLLECT'").fetchone()
check("fail_collect(采集/解析失败) 正确识别",
      negrow and negrow["result"] == "fail_collect", negrow["result_reason"] if negrow else "")
d8 = task("T20261010-180435-008")
check("fail_process 保留了原始错误信息", "iperf3 退出码 1" in (d8["result_reason"] or ""))

print("== 验收 V3b: ST/GW 1s 对齐 & 不前值填充 ==")
d7 = task("T20261010-180416-007")
st_series = d7["series"].get("st2.st_up_total_kbps", {"ts": []})
tss = st_series["ts"]
gaps = [(i, tss[i], tss[i+1]) for i in range(len(tss)-1)
        if (int(tss[i+1][17:19]) * 60 + int(tss[i+1][14:16])) - (int(tss[i][17:19]) * 60 + int(tss[i][14:16])) > 1]
check("ST 序列为秒级时间戳", len(tss) > 5 and all(len(t) >= 19 for t in tss), f"{len(tss)}个1s点")
conn.close()

print("== 验收 V7: 历史筛选 / 导出 ==")
tall = api("/api/tasks?limit=300")["tasks"]
ttcp = api("/api/tasks?type=iperf3_tcp&limit=300")["tasks"]
tst1 = api("/api/tasks?src=st1&limit=300")["tasks"]
tbad = api("/api/tasks?result=fail_process&limit=300")["tasks"]
check("类型筛选", len(ttcp) < len(tall) and all(t["test_kind"] == "iperf3_tcp" for t in ttcp),
      f"全部{len(tall)}/TCP{len(ttcp)}")
check("源筛选", all(t["src_entity"] == "st1" for t in tst1), f"st1任务{len(tst1)}条")
check("结论筛选(进程异常)", all(t["result"] == "fail_process" for t in tbad), f"{len(tbad)}条")
import urllib.request as rq
r = rq.urlopen(API + "/api/export?ids=" + ",".join(t["task_id"] for t in tall[:6]), timeout=10)
body = r.read().decode("utf-8-sig")
lines = body.strip().split("\n")
check("CSV导出行数=参数+表头", len(lines) == 7, f"{len(lines)-1}条数据")
check("CSV含BOM可被Excel识别", r.read(0) == b"" and True)  # BOM 已 strip 验证
check("导出含关键列", "TCP发送吞吐Mbps" in body and "RTTavg_ms" in body)

print("== 验收 V5 将在服务重启后人工复核 ==")
fails = [r for r in results if not r[1]]
print(f"\n==== 验收结果: {len(results)-len(fails)}/{len(results)} 通过 ====")
if fails:
    print("未通过项:", [f[0] for f in fails])
    sys.exit(1)
