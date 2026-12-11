# 返向 MF-TDMA 多载波动态分配与 MODCOD 联合适配 · 第一阶段审计报告

> 审计时间：2026-10-26 晚 · 审计方式：只读源码审计（未修改任何生产代码）
> 引擎版本：OpenSAND 8.2.0（源码 /home/zpwei/opensand/opensand-core/src，v3 观测补丁已装 /usr/local）
> 运行环境：SAT-0 透明转发 / GW-6 / ST-1 / ST-2 在线；当前拓扑为**单 DAMA 载波**（6 MHz，wave 3-12，Standard 组）+ ALOHA 500 kHz（Premium 组）
> 用户描述的历史双载波测试：已找到平台载波备份印证（见 §7.3），原始探针数据不可回溯（见 §7.4）

**审计结论先行**（对应任务第三节四选一）：

> 当前机制属于**「每调度周期（每超帧 26.5 ms）重新评估 + 粘滞策略」**：
> 载波指派每超帧都执行，但采用"当前载波能服务就不动"的粘滞逻辑——
> **降级切换已实现**（当前载波完全无法支持所需 MODCOD 时切换到能服务的载波）；
> **上调切换结构性缺失**（当前载波仍能以较低 MODCOD 服务时，永不评估其他载波）。
> 用户观察"C/N 改善时未必主动选择更优载波"**由源码证实**，根因位置见 §3.2。

---

## 一、载波数据模型与配置解析（审计问题 1）

### 1.1 配置解析链（topology_updated.xml → 引擎数据结构）

```
frequency_plan/spots/item/return_band/item
  ├─ bandwidth（kHz） ├─ type（DAMA/ALOHA/VCM） ├─ group（类别名） └ wave_form（如 "3-12"）
        │
        ▼ OpenSandModelConf::getSpotCarriers  [src/conf/OpenSandModelConf.cpp:1819-1925]
carrier{ access_type, category, symbol_rate = bandwidth×1000/(1+roll_off),
         format_ratios(map 波形ID→比例), bandwidth }
  · wave_form 按逗号分词："3-12" 是单个 token，区间展开在 FmtGroup::parse 完成
  · 非 VCM 时 ratio 默认 "1000"（归一化为 1）；VCM 时逐波形配比（tokens 数必须等于波形数）
        │
        ▼ DvbChannel::initBand  [src/dvb/core/DvbChannel.cpp:427-508]
  · 每个（band item × 波形 token）创建一个 FmtGroup（id 集合按 Es/N0 升序排序=从最鲁棒到最不鲁棒）
  · 按 group 名归入/创建 TerminalCategory，addCarriersGroup(carrier_id, fmt_group, ratio, symbol_rate, access)
  · 【关键】同一 group 的多个 return_band item → 同一类别下的**多个载波组**（用户双载波配置即此形态）
        │
        ▼ DvbChannel::computeBandplan  [src/dvb/core/DvbChannel.cpp:609-668]
  · weighted_sum = Σ_全类别 Σ_组内 (ratio × 符号率)   [TerminalCategory.h:107 getWeightedSum]
  · 每类别载波数 = round((类别ratio和 / weighted_sum) × 总带宽Hz / (1+roll_off))
  · updateCarriersGroups [utils/TerminalCategory.h:170-216]：类别载波数按组内 ratio 分摊
    （round(总×组ratio/类别ratio)，0 时强制 1）；每组单载波容量 = ceil(符号率×超帧时长)，
    getTotalCapacity() = 单载波容量 × 载波数 [utils/CarriersGroup.cpp:72-75]
```

**当前配置实例核算**（可复算）：

| 项 | 值 | 来源 |
|---|---|---|
| 返向帧长 | 26.5 ms | topology advanced_settings/links/return_duration |
| Standard DAMA 带宽 | 6 MHz，滚降 0.2 | return_band + roll_off |
| 符号率 | 6/1.2 = 5 Mbaud | 引擎同式（OpenSandModelConf.cpp:1906） |
| 每帧符号预算 | ceil(5M×0.0265) = **132,500** | TerminalCategory.h:211，与 CSV 实测 132,500 一致 |
| Legacy 约束 | **每个载波组只能 1 个载波** | DamaCtrlRcs2Legacy::init() [DamaCtrlRcs2Legacy.cpp:77-88]，超 1 直接初始化失败 |

双载波（用户历史形态）核算示例：2 MHz+5 MHz 同 Standard → 类别载波数 2 → 两组各 1 载波 → 组A 容量 ceil(1.667M×0.0265)=44,176 sym/帧、组B ceil(4.167M×0.0265)=110,417 sym/帧，**两组容量池完全独立**（§3.3）。

### 1.2 MODCOD 集合与 C/N 门限（wave_forms/dvb_rcs2 实测表）

| id | 调制 | 编码 | 效率 bit/sym | 门限 Es/N0 (dB) |
|---|---|---|---|---|
| 3 | QPSK | 1/3 | 0.56 | 0.22 |
| 4 | QPSK | 1/2 | 0.87 | 2.34 |
| 5 | QPSK | 2/3 | 1.26 | 4.29 |
| 6 | QPSK | 3/4 | 1.42 | 5.36 |
| 7 | QPSK | 5/6 | 1.60 | 6.68 |
| 8 | 8PSK | 2/3 | 1.70 | 8.08 |
| 9 | 8PSK | 3/4 | 1.93 | 9.31 |
| 10 | 8PSK | 5/6 | 2.13 | 10.82 |
| 11 | 16QAM | 3/4 | 2.59 | 11.17 |
| 12 | 16QAM | 5/6 | 2.87 | 12.56 |

用户历史观测自洽性核验：ST-1 C/N≈3 dB → 2.34≤3<4.29 → id4 QPSK 1/2 ✓；ST-2 C/N≈9 dB → 8.08≤9<9.31 → id8 8PSK 2/3 ✓（均为表驱动，已验证）。

---

## 二、终端归属与载波选择实现（审计问题 2）

### 2.1 三层归属关系

```
终端 ──(topology st_assignment group，静态)──► TerminalCategory（Standard/Premium/...）
类别 ──(initBand 构造，静态)────────────────► CarriersGroup[]（每载波组带 FmtGroup=MODCOD 集合）
终端 ──(updateWaveForms 每超帧，动态)────────► terminal->carrier_id（指向某载波组）
```

- 终端→类别：**纯静态配置**（initBand 内 getTerminalAffectation，DvbChannel.cpp:543-583），运行期不重算。
- 终端→载波组：**唯一指派点是 `DamaCtrlRcs2::updateWaveForms()`** [src/dvb/dama/DamaCtrlRcs2.cpp:391-483]（全源码仅此两处 setCarrierId：446/460 行）。
- **新终端初始载波 = 0（第一个载波组），无任何选择逻辑**：`TerminalContextDamaRcs` 构造 `carrier_id()` 值初始化为 0 [TerminalContextDamaRcs.cpp:52]；登录时 createTerminal 只设 required_fmt=getMaxId()（最高效格式）[DamaCtrlRcs2.cpp:486-527]。

### 2.2 updateWaveForms 三段逻辑（逐行语义，审计核心）

每超帧（26.5 ms）执行一次，对每个终端：

```
① 当前载波检查（粘滞段）[DamaCtrlRcs2.cpp:413-431]
   在类别载波组中找到 carrier_id 匹配的组：
     fmt = 该组.getNearestFmtId(required_fmt)
     getNearestFmtId 语义 [FmtGroup.cpp:60-76 + CarriersGroupDama.cpp:133-136]：
       在组内返回「Es/N0 ≤ 所需 Es/N0 的最高效格式」＝该信道在此载波能用的最好格式；
       若组内最鲁棒格式的门限都高于所需（载波完全不可用）→ 返回 0
     fmt ≠ 0 → available_fmt = fmt，break —— 【留原载波，即使服务格式远低于所需】

② 全组扫描（切换段，仅当①返回 0 才进入）[DamaCtrlRcs2.cpp:432-466]
   遍历类别内全部载波组：
     某组能以 ≥required 的格式服务 → setCarrierId(该组)，取该格式，break（优先精确/更高）
     否则记录 closest-lower（fmt < required 时 available_fmt=max，且【每扫一组都 setCarrierId——
       最终停在最后一个被扫描的不达标组，依赖扫描顺序，源码瑕疵】）

③ setFmt(available_fmt)（0 = 无法服务，该终端本超帧不分配）[DamaCtrlRcs2.cpp:481]
```

### 2.3 调用链与时机（每超帧主循环）

```
GW BlockDvbNcc frame_timer（每 26.5ms）[core/BlockDvbNcc.cpp:508-529]
  ├─ sendSOF()                                    # 超帧起始标志（控制载波）
  ├─ spot->updateFmt()                            # → DamaCtrlRcs2::updateRequiredFmts [DamaCtrlRcs2.cpp:334-389]
  │     cni = input_sts->getRequiredCni(tal_id)   # 注意：返回量化值=当前MODCOD的esn0 [StFmtSimu.cpp:122-134]
  │     fmt_id = modcod_def.getRequiredModcod(cni) # 表驱动门限匹配 [FmtDefinitionTable.cpp:212]
  │     terminal->setRequiredFmt(...)             # 每 ST 的「所需格式」
  ├─ spot->handleFrameTimer()                     # → DamaCtrl::runOnSuperFrameChange [DamaCtrl.cpp:471-500]
  │     ├─ resetCarriersCapacity()                # 每超帧把各载波组容量重置回满额 [DamaCtrlRcs2.cpp:600-660]
  │     ├─ updateWaveForms()                      # ★ 载波指派+服务格式（§2.2）
  │     └─ computeTerminalsAllocations()          # CRA/RBDC/VBDC/FCA 分配（每载波组独立池）
  └─ sendTTP()                                    # 时隙计划下发（控制载波）[BlockDvbNcc.cpp:797-820]
```

### 2.4 MODCOD 重选（ACM）机制

- **CNI 数据链（返向，逐 ST）**：
  ST profile `uplink_attenuation`（衰减插件）→ ST 物理层块给去往 SAT 的 Cn-capable 帧打 Cn 字段 [physical_layer/BlockPhysicalLayer.cpp:230-238 UpwardChannel::forwardPacket] → SAT 透明转发（上行通道仅入队，不改 Cn [sat/BlockSatAsymetricHandler.cpp:62-77]）→ GW `SpotUpward::handleFrameCni` 按源终端读 Cn → `input_sts` [core/SpotUpward.cpp:595-655；调用点 BlockDvbNcc.cpp:1071/1112]。
- **滞回（ACM loop margin）**：`StFmtSimu::updateModcodId` [fmt/StFmtSimu.cpp:85-104]——仅当新格式**低于**当前（降档）时应用 margin（用「当前格式 esn0 − margin」重算），升档立即生效；margin= topology links `return_margin` = **0.5 dB**（当前配置）。**MODCOD 级滞回存在（单向），载波级滞回不存在。**
- 当前两 ST 衰减配置（实测读取）：ST-1 `clear_sky 18 dB − File(rain_fade.csv 循环)`（400s 周期 1→18 dB 扫描）；ST-2 `19 − Ideal 2 = 恒 17 dB`（→所需格式恒为 id12 上限）。

---

## 三、机制类型判定与切换策略（审计问题 3）

### 3.1 判定：每超帧重评估 + 粘滞策略（非四选一中的单一项）

| 候选机制 | 判定 | 证据 |
|---|---|---|
| 启动时一次性选择 | ✗ | updateWaveForms 每超帧由 runOnSuperFrameChange 调用（DamaCtrl.cpp:485） |
| MODCOD 变化后才选择 | ✗（部分表象） | 重评估每超帧都跑；MODCOD 未变也跑。表象上"MODCOD 变化才换载波"是因为只有 required 落到当前载波组可服务范围之外才触发②段 |
| 不可用时降级切换 | ✓ | ②段：当前组 getNearestFmtId=0（组内最鲁棒格式门限都高于所需）→ 切到能服务的组（精确/更高优先，否则 closest-lower） |
| 每周期重评估载波和时隙 | 部分 ✓ | 载波**指派**每超帧重跑但粘滞（①段提前 break）；时隙级（TTP）每超帧重建但无真实时隙结构（§4） |

### 3.2 上调缺失的结构性根因（已证实，未预设立场）

粘滞段①的判据是 `getNearestFmtId(required) ≠ 0`——只要组内存在**任一** Es/N0 ≤ 所需的格式（即载波"能服务"，哪怕以低得多的效率），终端就留在原载波。**升级场景推演**（以用户双载波配置为例）：

```
ST-1 在载波A（fmts {3,4}），C/N 从 3dB 升至 6dB → required 从 id4 变 id6：
  ① A.getNearestFmtId(6) = id4（QPSK 1/2，Es/N0 2.34 ≤ 5.36）→ ≠0 → 留在A、仍以 id4 服务
  ② 永不进入 —— 载波B（fmts {5..12}，可提供 id6 = QPSK 3/4，效率 1.42 vs 0.87）从未被评估
  ⇒ C/N 改善后吞吐钉死在载波A容量 ≈ 1.667Mbaud × 0.87 ≈ 1.45 Mbps
```

降级场景推演（对照组）：ST-2 在载波B（fmts {5..12}），C/N 从 9dB 降至 3dB → required=id4：
① B.getNearestFmtId(4)：组内最鲁棒 id5（4.29 dB）> 2.34 dB → 返回 0 → 进入② → A 能以 id4 精确服务 → **切换到A** ✓。

**结论：不对称性是结构性的——下调（含换载波）路径完整，上调路径被①段的"能服务即留"短路。** 与用户观察一致。

### 3.3 分配与容量的载波隔离（Legacy 算法）

`computeDamaCra/Rbdc/VbdcPerCarrier` 逐载波组执行 [DamaCtrlRcs2Legacy.cpp:129-250]：
- 参与终端 = `category->getTerminalsInCarriersGroup(carrier_id)`（按 terminal->carrier_id 过滤 [TerminalCategoryDama.h:74-88]）；
- 容量池 = 该组 `getRemainingCapacity()`（pktpf），**组间不共享、不溢出**；
- kbps→pktpf 换算用 `terminal->getFmt()`（**服务格式**，非所需格式）[DamaCtrlRcs2Legacy.cpp:409-424]，含 `addFec/removeFec` 往返量化；
- RBDC 组内公平份额（fair_share）按剩余容量均分（同前交接文档已验证的受理公式链）。

⇒ **双载波下终端只能用自己载波组的容量池**：ST-1 被钉死在 2 MHz 载波时，即使 5 MHz 载波大量空闲也无法借用——这正是"吞吐与配置容量矛盾"的机制解释之一（§7）。

---

## 四、TTP 下发链路与实际使用资源追踪（审计问题 4）

### 4.1 GW 侧构建（DamaCtrlRcs2::buildTTP [DamaCtrlRcs2.cpp:211-259]）

```cpp
ttp.addTimePlan(0 /*FIXME: frame_id 硬编码*/, tal_id, 0 /*FIXME: offset 硬编码*/,
                total_allocation_kb /*assignment_count 字段复用为 kb 容量*/,
                terminal->getFmtId() /*服务格式=GW 决策结果下发给 ST*/, 0 /*priority*/)
```

- 每超帧全量重建，经**控制载波**下发（BlockDvbNcc::sendTTP → getCtrlCarrierId()）。
- fmt_id==0（不可服务）的终端**跳过分配**（不产生 TP 条目）。
- **TP 条目无载波字段**；offset 与 frame_number 硬编码 0（引擎源码自带 FIXME）——**真实 MF-TDMA 时隙/帧结构未建模**，"时隙数"字段被复用为计划容量 kb。

### 4.2 ST 侧消费（DamaAgentRcs2::hereIsTTP [dama/DamaAgentRcs2.cpp:195-272]）

- `modcod_id = TP.fmt_id`（GW 下发的服务格式）→ 设置 converter 调制效率；
- allocated_kb 累计 → `probe_st_total_allocation`（allocation.total 探针）；
- 发送时每个 DvbRcsFrame `setModcodId(modcod_id)`，并 put `Up_Return_modcod.Sent_modcod`（无数据时 put 0）[DamaAgentRcs2.cpp:314-331]。

### 4.3 「终端实际使用的载波/频率」的真实语义（重要审计发现）

**ST 不因"载波切换"而改变任何发送行为**：ST 的数据突发永远走 infrastructure.xml 的固定仿真传输载波 `data_in_st`（UDP 通道）[BlockDvbTal.cpp:448, 1391, 1446]。GW 侧 `terminal->setCarrierId()` 只影响：
1. **容量记账**：从哪个载波组的符号池扣容量（132,500 Sym/帧 在组间分割）；
2. **换算效率**：用服务格式的调制效率做 kbps↔pktpf↔符号换算；
3. **下发格式**：TTP 里的 fmt_id。

即：**"载波"在本仿真中是 GW 侧调度/容量记账的逻辑概念，不对应 ST 侧的物理频率切换**。频率/符号率/时隙位置这些物理量只在配置与容量公式中出现（§1.1），运行期唯一真实变化的量是（组级容量池、服务格式）。

---

## 五、观测数据来源核查（审计问题 5）

| 观测量 | 数据来源 | 状态 |
|---|---|---|
| 终端上报的 C/N | ST 衰减插件（clear_sky−衰减）→ 帧的 Cn 字段 → GW SpotUpward::handleFrameCni → input_sts（带 0.5dB 降档 margin 量化） | 已验证（源码链+当前配置实测：ST-1 变 0~17 dB / ST-2 恒 17 dB） |
| 页面"当前 MODCOD" | ST CSV `up_return_modcod.sent_modcod`（DamaAgentRcs2 发送时 put，SAMPLE_LAST；无数据 put 0——**0 兼有"未发送"与"不可服务"两种含义**） | 已验证 |
| 实际突发采用的 MODCOD | 同上（setModcodId 同源）；GW 侧决策值 = terminal->getFmtId()，**无原生逐终端探针**，只在引擎 log_fmt INFO 日志（被 GW warning 级别过滤，实测 0 行） | 已验证（含盲区） |
| 页面"载波归属" | **静态配置**（topology st_assignment 的 group / return_band 的 group）；**运行期逐终端载波 ID 无任何探针**——间接线索仅逐载波容量探针 `standard.up/return_capacity.carrier{N}.available/remaining`（双载波时出现 carrier1 列）与 GW 引擎日志 | 已验证（观测盲区） |
| SAC 的 ACM 字段 | `sac->setAcm(cni)` 写入 [BlockDvbTal.cpp:1842-1843]，但**全源码无 getAcm() 消费者**——返向 CNI 实际走帧 Cn 字段，SAC ACM 为死数据 | 已验证（源码级） |

> 观测盲区清单（对"数据可信度"直接相关）：① 无逐终端载波 ID 探针；② 无 GW 侧逐终端服务格式探针；③ sent_modcod 的 0 值语义含混；④ GW 引擎 INFO 日志被过滤，载波切换无日志证据；⑤ SAC ACM 字段死数据（写而不读）。

---

## 六、5.3 Mbps 与 1.5 Mbps 统计口径核实（审计问题 6）

### 6.1 平台四层口径（monitor.py METRICS 实测定义）

| 层 | 口径 | 探针 |
|---|---|---|
| A | 共享载波物理层流量（GW 侧，含广播/发往其他 ST 的帧） | GW `throughputs.l2_from_sat`（**不能代表单终端**，交接文档已验证） |
| B | 终端实际发送（DVB 层出队，**含 GSE 封装开销**） | ST `throughputs.l2_to_sat_after_sched.total` |
| C | GW 按源终端接收（解封装后以太帧） | GW `service_bytes.rx_from_stN` 差分 |
| D | 业务交付（端到端） | iperf client/server + GW `lan_service_bytes.rx_delivered` |

### 6.2 容量推算对照（按 §1.1 引擎公式，非拍脑袋）

用户描述配置（载波A 2 MHz / MODCOD 3-4；载波B 5 MHz / MODCOD 5-12）：
- 载波A @ QPSK 1/2：1.667 Mbaud × 0.87 ≈ **1.45 Mbps** ≈ 观测 1.5 Mbps（ST-1 被粘滞段钉死在A，容量封顶）——**高度吻合，判定已验证（机制+公式层面）**；
- 载波B @ 8PSK 2/3：4.167 Mbaud × 1.70 ≈ 7.08 Mbps ≥ 5 Mbps 需求 → ST-2 可发满 5 Mbps；**5.3 Mbps 最可能是 B 层口径（5 Mbps IP + 封装/突发开销 ≈ +6%）或 C 层含开销口径**——**待第三阶段重测钉死（推算，未验证）**。

### 6.3 归档数据核验与可回溯性边界（如实报告）

- 平台载波备份 `test-platform/data/param-backups/carrier-batch/`：**10-13 两批双载波配置实存**——`3 MHz/3-6 + 2 MHz/7-12`（批 163332）与 `6 MHz/3-6 + 2 MHz/7-12`（批 163759），均为同 Standard 组、MODCOD 区间不重叠，**结构上完全印证用户描述的双载波形态**（具体带宽/波形与用户记忆值略有出入，用户原描述的 2M/3-4+5M/5-12 可能为更早的手工配置）；
- **该测试的原始探针数据不可回溯**：opensandLogs CSV 于 10-26 19:59 冷启动重写（首行实测）；平台 DB 最早任务 10-22；10-26 11:28 的双终端 10M 压测是**单载波**配置下的；
- 归档佐证（10-26 11:28，单载波 6 MHz，双终端各 10M UDP）：iperf client sent 6.72/6.71 Mbps、server recv 2.84/3.71 Mbps、iperf 报 0% loss——**iperf 的 sent/recv 与 DVB 层实发/GW 实收是三个不同口径，且 iperf 0% loss 不代表链路无丢弃**（ST FIFO 入队丢弃不进 iperf 序列号统计）。这正是"吞吐统计与配置载波容量矛盾"的观察方法学根源：跨层比较必须先统一口径。

---

## 七、状态机、调用链与已知限制汇总（审计问题 7）

### 7.1 返向 DAMA 状态机（文字版，每超帧 26.5 ms 一轮）

```
[每超帧] SOF 下发
   → CNI 更新（逐收到的返向帧，连续）→ StFmtSimu（0.5dB 降档滞回）→ current_modcod_id
   → updateRequiredFmts：required_fmt = f(esn0(current_modcod))    # 量化 CNI→所需格式
   → resetCarriersCapacity：各载波组容量重置满额
   → updateWaveForms（★载波指派状态机）：
        ST 在组g ──g 能服务(组内有 esn0≤所需的格式)?──是──► 留在g，服务格式=组内最高效可用格式
                        │否（组内最鲁棒格式门限>所需）
                        ▼
                  扫描全组：能以≥所需格式服务→切该组(精确/更高优先)；全部不能→closest-lower 组
                  （全程无载波级滞回/驻留约束；切换后下一超帧立即生效）
   → computeTerminalsAllocations：逐载波组 CRA→RBDC→VBDC→FCA（组内池，服务格式换算）
   → buildTTP → 控制载波下发
[ST 侧] hereIsTTP → modcod_id/fmt 效率/计划容量 → 按 FIFO 调度成突发（固定仿真传输载波）
```

### 7.2 已实现（运行时动态）vs 静态配置

**已实现（动态）**：每超帧 MODCOD 重选（CNI 驱动+降档滞回）；每超帧载波组重指派（粘滞）；降级切换（含 closest-lower 回退）；逐载波组的容量重置与 CRA/RBDC/VBDC 分配（组内公平份额）；TTP 每超帧重建下发；SVNO 外部命令带宽再分配（allocateBand/releaseBand [SpotDownward.cpp:1249-1290]——**外部触发，非链路自适应**）。

**静态配置（不随链路变化）**：载波带宽/符号率/波形集合/组归属；终端→类别归属（st_assignment）；ST 发送所用仿真传输载波；ACM margin（0.5 dB）；rbdc_max/cra 等 profile 参数。

**结构性缺失**：① 上调换载波（§3.2，根因 DamaCtrlRcs2.cpp:413-431 粘滞段提前 break）；② 切换决策无资源/负载维度（不看组剩余容量与终端需求，仅看格式可行性）；③ 无载波级滞回/最小驻留时间（MODCOD 级有单向 0.5dB margin，载波级没有——C/N 在组边界抖动会逐超帧来回切换）；④ TTP 无载波/时隙/帧结构字段（引擎 FIXME）；⑤ 无逐终端载波/服务格式探针（观测盲区 §5）。

**已知源码瑕疵（如实记录，非本轮修改项）**：① updateWaveForms closest-lower 分支对每个不达标组都 setCarrierId（最终停在最后扫描的组，行为依赖组扫描顺序）[DamaCtrlRcs2.cpp:457-462]；② resetCarriersCapacity 的 symToPkt 用 converter 当前效率（共享可变状态）[DamaCtrlRcs2.cpp:620]；③ updateRequiredFmts 用量化 CNI（current_modcod 的 esn0）而非原始测量值 [DamaCtrlRcs2.cpp:355]；④ SAC ACM 字段写而不读。

### 7.3 与用户既往观测的对照结论

| 用户观察 | 审计结论 |
|---|---|
| "MODCOD 变化或当前模式无法满足链路条件时触发载波切换" | **基本正确，精确表述**：载波切换只在"当前载波组完全无法服务"（所需格式低于组内最鲁棒格式）时发生；MODCOD 变化本身不触发换载波（只改服务格式） |
| "C/N 改善时未必主动选择更优载波" | **证实**：结构性缺失（§3.2），非偶发 |
| ST-1 QPSK 1/2 / ST-2 8PSK 2/3 | 与 C/N→门限表推算一致（§1.2）✓ |
| 吞吐与配置容量矛盾 | 三个机制叠加：粘滞指派（ST-1 钉死 2MHz 载波）+ 组间容量池隔离（§3.3）+ 观测口径混层（§6.3）|

---

## 八、第二阶段最小必要修改设计（供确认，未实施）

> 遵守红线：**不改动 DAMA 申请/受理/公平分配算法本身**（computeDamaXxxPerCarrier 不动）；载波选择只决定"从哪个组的池扣容量 + 用什么服务格式换算"，不掩盖任何映射/统计错误。引擎修改需编译三模块（utils/dama/system）+ **用户执行安装脚本** + **用户确认重启窗口**。

### 8.1 观测先行补丁（建议第一步，独立于策略修改）

延续既有 v1 探针模式（init 期预注册），新增 GW 逐终端探针：
- `st{N}_allocation.carrier_id`（updateWaveForms 指派后 put，SAMPLE_LAST）
- `st{N}_allocation.served_modcod`（setFmt 后 put，SAMPLE_LAST）
消除 §5 的观测盲区——这是第三阶段"记录实际分配载波"的必要条件，也先于策略修改便于 A/B 对照。

### 8.2 载波可行性判断（任务 3.1 → 数据结构已齐备）

载波侧已有：唯一 carrier_id、符号率、FmtGroup（允许 MODCOD+门限）、剩余容量（getRemainingCapacity，pktpf）、组归属；终端侧已有：tal_id、required_fmt、当前 fmt、需求（required_rbdc/vbdc）、当前 carrier_id。**终端能力/切换限制维度缺失**（本仿真 ST 无载波能力差异，按"组内格式可行性+组容量"构成候选集即可，无需新增配置面）。

### 8.3 联合决策（任务 3.2 → 改 updateWaveForms 粘滞段）

把①段"能服务即留"改为"全组评估、目标驱动"：
1. 对类别内全部组计算 (服务格式 fmt_g, 组剩余容量 cap_g, 终端需求折算需求 pktpf_d)；
2. 决策序：a) 能以更高服务格式满足需求的组中取剩余容量足者（吞吐/资源利用目标）；b) 无组可完全满足时，取"服务格式×可分配份额"最大者；c) 候选等效（服务格式与容量判定并列）时**保持当前组**（避免不必要切换）；
3. C/N（经 required_fmt）只是可行性输入之一，不单独决定最优性。

### 8.4 上下调与防抖（任务 3.3）

- 上调条件：required_fmt 提升且候选组可提供严格更高服务格式，且连续 N_sf 个超帧成立（测量确认）；
- 降级条件：维持现有"当前组不可服务即切"，叠加同样 N_sf 确认（与 ACM 0.5 dB margin 复合）；
- **最小驻留时间**：切换后 M_sf 超帧内不再切换（除不可服务紧急降级外）；
- N_sf/M_sf 参数从 topology 现有 acm_refresh（1000ms≈38 超帧）量级出发实测标定，**配置化、不写死**（待第三阶段抖动测试定值）；
- 切换遵守现有 BTP/TTP/帧结构约束（本实现 TTP 无载波字段，切换对 ST 透明，天然合规——见 §4.3）。

---

## 九、第三/四阶段测试计划（映射任务六项测试，均记录四层口径+新探针）

**前置**（均需用户操作/确认）：① 载波编辑页恢复双载波配置（参照 10-13 备份形态，建议对齐用户原描述 2 MHz/3-4 + 5 MHz/5-12，同 Standard 组）；② ST-1 衰减改可控扫描（File 定制或 OnOff），ST-2 保持 Ideal 恒定；③ 实体重启窗口；④ 引擎观测/策略补丁安装（用户执行 install 脚本）；⑤ iperf 由用户经业务测试页发起。

| # | 测试 | 判据要点 |
|---|---|---|
| 1 | ST-1 低 C/N、ST-2 高 C/N 同时发业务 | ST-1 落 A 组（低格式）、ST-2 落 B 组（高格式）；各组容量池独立核算；四层口径同步记录 |
| 2 | ST-1 C/N 低→高渐变 | 【策略改前预期】服务格式升至 A 组上限即止、不换组；【改后预期】升至候选组门限后换组、吞吐跳升 |
| 3 | ST-1 C/N 高→低渐变 | 当前组不可服务时切回 A 组（现有机制）；记录切换时延（超帧数） |
| 4 | 双终端各 5 Mbps 持续 | 静态 vs 动态策略对照：ST-1 是否仍被钉死 1.45 Mbps；总分配 ≤ 两池之和（不过发） |
| 5 | 门限附近 ±0.3 dB 往复 | 载波切换次数/分钟 ≤ 防抖参数预期；无乒乓切换 |
| 6 | 负载不对称（ST-1 5M / ST-2 0.5M） | 动态策略下 ST-1 是否借用高容量组（资源利用目标）；服务优先级不破坏 |

**验收核查清单**（对应第四阶段）：载波配置与实际分配一致（新探针 vs 配置）；MODCOD 可行性正确（服务格式 ∈ 组集且门限 ≤ CNI）；上/下调按门限与滞回执行；吞吐与所在组容量相符（B 层口径 ≤ 组容量换算）；两终端总分配 ≤ 两池之和；切换后无丢包突增（queue_drop 探针）、无组间重复分配（两组 remaining 同超帧不双扣）、无不合理空闲。

---

## 十、本轮审计边界声明

- 全程只读：未修改任何引擎/平台生产代码；未重启/停止任何实体；未发起任何业务测试。
- 标注规则：**已验证**＝源码+当前环境实测双证；**推算**＝按引擎公式/配置计算，未经该场景实测；**待重测**＝历史数据不可回溯、需第三阶段实验钉死。
- 本机不可回溯项：10-13 双载波时代的原始探针数据（CSV 重写、DB 无该时段任务）——用户历史观测中的 "5.3 Mbps" 具体口径属此类。
- 所有 file:line 引用以当前源码树为准（opensand-core/src）。

---

*本报告为第一阶段（只读审计）交付物；第二阶段实施前需用户确认 §八 设计与操作窗口。*

> AI生成
