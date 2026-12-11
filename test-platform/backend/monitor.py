# -*- coding: utf-8 -*-
"""
monitor.py — 「运行监控」指标元数据与取数模块
====================================
审计结论（来源：OpenSAND 8.2.0 源码 + 实测 CSV；详见 docs/metrics-audit.md）

1. 列前缀: "spot_6.{gw|st}." = spot 编号 + 实体类型名（OpenSandCore.cpp:130 generateProbePrefix）。
   实体归属由 CSV 文件本身决定（gw6_0.csv / st1_0.csv / st2_0.csv），列名不区分 ST-1/ST-2。
   GW 侧类别标签 "standard." = 终端分组(category)标签（SpotDownward.cpp:852 terminal_affectation），
   GW 的该组统计为 spot 级聚合（全网关），非单终端。
2. 采样机制: Probe::put 在统计周期内按注册规则聚合（opensand-output/src/Probe.h:98-131，
   SAMPLE_LAST/AVG/SUM/MAX），CSV 每行 = 一次 flush。
   GW: 每 SoF(~53ms) put 一次；CSV 实测中位行间隔 ≈106ms（2026-11-05 实测，配置 statistics=53ms
   → 每行约 2 个统计周期 ≈4 个超帧；SAMPLE_LAST 行值=周期末最后超帧值）；
   ST: 每 SoF(≈53ms) 一行，每行 = 单周期值。跨实体对齐用 1 秒桶（ST 桶内 ~19 行按规则聚合）。
3. 计数器类型: 平台所有计数字段均为「区间计数」或「周期状态」，无跨周期累计值——
   DvbFifo::getStatsCxt 取值后立即 resetStats（DvbFifo.cpp:335-348）；
   request_number 在 put 后清零（DamaCtrlRcs2Legacy.cpp:178-179）。

kind（聚合类型）:
  state  周期末状态量（队列占用/当前分配/终端数）→ 1s 桶取 last
  rate   区间平均速率（吞吐类 Kbits/s）→ 桶内 mean（ST 等间隔行 ≈ 时间加权）
  count  区间计数（丢弃/请求次数）→ 桶内 sum（跨桶窗口合计=sum of 桶）
  maxval 周期内最大值（衰减 SAMPLE_MAX）→ 桶内 max
  enum   离散状态（MODCOD 索引，SAMPLE_LAST）→ 桶 last；值 0 = 无事件（画空隙，不画 0）
  perf   周期间隔测量（帧/超帧间隔 ms）→ 桶内 mean
  ref    仿真配置/EVC 参考（不入时序，仅返回最新值）
"""
import os
import glob
import math
import threading
from datetime import datetime, timedelta

from parsers import read_probe_csv

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import paths   # P2.1：统一路径解析（env 校验 + 自动推断 + fail-fast）
OPENSAND = paths.root()
LOGS = os.path.join(OPENSAND, "opensandLogs")
TASKS = os.path.join(ROOT, "archive", "tasks")

# fix 2026-11-09 TerminalLifecycle（doc 01 §5.2 / doc 05）：实体集合目录发现——
# 目录即实体（与特权代理 st_dirs/platform.read_entity_ids 同口径），st1/st2 断言与
# 登记表原样保留，新增终端（stN，N≥3）动态纳入；删除后目录移除自然退出集合。
import re as _re
_ST_DIR_RE = _re.compile(r"st\d+$")


def _discover_st_keys():
    try:
        et2 = os.path.join(OPENSAND, "ethernet2")
        return sorted((d for d in os.listdir(et2)
                       if _ST_DIR_RE.fullmatch(d) and os.path.isdir(os.path.join(et2, d))),
                      key=lambda d: int(d[2:]))
    except OSError:
        return ["st1", "st2"]


ST_KEYS = _discover_st_keys()
ST_TAL_IDS = tuple(int(k[2:]) for k in ST_KEYS)


def refresh_entity_sets():
    """目录集合变更后重扫（新增/删除流程完成时由注册表模块调用；进程重启也会重扫）。

    P3-H1 修复（2026-11-27）：此前仅刷新 ST_KEYS，不重建按实体键控的映射表；
    运行期新增终端（如 ST-4）后 ST_KEYS 已含新键而 LIVE_CSV 缺键，
    /api/monitor/data 的 collect() 直接 KeyError → 全量 500（实测：新增终端后四图空白）。
    改为同步重建 LIVE_CSV / TASK_CSV / CONFDIR（clear 保对象引用不变）。"""
    global ST_KEYS, ST_TAL_IDS
    ST_KEYS = _discover_st_keys()
    ST_TAL_IDS = tuple(int(k[2:]) for k in ST_KEYS)
    LIVE_CSV.clear()
    LIVE_CSV["gw6"] = os.path.join(LOGS, "gw", "gw6_0.csv")
    TASK_CSV.clear()
    TASK_CSV["gw6"] = "gw6.csv"
    CONFDIR.clear()
    CONFDIR["gw6"] = "gw"
    for _k in ST_KEYS:
        LIVE_CSV[_k] = os.path.join(LOGS, "st", f"{_k}_0.csv")
        TASK_CSV[_k] = f"{_k}.csv"
        CONFDIR[_k] = _k


# live 实体 → 运行 CSV 路径；任务模式 → csv_window 快照文件名
# （仅 gw+st：sat CSV 实测仅表头 5 字节，历史口径不入监控面，见 platform.SOURCE_AVAILABILITY）
LIVE_CSV = {"gw6": os.path.join(LOGS, "gw", "gw6_0.csv")}
for _k in ST_KEYS:
    LIVE_CSV[_k] = os.path.join(LOGS, "st", f"{_k}_0.csv")
TASK_CSV = {"gw6": "gw6.csv"}
CONFDIR = {"gw6": "gw"}
for _k in ST_KEYS:
    TASK_CSV[_k] = f"{_k}.csv"
    CONFDIR[_k] = _k

# ----------------------------------------------------------------------
# 指标映射表（12 列中代码承载的部分；文档完整版由本表生成）
# (short, cn, group, dir, unit, kind, disp, chart, status, note)
#   group: fwd|ret|link|queue|loss|resource|modcod|perf|ref|kpi
#   dir  : fwd 前向 | ret 返向 | both | -
#   disp : core 首页核心 | secondary 折叠模块 | advanced 高级诊断 | ref 参考区
#   chart: line|multi|step|bar
#   status: verified(源码确认) | pending(待确认)
# ----------------------------------------------------------------------
_Q5 = ("be", "af", "ef", "sig", "nm")
_QCN = {"be": "尽力而为 BE", "af": "保证转发 AF", "ef": "加速转发 EF", "sig": "信令 SIG", "nm": "网管 NM"}

def _link_common():
    """GW/ST 共有 physical_layer 指标（注意: GW 与 ST 的 uplink/downlink 分属不同链路段）。"""
    return [
        ("phy.total_cn", "链路总 C/N（本实体接收视角）", "link", "both", "dB", "state", "core", "line", "verified",
         "块物理层 SAMPLE_LAST；接收方向合成的总 C/N（BlockPhysicalLayer.cpp:131）"),
        ("phy.uplink_attenuation", "上行衰减（本实体发射段）", "link", "both", "dB", "maxval", "secondary", "line", "verified",
         "SAMPLE_MAX，周期内最大衰减（GroundPhysicalChannel.cpp:195）"),
        ("phy.downlink_attenuation", "下行衰减（本实体接收段）", "link", "both", "dB", "maxval", "secondary", "line", "verified",
         "SAMPLE_MAX"),
        ("phy.uplink_clear_sky_condition", "发射段晴空条件基准", "link", "both", "dB", "state", "secondary", "line", "verified",
         "配置基准值，非实测 C/N（GroundPhysicalChannel.cpp:199）"),
        ("phy.downlink_clear_sky_condition", "接收段晴空条件基准", "link", "both", "dB", "state", "secondary", "line", "verified",
         "配置基准值"),
        ("phy.delay", "链路仿真时延（单向配置值读数）", "link", "both", "ms", "state", "secondary", "line", "verified",
         "非业务端到端 RTT（BlockPhysicalLayer.cpp:302）"),
        ("phy.drops", "物理层丢弃帧数（时延FIFO满）", "loss", "-", "frame number", "count", "core", "bar", "verified",
         "SAMPLE_SUM 区间计数（AttenuationHandler.cpp:138-143，注释明确 sum）"),
        ("phy.minimal_condition", "当前 MODCOD 解调所需最低 C/N", "link", "both", "dB", "maxval", "secondary", "line", "verified",
         "SAMPLE_MAX；当前帧 MODCOD 的解调门限（getMinimalCN，AttenuationHandler.cpp:203-206），"
         "用于 ACM 差错判定，不是链路实测 C/N"),
    ]

GW_METRICS = _link_common() + [
    ("up_forward_modcod.sent_modcod", "前向发送 MODCOD", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "GW 前向发送使用的 MODCOD（ForwardSchedulingS2.cpp:127）"),
    ("standard.throughputs.l2_to_sat_after_sched.total", "前向发送总速率（调度后）", "fwd", "fwd", "Kbits/s", "rate", "core", "line", "verified",
     "SAMPLE_AVG，GW 发射段 L2 吞吐（SpotDownward.cpp:813）"),
    ("standard.throughputs.l2_from_sat_placeholder", "", "", "", "", "", "", "", "", ""),  # 占位防误（GW 该列无 standard 前缀）
]
GW_METRICS = [m for m in GW_METRICS if m[2]] + [
    ("throughputs.l2_from_sat", "返向接收总速率", "ret", "ret", "Kbits/s", "rate", "core", "line", "verified",
     "SAMPLE_AVG，GW 接收段 L2 吞吐（SpotUpward.cpp:382；注意 GW 该列无 .total 后缀）"),
]
for _q in _Q5:
    GW_METRICS += [
        (f"standard.throughputs.l2_to_sat_after_sched.{_q}", f"前向发送速率·{_QCN[_q]}", "fwd", "fwd", "Kbits/s", "rate", "secondary", "line", "verified", "调度后分类速率"),
        (f"standard.throughputs.l2_to_sat_before_sched.{_q}", f"调度前速率·{_QCN[_q]}", "fwd", "fwd", "Kbits/s", "rate", "secondary", "line", "verified", "调度前分类速率（无原生 total）"),
        (f"standard.queue_size.capacity.{_q}", f"队列数据量·{_QCN[_q]}", "queue", "-", "kbits", "state", "secondary", "line", "verified",
         "周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量"),
        (f"standard.queue_size.packets.{_q}", f"队列包数·{_QCN[_q]}", "queue", "-", "Packets", "state", "secondary", "line", "verified", "周期末队列中包数"),
        (f"standard.queue_loss.packets.{_q}", f"队列丢弃包数·{_QCN[_q]}", "loss", "-", "Packets", "count", "secondary", "bar", "verified",
         "SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数"),
        (f"standard.queue_loss.rate.{_q}", f"队列丢弃速率·{_QCN[_q]}", "loss", "-", "Kbits/s", "rate", "secondary", "bar", "verified",
         "SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值"),
    ]
# fix 2026-10-20（T1 全列覆盖）：premium 组前向 FIFO/容量列补登记。premium 为返向随机接入
# 载波所属分组，GW 前向为其维护 carrier1 载波与独立 FIFO 统计，列结构与 standard 组同构。
for _q in _Q5:
    GW_METRICS += [
        (f"premium.throughputs.l2_to_sat_after_sched.{_q}", f"前向发送速率·Premium·{_QCN[_q]}", "fwd", "fwd", "Kbits/s", "rate", "secondary", "line", "verified", "调度后分类速率（premium 组）"),
        (f"premium.throughputs.l2_to_sat_before_sched.{_q}", f"调度前速率·Premium·{_QCN[_q]}", "fwd", "fwd", "Kbits/s", "rate", "secondary", "line", "verified", "调度前分类速率（premium 组，无原生 total）"),
        (f"premium.queue_size.capacity.{_q}", f"队列数据量·Premium·{_QCN[_q]}", "queue", "-", "kbits", "state", "secondary", "line", "verified", "周期末队列数据量（premium 组）"),
        (f"premium.queue_size.packets.{_q}", f"队列包数·Premium·{_QCN[_q]}", "queue", "-", "Packets", "state", "secondary", "line", "verified", "周期末队列包数（premium 组）"),
        (f"premium.queue_loss.packets.{_q}", f"队列丢弃包数·Premium·{_QCN[_q]}", "loss", "-", "Packets", "count", "secondary", "bar", "verified", "SAMPLE_SUM 区间计数（premium 组）"),
        (f"premium.queue_loss.rate.{_q}", f"队列丢弃速率·Premium·{_QCN[_q]}", "loss", "-", "Kbits/s", "rate", "secondary", "bar", "verified", "SAMPLE_SUM 周期求和后的丢弃速率（premium 组）"),
    ]
GW_METRICS += [
    ("premium.throughputs.l2_to_sat_after_sched.total", "前向发送总速率·Premium（调度后）", "fwd", "fwd", "Kbits/s", "rate", "secondary", "line", "verified", "SAMPLE_AVG（premium 组）"),
    ("premium.global.bbframe_number", "完成 BBFRAME 数·Premium（周期均值）", "perf", "fwd", "个", "rate", "advanced", "line", "verified", "SAMPLE_AVG（premium 组）"),
    ("premium.down/forward_capacity.carrier1.acm.available", "前向 carrier1 ACM·可用符号数（Premium）", "resource", "fwd", "Symbol number", "state", "advanced", "line", "verified", "SAMPLE_LAST（premium 组 carrier1，量纲非 Sym/s）"),
    ("premium.down/forward_capacity.carrier1.acm.remaining", "前向 carrier1 ACM·剩余符号数（Premium）", "resource", "fwd", "Symbol number", "state", "advanced", "line", "verified", "SAMPLE_LAST（premium 组 carrier1）"),
    ("premium.down/forward_capacity.total.available", "前向每帧总可用符号数·Premium", "resource", "fwd", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST（premium 组）"),
    ("premium.down/forward_capacity.total.remaining", "前向每帧总剩余符号数·Premium", "resource", "fwd", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST（premium 组）"),
    ("global.st_number", "当前注册终端数", "kpi", "-", "个", "state", "core", "line", "verified", "SAMPLE_LAST（DamaCtrl.cpp:190）"),
    ("global.cra_allocated", "CRA 已分配速率", "resource", "ret", "Kbits/s", "state", "core", "line", "verified", "SAMPLE_LAST（DamaCtrl.cpp:159）"),
    ("rbdc.rbdc_requested_capacity", "RBDC 请求速率", "resource", "ret", "Kbits/s", "state", "core", "line", "verified", "SAMPLE_LAST（DamaCtrl.cpp:145）"),
    ("rbdc.rbdc_allocated", "RBDC 已分配速率", "resource", "ret", "Kbits/s", "state", "core", "line", "verified", "SAMPLE_LAST（DamaCtrl.cpp:169）"),
    ("rbdc.rbdc_max", "RBDC 资源上限", "resource", "ret", "Kbits/s", "state", "core", "line", "verified", "SAMPLE_LAST（DamaCtrl.cpp:164）"),
    ("rbdc.rbdc_request_number", "RBDC 请求次数", "resource", "ret", "次", "count", "secondary", "bar", "verified",
     "区间计数：put 后清零（DamaCtrlRcs2Legacy.cpp:178）"),
    ("vbdc.vbdc_requested_capacity", "VBDC 请求数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified", "SAMPLE_LAST 当前值"),
    ("vbdc.vbdc_allocated", "VBDC 已分配数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified", "SAMPLE_LAST 当前值"),
    ("vbdc.vbdc_request_number", "VBDC 请求次数", "resource", "ret", "次", "count", "secondary", "bar", "verified", "区间计数（put 后清零）"),
    ("up/return_total_capacity.available", "返向每帧总可用符号数", "resource", "ret", "Symbols per frame", "state", "secondary", "line", "verified",
     "SAMPLE_LAST；量纲修复 2026-10-22：值实为每帧符号数（capacity_sym×载波数），原 Sym/s 标签系引擎单位标注错误（DamaCtrlRcs2.cpp:621）"),
    ("up/return_total_capacity.remaining", "返向每帧总剩余符号数", "resource", "ret", "Symbols per frame", "state", "secondary", "line", "verified",
     "SAMPLE_LAST；同上修复：每帧总量减 CRA/RBDC/VBDC/FCA 实分配帧符号数"),
    ("standard.up/return_capacity.total.available", "返向总资源·可用（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified",
     "SAMPLE_LAST（按分组）；量纲修复同上，返向帧 26.5ms"),
    ("standard.up/return_capacity.total.remaining", "返向总资源·剩余（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified",
     "SAMPLE_LAST；量纲修复 2026-10-22：原引擎从帧符号体积中扣减 Sym/s 速率（RBDC/VBDC）与 Kbps（FCA），致百万级负值已纠正"),
    ("standard.up/return_capacity.carrier0.available", "返向 carrier0·可用（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST；量纲修复同上"),
    ("standard.up/return_capacity.carrier0.remaining", "返向 carrier0·剩余（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST；量纲修复同上"),
    # 注：standard 组返向当前拓扑仅 carrier0（ethernet2 配置）；carrier1.* 仅多载波返向配置
    # 下出现。fix 2026-10-26 P2：为双载波重测预先登记 carrier1（verify T1 校验方向为
    # 「CSV 列 ⊆ 登记表」，单载波下该列缺失仅无数据，不影响 T1；缺列时 take 返回空）。
    ("standard.up/return_capacity.carrier1.available", "返向 carrier1·可用（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified",
     "SAMPLE_LAST；多载波返向配置下出现（双载波第二组容量池），单载波下列缺失=未采集"),
    ("standard.up/return_capacity.carrier1.remaining", "返向 carrier1·剩余（Standard）", "resource", "ret", "Symbols per frame", "state", "advanced", "line", "verified",
     "SAMPLE_LAST；多载波返向配置下出现（双载波第二组容量池），单载波下列缺失=未采集"),
    ("standard.down/forward_capacity.carrier0.acm.available", "前向 carrier0 ACM·可用符号数", "resource", "fwd", "Symbol number", "state", "advanced", "line", "verified",
     "SAMPLE_LAST；注意与 Sym/s 不同量纲（ForwardSchedulingS2.cpp:117）"),
    ("standard.down/forward_capacity.carrier0.acm.remaining", "前向 carrier0 ACM·剩余符号数", "resource", "fwd", "Symbol number", "state", "advanced", "line", "verified", "SAMPLE_LAST"),
    ("standard.down/forward_capacity.total.available", "前向每帧总可用符号数", "resource", "fwd", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST"),
    ("standard.down/forward_capacity.total.remaining", "前向每帧总剩余符号数", "resource", "fwd", "Symbols per frame", "state", "advanced", "line", "verified", "SAMPLE_LAST"),
    ("standard.global.bbframe_number", "完成 BBFRAME 数（周期均值）", "perf", "fwd", "个", "rate", "advanced", "line", "verified",
     "SAMPLE_AVG，put(complete_dvb_frames.size())（ForwardSchedulingS2.cpp:123,286）"),
    ("perf.frames_interval", "前向帧间隔", "perf", "fwd", "ms", "perf", "advanced", "line", "verified", "SAMPLE_LAST（BlockDvbNcc.cpp:239）"),
    ("down_return_modcod.received_modcod", "返向接收 MODCOD（GW 视角）", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
     "GW 成功接收的返向帧 MODCOD；值 0=本周期无接收（BlockDvbNcc.cpp:949,1044）"),
    ("down_return_modcod.rejected_modcod", "返向拒绝 MODCOD（GW 视角）", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
     "C/N 不满足门限被拒的返向帧 MODCOD；值 0=无拒绝（BlockDvbNcc.cpp:1049）"),
    # 随机接入（GW/NCC 视角）：列名带分组后缀（.premium，随机接入载波所属 group），
    # collisions 为时隙冲突计数：emu 透明转发下帧被 CRDSA 副本解析吸收，恒 0 属预期（#19 实测定性）。
    # capacity_drops 为引擎级容量预算丢弃（fix bug #10，2026-10-19）：GW 接收侧按
    # slots × sf_per_saframe × slot_payload_bytes 逐包扣减预算，超预算包不 ACK 直接丢弃。
    # 当前 Premium 载波 500 kHz + QPSK 1/3（eff 0.56）+ 536sym × 20slots × 3 → 预算 ≈ 226 Kbps。
    ("aloha.collisions.premium", "随机接入冲突数（Premium 组）", "ra", "ret", "次", "count", "secondary", "bar", "verified",
     "区间计数：saloha 同窗多包冲突次数（put 后清零，1s 桶求和）；emu 透明转发下冲突被副本解析吸收，恒 0 属预期非故障（#19）"),
    ("aloha.capacity_drops.premium", "容量预算丢弃包数（Premium 组）", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "区间计数（SlottedAlohaNcc.cpp scheduleCategory，fix bug #10）：GW 按物理符号预算逐包扣减，超预算包不 ACK 直接丢弃；非 0 表示超载，容量已按预算收敛"),
    # fix 2026-10-20 对账账本（流量对账专项验证）：GW 侧到达/分类/重组/交付逐层真实字节探针。
    # 全部 SAMPLE_SUM 区间计数（1s 桶求和）；同层互斥等式 rx = admitted + cap_drop + dup + sim，
    # 空口总到达 = Σrx（各分组）+ reject（无分组全局探针）；cap_drop_bytes 取代旧 cap_est=包数×771B 估算。
    ("aloha.rx_bytes.premium", "随机接入到达字节（Premium 组）", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "SlottedAlohaNcc.cpp onRcvFrame：GW 到达分片容器字节（含 19B saloha 头），含副本与重传到达；fix 2026-10-20"),
    ("aloha.rx_pkts.premium", "随机接入到达分片数（Premium 组）", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "同上；分片事件数，含副本与重传到达"),
    ("aloha.admitted_bytes.premium", "准入字节（Premium 组）", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "scheduleCategory 预算扣减处：通过容量预算进入重组层的分片字节（含头）"),
    ("aloha.admitted_pkts.premium", "准入分片数（Premium 组）", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "同上；准入分片事件数"),
    ("aloha.cap_drop_bytes.premium", "容量预算拒绝字节（Premium 组）", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "容量拒绝的真实字节（对账图旧 cap_est 估算的替代源）；含重传再拒；与 admitted 同层互斥"),
    ("aloha.dup_drop_pkts.premium", "跨窗口副本去重丢弃包数", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "同窗口内同 (tal, 唯一ID) 包重复到达的丢弃（fix bug #10 三阶段去重；replicas=1 时恒 0）"),
    ("aloha.dup_drop_bytes.premium", "跨窗口副本去重丢弃字节", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "同上字节版"),
    ("aloha.sim_drop_pkts.premium", "内部仿真流量丢弃包数", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "simulateTraffic 注入的 GW 内部仿真包（不占物理预算、不进重组，与真实终端流量互斥分层）"),
    ("aloha.sim_drop_bytes.premium", "内部仿真流量丢弃字节", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "同上字节版"),
    ("aloha.reject_pkts.total", "REJECT 分片数（unknown terminal/时槽）", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "终端关联失败（unknown terminal）或时槽不存在的丢弃；全局探针无 spot 前缀、不归分组"),
    ("aloha.reject_bytes.total", "REJECT 字节（unknown terminal/时槽）", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "同上字节版（含 saloha 头）"),
    ("aloha.pdu_done_bytes.premium", "重组完成交付字节（Premium 组）", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
     "TerminalContextSaloha 重组完成并成功交上层的净荷字节（不含 saloha 头），与 gw_deliver（LAN 层）差为在途/采样窗差"),
    ("aloha.pdu_done_pkts.premium", "重组完成交付 PDU 数（Premium 组）", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "同上；一个 PDU = 一个完整业务帧（多分片拼接或单分片）"),
    ("aloha.build_fail_pkts.premium", "重组后 build 失败 PDU 数", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
     "fix 8.2.0 #18d：pkt_hdl->build 返回 nullptr 的 PDU；净荷字节数无探针（标记未知）仅包数"),
]

# fix 2026-10-21 双 ST 混合模式登记重构：ST-1=DAMA_RBDC（5 队列 + DamaAgentRcs2 探针）、
# ST-2=SALOHA（5 队列 + saloha 探针），两模式探针集互斥（引擎按接入方式注册，实测 CSV 证实）。
# 按实体分别登记（verify T1 逐列一致）；模式切换时须同步更新对应实体登记块。
# fix 2026-10-21 双 ST 混合模式登记重构：ST-1=DAMA_RBDC（5 队列 + DamaAgentRcs2 探针）、
# ST-2=SALOHA（5 队列 + saloha 探针），两模式探针集互斥（引擎按接入方式注册，实测 CSV 证实）。
# 按实体分别登记（verify T1 逐列一致）；模式切换时须同步更新对应实体登记块。
ST_METRICS = _link_common() + [
    ("throughputs.l2_to_sat_after_sched.total", "返向发送总速率（调度后）", "ret", "ret", "Kbits/s", "rate", "core", "line", "verified",
     "SAMPLE_AVG，ST 发射段（BlockDvbTal.cpp:1245）"),
    ("throughputs.l2_from_sat.total", "前向载波接收总速率", "fwd", "fwd", "Kbits/s", "rate", "core", "line", "verified",
     "SAMPLE_AVG，ST 接收段（BlockDvbTal.cpp:2403；ST 该列带 .total 后缀）· 物理层载波口径含广播/他人帧，非本机业务交付（业务交付见 service 组 rx_delivered，fix 2026-10-21）"),
]
# 两 ST 均为 5 类 FIFO（2026-10-21 重启后实测：DAMA/SALOHA 配置下 CSV 均有全 5 类队列列）
for _q in _Q5:
    ST_METRICS += [
        (f"throughputs.l2_to_sat_after_sched.{_q}", f"返向发送速率·{_QCN[_q]}", "ret", "ret", "Kbits/s", "rate", "secondary", "line", "verified", "调度后分类"),
        (f"throughputs.l2_to_sat_before_sched.{_q}", f"调度前速率·{_QCN[_q]}", "ret", "ret", "Kbits/s", "rate", "secondary", "line", "verified", "调度前分类（无原生 total）"),
        (f"queue_size.capacity.{_q}", f"队列数据量·{_QCN[_q]}", "queue", "-", "kbits", "state", "secondary", "line", "verified", "周期末队列数据量，非最大容量"),
        (f"queue_size.packets.{_q}", f"队列包数·{_QCN[_q]}", "queue", "-", "Packets", "state", "secondary", "line", "verified", "周期末队列包数"),
        (f"queue_loss.packets.{_q}", f"队列丢弃包数·{_QCN[_q]}", "loss", "-", "Packets", "count", "secondary", "bar", "verified",
         "每周期单次 put(区间计数)，ST 53ms 行=该周期丢弃包数；1s 桶求和"),
        (f"queue_loss.capacity.{_q}", f"队列丢弃数据量·{_QCN[_q]}", "loss", "-", "kbits", "count", "secondary", "bar", "verified",
         "源码 put(drop_bytes*8)（BlockDvbTal.cpp:2017），原始值量纲为 bit 而列单位标注 kbits——2026-10-22 实测定标确认（场景6 均包长 1489.5B 与以太帧吻合），展示层按 ÷1000 折算为 kbit"),
    ]
ST_METRICS += [
    ("down_forward_modcod.required_modcod", "所需 MODCOD（ST 反馈）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 按链路条件计算并经 SAC 反馈给 GW 的 modcod 请求（BlockDvbTal.cpp:1799-1805）"),
    ("down_forward_modcod.received_modcod", "前向接收 MODCOD（ST 视角）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 成功接收前向帧的 MODCOD；值 0=无（BlockDvbTal.cpp:2392）"),
    ("down_forward_modcod.rejected_modcod", "前向拒绝 MODCOD（ST 视角）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 因 C/N 不足拒绝的前向帧 MODCOD；值 0=无（BlockDvbTal.cpp:2395）"),
    ("perf.sof_interval", "超帧到达间隔", "perf", "fwd", "ms", "perf", "advanced", "line", "verified",
     "SAMPLE_LAST：ST 侧超帧（SF）到达间隔实测；GW 侧对应列 perf.frames_interval"),
]

# —— ST-1（DAMA_RBDC 模式，2026-10-20 起）专属探针：DamaAgentRcs2 注册，SALOHA 配置无此列 ——
ST1_DAMA_METRICS = [
    ("up_return_modcod.sent_modcod", "返向发送 MODCOD", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
     "DamaAgentRcs2 发射段使用的 MODCOD；值 0=无发射；SALOHA 模式 ST 无此列"),
    ("up_return_carrier.received_carrier_id", "TTP 实收波形组 ID", "dama", "ret", "carrier group id", "state", "secondary", "step", "verified",
     "fix 2026-10-27 v5：DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.carrier_id（本 ST 分配计划所属波形组/容量池；组 ID=GW 侧记账概念非物理载波号）；与 GW 侧 carrier_group_id 决策探针对照验证分配计划一致性；无 TP 寻址本 ST 时保持末次已知值；引擎 v5 未装或非 DAMA 模式无此列"),
    ("request.rbdc", "RBDC 请求速率", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST：ST 侧 DAMA agent 周期性 RBDC 容量请求（DamaAgentRcs2）"),
    ("request.vbdc", "VBDC 请求数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值（DamaAgentRcs2）"),
    ("allocation.total", "当前已分配容量", "resource", "ret", "Kbits/s", "state", "core", "line", "verified",
     "SAMPLE_LAST：GW 为本 ST 分配的返向容量（DAMA 模式）"),
    ("allocation.remaining", "剩余可用分配", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值"),
]

# —— ST-2（SALOHA 模式）专属探针：saloha 接入层，DAMA 配置无此列 ——
# 列名带 QoS 后缀，kind=count 为 put 后清零区间计数（1s 桶求和）；fix 2026-10-20 对账账本语义同前。
ST2_SALOHA_METRICS = []
for _q in _Q5:
    ST2_SALOHA_METRICS += [
        (f"aloha.retransmissions.{_q}", f"随机接入重传次数·{_QCN[_q]}", "ra", "ret", "次", "count", "secondary", "bar", "verified",
         "区间计数：saloha 超时未确认后重传的包次数（put 后清零，1s 桶求和）；值 0=无重传"),
        (f"aloha.drops.{_q}", f"随机接入丢弃包数·{_QCN[_q]}", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
         "区间计数：超过最大重传次数后丢弃的包；值 0=无丢弃"),
        (f"aloha.wait.{_q}", f"随机接入等待队列深度·{_QCN[_q]}", "ra", "ret", "Packets", "state", "secondary", "line", "verified",
         "SlottedAlohaTal.cpp schedule 尾部对 packets_wait_ack 逐 QoS put(当前深度)（SAMPLE_LAST）；等待 ACK 的已发射分片数"),
        (f"aloha.tx_first_bytes.{_q}", f"随机接入首次发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "SlottedAlohaTal.cpp addPacketInFrames：新包首次发射字节（含 19B saloha 头，首副本计入；额外副本另计 tx_dup）；SAMPLE_SUM 区间计数"),
        (f"aloha.tx_retx_bytes.{_q}", f"随机接入重传发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "重传发射字节（含头；重传不经过 DvbFifo，因此不在 st_send 口径内）；SAMPLE_SUM 区间计数"),
        (f"aloha.tx_dup_bytes.{_q}", f"随机接入副本发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "replicas>1 时额外副本（cpt>0）的发射字节；当前配置 replicas=1 恒 0；SAMPLE_SUM"),
        (f"aloha.drop_bytes.{_q}", f"随机接入重试耗尽丢弃字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "max_retry 耗尽后 ST 端丢弃分片的容器字节（含头），aloha.drops 的字节伴生量；SAMPLE_SUM"),
    ]
ST2_SALOHA_METRICS += [
    ("aloha.retx_queue.pkts", "随机接入重传队列深度", "ra", "ret", "Packets", "state", "secondary", "line", "verified",
     "SAMPLE_LAST：retransmission_packets 当前深度；与 aloha.wait、FIFO queue_size 三者归零 = 完全排空（排空判定）"),
    ("aloha.backoff.cw", "随机接入退避竞争窗口", "ra", "ret", "contention window", "maxval", "secondary", "step", "verified",
     "SAMPLE_MAX：BEB 退避当前竞争窗口；原探针名 Aloha.backoff 两段式从未进 CSV，fix 2026-10-20 改三段名 Aloha.backoff.cw 后入库"),
]
# 两 ST 均为 5 类 FIFO（2026-10-21 重启后实测：DAMA/SALOHA 配置下 CSV 均有全 5 类队列列）
for _q in _Q5:
    ST_METRICS += [
        (f"throughputs.l2_to_sat_after_sched.{_q}", f"返向发送速率·{_QCN[_q]}", "ret", "ret", "Kbits/s", "rate", "secondary", "line", "verified", "调度后分类"),
        (f"throughputs.l2_to_sat_before_sched.{_q}", f"调度前速率·{_QCN[_q]}", "ret", "ret", "Kbits/s", "rate", "secondary", "line", "verified", "调度前分类（无原生 total）"),
        (f"queue_size.capacity.{_q}", f"队列数据量·{_QCN[_q]}", "queue", "-", "kbits", "state", "secondary", "line", "verified", "周期末队列数据量，非最大容量"),
        (f"queue_size.packets.{_q}", f"队列包数·{_QCN[_q]}", "queue", "-", "Packets", "state", "secondary", "line", "verified", "周期末队列包数"),
        (f"queue_loss.packets.{_q}", f"队列丢弃包数·{_QCN[_q]}", "loss", "-", "Packets", "count", "secondary", "bar", "verified",
         "每周期单次 put(区间计数)，ST 53ms 行=该周期丢弃包数；1s 桶求和"),
        (f"queue_loss.capacity.{_q}", f"队列丢弃数据量·{_QCN[_q]}", "loss", "-", "kbits", "count", "secondary", "bar", "verified",
         "源码 put(drop_bytes*8)（BlockDvbTal.cpp:2017），原始值量纲为 bit 而列单位标注 kbits——2026-10-22 实测定标确认（场景6 均包长 1489.5B 与以太帧吻合），展示层按 ÷1000 折算为 kbit"),
    ]
ST_METRICS += [
    ("down_forward_modcod.required_modcod", "所需 MODCOD（ST 反馈）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 按链路条件计算并经 SAC 反馈给 GW 的 modcod 请求（BlockDvbTal.cpp:1799-1805）"),
    ("down_forward_modcod.received_modcod", "前向接收 MODCOD（ST 视角）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 成功接收前向帧的 MODCOD；值 0=无（BlockDvbTal.cpp:2392）"),
    ("down_forward_modcod.rejected_modcod", "前向拒绝 MODCOD（ST 视角）", "modcod", "fwd", "modcod index", "enum", "advanced", "step", "verified",
     "ST 因 C/N 不足拒绝的前向帧 MODCOD；值 0=无（BlockDvbTal.cpp:2395）"),
    ("perf.sof_interval", "超帧到达间隔", "perf", "fwd", "ms", "perf", "advanced", "line", "verified",
     "SAMPLE_LAST：ST 侧超帧（SF）到达间隔实测；GW 侧对应列 perf.frames_interval"),
]

# —— ST-1（DAMA_RBDC 模式，2026-10-20 起）专属探针：DamaAgentRcs2 注册，SALOHA 配置无此列 ——
ST1_DAMA_METRICS = [
    ("up_return_modcod.sent_modcod", "返向发送 MODCOD", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
     "DamaAgentRcs2 发射段使用的 MODCOD；值 0=无发射；SALOHA 模式 ST 无此列"),
    ("up_return_carrier.received_carrier_id", "TTP 实收波形组 ID", "dama", "ret", "carrier group id", "state", "secondary", "step", "verified",
     "fix 2026-10-27 v5：DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.carrier_id（本 ST 分配计划所属波形组/容量池；组 ID=GW 侧记账概念非物理载波号）；与 GW 侧 carrier_group_id 决策探针对照验证分配计划一致性；无 TP 寻址本 ST 时保持末次已知值；引擎 v5 未装或非 DAMA 模式无此列"),
    ("request.rbdc", "RBDC 请求速率", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST：ST 侧 DAMA agent 周期性 RBDC 容量请求（DamaAgentRcs2）"),
    ("request.vbdc", "VBDC 请求数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值（DamaAgentRcs2）"),
    ("allocation.total", "当前已分配容量", "resource", "ret", "Kbits/s", "state", "core", "line", "verified",
     "SAMPLE_LAST：GW 为本 ST 分配的返向容量（DAMA 模式）"),
    ("allocation.remaining", "剩余可用分配", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值"),
]

# —— ST-2（SALOHA 模式）专属探针：saloha 接入层，DAMA 配置无此列 ——
# 列名带 QoS 后缀，kind=count 为 put 后清零区间计数（1s 桶求和）。
ST2_SALOHA_METRICS = []
for _q in _Q5:
    ST2_SALOHA_METRICS += [
        (f"aloha.retransmissions.{_q}", f"随机接入重传次数·{_QCN[_q]}", "ra", "ret", "次", "count", "secondary", "bar", "verified",
         "区间计数：saloha 超时未确认后重传的包次数（put 后清零，1s 桶求和）；值 0=无重传"),
        (f"aloha.drops.{_q}", f"随机接入丢弃包数·{_QCN[_q]}", "ra", "ret", "Packets", "count", "secondary", "bar", "verified",
         "区间计数：超过最大重传次数后丢弃的包；值 0=无丢弃"),
        (f"aloha.wait.{_q}", f"随机接入等待队列深度·{_QCN[_q]}", "ra", "ret", "Packets", "state", "secondary", "line", "verified",
         "SlottedAlohaTal.cpp schedule 尾部对 packets_wait_ack 逐 QoS put(当前深度)（SAMPLE_LAST）；等待 ACK 的已发射分片数"),
        (f"aloha.tx_first_bytes.{_q}", f"随机接入首次发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "SlottedAlohaTal.cpp addPacketInFrames：新包首次发射字节（含 19B saloha 头，首副本计入；额外副本另计 tx_dup）；SAMPLE_SUM 区间计数"),
        (f"aloha.tx_retx_bytes.{_q}", f"随机接入重传发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "重传发射字节（含头；重传不经过 DvbFifo，因此不在 st_send 口径内）；SAMPLE_SUM 区间计数"),
        (f"aloha.tx_dup_bytes.{_q}", f"随机接入副本发射字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "replicas>1 时额外副本（cpt>0）的发射字节；当前配置 replicas=1 恒 0；SAMPLE_SUM"),
        (f"aloha.drop_bytes.{_q}", f"随机接入重试耗尽丢弃字节·{_QCN[_q]}", "ra", "ret", "Bytes", "count", "secondary", "bar", "verified",
         "max_retry 耗尽后 ST 端丢弃分片的容器字节（含头），aloha.drops 的字节伴生量；SAMPLE_SUM"),
    ]
ST2_SALOHA_METRICS += [
    ("aloha.retx_queue.pkts", "随机接入重传队列深度", "ra", "ret", "Packets", "state", "secondary", "line", "verified",
     "SAMPLE_LAST：retransmission_packets 当前深度；与 aloha.wait、FIFO queue_size 三者归零 = 完全排空（排空判定）"),
    ("aloha.backoff.cw", "随机接入退避竞争窗口", "ra", "ret", "contention window", "maxval", "secondary", "step", "verified",
     "SAMPLE_MAX：BEB 退避当前竞争窗口；原探针名 Aloha.backoff 两段式从未进 CSV，fix 2026-10-20 改三段名 Aloha.backoff.cw 后入库"),
]
EVC_REF = [
    ("evc_frame_size.default", "EVC 帧尺寸（默认流分类）", "ref", "fwd", "Bytes", "ref", "ref", "-", "verified",
     "SAMPLE_SUM 周期内字节合计，LAN 适配层 EVC 流统计（Ethernet.cpp:885）；按任务要求置于仿真配置参考区，不作实时吞吐"),
    ("evc_throughput.default", "EVC 吞吐（默认流分类）", "ref", "fwd", "kbits/s", "ref", "ref", "-", "verified",
     "SAMPLE_AVG；同上，置于参考区"),
]
GW_METRICS += EVC_REF
ST_METRICS += EVC_REF

# fix 2026-11-10 阶段B合并安装 LoadAwareCarrier 引擎后新探针列真实出现（引擎 2026-11-09 安装）：
# 载波选择策略观测（纯探针，策略语义见 docs/LoadAwareCarrier/02-04；默认 legacy_modcod 行为不变）。
GW_METRICS += [
    ("carrier_selection.strategy", "载波选择策略码（0=legacy MODCOD 自适应 / 1=joint_link_load 联合感知）", "dama", "ret", "strategy code", "state", "secondary", "step", "verified",
     "LoadAwareCarrier：DamaCtrlRcs2 init 期按 profile 配置 put 策略码；引擎未装 LA 时列缺失（缺失≠0）"),
    ("carrier_selection.joint_mode_status", "联合感知模式状态码", "dama", "ret", "status code", "state", "secondary", "step", "verified",
     "LoadAwareCarrier：位序校验/运行判定结果（0=运行中；1/2=拒绝码等，语义见 docs/LoadAwareCarrier/04）；仅在 strategy=1 时有意义"),
]
# fix 2026-10-21 业务交付统计整改专项：在用户侧 LAN 真实交付边界（TAP write() 成功，
# BlockLanAdaptation.cpp UpwardChannel::writePacket）建立的累计字节计数器，取代差值推算。
# kind=counter：1s 桶取末值（引擎 SAMPLE_LAST 每 53ms put 累计值）；交付速率衍生列
# <short>.rate 由 collect() 差分生成：rate = 8×ΔBytes/Δt_actual（相邻桶实际时间差，不假设 1s）。
# 字节定义：以太网帧全长（含 14B 头，不含 4B TUNTAP flags 前缀），与 TAP 写出一致。
# 探针无 spot 前缀（LAN block/EVC 同款全局探针）。
def _service_metrics(rx_dir, tx_dir, gse_dir):
    """用户侧业务交付/过滤/输入累计计数器登记（GW/ST 共用模板）。
    rx_dir: 本实体从卫星方向收到的业务方向（GW=ret 返向、ST=fwd 前向）
    tx_dir: 本实体向卫星发送的业务方向（GW=fwd、ST=ret）"""
    return [
        ("lan_service_bytes.rx_delivered", "业务交付字节（用户侧 LAN 真实交付，累计）", "service", rx_dir, "Bytes", "counter", "core", "line", "verified",
         "累计单调计数器；交付边界 = TAP write() 成功（BlockLanAdaptation.cpp UpwardChannel::writePacket，fix 2026-10-21）；已过 GSE 终端过滤与 isPacketForMe 判定，非目标帧不计入；字节=以太网帧全长；业务交付速率用衍生列 .rate（非 l2_from_sat 载波口径）"),
        ("lan_service_bytes.rx_filtered", "非本机业务过滤字节（isPacketForMe 拒，累计）", "service", rx_dir, "Bytes", "counter", "secondary", "line", "verified",
         "LAN 层判定非本机且非转发的接收字节（GatewayPacketSwitch sarp 查无 dst/非本机）；ST 因 GSE 层已过滤通常恒 0；过滤量非交付丢失，不得计入丢包"),
        ("lan_service_bytes.rx_loopback", "自回环拒收字节（累计）", "service", rx_dir, "Bytes", "counter", "secondary", "line", "verified",
         "收到自身广播回环帧（src tal==本机）的拒收字节"),
        ("lan_service_bytes.rx_forwarded", "LAN 转发字节（累计）", "service", rx_dir, "Bytes", "counter", "secondary", "line", "verified",
         "GW 侧转发给本地 LAN 其他主机的字节（非本机交付）；ST 恒 0"),
        ("lan_service_bytes.rx_write_fail", "交付失败字节（TAP 写失败/延迟FIFO满，累计）", "service", rx_dir, "Bytes", "counter", "secondary", "bar", "verified",
         "writePacket write() 失败或 delay FIFO push 失败的字节（交付边界失败，真实丢失）"),
        ("lan_service_bytes.rx_link_down_drop", "链路断开丢弃字节（接收侧，累计）", "service", rx_dir, "Bytes", "counter", "secondary", "bar", "verified",
         "link down 期间从卫星收到但整包丢弃的字节"),
        ("lan_service_bytes.tx_tap_read", "用户侧业务输入字节（TAP 读入，累计）", "service", tx_dir, "Bytes", "counter", "core", "line", "verified",
         "从 TAP 读入的业务输入字节（发送侧起点，BlockLanAdaptation.cpp DownwardChannel FileEvent，fix 2026-10-21）；发送侧速率用衍生列 .rate"),
        ("lan_service_bytes.tx_link_down_drop", "链路断开丢弃字节（发送侧，累计）", "service", tx_dir, "Bytes", "counter", "secondary", "bar", "verified",
         "link down 期间从 TAP 读入但丢弃的字节"),
    ]
# fix 2026-11-04 V2 审计：gse_filtered_bytes.total 当前引擎（v5.1）已无此探针列（GW/ST 均无），
# 登记属虚构列已移除；如需恢复该观测须先确认引擎探针注册（Gse.cpp）后重新登记。
GW_METRICS += _service_metrics("ret", "fwd", "ret")
ST_METRICS += _service_metrics("fwd", "ret", "fwd")

# fix 2026-10-21：按实体组装——ST-1（DAMA）/ST-2（SALOHA）在共通基础上叠加各自模式专属探针
ST1_METRICS = ST_METRICS + ST1_DAMA_METRICS
# fix 2026-10-23：ST-2 切换 DAMA 模式（access_type=DAMA_RBDC）——ST-2 CSV 出现 DAMA 探针列
# （request.rbdc/vbdc、allocation.*、ttp.*、up_return_modcod）。DAMA 与 SALOHA 探针均为
# "接入模式相关"列：ST 实体按当前模式注册其一（另一组不在 CSV），verify T1 对 st 实体的
# 模式相关列豁免缺列（见 verify_monitor.py），切换模式时不需回改登记表。
ST2_DAMA_METRICS = [
    ("up_return_modcod.sent_modcod", "ST-2 返向发送 MODCOD", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
     "DamaAgentRcs2 发射段使用的 MODCOD；值 0=无发射；SALOHA 模式无此列"),
    ("up_return_carrier.received_carrier_id", "ST-2 TTP 实收波形组 ID", "dama", "ret", "carrier group id", "state", "secondary", "step", "verified",
     "fix 2026-10-27 v5：ST-2 侧解析 TTP 载波字段（语义同 ST-1 列）"),
    ("request.rbdc", "ST-2 RBDC 请求速率", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST：ST-2 侧 DAMA agent RBDC 容量请求（buildSAC 周期 put，无需求时 put 0）"),
    ("request.vbdc", "ST-2 VBDC 请求数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值（DamaAgentRcs2）"),
    ("allocation.total", "ST-2 当前已分配容量", "resource", "ret", "Kbits/s", "state", "core", "line", "verified",
     "SAMPLE_LAST：GW 为 ST-2 分配的返向容量（TTP 反算）"),
    ("allocation.remaining", "ST-2 剩余可用分配", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "SAMPLE_LAST 当前值"),
    ("ttp.received", "ST-2 TTP 分配计划帧接收数", "dama", "ret", "帧", "count", "secondary", "bar", "verified",
     "DamaAgentRcs2 hereIsTTP 区间计数（fix 2026-10-22）"),
    ("ttp.assignment_kb", "ST-2 TTP 分配计划容量", "dama", "ret", "Kbits", "count", "secondary", "bar", "verified",
     "同上：寻址本 ST 的 plan 容量 kb 累计"),
    ("up_return_carrier.received_phy_carrier_id", "ST-2 TTP 实收物理载波 ID", "dama", "ret", "phy carrier id", "state", "secondary", "step", "verified",
     "fix 2026-11-02 v5.1：DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.phy_id（物理载波号；与 received_carrier_id 波形组 ID 对照）"),
]
ST2_METRICS = ST_METRICS + ST2_DAMA_METRICS + ST2_SALOHA_METRICS

# fix 2026-11-09 TerminalLifecycle：新终端（stN，N≥3）DAMA 模式指标模板（与 ST-2 同构；
# profile 生成即 DAMA_RBDC，模板以 ST-2 为基线——doc 01 §3.3）。cn 名按 ST-N 泛化。
def _st_dama_metrics(n):
    return [
        ("up_return_modcod.sent_modcod", f"ST-{n} 返向发送 MODCOD", "modcod", "ret", "modcod index", "enum", "advanced", "step", "verified",
         "DamaAgentRcs2 发射段使用的 MODCOD；值 0=无发射；SALOHA 模式无此列"),
        ("up_return_carrier.received_carrier_id", f"ST-{n} TTP 实收波形组 ID", "dama", "ret", "carrier group id", "state", "secondary", "step", "verified",
         "ST 侧解析 TTP 载波字段（语义同 ST-1/ST-2 列）"),
        ("request.rbdc", f"ST-{n} RBDC 请求速率", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
         "SAMPLE_LAST：ST 侧 DAMA agent RBDC 容量请求（buildSAC 周期 put，无需求时 put 0）"),
        ("request.vbdc", f"ST-{n} VBDC 请求数据量", "resource", "ret", "Kbits", "state", "secondary", "line", "verified",
         "SAMPLE_LAST 当前值（DamaAgentRcs2）"),
        ("allocation.total", f"ST-{n} 当前已分配容量", "resource", "ret", "Kbits/s", "state", "core", "line", "verified",
         "SAMPLE_LAST：GW 为本 ST 分配的返向容量（TTP 反算）"),
        ("allocation.remaining", f"ST-{n} 剩余可用分配", "resource", "ret", "Kbits/s", "state", "secondary", "line", "verified",
         "SAMPLE_LAST 当前值"),
        ("ttp.received", f"ST-{n} TTP 分配计划帧接收数", "dama", "ret", "帧", "count", "secondary", "bar", "verified",
         "DamaAgentRcs2 hereIsTTP 区间计数"),
        ("ttp.assignment_kb", f"ST-{n} TTP 分配计划容量", "dama", "ret", "Kbits", "count", "secondary", "bar", "verified",
         "同上：寻址本 ST 的 plan 容量 kb 累计"),
        ("up_return_carrier.received_phy_carrier_id", f"ST-{n} TTP 实收物理载波 ID", "dama", "ret", "phy carrier id", "state", "secondary", "step", "verified",
         "DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.phy_id（物理载波号；与 received_carrier_id 波形组 ID 对照）"),
    ]

# fix 2026-10-22 DAMA 闭环监控专项（引擎新增探针，真实处理事件位置计数，未改调度逻辑）：
# ST 侧（DamaAgent，仅 DAMA 模式 ST 注册）：TTP（分配计划帧）接收与其中针对本 ST 的计划容量 kb。
# kind=count：引擎 put 后清零的区间计数，ST 53ms 行 → 1s 桶求和 = 每秒计数。
ST1_METRICS += [
    ("ttp.received", "TTP 分配计划帧接收数（DAMA 闭环）", "dama", "ret", "帧", "count", "secondary", "bar", "verified",
     "DamaAgentRcs2.cpp hereIsTTP：每收到一个 TTP（TBTP 型分配计划）计 1，区间计数 put 后清零；1s 桶求和（fix 2026-10-22）"),
    ("ttp.assignment_kb", "TTP 分配计划容量（DAMA 闭环）", "dama", "ret", "Kbits", "count", "secondary", "bar", "verified",
     "同上：TTP 中 time plan 的 assignment_count 累计（kb，仅计寻址本 ST 的 plan）；与 allocation.total（Kbits/s 状态）量纲不同，不得直接比较"),    ("up_return_carrier.received_phy_carrier_id", "TTP 实收物理载波 ID", "dama", "ret", "phy carrier id", "state", "secondary", "step", "verified",
     "fix 2026-11-02 v5.1：DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.phy_id（物理载波号；与 received_carrier_id 波形组 ID 对照）"),
]
# GW 侧（SpotUpward，主二进制）：按源终端的返向接收字节累计计数器（拓扑终端 init 期注册，列头在场）。
# kind=counter：累计单调，差分衍生列 .rate 由 collect() 生成（8×ΔB/Δt_actual）。
GW_METRICS += [
    (f"service_bytes.rx_from_st{_n}", f"按源终端返向接收字节·ST-{_n}（累计，DAMA 闭环）", "dama", "ret", "Bytes", "counter", "secondary", "line", "verified",
     "SpotUpward.cpp handleFrame burst 循环：GSE 解封装后按 packet SrcTalId 累计以太帧全长；SALOHA 重组包 build 时 src 置 0，故仅覆盖 DAMA/MF-TDMA 路径，SALOHA 终端（ST-2）恒 0，其接收见 ra 组 aloha.pdu_done_bytes.premium（Premium 组唯一终端独占）（fix 2026-10-22；fix 2026-11-10 TerminalLifecycle：终端集合动态化 ST_TAL_IDS）")
    for _n in ST_TAL_IDS
]
# fix 2026-10-23 多终端 DAMA 观测：GW 逐终端 CRA/RBDC 分配与 RBDC 受理请求探针。
# 引擎改为 init 期预注册（st{N}_allocation.*，CRA/RBDC allocation 为 SAMPLE_MAX → kind=maxval；
# RBDC requested capacity 为 SAMPLE_LAST → kind=state）。
# 注：ST-2 为 SALOHA 模式时其 st2_allocation.* 列不存在（verify T1 对 _allocation. 前缀豁免缺列），
# 属"接入模式相关"列——ST-2 切 DAMA 并重启后自动出现。
GW_METRICS += [t for _n in ST_TAL_IDS for t in (
    (f"st{_n}_allocation.cra_allocation", f"GW 逐终端 CRA 分配·ST-{_n}（Kbits/s）", "dama", "ret", "Kbits/s", "maxval", "secondary", "line", "verified",
     "DamaCtrlRcs2Legacy.cpp computeDamaCraPerCarrier：配置 CRA 经 FEC+时隙取整后的实际分配（init 期预注册，fix 2026-10-23；CSV 列名经 normalizeName 为点号小写；fix 2026-11-10 TerminalLifecycle：终端集合动态化）"),
    (f"st{_n}_allocation.rbdc_allocation", f"GW 逐终端 RBDC 分配·ST-{_n}（Kbits/s）", "dama", "ret", "Kbits/s", "maxval", "secondary", "line", "verified",
     "DamaCtrlRcs2Legacy.cpp 逐终端 RBDC 分配 put（含时隙取整，init 期预注册）"),
    (f"st{_n}_allocation.rbdc_requested_capacity", f"GW 逐终端 RBDC 受理申请·ST-{_n}（Kbits/s）", "dama", "ret", "Kbits/s", "state", "secondary", "line", "verified",
     "DamaCtrlRcs2.cpp hereIsSAC 收到 CR（减 CRA、min 上限）后逐终端 put（fix 2026-10-23）"),
    (f"st{_n}_allocation.rbdc_max", f"GW 逐终端 RBDC 上限·ST-{_n}（Kbits/s）", "dama", "ret", "Kbits/s", "maxval", "secondary", "line", "verified",
     "登录时 getMaxRbdc 逐终端注册（init 期预注册）"),
    (f"st{_n}_allocation.vbdc_allocation", f"GW 逐终端 VBDC 分配·ST-{_n}（Kbits）", "dama", "ret", "Kbits", "maxval", "secondary", "line", "verified",
     "逐终端 VBDC 分配（VBDC 未启用恒 0；列在场不虚构）"),
)]
# fix 2026-10-26 P2（第二阶段观测）：GW 逐终端载波选择决策探针（引擎 v4，纯观测零决策改动）。
# updateWaveForms 每超帧实际决策：选择前后波形组 ID（频带项配置序号，容量记账概念非物理载波）、
# 服务/所需 MODCOD、统计周期内切换次数（count 求和）、原因码（1=当前组可服务保持 2=切至可满足
# 所需格式的组 3=回退最近可用组 4=无可行组不分配）、候选组可行掩码（bit i=类别内第 i 组可行）。
# 引擎 v4 未安装时列不存在（缺失≠0，显示未采集）。
GW_METRICS += [t for _n in ST_TAL_IDS for t in (
    (f"st{_n}_allocation.carrier_group_id", f"GW 载波选择·波形组 ID·ST-{_n}（决策后）", "dama", "ret", "group id", "state", "secondary", "step", "verified",
     "DamaCtrlRcs2.cpp updateWaveForms 决策后 terminal->getCarrierId()（fix 2026-10-26 v4 观测；组 ID=频带项配置序号，容量记账概念非物理载波；引擎 v4 未装时列缺失）"),
    (f"st{_n}_allocation.carrier_group_id_before", f"GW 载波选择·波形组 ID·ST-{_n}（决策前）", "dama", "ret", "group id", "state", "secondary", "step", "verified",
     "同上：进入本超帧评估前的组 ID（观测前状态，不参与决策）"),
    (f"st{_n}_allocation.served_modcod", f"GW 载波选择·服务 MODCOD·ST-{_n}（决策后）", "dama", "ret", "modcod index", "state", "secondary", "step", "verified",
     "updateWaveForms 决策后 available_fmt（GW 实际下发给 TTP 的服务格式）"),
    (f"st{_n}_allocation.served_modcod_before", f"GW 载波选择·服务 MODCOD·ST-{_n}（决策前）", "dama", "ret", "modcod index", "state", "secondary", "step", "verified",
     "同上：进入本超帧评估前的服务格式"),
    (f"st{_n}_allocation.required_modcod", f"GW 载波选择·所需 MODCOD·ST-{_n}", "dama", "ret", "modcod index", "state", "secondary", "step", "verified",
     "updateRequiredFmts 由量化 CNI 推出的所需格式（决策输入；量化 CNI=当前 MODCOD 门限，非原始测量，可由 MODCOD→门限表换算）"),
    (f"st{_n}_allocation.carrier_switch_count", f"GW 载波选择·组切换次数·ST-{_n}（周期计数）", "dama", "ret", "次", "count", "secondary", "bar", "verified",
     "SAMPLE_SUM：统计周期（1s 桶）内组切换次数——0=无切换，≥1=发生切换（秒级频次可见抖动）"),
    (f"st{_n}_allocation.carrier_switch_reason", f"GW 载波选择·决策原因码·ST-{_n}", "dama", "ret", "reason code", "state", "secondary", "step", "verified",
     "1=当前组可服务保持（粘滞）2=切至可满足所需格式的组 3=回退最近可用组（closest-lower）4=无可行组本超帧不分配；从实际执行分支提取"),
    (f"st{_n}_allocation.carrier_candidates_feasible", f"GW 载波选择·候选组可行掩码·ST-{_n}", "dama", "ret", "bitmask", "state", "secondary", "step", "verified",
     "bit i=类别内第 i 个波形组对所需格式可行（getNearestFmtId≠0）；仅可行性记录不参与选择；排除组=组内最鲁棒格式门限仍高于所需"),
    (f"st{_n}_allocation.carrier_candidate_group", f"GW 载波选择·上调候选组·ST-{_n}", "dama", "ret", "group id", "state", "secondary", "step", "verified",
     "fix 2026-10-27 v5：待确认的上调候选组 ID（-1=无候选；动态选择观测，仅 confirm_sf>0 时产生）；组 ID=频带项配置序号（容量记账概念）"),
    (f"st{_n}_allocation.allocated_phy_carrier_id", f"GW 物理载波分配·ST-{_n}（当前）", "dama", "ret", "phy carrier id", "state", "secondary", "step", "verified",
     "fix 2026-11-02 v5.1：addExtendedTimePlan 后 phy_id（物理载波号，与波形组 ID 不同）；SAMPLE_LAST 周期末当前分配；引擎 v5.1 未装时列缺失"),
    (f"st{_n}_allocation.phy_carrier_switch_count", f"GW 物理载波切换次数·ST-{_n}（周期计数）", "dama", "ret", "次", "count", "secondary", "bar", "verified",
     "fix 2026-11-02 v5.1：SAMPLE_SUM 每超帧事件增量（0/1），1s 桶求和=该秒物理载波切换次数；会话累计=窗口行求和"),
    (f"st{_n}_allocation.phy_capacity_exhausted_count", f"GW 物理容量耗尽次数·ST-{_n}（周期计数）", "dama", "ret", "次", "count", "secondary", "bar", "verified",
     "fix 2026-11-02 v5.1：SAMPLE_SUM 每超帧增量（分配不足/无可用时隙时置位）；1s 桶求和=每秒耗尽次数"),
)]

# fix 2026-11-05 v6：MF-TDMA 时隙计划观测探针（引擎 v6 新增，纯观测；7 项/终端，SAMPLE_LAST）。
# 语义：CSV 行值 = GW 输出周期末（实测≈106ms ≈4 超帧）最后一个超帧的代表计划；
# 时隙/符号起点与长度分开落盘，区间为半开 [start, start+count)，结束位置由消费端计算；
# 物理载波 ID 复用 allocated_phy_carrier_id（同观测块同超帧 put，天然对齐）。
# 引擎未装 v6 时列不存在 → 属"预登记待装"：st*_allocation.* 已有模式相关豁免，
# verify T1 反向检查不误报；列出现后正向"全列登记"自动满足，无需放宽任何检查。
GW_METRICS += [t for _n in ST_TAL_IDS for t in (
    (f"st{_n}_allocation.ttp_superframe", f"GW TTP 时隙计划·超帧号·ST-{_n}", "dama", "ret", "superframe number", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：SAMPLE_LAST 输出周期末最后超帧号（current_superframe_sf）；代表超帧回放的时间定位字段；待实体安装后核实"),
    (f"st{_n}_allocation.ttp_frame_id", f"GW TTP 时隙计划·帧号·ST-{_n}", "dama", "ret", "frame id", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：addTimePlanExt 首参数既有 FIXME 语义，当前恒 0；如实登记不推断"),
    (f"st{_n}_allocation.ttp_slot_start", f"GW TTP 时隙计划·起点·ST-{_n}", "dama", "ret", "slot index", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：本超帧分配起始时隙（first-fit 游标返回值）；区间半开 [start, start+count)"),
    (f"st{_n}_allocation.ttp_slot_count", f"GW TTP 时隙计划·长度·ST-{_n}", "dama", "ret", "slot count", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：slots_actual（容量截断后实得时隙数）；结束位置由消费端 start+count 计算"),
    (f"st{_n}_allocation.ttp_sym_start", f"GW TTP 时隙计划·符号起点·ST-{_n}", "dama", "ret", "symbol index", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：slot_start × burst_length_sym（帧内符号偏移）"),
    (f"st{_n}_allocation.ttp_sym_count", f"GW TTP 时隙计划·符号数·ST-{_n}", "dama", "ret", "symbol count", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：slots_actual × burst_length_sym；与 slot_count 单位不同，不可混用"),
    (f"st{_n}_allocation.ttp_plan_kbit", f"GW TTP 时隙计划·容量·ST-{_n}", "dama", "ret", "kbit", "state", "advanced", "step", "pending",
     "fix 2026-11-05 v6：本超帧计划容量 total_allocation_kb（截断修正后）；速率换算=plan_kbit÷帧数÷26.5ms×1000"),
)]

# fix 2026-11-09 TerminalLifecycle：METRICS 按实体集合动态组装——
# st1/st2 走历史原样登记（零断言风险），新增 stN（N≥3）用 DAMA 模板（doc 01 §5.2）。
METRICS = {"gw6": GW_METRICS}
for _k in ST_KEYS:
    if _k == "st1":
        METRICS[_k] = ST1_METRICS
    elif _k == "st2":
        METRICS[_k] = ST2_METRICS
    else:
        METRICS[_k] = ST_METRICS + _st_dama_metrics(int(_k[2:]))
GROUPS = {
    "kpi": "核心 KPI", "fwd": "前向吞吐", "ret": "返向吞吐", "link": "链路质量",
    "queue": "队列与 QoS", "loss": "丢弃与异常", "resource": "资源调度",
    "modcod": "MODCOD 状态", "perf": "帧间隔", "ra": "随机接入", "ref": "仿真配置参考",
    "service": "业务交付对账", "dama": "DAMA 资源调度",
}

# ---- 长表导出（/api/monitor/export）----
EXPORT_ROW_LIMIT = 500_000  # 行数上限：防大窗口 × 全指标 OOM/超时；超限截断并注明
EXPORT_ENT_CN = {"gw6": "GW-6"}
for _k in ST_KEYS:
    EXPORT_ENT_CN[_k] = _k.upper().replace("ST", "ST-")
EXPORT_DIR_CN = {"fwd": "前向", "ret": "返向", "both": "双向", "-": "其他"}
EXPORT_KIND_CN = {  # 1 秒桶聚合方式（ST 原始 ~53ms 行 / GW 原始 ≈1s 行；缺测秒不输出——缺失≠零值）
    "state": "周期末状态(1s桶取末值)", "rate": "区间平均速率(1s桶均值)",
    "count": "区间计数(1s桶求和)", "maxval": "周期最大值(1s桶最大)",
    "enum": "离散状态(1s桶末值)", "perf": "周期间隔(1s桶均值)", "ref": "参考值(1s桶均值)",
    "counter": "累计计数器(1s桶取末值，原始累计)",
    "counter_rate": "累计计数器差分速率(8×ΔB/Δt_actual，Kbps)",
}

# group → 需要 ST 的数据组（resource 组 ST 端也有 request/allocation；dama 组 ST 端有 ttp/allocation）
ST_GROUPS = {"kpi", "fwd", "ret", "link", "queue", "loss", "resource", "modcod", "perf", "ra", "ref", "service", "dama"}
GW_GROUPS = ST_GROUPS

# ----------------------------------------------------------------------
# 取数与聚合
# ----------------------------------------------------------------------
def _resolve_cols(header):
    """返回 {去单位后缀的列名: 0基列号}（header[0]=Date，vals[ci-1] 对应 header[ci]）。
    CSV 列名形如 'spot_6.gw.phy.total_cn (dB)'，取 ' (' 前部分匹配。"""
    return {h.rsplit(" (", 1)[0].strip(): i for i, h in enumerate(header)}

def _match(colnames, short, prefix):
    full = prefix + short
    if full in colnames:
        return full
    if short in colnames:  # 无前缀探针（EVC、ST sent_modcod）
        return short
    return None

def _series(rows, metrics, prefix, colnames, kind_by_short):
    """rows → 1s 桶 per 指标。返回 {short: {ts:[], v:[]}}；缺桶不填充。"""
    cols = {}
    for short in kind_by_short:
        cn = _match(colnames, short, prefix)
        if cn is None:
            continue
        cols[short] = colnames[cn]
    buckets = {}  # (sec, short) -> list of raw values
    by_sec = {}
    for r in rows:
        by_sec.setdefault(r["ts"][:19], []).append(r)
    out = {s: {"ts": [], "v": []} for s in cols}
    for sec in sorted(by_sec):
        rows_sec = by_sec[sec]
        for short, ci in cols.items():
            kind = kind_by_short[short]
            vals, enum_ok = [], False
            for r in rows_sec:
                vi = ci - 1
                if vi < 0 or vi >= len(r["vals"]):
                    continue
                raw = r["vals"][vi].strip()
                if raw == "":
                    continue
                try:
                    v = float(raw)
                except ValueError:
                    continue
                vals.append(v)
            if not vals:
                continue  # 该秒该指标缺测 → 空档
            if kind == "state" or kind == "enum" or kind == "counter":
                val = vals[-1]  # counter：SAMPLE_LAST 累计计数器，桶内取末值
            elif kind == "rate" or kind == "perf" or kind == "ref":
                val = sum(vals) / len(vals)  # ref 组（EVC 吞吐/帧尺寸）取桶内均值，与 SAMPLE_AVG 对齐
            elif kind == "count":
                val = sum(vals)
            elif kind == "maxval":
                val = max(vals)
            else:
                continue
            if kind == "enum" and val == 0:
                continue  # MODCOD 0 = 无事件 → 空隙
            out[short]["ts"].append(sec)
            out[short]["v"].append(round(val, 6))
    return out

def _meta_map(entity):
    ents = {"gw6": "spot_6.gw."}
    for _k in ST_KEYS:
        ents[_k] = "spot_6.st."
    return {short: (cn, group, d, unit, kind, disp, chart, status, note)
            for short, cn, group, d, unit, kind, disp, chart, status, note in METRICS[entity]}, ents[entity]

def collect(entity, groups, t1=None, t2=None, task_id=None):
    """取数入口。live 模式传 t1/t2；任务模式传 task_id（读 csv_window 快照）。
    返回 dict: available / reason / last_ts / csv / series{} / meta{}。
    只返回 groups 内且该实体实际存在的列（不补造）。"""
    if task_id:
        path = os.path.join(TASKS, task_id, "csv_window", TASK_CSV[entity])
        source = "task-window"
        if not os.path.isfile(path):
            return {"available": False, "reason": f"任务快照无 {entity} 探针文件", "source": source, "series": {}, "meta": {}}
    else:
        path = LIVE_CSV[entity]
        source = "live-csv"
        if not os.path.isfile(path):
            return {"available": False, "reason": "探针 CSV 不存在（实体可能从未运行或已重建）", "source": source, "series": {}, "meta": {}}
    header, rows = read_probe_csv(path, t1, t2)
    if not header:
        return {"available": False, "reason": "CSV 无有效数据行", "source": source, "series": {}, "meta": {}}
    meta, prefix = _meta_map(entity)
    # KPI 跨组取数：kpi 组请求时，强制纳入该实体的 KPI 核心列（与其原 group 无关）
    # fix 2026-10-21：新增业务交付累计列（rx_delivered，真实交付边界口径）
    kpi_cols = set()
    if "kpi" in groups:
        kpi_cols = {"phy.total_cn", "lan_service_bytes.rx_delivered"} | (
            {"standard.throughputs.l2_to_sat_after_sched.total", "throughputs.l2_from_sat", "global.st_number"}
            if entity == "gw6" else
            {"throughputs.l2_to_sat_after_sched.total", "throughputs.l2_from_sat.total"})
    want = {short: m for short, m in meta.items() if m[1] in groups or short in kpi_cols}
    kind_by = {s: m[4] for s, m in want.items()}
    series = _series(rows, want, prefix, _resolve_cols(header), kind_by)
    # 窗口内无样本的空序列剔除：available 语义=窗口内有真实采样（历史过期窗口不得误报可用）
    series = {k: v for k, v in series.items() if v["ts"]}
    # fix 2026-10-21 业务交付整改：counter（累计单调计数器）差分生成交付速率衍生列 <short>.rate。
    # rate = 8 × ΔBytes / Δt_actual（相邻 1s 桶实际时间戳差，不假设采样间隔恒为 1s）；
    # 计数器回退（实体重启/重置后累计值变小）→ 该点置 null 不出负值；相邻桶间隔 >2s（缺失窗）
    # → null，不把缺失期间流量平摊到差分区间，也不虚构为 0。原始累计列仍返回（对账/导出用）。
    for short, m in list(want.items()):
        if m[4] != "counter":
            continue
        s = series.get(short)
        if not s:
            continue
        ts, v = s["ts"], s["v"]
        rts, rv = [], []
        for i in range(1, len(ts)):
            if v[i] is None or v[i - 1] is None:
                continue
            try:
                dt = (datetime.fromisoformat(ts[i]) - datetime.fromisoformat(ts[i - 1])).total_seconds()
            except ValueError:
                continue
            if dt <= 0 or dt > 2.0:
                continue  # 缺失窗或异常时钟：不出平摊值
            dv = v[i] - v[i - 1]
            if dv < 0:
                continue  # 计数器回退=重启/重置，该点无效
            rts.append(ts[i])
            rv.append(round(dv * 8.0 / dt / 1000.0, 6))  # Bytes→Kbps
        if rts:
            series[short + ".rate"] = {"ts": rts, "v": rv}
    # KPI 附带：窗口丢弃合计（phy.drops 帧 + queue_loss.packets 包）。只返回汇总不返回序列；
    # 列存在即视为有效口径（值为 0 = 无丢弃，区别于整列缺失 → None）
    drops_summary = None
    if "kpi" in groups:
        loss_cols = [s for s in meta if s.startswith(("standard.queue_loss.packets.", "queue_loss.packets."))]
        need = ({"phy.drops"} | set(loss_cols)) & set(meta)
        ls = {k: v for k, v in _series(rows, {s: meta[s] for s in need}, prefix, _resolve_cols(header),
                                       {s: meta[s][4] for s in need}).items() if v["v"]}
        if ls:  # 窗口内有真实采样才给丢弃汇总；无采样=数据不可得，不得以 0 冒充
            q_drop = sum(sum(x["v"]) for k, x in ls.items() if k != "phy.drops")
            p_drop = sum(ls["phy.drops"]["v"]) if ls.get("phy.drops") else 0.0
            drops_summary = {"phy_drop_frames": round(p_drop, 4), "queue_drop_packets": round(q_drop, 4),
                             "has_loss_data": True}
    meta_out = {s: {"cn": m[0], "group": m[1], "dir": m[2], "unit": m[3], "kind": m[4],
                    "disp": m[5], "chart": m[6], "status": m[7], "note": m[8]}
                for s, m in want.items()}
    # fix 2026-10-21：counter 衍生速率列的元数据（与序列同步生成，口径说明随列走）
    for short, m in want.items():
        if m[4] == "counter" and (short + ".rate") in series:
            rate_cn = m[0].split("（")[0] + "速率"
            meta_out[short + ".rate"] = {
                "cn": rate_cn, "group": m[1], "dir": m[2], "unit": "Kbits/s", "kind": "counter_rate",
                "disp": m[5], "chart": "line", "status": "verified",
                "note": "累计计数器差分速率（8×ΔBytes/Δt_actual，相邻桶实际时间差；回退/缺失窗置空）；源列 " + short,
            }
    last_ts = ""
    for s in series:
        if series[s]["ts"] and series[s]["ts"][-1] > last_ts:
            last_ts = series[s]["ts"][-1]
    return {
        "available": bool(series), "reason": "" if series else "窗口内无数据样本",
        "source": source, "csv": path, "last_ts": last_ts, "rows": len(rows),
        "series": series, "meta": meta_out, "drops_summary": drops_summary,
    }

def kpi_summary(entities_data, window="live"):
    """由各实体序列计算首页 KPI（服务端算好，前端直用）。
    live: 速率取窗口末真实样本；task: 任务窗口取均值与峰值（窗口末常为流量结束后的 0，瞬时值无意义）。"""
    def last_of(ent, short):
        e = entities_data.get(ent) or {}
        s = (e.get("series") or {}).get(short)
        if not s or not s["v"]:
            return None, None
        if window == "task":
            return round(sum(s["v"]) / len(s["v"]), 4), s["ts"][-1]
        return s["v"][-1], s["ts"][-1]
    def max_of(ent, short):
        e = entities_data.get(ent) or {}
        s = (e.get("series") or {}).get(short)
        return round(max(s["v"]), 4) if s and s["v"] else None
    def win_sum(ent, short):
        e = entities_data.get(ent) or {}
        s = (e.get("series") or {}).get(short)
        return round(sum(s["v"]), 4) if s and s["v"] else None

    kpi = {"fwd_send": None, "fwd_send_ts": None, "fwd_send_unit": "Kbits/s", "window": window}
    v, ts = last_of("gw6", "standard.throughputs.l2_to_sat_after_sched.total")
    kpi.update(fwd_send=v, fwd_send_ts=ts, fwd_send_max=max_of("gw6", "standard.throughputs.l2_to_sat_after_sched.total"))
    v, ts = last_of("gw6", "throughputs.l2_from_sat")
    kpi.update(ret_recv=v, ret_recv_ts=ts, ret_recv_max=max_of("gw6", "throughputs.l2_from_sat"))
    v, ts = last_of("gw6", "global.st_number")
    kpi.update(st_number=v and int(v), st_number_ts=ts)
    kpi["fwd_recv"] = {}
    kpi["ret_send"] = {}
    kpi["total_cn"] = {}
    kpi["drops_window"] = {}
    for st in ST_KEYS:
        v, ts = last_of(st, "throughputs.l2_from_sat.total")
        kpi["fwd_recv"][st] = {"v": v, "ts": ts, "max": max_of(st, "throughputs.l2_from_sat.total")}
        v, ts = last_of(st, "throughputs.l2_to_sat_after_sched.total")
        kpi["ret_send"][st] = {"v": v, "ts": ts, "max": max_of(st, "throughputs.l2_to_sat_after_sched.total")}
    # fix 2026-10-21 业务交付整改：主 KPI 换用真实交付边界口径（TAP write 成功差分速率），
    # l2_from_sat 系列仅保留为物理层载波接收参考（fwd_recv / ret_recv 旧字段不动以兼容历史页）。
    kpi["fwd_recv_service"] = {}
    for st in ST_KEYS:
        v, ts = last_of(st, "lan_service_bytes.rx_delivered.rate")
        kpi["fwd_recv_service"][st] = {"v": v, "ts": ts, "max": max_of(st, "lan_service_bytes.rx_delivered.rate")}
    v, ts = last_of("gw6", "lan_service_bytes.rx_delivered.rate")
    kpi.update(ret_recv_service=v, ret_recv_service_ts=ts,
               ret_recv_service_max=max_of("gw6", "lan_service_bytes.rx_delivered.rate"))
    v, ts = last_of("gw6", "lan_service_bytes.tx_tap_read.rate")
    kpi.update(fwd_send_service=v, fwd_send_service_ts=ts,
               fwd_send_service_max=max_of("gw6", "lan_service_bytes.tx_tap_read.rate"))
    for ent in ("gw6", *ST_KEYS):
        v, ts = last_of(ent, "phy.total_cn")
        kpi["total_cn"][ent] = {"v": v, "ts": ts}
        # 丢弃概览：物理层丢帧（帧） 与 队列丢包（包）分开，不混合
        d = (entities_data.get(ent) or {}).get("drops_summary")
        kpi["drops_window"][ent] = d or {"phy_drop_frames": None, "queue_drop_packets": None, "has_loss_data": False}
    return kpi

def entities_available():
    """live 可用性：CSV 存在 + 最近 120s 内有写入。"""
    out = {}
    now = datetime.now()
    for ent, p in LIVE_CSV.items():
        if not os.path.isfile(p):
            out[ent] = {"csv": False, "live": False, "mtime": None}
            continue
        mt = datetime.fromtimestamp(os.path.getmtime(p))
        out[ent] = {"csv": True, "mtime": mt.strftime("%Y-%m-%d %H:%M:%S"),
                    "live": (now - mt).total_seconds() < 120,
                    "age_s": round((now - mt).total_seconds(), 0)}
    return out


# ----------------------------------------------------------------------
# 返向 DAMA 资源调度闭环（fix 2026-10-22 专项）
# ----------------------------------------------------------------------
# 目标：以真实探针再现 ST-1（DAMA）「队列需求 → CR 申请 → GW 调度分配（TTP）→ 实际发送
#   → GW 按终端接收 → LAN 交付」各阶段，量纲不混算，缺数明确标注。
# 数据源（全部已在 METRICS 登记，collect() 统一 1s 桶）：
#   ST-1: queue_size.capacity.be（队列积压 kbits） request.rbdc（申请 Kbits/s 状态）
#         ttp.received / ttp.assignment_kb（分配计划帧数与计划容量 kb，区间计数）
#         allocation.total / allocation.remaining（获分配与剩余 Kbps 状态，含 CRA）
#         throughputs.l2_to_sat_after_sched.total（实际空口发送 Kbps）
#   GW:   rbdc.rbdc_requested_capacity / rbdc_allocated / rbdc_request_number（聚合）
#         vbdc.*（聚合，未启用时列在场值恒 0） global.cra_allocated（聚合 Kbps）
#         up/return_total_capacity & standard.up/return_capacity（Symbols per frame，量纲修复 2026-10-22）
#         service_bytes.rx_from_st1（按源终端接收字节累计 → .rate 差分）
#   ST-2: SALOHA 模式（无 DAMA 申请），仅列实发与 Premium 组重组（该组唯一终端）对照。
# 事件表：由探针区间计数与状态差分推导（推导链在 note 字段注明；引擎 record_event 事件
#   文件通道在本版本为死代码（event_file 恒 NULL），不是可采源，见审计）。
# ---- fix 2026-11-14 DAMA V2.2：dama_panel 3s 桶读缓存 + 并发合并（single-flight）。
# 背景：一次页面轮询 4 个端点（/api/monitor/dama、terminals、channels、carrier-strategy
# 的 load panel）各自独立调用 dama_panel 做同一窗口的全量 CSV 扫描；GIL 串行化下单轮
# CPU 总量 ~7s 超过 5s 轮询间隔，请求雪崩堆积（access.log 实测 11-13s/请求）。单纯
# TTL 缓存无法命中"同时到达"的并发 miss（4 个请求各自开扫），故同桶并发合并为一次
# 扫描：首个请求执扫，其余等待共享同一真实结果——不虚构不改数；新鲜度语义不变
# （stale 判定按 CSV mtime 每请求实时计算，不受本缓存影响）。任务窗口不走缓存。
_DAMA_PANEL_TTL_S = 3.0
_DAMA_PANEL_CACHE = {}
_DAMA_PANEL_INFLIGHT = {}
_dama_panel_lock = threading.Lock()
_dama_panel_cond = threading.Condition(_dama_panel_lock)


def dama_panel(t1=None, t2=None, task_id=None):
    if task_id is not None:
        return _dama_panel_scan(t1, t2, task_id)
    if t2 is None:
        t2 = datetime.now()
    try:
        _bucket = int(t2.timestamp() // _DAMA_PANEL_TTL_S)
        t2q = datetime.fromtimestamp(_bucket * _DAMA_PANEL_TTL_S)
    except (OSError, ValueError, OverflowError):
        t2q = t2
    _delta = t2 - t2q
    t2 = t2q
    t1 = (t1 - _delta) if t1 is not None else (t2 - timedelta(minutes=5))
    _key = (t1.replace(microsecond=0), t2.replace(microsecond=0))
    with _dama_panel_cond:
        _hit = _DAMA_PANEL_CACHE.get(_key)
        if _hit is not None:
            return dict(_hit)          # 浅拷贝：路由层对 generated/range 的改写不污染缓存
        _fut = _DAMA_PANEL_INFLIGHT.get(_key)
        if _fut is None:
            _fut = {"done": False, "result": None, "err": None}
            _DAMA_PANEL_INFLIGHT[_key] = _fut
            _owner = True
        else:
            _owner = False
    if not _owner:
        # 并发合并：等待同桶扫描完成共享结果（10s 保底超时后自行扫描兜底）
        with _dama_panel_cond:
            while not _fut["done"]:
                if not _dama_panel_cond.wait(timeout=10):
                    break
        if _fut["done"] and _fut["result"] is not None:
            return dict(_fut["result"])
    try:
        out = _dama_panel_scan(t1, t2, task_id)
    except Exception as e:
        with _dama_panel_cond:
            _fut["err"] = str(e)
            _fut["done"] = True
            _DAMA_PANEL_INFLIGHT.pop(_key, None)
            _dama_panel_cond.notify_all()
        raise
    with _dama_panel_cond:
        _fut["result"] = out
        _fut["done"] = True
        _DAMA_PANEL_INFLIGHT.pop(_key, None)
        _dama_panel_cond.notify_all()
        if out is not None:
            if len(_DAMA_PANEL_CACHE) > 4:
                for _k in sorted(_DAMA_PANEL_CACHE.keys())[:-4]:
                    _DAMA_PANEL_CACHE.pop(_k, None)
            _DAMA_PANEL_CACHE[_key] = out
    return dict(out)


def _dama_panel_scan(t1=None, t2=None, task_id=None):
    import xml.etree.ElementTree as ET
    E2 = os.path.join(OPENSAND, "ethernet2")

    def _xget(path, *tags, default=None):
        node = ET.parse(path).getroot()
        for t in tags[:-1]:
            found = [c for c in node.iter() if c.tag == t]
            if not found:
                return default
            node = found[0]
        vals = [c.text for c in node.iter() if c.tag == tags[-1]]
        return vals[0].strip() if vals else default

    # ---- 配置（读 profile/topology 实测值，不读注释）----
    conf = {"algorithm": "未知", "fca_kbps": "未知", "simu": "未知", "sts": {}, "carriers": []}
    try:
        conf["algorithm"] = _xget(f"{E2}/gw/profile.xml", "network", "dama_algorithm", default="未知")
        conf["simu"] = _xget(f"{E2}/gw/profile.xml", "network", "simulation", default="未知")
        conf["fca_kbps"] = _xget(f"{E2}/gw/profile.xml", "network", "fca", default="未知")
        # 返向载波（frequency_plan → return_band）
        top = ET.parse(f"{E2}/gw/topology_updated.xml").getroot()
        for band in top.iter("return_band"):
            for item in band.iter("item"):
                conf["carriers"].append({
                    "bandwidth_khz": (item.findtext("bandwidth") or "").strip(),
                    "type": (item.findtext("type") or "").strip(),
                    "group": (item.findtext("group") or "").strip()})
        # 终端分组与 ST dama 配置（st_assignment 的 item 带 terminal_id，载波 item 无）
        # fix 2026-11-09 TerminalLifecycle：遍历目录发现的实体集合（tid 从键推导）
        for ent in ST_KEYS:
            tid = ent[2:]
            p = f"{E2}/{ent}/profile.xml"
            dama_on = (_xget(p, "access", "settings", "dama_enabled", default="false") or "").lower() == "true"
            ra_on = (_xget(p, "access", "settings", "ra_enabled", default="false") or "").lower() == "true"
            grp = ""
            for a in top.iter("item"):
                if (a.findtext("terminal_id") or "").strip() == tid and a.findtext("group"):
                    grp = a.findtext("group").strip()
            if dama_on:
                conf["sts"][ent] = {
                    "mode": "DAMA", "group": grp or "未知",
                    "cra_kbps": _xget(p, "access", "dama", "cra", default=None),
                    "rbdc": {"enabled": (_xget(p, "access", "dama", "rbdc_enabled", default="false") or "").lower() == "true",
                             "max_kbps": _xget(p, "access", "dama", "rbdc_max", default=None)},
                    "vbdc": {"enabled": False},  # profile 无 vbdc_enabled 元素 → 引擎默认 false（审计）
                    "avbdc": "未实现（仅 Sac 枚举）", "fca": "未启用" if str(conf["fca_kbps"]) == "0" else str(conf["fca_kbps"])}
            else:
                conf["sts"][ent] = {"mode": "SALOHA" if ra_on else "未知", "group": grp or "未知",
                                    "note": "随机接入终端：无 CRA/RBDC/VBDC/TTP 机制，容量随 Premium 组 ALOHA 载波"}
    except (OSError, ET.ParseError):
        conf["error"] = "配置文件读取失败"

    # ---- 序列（collect() 统一 1s 桶；缺列/缺样本如实为空）----
    out = {"config": conf, "series": {}, "status": None, "events": [], "available": False, "reason": ""}
    try:
        gw = collect("gw6", ["kpi", "resource", "dama", "service", "ra"], t1, t2, task_id)
        # fix 2026-11-09 TerminalLifecycle：逐实体采集——st1/st2 的 groups 与历史调用参数逐字一致，
        # 新增终端（stN，N≥3）用超集（DAMA+ra 兜底；无列时自动为空，不虚构）
        st_data = {}
        for _k in ST_KEYS:
            _groups = (["dama", "queue", "ret", "resource", "loss"] if _k == "st1" else
                       ["ret", "queue", "ra", "dama", "resource", "loss"])
            st_data[_k] = collect(_k, _groups, t1, t2, task_id)
        s1 = st_data.get("st1") or {"series": {}}
        s2 = st_data.get("st2") or {"series": {}}
    except Exception as e:  # noqa: BLE001
        out["reason"] = f"取数异常: {e}"
        return out
    if not (gw.get("available") or s1.get("available") or s2.get("available")
            or any((st_data.get(_k) or {}).get("available") for _k in ST_KEYS)):
        out["reason"] = "窗口内无任何有效样本"
        return out
    out["available"] = True

    def take(d, key):
        s = (d.get("series") or {}).get(key)
        return s if s and s.get("ts") else None

    ENT = {"gw": gw}
    for _k in ST_KEYS:
        ENT[_k] = st_data.get(_k) or {"series": {}}
    for ent in ENT:
        out["series"][ent] = {}
    # fix 2026-11-09 TerminalLifecycle：per-ST 映射模板化生成——st1/st2 的映射与原清单逐项一致，
    # 新增终端自动获得同款 18 项（基础 3 + v4 载波观测 9 + v5.1 物理 3 + v6 sym 1 + rx_from 2）。
    gw_map = [
        ("rbdc.rbdc_requested_capacity", "rbdc_requested"), ("rbdc.rbdc_allocated", "rbdc_allocated"),
        ("rbdc.rbdc_request_number", "rbdc_req_num"), ("vbdc.vbdc_requested_capacity", "vbdc_requested"),
        ("vbdc.vbdc_allocated", "vbdc_allocated"), ("vbdc.vbdc_request_number", "vbdc_req_num"),
        ("global.cra_allocated", "cra_allocated"),
        ("up/return_total_capacity.available", "cap_total_available"),
        ("up/return_total_capacity.remaining", "cap_total_remaining"),
        ("standard.up/return_capacity.total.available", "cap_std_available"),
        ("standard.up/return_capacity.total.remaining", "cap_std_remaining"),
    ]
    for _k in ST_KEYS:
        gw_map += [
            (f"service_bytes.rx_from_{_k}", f"rx_from_{_k}"),
            (f"service_bytes.rx_from_{_k}.rate", f"rx_from_{_k}_rate"),
            (f"{_k}_allocation.cra_allocation", f"{_k}_cra_alloc"),
            (f"{_k}_allocation.rbdc_allocation", f"{_k}_rbdc_alloc"),
            (f"{_k}_allocation.rbdc_requested_capacity", f"{_k}_rbdc_req"),
            # v4 载波选择决策序列（观测探针；未装 v4 时 take 为空=未采集）
            (f"{_k}_allocation.carrier_group_id", f"{_k}_carrier_group"),
            (f"{_k}_allocation.carrier_group_id_before", f"{_k}_carrier_group_before"),
            (f"{_k}_allocation.served_modcod", f"{_k}_served_modcod"),
            (f"{_k}_allocation.served_modcod_before", f"{_k}_served_modcod_before"),
            (f"{_k}_allocation.required_modcod", f"{_k}_required_modcod"),
            (f"{_k}_allocation.carrier_switch_count", f"{_k}_carrier_switch_count"),
            (f"{_k}_allocation.carrier_switch_reason", f"{_k}_carrier_switch_reason"),
            (f"{_k}_allocation.carrier_candidates_feasible", f"{_k}_carrier_candidates"),
            (f"{_k}_allocation.carrier_candidate_group", f"{_k}_carrier_candidate_group"),
            # v5.1 物理载波分配/切换/耗尽（纯观测）
            (f"{_k}_allocation.allocated_phy_carrier_id", f"{_k}_allocated_phy"),
            (f"{_k}_allocation.phy_carrier_switch_count", f"{_k}_phy_switch_count"),
            (f"{_k}_allocation.phy_capacity_exhausted_count", f"{_k}_capacity_exhausted"),
            # v6 GW TTP 时隙计划符号记账——策略区按 allocated_phy 聚合物理载波负载
            (f"{_k}_allocation.ttp_sym_count", f"{_k}_ttp_sym_count"),
        ]
    gw_map += [
        # fix 2026-10-26 P2：逐组容量池（carrier0 当前配置；carrier1 双载波配置下出现）
        ("standard.up/return_capacity.carrier0.available", "cap_c0_available"),
        ("standard.up/return_capacity.carrier0.remaining", "cap_c0_remaining"),
        ("standard.up/return_capacity.carrier1.available", "cap_c1_available"),
        ("standard.up/return_capacity.carrier1.remaining", "cap_c1_remaining"),
        ("lan_service_bytes.rx_delivered.rate", "gw_delivered_rate"),
    ]
    for key, disp in gw_map:
        s = take(gw, key)
        if s:
            out["series"]["gw"][disp] = {"ts": s["ts"], "v": s["v"]}
    # fix 2026-11-09 TerminalLifecycle：ST 侧序列映射模板化——合并清单循环遍历全部终端
    # （st2 同样获得 queue_pkts 映射，无害增强：列在即取，前端按需消费）。
    st_map = [
        ("request.rbdc", "rbdc_requested_state"), ("request.vbdc", "vbdc_requested_state"),
        ("allocation.total", "alloc_total"), ("allocation.remaining", "alloc_remaining"),
        ("ttp.received", "ttp_frames"), ("ttp.assignment_kb", "ttp_kb"),
        ("queue_size.capacity.be", "queue_kbits"), ("queue_size.packets.be", "queue_pkts"),
        ("throughputs.l2_to_sat_after_sched.total", "sent_kbps"),
        ("throughputs.l2_to_sat_before_sched.be", "arrival_kbps"),
        ("queue_loss.capacity.be", "queue_drop_kbits"),
        # fix 2026-10-27 v5：TTP 实收波形组 ID（验证 GW 决策与终端收到的分配计划一致）
        ("up_return_carrier.received_carrier_id", "received_carrier"),
        ("up_return_carrier.received_phy_carrier_id", "received_phy"),
    ]
    for _k in ST_KEYS:
        for key, disp in st_map:
            s = take(st_data.get(_k) or {}, key)
            if s:
                out["series"][_k][disp] = {"ts": s["ts"], "v": s["v"]}
        # 队列丢弃量定标：queue_loss.capacity.be 原始值为比特（drop_bytes×8，实测定标 1489.5 字节/包与以太帧吻合，
        # CSV 列头 kbits 系引擎标注错误）→ 折算为 kbit（÷1000）
        _qdp = (out["series"].get(_k) or {}).get("queue_drop_kbits")
        if _qdp:
            _qdp["v"] = [None if v is None else round(v / 1000.0, 3) for v in _qdp["v"]]
    # ST-2（SALOHA/Premium 组唯一终端）：GW 侧该组重组交付字节（独占≡逐终端）——历史语义保留
    if "st2" in out["series"]:
        s = take(gw, "aloha.pdu_done_bytes.premium")
        if s:
            out["series"]["st2"]["pdu_done_bytes"] = {"ts": s["ts"], "v": s["v"]}

    def lastval(ent, key):
        s = (out["series"].get(ent) or {}).get(key)
        return (s["v"][-1], s["ts"][-1]) if s and s["v"] else (None, None)

    cra_v, cra_ts = lastval("gw", "cra_allocated")
    req_v, req_ts = lastval("gw", "rbdc_requested")
    alloc_v, alloc_ts = lastval("gw", "rbdc_allocated")
    st1_al, st1_al_ts = lastval("st1", "alloc_total")
    cap_av, cap_ts = lastval("gw", "cap_total_available")
    cap_av, _ = lastval("gw", "cap_total_available")
    cap_rm, _ = lastval("gw", "cap_total_remaining")
    # fix 2026-11-09 TerminalLifecycle：sts 模式状态动态生成（st1_mode/st2_mode 历史字段保留）
    sts_status = {f"{_k}_mode": ((conf.get("sts") or {}).get(_k) or {}).get("mode") for _k in ST_KEYS}
    out["status"] = {
        "algorithm": conf.get("algorithm"),
        "st1_mode": sts_status.get("st1_mode"), "st2_mode": sts_status.get("st2_mode"),
        **sts_status,
        "cra_allocated_kbps": cra_v, "rbdc_requested_kbps": req_v, "rbdc_allocated_kbps": alloc_v,
        "st1_alloc_total_kbps": st1_al,
        "cap_total_available_sympf": cap_av, "cap_total_remaining_sympf": cap_rm,
        "last_ts": max([t for t in (cra_ts, req_ts, alloc_ts, st1_al_ts, cap_ts) if t] or [""]),
        "units_note": "申请/分配为 Kbits/s；容量池为 Symbols per frame（每帧符号数，返向帧 26.5ms；2026-10-22 引擎量纲修复，原 Sym/s 标签与剩余量扣减混用速率/kbps 已纠正）；TTP 计划为 Kbits/区间——量纲不同不可相加",
    }

    # ---- 三区域公式块（A 请求与分配等式 / B TTP 两级换算 / C 实际传输对照；全部真实数据动态计算）----
    def smap(ent, key):
        s = (out["series"].get(ent) or {}).get(key) or {}
        return dict(zip(s.get("ts", []), s.get("v", [])))

    frame_ms = None
    try:
        frame_ms = float(_xget(f"{E2}/gw/topology_updated.xml", "return_duration") or 0) or None
    except (OSError, ET.ParseError, ValueError, TypeError):
        frame_ms = None
    # fix 2026-10-23：ST-2 切 DAMA 后 GW 聚合分配＝Σ各终端，聚合值不再与单终端获配直接对照——
    # 流程卡换算链改为逐终端口径：GW 逐终端探针之和 → ×帧长 → 单帧计划容量 → 反算获配 → 该终端实测
    def _chain(ent, cra_key, rb_key):
        cra_m, rb_m = smap("gw", cra_key), smap("gw", rb_key)
        times = sorted(set(cra_m) | set(rb_m))
        total = {t: (cra_m.get(t) or 0) + (rb_m.get(t) or 0) for t in times}
        # 峰值秒选择：优先取窗口内有真实发送活动且分配双侧稳定的秒（与前/后秒变化均 ≤5%——
        # 保证该档分配的 TTP 计划已持续下发至少 1 秒、终端实测已到达；星地控制时延约 1 秒，
        # 建链/爬坡瞬间的单秒尖峰不作对照基准）；无活动秒则回退到稳定秒中的最大分配秒；
        # 并列时优先 TTP 帧数完整的秒（避免窗口边缘的部分桶）
        sent_m = smap(ent, "sent_kbps")
        ttp_f_m = smap(ent, "ttp_frames")
        nxt = {t: times[i + 1] if i + 1 < len(times) else None for i, t in enumerate(times)}
        prv = {t: times[i - 1] if i > 0 else None for i, t in enumerate(times)}

        def _stable(t):
            a = total.get(t) or 0
            for u in (prv.get(t), nxt.get(t)):
                if u is None:
                    continue  # 窗口边界秒：缺侧不判
                b = total.get(u) or 0
                if abs(b - a) > max(50.0, 0.05 * max(a, b)):
                    return False
            return True

        active = [t for t in times if (sent_m.get(t) or 0) > 0]
        stable = [t for t in times if _stable(t)]
        pool = [t for t in active if _stable(t)] or stable or times
        peak_t = max(pool, key=lambda t: (total.get(t, 0), ttp_f_m.get(t) or 0)) if pool else None
        cra_vs = [v for v in cra_m.values() if v is not None]
        ch = {"peak_ts": peak_t, "has_activity": bool(active),
              "cra_kbps": cra_m.get(peak_t), "cra_max_kbps": max(cra_vs) if cra_vs else None,
              "rbdc_kbps": rb_m.get(peak_t),
              "total_kbps": total.get(peak_t) if peak_t else None}
        if peak_t is not None and frame_ms:
            exact = (total[peak_t] * frame_ms) / 1000.0
            plan = math.ceil(exact)
            ch.update({"plan_kbit_exact": round(exact, 5), "plan_kbit": plan,
                       "alloc_calc_kbps": math.ceil(plan * 1000 / frame_ms)})
        al_m = smap(ent, "alloc_total")
        ttp_kb_m = smap(ent, "ttp_kb")
        ch["alloc_meas_kbps"] = al_m.get(peak_t)
        if peak_t is not None and ttp_kb_m.get(peak_t) and ttp_f_m.get(peak_t):
            ch["ttp_per_frame_meas_kbit"] = round(ttp_kb_m[peak_t] / ttp_f_m[peak_t], 2)
            # 按秒平均计划速率仅在完整秒桶（≥30 帧）时给出，部分桶如实标注不计
            if ttp_f_m[peak_t] >= 30:
                ch["ttp_mean_rate_meas_kbps"] = ttp_kb_m[peak_t]
            else:
                ch["ttp_mean_rate_partial"] = True
        if ch.get("alloc_calc_kbps") is not None and ch.get("alloc_meas_kbps") is not None:
            ch["alloc_calc_minus_meas_kbps"] = round(ch["alloc_calc_kbps"] - ch["alloc_meas_kbps"], 1)
        return ch

    F = {"frame_ms": frame_ms}
    F["st1"] = _chain("st1", "st1_cra_alloc", "st1_rbdc_alloc")
    _st2_mode = ((conf.get("sts") or {}).get("st2") or {}).get("mode")
    F["st2"] = _chain("st2", "st2_cra_alloc", "st2_rbdc_alloc") \
        if "st2" in ST_KEYS and _st2_mode == "DAMA" and (out["series"].get("st2") or {}).get("alloc_total") else None
    # fix 2026-11-09 TerminalLifecycle：新终端（stN，N≥3）调度链入 F["sts"] 动态集合
    # （F["st1"]/F["st2"] 历史字段保留供前端；实体缺席时 _chain 输入空序列安全返回 None 值）
    for _k in ST_KEYS:
        if _k in ("st1", "st2"):
            continue
        F.setdefault("sts", {})[_k] = _chain(_k, f"{_k}_cra_alloc", f"{_k}_rbdc_alloc") \
            if (out["series"].get(_k) or {}).get("alloc_total") else None
    _chains_all = [ch for ch in [F.get("st1"), F.get("st2"), *(F.get("sts") or {}).values()] if ch]
    any_active = any(bool(ch.get("has_activity")) for ch in _chains_all)
    stale = (not any_active) and any((ch or {}).get("total_kbps") for ch in _chains_all)
    if stale:
        F["stale_note"] = ("窗口内各 DAMA 终端均无发送活动，但 GW 仍保留最后一次 CR 的申请与分配——"
                           "ST 空闲且需求无变化时停发 CR（buildSAC 判定），GW 侧仅在收到新 CR 时更新存量请求；"
                           "引擎 v2（2026-10-26 安装实测生效）在距上次真实 CR 超过 rbdc_timeout（sync_period+1 超帧）后"
                           "自动清除存量请求（实测：受理后停发 CR 2~13 秒内清零、RBDC 分配归零、总分配回落 CRA）；"
                           "本提示出现说明存量仍在超时窗口内（CR 刚停或周期性到达），可结合受理曲线与事件表核实。"
                            "以下数值为调度器真实状态，非显示错误；存量占用容量池时（剩余≈0）新终端接入无余量。")

    # ---- fix 2026-10-26 P2：载波选择决策观测（引擎 v4 纯观测探针；未装 v4 时字段=未采集，不推算）----
    # 语义边界：组 ID 为频带项配置序号（GW 侧容量记账概念，非物理载波 ID）；
    # ST 实际发送永远走固定仿真传输载波（infrastructure data_in_st），"组切换"不对应物理频率切换。
    CARR_REASON_TXT = {1: "当前组可服务·保持（粘滞）", 2: "切换至可满足所需格式的组",
                       3: "回退最近可用组（服务格式低于所需）", 4: "无可行组·本超帧不分配",
                       # fix 2026-10-27 v5：动态选择新增原因码
                       5: "上调切换·候选组连续确认后生效（v5）", 6: "上调待确认（候选组更优但未达确认/驻留条件）"}
    try:
        roll_off_ret = float(_xget(f"{E2}/gw/topology_updated.xml", "roll_off", "return") or 0)
    except (TypeError, ValueError):
        roll_off_ret = None
    dama_bands_cfg = []
    for _c in (conf.get("carriers") or []):
        if (c_type := (_c.get("type") or "").strip()) == "DAMA":
            try:
                _bw_mhz = float(_c.get("bandwidth_khz")) / 1000.0
            except (TypeError, ValueError):
                _bw_mhz = None
            _sym = (_bw_mhz / (1 + roll_off_ret)) if (_bw_mhz is not None and roll_off_ret is not None) else None
            _cap_cfg = (math.ceil(_sym * 1e6 * frame_ms / 1000.0)
                        if (_sym is not None and frame_ms) else None)  # Sym/帧，与引擎 TerminalCategory.h:211 同式
            dama_bands_cfg.append({"group_id": len(dama_bands_cfg), "bandwidth_mhz": _bw_mhz,
                                   "symbol_rate_mbaud": _sym, "cap_cfg_sym_per_frame": _cap_cfg,
                                   "band": _c.get("bandwidth_khz"), "group": _c.get("group")})

    def _carrier_obs(ent):
        """逐终端载波决策快照（全部取实测末值/窗口统计；无序列=引擎 v4 未安装或无决策样本）。"""
        s = out["series"].get("gw") or {}
        # fix 2026-10-27 v5：ST 侧 TTP 实收组（与 GW 决策对照）
        s_ent = out["series"].get(ent) or {}
        recv_ser = s_ent.get("received_carrier")
        recv_carrier = (recv_ser["v"][-1]
                        if recv_ser and recv_ser.get("v") else None)
        def _lv(key):
            ser = s.get(key)
            if not ser or not ser.get("v"):
                return None
            return ser["v"][-1]
        def _win(key):
            ser = s.get(key) or {}
            return [v for v in ser.get("v", []) if v is not None]
        grp, grp_b = _lv(f"{ent}_carrier_group"), _lv(f"{ent}_carrier_group_before")
        served, served_b = _lv(f"{ent}_served_modcod"), _lv(f"{ent}_served_modcod_before")
        req_fmt = _lv(f"{ent}_required_modcod")
        reason = _lv(f"{ent}_carrier_switch_reason")
        cands = _lv(f"{ent}_carrier_candidates")
        sw_all = _win(f"{ent}_carrier_switch_count")
        cand_ser = s.get(f"{ent}_carrier_candidate_group")
        cand_grp = (cand_ser["v"][-1] if cand_ser and cand_ser.get("v") else None)
        return {
            "installed": grp is not None,
            "group_after": grp, "group_before": grp_b,
            "served_modcod": served, "served_modcod_before": served_b,
            "required_modcod": req_fmt,
            "received_carrier": recv_carrier,
            # 一致性：GW 决策组 == ST 从 TTP 实收组（双侧均在时判定；引擎 v5 新增）
            "carrier_consistent": (None if (grp is None or recv_carrier is None)
                                    else (grp == recv_carrier)),
            "candidate_group": (None if (cand_grp is None or cand_grp < 0) else cand_grp),
            "reason_code": reason,
            "reason_text": CARR_REASON_TXT.get(reason) if reason in CARR_REASON_TXT else
                           ("未采集" if reason is None else f"未知码 {reason}"),
            "candidates_mask": cands,
            "switch_count_window": sum(sw_all) if sw_all else 0,
            "switch_active_seconds": sum(1 for v in sw_all if v and v > 0),
        }

    F["carrier"] = {
        "sts": {_k: _carrier_obs(_k) for _k in ST_KEYS},   # 键动态（含 st1/st2——原消费键不变）
        "groups_cfg": dama_bands_cfg,
        "roll_off_return": roll_off_ret,
        "st_tx_channel_note": ("ST 实际发送永远走固定仿真传输载波（infrastructure.xml data_in_st UDP 通道），"
                               "不随波形组切换改变物理频率——组切换只改变 GW 侧容量记账池与服务格式"),
        "reason_txt": CARR_REASON_TXT,
    }
    # 逐组容量池对账（同量纲 Sym/帧 并列展示；分配 kbps 为另一量纲不拼等式——量纲红线）
    for _g in dama_bands_cfg:
        gid = _g["group_id"]
        _av = lastval("gw", f"cap_c{gid}_available")[0]
        _rm = lastval("gw", f"cap_c{gid}_remaining")[0]
        _g["cap_available_sym"] = _av
        _g["cap_remaining_sym"] = _rm
        _g["cap_used_sym"] = (_av - _rm) if (_av is not None and _rm is not None) else None
        # 组内终端分配（Kbps，按运行时组归属聚合；未装 v4 时归属未知→不归入任何组。
        # 例外：单组配置下归属数学上唯一（类别内仅一个组），允许归组并显式标注依据）
        _single_group = len(dama_bands_cfg) == 1
        _g["terminals"] = []
        for _ent in ST_KEYS:
            _cra_key, _rb_key = f"{_ent}_cra_alloc", f"{_ent}_rbdc_alloc"
            _obs = F["carrier"]["sts"][_ent]
            if _obs.get("group_after") == gid or (_single_group and gid == 0):
                _cra = lastval("gw", _cra_key)[0] or 0
                _rb = lastval("gw", _rb_key)[0] or 0
                _g["terminals"].append({"st": _ent.upper(), "cra_kbps": _cra, "rbdc_kbps": _rb,
                                        "total_kbps": _cra + _rb, "served_modcod": _obs.get("served_modcod"),
                                        "basis": "探针" if _obs.get("group_after") == gid else "单组配置归属无歧义（非探针）"})
        _g["allocated_kbps_sum"] = sum(t["total_kbps"] for t in _g["terminals"]) if _g["terminals"] else None



    # VBDC 独立模块（累加式请求、分配后扣减；当前未启用，列在场恒 0，如实标注不虚构）
    vb_req, vb_al = smap("gw", "vbdc_requested"), smap("gw", "vbdc_allocated")
    vb_num_s = (out["series"].get("gw") or {}).get("vbdc_req_num") or {}
    vb_req_v = [v for v in vb_req.values() if v is not None]
    vb_al_v = [v for v in vb_al.values() if v is not None]
    F["vbdc"] = {
        "enabled": (((conf.get("sts") or {}).get("st1") or {}).get("vbdc") or {}).get("enabled", False),
        "req_pending_last_kbit": vb_req_v[-1] if vb_req_v else None,
        "req_pending_max_kbit": max(vb_req_v) if vb_req_v else None,
        "alloc_last_kbit": vb_al_v[-1] if vb_al_v else None,
        "alloc_max_kbit": max(vb_al_v) if vb_al_v else None,
        "req_num_sum": sum(v for v in vb_num_s.get("v", []) if v is not None),
        "has_real_alloc": bool(vb_al_v) and max(vb_al_v) > 0,
        "note": "VBDC 请求为累加式（待满足量 += 本次请求量，受上限约束；源码 setRequiredVbdc 内部为累加），"
                "分配后扣减（待满足量 −= 本次分配量，不足清零）；AVBDC 替换语义引擎未实现（Sac 枚举存在、处理分支缺失）；"
                "当前配置未启用，探针列在场恒 0，不虚构数值",
    }

    # 分配类别启用状态（配置实测 + 探针列印证）
    st1c = (conf.get("sts") or {}).get("st1") or {}
    F["categories"] = [
        {"key": "CRA", "name": "CRA 固定分配速率", "enabled": True, "cfg": st1c.get("cra_kbps"), "unit": "Kbps",
         "note": "预配置恒定速率；时隙对齐后探针值随 MODCOD 浮动"},
        {"key": "RBDC", "name": "RBDC 动态分配速率", "enabled": (st1c.get("rbdc") or {}).get("enabled", False),
         "cfg": (st1c.get("rbdc") or {}).get("max_kbps"), "unit": "Kbps", "note": "按需申请-分配（rbdc_max 上限）"},
        {"key": "VBDC", "name": "VBDC 动态分配数据量", "enabled": F["vbdc"]["enabled"], "cfg": None, "unit": "Kbits",
         "note": "按数据量请求；当前未启用（列在场恒 0）"},
        {"key": "AVBDC", "name": "AVBDC 绝对数据量请求", "enabled": False, "cfg": None, "unit": "—",
         "note": "引擎未实现（仅 Sac 枚举，无处理分支），不展示分配值"},
        {"key": "FCA", "name": "FCA 空闲容量分配", "enabled": str(conf.get("fca_kbps")) not in ("0", "未知", "None"),
         "cfg": conf.get("fca_kbps"), "unit": "Kbps", "note": "fca=0 未启用（探针不注册），等式中排除"},
    ]

    # 实际传输对照（对照秒取 ST-1 实发最大秒；无业务时与 ST-1 峰值秒重合）
    sent_all_m = smap("st1", "sent_kbps")
    st_al_m = smap("st1", "alloc_total")
    peak_t = F["st1"]["peak_ts"]
    _s1_act = sorted(t for t, v in sent_all_m.items() if (v or 0) > 0)
    ref_t = max(_s1_act, key=lambda t: sent_all_m[t]) if _s1_act else peak_t
    rx_m, dl_m = smap("gw", "rx_from_st1_rate"), smap("gw", "gw_delivered_rate")
    def wmax(m):
        vs = [v for v in m.values() if v is not None]
        return max(vs) if vs else None
    F["transmission"] = {
        "ref_ts": ref_t,
        "alloc_kbps": st_al_m.get(ref_t), "sent_kbps": sent_all_m.get(ref_t),
        "gw_rx_kbps": rx_m.get(ref_t), "delivered_kbps": dl_m.get(ref_t),
        "sent_max_kbps": wmax(sent_all_m), "gw_rx_max_kbps": wmax(rx_m), "delivered_max_kbps": wmax(dl_m),
        "alloc_max_kbps": wmax(st_al_m),
    }
    # 存量分配滞留提示：窗口内无发送需求但 RBDC 分配非零（v1 超时清零受 credit 分支自持未生效的真实行为）
    sent_max_all = wmax(sent_all_m) or 0
    rb_m_agg = smap("gw", "rbdc_allocated")
    rb_last = [v for v in rb_m_agg.values() if v is not None]
    if sent_max_all < 1.0 and rb_last and rb_last[-1] > 0:
            F["stale_alloc_note"] = ("窗口内终端无发送需求（实发峰值 <1 Kbps）但 GW 仍保留 RBDC 分配——"
                                  "源码定性：ST 侧申请归零且与前值相同时停发 CR（buildSAC），GW 侧仅在收到新 CR 时更新存量请求；"
                                  "引擎 v2（2026-10-26 安装实测生效）在距上次真实 CR 超过 rbdc_timeout 后自动清除存量"
                                  "（实测 2~13 秒内清零），本提示出现说明分配仍在超时窗口内，属正常过渡态。"
                                  "以下数值为调度器真实状态，非展示错误。")

    # 终端业务队列等式（与 NCC 容量请求积压为不同对象，不得混看）
    q_m, ar_m, se_m = smap("st1", "queue_kbits"), smap("st1", "arrival_kbps"), smap("st1", "sent_kbps")
    dr_m = smap("st1", "queue_drop_kbits")
    q_pairs = sorted((t, v) for t, v in q_m.items() if v is not None)
    ar_sum = sum(v for v in ar_m.values() if v is not None)
    se_sum = sum(v for v in se_m.values() if v is not None)
    dr_sum = sum(v for v in dr_m.values() if v is not None)
    F["queue"] = {
        "start_ts": q_pairs[0][0] if q_pairs else None, "start_kbit": q_pairs[0][1] if q_pairs else None,
        "end_ts": q_pairs[-1][0] if q_pairs else None, "end_kbit": q_pairs[-1][1] if q_pairs else None,
        "arrival_total_kbit": round(ar_sum, 1) if ar_m else None,
        "sent_total_kbit": round(se_sum, 1) if se_m else None,
        "drop_total_kbit": round(dr_sum, 1) if dr_m else None,
        "drop_max_kbit": round(max([v for v in dr_m.values() if v is not None]), 1) if dr_m else None,
        "drop_scale_note": "丢弃量探针原始值为比特（drop_bytes×8，实测定标 1489.5 字节/包与以太帧长吻合，CSV 列头 kbits 系引擎标注错误），已÷1000 折算为 kbit；"
                          "丢弃发生在 DVB FIFO 入队判定处、不计入调度前速率（before_sched）口径（实测：入队累计≈出队累计），故不入下式等式、另行计量，避免双重计量",
        "note": "新增业务数据量取调度前速率（before_sched.be，be 类，入队口径）在 1 秒桶内求和；实际发送数据量取空口发送速率按秒求和"
                "（当前业务仅走 be 队列，其他类恒 0）；桶化求和为近似，等式残差如实展示不作强行闭合",
    }
    if all(F["queue"].get(k) is not None for k in ("start_kbit", "end_kbit", "arrival_total_kbit", "sent_total_kbit")):
        # 入队口径等式：末 ＝ 初 ＋入队 − 出队 ± 残差（丢弃不入式，见 drop_scale_note）
        F["queue"]["residual_kbit"] = round(F["queue"]["end_kbit"] - (F["queue"]["start_kbit"] +
                                     F["queue"]["arrival_total_kbit"] - F["queue"]["sent_total_kbit"]), 1)

    # 符号预算→剩余容量统计（P7）：负剩余秒数与最小值（满载取整边界提示用真实计数）
    cap_av_m, cap_rm_m = smap("gw", "cap_std_available"), smap("gw", "cap_std_remaining")
    rm_vals = [v for v in cap_rm_m.values() if v is not None]
    neg_secs = [v for v in rm_vals if v < 0]
    av_vals = [v for v in cap_av_m.values() if v is not None]
    F["symbols"] = {
        "available_last": av_vals[-1] if av_vals else None,
        "remaining_last": rm_vals[-1] if rm_vals else None,
        "remaining_min": min(rm_vals) if rm_vals else None,
        "negative_seconds": len(neg_secs),
        "negative_min": min(neg_secs) if neg_secs else None,
        "note": "剩余符号容量 ＝ 符号预算（132500 Sym/帧，恒定） − 分配占用符号（占用为计算值＝预算−剩余）；"
                "占用与 Kbps 无固定换算系数（MODCOD/取整链），不可互算；负剩余为满载时一个时隙粒度的取整边界"
                "（调度决策链 remaining_capacity_pktpf 不超发），如实展示不作清洗",
    }
    # 历史窗口识别：负剩余远超时隙粒度（< -10000 Sym/帧）→ 修复前引擎量纲错误遗留的历史数据（2026-10-22 13:49 安装修复，重启后新窗口值域 0~132500）
    F["symbols"]["prefix_window"] = bool(F["symbols"].get("negative_min") is not None and F["symbols"]["negative_min"] < -10000)
    out["formulas"] = F

    # ---- 事件推导（区间计数与状态沿；note 注明推导链）----
    events = []

    def m2map(s):  # 1s 序列 → {秒: 值}
        return dict(zip(s["ts"], s["v"])) if s else {}

    gw_cr = m2map((out["series"]["gw"] or {}).get("rbdc_req_num"))
    # fix 2026-10-23：rbdc.rbdc_request_number 真实语义为"每帧参与 RBDC 分配的非零请求终端数"区间计数
    # （DamaCtrlRcs2Legacy.cpp computeDamaRbdc：request_pktpf>0 时 req_num++），非 CR 到达次数——引擎无逐条 CR 到达探针；
    # 连续量按设计只记状态沿（0↔非0 开始/停止参与），秒级数值看图
    _cr_edge = None
    for ts, n in sorted(gw_cr.items()):
        active = (n or 0) > 0
        if active != _cr_edge:
            events.append({"ts": ts, "ent": "GW", "cls": "RBDC",
                           "type": "RBDC 请求参与开始" if active else "RBDC 请求参与停止",
                           "value": n, "unit": "终端·帧",
                           "note": ("GW rbdc.rbdc_request_number 1s 桶和由 0→非0（存在参与 RBDC 分配的非零请求终端；存量滞留时持续参与）"
                                    if active else "GW rbdc.rbdc_request_number 1s 桶和归 0（无参与分配的非零请求终端）")})
            _cr_edge = active
    # fix 2026-10-23：事件表逐终端化——ST-2 切 DAMA 后与 ST-1 同口径（SALOHA 时无 request/ttp 序列自动跳过）；
    # fix 2026-11-09 TerminalLifecycle：遍历动态终端集合；
    # TTP 事件改状态沿（开始到达/停止/计划容量变化），不再每秒一条（连续量看图）
    for ent in ST_KEYS:
        name = "ST-" + ent[2:]
        req_s = (out["series"].get(ent) or {}).get("rbdc_requested_state") or {}
        prev = None
        for ts, v in zip(req_s.get("ts", []), req_s.get("v", [])):
            if v is None:
                continue
            if prev is not None and v != prev:
                events.append({"ts": ts, "ent": name, "cls": "RBDC", "type": "申请速率变化",
                               "value": v, "unit": "Kbits/s", "note": f"request.rbdc 状态 {prev}→{v}（探针状态差分）"})
            prev = v
        ttp_f = m2map((out["series"].get(ent) or {}).get("ttp_frames"))
        ttp_k = m2map((out["series"].get(ent) or {}).get("ttp_kb"))
        seen_any = False
        prev_pf = None
        for ts in sorted(ttp_f):
            n, kb = ttp_f.get(ts) or 0, ttp_k.get(ts)
            pf = round(kb / n, 2) if (n and kb is not None) else None
            if n and not seen_any:
                events.append({"ts": ts, "ent": name, "cls": "分配", "type": "TTP 分配计划开始到达",
                               "value": pf if pf is not None else n,
                               "unit": "kbit/帧" if pf is not None else "帧",
                               "note": f"ttp.received ×{n}" + (f"· 每帧计划容量 {pf} kbit" if pf is not None else "· 本周期无针对本 ST 的 plan")})
                seen_any = True
                prev_pf = pf
            elif not n and seen_any:
                events.append({"ts": ts, "ent": name, "cls": "分配", "type": "TTP 分配计划停止",
                               "value": 0, "unit": "帧", "note": "本秒无 TTP 到达（ttp.received 1s 桶和为 0）"})
                seen_any = False
            # 计划容量变化按每帧容量（kb÷帧数）判定——1 秒桶和因每秒 37/38 帧抖动不稳健；
            # 仅完整秒桶（≥30 帧）参与判定，窗口边缘部分桶不入事件
            if pf is not None and n >= 30 and pf != prev_pf:
                events.append({"ts": ts, "ent": name, "cls": "分配", "type": "TTP 计划容量变化",
                               "value": pf, "unit": "kbit/帧",
                               "note": f"每帧计划容量 {prev_pf}→{pf} kbit（ttp.assignment_kb÷ttp.received，分配计划更新沿）"})
                prev_pf = pf
        # fix 2026-10-27 v5：载波组切换事件（GW 决策组 ID 状态沿；切换计数/原因码看图与决策表）
        cg = (out["series"].get("gw") or {}).get(f"{ent}_carrier_group")
        if cg:
            prev_g = None
            for ts, v in zip(cg.get("ts", []), cg.get("v", [])):
                if v is None:
                    continue
                if prev_g is not None and v != prev_g:
                    events.append({"ts": ts, "ent": name, "cls": "载波", "type": "波形组切换",
                                   "value": v, "unit": "组",
                                   "note": (f"GW 决策组 {prev_g}→{v}（{ent} carrier_group_id 状态沿；"
                                            "组 ID=返向频带项配置序号/GW 容量记账概念，非物理载波号）")})
                prev_g = v
        # 发送/GW 按源终端接收沿（0 ↔ 非0 跳变才记事件；连续量看图）
        s = (out["series"].get(ent) or {}).get("sent_kbps")
        if s:
            edge = None
            for ts, v in zip(s["ts"], s["v"]):
                if v is None:
                    continue
                active = v > 1.0
                if active != edge:
                    events.append({"ts": ts, "ent": name, "cls": "数据",
                                   "type": f"实际发送{'开始' if active else '停止'}",
                                   "value": round(v, 1), "unit": "Kbps", "note": "探针速率阈值 1Kbps 的 0↔非0 沿"})
                    edge = active
        rx_s = (out["series"].get("gw") or {}).get(f"rx_from_{ent}_rate")
        if rx_s:
            edge = None
            for ts, v in zip(rx_s["ts"], rx_s["v"]):
                if v is None:
                    continue
                active = v > 1.0
                if active != edge:
                    events.append({"ts": ts, "ent": name, "cls": "数据",
                                   "type": f"GW 收到 {name}{'开始' if active else '停止'}",
                                   "value": round(v, 1), "unit": "Kbps",
                                   "note": "按源终端接收速率（service_bytes.rx_from_st 差分）阈值 1Kbps 的 0↔非0 沿"})
                    edge = active
    # 容量触底与队列积压沿
    capr = (out["series"]["gw"] or {}).get("cap_std_remaining") or {}
    edge = None
    for ts, v in zip(capr.get("ts", []), capr.get("v", [])):
        if v is None:
            continue
        zero = v == 0
        if zero != edge:
            events.append({"ts": ts, "ent": "GW", "cls": "容量", "type": "Standard 组返向剩余容量为 0" if zero else "Standard 组返向容量恢复",
                           "value": v, "unit": "Symbols per frame", "note": "capacity.remaining 状态沿（remaining=0 时新 CR 无法足额分配；量纲修复 2026-10-22 后语义成立）"})
            edge = zero
    for ent, name in (("st1", "ST-1"), ("st2", "ST-2")):
        q = (out["series"].get(ent) or {}).get("queue_kbits") or {}
        edge = None
        for ts, v in zip(q.get("ts", []), q.get("v", [])):
            if v is None:
                continue
            backlogged = v > 0.5
            if backlogged != edge:
                events.append({"ts": ts, "ent": name, "cls": "队列", "type": "队列积压" if backlogged else "队列排空",
                               "value": v, "unit": "kbits", "note": "queue_size.capacity.be >0.5 kbits 沿（供给不足或速率超配时积压）"})
                edge = backlogged
    events.sort(key=lambda e: e["ts"])
    out["events"] = events
    # 闭环窗口核对（该窗口有业务时）：各 DAMA 终端发送 vs GW 按源终端接收
    act = []
    for ent in ST_KEYS:
        name = "ST-" + ent[2:]
        snt = (out["series"].get(ent) or {}).get("sent_kbps")
        if snt and any((v or 0) > 1 for v in snt["v"]):
            act.append(name)
    out["closure"] = {"active_sts": act,
                      "note": ("闭环口径：sent（空口发射含封装开销，DvbFifo 出队口径）与 GW 按源终端接收（GSE 解封装后以太帧全长）分属发射/接收视角，差值为封装开销与采样窗错位，非丢失"
                               if act else "窗口内各终端无活跃发送")}
    return out


# ----------------------------------------------------------------------
# 返向 ALOHA 流量对账（recon）
# ----------------------------------------------------------------------
# 口径核实结论（源码级，2026-10-20 引擎探针版）：
#   tx_total    ST 真实空口发射 = aloha.tx_first_bytes + tx_retx_bytes + tx_dup_bytes
#                （addPacketInFrames 出口处记账，含 saloha 头 19B/分片；重传/副本均在内）。
#                旧 st_send 口径（DvbFifo 出队字节）缺失重传与副本，已废弃不入主等式。
#   gw_deliver  fix 2026-10-21 整改：改为引擎真实交付边界探针 lan_service_bytes.rx_delivered
#                （BlockLanAdaptation TAP write() 成功字节累计）差分速率，弃用旧差值推算
#                （evc 双向 − GW 前向注入：采样错位毛刺，实测前向任务误报 10.3Mbps）。
#   cap_drop    aloha.cap_drop_bytes：容量预算拒绝的真实字节（scheduleCategory 逐包记账），
#                与交付同层互斥；取代旧 cap_est（包数×估算片长 771B）。
#   分类等式    rx = admitted + cap_drop + dup_drop + sim_drop + reject（同层互斥完备，
#                2026-10-20 两场景实测精确闭合，见 reports/recon-20261020/recon-summary.md）。
#   头开销      admitted_pkts × 19B（saloha_data_hdr_t 17B packed + 2B 单副本 TS 数组；
#                场景1 实证：20,102B 头开销 ÷ 1058 准入分片 = 19.0）。
#   orphan      孤片滞留 = admitted − 头开销 − pdu_done（推算值：已准入但不完整 PDU 的分片
#                滞留在 GW 重组缓存，无直接探针；标 kind=derived，不伪装成探针值）。
#   gw_coll     emu 透明转发下冲突被 CRDSA 副本解析吸收（#19），恒 0 属预期。
#   st_drop     重试耗尽后 ST 端丢弃；其历次发射已在 tx_total，不重复扣减。
#   st_qloss    MAC FIFO 入队丢弃，未上空口，与 tx_total（发射侧）互斥，单独展示。
# 对账等式（同一 1s 桶、且三要素均非缺失时才计算）：
#   tx_total = gw_deliver + cap_drop + residual
#   residual 构成已全部可分层量化（头开销/孤片/LAN 管道在途/窗口边界在途），
#   见分层账本（meta.totals）；不再需要"无法分离"的笼统解释。
# 注：旧参数 frag_bytes（估算片长）已废弃，保留签名仅为兼容旧 URL/调用方。
SALOHA_HDR_BYTES = 19  # 引擎分片头实测值（见上）

def aloha_recon(scope="overview", t1=None, t2=None, task_id=None, frag_bytes=None):
    """返向 ALOHA 流量对账数据（真实字节探针版）。
    scope: overview=ST1+ST2 合计；st1/st2=单终端（GW 侧探针是全网关聚合，不随 ST 拆分）。
    返回 {available, reason, series{}, meta{totals,...}, axis[]}。"""
    # —— frag 参数已废弃（口径切换为真实字节探针），仅保留调用兼容 ——
    _ = frag_bytes
    # fix 2026-11-09 TerminalLifecycle：scope 白名单动态化（目录发现的实体集合）
    st_list = list(ST_KEYS) if scope == "overview" else ([scope] if scope in ST_KEYS else [])
    if not st_list:
        return {"available": False, "reason": f"scope 必须是 overview/{'/'.join(ST_KEYS)}", "series": {}, "meta": {}}

    def _load(ent):
        if task_id:
            path = os.path.join(TASKS, task_id, "csv_window", TASK_CSV[ent])
            src = "task-window"
        else:
            path = LIVE_CSV[ent]
            src = "live-csv"
        if not os.path.isfile(path):
            return None, src
        header, rows = read_probe_csv(path, t1, t2)
        return (header, rows) if header else (None, src)

    ents = ["gw6"] + st_list
    loaded = {e: _load(e) for e in ents}
    # —— 按列取 1s 桶序列；同时区分「探针未注册」与「窗口无样本」——
    # spec: (short, prefix, kind) kind: rate=桶均值 count=桶求和；rate5=五类求和后桶均值；
    # counter=SAMPLE_LAST 累计计数器桶取末值（差分在调用方做）
    def _bucket(header, rows, short, kind, prefix):
        if header is None:
            return None  # 无 CSV/无数据（未加载成功）
        colnames = _resolve_cols(header)
        cols = []
        if kind == "rate5":
            for q in ("be", "af", "ef", "sig", "nm"):
                cn = _match(colnames, f"{short}.{q}", prefix)
                if cn is not None:
                    cols.append(colnames[cn])
            if not cols:
                return "unregistered"
            short_k = "rate"
        else:
            cn = _match(colnames, short, prefix)
            if cn is None:
                return "unregistered"
            cols = [colnames[cn]]
            short_k = kind
        by_sec = {}
        for r in rows:
            by_sec.setdefault(r["ts"][:19], []).append(r)
        ts, v = [], []
        for sec in sorted(by_sec):
            if short_k == "counter":
                # SAMPLE_LAST 累计计数器：桶内取末值（原始累计值，差分由调用方完成）
                last = None
                for r in by_sec[sec]:
                    vi = cols[0] - 1
                    if 0 <= vi < len(r["vals"]):
                        raw = r["vals"][vi].strip()
                        if raw != "":
                            try:
                                last = float(raw)
                            except ValueError:
                                pass
                if last is None:
                    continue
                ts.append(sec); v.append(round(last, 6))
                continue
            if short_k == "rate":
                # rate5：五行同秒相加后桶内均值？before_sched 五类在同 CSV 同步采样，
                # 桶内先按行求和（同秒各行=五类同采）再除行数即为「合计注入速率均值」
                rowsums = []
                for r in by_sec[sec]:
                    s = 0.0
                    ok = False
                    for ci in cols:
                        vi = ci - 1
                        if 0 <= vi < len(r["vals"]):
                            raw = r["vals"][vi].strip()
                            if raw != "":
                                try:
                                    s += float(raw); ok = True
                                except ValueError:
                                    pass
                    if ok:
                        rowsums.append(s)
                if not rowsums:
                    continue
                val = sum(rowsums) / len(rowsums)
            else:  # count：区间计数器。CSV 值空 = 周期内未 put = 无事件 = 0
                  # （但该秒须有 CSV 行；整秒无行才是真缺失→对齐为空档）。
                  # 这是「零值（在册无事件）」与「采集缺失（无行）」的区分基础。
                s = 0.0
                for r in by_sec[sec]:
                    for ci in cols:
                        vi = ci - 1
                        if 0 <= vi < len(r["vals"]):
                            raw = r["vals"][vi].strip()
                            if raw != "":
                                try:
                                    s += float(raw)
                                except ValueError:
                                    pass
                val = s
            ts.append(sec); v.append(round(val, 6))
        return {"ts": ts, "v": v} if ts else "no-data"

    spec = {
        # (键, 实体, short, kind)  kind: rate|count|rate5|counter
        # fix 2026-10-21 整改：gw_deliver 改用真实交付边界累计探针（弃用 evc−注入差值推算）
        "gw_dlv_b": ("gw6", "lan_service_bytes.rx_delivered", "counter"),
        # —— GW 真实字节账本（fix 2026-10-20 对账专项）：全部 count 型，1s 桶求和 ——
        "gw_rx_b":  ("gw6", "aloha.rx_bytes.premium", "count"),
        "gw_adm_b": ("gw6", "aloha.admitted_bytes.premium", "count"),
        "gw_adm_p": ("gw6", "aloha.admitted_pkts.premium", "count"),
        "gw_cap_b": ("gw6", "aloha.cap_drop_bytes.premium", "count"),
        "gw_dup_b": ("gw6", "aloha.dup_drop_bytes.premium", "count"),
        "gw_sim_b": ("gw6", "aloha.sim_drop_bytes.premium", "count"),
        "gw_rej_b": ("gw6", "aloha.reject_bytes.total", "count"),
        "gw_pdu_b": ("gw6", "aloha.pdu_done_bytes.premium", "count"),
        "gw_rxp":   ("gw6", "aloha.rx_pkts.premium", "count"),
        "gw_cap_p": ("gw6", "aloha.capacity_drops.premium", "count"),
        "gw_coll":  ("gw6", "aloha.collisions.premium", "count"),
    }
    for st in st_list:
        spec[f"{st}_txf"] = (st, "aloha.tx_first_bytes.be", "count")
        spec[f"{st}_txr"] = (st, "aloha.tx_retx_bytes.be", "count")
        spec[f"{st}_txd"] = (st, "aloha.tx_dup_bytes.be", "count")
        spec[f"{st}_retrans"] = (st, "aloha.retransmissions.be", "count")
        spec[f"{st}_drop"] = (st, "aloha.drops.be", "count")
        spec[f"{st}_qloss"] = (st, "queue_loss.packets.be", "count")

    raw = {}   # key -> series | "unregistered" | "no-data" | None
    PREFIXES = {"gw6": "spot_6.gw."}
    for _k in ST_KEYS:
        PREFIXES[_k] = "spot_6.st."
    for k, (ent, short, kind) in spec.items():
        hdr_rows = loaded[ent]
        if hdr_rows is None:
            raw[k] = None
        else:
            hdr, rows = hdr_rows
            raw[k] = _bucket(hdr, rows, short, kind, PREFIXES[ent])

    # —— 主时间轴：全部有数据序列的秒并集 ——
    axis_set = set()
    for s in raw.values():
        if isinstance(s, dict):
            axis_set.update(s["ts"])
    axis = sorted(axis_set)
    if not axis:
        missing = [e for e in ents if loaded[e] is None]
        return {"available": False,
                "reason": ("无可用 CSV：" + ",".join(missing)) if missing else "窗口内无任何有效样本",
                "series": {}, "meta": {}, "axis": []}

    def _align(s):
        if not isinstance(s, dict):
            return None
        m = dict(zip(s["ts"], s["v"]))
        return [m.get(t) for t in axis]  # 缺秒 = None（不填充）

    def _sum_aligned(keys):
        """多实体同秒求和（任一实体该秒缺失按 0 参与求和，全缺=全 None 才 None）。"""
        seqs = [dict(zip(raw[k]["ts"], raw[k]["v"])) for k in keys if isinstance(raw.get(k), dict)]
        if len(seqs) < len(keys):
            return None
        out = []
        for t in axis:
            if all(t in m for m in seqs):
                out.append(sum(m[t] for m in seqs if m[t] is not None))
            elif any(t in m for m in seqs):
                out.append(sum(m.get(t) or 0.0 for m in seqs if t in m))
            else:
                out.append(None)
        return out

    # —— GW 交付：真实交付边界探针差分（fix 2026-10-21 整改）——
    # lan_service_bytes.rx_delivered 为 TAP write() 成功的累计字节（BlockLanAdaptation.cpp），
    # 差分 = 8×ΔB/Δt_actual（相邻桶实际秒差；回退/缺失窗置空），不再用 evc−注入差值推算
    # （旧口径因 evc(Ethernet) 与注入(DVB) 采样错位，实测前向任务误报 10.3Mbps）。
    gw_deliver = None
    dlv_raw = raw.get("gw_dlv_b")
    if isinstance(dlv_raw, dict) and dlv_raw["ts"]:
        d_ts, d_v = dlv_raw["ts"], dlv_raw["v"]
        rate_map = {}
        for i in range(1, len(d_ts)):
            if d_v[i] is None or d_v[i - 1] is None:
                continue
            try:
                dt = (datetime.fromisoformat(d_ts[i]) - datetime.fromisoformat(d_ts[i - 1])).total_seconds()
            except ValueError:
                continue
            if dt <= 0 or dt > 2.0:
                continue  # 缺失窗/时钟异常：不平摊
            dv = d_v[i] - d_v[i - 1]
            if dv < 0:
                continue  # 计数器回退=重启/重置
            rate_map[d_ts[i]] = round(dv * 8.0 / dt / 1000.0, 6)  # Bytes→Kbit/s
        if rate_map:
            gw_deliver = [rate_map.get(t) for t in axis]

    # —— A 侧：ST 真实空口发射（字节 count 探针，1s 桶求和值=当秒字节）——
    txf_b = _sum_aligned([f"{st}_txf" for st in st_list])   # 首次发射（含头）
    txr_b = _sum_aligned([f"{st}_txr" for st in st_list])   # 重传发射（含头，不过 DvbFifo）
    txd_b = _sum_aligned([f"{st}_txd" for st in st_list])   # 额外副本（replicas=1 恒 0）
    retrans_seq = _sum_aligned([f"{st}_retrans" for st in st_list])
    drop_seq = _sum_aligned([f"{st}_drop" for st in st_list])
    qloss_seq = _sum_aligned([f"{st}_qloss" for st in st_list])

    def _add3(a, b, c):
        """三序列逐秒求和：任一非 None 即求和（缺失按 0），全 None 才 None。"""
        if a is None and b is None and c is None:
            return None
        out = []
        for i in range(len(axis)):
            vs = [seq[i] for seq in (a, b, c) if seq is not None]
            out.append(sum(v for v in vs if v is not None) if any(v is not None for v in vs) else None)
        return out

    tx_total_b = _add3(txf_b, txr_b, txd_b)

    # —— B 侧：GW 分类（字节 count 探针，同层互斥：rx = adm + cap + dup + sim + rej）——
    rx_b = _align(raw["gw_rx_b"]) if isinstance(raw.get("gw_rx_b"), dict) else None
    adm_b = _align(raw["gw_adm_b"]) if isinstance(raw.get("gw_adm_b"), dict) else None
    adm_p = _align(raw["gw_adm_p"]) if isinstance(raw.get("gw_adm_p"), dict) else None
    cap_b = _align(raw["gw_cap_b"]) if isinstance(raw.get("gw_cap_b"), dict) else None
    dup_b = _align(raw["gw_dup_b"]) if isinstance(raw.get("gw_dup_b"), dict) else None
    sim_b = _align(raw["gw_sim_b"]) if isinstance(raw.get("gw_sim_b"), dict) else None
    rej_b = _align(raw["gw_rej_b"]) if isinstance(raw.get("gw_rej_b"), dict) else None
    pdu_b = _align(raw["gw_pdu_b"]) if isinstance(raw.get("gw_pdu_b"), dict) else None
    rxp_seq = _align(raw["gw_rxp"]) if isinstance(raw.get("gw_rxp"), dict) else None
    capp_seq = _align(raw["gw_cap_p"]) if isinstance(raw.get("gw_cap_p"), dict) else None
    coll_seq = _align(raw["gw_coll"]) if isinstance(raw.get("gw_coll"), dict) else None
    other_b = _add3(dup_b, sim_b, rej_b)  # 副本去重/内部仿真/REJECT 合计（通常 0）

    # —— 字节(B) → Kbps（1s 桶的当秒字节 × 8 / 1000）——
    def _kbps(seq):
        if seq is None:
            return None
        return [round(v * 8.0 / 1000.0, 3) if v is not None else None for v in seq]

    tx_total, tx_first, tx_retx, tx_dup = _kbps(tx_total_b), _kbps(txf_b), _kbps(txr_b), _kbps(txd_b)
    rx, admitted, cap_drop, other_drop = _kbps(rx_b), _kbps(adm_b), _kbps(cap_b), _kbps(other_b)
    pdu_done = _kbps(pdu_b)
    # 头开销逐秒 = 准入分片数 × 19B（推导值，探针计数 × 实测常量）
    hdr_overhead = [round(p * SALOHA_HDR_BYTES * 8.0 / 1000.0, 3) if p is not None else None
                    for p in (adm_p or [])] if adm_p is not None else None
    # 孤片滞留 = admitted − 头开销 − pdu_done（推算值：已准入但不完整 PDU 的分片，无直接探针）
    orphan = None
    if admitted is not None and hdr_overhead is not None and pdu_done is not None:
        orphan = [round(admitted[i] - hdr_overhead[i] - pdu_done[i], 3)
                  if None not in (admitted[i], hdr_overhead[i], pdu_done[i]) else None
                  for i in range(len(axis))]

    # —— 对账残差：tx_total − gw_deliver − cap_drop（三要素同秒齐备才计算）——
    residual = None
    if tx_total is not None and gw_deliver is not None and cap_drop is not None:
        residual = [round(tx_total[i] - gw_deliver[i] - cap_drop[i], 3)
                    if None not in (tx_total[i], gw_deliver[i], cap_drop[i]) else None
                    for i in range(len(axis))]

    # —— 对账适用性：单终端视图时，另一 ST 若窗口内有发射则 GW 聚合口径不可比 ——
    peer_active = False
    peer = None
    if scope in ST_KEYS:
        _others = [k for k in ST_KEYS if k != scope]
        peer = _others[0] if _others else None
        if peer:
            ps = raw.get(f"{peer}_txf")
            if isinstance(ps, dict) and any((v or 0) > 0.5 for v in ps["v"]):
                peer_active = True

    # —— 窗口累计账本（字节，供分层账本卡片）——
    def _tot(seq):
        return round(sum(v for v in seq if v is not None)) if seq else None

    T = {
        "tx_first": _tot(txf_b), "tx_retx": _tot(txr_b), "tx_dup": _tot(txd_b),
        "tx_total": _tot(tx_total_b),
        "rx": _tot(rx_b), "admitted": _tot(adm_b), "cap_drop": _tot(cap_b),
        "other_drop": _tot(other_b),
        "admitted_pkts": _tot(adm_p),
        "hdr_overhead": round(_tot(adm_p) * SALOHA_HDR_BYTES) if adm_p is not None else None,
        "pdu_done": _tot(pdu_b), "gw_deliver": _tot([None if v is None else v * 1000.0 / 8.0 for v in gw_deliver]) if gw_deliver else None,
        "cap_drop_pkts": _tot(capp_seq), "rx_pkts": _tot(rxp_seq),
    }
    T["orphan"] = round(T["admitted"] - T["hdr_overhead"] - T["pdu_done"]) \
        if all(T.get(k) is not None for k in ("admitted", "hdr_overhead", "pdu_done")) else None
    # 三条等式闭合差（字节；窗口边界在途 ±RTT 量级）
    if T["tx_total"] is not None and T["rx"] is not None:
        T["eq_air"] = T["tx_total"] - T["rx"]
    if T["rx"] is not None and all(T.get(k) is not None for k in ("admitted", "cap_drop", "other_drop")):
        T["eq_class"] = T["rx"] - (T["admitted"] + T["cap_drop"] + T["other_drop"])
    if T["pdu_done"] is not None and T["gw_deliver"] is not None:
        T["eq_lan"] = T["pdu_done"] - T["gw_deliver"]

    # —— 残差统计（真实口径）——
    resid_stats = None
    if residual:
        vs = [x for x in residual if x is not None]
        # 占比只在发送活跃秒（tx_total > 1 Kbps）计算：空闲秒分母趋 0 无意义
        active = [(abs(residual[i]), tx_total[i]) for i in range(len(axis))
                  if residual[i] is not None and (tx_total[i] or 0) > 1.0]
        retx_share = round(T["tx_retx"] / T["tx_total"] * 100, 1) \
            if (T.get("tx_retx") is not None and T.get("tx_total")) else None
        if vs:
            resid_stats = {
                "samples": len(vs),
                "mean": round(sum(vs) / len(vs), 2),
                "max_abs": round(max(abs(x) for x in vs), 2),
                "mean_abs_ratio": round(sum(a for a, _ in active) / sum(b for _, b in active) * 100, 1)
                                  if active and sum(b for _, b in active) > 0 else None,
                "retrans_share": retx_share,  # 重传发射占真实空口发送比例（旧口径缺失的主体部分）
            }

    labels = {k: "ST-" + k[2:] for k in ST_KEYS}
    st_lab = "+".join(labels[s] for s in st_list)
    KB_NOTE = "Kbit/s（分片容器字节 ×8/1000，含 19B/片 saloha 头；1s 桶＝当秒字节求和）"
    series = {
        # —— 主图：三要素 + 残差（全部真实值）——
        "tx_total": {"name": f"{st_lab} 空口总发射（首次+重传+副本）", "v": tx_total, "unit": "Kbit/s", "kind": "exact",
                     "src": "aloha.tx_first_bytes + tx_retx_bytes + tx_dup_bytes（各 ST，1s 桶求和）",
                     "note": KB_NOTE + "；旧 st_send 口径（DvbFifo 出队）缺失重传/副本，已废弃"},
        "gw_deliver": {"name": "GW 成功交付（LAN 层）", "v": gw_deliver, "unit": "Kbit/s", "kind": "probe",
                       "src": "lan_service_bytes.rx_delivered 累计探针差分（fix 2026-10-21 整改）：TAP write() 成功字节（BlockLanAdaptation.cpp 交付边界），8×ΔB/Δt_actual；弃用旧 evc−注入差值推算",
                       "note": "真实交付边界字节（已过 GSE 过滤/isPacketForMe 判定，以太网帧全长）；GW 探针为全网关聚合，不按 ST 拆分"},
        "cap_drop": {"name": "容量拒绝（真实字节）", "v": cap_drop, "unit": "Kbit/s", "kind": "exact",
                     "src": "aloha.cap_drop_bytes.premium（GW，1s 桶求和）",
                     "note": "容量预算逐包拒绝的真实字节记账（scheduleCategory）；与交付同层互斥；取代旧 cap_est=包数×估算片长"},
        "residual": {"name": "未对账差额", "v": residual, "unit": "Kbit/s", "kind": "computed",
                     "src": "tx_total − gw_deliver − cap_drop（三要素同秒齐备才计算）",
                     "note": "构成已分层量化：分片头开销+孤片滞留+LAN 管道在途+窗口边界在途（见分层账本）"},
        # —— A 侧分层（发射构成）——
        "tx_first": {"name": f"{st_lab} 首次发射", "v": tx_first, "unit": "Kbit/s", "kind": "exact",
                     "src": "aloha.tx_first_bytes.be（各 ST，1s 桶求和）", "note": "新包首次发射字节（含 19B/片头）"},
        "tx_retx": {"name": f"{st_lab} 重传发射", "v": tx_retx, "unit": "Kbit/s", "kind": "exact",
                    "src": "aloha.tx_retx_bytes.be（各 ST，1s 桶求和）", "note": "重传不过 DvbFifo，旧 st_send 完全缺失此部分"},
        "tx_dup": {"name": f"{st_lab} 副本发射", "v": tx_dup, "unit": "Kbit/s", "kind": "exact",
                   "src": "aloha.tx_dup_bytes.be（各 ST，1s 桶求和）", "note": "replicas>1 时额外副本；当前配置 replicas=1 恒 0"},
        # —— B 侧分层（GW 分类 + 重组 + 交付）——
        "rx": {"name": "GW 到达（含头）", "v": rx, "unit": "Kbit/s", "kind": "exact",
               "src": "aloha.rx_bytes.premium（GW，1s 桶求和）", "note": "onRcvFrame 到达分片容器字节（含副本/重传到达）；与空口发射差＝边界在途"},
        "admitted": {"name": "准入（通过预算）", "v": admitted, "unit": "Kbit/s", "kind": "exact",
                     "src": "aloha.admitted_bytes.premium（GW，1s 桶求和）", "note": "通过容量预算进入重组层（含头）；rx = admitted + cap_drop + other_drop 互斥闭合"},
        "other_drop": {"name": "其他丢弃（去重+仿真+REJECT）", "v": other_drop, "unit": "Kbit/s", "kind": "exact",
                       "src": "aloha.dup_drop_bytes + sim_drop_bytes + reject_bytes.total（GW，1s 桶求和）",
                       "note": "跨窗口副本去重 + GW 内部仿真 + unknown terminal/时槽 丢弃合计；正常场景恒 0"},
        "hdr_overhead": {"name": "分片头开销", "v": hdr_overhead, "unit": "Kbit/s", "kind": "derived",
                         "src": f"aloha.admitted_pkts.premium × {SALOHA_HDR_BYTES}B × 8÷1000",
                         "note": "19B/片（17B saloha_data_hdr_t + 2B 单副本 TS；2026-10-20 实证），准入分片数×实测常量推得"},
        "orphan": {"name": "孤片滞留（推算）", "v": orphan, "unit": "Kbit/s", "kind": "derived",
                   "src": "admitted − 头开销 − pdu_done（逐秒推算）",
                   "note": "已准入但不完整 PDU 的分片滞留 GW 重组缓存（无直接探针）；推算值，非探针实测"},
        "pdu_done": {"name": "重组完成交付上层", "v": pdu_done, "unit": "Kbit/s", "kind": "exact",
                     "src": "aloha.pdu_done_bytes.premium（GW，1s 桶求和）", "note": "重组完成 PDU 净荷（无 saloha 头）"},
        # —— 计数图 ——
        "cap_pkt": {"name": "容量拒绝分片数", "v": capp_seq, "unit": "包/s", "kind": "exact",
                    "src": "aloha.capacity_drops.premium（GW，区间计数 1s 桶求和）",
                    "note": "容量拒绝的分片事件数（字节真值见 cap_drop）"},
        "rx_pkts": {"name": "GW 到达分片数", "v": rxp_seq, "unit": "包/s", "kind": "exact",
                    "src": "aloha.rx_pkts.premium（GW，区间计数 1s 桶求和）", "note": "到达分片事件数（含副本/重传）"},
        "retrans": {"name": "重传次数", "v": retrans_seq, "unit": "次/s", "kind": "exact",
                    "src": "aloha.retransmissions.be（各 ST，区间计数 1s 桶求和）",
                    "note": "重传发射字节已计入 tx_retx（同为真实空口发射）"},
        "st_drop": {"name": "ST 重试耗尽丢弃", "v": drop_seq, "unit": "包/s", "kind": "exact",
                    "src": "aloha.drops.be（各 ST，区间计数 1s 桶求和）",
                    "note": "max_retry 耗尽后 ST 端丢弃；其历次发射已在 tx_total，不重复扣减"},
        "gw_coll": {"name": "时隙冲突（GW）", "v": coll_seq, "unit": "次/s", "kind": "exact",
                    "src": "aloha.collisions.premium（GW，区间计数 1s 桶求和）",
                    "note": "emu 透明转发下被 CRDSA 副本解析吸收，恒 0 属预期（#19）"},
        "st_qloss": {"name": "ST MAC 队列丢弃（未上空口）", "v": qloss_seq, "unit": "包/s", "kind": "exact",
                     "src": "queue_loss.packets.be（各 ST，区间计数 1s 桶求和）",
                     "note": "发生在 FIFO 入队侧、未上空口，与 tx_total（发射侧）互斥，不计入返向等式"},
    }
    meta = {
        "scope": scope, "st_list": st_list, "scope_label": st_lab,
        "hdr_bytes": SALOHA_HDR_BYTES, "peer_active": peer_active,
        "source": "task-window" if task_id else "live-csv",
        "axis": axis,
        "totals": T,
        "resid_stats": resid_stats,
        "unregistered": [k for k, s in raw.items() if s == "unregistered"],
        "no_data": [k for k, s in raw.items() if s == "no-data"],
        "unloaded": [k for k, s in raw.items() if s is None],
        "notes": {
            "equation": "空口总发射（首次+重传+副本，含 19B/片头） = GW 交付（LAN 净荷） + 容量拒绝（真实字节） + 未对账差额",
            "resid_components": [
                "分片头开销（admitted_pkts × 19B，含在发送侧、不在 LAN 净荷侧）",
                "孤片滞留（已准入但不完整 PDU 的分片，GW 重组缓存，推算值）",
                "LAN 管道在途（pdu_done 与 evc 采样的模块间时差）",
                "窗口边界在途（RTT≈600ms，tx_total 与 rx 的 1s 桶边界差）",
            ],
            "check_eq": "互斥完备：rx = admitted + cap_drop + 其他丢弃；发送侧到到达侧：tx_total ≈ rx（差=边界在途）",
            "peer_note": (f"单终端视图：GW 各分层为全网关聚合，包含 {'ST-' + peer[2:] if peer else '其他终端'} 的流量"
                          f"（窗口内检测到其对端有发射），此口径下差额不作跨终端归因" if peer_active and scope in ST_KEYS
                          else ("单终端视图：窗口内另一终端无发射，GW 聚合口径与本终端近似可比" if scope in ST_KEYS
                                else f"总览：{len(st_list)} 终端合计与 GW 聚合同口径")),
            "unaccounted_when": "残差仅在 tx_total/交付/容量拒绝三要素同秒齐备时计算；任一缺失该秒显示空档，不强行求差",
            "legacy_note": "旧口径（st_send 首次发射 + cap_est 估算 771B/片）已废弃：st_send 缺失重传/副本，cap_est 为估算值，实测同窗口旧口径占比 14.1% 而真实口径 8.4% 且 100% 分层闭合（reports/recon-20261020）",
        },
    }
    has_any = any(isinstance(s, dict) for s in raw.values())
    return {"available": has_any, "reason": "" if has_any else "窗口内无有效样本",
            "series": series, "meta": meta, "axis": axis}


def recon_csv_rows(recon):
    """对账结果 → CSV 行列表（UTF-8 BOM 由导出端添加）。"""
    rows = [["时间戳", "终端/范围", "指标", "原始值", "单位", "换算速率(Kbps)", "比值性质", "数据来源"]]
    meta = recon.get("meta") or {}
    scope_lab = meta.get("scope_label", meta.get("scope", ""))
    for key, s in sorted((recon.get("series") or {}).items()):
        for i, t in enumerate(recon.get("axis") or []):
            v = (s.get("v") or [None] * len(recon.get("axis") or []))[i]
            rows.append([t, scope_lab, s.get("name", key),
                         "" if v is None else v, s.get("unit", ""),
                         "" if (v is None or s.get("unit") != "Kbit/s") else v,
                          {"exact": "探针精确值", "computed": "计算值", "estimated": "估算值", "derived": "推算值"}.get(s.get("kind"), ""),
                         s.get("src", "")])
    return rows

def generate_audit_doc(path):
    """从 METRICS 生成 12 列映射表 markdown（单一事实源）。"""
    L = ["# OpenSAND 8.2.0 探针指标审计与映射表（v1.0.0）", "",
         "> 由 backend/monitor.py 的 METRICS 元数据自动生成。语义证据来自 OpenSAND 8.2.0 源码与实测 CSV，",
         "> 源码行号见 note 列；status=pending 的项不做展示推断。", "",
         "审计方法：CSV 全列登记（saloha 配置下 GW 118 列 / ST 31 列，不含 Date）→ OpenSAND 源码逐项核对 registerProbe 采样规则与 put 实现 →",
         "实测 CSV 行周期验证（GW ≈1行/秒、ST ≈1行/53ms）。", ""]
    scope_cn = {"gw6": "GW-6（spot_6.gw.*，GW 为 spot 级聚合）",
                "st1": "ST-1（spot_6.st.*，实体=文件 st1_0.csv）",
                "st2": "ST-2（spot_6.st.*，实体=文件 st2_0.csv）"}
    # fix 2026-11-09 TerminalLifecycle：新增终端自动补充说明行（历史文案不动）
    for _k in ST_KEYS:
        scope_cn.setdefault(_k, f"ST-{_k[2:]}（spot_6.st.*，实体=文件 {_k}_0.csv）")
    for ent in ("gw6", "st1"):
        L.append(f"## {'GW-6' if ent == 'gw6' else 'ST-1 / ST-2'} 指标（{scope_cn[ent]}，去重后每 ST 同一表）")
        L.append("")
        L.append("| 原始指标名（列名去掉实体前缀） | 中文名称 | 前/返向 | 业务分组 | 单位 | 数据类型 | 字段语义 | 展示级别 | 图表类型 | 1s桶聚合 | 验证状态 |")
        L.append("|---|---|---|---|---|---|---|---|---|---|---|")
        for short, cn, group, d, unit, kind, disp, chart, status, note in METRICS[ent]:
            if not cn:
                continue
            bucket = {"state": "桶内 last", "rate": "桶内 mean", "count": "桶内 sum",
                      "maxval": "桶内 max", "enum": "桶内 last（0=无事件空隙）",
                      "perf": "桶内 mean", "ref": "不入时序（最新值）"}[kind]
            L.append(f"| `{short}` | {cn} | {d} | {GROUPS[group]} | {unit} | {kind} | {note} | {disp} | {chart} | {bucket} | {'已核实' if status == 'verified' else '**待确认**'} |")
        L.append("")
    L.append("## 特别核实事项结论")
    L.append("")
    L.append("1. **spot 前缀与实体范围**：`spot_6.{gw|st}.` = spot 编号+实体类型（OpenSandCore.cpp:130）。GW 侧统计为 spot 级聚合（含类别标签 standard=终端分组），ST 数据按文件区分实体；页面以 CSV 文件绑定实体，不用字符串猜 ST-1/ST-2。")
    L.append("2. **queue_size.capacity.*** 是当前排队数据量（current_length_bytes×8/1000，周期末状态），**不是**队列最大容量。")
    L.append("3. **计数器类型**：phy.drops / queue_loss.packets / queue_loss.rate / queue_loss.capacity / request_number / bbframe_number 均为区间计数或周期值；全平台无跨周期累计计数器（getStatsCxt 取后即清零、request_number put 后清零）。st_number/容量类为状态量。")
    L.append("4. **allocation.total/remaining（ST）**：DAMA agent 状态探针（当前分配容量/剩余可分配，Kbit/s，SAMPLE_LAST）；saloha 配置下无此列，仅 MF-TDMA 配置出现。")
    L.append("5. **minimal_condition**：当前帧所用 MODCOD 的解调所需最低 C/N 门限（getMinimalCN），用于 ACM 差错判定；**不是链路实测 C/N**。未按字面直译，标注为当前 MODCOD 解调门限。")
    L.append("6. **四种 MODCOD**：sent_modcod=本端发送所用（GW 前向 / ST 返向）；required_modcod=ST 按 CNI 经 SAC 反馈的请求；received_modcod=接收成功的帧所用（GW 返向 / ST 前向）；rejected_modcod=C/N 不足被拒的帧（GW 返向 / ST 前向）。值 0=周期内无该事件。")
    L.append("7. **evc_frame_size/evc_throughput.default**：审计为 LAN 适配层 EVC 默认流分类的动态统计（非静态配置项，也非 DVB 吞吐）；按任务要求置于「仿真配置参考」区展示。")
    L.append("8. **采样周期**：GW 每行≈1 秒（内部含 ~19 次 53ms 周期聚合）；ST 每行≈53ms（单周期值）。跨实体对照统一 1 秒桶：ST 速率取桶内均值、计数取桶内求和、状态取桶末值、衰减取桶内最大、MODCOD 取桶末值。缺失不填充。")
    L.append("")
    L.append("## GW 与 ST 字段差异（按实际存在字段渲染，不补造）")
    L.append("- GW 有 `queue_loss.rate.*`（丢弃速率 Kbit/s），ST 无此列；ST 有 `queue_loss.capacity.*`（周期丢弃量，量纲待确认），GW 无此列。")
    L.append("- GW `before_sched` 无 total 列，ST 亦无；调度前总量若需展示须由 5 类求和并标注「分类合计（计算）」。")
    L.append("- GW 返向接收为 `throughputs.l2_from_sat`（无 .total）；ST 前向接收为 `throughputs.l2_from_sat.total`。")
    L.append("")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L))
    return path

if __name__ == "__main__":
    p = generate_audit_doc(os.path.join(ROOT, "docs", "metrics-audit.md"))
    print("映射表已生成:", p)
