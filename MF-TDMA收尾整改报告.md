# MF-TDMA 收尾整改报告

**日期**：2026-11-02 · **性质**：收尾整改（网管 V2 前置准备）——非重新开发
**依据**：《MF-TDMA最终验收与遗留问题清单.md》（2026-11-02 审计）+ 本轮整改指令（五阶段）
**执行区间**：16:00–18:26 · **执行模式**：分阶段实施，每步编译/测试通过后继续

---

## 〇、执行总览

| 阶段 | 内容 | 结果 |
|---|---|---|
| 一 | SAMPLE_SUM 探针语义错配修复（审计 A3） | ✅ 修复+18/18 单测+在线验证 |
| 二 | ST-2 启动异常（审计 C2/D 环境项） | ✅ 已修复并验证（配置由用户 15:21 完成，本报告补充定位与重启验证） |
| 三 | A4 多载波静态绑定回归补做 | ✅ 六类证据闭环（双 491K 0% 丢） |
| 四 | P2/P3 资源计算专项分析 | ✅ 完成（只读，零算法改动，专项文档交付） |
| 五 | 环境恢复与交付 | ✅ 生产单载波恢复 8/8 MD5 + 双 logon + 双 ping 0% |

---

## 一、阶段一：探针语义修复（审计 A3）✅

### 1.1 缺陷机理（定位结论）

- **put/采样/累计/CSV 输出链**：`Probe::put()`（SAMPLE_SUM）周期内累加 → 统计周期末
  `getData()` 输出 accumulator 并 reset → CSV 一行
- **6/12/18/24 成因**：MB 代码每超帧 put **会话累计值 N**，每统计周期含 3-4 个超帧
  → CSV 行值 = k×N（k=周期内超帧数，3-4 随周期对齐波动）→ 输出随"累计值×超帧数"
  双重波动（实测重放复现：累计 2×3 超=6、4×3=12、6×4=24）
- **消费端需要的语义**：既有 v5 `carrier_switch_count`（平台已消费，monitor.py:464
  文档化"统计周期内切换次数"、:1072 窗口值=行求和）——即 **put 每超帧事件增量（0/1）**
- **消费者检查**：MB 两列（`phy_carrier_switch_count`/`phy_capacity_exhausted_count`）
  在平台前后端**零注册**（网管 V2 预备列）——修改不破坏任何现有消费者；修复后语义
  与 v5 同族探针一致

### 1.2 修复内容（最小改动，3 文件 6 触点，全部在 MB 新增代码范围内）

| 文件 | 改动 |
|---|---|
| `DamaCtrlRcs2.cpp` | ① 循环体加 `switched_this_sf/exhausted_this_sf` 增量标志；② 截断分支改置标志（原 `capacity_exhausted_counts[...]++`）；③ 切换分支改置标志（原 `phy_switch_counts[...]++`）；④ put 处改 `put(标志?1:0)`（原 put 累计值） |
| `DamaCtrlRcs2.h` | 删除失去用途的会话累计 map 成员（phy_switch_counts/capacity_exhausted_counts） |
| `DamaCtrl.cpp` | 注册处注释同步（unit 保持空串与 v5 一致，列头不变） |

**修复后语义**：CSV 行值 = 统计周期内事件次数（0/1/2…，可加）；会话累计 = 消费端对
窗口行求和；`allocated_phy_carrier_id` 保持 SAMPLE_LAST 状态语义不变。三种语义
（时间/累计/增量）明确分离，累计值不可能再被误当增量。

### 1.3 自动化测试（18/18 PASS，`.temp/phase-c/probe_semantics_test.cpp`）

直链真实 opensand-output Probe 引擎（非桩），模拟生产调用模式（4 超帧/统计周期）：
- **T1 连续采样**：周期输出=周期内事件次数（含 3/4 超帧不对齐周期）✅
- **T2 无新增事件**：全 put(0) 周期输出 "0"（与未采集空串明确区分——未采集不写成 0）✅
- **T3 多终端同时事件**：st1/st2 独立探针互不串扰（2/1 各自输出）✅
- **T4 计数器清零/实体重启**：会话累计归零后增量从 0 重启，无跳变、无负值 ✅
- **T5 回归对照**：重放修复前模式复现 6/12/24 波动（测试可捕获原缺陷的反向保证）✅
- **T6 capacity_exhausted 同语义** ✅

### 1.4 安装与在线验证

- 用户终端 sudo 安装（18:14 前四实体停止后）：dama 库 `92e4cc82 → bdcd1965`（仅此一库）
- **在线验证**（A4 回归窗口，多载波实例）：`phy_carrier_switch_count` 全窗口恒
  **('0','0')**（静态模式零切换的正确周期计数）——不再出现波动值；`capacity_exhausted`
  恒 0。单载波生产模式（149 列实例）该两列不 put（多载波分支未运行），列值为空=
  未采集，符合语义

---

## 二、阶段二：ST-2 启动异常 ✅

### 2.1 根因与调用路径（定位结论）

- **配置差异**：与 10-31 生产基线唯一差异行 = `st_assignment` 中 ST-2
  `<group>Standard→Premium</group>`（11:23 变更，四实体 topology 同时重写）
- **类别-载波关系**：return_band 两个 DAMA 载波（2MHz wf3-4 / 5MHz wf5-12）均为
  Standard 类别；**Premium 类别返向零 DAMA 载波**（forward_band 的 Premium 4MHz 为
  前向 ACM，与返向无关）
- **SIGSEGV 调用路径**：`BlockDvbTal::initDama()` 查 Premium 类别 → 返向无 DAMA 载波
  → 删除 DAMA FIFO（WARNING :674，含上游"fix 8.2.0 UB"注释区）→ `onInit():352`
  "unable to instanciate DAMA or Slotted Aloha or SCPC" 返回 false →
  `BlockManager::reportError(critical)` → `kill(getpid(), SIGTERM)` → 停止/清理路径中
  发生 SIGSEGV（agent 侧 `CalledProcessError: died with Signals.SIGSEGV: 11`）
- **精确崩溃行未铁证**（生产未开 core dump，无权限 netns 内 gdb）——如实标注；
  崩溃在清理路径而非业务路径，根因为配置矛盾，配置修复即消除触发条件
- **附带发现**：`opensand.cpp:main()` 的 `entity->run()` 失败分支缺 return（UB，
  上游既有缺陷，记录不修改）

### 2.2 修复与验证（未屏蔽异常、未跳过检查）

- **修复方式**：最小配置修复——ST-2 组恢复 `Standard`（**由用户 15:21 自行完成**，
  topology 与 10-31 基线 diff 为空；与整改指令"优先最小配置修复"一致）
- 修复前 Premium 状态特征已记录（审计轮 MD5 cde789ab + 差异行），修复后快照
  `.temp/phase-c/config-prod-current/`（b59ab510）
- **重启验证**（18:14，安装探针库后同批）：SAT→GW→ST1→ST2 顺序启动；
  **ST-1 logon MAC1（18:14:58）/ ST-2 logon MAC2（18:15:01）**；双终端 ping GW
  各 3/3 收包 0% 丢包（RTT 516-1063ms GEO 正常时延）
- 附带确认：终端类别归属在 **logon 注册时确定**（非启动固化）——15:22 ST-2 在
  11:35 旧 GW 实例下亦被正确归入 Standard 组 1 并获分配（`carrier_group_id=1`），
  无内存态/磁盘态不一致问题

---

## 三、阶段三：A4 多载波静态绑定回归 ✅（与动态测试分开记录）

**配置**：生产基线 + 仅 2 行注入（`return_multicarrier_mode=true` +
`static_carrier_binding="1:0,2:1"`；dynamic_carrier_selection 缺省 false）；
**完整重启**（18:14 实例停止 → 18:17 新实例，未复用旧进程）；多载波激活以
CSV 列集判据确认（**151 列**，对照单载波 149 列）。

**六类证据**（任务 T20261102-182105/182107-web，500K×30s×2 并发）：

| 证据 | 数据 | 判定 |
|---|---|---|
| GW allocated_phy | ST1 恒 0（540 样本）/ ST2 恒 1（509 样本），零翻转 | ✅ |
| TTP 物理载波（ST received_phy） | ST1 恒 0 / ST2 恒 1（各 850 样本），与 GW 逐样本一致 | ✅ |
| ST 实际发送通道 | socket 直读因 root 权限未采集（如实标注）；由 GW 通道字节差分反证（SAT 透明转发为通道级） | ✅（反证） |
| GW 按载波接收增量 | rx_phy0 Δ2,097,305B（ST1）/ rx_phy1 Δ2,016,129B（ST2）；L3 rx_st1/st2 各 Δ1,931KB | ✅ 解复用正确 |
| iperf | 双 491 Kbps、**0% 丢包**（0/1295×2） | ✅ |
| 切换计数（修复后探针） | 全窗口恒 ('0','0')——周期计数语义正确 | ✅ |

**结论**：ST-1 全程载波 A、ST-2 全程载波 B，静态绑定路径在探针修复版代码上线级
验证通过——审计 A4（MB 报告"MA2 回归 A"实际运行单载波）的覆盖缺口正式补齐。
窗口已避 ST1 雨衰深谷（18:20:11-37 / 18:23:36-24:02）。

---

## 四、阶段四：P2/P3 专项分析 ✅（只读，零算法改动）

完整分析见 `.temp/phase-c/P2_P3_analysis.md`，要点：

### P2（kb/slots 换算口径）

- **换算链**（实测参数闭环：burst_length_sym=**536**、QPSK e_mod=**2**、fmt8 e_total=**1.587**、
  帧容量 536×2/8=**134B** 与设计报告吻合）：
  GW `sym=kb×1000/e_mod, slots=ceil(sym/536)`（DamaCtrlRcs2.cpp:526-548）；ST
  `burst_length_b=536×e_mod`（DamaAgentRcs2:135/327）；Legacy 组记账同 e_mod 口径
- **影响分层**：TTP 时隙分配**功能正确**（GW/ST 同口径自洽，全场景 0% 丢包实证）；
  业务速率统计/容量墙口径**失真**（调制口径高估承载 26%：1072 vs 850.6 bit/slot；
  容量墙三口径并存 8.33/6.59/7.08 Mbps）
- **建议公式**：统一 `getSpectralEfficiency()`（e_total）——触及 ST 帧容量（134B→106B）
  与 20+ 换算点，**须独立小阶段+全回归（含 RLE 6B 边界 1447B 网格），单独批准后实施**

### P3（remaining 负值）

- **生命周期**：每超帧重置（computeInitCapacity）→ CRA 全额受理扣减（不查池）→
  RBDC fair_share 钳制扣减 → VBDC；统计量（sym）与池（packets）同序列扣、无下界钳制
- **负值双重成因**：①多终端 CRA 之和超组池；②受理 kbps 口径（removeFec）与池
  packets 口径换算不对齐的系统性超扣（MB.6：受理 7646kbps≈189 packets/frame > 组池
  103 packets/frame；精确逐超帧链受生产日志级别限制未闭合，如实标注）
- **实际影响**：负值=记账层如实呈现的受理超池事实；**未造成物理超分配**（多载波
  slots 截断兜底——MB.6 iperf 13812/13812 全收；单载波 ST 队列排队）；但**负池使
  fair_share 钳制失效**（请求/负池=负 → 强制置 1.0 → RBDC 不受限，算法层既有行为）
- **修复方案分级**（禁止 max(0,x) 隐藏——已遵守）：B 观测增强（超配计数探针，V2
  前置可做）/ C 口径统一（随 P2 专项）/ A CRA 受理池钳制（**触及受理算法红线，
  须单独批准**）。本轮零改动

---

## 五、阶段五：环境恢复与核验 ✅

| 检查项 | 结果 |
|---|---|
| 生产配置恢复 | 4×topology 还原，**8/8 MD5 PASS**（vs 10-31 基线），多载波残留清零 |
| 实体运行 | SAT/GW/ST1/ST2 生产单载波（18:24 实例，CSV 149 列确认模式） |
| logon | ST-1 MAC1 18:24:42 / ST-2 MAC2 18:24:45 |
| 连通性 | 双终端 ping GW 各 3/3、0% 丢包（T20261102-182516/182526-web） |
| 已装库 | libopensand_dama=**bdcd1965**（探针修复版）；conf/plugin 未变 |
| rmem_max | 212992（只读记录，**未动 sysctl**——遵守限制；多载波 ≥6M 聚合场景需用户决策恢复 8388608） |
| 本轮操作留痕 | 实体重启 4 轮（安装/验证/A4 测试/生产恢复）；配置变更 2 轮（部署临时/还原），均有备份+MD5 |

---

## 六、修改文件、配置差异与回滚方法

### 6.1 源码修改（3 文件，全部 MB 新增代码范围内，未触碰 DAMA 受理/v5 决策/RLE/ST 侧任何既有逻辑）

| 文件 | 变更 | 修改后快照 |
|---|---|---|
| dvb/dama/DamaCtrlRcs2.cpp | put 增量化（4 处 fix 2026-11-02 标记） | .temp/phase-c/src-modified/ |
| dvb/dama/DamaCtrlRcs2.h | 删除累计 map 成员（1 处标记） | 同上（MD5SUMS.txt） |
| dvb/dama/DamaCtrl.cpp | 注释同步（1 处标记，无行为变化） | 同上 |

### 6.2 安装产物变更

- `/usr/local/lib/libopensand_dama.so.0.0.0`：92e4cc82 → **bdcd1965**（唯一变更库）

### 6.3 配置变更（全部可恢复）

| 变更 | 备份位置 | 恢复源 |
|---|---|---|
| A4 临时双载波（2 行注入） | .temp/phase-c/conf-a4-regression/ | .temp/phase-c/config-prod-current/ 或 phaseA-ma2/backup-prod |
| ST-2 Premium→Standard（用户完成） | Premium 态特征：审计轮 MD5 cde789ab + 差异行记录 | 当前即已恢复（b59ab510=基线） |

### 6.4 回滚方法

1. **库回滚**（如需还原探针行为）：反向应用 4 处 fix 2026-11-02 改动（或以
   .temp/phase-c/src-modified 对照回退）→ `make`（dvb/dama）→ 停实体 →
   `sudo cp .libs/libopensand_dama.so.0.0.0 /usr/local/lib/ && sudo ldconfig` → 启动
2. **配置回滚**：`.temp/phase-c/config-prod-current/`（或 phaseA-ma2/backup-prod）按
   实体复制 topology → 重启该实体
3. 测试原始数据：`.temp/phase-c/`（单测结果/P2_P3 分析/A4 证据）+
   `test-platform/archive/tasks/T20261102-18*`（平台归档含 csv_window/iperf 原始输出）

---

## 七、问题状态总表（已修复 / 未解决）

### 已修复（本轮）

| # | 问题 | 修复方式 | 验证 |
|---|---|---|---|
| A3 | MB 两列探针 SAMPLE_SUM 语义错配（6/12/18/24 波动） | put 增量化（3 文件最小改动） | 18/18 单测 + A4 窗口在线恒 0 |
| A4 | 多载波静态绑定路径缺线级回归 | 补做专项回归（分载波 1:0,2:1） | 六类证据闭环，双 0% 丢包 |
| C2/D | ST-2 因 Premium 无返向 DAMA 载波启动崩溃 | 最小配置修复（Standard，用户执行）+ 定位文档 | 双 logon + ping 0% |

### 未解决（如实，须单独批准/专项阶段）

| # | 问题 | 状态与建议 |
|---|---|---|
| P2 | kb/slots 换算用调制效率非总效率 | 分析完成（§四）；修复须独立小阶段（ST 帧容量变化+全回归），**待批准** |
| P3 | 组池 remaining 负值 | 分析完成（§四：负值=受理超池事实，物理无超分配，但负池使 fair_share 钳制失效）；方案 A 触及受理算法红线，**待单独批准**；B（观测增强）可随网管 V2 做 |
| A5 | MX.1 线上 phy 字段交叉校验未实现（设计 G6 半实现） | 未做（网管 V2 后评估） |
| A6 | ST 帧容量未按载波参数化 | 有意简化维持（当前拓扑等价） |
| B1 | rmem_max 回落 212992（宿主重启丢失） | 未处置（本轮禁改 sysctl）；恢复命令待用户执行：`sudo sysctl -w net.core.rmem_max=8388608`，多载波 ≥6M 聚合前必须恢复 |
| B2/MX.4 | 30 分钟长稳未做 | 测试缺口，建议网管 V2 上线后伴随验证 |
| C1 | GW 无终端离线超时（CRA 残留） | 既有行为，运维规程用受控 logoff |
| — | SIGSEGV 精确崩溃行 | 未铁证（无 core dump 权限）；根因（配置矛盾）已修复，如再现再开 core 定位 |
| — | opensand.cpp main 缺 return（UB） | 上游既有，记录未改 |

---

## 八、网管 V2 可消费的可靠指标清单

### 直接可用（语义已验证）

| 指标 | 语义 | 可靠性依据 |
|---|---|---|
| `st{N}_allocation.allocated_phy_carrier_id` | 周期末当前分配物理载波（状态量，多载波模式） | A4 全窗口恒定 + MB 矩阵翻转正确 |
| `st{N}_allocation.phy_carrier_switch_count` | **周期内 phy 切换次数**（本轮修复后） | 18/18 单测 + A4 在线恒 0 + v5 同语义 |
| `st{N}_allocation.phy_capacity_exhausted_count` | **周期内物理截断次数**（本轮修复后） | 同上（触发条件=slots 需求超容量，历史实证 MA2-3 的 3618 次） |
| v5 组决策族（carrier_group_id/served_modcod/required_modcod/switch_reason/candidates/candidate_group） | 组选择决策观测（SAMPLE_LAST/周期计数） | T1-T7 v5 报告+monitor.py 已文档化 |
| `service_bytes.rx_from_sat_phy{N}` / `rx_from_st{N}` | 按物理载波/按终端接收字节（多载波模式） | A4/MB 矩阵字节差分互证 |
| rbdc/cra/vbdc 受理链、queue_loss、FIFO 丢弃 | DAMA 受理与队列观测 | 既有已验证 |
| L2/L3 吞吐族 | 链路/交付层速率 | 与 iperf 多轮互证 |

### 消费须注意口径（可用但须标注）

| 指标 | 注意点 |
|---|---|
| 速率/容量类 kbps 值 | 调制效率口径（P2）——标称值，非物理承载（高估 26% @QPSK） |
| `standard.up/return_capacity.carrier{N}.remaining` | **负值=组池受理超配指示**（P3），不得当"剩余可分配物理容量"展示；物理可分配看 slots 口径 |
| 容量墙数值 | 效率取值须固定单一口径并在界面标注 |

### 不可用/不存在的指标

- 单载波模式下 phy 族探针列（列集不含，未采集≠0）
- `phy_carrier_switch_count` 的历史数据（修复前 CSV 两列数据不可用——网管 V2 不得回溯消费 2026-11-02 18:14 前的该两列）

---

## 九、后续建议（不自动执行）

1. **网管 V2 启动条件已满足**（探针数据可信度修复完成+静态绑定回归闭环）；
   V2 探针映射表以 §八 清单为基线
2. P3-B 观测增强（超配计数探针）可随 V2 一并实施（纯新增观测，不动算法）
3. P2/P3-C 修复作为独立小阶段：先评审口径决议（e_total 统一），再实施+全回归
   （RLE 6B 边界网格必须复跑）；P3-A（CRA 池钳制）单独批准
4. rmem_max 恢复（B1）：多载波高负载验证前必须；是否持久化由用户决策
5. 测试规程固化两条（本轮教训）：①配置变更必须伴随实体重启（模式启动时固定）；
   ②模式判据用 CSV 列集（151 vs 149），不得仅凭功能日志
6. MX.4 长稳 + MX.1 线上字段：网管 V2 上线后作为伴随项

---

*本报告遵守本轮全部限制：未重新开发动态选择算法；未改 RBDC/VBDC 申请、GW 受理及
公平调度核心（Legacy/受理算法零改动）；P2/P3 仅分析未修改；未做 sysctl 持久化；
全部测试配置备份可恢复；所有重启/修改/压测均有记录；未采集项如实标注（ST socket
直读、P3 逐超帧受理链），未以日志替代数据面证据。*

> AI生成
