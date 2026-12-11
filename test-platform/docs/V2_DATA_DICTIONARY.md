# V2 数据字典（V2_DATA_DICTIONARY）

> 原则：每指标标注 ①单位 ②来源（配置/实测/计算）③采样与桶聚合 ④已知口径陷阱。
> 缺失一律显示"未采集"，不以 0 冒充。V1 登记表全量见 `backend/monitor.py` METRICS（gw6 159 / st1 97 / st2 134 项）。

## 1. 数据来源分类

| 类型 | 含义 | 示例 |
|---|---|---|
| **配置值** | 来自 `ethernet2/*/topology_updated.xml`、`profile.xml`（静态，改后需重启实体） | 载波带宽/符号率/滚降、CRA、rbdc_max、帧长 26.5ms、衰减设置 |
| **实测值** | 引擎探针 CSV，真实运行采集 | C/N、MODCOD、吞吐、队列、分配、载波切换 |
| **计算值** | 服务端/前端由实测或配置推导（必须标注"计算"） | 单帧计划容量、获配速率折算、占用符号=可用−剩余、1秒桶均值×1s |

## 2. 采样与 1 秒桶

- ST CSV 每 SoF ≈53ms 一行；GW CSV 每 SoF 一行（当前实测 27~106ms 行距）
- `collect()` 按整秒切桶：`rate`→均值、`state/enum/counter`→末值、`count`→求和、`maxval`→最大；**缺失秒不输出（缺失≠0）**
- 引擎注册采样类型：SAMPLE_LAST（末值）/AVG（均值）/MAX/SUM（区间计数，put 后清零）

## 3. V2 核心指标表

### 3.1 链路与信道（实测）

| 指标（CSV 列） | 单位 | 桶 | 含义/陷阱 |
|---|---|---|---|
| `phy.total_cn` | dB | state | 本实体接收视角总 C/N；C/N 为派生值（晴空−衰减），可通过衰减插件间接调整；ST 的 `l2_from_sat` 是载波级含广播帧 |
| `phy.uplink_attenuation` / `downlink_attenuation` | dB | maxval | 发射/接收段衰减（配置驱动） |
| `phy.minimal_condition` | dB | maxval | 当前 MODCOD 解调门限（**计算/查表值**，非测量） |
| `phy.delay` | ms | state | 单向链路时延（配置读数） |
| `down_forward_modcod.received_modcod` | index | enum | **前向 MODCOD 权威值**（ST 接收端） |
| `up_return_modcod.sent_modcod` | index | enum | **返向 MODCOD 权威值**（ST 发送端）；0=无发射 |
| `perf.sof_interval` | ms | rate | 超帧间隔（约 26.5ms） |

### 3.2 吞吐（实测，Kbits/s）

| 指标 | 口径 |
|---|---|
| GW `standard.throughputs.l2_to_sat_after_sched.total` | 前向发送（调度后 DVB 出队） |
| GW `throughputs.l2_from_sat` | 返向接收（调度后） |
| GW `service_bytes.rx_from_st{N}` → `.rate` | 按源终端返向接收（GSE 解封装后以太帧，DAMA 路径；SALOHA 重组 src=0 不计） |
| GW `lan_service_bytes.rx_delivered` → `.rate` | LAN 交付（GW 写入地面网合计，不分终端） |
| ST `throughputs.l2_to_sat_after_sched.total` | 终端实际空口发送（DVB 出队） |
| ST `throughputs.l2_to_sat_before_sched.be` | 入队前业务到达（应用层入队口径，**不得称"物理发送速率"**） |
| ST `throughputs.l2_from_sat.total` | 前向载波接收（含广播/他人帧，**非本机业务交付**） |
| ST `lan_service_bytes.rx_delivered` | 终端 LAN 交付（业务交付边界） |

### 3.3 DAMA 资源（实测，Kbits/s）

| 指标 | 桶 | 说明 |
|---|---|---|
| ST `request.rbdc` | state | 终端实际发送的 CR 值（buildSAC 时 put；无 CR=0，不构建=空）；**SAMPLE_LAST 秒末值**，秒内多次 CR 只记末次 → 与受理不必然相等 |
| ST `request.vbdc` | state | VBDC 请求量（未启用恒 0） |
| ST `allocation.total` / `.remaining` | state | 终端 TTP 反算获配（含全部启用类别） |
| ST `ttp.received` / `ttp.assignment_kb` | count | TTP 帧数与寻址本 ST 的计划容量区间计数（1s 桶求和） |
| GW `st{N}_allocation.rbdc_requested_capacity` | state | **逐终端受理**=min(max(CR−CRA,0),rbdc_max)；CR 停发后无新值（曲线断档≠0） |
| GW `st{N}_allocation.rbdc_allocation` / `cra_allocation` | maxval | 逐终端实际分配（时隙取整后） |
| GW `rbdc.rbdc_requested_capacity` | state | 聚合受理（Σ各终端，含 FEC 加成） |
| GW `rbdc.rbdc_request_number` | count | **每帧参与 RBDC 分配的非零请求终端数**（区间计数），**不是 CR 到达次数** |
| GW `st{N}_allocation.carrier_group_id(_before)` | state | 波形组决策前后（组 ID=频带项配置序号，容量记账概念，**非物理载波号**） |
| GW `st{N}_allocation.allocated_phy_carrier_id` | state | **物理载波 ID（v5.1）** — 待登记接入 |
| GW `st{N}_allocation.phy_carrier_switch_count` | count | 物理载波切换次数（SAMPLE_SUM 每超帧增量 0/1，窗口求和）— 待登记 |
| GW `st{N}_allocation.phy_capacity_exhausted_count` | count | 容量耗尽次数（分配不足/无可用时隙，SAMPLE_SUM）— 待登记 |
| GW `st{N}_allocation.carrier_switch_count` | count | 波形组切换次数（SAMPLE_SUM） |
| GW `st{N}_allocation.carrier_switch_reason` | state | 1=保持粘滞 2=切至可服务组 3=回退最近可用 4=无可行组不分配 5=上调切换 6=上调待确认 |
| GW `st{N}_allocation.carrier_candidates_feasible` | state | 候选可行掩码（bit i=第 i 组） |
| ST `up_return_carrier.received_carrier_id` | state | TTP 实收波形组 ID（与 GW 决策一致性核对） |
| ST `up_return_carrier.received_phy_carrier_id` | state | TTP 实收物理载波 ID（v5.1）— 待登记 |

**理论关系**（v3 引擎后严格成立）：聚合受理 = Σ min(max(各终端申请−各自CRA,0), 各自 rbdc_max)。
**存量滞留**：引擎 v2/v3 已修（距上次真实 CR 超过 rbdc_timeout 自动清零，实测 2~13 秒）；若见"无业务但分配不归零"，先查是否有新 CR（周期性控制流量）。

### 3.4 队列（实测，kbit）

| 指标 | 桶 | 说明 |
|---|---|---|
| `queue_size.capacity.be` | state | 周期末 BE 队列积压（kbit） |
| `queue_loss.capacity.be` | count | **原始值为比特**（列头 kbits 系引擎错标），展示 ÷1000；丢弃发生在入队判定处，不入队列等式 |
| 队列等式 | 计算 | 期末 ≈ 期初 + 入队(1s桶求和) − 出队(1s桶求和) ± 残差（采样窗错位），不强行闭合 |

### 3.5 容量三口径（V2 信道页必须分开展示，禁止合并"利用率"）

| 口径 | 表达式 | 来源类型 | 说明 |
|---|---|---|---|
| **① 理论符号容量** | `standard.up/return_capacity.carrier{N}.available`（Symbols per frame） | 实测（组级预算） | 每帧符号预算；Standard 组约 132500 Sym/帧（量纲修复后）。按载波拆分 carrier0/carrier1 |
| **② 净有效容量（折算）** | 符号容量 × 调制效率(bits/sym) × 编码率 → Kbps | **计算值**（依赖当前/服务 MODCOD） | 仅作"调制效率口径"参考；**不得包装成真实净吞吐** |
| **③ 实际 IP 业务吞吐** | `after_sched.total` / `rx_from_st{N}.rate` / `rx_delivered.rate`（Kbps） | 实测 | DVB 出队/LAN 交付边界 |
| 占用符号（组级） | available − remaining | 计算值 | 组级记账；**负剩余=时隙粒度取整边界，不得解释为物理载波超分配** |

### 3.6 终端入网与状态

| 字段 | 判据 | 说明 |
|---|---|---|
| 实体进程在线 | `/api/console/status` `running` | **≠ 终端已入网** |
| 终端入网 | GW CSV `st{N}_allocation.rbdc_max` 有值（非空） | 登录时注册终端上下文；空=未入网/未采集 |
| 工作载波 | `allocated_phy_carrier_id`（v5.1，待登记） | 物理载波 ID；无数据=未采集 |
| MAC | 配置无 MAC 字段 | **待接入**（OpenSAND 以 TAL ID/MAC 映射，未在配置显式暴露） |
| CSV 新鲜度 | `/api/monitor/entities` `age_s` | age>10s 标"数据过期"（非 0 速率） |

## 4. 已知修复与订正记录（引用时以此为准）

- 2026-10-22：`up/return_capacity` 量纲修复（原 Sym/s 错标 → Symbols per frame）
- 2026-10-22：`queue_loss` 比特→kbit 定标（÷1000）
- 2026-10-23：逐终端 DAMA 探针 init 期预注册（修列丢失）
- 2026-10-23 v2：RBDC 请求超时清零（last_cr_sf 判定，实测 2~13s）
- 2026-10-26 v3：受理 CRA 减法防 uint32 下溢（CR<CRA 不再虚增 rbdc_max 满额）
- 2026-10-26 v4：载波选择决策观测探针
- 2026-10-27 v5：上调切换观测 + TTP 实收组 ID
| 2026-11-01/02 v5.1：物理载波分配/切换/耗尽观测探针（SAMPLE_SUM 增量语义） |
| 2026-11-05 v6（第一阶段已实现，待安装窗口）：TTP 时隙计划观测探针 7 项/终端（`st{N}_allocation.ttp_{superframe,frame_id,slot_start,slot_count,sym_start,sym_count,plan_kbit}`，SAMPLE_LAST，区间半开 [start,start+count)，结束位置由消费端计算；物理载波复用 allocated_phy_carrier_id） |
| 2026-11-05 v6 配套：`/api/v2/slots` 三态数据模型 —— ① `state:1` 未注册（`available:false, registered:false` + reason + required_probes）；② `state:2` 已注册无计划（`registered:true`，单载波模式列空值，**无值≠未注册**）；③ `state:3` 有计划（`superframes:[{ts, sf, plans:[{tal, phy_carrier_id, slot_start, slot_count, sym_start, sym_count, plan_kbit, frame_id, sf}]}]`，按 ts 分组、均匀抽样默认 600 上限 2000）；公共字段 `stale`（GW CSV mtime>2.0s，按实测 106ms 行节奏）、`age_s`、`gw_running`、`fidelity`（代表超帧口径与保真度限制声明）、`window`、`columns` |
| 待修复：verify T1 6 项（新列登记 + 幻影列清理）→ **已随 v6 第一阶段完成**（14 列已登记，18/18 保持） |

## 5. 禁止性口径（红线）

1. 缺失≠0；离线≠0 速率
2. 不混用调制效率口径与总效率口径的容量
3. 应用层到达流量 ≠ ST 物理发送速率
4. debug 日志背压期间的历史吞吐不得作性能基线
5. 不同量纲不共轴/不互算；不同统计口径不拼等式
6. 未验证指标（公平性评分、净吞吐利用率）不得输出

> AI生成
