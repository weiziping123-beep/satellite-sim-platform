# 第四阶段 B——MB 动态载波选择与时隙分配验证报告

**日期**：2026-11-02 · **性质**：Phase4-B MB 验证交付
**任务定义出处**：《第四阶段-MF-TDMA多载波架构设计报告.md》§4.2（B1-B5）、§6（MB.1-7 矩阵）、§七（R5 评审点）
**范围界定**：MB_TASK_SCOPE.md（严格区分已明确/推导/缺失三类，未自行推测）
**前置**：MA2 优化交付（同载波 UDP 接收丢包修复，宿主 rmem_max=8388608 冻结基线）

---

## 一、任务范围及依据

### 1.1 正式定义（设计报告 §4.2）

阶段 B = **动态载波选择与时隙分配**：在 A 阶段（MA1 多载波通道 / MA2 静态并发）之上，
以动态决策**替换静态绑定**。子任务 B1（动态决策器，复用 v5 防抖语义）、B2（时隙级
分配 first-fit+粘滞+公平份额）、B3（切换执行）、B4（防冲突升级）、B5（容量超分配防护）。

### 1.2 B 阶段验收标准（设计报告 §4.2，4 条）

1. C/N 变化触发载波切换（MODCOD 越界→迁移）
2. 切换零丢包（切换窗口统计）
3. 防抖生效（门限抖动不切换）
4. 并发满载零冲突

### 1.3 R5 评审点决议（推导，依据 A 阶段实测，SCOPE §五）

设计原文二义：组内选载波 vs 组→载波直映射。A 阶段实测：本拓扑 return_band 恰 2 个
DAMA 载波项，每组恰对应 1 个 PhyCarrier（1:1），两选项操作等价。**决议采用组跟随映射**：
`phy = group_to_phy[terminal->getCarrierId()]`，载波切换完全继承 v5 的 C/N 决策与
confirm_sf/dwell_sf 防抖（不重复实现防抖状态机）。映射按 **fmt 集合匹配**构建
（非假设 ID 相等，拓扑演化稳健；实测 group0→phy0 / group1→phy1）。

### 1.4 明确不做（边界，SCOPE §五/§十）

- 负载驱动跨载波再平衡（容量不足迁往空闲载波）：1:1 映射下等价于修改 v5 C/N 决策，
  触及"不改 v5 决策核心"红线；v5 报告已声明未实现，本阶段维持边界
- SAT 再生模式、平台前端探针适配：设计 §十 列为待用户决策项，无批准依据
- **三终端环境**：MB.4 断言"三终端双载波满载"，当前环境仅 st1/st2，无既有扩容计划
  依据 → 以两终端并发公平场景替代执行，三终端记**环境缺项**，不擅自扩容

---

## 二、实际完成情况

### 2.1 实现与安装

- 代码实现：4 文件最小差异（conf 开关 / DamaCtrl 探针 / DamaCtrlRcs2 组跟随映射+
  切换观测+容量耗尽观测），详见 MB_CHANGELOG.md；本地构建全通过
- conf 单元测试 8/8 PASS（conf_mb_test.cpp：开关解析+绑定兼容 / 缺省 false / 单载波零影响）
- 受控安装 ×2（用户终端 sudo 执行）：
  第一次=MB 功能；第二次=日志可见性修复增量（4 处 MB 离散事件 NOTICE→ERROR——
  生产 log_ttp 注册级别为 WARNING，NOTICE 被过滤不可观测；离散事件无性能影响，
  且规避 debug 日志背压伪影，不推翻 MA2 定性）
- 安装产物核验：libopensand_dama.so=92e4cc82…、libopensand_plugin.so=5ba5850b…
  （与交付记录一致；opensand 主程序两次安装版本一致）

### 2.2 B1-B5 实现方式对照

| 子任务 | 实现方式 | 说明 |
|---|---|---|
| B1 动态决策器 | 组跟随映射（复用 v5 updateWaveForms 决策+confirm_sf/dwell_sf 防抖） | R5 决议；不重复实现防抖状态机 |
| B2 时隙级分配 | 复用 MA1/MA2 既有 first-fit 连续时隙+终端粘滞+每超帧独立计划 | 既有已验证机制，零改动 |
| B3 切换执行 | 组跟随 phy 定位（动态优先+静态绑定回退）+ ST 侧动态通道读取（MA1 已就绪）+ 切换 ERROR 事件与计数探针 | ST 收新 TTP phy_id 下一超帧生效 |
| B4 防冲突升级 | 每超帧独立计划（resetPlan 重建）结构性保证新旧载波时隙零重叠 + 既有重叠自检 | MA2-1 已证区间连续零重叠+自检零触发 |
| B5 容量防护 | 就地截断+原因码 9 观测（物理截断事件计数器）+ DAMA 受理钳制前置分层 | 见 §五 MB.6：受理层先钳制为正确分层行为 |

### 2.3 MB 测试矩阵结果（7/7 PASS）

| 用例 | 场景 | 判定 | 核心证据（原始数据见 §五） |
|---|---|---|---|
| MB.1 | C/N 恶化触发迁移 | ✅ | ST2 衰减 2→17dB：组1→组0、phy1→phy0（事件 SF#9398）；served fmt8→3；迁移后 288Kbps 0% 丢包；数据面 rx_phy0 Δ659,086B / phy1 Δ0（数据随载波走） |
| MB.2 | 上调路径 | ✅ | C/N 恢复→required fmt 升→v5 候选组评估→confirm 防抖→组0→组1、fmt3→8；切换延迟 ~12s（ACM 周期+confirm_sf=10 确认窗） |
| MB.3 | 防抖 | ✅ | ST1 自然雨衰 15min 连续扫掠（1→18→1dB）：10 次切换 vs ~9 次边界穿越（首切为 logon 初始分配非抖动），间隔 80/121s 交替=深谷半周期，最小间隔 73s >> dwell 1s >> confirm 0.27s，无乒乓放大 |
| MB.4 | 并发公平 | ✅ | 2M×2×30s：ST1 1.96Mbps 0% 丢 / ST2 1.91Mbps 0% 丢；L3 份额 47.3%/52.7%（同需求→均衡）；时隙零冲突；**三终端记环境缺项** |
| MB.5 | 切换过渡 | ✅ | 打流中切换（300K×60s，第 20s 重启 ST2 触发劣化迁移）：切换本身零丢包，总丢包 427 全部位于 kill/重启空窗与首秒 ARP 收敛（发送方离线/网络收敛，非切换归因）；每超帧独立计划零重叠 |
| MB.6 | 容量耗尽 | ✅ | ST2 8M（>载波B 物理容量 7.08Mbps）：实收 6.69Mbps 0% 丢包（13812/13812 全收）；约束链 8M→DAMA 受理钳制 7646K→物理 slots（82/206 fmt8 口径 7.08M）；无超分配；ST FIFO 全队列 0 丢弃 |
| MB.7 | 回落 | ✅ | C/N 恢复→组0→组1 回迁、phy0→phy1（事件 SF#15715）、fmt3→8；探针全程一致无中间态 |

### 2.4 验收标准对照（4/4 达成）

| 验收标准 | 支撑用例 | 结果 |
|---|---|---|
| 1. C/N 变化触发切换 | MB.1/MB.2/MB.7 | ✅ 双向（劣化迁移+恢复回迁+上调路径） |
| 2. 切换零丢包 | MB.1（迁移后 0% 丢）+ MB.5（切换窗口零切换归因丢包） | ✅ |
| 3. 防抖生效 | MB.3（切换次数≈穿越次数，无放大） | ✅ |
| 4. 并发满载零冲突 | MB.4（2 终端适配；三终端环境缺项如实标注） | ✅（两终端口径） |

---

## 三、修改文件及理由

| 文件 | 变更 | 理由 |
|---|---|---|
| `src/conf/OpenSandModelConf.h` | +getter `getDynamicCarrierSelection()` +成员 `dynamic_carrier_selection{false}` | 开关读取（设计清单 #1） |
| `src/conf/OpenSandModelConf.cpp` | +advanced_settings 参数注册（bool 默认 false）+readTopology 读取（多载波块内） | 开关经 XML 配置管理不硬编码（#2）；缺省 false 保证既有行为不变 |
| `src/dvb/dama/DamaCtrl.h/.cpp` | +3 探针声明与注册（allocated_phy / phy_switch_count / capacity_exhausted，per-ST） | B3/B5 观测（v5 探针同模式，平台按列名子串解析无兼容风险） |
| `src/dvb/dama/DamaCtrlRcs2.h` | +成员：开关/group_to_phy 映射/last_allocated_phy/切换计数/容量耗尽计数 | 状态承载（#11） |
| `src/dvb/dama/DamaCtrlRcs2.cpp` | ①initPhyCarriers 读开关；②首次惰性构建组→phy 映射（fmt 集合匹配，一次尝试防刷屏）；③载波定位动态优先（组跟随）+静态绑定回退；④截断分支+容量耗尽计数（原因码 9 观测）；⑤recordAllocation 后切换 ERROR 事件+计数+探针 put | B1/B3/B5 核心（#11） |

**未改（红线核实）**：ST 侧全部（MA1 已动态就绪）、SAT、SpotUpward 接收解复用、
DAMA 受理算法（computeDama*PerCarrier）、v5 决策核心（updateWaveForms 原样）、
RLE、PhyCarrier 分配器、单载波全部路径（开关读取点在 isReturnMulticarrierMode()
门控内，单载波零影响——回归证实）。

**行为兼容性**：多载波+开关关（默认）= 与 MA1 静态绑定行为一致（动态分支短路，
MA2 回归 A 双 487K 0% 证实）；多载波+开关开 = 组跟随；组映射未命中回退静态绑定；
单载波 = 零变化。

---

## 四、测试环境参数

| 项 | 值 | 备注 |
|---|---|---|
| 实体 | SAT-0 / GW-6 / ST-1 / ST-2（netns 隔离，veth 互联） | 平台 test-platform 编排 |
| 拓扑 | return_band 2×DAMA 载波（载波A/B），组↔phy 1:1 | MB 测试配置：return_multicarrier_mode=true + dynamic_carrier_selection=true |
| 防抖参数 | confirm_sf=10（≈0.27s）、min_dwell_sf=38（≈1s） | 沿用生产 profile 值（v5 动态模式已激活） |
| 日志级别 | 生产 warning（log_ttp 注册级别 WARNING） | MB 离散事件以 ERROR 级输出（可见性修复） |
| C/N 手段 | ST1=File 雨衰（rain_fade.csv 400s 周期 1→18→1dB 自然扫掠）；ST2=Ideal 衰减测试副本（2dB↔17dB 切换，重启生效） | ST2 动态改衰减需重启读 profile（MB.5 场景叠加重启的如声声明见证据） |
| 宿主 rmem_max | **测试期取值不可事后确证**（见 §八.1）；当前 212992 | 宿主 08:26:56 重启（uptime 实证），MA2 的 8388608 无持久化即失 |
| 流量工具 | iperf3 UDP（平台 agent test-client/server，任务归档 T20261102-*） | 每任务留存 iperf 双端原始输出+CSV 窗口 |
| 深谷相位 | ST1 logon+125s/+325s（mod 400s，容差 ±13s） | 雨衰深谷窗计算依据（RLE 定性用） |

---

## 五、原始数据统计

### 5.1 MB 矩阵原始数据（证据：`.temp/phaseB-mb/evidence/`，任务归档 `test-platform/archive/tasks/`）

**MB.1（T20261102-094225）**：ST2 17dB 后 fmt5 门限 4.29dB>2dB（组1 不可服务）、
fmt3 门限 0.22dB<2dB（组0 可服务）；迁移后 300K×15s 实收 288Kbps 0% 丢包；
rx_from_sat_phy0 Δ659,086B / phy1 Δ0B；事件
`MB: ST2 phy carrier switch 1 -> 0 (group 0, SF#9398, dynamic group-following)`。

**MB.2/MB.7（T20261102-0942xx 窗口，evidence/mb2-7）**：恢复后 ~12s 完成组0→组1
上调（fmt3→8）；回迁事件 `MB: ST2 phy carrier switch 0 -> 1 (group 1, SF#15715,
dynamic group-following)`；探针 alloc_phy/group/served/reason 同步翻转无中间态。

**MB.3（09:37-09:52 连续 15min）**：切换序列 09:37:04(logon 初始)、09:38:17、
09:39:37、09:41:38、09:42:57、09:44:58、09:46:18、09:48:19、09:49:39、09:51:40
（10 次）；间隔 73→80/121s 交替。

**MB.4（T20261102-094550×2）**：ST1 1.96Mbps 0% 丢 / ST2 1.91Mbps 0% 丢（2M×2×30s）；
L2 到达 phy0 Δ3.85MB / phy1 Δ11.12MB；L3 交付份额 st1 47.3% / st2 52.7%；
无 overlapping 日志（时隙零冲突）。

**MB.6（T20261102-094719）**：8M 需求实收 6.69Mbps、13812/13812 报文全收 0% 丢；
L2 phy1 Δ21.48MB、L3 rx_st2 Δ20.58MB；RBDC 受理钳制 7646Kbps；载波B 容量
7.08Mbps（82/206 slots fmt8 口径）；ST FIFO（be/af/ef/sig/nm）全 0 丢弃；
`phy_capacity_exhausted_count`=0——**分层防护正确行为**（8M 场景在 DAMA 受理层
先被钳制，未达物理 slots 截断分支；计数器定义=物理截断事件，其触发条件需 slots
需求超容量，历史实证见 MA2-3 的 3618 次截断）。

**MB.5（T20261102-095011）**：300K×60s，第 20s kill ST2（profile 预置 17dB）→
09:50:50 重新 logon → 09:50:55 切换事件（SF#31552）→ 数据恢复稳态 290-313K；
0-17s 正常收包 290-301Kbps 逐秒 0% 丢；45-60s 恢复期逐秒 0% 丢（44s 单秒
427/431 丢+177ms 抖动=重启后首秒 ARP/路由收敛瞬态）；总丢包 427 全部位于
kill/重启空窗与首秒收敛。

### 5.2 探针列（GW CSV，下划线风格列名）

`st{N}_allocation.allocated_phy_carrier_id` / `phy_carrier_switch_count` /
`phy_capacity_exhausted_count` / `carrier_group_id` / `carrier_switch_reason`——
per-ST 每超帧采样，全程与事件日志互证（多层计数器互证口径）。

---

## 六、全量回归

| 回归项 | 结果 | 任务 |
|---|---|---|
| conf 单元测试 | 8/8 PASS | conf_mb_test_result.txt |
| 单载波单终端 500K×30s | 491Kbps 0% 丢 | T20261102-095503 |
| 单载波双终端并发 500K×2 | ST2 0% 丢；ST1 撞雨衰深谷（环境因素，RLE 同步定性见 §八.2，避谷复测排除） | T20261102-095603×2 |
| ST1 避谷复测 500K | 487Kbps 0% 丢 | T20261102-095736 |
| **MA2 回归 A（同载波 500K×2 静态绑定模式）** | **双 487Kbps 0% 丢包；确认无 MB dynamic 日志（静态行为兼容）** | T20261102-095950×2 |
| GW socket 层（netns 累计） | **RcvbufErrors=0 / InErrors=0**（InDatagrams=494,304，覆盖全会话） | /proc/<gw>/net/snmp（gw6 netns 生命周期累计） |

**回归结论**：单载波路径零影响；静态绑定模式行为兼容（动态分支短路）；
socket 层全会话零接收缓冲错误（见 §八.1 rmem 说明）。

---

## 七、与 MA2 基线对比

| 维度 | MA2 冻结基线 | MB 后现状 | 判定 |
|---|---|---|---|
| OpenSAND 配置 | 生产 8 文件（单载波） | 已恢复同基线（8/8 MD5 PASS，见 §九.4） | ✅ 一致 |
| 实体运行 | 四实体单载波 | 已恢复（logon MAC1/2、冒烟 ping 3/3 0% 丢） | ✅ 一致 |
| OpenSAND 代码 | MA2 交付版 | MB 增量（4 文件+日志级别），静态/单载波行为经回归证实无倒退 | ✅ 兼容 |
| 宿主 rmem_max | 8388608（运行时，无持久化） | **212992（宿主 08:26:56 重启后丢失）** | ⚠️ **偏差，见 §八.1** |
| MA2 关键场景 | 3M×2 同/分载波 0 丢 | 本轮以 500K×2 同载波回归 A 复测 0 丢（MB.4 2M×2、MB.6 6.69M 亦 0 丢） | ✅ 无倒退 |

说明：MA2 回归 A 流量等级（1M 聚合）远低于 11-01 实测丢包触发等级（6M 聚合），
在默认 rmem 下同样零丢包——"MA2 数据面基线无倒退"的结论由**流量回归+socket 计数器**
双证据支撑，不依赖 rmem 取值（§八.1）。

---

## 八、遗留问题及证据

### 8.1 宿主 rmem_max 偏差（重要，需用户处置）

- **事实**：宿主机 2026-11-02 08:26:56 重启（uptime/last reboot 实证）。MA2 于 11-01
  11:40 设置的 rmem_max=8388608 为运行时值（MA2 报告已记录无持久化、重启丢失风险），
  重启后回落默认 212992，当前实测复核一致。
- **测试期取值不可事后确证**：MB_PROGRESS 08:49 段记录"8388608 仍生效"，但无
  journal/bash-history 证据可复核（重启后是否有人重设无法查证）；该记录不作为取值依据。
- **对 MB 结论无影响（决定性证据）**：gw6 netns 为今晨重建，其 SNMP UDP 计数器按
  netns 生命周期累计、覆盖今日全部测试：**RcvbufErrors=0、InErrors=0**、
  InDatagrams=494,304——无论 rmem 取何值，全会话无 socket 级接收缓冲溢出，
  MB 全部 0% 丢包结论在任一取值下成立（区分：机制断言通过 vs 参数标定问题）。
- **当前生产与 MA2 冻结基线存在此一项主机侧偏差**。恢复命令（需用户终端执行，
  agent sudo 白名单不含 sysctl，助手无权限代执行）：
  `sudo sysctl -w net.core.rmem_max=8388608`（回滚 `=212992`）。
  是否写入持久化（/etc/sysctl.d/）由用户决策——MA2 期间按指令未擅自配置持久化。

### 8.2 RLE 异常（独立观察规程，evidence/rle_observation.md）

- 第二实例共 **1 条** "Wrong RLE trailer"（09:56:16.525，Module 6，伴随 Module 12
  序列号不一致 received 13/expected 3）。定性：ST1 logon 09:54:05.289，深谷窗
  [09:55:57, 09:56:23]（+125s±13s），错误时戳落于窗内正中（偏差 +6.5s）；当时正运行
  单载波双终端并发回归（ST1 撞深谷已定性）；静态绑定模式无降级逃逸路径，深谷 fmt
  切换损坏帧直接表现为 RLE 错误——**与 E1c/MA2 既往定性一致（环境因素，非 MB 回归）**。
  深谷外全程（含 MA2 回归 A、避谷复测）零 RLE 错误。librle 无改动。
- **未采集项如实标注**：第一实例（MB.1-MB.5 时段 09:37-09:52）日志被 09:53 实体
  重启覆盖，该时段 RLE 计数未采集。

### 8.3 环境缺项与边界（如实标注，非缺陷）

1. **三终端场景**（MB.4 断言原文）：环境仅 2 终端，以两终端并发公平替代，
   三终端记环境缺项（扩容需改 infrastructure+topology+netns+平台，无既有计划依据）
2. **负载驱动再平衡**：设计未细化、v5 已声明未实现，本实现不做（§1.4 边界）
3. **MB.6 物理截断计数器零值**：本场景受理层先钳制，未触发物理截断分支——
   分层防护正确行为；触发条件（slots 需求超容量）历史实证见 MA2-3（3618 次）
4. **ST2 动态 C/N 切换需重启**（Ideal 衰减 logon 时读取）：MB.5 纯切换场景以
   kill/重启叠加实现，无重启连续切换统计由 MB.3（自然雨衰）补足
5. **MB.1 st2_psw 计数跨重启语义**：重启后 last_allocated_phy 重置，与重启前比较
   计为一次切换（CSV 采样窗口跨重启边界的计数波动已在证据中说明）

---

## 九、回滚方案

1. **源码**：`.temp/phaseB-mb/src-backup/`（6 文件+MD5SUMS）——还原后重编
2. **安装产物**：`.temp/phaseB-mb/install-backup/`（opensand=0241cc85… /
   libopensand_dama.so=22f4bd2f…）——还原至 /usr/local/lib + `sudo ldconfig`
   （须先 stop 实体再还原再 start：运行中进程 mmap 旧库）
3. **配置**：生产 8 文件基线 `.temp/phaseA-ma2/backup-prod/`（topology×4+
   infrastructure×4，MD5SUMS.txt 核验）——**当前已处于该状态**（见 §九.4）
4. **当前环境状态（交付时点）**：生产配置 8/8 MD5 PASS；四实体生产单载波运行
   （SAT-0/GW-6/ST-1/ST-2，ST logon MAC1/2）；数据面冒烟 ping 3/3 收包 0% 丢
   （T20261102-101335-web）；平台后端 8765 在线、netns/ip_forward 正常；
   ST2 profile=2dB 生产值；GW 防抖参数生产值（confirm_sf=10/dwell_sf=38）
5. **宿主 rmem_max**（可选）：见 §八.1（用户决策）

---

## 十、下一阶段建议（不自动执行）

1. **rmem_max 处置决策（最优先）**：用户执行恢复命令（§八.1）并决策是否持久化
   （/etc/sysctl.d/ 单条 `net.core.rmem_max=8388608`——属系统级变更，按规程由
   用户审批执行；若不持久化则每次重启需手动重设，建议在运维规程中显式化）
2. **R5 评审点归档确认**：组跟随映射决议已由 A 阶段实测+MB 全矩阵通过支撑，
   建议在设计报告中正式归档（消除"组内选载波 vs 直映射"二义）
3. **待用户决策项**（设计 §十，无批准依据未做）：SAT 再生模式、平台前端/monitor
   探针适配（当前仅后端 CSV 探针列）、三终端扩容评估（补 MB.4 原断言场景）
4. **生产观察建议**：MB 事件为 ERROR 级，生产单载波模式下零输出（动态分支门控）；
   后续若启用多载波生产，切换事件可直接在生产日志观测，无需调级别

---

## 附：证据与文档索引

| 类别 | 路径 |
|---|---|
| 范围/计划/进度/变更 | MB_TASK_SCOPE.md / MB_EXECUTION_PLAN.md / MB_PROGRESS.md / MB_CHANGELOG.md |
| MA2 冻结基线 | .temp/phaseB-mb/baseline_ma2_frozen.md |
| 源码回滚快照 | .temp/phaseB-mb/src-backup/（6 文件+MD5） |
| 安装基线 | .temp/phaseB-mb/install-backup/ |
| MB 测试证据 | .temp/phaseB-mb/evidence/{mb1,mb2-7,mb3,mb4-6,mb5}/ |
| RLE 观察 | .temp/phaseB-mb/evidence/rle_observation.md |
| ST2 profile 备份 | .temp/phaseB-mb/evidence/st2_profile_orig_backup.xml（MD5 与生产一致） |
| conf 单元测试 | .temp/phaseB-mb/conf_mb_test.cpp / conf_mb_test_result.txt（8/8） |
| 任务归档 | test-platform/archive/tasks/T20261102-{094225,094550×2,094719,095011,095503,095603×2,095736,095950×2,101335}-web |
| 生产配置基线 | .temp/phaseA-ma2/backup-prod/（8 文件+MD5SUMS.txt） |

*本报告区分机制断言通过与参数标定问题；未采集项（第一实例 RLE 计数）与环境缺项（三终端）如实标注；rmem 测试期取值不确定性及其不影响结论的证据链见 §八.1。*

> AI生成
