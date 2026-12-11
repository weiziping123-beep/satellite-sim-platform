# 第四阶段：OpenSAND 返向 MF-TDMA 多载波时频资源调度架构设计

**设计性质**：源码审计 + 架构设计（**本轮不修改任何生产代码**）
**设计日期**：2026-10-30
**前置状态**：DAMA 闭环、v5 波形组动态选择、GW→ST 组一致性验证、RLE 6B 边界修复及回归全部完成
**核心结论**：OpenSAND 的**通道集机制（多 UDP socket + carrier_id 路由）、物理载波配置模型（bandwidth/roll_off/symbol_rate/wave_form）、时隙先例（S-ALOHA 线上 ts 字段）均已存在**，多载波缺口的本质是：①传输通道按 GW 类型固定生成（返向数据仅 `data_in_st` 一个）；②carrier_id 编码仅表达通道类型无物理载波索引空间；③TTP 只表达"字节预算"不表达时频资源；④DAMA 调度按容量池记账无时隙排布。设计给出 **8 处缺口、PhyCarrier 资源模型、两阶段实施方案、17 文件修改清单与 24 用例测试矩阵**。

---

## 一、现状审计：返向完整数据路径（逐模块源码实证）

### 1.1 数据路径全景

```
【GW/NCC 调度】
DamaCtrlRcs2::computeDama (每超帧)
  ├─ TerminalCategoryDama → CarriersGroupDama（波形组=容量池，capacity_sym）
  ├─ v5 动态选择：候选组评估→确认→切换（confirm_sf/dwell_sf 防抖）
  └─ Ttp::addTimePlan(0, tal_id, 0, total_allocation_kb, fmt_id, 0, carrier_id)
       ↓ emu_tp_t{tal_id, offset, assignment_count(KB), fmt_id, priority, carrier_id(组号)}
【TTP 下发】SpotDownward → ctrl 通道（GW→ST 多播）
       ↓
【ST 调度】DamaAgentRcs2::hereIsTTP
  ├─ 解析 assignment_count → dynamic_allocation_kb
  ├─ processOnFrameTick：每帧 tick 重置 remaining_allocation_b
  ├─ converter = UnitConverterFixedSymbolLength(frame_duration, 0, burst_length_sym)
  │   （单一 MODCOD 效率 × 固定突发符号长 → 单一帧容量 134B）
  └─ ReturnSchedulingRcs2::schedulePacket
       ├─ allocateDvbRcsFrame：单一 max_burst_length_b（≤MSG_DVB_RCS_SIZE_MAX=1200B）
       ├─ Rle::encapNextPacket：帧填充（label3+PPDU…）
       └─ 帧满/预算尽 → complete_dvb_frames
       ↓
【ST 发送】Rt::DownwardChannel<BlockDvbTal>::sendBursts(carrier_id_data)
  └─ carrier_id_data = carriers.data_in_st.id（固定值，登录时读配置）
       ↓ DvbFrame.carrier_id（内存字段，不在线上）
【传输层】BlockSatCarrier → out_channel_set.send(carrier_id, data, len)
  └─ 按 carrier_id 在 UdpChannel 集合中查找通道 → UDP 发送
       ↓
【SAT 透明转发】BlockSatCarrier 收 → BlockSatAsymetricHandler
  └─ isDataCarrier(extractCarrierType(carrier_id)) → 透明转发（return_regen=Transparent）
       ↓
【GW 接收】BlockSatCarrier::onReceivePktFromCarrier(carrier_id,…)
  └─ DvbFrame::setCarrierId(通道ID)（从 UDP 通道反注入）
  → BlockDvbNcc::onRcvDvbFrame → SpotUpward::handleFrame
  → DvbRcsStd::onRcvFrame → Rle::decapAllPackets → IP
```

### 1.2 关键实证（源码位置）

| 模块 | 现状 | 源码证据 |
|---|---|---|
| 帧线格式 | `T_DVB_ENCAP_BURST{hdr, qty_element, modcod}`——**无载波/时隙字段** | `OpenSandFrames.h:253-258` |
| TTP 线格式 | `emu_tp_t{tal_id, offset, assignment_count, fmt_id, priority, carrier_id(v5组号)}`——offset 恒 0、assignment_count 为 KB 字节预算 | `Ttp.h:60-90`、`DamaCtrlRcs2.cpp:245-260` |
| 通道生成 | `carrier_id = gw_id*10`，每 GW 固定 10 通道（55000~55009+gw_id*10），**返向数据仅 `data_in_st` 一个** | `OpenSandModelConf.cpp:1594-1660` |
| carrier_id 语义 | `carrier_id % 10 = CarrierType`（LOGON/CTRL×4/DATA×4 类型编码），**无物理载波索引空间** | `CarrierType.cpp:14-18`、`CarrierType.h` |
| 通道集机制 | `sat_carrier_channel_set: vector<UdpChannel>`，`send(carrier_id,…)` 按通道 ID 路由——**机制本身支持 N 通道** | `sat_carrier_channel_set.cpp:224-241` |
| 接收侧通道感知 | `onReceivePktFromCarrier(carrier_id)` → `setCarrierId`——**帧到达时携带来源通道 ID** | `BlockSatCarrier.cpp:194-200` |
| GW 解复用 | `SpotUpward::handleFrame` **不消费 carrier_id**（仅 BBFrame/SCPC 分支引用）；DAMA 帧全部走同一 `DvbRcsStd::onRcvFrame` | `SpotUpward.cpp:491-516` |
| 物理配置模型 | `spot{bandwidth_khz, roll_off, carriers[]}`、`carrier{access_type, category, symbol_rate, format_ratios, bandwidth_khz}`——**频率/带宽/符号率/滚降已建模** | `OpenSandModelConf.h:104-117` |
| 实物配置 | topology：返向 2 载波（2000kHz wf3-4、5000kHz wf5-12，DAMA/Standard）——**物理层已描述两个独立载波** | `ethernet2/gw/topology_updated.xml:32-42` |
| 载波组构建 | 每 carrier 项建一个 `CarriersGroup`（carrier_id 递增），`computeBandplan` 按 ratio/带宽/滚降算 carriers_number——**同组 N 载波共享容量池** | `DvbChannel.cpp:436-502、621-671` |
| ST 帧容量 | 单一 `UnitConverterFixedSymbolLength`（单一 MODCOD 效率）+ 单一 `max_burst_length`（`rcs2_burst_length` 配置）→ 单一帧容量 | `DamaAgentRcs2.cpp:87-109`、`ReturnSchedulingRcs2.cpp:417-460` |
| ST 发送通道 | `carrier_id_data = carriers.data_in_st.id` 固定；`sendBursts(carrier_id)` 用该固定值 | `BlockDvbTal.cpp:447-469、1692-1700` |
| SAT 转发 | 透明模式仅通道级路由（已有能力满足）；`isDataCarrier` 按 %10 判类型 | `BlockSatAsymetricHandler.cpp:60-68` |
| 时隙先例 | S-ALOHA 路径已有完整时隙模型：`saloha_data_hdr_t.ts`（**线上时隙字段**）+ `Slot(carriers_id, slot_id)` 类 + 每载波时隙接收归组 | `SlottedAlohaPacketData.h:50-65`、`Slot.h:44-91` |
| DvbFrame.carrier_id | **内存路由字段（不序列化）**，收发两端独立赋值——正是用户警示不可复用为返向物理载波标识的原因（已被 sat_carrier 通道路由占用语义） | `DvbFrame.h:63-64、249-252` |

### 1.3 单通道模型的准确定位

"单一返向仿真传输通道"的代码级位置是 **`OpenSandModelConf::getSpotInfrastructure()` 的通道生成逻辑**：每 GW 生成恰好 10 个类型化通道，`data_in_st`（ST→SAT 数据）与 `data_in_gw`（SAT→GW 数据）各一。所有 ST 的全部返向业务——无论 v5 波形组归属——复用同一对 UDP 端口。物理层的两个载波定义（2000/5000 kHz）仅进入 `DvbChannel::initCarrierGroups` 构建**容量池**（v5 波形组），不产生独立传输通道。

---

## 二、多载波支持缺口分析（8 处，按数据路径排序）

| # | 缺口 | 位置 | 多载波下需要 |
|---|---|---|---|
| G1 | 通道配置生成：返向数据单通道 | `OpenSandModelConf.cpp:getSpotInfrastructure`、`spot_infrastructure` 结构 | 每物理载波一个数据通道（`vector<carrier_socket>`），ST/SAT/GW 三端一致生成 |
| G2 | carrier_id 编码无载波索引空间 | `CarrierType.h/.cpp`（%10 语义） | 扩展编码容纳 `(类型, 物理载波索引)`，保持旧编码兼容 |
| G3 | TTP 不表达时频资源 | `emu_tp_t`（字节预算抽象） | 扩展字段：物理载波 ID、帧/超帧 ID、时隙号、起始符号、持续符号、波形参数 |
| G4 | ST 帧容量/波形单一化 | `DamaAgentRcs2`（单一 converter/modcod）、`ReturnSchedulingRcs2`（单一 max_burst_length） | 按载波参数化：每载波 MODCOD 效率 → 每载波帧容量 |
| G5 | ST 发送通道固定 | `BlockDvbTal`（carrier_id_data 固定） | 按分配计划的物理载波选择发送通道 |
| G6 | GW 接收不解复用 | `SpotUpward::handleFrame`（不消费 carrier_id） | 按到达通道归组：每载波独立统计/校验/探针 |
| G7 | DAMA 调度无时隙排布与冲突防护 | `DamaCtrlRcs2`（组容量池记账） | 每载波时隙表（symbol-level）、分配器、多终端重叠检测、容量超分配防护、MODCOD 合法性检查 |
| G8 | SAT 转发无载波语义 | `BlockSatAsymetricHandler`（仅类型判断） | 透明模式：通道级路由已够（G1/G2 解决即自动获得）；再生模式：按载波解调（可选、后置） |

**红线对照**：G3 的扩展**不复用** `DvbFrame.carrier_id`（其 sat_carrier 路由语义保留，仅由 G2 的通道编码扩展承载）；v5 的 `emu_tp_t.carrier_id`（波形组号）语义**保持不变**（容量池记账），新物理载波 ID 以**独立字段**追加——与"波形组 ID ≠ 物理载波 ID"的红线一致。

---

## 三、架构设计：PhyCarrier 时频资源模型

### 3.1 核心对象模型（新增）

```
PhyCarrier（物理载波，每 return_band 载波项实例化）
├─ phy_carrier_id: uint8          ← 物理载波标识（拓扑内唯一，≠波形组 ID）
├─ frequency_center_khz: freq_khz_t ← 中心频率（由 bandplan 分配计算）
├─ bandwidth_khz / roll_off        ← 来自 spot 配置（已存在，仅需贯通）
├─ symbol_rate_symps: rate_symps_t ← 符号速率（已存在，需按载波独立）
├─ fmt_group: shared_ptr<FmtGroup> ← 该载波可用 MODCOD 集合（wave_form 区间）
├─ slots_per_frame: uint16        ← 每帧时隙数
├─ slot_duration_sym: vol_sym_t   ← 单时隙符号数（= burst_length_sym，可按载波差异化）
└─ 通道绑定: carrier_socket        ← data 仿真通道（G1 扩展产物）

CarrierFramePlan（每载波每超帧的时频排布，GW 侧）
├─ superframe_id: time_sf_t
├─ slot_bitmap[MAX_ST][slots]     ← 时隙占用表（冲突检测依据）
├─ sym_allocated / sym_total      ← 符号记账（超分配防护）
└─ modcod_in_use[]                ← MODCOD 合法性校验域

TerminalAllocation（TTP 中每 TP 的时频分配表达）
├─ phy_carrier_id / frame_id / superframe_id
├─ slot_start / slot_count        ← 时隙区间
├─ sym_start / sym_count          ← 帧内符号区间（用于帧内突发排布）
└─ fmt_id（波形参数：MODCOD+调制效率）
```

### 3.2 关键设计决策

**D1：传输通道扩展（G1/G2）**
- `spot_infrastructure` 新增 `std::vector<carrier_socket> data_in_st_multi / data_in_gw_multi / data_out_st_multi / data_out_gw_multi`；单载波模式（缺省）向量大小 1 且端口与现状完全一致（**单载波零变化**）
- carrier_id 编码扩展：`gw_id*100 + CarrierType*10 + phy_idx`（phy_idx<10）。`extractCarrierType` 改为 `(carrier_id%100)/10`，旧值 `%100 < 10` 时回退 `%10` 解析——**新旧编码同函数兼容**，所有既有 `%10` 调用点逐个审计改写
- 端口规划：`55100 + gw_id*10 + phy_idx`（与既有 55000 段隔离）

**D2：TTP 线格式扩展（G3）**
- `emu_tp_t` 尾部追加（packed，双端同头文件编译对称——v5 carrier_id 追加已验证此模式 ABI 安全）：

```c
uint8_t phy_carrier_id;   // 物理载波标识（0xFF=未分配，保持旧行为）
uint16_t frame_id;        // 帧号（超帧内）
uint8_t  slot_start;      // 起始时隙
uint8_t  slot_count;      // 时隙数
uint16_t sym_start;       // 起始符号（帧内偏移）
uint16_t sym_count;       // 持续符号数
```
- **单载波模式**下 GW 填 `phy_carrier_id=0, sym_start=0, sym_count=换算值`，ST 解析后行为与现状逐字节等价（assignment_count 字节预算语义保留，作为回退兼容路径）
- 时隙/符号字段是** authoritative**（多载波模式），assignment_count 保留为派生量（sym_count × 效率）供兼容读取

**D3：GW 调度器改造（G7）——分层不重构**
- 保持 `DamaCtrlRcs2` 的 DAMA 决策（RBDC/VBDC/CRA 受理）与 v5 波形组选择**原样不动**；新增**后置分配层** `PhyCarrierAllocator`（独立类）：
  1. 输入：各终端经波形组决策后的 `total_allocation_kb` + 终端 C/N + 各载波 `fmt_group`
  2. 载波可行性：终端可用 MODCOD（C/N 量化）∈ 载波 wave_form 区间
  3. 时隙排布：按载波 `slots_per_frame` 分配连续时隙区间（first-fit + 终端粘滞，复用 v5 防抖概念：confirm_sf/dwell_sf）
  4. 冲突检测：slot_bitmap 唯一占用断言，分配前查表、分配后置位
  5. 超分配防护：`sym_allocated + sym_count ≤ sym_total`（符号级，比现有组容量 KB 级更精细）
  6. MODCOD 防护：分配的 fmt_id 必须 ∈ 该载波 fmt_group（现有 `getNearestFmtId` 逻辑迁移到载波维度）
- 输出写入 TTP 扩展字段

**D4：ST 侧改造（G4/G5）**
- `DamaAgentRcs2`：converter 按 `phy_carrier_id` 参数化（`map<phy_carrier_id, unique_ptr<UnitConverterFixedSymbolLength>>`，每载波独立 MODCOD 效率）；帧容量/发送 modcod 按当前分配载波取值
- `ReturnSchedulingRcs2::allocateDvbRcsFrame(phy_carrier_id)`：按载波 burst 符号长 × 当前 MODCOD 效率计算 max_size
- `sendBursts`：帧按其构造时的 `phy_carrier_id` 选择发送通道（`data_in_st_multi[phy_carrier_id]`）；**T_DVB_ENCAP_BURST 追加 `phy_carrier_id` 字段**（GW 接收侧可从线上帧直接校验通道归属一致性，无需仅依赖内存字段）

**D5：GW 接收解复用（G6）**
- `SpotUpward::handleFrame` 按到达通道 carrier_id 解出 phy_idx → 帧的线上 phy_carrier_id 交叉校验（不一致→告警+丢帧计数）
- 每载波独立探针：`rx_kbps[phy]`、`rle_err[phy]`、`slots_used[phy]`；RLE 重组上下文保持全局（frag_id 语义跨载波连续，无双载波重组风险——两载波业务流仍是同一 ST 的连续字节流）

**D6：SAT（G8）**
- 透明模式（当前配置）：G1/G2 的通道扩展自动获得逐载波独立转发的**等价仿真**（每载波独立 UDP 通路，传播时延/衰减由各通道独立模拟参数承载）——无需 SAT 侧代码改动（仅通道配置读取的 phy 数量）
- 再生模式：标注为可选后置项（按载波解调/重编码），本轮不设计实施

**D7：模式开关与兼容（红线 8）**
- 全局配置 `return_multicarrier_mode`（默认 false）：false 时所有新代码路径退化为现状（单通道、字节预算 TTP、单 converter）——**已验证的 DAMA/RLE/v5 功能零回归**由该开关+单载波回归测试矩阵保证

### 3.3 表述红线映射

| 红线 | 设计应对 |
|---|---|
| 波形组 ID ≠ 物理载波 ID | 两个独立字段：`emu_tp_t.carrier_id`（组号，v5 语义保留）+ 新 `emu_tp_t.phy_carrier_id`；探针命名区分 `carrier_group_id` vs `phy_carrier_id` |
| 不复用 DvbFrame.carrier_id | 该字段保留 sat_carrier 通道路由语义；返向物理载波标识走 ①线上 `T_DVB_ENCAP_BURST.phy_carrier_id` ②通道编码扩展（G2）③内存帧新增独立 `phy_carrier_id` 成员（DvbFrameTpl 追加，不与既有字段混用） |
| 不只改 TTP/UI | 完整路径改造：调度器（G7）→TTP（G3）→ST 解析/帧构造/通道选择（G4/G5）→SAT 通道（G1/G2）→GW 接收解复用（G6），每环均有验证手段 |
| 完整数据路径追踪 | 测试矩阵 M 系列按五段路径逐环断言（§6） |

---

## 四、两阶段实施方案

### 4.1 阶段 A：静态双载波时频资源分配

**范围**：物理载波对象贯通 + 通道扩展 + TTP 时频字段 + 静态 ST↔载波绑定。**不含**跨载波动态切换。

1. **A1 资源模型落地**：`PhyCarrier` 类 + 从 topology `return_band` 实例化（2 载波：2000kHz wf3-4 → phy 0、5000kHz wf5-12 → phy 1）+ bandplan 中心频率计算（复用 `computeBandplan` 数值）
2. **A2 通道扩展**：G1/G2（四端 `spot_infrastructure` 向量 + 编码兼容 + 端口 55100 段）；单载波模式回归零差异
3. **A3 TTP 扩展**：G3 字段追加（双端对称编译，md5 核验模式沿用 v5 流程）
4. **A4 静态绑定**：ST 登录时 GW 按配置表（`static_carrier_binding`：ST-1→phy0、ST-2→phy1）分配；TTP 携带 phy_carrier_id+时隙字段；`PhyCarrierAllocator` 仅做该载波内时隙排布+冲突检测（无跨载波决策）
5. **A5 ST 参数化**：D4（converter/帧容量/通道选择按绑定载波）
6. **A6 GW 解复用**：D5（通道→phy 校验+每载波探针）
7. **A7 兼容开关**：D7

**A 阶段验收**：双终端在两载波并行满速（ST-1@phy0 2MHz 载波容量内、ST-2@phy1 5MHz 载波容量内），单载波模式全回归零差异，时隙零冲突（bitmap 断言），RLE 6B 修复在两载波下均有效。

### 4.2 阶段 B：动态载波选择与时隙分配

**范围**：跨载波动态决策（在 A 之上，替换静态绑定）。

1. **B1 动态决策器**：每超帧评估全候选载波（需求/C-N→可用 MODCOD/载波剩余符号容量），输出目标载波+时隙需求；**复用 v5 防抖语义**（confirm_sf 连续确认、min_dwell_sf 最小驻留、原因码扩展 7=跨物理载波上调、8=待确认）——v5 的组选择逻辑作为决策前置层保留（组内再选物理载波），或直接升级组→载波直映射（设计评审点，见风险 R5）
2. **B2 时隙级分配**：first-fit 连续时隙 + 终端粘滞（避免每超帧全量重排）；多终端并发时按公平份额拆分
3. **B3 切换执行**：ST 收到新 phy_carrier_id 的 TTP → 下一超帧起在新载波新时隙发送（切换窗口内旧载波时隙释放）；GW 侧 bitmap 同步翻转
4. **B4 防冲突升级**：切换过渡期双 bitmap 窗口检查（避免新旧载波时隙残留冲突）
5. **B5 容量超分配防护**：符号级记账 + 拒绝分配（原因码 9=载波容量耗尽）+ ST 侧 FIFO 丢弃探针归因

**B 阶段验收**：C/N 变化触发载波切换（MODCOD 越界→迁移）、切换零丢包（切换窗口统计）、防抖生效（门限抖动不切换）、并发满载零冲突。

---

## 五、修改文件清单（17 文件，含估算行数）

| # | 文件 | 改动 | 阶段 |
|---|---|---|---|
| 1 | `opensand-core/src/conf/OpenSandModelConf.h` | `spot_infrastructure` 增 data 通道向量；`PhyCarrierConfig` 结构；模式开关声明 | A |
| 2 | `opensand-core/src/conf/OpenSandModelConf.cpp` | `getSpotInfrastructure` 生成多 data 通道（55100 段）；模式开关解析 | A |
| 3 | `opensand-core/src/common/CarrierType.h/.cpp` | 编码扩展+兼容解析（`extractCarrierType` 双语义） | A |
| 4 | `opensand-core/src/dvb/utils/Ttp.h` | `emu_tp_t` 追加 6 字段（packed 尾部）+ `addTimePlan` 签名扩展 | A |
| 5 | `opensand-core/src/dvb/utils/Ttp.cpp` | 序列化/解析（双端对称） | A |
| 6 | `opensand-core/src/dvb/utils/OpenSandFrames.h` | `T_DVB_ENCAP_BURST` 追加 `phy_carrier_id` | A |
| 7 | `opensand-core/src/dvb/utils/DvbFrame.h` | `DvbFrameTpl` 追加 `phy_carrier_id` 成员（独立于 carrier_id） | A |
| 8 | **新增** `opensand-core/src/dvb/dama/PhyCarrier.h/.cpp` | PhyCarrier 对象（载波参数+时隙表+符号记账） | A |
| 9 | **新增** `opensand-core/src/dvb/dama/PhyCarrierAllocator.h/.cpp` | 时隙排布/冲突检测/超分配防护（B 阶段扩展动态决策） | A/B |
| 10 | `opensand-core/src/dvb/core/DvbChannel.cpp` | `initCarrierGroups` 输出 PhyCarrier 实例（与 CarriersGroup 并存，后者语义不变） | A |
| 11 | `opensand-core/src/dvb/dama/DamaCtrlRcs2.cpp/.h` | computeDama 后置调用 Allocator；TTP 写入时频字段；静态绑定表读取 | A/B |
| 12 | `opensand-core/src/dvb/dama/DamaAgentRcs2.cpp/.h` | TTP 新字段解析；converter 按载波参数化；发送 modcod/容量按载波 | A |
| 13 | `opensand-core/src/dvb/dama/ReturnSchedulingRcs2.cpp/.h` | `allocateDvbRcsFrame(phy)`；帧携带 phy_carrier_id | A |
| 14 | `opensand-core/src/dvb/core/BlockDvbTal.cpp/.h` | 多 data 通道持有；`sendBursts` 按 phy 选通道 | A |
| 15 | `opensand-core/src/dvb/core/SpotUpward.cpp/.h` | 接收按通道 phy 解复用+线上字段交叉校验+每载波探针 | A |
| 16 | `opensand-core/src/dvb/core/SpotDownward.cpp` | 配置注册（绑定表/模式开关/防抖参数 B 阶段项） | A/B |
| 17 | `opensand-core/src/dvb/core/BlockDvbNcc.cpp` | onRcvDvbFrame 传递 phy（如需） | A |

**配套**：`ethernet2/*/topology_updated.xml`（无需改——return_band 载波项已存在）；测试平台 `monitor.py`/前端（探针列扩展，非本红线范围但需同步）；XSD 模型文件（若配置开关进 schema，`/usr/local/share/opensand/models/`）。

**不改**：librle（零涉及）、RLE 插件（零涉及——6B 修复成果直接受益）、`DvbFrame.carrier_id` 既有语义、v5 组选择决策核心、SAC/Logon 流程（logon 通道不动）。

---

## 六、测试矩阵（24 用例，五段路径覆盖）

### M0 单载波兼容（红线 8，先行门禁）

| 用例 | 参数 | 断言 |
|---|---|---|
| M0.1 基线回归 | 500K×1447×60s（RLE 修复核心场景） | 0% 丢失、0 RLE 错误、TTP 新字段为缺省值、通道/编码/md5 与修复后现状一致 |
| M0.2 5M 满速 | 5M×60s | 0% 丢失（25898 报） |
| M0.3 v5 动态选择 | T5 门限抖动场景复用 | 组切换原因码/防抖行为与 v5 报告一致（组语义未变） |
| M0.4 ABI/序列化 | TTP/帧结构字节 dump | 双端对称、旧字段偏移零位移 |

### MA 静态双载波（A 阶段）

| 用例 | 场景 | 断言 |
|---|---|---|
| MA.1 通道建立 | 四实体启动 | ST/SAT/GW 各持 2 个 data 通道监听（55100/55101 段实测 `ss -ulnp`），单载波模式仅 1 |
| MA.2 载波绑定 | ST-1→phy0、ST-2→phy1 登录 | TTP 携带正确 phy_carrier_id；ST 发送帧的线上 phy 字段=分配值；GW 接收通道=对应通道 |
| MA.3 双载波并行吞吐 | ST-1 5M + ST-2 5M 并发 60s | 各自独立满速（5MHz 载波容量内），GW 每载波 rx 探针独立计数，总和=两 ST 之和 |
| MA.4 容量墙独立 | ST-2 超 5MHz 载波容量打流 | 仅 phy1 出现容量丢弃（queue_loss 归因到载波），phy0 零影响——**容量墙按物理载波独立** |
| MA.5 时隙冲突检查 | 双终端+高负载，dump GW bitmap | 全程零时隙重叠（bitmap 断言）；符号记账无超分配 |
| MA.6 MODCOD 合法性 | 人为配置越界 wave_form | 分配被拒（原因码/日志），不产生非法 MODCOD 帧 |
| MA.7 RLE 边界双载波 | 500K×1447 双终端各载波 | 6B 修复在两载波下均 0 错误（RLE 层跨载波透明性验证） |
| MA.8 小载波限制 | ST 绑定 2MHz 载波打 5M | 吞吐受 2MHz 载波容量约束（≈现组0 容量墙量级），拒绝超载 |
| MA.9 切换兼容开关 | return_multicarrier_mode=false 复跑 MA.3 | 退化为单通道现状行为 |

### MB 动态载波选择（B 阶段）

| 用例 | 场景 | 断言 |
|---|---|---|
| MB.1 C/N 触发迁移 | ST-2 C/N 恶化至 wf5-12 不可用 | 迁移至 phy0（wf3-4 可用），原因码 7，切换窗口 0 丢包 |
| MB.2 上调 | 低速→高速爬坡 | 高容量载波候选确认 N 超帧后切换（confirm_sf 生效） |
| MB.3 防抖 | C/N 门限抖动 | dwell_sf 内不反复切换（切换次数 ≤ 期望） |
| MB.4 并发公平 | 三终端双载波满载 | 符号份额公平性（偏差 ≤ 阈值），零冲突 |
| MB.5 切换过渡 | 切换瞬间持续打流 | 旧载波时隙释放+新载波占用无重叠（双 bitmap 窗口断言），业务零/可控丢失 |
| MB.6 容量耗尽 | 全载波满载再增需求 | 拒绝分配（原因码 9），ST FIFO 丢弃探针归因正确 |
| MB.7 回落 | C/N 恢复 | 回迁原载波（若更优），全程探针一致性 |

### MX 专项防护

| 用例 | 场景 | 断言 |
|---|---|---|
| MX.1 通道-帧不一致注入 | 构造 phy 字段≠实际通道的帧 | GW 交叉校验拒收+计数（防路由错配） |
| MX.2 截断/欠长帧 | 复用 6B 边界测试思路扩展多载波 | 拒绝，防护不因多载波回退 |
| MX.3 重启恢复 | 多载波模式实体重启 | 绑定/通道/时隙表重建，登录序列正常 |
| MX.4 长稳 | 双载波 30 分钟持续混合负载 | 无内存增长（通道/时隙表泄漏检查）、错误率稳态 |

### 平台支撑

- 探针扩展：`phy_carrier.rx_kbps`、`phy_carrier.slots_used`、`phy_carrier.sym_allocated`、`allocation.phy_carrier_id`、切换原因码 7/8/9——monitor.py 与决策卡同步（作为实施配套，不属生产代码红线内）

---

## 七、风险与缓解

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | TTP/帧结构扩展破坏双端对称（v5 曾验证的模式，但字段更多） | 高 | packed 尾部追加+双端同头文件+md5 核验+M0.4 字节 dump 用例；模式关闭时字段缺省零影响 |
| R2 | carrier_id 编码兼容改写遗漏 %10 调用点 | 高 | 全树 `extractCarrierType/isDataCarrier` 调用点清单化（已定位：BlockSatAsymetricHandler、sat_carrier_channel_set、InterconnectChannel 等），单载波回归全量覆盖 |
| R3 | UDP 通道数增加导致仿真层数据面开销/乱序加剧 | 中 | 每载波独立通道反而降低单通道复用压力；MX.4 长稳用例监控；udp_stack/rmem 参数沿 channel_socket 已有配置 |
| R4 | ST 帧容量按载波参数化引入新边界（burst 符号长×效率换算） | 中 | 沿用 UnitConverterFixedSymbolLength 已验证换算；A 阶段两载波先用相同 burst 符号长（仅 MODCOD 集差异），B 阶段再差异化 |
| R5 | B 阶段决策层级设计二义：v5 组选择与物理载波选择的关系（组内选载波 vs 组→载波直映射） | 中 | A 阶段先实现"组内物理载波"（保持 v5 决策为前置层，改动面最小）；直映射作为 B 阶段评审备选，由 A 阶段实测数据支撑决策 |
| R6 | 多终端时隙分配器复杂度（B 阶段实时性） | 中 | first-fit+粘滞为 O(ST×slots)；超帧周期 26.5ms 内充裕；bitmap 原子性（GW 单线程调度内）无锁 |
| R7 | GW 接收解复用遗漏（跨通道 RLE 上下文混淆） | 低 | RLE context 按 frag_id 全局连续（设计 D5 论证）；MA.7 双载波 RLE 用例直验 |
| R8 | 单载波兼容回归面（既有 DAMA/RLE/v5 成果） | 高 | M0 门禁先行（不通过则不进入 MA）；模式开关 false 全路径短路新代码 |

---

## 八、实施顺序与工作量估算

| 顺序 | 内容 | 估算 |
|---|---|---|
| 1 | M0 门禁基线固化（现状采集，含 TTP 字节 dump 基线） | 0.5 天 |
| 2 | A1-A3 资源模型+通道+TTP（含 M0.4/M0.1 回归） | 2-3 天 |
| 3 | A4-A6 调度后置层+ST 参数化+GW 解复用 | 3-4 天 |
| 4 | MA 测试矩阵执行（9 用例）+修复 | 2 天 |
| 5 | B1-B5 动态决策+切换+防冲突 | 3-4 天 |
| 6 | MB/MX 矩阵执行（11 用例）+报告 | 2 天 |

**总计约 13-16 个工作日**（含测试与回归，不含平台前端探针适配）。

---

## 九、与前三阶段成果的衔接

- **v5 载波组**：语义完整保留（容量池记账），PhyCarrierAllocator 消费其输出作为决策输入（R5 评审点除外）；`emu_tp_t.carrier_id` 字段不动
- **RLE 6B 修复**：数据面完全透明于载波维度（MA.7 直验），无任何交互
- **DAMA 闭环**：RBDC/VBDC/CRA 受理逻辑零改动，Allocator 是其后置消费者
- **GW↔ST 一致性验证方法**（v5 探针对账模式）：直接复用于 phy_carrier_id 对账（探针 `allocation.phy_carrier_id` ↔ `Up_Return_carrier.Received_phy_carrier_id`）

## 十、待用户决策事项

1. 是否批准按本设计进入 A 阶段实施（本轮仅设计，未改任何生产代码）
2. R5 决策层级二义性的 A 阶段默认取向（组内物理载波）是否认可
3. SAT 再生模式是否列入范围（建议后置）
4. 平台前端/monitor 探针适配的排期归属

*报告完。本设计遵循全部四条红线：波形组 ID 与物理载波 ID 分离、不复用 DvbFrame.carrier_id、全路径追踪、不以字段/UI 修改冒充实现。*

> AI生成
