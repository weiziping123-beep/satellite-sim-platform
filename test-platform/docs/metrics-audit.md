# OpenSAND 8.2.0 探针指标审计与映射表（v1.0.0）

> 由 backend/monitor.py 的 METRICS 元数据自动生成。语义证据来自 OpenSAND 8.2.0 源码与实测 CSV，
> 源码行号见 note 列；status=pending 的项不做展示推断。

审计方法：CSV 全列登记（saloha 配置下 GW 118 列 / ST 31 列，不含 Date）→ OpenSAND 源码逐项核对 registerProbe 采样规则与 put 实现 →
实测 CSV 行周期验证（GW ≈1行/秒、ST ≈1行/53ms）。

## GW-6 指标（GW-6（spot_6.gw.*，GW 为 spot 级聚合），去重后每 ST 同一表）

| 原始指标名（列名去掉实体前缀） | 中文名称 | 前/返向 | 业务分组 | 单位 | 数据类型 | 字段语义 | 展示级别 | 图表类型 | 1s桶聚合 | 验证状态 |
|---|---|---|---|---|---|---|---|---|---|---|
| `phy.total_cn` | 链路总 C/N（本实体接收视角） | both | 链路质量 | dB | state | 块物理层 SAMPLE_LAST；接收方向合成的总 C/N（BlockPhysicalLayer.cpp:131） | core | line | 桶内 last | 已核实 |
| `phy.uplink_attenuation` | 上行衰减（本实体发射段） | both | 链路质量 | dB | maxval | SAMPLE_MAX，周期内最大衰减（GroundPhysicalChannel.cpp:195） | secondary | line | 桶内 max | 已核实 |
| `phy.downlink_attenuation` | 下行衰减（本实体接收段） | both | 链路质量 | dB | maxval | SAMPLE_MAX | secondary | line | 桶内 max | 已核实 |
| `phy.uplink_clear_sky_condition` | 发射段晴空条件基准 | both | 链路质量 | dB | state | 配置基准值，非实测 C/N（GroundPhysicalChannel.cpp:199） | secondary | line | 桶内 last | 已核实 |
| `phy.downlink_clear_sky_condition` | 接收段晴空条件基准 | both | 链路质量 | dB | state | 配置基准值 | secondary | line | 桶内 last | 已核实 |
| `phy.delay` | 链路仿真时延（单向配置值读数） | both | 链路质量 | ms | state | 非业务端到端 RTT（BlockPhysicalLayer.cpp:302） | secondary | line | 桶内 last | 已核实 |
| `phy.drops` | 物理层丢弃帧数（时延FIFO满） | - | 丢弃与异常 | frame number | count | SAMPLE_SUM 区间计数（AttenuationHandler.cpp:138-143，注释明确 sum） | core | bar | 桶内 sum | 已核实 |
| `phy.minimal_condition` | 当前 MODCOD 解调所需最低 C/N | both | 链路质量 | dB | maxval | SAMPLE_MAX；当前帧 MODCOD 的解调门限（getMinimalCN，AttenuationHandler.cpp:203-206），用于 ACM 差错判定，不是链路实测 C/N | secondary | line | 桶内 max | 已核实 |
| `up_forward_modcod.sent_modcod` | 前向发送 MODCOD | fwd | MODCOD 状态 | modcod index | enum | GW 前向发送使用的 MODCOD（ForwardSchedulingS2.cpp:127） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.total` | 前向发送总速率（调度后） | fwd | 前向吞吐 | Kbits/s | rate | SAMPLE_AVG，GW 发射段 L2 吞吐（SpotDownward.cpp:813） | core | line | 桶内 mean | 已核实 |
| `throughputs.l2_from_sat` | 返向接收总速率 | ret | 返向吞吐 | Kbits/s | rate | SAMPLE_AVG，GW 接收段 L2 吞吐（SpotUpward.cpp:382；注意 GW 该列无 .total 后缀） | core | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.be` | 前向发送速率·尽力而为 BE | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率 | secondary | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_before_sched.be` | 调度前速率·尽力而为 BE | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `standard.queue_size.capacity.be` | 队列数据量·尽力而为 BE | - | 队列与 QoS | kbits | state | 周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_size.packets.be` | 队列包数·尽力而为 BE | - | 队列与 QoS | Packets | state | 周期末队列中包数 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_loss.packets.be` | 队列丢弃包数·尽力而为 BE | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数 | secondary | bar | 桶内 sum | 已核实 |
| `standard.queue_loss.rate.be` | 队列丢弃速率·尽力而为 BE | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值 | secondary | bar | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.af` | 前向发送速率·保证转发 AF | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率 | secondary | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_before_sched.af` | 调度前速率·保证转发 AF | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `standard.queue_size.capacity.af` | 队列数据量·保证转发 AF | - | 队列与 QoS | kbits | state | 周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_size.packets.af` | 队列包数·保证转发 AF | - | 队列与 QoS | Packets | state | 周期末队列中包数 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_loss.packets.af` | 队列丢弃包数·保证转发 AF | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数 | secondary | bar | 桶内 sum | 已核实 |
| `standard.queue_loss.rate.af` | 队列丢弃速率·保证转发 AF | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值 | secondary | bar | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.ef` | 前向发送速率·加速转发 EF | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率 | secondary | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_before_sched.ef` | 调度前速率·加速转发 EF | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `standard.queue_size.capacity.ef` | 队列数据量·加速转发 EF | - | 队列与 QoS | kbits | state | 周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_size.packets.ef` | 队列包数·加速转发 EF | - | 队列与 QoS | Packets | state | 周期末队列中包数 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_loss.packets.ef` | 队列丢弃包数·加速转发 EF | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数 | secondary | bar | 桶内 sum | 已核实 |
| `standard.queue_loss.rate.ef` | 队列丢弃速率·加速转发 EF | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值 | secondary | bar | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.sig` | 前向发送速率·信令 SIG | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率 | secondary | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_before_sched.sig` | 调度前速率·信令 SIG | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `standard.queue_size.capacity.sig` | 队列数据量·信令 SIG | - | 队列与 QoS | kbits | state | 周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_size.packets.sig` | 队列包数·信令 SIG | - | 队列与 QoS | Packets | state | 周期末队列中包数 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_loss.packets.sig` | 队列丢弃包数·信令 SIG | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数 | secondary | bar | 桶内 sum | 已核实 |
| `standard.queue_loss.rate.sig` | 队列丢弃速率·信令 SIG | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值 | secondary | bar | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_after_sched.nm` | 前向发送速率·网管 NM | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率 | secondary | line | 桶内 mean | 已核实 |
| `standard.throughputs.l2_to_sat_before_sched.nm` | 调度前速率·网管 NM | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `standard.queue_size.capacity.nm` | 队列数据量·网管 NM | - | 队列与 QoS | kbits | state | 周期末队列中数据量（current_length_bytes*8/1000），非队列最大容量 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_size.packets.nm` | 队列包数·网管 NM | - | 队列与 QoS | Packets | state | 周期末队列中包数 | secondary | line | 桶内 last | 已核实 |
| `standard.queue_loss.packets.nm` | 队列丢弃包数·网管 NM | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数；GW 1s 行=1 秒内丢弃包数 | secondary | bar | 桶内 sum | 已核实 |
| `standard.queue_loss.rate.nm` | 队列丢弃速率·网管 NM | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（1s 行=1 秒内丢弃吞吐），跨桶取均值 | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.be` | 前向发送速率·Premium·尽力而为 BE | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_before_sched.be` | 调度前速率·Premium·尽力而为 BE | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（premium 组，无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `premium.queue_size.capacity.be` | 队列数据量·Premium·尽力而为 BE | - | 队列与 QoS | kbits | state | 周期末队列数据量（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_size.packets.be` | 队列包数·Premium·尽力而为 BE | - | 队列与 QoS | Packets | state | 周期末队列包数（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_loss.packets.be` | 队列丢弃包数·Premium·尽力而为 BE | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数（premium 组） | secondary | bar | 桶内 sum | 已核实 |
| `premium.queue_loss.rate.be` | 队列丢弃速率·Premium·尽力而为 BE | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（premium 组） | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.af` | 前向发送速率·Premium·保证转发 AF | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_before_sched.af` | 调度前速率·Premium·保证转发 AF | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（premium 组，无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `premium.queue_size.capacity.af` | 队列数据量·Premium·保证转发 AF | - | 队列与 QoS | kbits | state | 周期末队列数据量（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_size.packets.af` | 队列包数·Premium·保证转发 AF | - | 队列与 QoS | Packets | state | 周期末队列包数（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_loss.packets.af` | 队列丢弃包数·Premium·保证转发 AF | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数（premium 组） | secondary | bar | 桶内 sum | 已核实 |
| `premium.queue_loss.rate.af` | 队列丢弃速率·Premium·保证转发 AF | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（premium 组） | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.ef` | 前向发送速率·Premium·加速转发 EF | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_before_sched.ef` | 调度前速率·Premium·加速转发 EF | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（premium 组，无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `premium.queue_size.capacity.ef` | 队列数据量·Premium·加速转发 EF | - | 队列与 QoS | kbits | state | 周期末队列数据量（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_size.packets.ef` | 队列包数·Premium·加速转发 EF | - | 队列与 QoS | Packets | state | 周期末队列包数（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_loss.packets.ef` | 队列丢弃包数·Premium·加速转发 EF | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数（premium 组） | secondary | bar | 桶内 sum | 已核实 |
| `premium.queue_loss.rate.ef` | 队列丢弃速率·Premium·加速转发 EF | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（premium 组） | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.sig` | 前向发送速率·Premium·信令 SIG | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_before_sched.sig` | 调度前速率·Premium·信令 SIG | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（premium 组，无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `premium.queue_size.capacity.sig` | 队列数据量·Premium·信令 SIG | - | 队列与 QoS | kbits | state | 周期末队列数据量（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_size.packets.sig` | 队列包数·Premium·信令 SIG | - | 队列与 QoS | Packets | state | 周期末队列包数（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_loss.packets.sig` | 队列丢弃包数·Premium·信令 SIG | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数（premium 组） | secondary | bar | 桶内 sum | 已核实 |
| `premium.queue_loss.rate.sig` | 队列丢弃速率·Premium·信令 SIG | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（premium 组） | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.nm` | 前向发送速率·Premium·网管 NM | fwd | 前向吞吐 | Kbits/s | rate | 调度后分类速率（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_before_sched.nm` | 调度前速率·Premium·网管 NM | fwd | 前向吞吐 | Kbits/s | rate | 调度前分类速率（premium 组，无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `premium.queue_size.capacity.nm` | 队列数据量·Premium·网管 NM | - | 队列与 QoS | kbits | state | 周期末队列数据量（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_size.packets.nm` | 队列包数·Premium·网管 NM | - | 队列与 QoS | Packets | state | 周期末队列包数（premium 组） | secondary | line | 桶内 last | 已核实 |
| `premium.queue_loss.packets.nm` | 队列丢弃包数·Premium·网管 NM | - | 丢弃与异常 | Packets | count | SAMPLE_SUM 区间计数（premium 组） | secondary | bar | 桶内 sum | 已核实 |
| `premium.queue_loss.rate.nm` | 队列丢弃速率·Premium·网管 NM | - | 丢弃与异常 | Kbits/s | rate | SAMPLE_SUM 周期求和后的丢弃速率（premium 组） | secondary | bar | 桶内 mean | 已核实 |
| `premium.throughputs.l2_to_sat_after_sched.total` | 前向发送总速率·Premium（调度后） | fwd | 前向吞吐 | Kbits/s | rate | SAMPLE_AVG（premium 组） | secondary | line | 桶内 mean | 已核实 |
| `premium.global.bbframe_number` | 完成 BBFRAME 数·Premium（周期均值） | fwd | 帧间隔 | 个 | rate | SAMPLE_AVG（premium 组） | advanced | line | 桶内 mean | 已核实 |
| `premium.down/forward_capacity.carrier1.acm.available` | 前向 carrier1 ACM·可用符号数（Premium） | fwd | 资源调度 | Symbol number | state | SAMPLE_LAST（premium 组 carrier1，量纲非 Sym/s） | advanced | line | 桶内 last | 已核实 |
| `premium.down/forward_capacity.carrier1.acm.remaining` | 前向 carrier1 ACM·剩余符号数（Premium） | fwd | 资源调度 | Symbol number | state | SAMPLE_LAST（premium 组 carrier1） | advanced | line | 桶内 last | 已核实 |
| `premium.down/forward_capacity.total.available` | 前向每帧总可用符号数·Premium | fwd | 资源调度 | Symbols per frame | state | SAMPLE_LAST（premium 组） | advanced | line | 桶内 last | 已核实 |
| `premium.down/forward_capacity.total.remaining` | 前向每帧总剩余符号数·Premium | fwd | 资源调度 | Symbols per frame | state | SAMPLE_LAST（premium 组） | advanced | line | 桶内 last | 已核实 |
| `global.st_number` | 当前注册终端数 | - | 核心 KPI | 个 | state | SAMPLE_LAST（DamaCtrl.cpp:190） | core | line | 桶内 last | 已核实 |
| `global.cra_allocated` | CRA 已分配速率 | ret | 资源调度 | Kbits/s | state | SAMPLE_LAST（DamaCtrl.cpp:159） | core | line | 桶内 last | 已核实 |
| `rbdc.rbdc_requested_capacity` | RBDC 请求速率 | ret | 资源调度 | Kbits/s | state | SAMPLE_LAST（DamaCtrl.cpp:145） | core | line | 桶内 last | 已核实 |
| `rbdc.rbdc_allocated` | RBDC 已分配速率 | ret | 资源调度 | Kbits/s | state | SAMPLE_LAST（DamaCtrl.cpp:169） | core | line | 桶内 last | 已核实 |
| `rbdc.rbdc_max` | RBDC 资源上限 | ret | 资源调度 | Kbits/s | state | SAMPLE_LAST（DamaCtrl.cpp:164） | core | line | 桶内 last | 已核实 |
| `rbdc.rbdc_request_number` | RBDC 请求次数 | ret | 资源调度 | 次 | count | 区间计数：put 后清零（DamaCtrlRcs2Legacy.cpp:178） | secondary | bar | 桶内 sum | 已核实 |
| `vbdc.vbdc_requested_capacity` | VBDC 请求数据量 | ret | 资源调度 | Kbits | state | SAMPLE_LAST 当前值 | secondary | line | 桶内 last | 已核实 |
| `vbdc.vbdc_allocated` | VBDC 已分配数据量 | ret | 资源调度 | Kbits | state | SAMPLE_LAST 当前值 | secondary | line | 桶内 last | 已核实 |
| `vbdc.vbdc_request_number` | VBDC 请求次数 | ret | 资源调度 | 次 | count | 区间计数（put 后清零） | secondary | bar | 桶内 sum | 已核实 |
| `up/return_total_capacity.available` | 返向总可用符号率 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST（DamaCtrlRcs2.cpp:621） | secondary | line | 桶内 last | 已核实 |
| `up/return_total_capacity.remaining` | 返向剩余符号率 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST | secondary | line | 桶内 last | 已核实 |
| `standard.up/return_capacity.total.available` | 返向总资源·可用 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST（按分组） | advanced | line | 桶内 last | 已核实 |
| `standard.up/return_capacity.total.remaining` | 返向总资源·剩余 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.up/return_capacity.carrier0.available` | 返向 carrier0·可用 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.up/return_capacity.carrier0.remaining` | 返向 carrier0·剩余 | ret | 资源调度 | Sym/s | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.down/forward_capacity.carrier0.acm.available` | 前向 carrier0 ACM·可用符号数 | fwd | 资源调度 | Symbol number | state | SAMPLE_LAST；注意与 Sym/s 不同量纲（ForwardSchedulingS2.cpp:117） | advanced | line | 桶内 last | 已核实 |
| `standard.down/forward_capacity.carrier0.acm.remaining` | 前向 carrier0 ACM·剩余符号数 | fwd | 资源调度 | Symbol number | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.down/forward_capacity.total.available` | 前向每帧总可用符号数 | fwd | 资源调度 | Symbols per frame | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.down/forward_capacity.total.remaining` | 前向每帧总剩余符号数 | fwd | 资源调度 | Symbols per frame | state | SAMPLE_LAST | advanced | line | 桶内 last | 已核实 |
| `standard.global.bbframe_number` | 完成 BBFRAME 数（周期均值） | fwd | 帧间隔 | 个 | rate | SAMPLE_AVG，put(complete_dvb_frames.size())（ForwardSchedulingS2.cpp:123,286） | advanced | line | 桶内 mean | 已核实 |
| `perf.frames_interval` | 前向帧间隔 | fwd | 帧间隔 | ms | perf | SAMPLE_LAST（BlockDvbNcc.cpp:239） | advanced | line | 桶内 mean | 已核实 |
| `down_return_modcod.received_modcod` | 返向接收 MODCOD（GW 视角） | ret | MODCOD 状态 | modcod index | enum | GW 成功接收的返向帧 MODCOD；值 0=本周期无接收（BlockDvbNcc.cpp:949,1044） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `down_return_modcod.rejected_modcod` | 返向拒绝 MODCOD（GW 视角） | ret | MODCOD 状态 | modcod index | enum | C/N 不满足门限被拒的返向帧 MODCOD；值 0=无拒绝（BlockDvbNcc.cpp:1049） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `aloha.collisions.premium` | 随机接入冲突数（Premium 组） | ret | 随机接入 | 次 | count | 区间计数：saloha 同窗多包冲突次数（put 后清零，1s 桶求和）；emu 透明转发下冲突被副本解析吸收，恒 0 属预期非故障（#19） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.capacity_drops.premium` | 容量预算丢弃包数（Premium 组） | ret | 随机接入 | Packets | count | 区间计数（SlottedAlohaNcc.cpp scheduleCategory，fix bug #10）：GW 按物理符号预算逐包扣减，超预算包不 ACK 直接丢弃；非 0 表示超载，容量已按预算收敛 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.rx_bytes.premium` | 随机接入到达字节（Premium 组） | ret | 随机接入 | Bytes | count | SlottedAlohaNcc.cpp onRcvFrame：GW 到达分片容器字节（含 19B saloha 头），含副本与重传到达；fix 2026-10-20 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.rx_pkts.premium` | 随机接入到达分片数（Premium 组） | ret | 随机接入 | Packets | count | 同上；分片事件数，含副本与重传到达 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.admitted_bytes.premium` | 准入字节（Premium 组） | ret | 随机接入 | Bytes | count | scheduleCategory 预算扣减处：通过容量预算进入重组层的分片字节（含头） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.admitted_pkts.premium` | 准入分片数（Premium 组） | ret | 随机接入 | Packets | count | 同上；准入分片事件数 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.cap_drop_bytes.premium` | 容量预算拒绝字节（Premium 组） | ret | 随机接入 | Bytes | count | 容量拒绝的真实字节（对账图旧 cap_est 估算的替代源）；含重传再拒；与 admitted 同层互斥 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.dup_drop_pkts.premium` | 跨窗口副本去重丢弃包数 | ret | 随机接入 | Packets | count | 同窗口内同 (tal, 唯一ID) 包重复到达的丢弃（fix bug #10 三阶段去重；replicas=1 时恒 0） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.dup_drop_bytes.premium` | 跨窗口副本去重丢弃字节 | ret | 随机接入 | Bytes | count | 同上字节版 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.sim_drop_pkts.premium` | 内部仿真流量丢弃包数 | ret | 随机接入 | Packets | count | simulateTraffic 注入的 GW 内部仿真包（不占物理预算、不进重组，与真实终端流量互斥分层） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.sim_drop_bytes.premium` | 内部仿真流量丢弃字节 | ret | 随机接入 | Bytes | count | 同上字节版 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.reject_pkts.total` | REJECT 分片数（unknown terminal/时槽） | ret | 随机接入 | Packets | count | 终端关联失败（unknown terminal）或时槽不存在的丢弃；全局探针无 spot 前缀、不归分组 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.reject_bytes.total` | REJECT 字节（unknown terminal/时槽） | ret | 随机接入 | Bytes | count | 同上字节版（含 saloha 头） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.pdu_done_bytes.premium` | 重组完成交付字节（Premium 组） | ret | 随机接入 | Bytes | count | TerminalContextSaloha 重组完成并成功交上层的净荷字节（不含 saloha 头），与 gw_deliver（LAN 层）差为在途/采样窗差 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.pdu_done_pkts.premium` | 重组完成交付 PDU 数（Premium 组） | ret | 随机接入 | Packets | count | 同上；一个 PDU = 一个完整业务帧（多分片拼接或单分片） | secondary | bar | 桶内 sum | 已核实 |
| `aloha.build_fail_pkts.premium` | 重组后 build 失败 PDU 数 | ret | 随机接入 | Packets | count | fix 8.2.0 #18d：pkt_hdl->build 返回 nullptr 的 PDU；净荷字节数无探针（标记未知）仅包数 | secondary | bar | 桶内 sum | 已核实 |
| `evc_frame_size.default` | EVC 帧尺寸（默认流分类） | fwd | 仿真配置参考 | Bytes | ref | SAMPLE_SUM 周期内字节合计，LAN 适配层 EVC 流统计（Ethernet.cpp:885）；按任务要求置于仿真配置参考区，不作实时吞吐 | ref | - | 不入时序（最新值） | 已核实 |
| `evc_throughput.default` | EVC 吞吐（默认流分类） | fwd | 仿真配置参考 | kbits/s | ref | SAMPLE_AVG；同上，置于参考区 | ref | - | 不入时序（最新值） | 已核实 |

## ST-1 / ST-2 指标（ST-1（spot_6.st.*，实体=文件 st1_0.csv），去重后每 ST 同一表）

| 原始指标名（列名去掉实体前缀） | 中文名称 | 前/返向 | 业务分组 | 单位 | 数据类型 | 字段语义 | 展示级别 | 图表类型 | 1s桶聚合 | 验证状态 |
|---|---|---|---|---|---|---|---|---|---|---|
| `phy.total_cn` | 链路总 C/N（本实体接收视角） | both | 链路质量 | dB | state | 块物理层 SAMPLE_LAST；接收方向合成的总 C/N（BlockPhysicalLayer.cpp:131） | core | line | 桶内 last | 已核实 |
| `phy.uplink_attenuation` | 上行衰减（本实体发射段） | both | 链路质量 | dB | maxval | SAMPLE_MAX，周期内最大衰减（GroundPhysicalChannel.cpp:195） | secondary | line | 桶内 max | 已核实 |
| `phy.downlink_attenuation` | 下行衰减（本实体接收段） | both | 链路质量 | dB | maxval | SAMPLE_MAX | secondary | line | 桶内 max | 已核实 |
| `phy.uplink_clear_sky_condition` | 发射段晴空条件基准 | both | 链路质量 | dB | state | 配置基准值，非实测 C/N（GroundPhysicalChannel.cpp:199） | secondary | line | 桶内 last | 已核实 |
| `phy.downlink_clear_sky_condition` | 接收段晴空条件基准 | both | 链路质量 | dB | state | 配置基准值 | secondary | line | 桶内 last | 已核实 |
| `phy.delay` | 链路仿真时延（单向配置值读数） | both | 链路质量 | ms | state | 非业务端到端 RTT（BlockPhysicalLayer.cpp:302） | secondary | line | 桶内 last | 已核实 |
| `phy.drops` | 物理层丢弃帧数（时延FIFO满） | - | 丢弃与异常 | frame number | count | SAMPLE_SUM 区间计数（AttenuationHandler.cpp:138-143，注释明确 sum） | core | bar | 桶内 sum | 已核实 |
| `phy.minimal_condition` | 当前 MODCOD 解调所需最低 C/N | both | 链路质量 | dB | maxval | SAMPLE_MAX；当前帧 MODCOD 的解调门限（getMinimalCN，AttenuationHandler.cpp:203-206），用于 ACM 差错判定，不是链路实测 C/N | secondary | line | 桶内 max | 已核实 |
| `throughputs.l2_to_sat_after_sched.total` | 返向发送总速率（调度后） | ret | 返向吞吐 | Kbits/s | rate | SAMPLE_AVG，ST 发射段（BlockDvbTal.cpp:1245） | core | line | 桶内 mean | 已核实 |
| `throughputs.l2_from_sat.total` | 前向接收总速率 | fwd | 前向吞吐 | Kbits/s | rate | SAMPLE_AVG，ST 接收段（BlockDvbTal.cpp:2403；ST 该列带 .total 后缀） | core | line | 桶内 mean | 已核实 |
| `throughputs.l2_to_sat_after_sched.be` | 返向发送速率·尽力而为 BE | ret | 返向吞吐 | Kbits/s | rate | 调度后分类 | secondary | line | 桶内 mean | 已核实 |
| `throughputs.l2_to_sat_before_sched.be` | 调度前速率·尽力而为 BE | ret | 返向吞吐 | Kbits/s | rate | 调度前分类（无原生 total） | secondary | line | 桶内 mean | 已核实 |
| `queue_size.capacity.be` | 队列数据量·尽力而为 BE | - | 队列与 QoS | kbits | state | 周期末队列数据量，非最大容量 | secondary | line | 桶内 last | 已核实 |
| `queue_size.packets.be` | 队列包数·尽力而为 BE | - | 队列与 QoS | Packets | state | 周期末队列包数 | secondary | line | 桶内 last | 已核实 |
| `queue_loss.packets.be` | 队列丢弃包数·尽力而为 BE | - | 丢弃与异常 | Packets | count | SAMPLE_LAST 但每周期单次 put(区间计数)，ST 53ms 行=该周期丢弃包数；1s 桶求和 | secondary | bar | 桶内 sum | 已核实 |
| `queue_loss.capacity.be` | 队列丢弃数据量·尽力而为 BE | - | 丢弃与异常 | kbits | count | 源码 put(drop_bytes*8)（BlockDvbTal.cpp:2017），值量纲为 bit 而列单位标注 kbits，OpenSAND 疑似单位标签误差；按列单位展示，值含义待上游确认 | secondary | bar | 桶内 sum | **待确认** |
| `down_forward_modcod.required_modcod` | 所需 MODCOD（ST 反馈） | fwd | MODCOD 状态 | modcod index | enum | ST 按链路条件计算并经 SAC 反馈给 GW 的 modcod 请求（BlockDvbTal.cpp:1799-1805） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `down_forward_modcod.received_modcod` | 前向接收 MODCOD（ST 视角） | fwd | MODCOD 状态 | modcod index | enum | ST 成功接收前向帧的 MODCOD；值 0=无（BlockDvbTal.cpp:2392） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `down_forward_modcod.rejected_modcod` | 前向拒绝 MODCOD（ST 视角） | fwd | MODCOD 状态 | modcod index | enum | ST 因 C/N 不足拒绝的前向帧 MODCOD；值 0=无（BlockDvbTal.cpp:2395） | advanced | step | 桶内 last（0=无事件空隙） | 已核实 |
| `perf.sof_interval` | 超帧到达间隔 | fwd | 帧间隔 | ms | perf | SAMPLE_LAST：ST 侧超帧（SF）到达间隔实测；GW 侧对应列 perf.frames_interval | advanced | line | 桶内 mean | 已核实 |
| `aloha.retransmissions.be` | 随机接入重传次数 | ret | 随机接入 | 次 | count | 区间计数：saloha 超时未确认后重传的包次数（put 后清零，1s 桶求和）；值 0=无重传 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.drops.be` | 随机接入丢弃包数 | ret | 随机接入 | Packets | count | 区间计数：超过最大重传次数后丢弃的包；值 0=无丢弃 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.wait.be` | 随机接入等待队列深度 | ret | 随机接入 | Packets | state | SlottedAlohaTal.cpp schedule 尾部对 packets_wait_ack 逐 QoS put(当前深度)（SAMPLE_LAST）；等待 ACK 的已发射分片数，值 0=无排队 | secondary | line | 桶内 last | 已核实 |
| `aloha.tx_first_bytes.be` | 随机接入首次发射字节（BE） | ret | 随机接入 | Bytes | count | SlottedAlohaTal.cpp addPacketInFrames：新包首次发射字节（含 19B saloha 头，首副本计入；额外副本另计 tx_dup）；SAMPLE_SUM 区间计数 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.tx_retx_bytes.be` | 随机接入重传发射字节（BE） | ret | 随机接入 | Bytes | count | 重传发射字节（含头；重传不经过 DvbFifo，因此不在 st_send 口径内）；SAMPLE_SUM 区间计数 | secondary | bar | 桶内 sum | 已核实 |
| `aloha.tx_dup_bytes.be` | 随机接入副本发射字节（BE） | ret | 随机接入 | Bytes | count | replicas>1 时额外副本（cpt>0）的发射字节；当前配置 replicas=1 恒 0；SAMPLE_SUM | secondary | bar | 桶内 sum | 已核实 |
| `aloha.drop_bytes.be` | 随机接入重试耗尽丢弃字节（BE） | ret | 随机接入 | Bytes | count | max_retry 耗尽后 ST 端丢弃分片的容器字节（含头），aloha.drops 的字节伴生量；SAMPLE_SUM | secondary | bar | 桶内 sum | 已核实 |
| `aloha.retx_queue.pkts` | 随机接入重传队列深度 | ret | 随机接入 | Packets | state | SAMPLE_LAST：retransmission_packets 当前深度；与 aloha.wait、FIFO queue_size 三者归零 = 完全排空（排空判定） | secondary | line | 桶内 last | 已核实 |
| `aloha.backoff.cw` | 随机接入退避竞争窗口 | ret | 随机接入 | contention window | maxval | SAMPLE_MAX：BEB 退避当前竞争窗口；原探针名 Aloha.backoff 两段式从未进 CSV，fix 2026-10-20 改三段名 Aloha.backoff.cw 后入库 | secondary | step | 桶内 max | 已核实 |
| `evc_frame_size.default` | EVC 帧尺寸（默认流分类） | fwd | 仿真配置参考 | Bytes | ref | SAMPLE_SUM 周期内字节合计，LAN 适配层 EVC 流统计（Ethernet.cpp:885）；按任务要求置于仿真配置参考区，不作实时吞吐 | ref | - | 不入时序（最新值） | 已核实 |
| `evc_throughput.default` | EVC 吞吐（默认流分类） | fwd | 仿真配置参考 | kbits/s | ref | SAMPLE_AVG；同上，置于参考区 | ref | - | 不入时序（最新值） | 已核实 |

## 特别核实事项结论

1. **spot 前缀与实体范围**：`spot_6.{gw|st}.` = spot 编号+实体类型（OpenSandCore.cpp:130）。GW 侧统计为 spot 级聚合（含类别标签 standard=终端分组），ST 数据按文件区分实体；页面以 CSV 文件绑定实体，不用字符串猜 ST-1/ST-2。
2. **queue_size.capacity.*** 是当前排队数据量（current_length_bytes×8/1000，周期末状态），**不是**队列最大容量。
3. **计数器类型**：phy.drops / queue_loss.packets / queue_loss.rate / queue_loss.capacity / request_number / bbframe_number 均为区间计数或周期值；全平台无跨周期累计计数器（getStatsCxt 取后即清零、request_number put 后清零）。st_number/容量类为状态量。
4. **allocation.total/remaining（ST）**：DAMA agent 状态探针（当前分配容量/剩余可分配，Kbit/s，SAMPLE_LAST）；saloha 配置下无此列，仅 MF-TDMA 配置出现。
5. **minimal_condition**：当前帧所用 MODCOD 的解调所需最低 C/N 门限（getMinimalCN），用于 ACM 差错判定；**不是链路实测 C/N**。未按字面直译，标注为当前 MODCOD 解调门限。
6. **四种 MODCOD**：sent_modcod=本端发送所用（GW 前向 / ST 返向）；required_modcod=ST 按 CNI 经 SAC 反馈的请求；received_modcod=接收成功的帧所用（GW 返向 / ST 前向）；rejected_modcod=C/N 不足被拒的帧（GW 返向 / ST 前向）。值 0=周期内无该事件。
7. **evc_frame_size/evc_throughput.default**：审计为 LAN 适配层 EVC 默认流分类的动态统计（非静态配置项，也非 DVB 吞吐）；按任务要求置于「仿真配置参考」区展示。
8. **采样周期**：GW 每行≈1 秒（内部含 ~19 次 53ms 周期聚合）；ST 每行≈53ms（单周期值）。跨实体对照统一 1 秒桶：ST 速率取桶内均值、计数取桶内求和、状态取桶末值、衰减取桶内最大、MODCOD 取桶末值。缺失不填充。

## GW 与 ST 字段差异（按实际存在字段渲染，不补造）
- GW 有 `queue_loss.rate.*`（丢弃速率 Kbit/s），ST 无此列；ST 有 `queue_loss.capacity.*`（周期丢弃量，量纲待确认），GW 无此列。
- GW `before_sched` 无 total 列，ST 亦无；调度前总量若需展示须由 5 类求和并标注「分类合计（计算）」。
- GW 返向接收为 `throughputs.l2_from_sat`（无 .total）；ST 前向接收为 `throughputs.l2_from_sat.total`。

> AI生成
