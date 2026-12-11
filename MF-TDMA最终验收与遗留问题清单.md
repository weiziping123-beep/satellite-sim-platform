# MF-TDMA 最终验收与遗留问题清单

**日期**：2026-11-02 · **性质**：最终技术收尾审计（只读，未修改任何配置/代码/系统参数）
**对照基准**：《第四阶段-MF-TDMA多载波架构设计报告.md》（2026-10-30 设计基线）、《第四阶段A-M0/MA1/MA2 报告》、《第四阶段B-MB动态载波选择与时隙分配验证报告.md》
**审计方法**：源码级 diff 与 mtime 考古 → 运行日志 → 原始探针 CSV（任务归档 csv_window 重解析）→ 实测业务数据（iperf 原始输出）四层独立取证，交叉互证；不采信任何单一功能日志判定。

---

## 一、设计要求与实际实现逐项核对

### 1.1 八处缺口（设计 §二 G1-G8）实现状态

| 缺口 | 设计要求 | 实现状态 | 证据 |
|---|---|---|---|
| G1 通道生成 | 每物理载波一个数据通道 | ✅ 已实现 | MA1 ②：sat_carrier_channel_set.cpp 多载波向量通道（55100/55200 段）；conf_mc_test V1（ID 60/61、70/71 端口实测） |
| G2 carrier_id 编码扩展 | 类型+phy 索引兼容编码 | ✅ 已实现 | CarrierType.cpp（mtime 10-30）双语义 extractCarrierType；M0 legacy 编码回归 PASS |
| G3 TTP 时频字段 | phy/frame/slot/sym 六字段 | ✅ 已实现 | Ttp.h/.cpp emu_tp_ext_t（mtime 10-30）；M0.4 字节 dump 双端对称；**frame_id 恒 0（既有 FIXME 保持，M0 决策）** |
| G4 ST 帧容量按载波参数化 | 每载波独立 converter/MODCOD | ⚠️ **部分实现（设计简化）** | DamaAgentRcs2 converter 按服务 fmt 动态 setModulationEfficiency（:327），未按 phy 参数化 map；ReturnSchedulingRcs2.cpp **零改动**（mtime 2025-12-09 原版）。当前拓扑两载波 burst 符号长相同（94 sym）下功能等价——设计 D4 的"每载波差异化"未做（R4 缓解策略的延续） |
| G5 ST 发送通道选择 | 按分配计划的 phy 选通道 | ✅ 已实现 | MA1 ⑤：BlockDvbTal.cpp sendBursts 按current_phy_carrier_id；MB.1 数据面 rx_phy0 Δ659KB/phy1 Δ0 实证 |
| G6 GW 接收解复用 | 按到达通道归组+线上字段交叉校验 | ⚠️ **部分实现** | SpotUpward.cpp extractCarrierPhyIdx 归组+未知 phy ERROR ✅；**设计 D5 的"T_DVB_ENCAP_BURST 线上 phy 字段交叉校验"未实现**（OpenSandFrames.h 零改动，mtime 2025-12-09）——MX.1 用例因此不可执行 |
| G7 DAMA 调度时隙排布 | 独立分配器+冲突检测+超分配防护 | ✅ 已实现（架构偏差） | PhyCarrier.h/.cpp（新增）内嵌 first-fit+截断+重叠自检，**未按设计独立成 PhyCarrierAllocator 类**；MA2-6 单元级 13/13 |
| G8 SAT 载波语义 | 透明模式通道级路由 | ✅ 自动获得 | SAT 零代码改动（设计 D6 预期路径）；MA.1 通道实测 |

### 1.2 两阶段验收标准（设计 §4.1/§4.2）

| 标准 | 结果 | 证据 |
|---|---|---|
| A 阶段验收：双终端两载波并行满速 | ✅ | MA2-4（ST1 phy0 34%/ST2 phy1 67%，零跨载波侵占）；MA1 端到端 A-E |
| A 阶段验收：单载波全回归零差异 | ✅ | M0 门禁 8 用例 0% 丢包全 PASS（含 5M/尺寸网格/并发） |
| A 阶段验收：时隙零冲突 | ✅ | MA2-1/2/6（bitmap 断言+重叠自检零触发+单元级 13/13） |
| A 阶段验收：RLE 双载波有效 | ✅ | MA.7（MB 会话复核：深谷外全程零 RLE 错误） |
| B 阶段验收 1：C/N 触发切换 | ✅ | MB.1/2/7（事件 SF#9398/15715+探针翻转） |
| B 阶段验收 2：切换零丢包 | ✅ | MB.1 迁移后 0% 丢；MB.5 切换归因零丢包（427 丢包全在 kill/重启窗） |
| B 阶段验收 3：防抖生效 | ✅ | MB.3（10 次切换 vs ~9 次穿越，无乒乓） |
| B 阶段验收 4：并发满载零冲突 | ✅（两终端口径） | MB.4（2M×2 双 0% 丢）；**三终端为环境缺项（见 §五）** |

### 1.3 测试矩阵执行状态（设计 §六 24 用例）

| 矩阵 | 设计用例 | 执行状态 |
|---|---|---|
| M0 单载波兼容（4） | M0.1-0.4 | ✅ 4/4（M0 报告） |
| MA 静态双载波（9） | MA.1-MA.9 | ✅ 9/9（MA1 报告 A-F 对照 + MA2 报告七项；MA.8 小载波限制由 MA2-3 四档覆盖、MA.9 开关兼容由 M0/MA2-7 覆盖） |
| MB 动态选择（7） | MB.1-MB.7 | ✅ 7/7（MB 报告；**本次审计重解析原始 CSV 证实矩阵证据链成立，见 §三/§四**） |
| **MX 专项防护（4）** | MX.1-4 | ❌ **未执行**：MX.1（通道-帧不一致注入）依赖的线上 phy 字段未实现（§1.1 G6）；MX.2（截断/欠长帧多载波扩展）未做（MA2-6 仅时隙冲突）；MX.3（重启恢复）由 MA2-5/MB.5 部分覆盖；MX.4（30 分钟长稳）**未做** |

### 1.4 设计 17 文件清单与实际改动偏差

实际改动（MA1 9 文件 + MB 6 文件）vs 设计 17 文件：**#6（OpenSandFrames.h 线上 phy 字段）、#7（DvbFrame.h 独立成员）、#13（ReturnSchedulingRcs2 参数化）、#17（BlockDvbNcc）未改；#9 未独立成类（PhyCarrier 内嵌）**。属有意的设计简化（等价功能、更小改动面），MA1 报告已声明；但 G6 线上交叉校验缺失使 MX.1 防护用例不可执行——如实记录为实现与设计的功能差距。

---

## 二、MA2 两个遗留问题核查结论（重点项）

### 2.1 P2：kb 与 slots 换算口径不一致 —— **未修复（如实标注）**

- **源码位置（现行代码）**：`opensand-core/src/dvb/dama/DamaCtrlRcs2.cpp:526-548`
- **计算逻辑（现行）**：
  ```
  efficiency = input_modcod_def->getDefinition(fmt_final).getModulationEfficiency()   // ← 调制效率（fmt8=3）
  sym_needed = total_allocation_kb × 1000 / efficiency                                 // kb→bit→sym
  slots_needed = ceil(sym_needed / burst_length_sym)
  ```
- **问题本质**：换算采用**调制效率**（fmt8→3 bit/sym）而非**总效率**（含 FEC，约 1.7）——TTP 声明的 kb 与分配的 slots 物理承载不自洽（MA2 原文实证：22kb 配 14 slots 实载约 12.75kb）。GW 受理层与 ST 侧 converter（DamaAgentRcs2.cpp:327 同为 getModulationEfficiency）**两侧同口径自洽**，故不产生运行时错误；偏差仅在与物理吞吐对账时显现。
- **MB 是否修复**：**否**。MB 前后源码 diff 证实换算逻辑零改动（backup 快照 vs 当前无 efficiency 相关 diff 行）；`getTotalEfficiency()` 全代码树无调用。
- **实测证据（本次审计新增）**：MB.6（8M 超载，T20261102-094719）原始 CSV——rbdc_requested 峰值 10000 Kb/s、rbdc_allocation 钳制 7646 Kb/s、served_modcod 恒 8、iperf 实收 6.69 Mbps（13812/13812 报文 0% 丢）——受理钳制与物理实收间的差值即含该口径因素；物理层 slots 从未超容量（截断防护在位）。
- **影响面**：不影响正确性断言（物理层最终约束有效）；影响容量对账精度与网管容量展示口径。

### 2.2 P3：高需求下 remaining 出现负值 —— **未修复（如实标注，本次审计取得决定性复现证据）**

- **源码位置（现行代码）**：`DamaCtrlRcs2Legacy.cpp`（DAMA Legacy 受理层）——CRA 扣减 `:342-344`、RBDC 时隙扣减 `:618-620`：`this->gw_remaining_capacity -= cra_alloc_symps;` 等**无下界钳制的减法**；容量初始化 `DamaCtrlRcs2.cpp:1186-1235`（v5 载波组口径容量池）。
- **问题本质**：DAMA Legacy 在 **v5 载波组口径**（组容量池，packets/superframe）上记账 CRA/RBDC 受理，多终端 CRA 预留总和可超组容量 → remaining 扣为负；该口径与物理载波（PhyCarrier slots）是**两套独立体系**，物理层独立钳制无超载（MA2 已定性"既有机制行为"）。
- **MB 是否修复**：**否**。`DamaCtrlRcs2Legacy.cpp` mtime **2026-10-22**（第四阶段启动前），MA1/MA2/MB 全程零触碰（文件级证据）；该文件不在 MB src-backup 快照集（MB 改动范围清单佐证）。
- **实测证据（本次审计决定性复现）**：MB.6 任务归档原始 CSV（T20261102-094719/csv_window/gw6.csv，367 样本）——`standard.up/return_capacity.carrier1.remaining` **min=-535、负值样本 222/367（60.5%）**，与 MA2-4 报告观察值 **-535 完全一致**——问题在 MB 代码安装后原样复现，未被修复亦未恶化。
- **影响面**：网管/平台容量面板将展示负值（观测层混淆）；不构成物理超载（物理 slots 全场景 ≤ 容量，MA2-3 截断 3618 次+MB.6 零超分配双证）。

---

## 三、动态载波选择三层次核查（静态绑定 / 动态选择 / 实际发送）

### 3.1 MB 动态选择路径（dynamic_carrier_selection=true）——三层证据链闭合 ✅

以 MB.1（ST2 C/N 劣化 17dB，T20261102-094225）为例，四层独立证据：

| 层次 | 证据 | 数据 |
|---|---|---|
| ① 决策层（GW 调度） | 原始探针 CSV（GW，151 列多载波实例） | `st2_allocation.allocated_phy_carrier_id`=0、`carrier_group_id`=0、`served_modcod`=3（劣化前 phy1/group1/fmt8 → 劣化后 phy0/group0/fmt3，同步翻转无中间态） |
| ② 分发层（TTP 下发） | ST 侧独立探针（st2.csv） | `up_return_carrier.received_phy_carrier_id` 全窗口恒 0（**ST 实际收到并解析了 phy 扩展字段**——探针仅在解析 TTP 后 put） |
| ③ 实际发送/接收层（数据面） | GW 通道级字节探针 | `rx_from_sat_phy0` Δ659,086B、`rx_from_sat_phy1` Δ0B（**数据真实随载波切换到新 UDP 通道**，非仅字段翻转） |
| ④ 业务层 | iperf3 原始输出 | 迁移后 288 Kbps、0% 丢包（300K 需求被 fmt3 降级容量正常承载） |

MB.4/MB.6 同链验证：MB.4 双终端 `rx_st1 Δ7.72MB/rx_st2 Δ7.72MB`（50.0%/50.0%）+ `rx_phy0 Δ3.85MB/rx_phy1 Δ12.55MB`（各自载波独立）+ iperf 1.96/1.91 Mbps 双 0% 丢；MB.6 `rx_phy1 Δ21.48MB`（载波B 独立）+ iperf 6.69 Mbps 0/13812 全收。**结论：动态载波选择真正改变了终端实际使用的物理载波，时隙按载波容量正确分配（8M 需求被受理钳制 7646K+物理 82/206 slots 口径双层约束，无超分配）。**

### 3.2 静态绑定路径（dynamic=false）——**发现重大测试覆盖缺口（本次审计新发现）**⚠️

**审计发现：MB 报告"MA2 回归 A（静态绑定模式）双 487K 0% 丢包 + 无 MB dynamic 日志（静态行为兼容）"的结论不成立——该回归实际运行在单载波模式上。**

决定性证据（三线独立互证）：

| 证据 | 第一实例（09:37-09:52，MB 矩阵，conf-mb） | 第二实例（09:53-10:04，回归测试） |
|---|---|---|
| GW CSV 列集（csv_window 表头实测） | **151 列**（含 `rx_from_sat_phy0/phy1`） | **149 列**（**无** rx_phy 列 → SpotUpward 探针注册门控 `isReturnMulticarrierMode()=false` → **该实例为单载波模式**） |
| GW `allocated_phy_carrier_id` 探针 | 有值（'0'/'1'，buildTtpMulticarrier 运行） | **全窗口空值（探针从未被 put → 多载波调度分支未执行）** |
| ST `received_phy_carrier_id` 探针 | 有值且随切换变化 | **恒 0（缺省值，从未解析到 TTP 扩展字段；源码注释明示"单载波模式恒 0"）** |

**根因（时间线还原）**：第二实例 09:53 重启时加载单载波配置（单载波回归 095503/095603/095750 序列正常执行，名实相符）；**09:58 拓扑文件被重写为多载波静态绑定配置（conf-opt-warn），但实体未随之重启**——运行中实例的模式在启动时已固定为单载波；09:59:50 执行的 095950"MA2 回归 A"因此实为**单载波模式并发测试**（其双 487K 0% 丢包结果与 MA2-7 单载波双终端对照完全同型——场景一致所致）。

**修正后的结论**：
- ✅ MB 矩阵 7 用例（第一实例）全部有效，动态选择功能三层证据成立
- ✅ 单载波回归（095503/095603/095736）有效——单载波模式对 MB 代码的兼容性已验证（含 RcvbufErrors=0 全会话佐证）
- ❌ **多载波+静态绑定（dynamic=false）路径在 MB 二装后无线级回归证据**——该路径仅有 conf 单元测试 V-MB1（8/8，绑定表解析+开关缺省 false 兼容）与代码逻辑审查支撑（diff 证实 dynamic=false 时组映射不构建、回退静态绑定查表，与 MA1 行为逻辑等价），**缺端到端实测**
- MB 报告 §六该行结论需按本节修正（"静态行为兼容"的真实原因系模式未激活，而非静态路径通过验证）

---

## 四、测试证据链核对（分层取证，拒绝单一功能日志判定）

| 用例/断言 | 源码实现 | 运行日志 | 原始探针 | 实测业务数据 | 判定 |
|---|---|---|---|---|---|
| M0 单载波兼容 | Ttp.cpp packed 扩展+门控 | M0.4 字节 dump | 旧列集一致 | 8 用例 iperf 0% 丢 | ✅ 四层齐 |
| MA1 通道/绑定/解复用 | sat_carrier_channel_set 等 9 文件 | — | conf_mc_test 38 项+通道 ID/端口实测 | MA1 A-F 全 PASS | ✅ |
| MA2 时隙/容量/释放 | PhyCarrier（新增） | 截断 WARNING 3618 次 | rx_from_phy/st 归组、slots 区间 | MA2-1..7 iperf | ✅ 四层齐 |
| MA2-6 冲突防护 | hasOverlappingAllocation | 单元级输出 | 13/13 直链生产库 | — | ✅（单元级如实声明） |
| MB.1 迁移 | DamaCtrlRcs2 组跟随映射 | ERROR 级切换事件 SF#9398 | alloc_phy/group/fmt 翻转 + ST received_phy + rx_phy0/1 字节差分 | iperf 288K 0% 丢 | ✅ 四层齐 |
| MB.3 防抖 | v5 confirm/dwell 继承（零新状态机） | 切换序列 10 次 | switch_count 递增轨迹（跨窗口 16→24→28→36） | 15min 连续观察 | ✅ |
| MB.4 公平 | 复用既有 first-fit | 无 overlapping | L3 份额 50.0/50.0%（CSV 窗口） | iperf 1.96/1.91 双 0% | ✅（注：MB 摘要 47.3/52.7% 与 CSV 窗口 50/50 有边界差，公平结论不受影响） |
| MB.5 切换过渡 | 每超帧 resetPlan | 切换事件 SF#31552 | 逐秒窗口 | iperf 分秒明细（427 丢全在 kill/重启窗） | ✅ |
| MB.6 容量 | 截断分支+原因码 9 计数 | （未触发物理截断——受理层先钳制，分层正确） | rbdc 7646K 钳制、FIFO 全 0、`phy_capacity_exhausted_count`=0（如实：计数器定义=物理截断事件，本场景不触发） | iperf 6.69M 0/13812 | ✅ |
| MA2 回归 A"静态兼容" | — | 无 MB 日志（**不能作为模式证据**） | **CSV 列集证明单载波模式** | 487K×2 0% | ❌ **证据链断裂——结论不成立（§3.2）** |
| RLE 独立观察 | librle 零改动 | 第二实例 1 条（深谷窗内，E1c/MA2 同型定性） | — | 深谷外 0 错误；第一实例计数未采集（日志被覆盖，如实标注） | ✅（定性链完整） |

**观测探针质量新发现（影响网管 V2 数据消费）**：
`st{N}_allocation.phy_carrier_switch_count / phy_capacity_exhausted_count`（MB 新增两探针）存在**采样模式语义错配**——注册为 `SAMPLE_SUM`（DamaCtrl.cpp:251-254）但每超帧 put 的是**会话累计值**（DamaCtrlRcs2.cpp:633-637），CSV 输出呈 6→12→18→24 周期性非单调波动（T20261102-094550 实测序列），**该两列数据不可用作切换计数曲线**。对照：v5 `carrier_switch_count` 同为 SAMPLE_SUM 但 put 每超帧 0/1 增量（语义正确，切换时刻 gsw=1 实证）。MB 报告 MB.1"计数 2→4 波动为采样窗口跨重启边界所致"的解释不完整——真实根因为采样模式错配。`allocated_phy_carrier_id`（SAMPLE_LAST+每超帧 put）语义正确可用。

---

## 五、遗留问题分类清单

### A. 功能正确性问题

| # | 问题 | 状态 | 证据 |
|---|---|---|---|
| A1 | **P2 kb/slots 换算口径不一致**（调制效率 vs 总效率，TTP kb 与 slots 承载不自洽） | **未修复**（MA2 提出，MB 未触碰；§2.1） | 源码 DamaCtrlRcs2.cpp:526-548 + MB 前后 diff 零变化 |
| A2 | **P3 DAMA Legacy 组口径 remaining 负值**（CRA/RBDC 扣减无下界钳制） | **未修复**（§2.2；Legacy 层 mtime 10-22 从未被触碰） | **MB.6 CSV 复现 min=-535、负值 222/367** |
| A3 | **MB 两观测探针 SAMPLE_SUM 语义错配**（切换/耗尽计数 CSV 值非单调波动，数据不可用） | 新发现，未修复 | §四；DamaCtrl.cpp:251-254 + DamaCtrlRcs2.cpp:633-637 + 094550 实测序列 |
| A4 | **多载波静态绑定路径（MB 二装后）缺线级回归** | 新发现（测试覆盖缺口，非产品缺陷；逻辑等价+单元级已验） | §3.2 三线证据 |
| A5 | MX.1 通道-帧线上交叉校验未实现（设计 D5 半实现，G6 缺线上字段） | 设计差距，未实现 | OpenSandFrames.h mtime 2025-12-09 原版 |
| A6 | ST 帧容量未按载波参数化（设计 D4 简化实现；当前拓扑等价，拓扑演化后需补） | 有意简化 | ReturnSchedulingRcs2.cpp 零改动 |
| A7 | frame_id 恒 0（既有 FIXME 语义保持） | 既有 | M0 决策记录 |

### B. 性能问题

| # | 问题 | 状态 | 证据 |
|---|---|---|---|
| B1 | **P1 多载波同载波共享通道 GW 接收缓冲溢出**（双终端并发丢 23-49%） | **修复方案已实施但当前失效**：MA2 优化以 rmem_max=8388608 运行时调优（无持久化）；宿主 08:26:56 重启后回落 212992 | MA2 优化报告 + 当前实测 rmem=212992 |
| B2 | MX.4 双载波 30 分钟长稳（内存/错误率稳态）未执行 | 未做（测试缺口） | 无归档任务 |

### C. 异常处理问题

| # | 问题 | 状态 | 证据 |
|---|---|---|---|
| C1 | **P4 GW 无终端离线超时**（kill 后 CRA 分配残留，依赖 logoff） | 既有行为，未修复 | MA2-5 |
| C2 | ST2 非法组配置（Premium 无 DAMA 载波）启动崩溃退出为 SIGSEGV 而非受控报错退出 | 既有健壮性（当前环境触发，见 §六） | /tmp/opensand-launch-st2.log + st2.log CRITICAL 链 |
| C3 | 第一实例（MB 矩阵时段）RLE 计数未采集（日志被 09:53 重启覆盖） | 证据缺口（已如实归档） | rle_observation.md |

### D. 环境配置问题

| # | 问题 | 状态 | 证据 |
|---|---|---|---|
| D1 | **rmem_max 回落 212992**（MA2 基线 8388608 因宿主重启丢失，无持久化；恢复需用户 sudo，白名单不含 sysctl） | 待用户决策 | uptime 08:26:56 实证 + 当前实测 |
| D2 | **三终端环境缺项**（MB.4 原断言场景，环境仅 2 终端，未擅自扩容） | 环境限制 | MB_TASK_SCOPE §十 |
| D3 | ST1 雨衰深谷相位特性（吞吐测试需避谷；CRA 兜底覆盖） | 环境特性 | P5（MA2） |
| D4 | ST2 动态 C/N 切换需重启生效（Ideal 衰减 logon 时读取） | 环境特性 | MB.5 声明 |

---

## 六、当前生产环境核验（只读，2026-11-02 12:50）

| 检查项 | 结果 | 判定 |
|---|---|---|
| 多载波配置残留 | 四实体 topology 均无 `return_multicarrier_mode/static_carrier_binding` | ✅ 单载波配置 |
| 配置 vs 10-31 生产基线 MD5 | infrastructure 4/4 PASS；**topology 4/4 FAIL——差异 1 行：ST2 `st_assignment` 组 `Standard`→`Premium`（mtime 11:23，本审计会话之外的用户侧变更）** | ⚠️ 偏差如实报告（未修改） |
| 实体运行 | SAT/GW/ST1 运行中（11:35 实例）；**ST2 启动失败**：Premium 组无 DAMA 载波 → "unable to instanciate DAMA" CRITICAL → SIGSEGV 退出（日志链完整） | ⚠️ 3/4 实体 |
| ST1 logon | 11:35:17 MAC 1 完成 | ✅ |
| 网络连通性 | ST1→GW ping 3/3 收包 0% 丢包（RTT 516-1065ms，GEO 正常时延；T20261102-125024-web） | ✅ |
| 已装库版本 | dama=92e4cc82 / conf=68a33d3e（与 MB 二装记录一致，无未声明变更） | ✅ |
| rmem_max | 212992（默认值；MA2 基线 8388608 未生效中——D1） | ⚠️ |
| 本审计操作 | 零修改：未动配置/未重启实体/未触发压力测试（仅 3 包 ping 连通性冒烟）/未动 sysctl | ✅ 遵约 |

---

## 七、是否满足进入网管界面 V2 升级阶段的条件

**结论：功能与稳定性维度满足，观测数据质量维度带一项建议前置修复——附条件通过。**

| 评估维度 | 状态 | 说明 |
|---|---|---|
| MF-TDMA 核心功能完成度 | ✅ | G1-G8 主体落地；M0/MA/MB 矩阵 20/24 用例通过（MX 4 用例未执行，其中 MX.3 已被间接覆盖）；A/B 两阶段验收标准 8/8 达成 |
| 数据面正确性 | ✅ | 时隙零冲突/容量钳制/解复用/资源释放全验证；全会话 socket 零溢出（RcvbufErrors=0） |
| 单载波生产兼容 | ✅ | M0 门禁+MB 后单载波回归 0% 丢包（真单载波实例证据） |
| 网管 V2 依赖的探针数据质量 | ⚠️ | `allocated_phy_carrier_id` 可用；**两列计数探针（A3）数据不可用**——V2 若展示切换/耗尽曲线必须先修（2 行改动+受控重装）或在 V2 侧规避该两列 |
| 容量展示口径 | ⚠️ | P2/P3 未修复——V2 容量面板会呈现负值 remaining 与 kb/slots 口径不自洽，需在 V2 设计中明确口径或作为已知限制标注 |
| 调度算法稳定性 | ✅ | v5 决策核心/DAMA 受理/Legacy 层零改动（红线全程遵守，文件 mtime 铁证） |
| 阻塞项 | 无硬阻塞 | 上述 ⚠️ 均为观测层/展示层问题，不影响网管升级的系统安全性 |

**进入 V2 的建议前置项**（按性价比排序）：① 修复 A3 探针语义（最小改动：注册改 SAMPLE_LAST 或 put 增量）② V2 容量口径设计纳入 P2/P3 已知限制 ③ 补 A4 静态绑定线级回归（约半小时）④ D1 rmem 恢复决策。

---

## 八、后续建议

1. **观测探针修复（A3，最优先）**：`phy_carrier_switch_count/phy_capacity_exhausted_count` 改 `SAMPLE_LAST`（put 会话累计值）——2 行改动、离散事件无性能影响、按既有受控安装流程（备份→编译→用户 sudo 安装→重启实体）；网管 V2 若消费该两列则为硬前置。
2. **补静态绑定线级回归（A4）**：多载波+static_binding=1:1,2:1+dynamic=false 场景复跑 MA2-1 同型用例，闭环"MB 代码对 MA1 行为兼容"的实测证据（095950 的教训：配置变更必须伴随实体重启，模式在启动时固定——建议测试规程加入"配置-实例一致性"前置检查项，可用 CSV 列集/探针非空作快速判据）。
3. **P2/P3 专项评审**（MA2 已建议口径）：涉及既有 DAMA Legacy 与 v5 组池口径，牵动 DAMA 受理算法红线——建议作为独立小阶段（换算效率口径统一 + remaining 下界钳制/clamp 展示），在网管 V2 容量面板设计定稿前完成定性，避免 V2 对接两套口径。
4. **D1 rmem 决策**：`sudo sysctl -w net.core.rmem_max=8388608` 恢复并决策是否持久化（/etc/sysctl.d/ 单条）；多载波高负载场景（≥6M 聚合）此前实测依赖该值。
5. **ST2 环境处置**（当前 3/4 实体）：确认 11:23 Premium 变更意图——若为误改，恢复 `Standard` 后重启 ST2（需用户指令，本审计未动）；若为有意测试 Premium 类别，需先在 return_band 配置 Premium 类 DAMA 载波，否则 ST2 无法启动（C2 崩溃链即证）。
6. **MX 补测（可选）**：MX.4 长稳 30 分钟（多载波混合负载）与 MX.2 多载波截断防护扩展——网管 V2 上线后作为伴随验证；MX.1 需先补 G6 线上字段（工作量另评）。
7. **网管 V2 需求输入**：本次审计确认可用的探针清单（`allocated_phy_carrier_id`、`carrier_group_id/reason/candidates`、`rx_from_sat_phy{N}`、`rx_from_st{N}`、rbdc/cra 受理链、FIFO queue_loss）与不可用列（A3 两列）——建议 V2 探针映射表以此为基线。

---

## 附：本审计证据索引

| 证据 | 路径 |
|---|---|
| MB 矩阵原始数据重解析 | test-platform/archive/tasks/T20261102-{094225,094550×2,094719,095011,095950×2}-web/csv_window/（GW 151/149 列集差异、allocated_phy 空值、remaining -535、L2/L3 字节差分） |
| MA2 两问题源码现行位置 | opensand-core/src/dvb/dama/DamaCtrlRcs2.cpp:526-548/1186-1235、DamaCtrlRcs2Legacy.cpp:342-344/618-620（mtime 10-22 零触碰铁证） |
| MB 改动范围证据 | .temp/phaseB-mb/src-backup/（6 文件快照+diff 零换算改动）、全源码树 mtime >2026-10-30 清单（12 文件，Legacy 不在列） |
| 探针注册/put 语义 | DamaCtrl.cpp:238-257（注册）、DamaCtrlRcs2.cpp:624-637（put）、SpotUpward.cpp:403-424/540-554/812-816（rx_phy 注册门控/归组/发布）、DamaAgentRcs2.cpp:148-156/244-247/342-345（ST 侧） |
| 环境核验 | ethernet2/*/topology_updated.xml（MD5/差异 1 行 Premium）、/tmp/opensand-launch-st2.log（SIGSEGV）、opensandLogs/st/st2.log（DAMA CRITICAL 链）、T20261102-125024-web（连通性 ping） |
| 历史报告 | 第四阶段-M0/MA1/MA2/MA2优化/MB 五份报告 + MB_TASK_SCOPE/CHANGELOG/PROGRESS |

*本清单区分源码实现/运行日志/原始探针/实测业务数据四层证据；未修复项均如实标注未解决；§3.2/§四两项为本次审计新发现，对 MB 报告相应结论作出修正性说明。*

> AI生成
