# 测试指标字典（test-metric-dictionary）

> 阶段 0 产出 | 2026-10-10 | "可用性"列：✅已验证有值 / ⚠️可用但有约束 / ⏸️待验证 / ❌不可用
> 列名（CSV 第1行表头）与列序号均为 gw6_0.csv / st1_0.csv 实测枚举，非抄录文档。

---

## 0. 三类指标分层
| 层 | 来源 | 粒度 | 用途 |
|---|---|---|---|
| L-业务层 | iperf3/ping 实测输出 | 每测试任务 | 汇报主视图：吞吐/RTT/丢包/抖动 |
| L-网元层 | OpenSAND 探针 CSV | GW 1s / ST 53ms | 诊断视图：MODCOD/调度/队列/容量 |
| L-事件层 | 实体 .log | 事件 | 异常定位：注册/重启/错误 |

**三类对齐基准**：全部使用本地时区时间戳；业务层用任务真实起止时刻（iperf3 JSON `start.timestamp.timesecs` 落库时转本地），网元层按 CSV 首列过滤；允许 ±2s 对齐容差（RTT 管道效应所致）。

---

## 1. 业务层指标（L-业务）

### 1.1 TCP 测试（iperf3 -J）
| 指标 | 字段名(JSON路径) | 展示名 | 单位 | 计算 | 采样 | 重要性 | 可用性 |
|---|---|---|---|---|---|---|---|
| TCP吞吐(发端) | end.sum_sent.bits_per_second | TCP 吞吐（发端） | bit/s→展示 Mbps | iperf3 直出 | 每任务1次 | ★★★ | ✅ 实测1.57Mbps |
| TCP吞吐(收端) | end.sum_received.bits_per_second | TCP 吞吐（收端） | 同上 | iperf3 直出 | 每任务1次 | ★★★ | ✅ 实测0.76Mbps |
| TCP吞吐时序 | intervals[].sum.bits_per_second | 吞吐曲线 | 同上 | iperf3 直出 | 每秒 | ★★★ | ✅ 10点/10s |
| 重传总数 | end.sum_sent.retransmits | TCP 重传 | 次 | 直出 | 每任务 | ★★ | ✅ 实测0 |
| 单秒重传 | intervals[].sum.retransmits | 重传时序 | 次/秒 | 直出 | 每秒 | ★★ | ✅ |
| 传输字节数 | end.sum_*.bytes | 传输量 | Bytes→MB | 直出 | 每任务 | ★★ | ✅ |
| 实际传输时长 | end.sum_sent.seconds / sum_received.seconds | 持续时长(发/收) | s | 直出 | 每任务 | ★ | ✅ 10.0/12.4s（管道效应） |
| 连接元数据 | start.connected[0].{local,remote}_{host,port} | 端点会话 | — | 直出 | 每任务 | ★ | ✅ |
| 测试时间戳 | start.timestamp.timesecs | 任务时刻 | epoch→本地 | 直出 | 每任务 | ★★★ | ✅（GMT需+8h转本地） |

### 1.2 UDP 测试（iperf3 -J）
| 指标 | 字段名 | 展示名 | 单位 | 计算 | 采样 | 重要性 | 可用性 |
|---|---|---|---|---|---|---|---|
| UDP吞吐 | end.sum.bits_per_second | UDP 吞吐 | Mbps | 直出 | 每任务 | ★★★ | ✅ 实测2.0Mbps（达目标-b 2M） |
| UDP抖动 | end.sum.jitter_ms | 抖动 | ms | 直出 | 每任务 | ★★★ | ✅ 实测13.38ms |
| UDP丢包率 | end.sum.lost_percent | 丢包率 | % | lost/total×100 直出 | 每任务 | ★★★ | ✅ 实测0%（0/1382） |
| UDP丢包数 | end.sum.lost_packets / packets | 丢包/总包 | 个 | 直出 | 每任务 | ★★ | ✅ |
| UDP吞吐时序 | intervals[].sum.bits_per_second | 吞吐曲线 | Mbps | 直出 | 每秒 | ★★ | ✅ |
| 每秒包数 | intervals[].sum.packets | 包速率 | pkt/s | 直出 | 每秒 | ★ | ✅ 实测173/s |
| 目标速率 | 任务参数 -b | 目标速率 | Mbps | 参数记录 | — | ★★ | ✅ |

### 1.3 ICMP 测试（ping）
| 指标 | 来源 | 展示名 | 单位 | 计算 | 采样 | 重要性 | 可用性 |
|---|---|---|---|---|---|---|---|
| 单包RTT | 每行 `time=519 ms` | RTT | ms | 正则提取 | 每包 | ★★★ | ✅ |
| RTT统计 | `rtt min/avg/max/mdev` | RTT min/avg/max/mdev | ms | 正则提取 | 每任务 | ★★★ | ✅ 510.7/522.4/531.4/7.1 |
| 丢包率 | `X received` / `transmitted` | 丢包率 | % | (1-r/t)×100 | 每任务 | ★★★ | ✅ |
| ICMP错误 | `+N errors` | 网络错误包 | 个 | 正则提取 | 每任务 | ★★ | ✅ 异实测2 |
| 包序号/时间 | `icmp_seq=N` | 时序轴 | — | 直出 | 每包 | ★ | ✅ |

### 1.4 派生指标（平台计算）
| 指标 | 展示名 | 单位 | 计算公式 | 可用性 |
|---|---|---|---|---|
| 吞吐达成率 | 目标达成率 | % | UDP实测吞吐/目标速率×100 | ✅（需任务参数入库） |
| 带宽利用率 | 链路占用率 | % | 实测Mbps / GW前向可用容量Mbps（CSV#60换算）×100 | ⚠️需单位换算验证（Sym/s→Kbps 需查 MODCOD 效率表） |
| RTT抖动度 | RTT 波动 | ms | ping 样本 mdev | ✅ |
| 首包收齐时延 | 管道深度 | s | receiver.seconds - sender.seconds | ✅ TCP专属，本期标"仅记录" |
| 吞吐稳定性 | 吞吐变异系数 | % | stdev(intervals)/mean(intervals)×100 | ✅ |

---

## 2. 网元层指标（L-网元，OpenSAND 探针 CSV）

### 2.1 GW 侧（gw6_0.csv，69 列，1Hz；列号=实测分号位置）
**A. 链路与物理层（spot_6.gw.phy.*）**
| 列号 | 列名 | 展示名 | 单位 | 重要性 | 可用性 |
|---|---|---|---|---|---|
| 2 | phy.minimal_condition | 最低接收门限 | dB | ★★ | ✅ |
| 3 | phy.uplink_attenuation | 上行衰减 | dB | ★★★ | ✅ 实测10.0（Ideal插件设定值） |
| 9 | phy.downlink_attenuation | 下行衰减 | dB | ★★★ | ✅ 10.0 |
| 5 | phy.total_cn | 总载噪比 C/N | dB | ★★★ | ⚠️实测窗口为空值（无流量时），需带流量窗口再验证 |
| 6 | phy.delay | 链路时延 | ms | ★★★ | ✅ 实测125（与RTT≈500ms=上行125+下行125...自洽于配置） |
| 4 | phy.drops | 物理层丢帧 | 帧 | ★★ | ✅ 0 |
| 7/8 | phy.{down,up}link_clear_sky_condition | 晴空门限(下/上行) | dB | ★ | ✅ 20/18 |
| 10 | perf.frames_interval | 帧间隔 | ms | ★ | ✅ 26.6 |

**B. 容量与接入（up/*/return/cra）**
| 列号 | 列名 | 展示名 | 单位 | 重要性 | 可用性 |
|---|---|---|---|---|---|
| 13 | global.st_number | 在网终端数 | 个 | ★★★ | ✅ 实测=2（与实际ST数一致，健康基准） |
| 14 | global.cra_allocated | CRA 固定分配 | Kbits/s | ★★ | ✅ 实测638 |
| 63-66 | rbdc.{allocated,max,requested_capacity,request_number} | RBDC 按需分配/请求 | Kbits/s(计) | ★★★ | ✅ 实测请求随iperf流量 10013→12016 变化 |
| 15-17 | vbdc.{allocated,requested_capacity,request_number} | VBDC 容量分配 | Kbits(量) | ★★ | ✅ 实测0（无突发业务） |
| 11/12 | up/return_total_capacity.{remaining,available} | 返向总容量(余/总) | Sym/s | ★★ | ✅ 110417/110417 |

**C. MODCOD（ACM 自适应）**
| 列号 | 列名 | 展示名 | 单位 | 重要性 | 可用性 |
|---|---|---|---|---|---|
| 18 | up_forward_modcod.sent_modcod | 前向占用 MODCOD | 索引→规格 | ★★★ | ✅ 实测 8→12（加载后 QPSK4/5→8PSK3/5，ACM 真实自适应） |
| 61/62 | down_return_modcod.{rejected,received}_modcod | 返向 MODCOD 收/拒 | 索引 | ★★ | ⚠️实测空值（无返向大流量） |
- 映射表（topology_updated.xml wave_forms dvb_s2，1-28）：1=QPSK1/4 … 12=8PSK3/5 … 28=32APSK9/10（完整表内置平台常量，来源 topology.xml，非硬编码猜测）

**D. 吞吐（5 类 QoS：nm/sig/ef/af/be，另 total）**
| 列号 | 列名 | 展示名 | 单位 | 重要性 | 可用性 |
|---|---|---|---|---|---|
| 20 | standard.throughputs.l2_to_sat_after_sched.total | 前向发送总吞吐(调度后) | Kbits/s | ★★★ | ✅ 实测iperf窗口0→35爬升 |
| 19/21-24 | ..._after_sched.{be,af,ef,sig,nm} | 分 QoS 吞吐 | Kbits/s | ★★ | ✅ |
| 25-29 | ..._before_sched.* | 调度前入队速率 | Kbits/s | ★ | ✅ |
| 67 | throughputs.l2_from_sat | 返向接收吞吐 | Kbits/s | ★★★ | ⚠️实测窗口空值；返向流量测试时验证【待验证】 |

**E. 队列与丢包（5 类）**
| 列号 | 列名 | 展示名 | 单位 | 重要性 | 可用性 |
|---|---|---|---|---|---|
| 30-34 | standard.queue_size.capacity.* | 队列容量占用 | kbits | ★★ | ✅ |
| 35-39 | standard.queue_size.packets.* | 队列包数 | 个 | ★★ | ✅ |
| 40-44 | standard.queue_loss.rate.* | 队列丢包速率 | Kbits/s | ★★★ | ✅ 0 |
| 45-49 | standard.queue_loss.packets.* | 队列丢包数 | 个 | ★★★ | ✅ 0 |
| 50-55 | up/return_capacity.{total,carrier0,carrier1}.* | 各载波返向容量 | Sym/s | ★★ | ✅ |
| 56-60 | standard.{down/forward_capacity,global.bbframe_number}.* | 前向容量/BB帧数 | Sym·帧 | ★★ | ✅ |

**F. 事件虚通道（evc_*）**
| 68/69 | evc_frame_size.default / evc_throughput.default | EVC默认帧长/速率 | B/kbps | ★ | ✅ 有值（2字节/0.34-2.1）用途待明确【待验证语义】 |

### 2.2 ST 侧（st1_0.csv/st2_0.csv，52 列，~53ms）
| 组 | 代表列(列号) | 展示名 | 重要性 | 可用性 |
|---|---|---|---|---|
| MODCOD | #2 up_return_modcod.sent_modcod | 终端返向 MODCOD | ★★★ | ✅（iperf 期12） |
| QoS队列 | #3-12 queue_size.* | 终端队列 | ★ | ✅ |
| 容量请求 | #13 request.vbdc（Kbits）/ #14 request.rbdc（Kbits/s） | 容量请求 | ★★★ | ⚠️53ms采样下稀疏空值（实测大部分行空，帧对齐时刻才有值）→ 聚合取窗口内非空均值 |
| 发送吞吐 | #15-25 l2_to_sat_{before,after}_sched.* | 终端上行吞吐 | ★★★ | ✅（#21 total） |
| 接收吞吐 | #26 throughputs.l2_from_sat.total | 终端下行接收 | ★★★ | ✅ 实测窗口有值(23Kb/s) |
| 物理层 | #27-34 phy.*（同GW语义） | 衰减/CN/时延 | ★★★ | ✅（st1 用 File 插件，衰减值随 rain_fade.csv 时间变化——可验证时变信道链路） |
| 分配 | #35-36 allocation.{remaining,total} | 已分配容量 | ★★★ | ✅ 实测529Kb/s |
| 帧对齐 | #37 perf.sof_interval | SoF 间隔 | ★ | ✅ |
| 丢包 | #38-47 queue_loss.* | 终端队列丢包 | ★★★ | ✅ 0 |
| MODCOD反馈 | #48-50 down_forward_modcod.{required,rejected,received} | 需求/收/拒 MODCOD | ★★ | ⚠️流量窗口再验证 |

### 2.3 SAT 侧
❌ **不可用**：透明转发模式下 sat0_0.csv 仅表头无数据行。若未来改再生模式（regenerative）需重建 topology——**本期不做**（不改运行拓扑约束），SAT 健康仅以进程存活+日志零 ERROR 表征。

---

## 3. 事件层指标（L-事件）
| 事件类型 | 日志匹配特征（实测样本） | 级别 | 重要性 |
|---|---|---|---|
| 终端注册 | `Login sent to GW` / `Logon request received from ST{n}` | EVENT | ★★★ |
| 注册完成 | `Login complete with MAC {id}` | EVENT | ★★★ |
| 多播调度失败 | `The scheduling of a multicast frame failed` + `Tal_Id ... can not be retrieved` | ERROR | ★★★（已定位根因=无ST注册时；有注册后复发才算异常） |
| FIFO 调度失败 | `failed to schedule encapsulation packets stored in DVB FIFO` | ERROR | ★★★ |
| MAC 层错误 | `failed to process event {tap,fwd_timer,...}` | ERROR | ★★（区分 init 瞬态：进程启动后<5s 内出现且不重现→瞬态） |
| NCC 重启 | `it seems NCC rebooted` | ERROR | ★★★ |
| 配置校验 | `Schemas validity error` | ERROR | ★★（当前 SAT/GW 有 entity_st 告警，已知非致命） |

**事件→数据可靠性分类规则（平台实现）**：测试任务失败=测试判定不达标；测试进程异常=iperf3/ping 非零退出或超时无输出（如 server 未起、参数错）；数据采集失败=原始文件缺失/JSON 解析失败/CSV 窗口无数据。三者独立记录（详见 schema §4）。

---

## 4. 指标命名规范（入库用）
`{layer}.{entity}.{metric}.{qualifier}`，例：
- `biz.tcp.throughput_sender_mbps`（业务层）
- `net.gw6.fwd_throughput_kbps`（网元层，fwd=列20）
- `net.st1.rbdc_requested_kbps`
- `evt.gw6.error_count`（事件层聚合）

原始数据一律保留（iperf3 JSON 原文/CSV 窗口快照/日志切片），指标库只存解析结果，**任何展示值可由"原始文件+解析规则版本"复算**。

> AI生成
