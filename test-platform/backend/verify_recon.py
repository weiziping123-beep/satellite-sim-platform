#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""返向 ALOHA 流量对账专项核算工具（verify_recon.py）

背景（2026-10-20 专项验证）：
  旧口径三缺口导致对账差额不可分解——
  ① st_send（l2_to_sat_after_sched）只计 DvbFifo 出队字节：重传（不过 FIFO）与
     CRDSA 副本（复制在 addPacketInFrames）均不计入；
  ② 容量拒绝只有包计数（aloha.capacity_drops），cap_est 用固定片长 771B 估算字节；
  ③ GW 到达/准入/去重/REJECT 无字节探针。
  引擎已补 18 个真实字节探针（md5 f1e90b95），本脚本逐秒拉平 ST(53ms)/GW(1s) 采样，
  输出逐秒 CSV 与累计对账报告，重算旧口径"窗口均值 |差额|/发送"占比并给出真实口径版本。

用法：
  python3 backend/verify_recon.py --tag low150 \
      --w1 "2026-10-20 11:10:25" --w2 "2026-10-20 11:11:59" [--st st1]
  可选: --csv-dir DIR --report-dir DIR（默认 reports/recon-<date>/）
"""
import argparse
import csv
import datetime
import os
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG = os.path.join(os.path.dirname(BASE), "opensandLogs")

SALOHA_HDR_BYTES = 19  # 实证（场景1: 20,102B ÷ 1058 admitted 分片 = 19.0）：
                       # 17B saloha_data_hdr_t(packed) + 2B 单副本 TS 数组

ST_COLS = {
    "tx_first": "aloha.tx_first_bytes.be",
    "tx_retx": "aloha.tx_retx_bytes.be",
    "tx_dup": "aloha.tx_dup_bytes.be",
    "st_send": "spot_6.st.throughputs.l2_to_sat_after_sched.total",  # 旧口径（Kbps 速率）
    "wait": "aloha.wait.be",
    "retx_queue": "aloha.retx_queue.pkts",
    "fifo_kb": "spot_6.st.queue_size.capacity.be",
    "qloss": "spot_6.st.queue_loss.packets.be",
    "drops": "aloha.drops.be",
    "drop_bytes": "aloha.drop_bytes.be",
    "retrans": "aloha.retransmissions.be",
}
GW_COLS = {
    "rx_bytes": "aloha.rx_bytes.premium",
    "rx_pkts": "aloha.rx_pkts.premium",
    "adm_bytes": "aloha.admitted_bytes.premium",
    "adm_pkts": "aloha.admitted_pkts.premium",
    "cap_bytes": "aloha.cap_drop_bytes.premium",
    "cap_pkts": "aloha.capacity_drops.premium",
    "dup_pkts": "aloha.dup_drop_pkts.premium",
    "dup_bytes": "aloha.dup_drop_bytes.premium",
    "sim_pkts": "aloha.sim_drop_pkts.premium",
    "sim_bytes": "aloha.sim_drop_bytes.premium",
    "rej_pkts": "aloha.reject_pkts.total",
    "rej_bytes": "aloha.reject_bytes.total",
    "pdu_bytes": "aloha.pdu_done_bytes.premium",
    "pdu_pkts": "aloha.pdu_done_pkts.premium",
    "bfail_pkts": "aloha.build_fail_pkts.premium",
    "evc": "evc_throughput.default",  # Kbps（LAN 双向）
    "inj_std": ["spot_6.gw.standard.throughputs.l2_to_sat_before_sched.%s" % q
                for q in ("be", "af", "ef", "sig", "nm")],
    "inj_prem": ["spot_6.gw.premium.throughputs.l2_to_sat_before_sched.%s" % q
                 for q in ("be", "af", "ef", "sig", "nm")],
}
# ST 各列的 1s 桶聚合方式: sum=计数求和(字节/包), avg=速率均值(Kbps), last=瞬时存量
ST_AGG = {"tx_first": "sum", "tx_retx": "sum", "tx_dup": "sum", "st_send": "avg",
          "wait": "last", "retx_queue": "last", "fifo_kb": "last",
          "qloss": "sum", "drops": "sum", "drop_bytes": "sum", "retrans": "sum"}


def load_csv(path):
    with open(path, newline="") as f:
        rows = list(csv.reader(f, delimiter=";"))
    hdr = [h.split(" (")[0].strip() for h in rows[0]]
    return hdr, rows[1:]


def col(rows, hdr, names, w1, w2, agg="sum"):
    """窗口内取列并按 1 秒桶聚合 → {bucket_sec: value}（速率列 avg/均值，计数 sum，存量 last）"""
    if isinstance(names, str):
        names = [names]
    out = {}
    for name in names:
        if name not in hdr:
            continue
        i = hdr.index(name)
        for r in rows:
            t = r[0][:19]
            if not (w1 <= t <= w2) or r[i] == "":
                continue
            v = float(r[i])
            if agg == "sum":
                out[t] = out.get(t, 0.0) + v
            elif agg == "avg":
                s, n = out.get(t, (0.0, 0))
                out[t] = (s + v, n + 1)
            else:  # last
                out[t] = v
    if agg == "avg":
        return {t: s / n for t, (s, n) in out.items()}
    return out


def bucket_axis(w1, w2):
    t = datetime.datetime.strptime(w1, "%Y-%m-%d %H:%M:%S")
    end = datetime.datetime.strptime(w2, "%Y-%m-%d %H:%M:%S")
    out = []
    while t <= end:
        out.append(t.strftime("%Y-%m-%d %H:%M:%S"))
        t += datetime.timedelta(seconds=1)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True, help="场景标识，用于文件名")
    ap.add_argument("--st", default="st1", choices=["st1", "st2"])
    ap.add_argument("--w1", required=True, help="窗口起 YYYY-MM-DD HH:MM:SS")
    ap.add_argument("--w2", required=True, help="窗口止 YYYY-MM-DD HH:MM:SS（含）")
    ap.add_argument("--cap-frag-bytes", type=float, default=771.0,
                    help="旧口径 cap_est 折算片长（默认 771B，页面同款）")
    ap.add_argument("--csv-dir", default=None)
    ap.add_argument("--report-dir", default=None)
    args = ap.parse_args()

    st_path = os.path.join(LOG, "st", "%s_0.csv" % args.st)
    gw_path = os.path.join(LOG, "gw", "gw6_0.csv")
    s_hdr, s_rows = load_csv(st_path)
    g_hdr, g_rows = load_csv(gw_path)

    axis = bucket_axis(args.w1, args.w2)
    S, G = {}, {}
    for k, c in ST_COLS.items():
        S[k] = col(s_rows, s_hdr, c, args.w1, args.w2, ST_AGG[k])
    for k, c in GW_COLS.items():
        agg = "sum" if k not in ("evc",) else "avg"
        G[k] = col(g_rows, g_hdr, c, args.w1, args.w2, agg)

    def at(d, t):
        return d.get(t)

    # 逐秒表
    per = []
    for t in axis:
        txf = at(S["tx_first"], t) or 0.0
        txr = at(S["tx_retx"], t) or 0.0
        txd = at(S["tx_dup"], t) or 0.0
        st_send = at(S["st_send"], t)  # Kbps（可能缺行 → None）
        rx = at(G["rx_bytes"], t) or 0.0
        adm = at(G["adm_bytes"], t) or 0.0
        capb = at(G["cap_bytes"], t) or 0.0
        capp = at(G["cap_pkts"], t) or 0.0
        evc = at(G["evc"], t)
        inj = 0.0
        for d in (G["inj_std"], G["inj_prem"]):
            v = at(d, t)
            if v:
                inj += v
        deliver = max(0.0, evc - inj) if evc is not None else None
        pdu = at(G["pdu_bytes"], t) or 0.0
        tx_total = txf + txr + txd
        cap_est = capp * args.cap_frag_bytes * 8.0 / 1000.0
        resid_old = (st_send - deliver - cap_est) if (st_send is not None and deliver is not None) else None
        resid_new = (tx_total * 8.0 / 1000.0 - (deliver or 0.0) - capb * 8.0 / 1000.0) if deliver is not None else None
        per.append({
            "t": t, "tx_first_Kbps": txf * 8 / 1000, "tx_retx_Kbps": txr * 8 / 1000,
            "tx_dup_Kbps": txd * 8 / 1000, "tx_total_Kbps": tx_total * 8 / 1000,
            "st_send_Kbps_old": st_send, "wait_pkts": at(S["wait"], t) or 0,
            "retx_queue": at(S["retx_queue"], t) or 0, "fifo_kb": at(S["fifo_kb"], t) or 0,
            "qloss_pkts": at(S["qloss"], t) or 0, "drops_pkts": at(S["drops"], t) or 0,
            "drop_bytes": at(S["drop_bytes"], t) or 0.0, "retrans": at(S["retrans"], t) or 0.0,
            "rx_Kbps": rx * 8 / 1000, "rx_pkts": at(G["rx_pkts"], t) or 0,
            "admitted_Kbps": adm * 8 / 1000, "admitted_pkts": at(G["adm_pkts"], t) or 0,
            "cap_drop_Kbps_real": capb * 8 / 1000, "cap_drop_pkts": capp,
            "cap_est_Kbps_old": cap_est,
            "dup_drop_pkts": at(G["dup_pkts"], t) or 0, "sim_drop_pkts": at(G["sim_pkts"], t) or 0,
            "reject_pkts": at(G["rej_pkts"], t) or 0,
            "pdu_done_Kbps": pdu * 8 / 1000, "pdu_done_pkts": at(G["pdu_pkts"], t) or 0,
            "build_fail_pkts": at(G["bfail_pkts"], t) or 0,
            "gw_deliver_Kbps": deliver, "resid_old_Kbps": resid_old, "resid_new_Kbps": resid_new,
        })

    tot = lambda k: sum(r[k] or 0 for r in per)
    # 字节级累计（速率列 ×1s 即字节/8：逐秒 Kbps 值 ×1000/8）
    sumB = lambda k: sum((r[k] or 0) * 1000 / 8 for r in per)
    T = {
        "tx_first": sumB("tx_first_Kbps"), "tx_retx": sumB("tx_retx_Kbps"),
        "tx_dup": sumB("tx_dup_Kbps"), "tx_total": sumB("tx_total_Kbps"),
        "st_send_old": sumB("st_send_Kbps_old"),
        "rx": sumB("rx_Kbps"), "admitted": sumB("admitted_Kbps"),
        "cap_drop_real": sumB("cap_drop_Kbps_real"),
        "cap_est_old": sumB("cap_est_Kbps_old"),
        "dup_drop": tot("dup_drop_pkts") * 0,  # 字节版另行求和
        "pdu_done": sumB("pdu_done_Kbps"),
        "gw_deliver": sumB("gw_deliver_Kbps"),
        "qloss_pkts": tot("qloss_pkts"), "drops_pkts": tot("drops_pkts"),
        "drop_bytes": tot("drop_bytes"), "rx_pkts": tot("rx_pkts"),
        "admitted_pkts": tot("admitted_pkts"), "cap_drop_pkts": tot("cap_drop_pkts"),
        "pdu_done_pkts": tot("pdu_done_pkts"), "reject_pkts": tot("reject_pkts"),
        "dup_pkts": tot("dup_drop_pkts"), "sim_pkts": tot("sim_drop_pkts"),
        "build_fail": tot("build_fail_pkts"), "retrans": tot("retrans"),
    }
    # dup/sim/reject 字节
    dup_b = {t: v for t, v in col(g_rows, g_hdr, "aloha.dup_drop_bytes.premium", args.w1, args.w2).items()}
    sim_b = {t: v for t, v in col(g_rows, g_hdr, "aloha.sim_drop_bytes.premium", args.w1, args.w2).items()}
    rej_b = {t: v for t, v in col(g_rows, g_hdr, "aloha.reject_bytes.total", args.w1, args.w2).items()}
    T["dup_drop_bytes"] = sum(dup_b.values())
    T["sim_drop_bytes"] = sum(sim_b.values())
    T["reject_bytes"] = sum(rej_b.values())

    hdr_overhead = SALOHA_HDR_BYTES * T["admitted_pkts"]
    orphan = T["admitted"] - hdr_overhead - T["pdu_done"]  # 孤片滞留（推算）
    air_loss = T["tx_total"] - T["rx"]  # 空口损耗 = ST 发送 − GW 到达

    # 占比（旧公式: 活跃秒 |resid_old| / Σst_send；活跃= st_send>1Kbps）
    act_old = [(abs(r["resid_old_Kbps"]), r["st_send_Kbps_old"]) for r in per
               if r["resid_old_Kbps"] is not None and (r["st_send_Kbps_old"] or 0) > 1.0]
    ratio_old = (sum(a for a, _ in act_old) / sum(b for _, b in act_old) * 100) if act_old and sum(b for _, b in act_old) > 0 else None
    act_new = [(abs(r["resid_new_Kbps"]), r["tx_total_Kbps"]) for r in per
               if r["resid_new_Kbps"] is not None and (r["tx_total_Kbps"] or 0) > 1.0]
    ratio_new = (sum(a for a, _ in act_new) / sum(b for _, b in act_new) * 100) if act_new and sum(b for _, b in act_new) > 0 else None

    # 输出目录
    day = args.w1[:10].replace("-", "")
    csv_dir = args.csv_dir or os.path.join(BASE, "reports", "recon-%s" % day)
    rep_dir = args.report_dir or csv_dir
    os.makedirs(csv_dir, exist_ok=True)
    csv_path = os.path.join(csv_dir, "per-second-%s.csv" % args.tag)
    rep_path = os.path.join(rep_dir, "recon-%s.md" % args.tag)

    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(per[0].keys()))
        w.writeheader()
        w.writerows(per)

    kb = lambda b: round(b * 8 / 1000, 1)
    K = lambda b: "%.0fB" % b
    lines = []
    A = lines.append
    A("# 返向 ALOHA 流量对账报告 · %s" % args.tag)
    A("")
    A("- 窗口：%s ~ %s（%d 秒），数据源：st CSV(53ms 行，1s 桶) + gw CSV(1s 行)，全部真实探针累计" % (args.w1, args.w2, len(per)))
    A("- 引擎：opensand md5 f1e90b95（含 18 个对账账本探针）；分片头 %dB/片（17B struct + 2B 单副本 TS，场景1 实证）" % (SALOHA_HDR_BYTES,))
    A("")
    A("## 一、逐级账本（窗口累计，字节）")
    A("")
    A("| 环节 | 量 | 值 |")
    A("|---|---|---|")
    A("| ST 输入层 | ST FIFO 入队丢弃（未上空口） | %d 包 |" % T["qloss_pkts"])
    A("| ST 发射 | 首次发射 tx_first | %s (%s Kbps 均值) |" % (K(T["tx_first"]), kb(T["tx_first"] / len(per))))
    A("| ST 发射 | 重传发射 tx_retx | %s |" % K(T["tx_retx"]))
    A("| ST 发射 | 副本发射 tx_dup | %s |" % K(T["tx_dup"]))
    A("| ST 发射 | **真实空口合计** | **%s** |" % K(T["tx_total"]))
    A("| ST 发射 | 旧口径 st_send（DvbFifo 出队，缺重传/副本） | %s |" % K(T["st_send_old"]))
    A("| ST 发射 | 重试耗尽丢弃 drops | %d 包 / %s |" % (T["drops_pkts"], K(T["drop_bytes"])))
    A("| GW 到达 | rx_bytes | %s |" % K(T["rx"]))
    A("| GW 分类 | admitted（准入，含头） | %s / %d 分片 |" % (K(T["admitted"]), T["admitted_pkts"]))
    A("| GW 分类 | cap_drop（容量拒绝，真实字节） | %s / %d 分片 |" % (K(T["cap_drop_real"]), T["cap_drop_pkts"]))
    A("| GW 分类 | dup_drop / sim_drop / REJECT | %s / %s / %s |" % (K(T["dup_drop_bytes"]), K(T["sim_drop_bytes"]), K(T["reject_bytes"])))
    A("| GW 重组 | pdu_done（净荷交付上层） | %s / %d PDU |" % (K(T["pdu_done"]), T["pdu_done_pkts"]))
    A("| GW 重组 | build 失败 | %d PDU |" % T["build_fail"])
    A("| GW 交付 | gw_deliver = evc − 前向注入（LAN 层） | %s |" % K(T["gw_deliver"]))
    A("")
    A("## 二、等式校验（同窗口累计，真实字节）")
    A("")
    A("1. **空口段**：tx_total − rx = %s（%s）" % (K(air_loss), "零损耗/仅窗口边界在途" if abs(air_loss) < T["tx_total"] * 0.02 else "**存在未解释空口损耗**"))
    A("2. **GW 分类（互斥完备）**：admitted + cap_drop + dup + sim + reject = %s vs rx = %s → 差 %s" % (
        K(T["admitted"] + T["cap_drop_real"] + T["dup_drop_bytes"] + T["sim_drop_bytes"] + T["reject_bytes"]),
        K(T["rx"]),
        K(T["admitted"] + T["cap_drop_real"] + T["dup_drop_bytes"] + T["sim_drop_bytes"] + T["reject_bytes"] - T["rx"])))
    A("3. **重组段**：admitted − 头开销(%d×%dB=%s) − 孤片滞留(推算=%s) − build_fail净荷(未测,标记未知) = pdu_done %s" % (
        T["admitted_pkts"], SALOHA_HDR_BYTES, K(hdr_overhead), K(orphan), K(T["pdu_done"])))
    A("4. **LAN 段**：pdu_done %s vs gw_deliver %s → 差 %s（管道在途 + LAN 适配采样窗差）" % (
        K(T["pdu_done"]), K(T["gw_deliver"]), K(T["pdu_done"] - T["gw_deliver"])))
    A("")
    A("## 三、差额分解与占比重算")
    A("")
    A("- 旧口径残差公式（页面同款）：resid_old = st_send − gw_deliver − cap_est(%.0fB 折算) ；占比 = Σ|resid_old| / Σst_send（活跃秒）" % args.cap_frag_bytes)
    A("  - **本窗口旧口径占比 = %s**" % ("%.1f%%" % ratio_old if ratio_old is not None else "无样本"))
    A("- 新口径残差：resid_new = tx_total − gw_deliver − cap_drop(真实字节) ；占比 = Σ|resid_new| / Σtx_total（活跃秒）")
    A("  - **本窗口新口径占比 = %s**" % ("%.1f%%" % ratio_new if ratio_new is not None else "无样本"))
    A("- 旧→新差异的可归因成分（同窗口）：")
    A("  - 重传发射缺失：tx_retx = %s（旧 st_send 完全不含）" % K(T["tx_retx"]))
    A("  - 容量拒绝估算差：cap_est(%s) vs cap_drop 真实(%s) → 估算偏差 %s" % (
        K(T["cap_est_old"]), K(T["cap_drop_real"]), K(T["cap_est_old"] - T["cap_drop_real"])))
    A("  - 分片头开销（ST 侧含头、LAN 侧无头）：%s（%dB × %d admitted 分片）" % (K(hdr_overhead), SALOHA_HDR_BYTES, T["admitted_pkts"]))
    A("  - GW 侧孤片滞留（不完整 PDU 已纳分片滞留重组缓存，推算）：%s" % K(orphan))
    A("  - ST 侧 FIFO 入队丢弃（未上空口，不在任何空口等式中）：%d 包" % T["qloss_pkts"])
    A("  - 无法直接测得、标记为未知：build 失败净荷字节（仅包数探针 %d 个）；空口在途（跨窗口边界，±RTT≈0.6s）" % T["build_fail"])
    A("")
    A("## 四、残余（窗口末队列状态）")
    A("")
    last = per[-1]
    A("- 窗口末秒 ST：wait=%d 包、retx_queue=%d、FIFO=%s kb" % (last["wait_pkts"], last["retx_queue"], last["fifo_kb"]))
    A("- 排空判定：以上归零即排空完成；非零则残余仍在管道中")
    A("")
    A("## 五、逐秒明细")
    A("")
    A("见 `%s`（UTF-8 BOM，%d 行）" % (os.path.relpath(csv_path, BASE), len(per)))
    report = "\n".join(lines)
    with open(rep_path, "w", encoding="utf-8") as f:
        f.write(report)
    print("CSV  :", csv_path)
    print("报告 :", rep_path)
    print("---- 摘要 ----")
    for k in ("tx_total", "st_send_old", "tx_retx", "rx", "admitted", "cap_drop_real", "pdu_done", "gw_deliver"):
        print("%-16s %10.0f B" % (k, T[k]))
    print("旧口径占比 %.1f%%  新口径占比 %.1f%%" % (ratio_old or -1, ratio_new or -1))
    print("孤片滞留(推算) %.0fB  FIFO入队丢弃 %d 包" % (orphan, T["qloss_pkts"]))


if __name__ == "__main__":
    main()
