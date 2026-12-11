# DAMA · MF-TDMA 页面数据正确性审计报告

- 审计日期：2026-11-06 23:40 ~ 2026-11-07 00:20
- 审计对象：V2 控制台 `/v2#/dama` 页（v2.js renderDama 区块，1111-1414 行）及其数据链
- 审计方法：前端字段 → API → 后端聚合 → 探针列 → 引擎源码/实测数据逐项追踪；全部数字用 23:42:53（实体停止前最后采样时刻）的**同秒实测快照**对账
- 数据快照条件：单载波 v6 会话（GW CSV 表头含 ttp_slot_start 无 rx_from_sat_phy）、返向双波形组（2 MHz + 5 MHz DAMA，Standard 组）、两终端 DAMA 模式、链路空载（RBDC 申请=0、实发=0）

## 一、页面数据来源映射（前端 → API → 后端 → 探针 → 引擎）

### API 清单（loadDama 并行拉取 4 个接口）

| API | 后端函数 | 数据源 |
|---|---|---|
| `/api/monitor/dama?range=N` | `monitor.py dama_panel()` | GW/ST 探针 CSV（1 秒重采样桶）+ topology/carrier XML 配置 |
| `/api/v2/slots` | `v2_api.py slots()` | GW CSV 时隙明细列（逐行原始值，代表超帧口径） |
| `/api/v2/terminals?range=N` | `v2_api.py _terminal_rows()` | 上项 dama 数据 + 实体状态 + CSV 尾部单值探针 |
| `/api/v2/channels?range=N` | `v2_api.py channels()` | topology/carrier XML 配置 + 容量探针末值 |

### 逐指标映射表

| # | 前端显示（位置） | API 字段 | 后端计算 | 探针/来源列 | 单位 | 时间窗口 | 缺失处理 | 真实采集 | 二次换算 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 算法/模式（strip） | `status.algorithm` | topology XML 直读 | — | — | 配置态 | "—" | 是 | 无 |
| 2 | **CRA 总分配**（strip） | `status.cra_allocated_kbps` | GW 序列末值 | `global.cra_allocated`（DamaCtrl.cpp:159，SAMPLE_LAST） | Kbps | 窗口末秒 | 未采集→"未采集" | 是 | 无 |
| 3 | RBDC 申请（strip） | `status.rbdc_requested_kbps` | GW 序列末值 | `rbdc.rbdc_requested_capacity`（DamaCtrl.cpp:145） | Kbps | 末秒 | 同上 | 是 | 无 |
| 4 | RBDC 受理（strip） | `status.rbdc_allocated_kbps` | GW 序列末值 | `rbdc.rbdc_allocated`（DamaCtrl.cpp:169） | Kbps | 末秒 | 同上 | 是 | 无 |
| 5 | **容量池剩余%**（strip） | `cap_total_remaining_sympf / cap_total_available_sympf` | 末值相除×100 | `up/return_total_capacity.remaining / .available` | Sym/帧→% | 末秒 | 分母缺→"未采集" | 是 | 比值（前端） |
| 6 | **活跃发送终端**（strip） | `closure.active_sts.length` | **窗口内 sent_kbps 存在 >1 kbps 样本的终端**（monitor.py 1374-1380） | ST `throughputs.l2_to_sat_after_sched.total` | 个 | 整窗 | 空数组→0 | 是 | 无（判定阈值 1） |
| 7 | 逐终端摘要行（strip） | `terminals[].requested_kbps / allocated_kbps / ttp_rate_kbps` | 见 12/13/16 | — | Kbps | 末值 | 见下 | 是 | 见下 |
| 8 | ① RBDC 申请（A 区 loop 卡） | `t.requested_kbps` | ST 序列末值 | `request.rbdc`（DamaAgentRcs2 buildSAC 实发 CR 值） | Kbps | 末秒 | 列缺失→"未采集" | 是 | 无 |
| 9 | ② GW 受理（A 区，**语义错位，见问题 P1**） | `t.allocated_kbps` | ST 序列末值 | `allocation.total`（**ST 侧 TTP 反算获配**，非 GW 受理） | Kbps | 末秒 | 同上 | 是 | 引擎 TTP 反算（两级 ceil） |
| 10 | ② 注记 CRA+RBDC | `t.cra_alloc_kbps / t.rbdc_alloc_kbps` | GW 序列末值 | `st{N}_allocation.cra_allocation / .rbdc_allocation`（DamaCtrlRcs2Legacy 时隙取整后实际分配，SAMPLE_MAX→1s 桶最大） | Kbps | 末秒 | 同上 | 是 | 无 |
| 11 | ③ TTP 获配（A 区） | `t.ttp_rate_kbps` | `(ttp_kb ÷ ttp_frames) × 1000 ÷ 26.5ms` | `ttp.assignment_kb / ttp.received`（ST 侧累计→1s 桶） | Kbps | 末秒 | 任一缺→"未采集" | 是 | **两级换算**（帧长 26.5ms 硬编码于 v2_api.py:281） |
| 12 | ④ 实际发送（A 区） | `t.sent_kbps` | ST 序列末值 | `throughputs.l2_to_sat_after_sched.total`（DVB 层出队） | Kbps | 末秒 | 同上 | 是 | 无 |
| 13 | ⑤ GW 接收（A 区） | `t.received_kbps` | GW 序列末值 | `service_bytes.rx_from_st{N}` 累计差分（按源终端） | Kbps | 末秒 | 同上 | 是 | 字节差分×8/Δt（后端） |
| 14 | 队列/丢弃（loop-foot） | `t.queue_kbits / t.queue_drop_kbits` | ST 序列末值；丢弃原始比特 ÷1000 | `queue_size.capacity.be / queue_loss.capacity.be` | kbit | 末秒 | 同上 | 是 | 丢弃量÷1000（后端定标） |
| 15 | C/N（loop-foot） | `t.cn_db` | CSV 尾部 262KB 内末值 | `phy.total_cn` | dB | 尾值 | 扫描无值→"未采集" | 是 | 无 |
| 16 | **受理/申请 %**（loop-foot，**不严谨展示，见问题 P2**） | 前端 `allocated/requested×100` | 纯前端 | 无独立探针 | % | 末值 | req 缺/0→显示"未采集%" | 派生 | 前端自算（语义缺陷） |
| 17 | A 区时序图×2 | `series.st{N}.rbdc_requested_state / series.gw.st{N}_cra_alloc / st{N}_rbdc_alloc / series.st{N}.alloc_total` | 1s 桶序列 | 同 8/10/9 | Kbps | 整窗 | 列缺→系列不画 | 是 | 无 |
| 18 | B 区模式徽标 | `slots.mode`（value/freshness/basis） | 表头列证据派生（**不看探针值**） | GW CSV 表头含 `rx_from_sat_phy`→多载波；含 `ttp_slot_start` 无前者→单载波；皆无→unknown；CSV mtime>2s→stale | — | 会话级 | — | 是 | 无 |
| 19 | B 区终端物理载波 | `t.phy_carrier.gw_allocated / st_received / switch_count / capacity_exhausted` | 末值 | `allocated_phy_carrier_id`（仅多载波 buildTtpMulticarrier 分支写）/ ST `up_return_carrier.received_phy_carrier_id` | — | 末秒 | 单载波→null（引擎不写，前端如实"未采集"） | 是 | 无 |
| 20 | B 区单载波聚合卡容量（**hardcode c0，见问题 P3**） | `series.gw.cap_c0_available / cap_c0_remaining` | 末值 | `standard.up/return_capacity.carrier0.available/.remaining` | Sym/帧 | 末秒 | 同上 | 是 | 无 |
| 21 | C 区时频图 | `slots.superframes[].plans[]` | 逐行原始值（无换算） | `st{N}_allocation.ttp_superframe/ttp_frame_id/ttp_slot_start/ttp_slot_count/ttp_sym_start/ttp_sym_count/ttp_plan_kbit + allocated_phy_carrier_id` | 时隙/符号/kbit | 代表超帧（≈106ms/行） | state=1/2/3 三态空态 | 是 | 无（**仅真实 TTP，无反推** ✓） |
| 22 | D 区资源统计表 | `t.allocated_kbps / ttp_rate_kbps / symFrame / switch_count / capacity_exhausted / served_modcod` | symFrame=**(ttp_kb÷ttp_frames)×1000÷效率**（v2.js 1400-1401） | 效率来自 topology dvb_rcs2 波形表 | Sym/帧 | 末值 | 任一缺→"未采集" | 是 | **前端效率折算（近似口径，见问题 P4）** |
| 23 | D 区表格尾注容量 | `status.cap_total_*_sympf` | 同 5 | 同 5 | Sym/帧 | 末秒 | 同上 | 是 | 无 |

> 探针采样节奏：GW ≈1 行/秒、ST ≈53ms（后端统一 1 秒重采样桶：速率取均值、计数取求和、状态取末值/最大值按列定义）；`SAMPLE_LAST/MAX` 为引擎探针列注册语义。

## 二、专项对账结论

### 2.1 分配速率 42 kbps 差额（问题 P0）

**用户观察**：CRA 516+122=638；RBDC 申请/受理=0；"GW 总分配" 529+151=680；TTP 528.3+150.9=679.2；差 42 kbps。

**同秒实测快照（23:42:53，实体停止前）**：

| 量 | ST-1 | ST-2 | 合计 | 探针 |
|---|---|---|---|---|
| CRA 配置 | 500 | 100 | 600 | topology XML |
| GW 逐终端 CRA 分配（末秒） | 516 | 122 | **638** | `st{N}_allocation.cra_allocation`（时隙取整后实际值） |
| GW 逐终端 RBDC 分配 | 0 | 0 | 0 | `st{N}_allocation.rbdc_allocation` |
| GW 聚合 CRA（末秒） | — | — | **638** | `global.cra_allocated`（与逐终端之和同秒一致 ✓） |
| 单帧计划容量 | **ceil(516×26.5/1000)=ceil(13.674)=14 kbit/帧** | **ceil(122×26.5/1000)=ceil(3.233)=4 kbit/帧** | 18 kbit/帧 | `formulas.stN.plan_kbit` |
| TTP 获配（反算） | 14×1000/26.5=528.30→实测 alloc_total=**529** | 4×1000/26.5=150.94→**151** | **680** | `allocation.total`（ST 侧） |
| ttp_rate（前端公式） | (112kb÷8帧)×1000÷26.5=**528.302** | (32÷8)=4×1000÷26.5=**150.943** | **679.245** | `ttp.assignment_kb/received` |

**结论：42 kbps 的完整构成 = DamaCtrlRcs2Legacy 转发器（converter）的两级向上取整增益，不存在"其他分配类别"**：
- ST-1：516 kbps → 13.674 kbit/帧 → **ceil 取 14**（+0.326 kbit → 反算 +12.3 kbps，实测差 529-516=13）
- ST-2：122 kbps → 3.233 kbit/帧 → **ceil 取 4**（+0.767 kbit → 反算 +28.9 kbps，实测差 151-122=29）
- 13+29=**42 kbps**，与 680-638 完全一致。RBDC 受理恒 0（真实值，非缺失）。
- "TTP 528.3+150.9=679.2" 是未取整的中间值；"529+151=680" 是 ST 侧 `allocation.total`（探针实测，两级取整后）。两个数字同时出现属不同层，页面应区分"获配速率（取整后）"与换算链中间值。
- 源码依据：两级 ceil 为引擎调度换算链固有行为（V1 DAMA 板块口径说明同样记载"获配可略高于总分配，属换算关系非相等"；探针 `st{N}_allocation.*` 的 SAMPLE_MAX 1s 桶语义见 monitor.py PROBE 表 445 行注释）。

**前端展示错误（P1）**：A 区 loop 卡步骤②标"CW 受理"却显示 `allocated_kbps=529/151`（TTP 反算获配），注记又写"CRA 516+RBDC 0"（构成对不上，516+0≠529）。**②应显示 GW 侧真实分配 = CRA 516 + RBDC 0 = 516**（`cra_alloc_kbps + rbdc_alloc_kbps`），③才显示 TTP 获配 529 并注明"两级向上取整所致 ≥②"。**不存在其他分配类别**：当前引擎 DAMA 实际生效类别仅 CRA/RBDC（VBDC 未启用、AVBDC 未实现、FCA 关闭——见 monitor.py formulas.categories，实测 categories 数据佐证），如实标注类别构成即可。

### 2.2 容量符号数差额（问题 P4）

**同秒实测快照（23:42:53）**：

| 容量池 | available | remaining | 占用 | 探针 | 口径 |
|---|---|---|---|---|---|
| **全局返向总池** | **154,584** | **143,864** | **10,720** | `up/return_total_capacity.available/.remaining` | 系统级记账池 = 两波形组池之和 |
| Standard 组（=全局池，两频带均在 Standard 组） | 154,584 | 143,864 | 10,720 | `standard.up/return_capacity.total.*` | 同上（当前配置两组同名） |
| **频带项 0 池（2 MHz 组）** | **44,167** | **44,167** | **0（未扣减）** | `...carrier0.available/.remaining` | 波形组 0 符号池 |
| **频带项 1 池（5 MHz 组）** | **110,417** | **99,697** | **10,720** | `...carrier1.available/.remaining` | 波形组 1 符号池 |
| ST-1 TTP 折算符号 | 10,590（=(112kb÷8帧)×1000÷1.322） | — | — | 前端 v2.js:1400 公式 | **前端以服务 MODCOD 效率折算的近似口径** |
| ST-2 TTP 折算符号 | 2,520（=4000÷1.587） | — | — | 同上 | 同上 |

**自洽验证**：44,167+110,417=154,584 ✓；44,167+99,697=143,864 ✓；**全局池占用 10,720 全部发生在频带项 1（5 MHz 组）**——与两终端运行时波形组 ID=1（`st{N}_allocation.carrier_group_id=1`）完全吻合 ✓；组池配置容量公式验证：2,000 kHz÷(1+0.2 滚降)×26.5ms=44,166.7→ceil 44,167 ✓、5,000÷1.2×26.5=110,416.7→ceil 110,417 ✓（engine TerminalCategory::updateCarriersGroups 同式）。

**结论**：
1. **10,720 与 13,110 不是同一口径，不应互相对账**：10,720 是引擎 DamaCtrl 在组 1 符号池的**记账占用差分**（权威）；13,110 是前端用各终端服务 MODCOD 效率折算的**近似值**（不同换算基准：引擎按组容量/时隙记账，前端按比特效率折算）。差值 2,390 Sym/帧属口径差异，非数据错误。**引擎侧占用符号的精确换算公式（computeDama*PerCarrier 按组容量公式还是按服务格式效率）——待核验**：本次以探针差分值为权威，不在 UI 上把两者拼成等式或计算利用率差值。
2. **前端 D 区"分配符号/帧"列必须标注为"TTP 折算（效率近似）"**，或直接改用引擎侧记账（组池占用差分）；本审计建议 UI 以引擎记账口径为主展示、折算值作为参考注记。
3. **"另一资源区域 44,167/44,167"是前端 bug（P3）**：单载波聚合卡 hardcode 显示 `carrier0` 池（v2.js buildCarrierCards capC(0)），而终端实际工作在组 1——显示了一个与本窗口分配**无关**的未扣减池，造成"第二套数字"困惑。正确做法：按终端运行时组 ID 取对应组池（组 1：110,417/99,697），或两组并列展示并标注组号。
4. **carrier_group_id（频带项序号/记账概念）≠ 物理载波 ID**：单载波会话两者无关联（ST 实际发送走固定仿真传输载波）；多载波会话 `allocated_phy_carrier_id` 才是物理载波 ID。UI 必须分开命名。

### 2.3 "活跃发送终端"字段核实（问题 P5）

`closure.active_sts` 定义（monitor.py 1374-1380）：**窗口内 ST `sent_kbps` 序列存在 >1 kbps 样本的终端**——是"发送活动"判定，**不是注册数量**。用户看到"2"是窗口内两终端均有流量的真实判定。按任务书要求重构时改名为"窗口内发送终端"，并**新增"已入网终端"KPI**（取 `terminals[].online=="已入网"` 计数，判定依据：ST 进程+netns 运行 + GW 逐终端 DAMA 探针 cra_alloc 在场=入网上下文已建，v2_api.py:271-273）。两个指标语义不同必须分列。

## 三、语义问题清单与修复方案（代码定位）

| # | 问题 | 现状位置 | 修复方案 |
|---|---|---|---|
| P1 | A 区步骤②"GW 受理"显示 TTP 反算获配（529）却注记 CRA+RBDC 构成（516+0），42 差额被放大为"对不上" | v2.js:1191 | ②改为 GW 侧真实分配 `cra_alloc+rbdc_alloc`；③显示 TTP 获配并注明两级 ceil 取整关系 |
| P2 | "受理/申请 = 未采集%""无限流时≈100%"不严谨 | v2.js:1185,1196 | 申请真实为 0 → 显示"无申请，比例不适用"；删除"≈100%"话术，改清晰提示"受理/申请仅在有 RBDC 申请时有意义；CRA 为固定分配不经受理" |
| P3 | 单载波聚合卡 hardcode `carrier0` 池（44,167/44,167），与实际工作组池不符 | v2.js:1084,1095 | 按终端运行时组取组池（`cap_c{gid}_*`），两组并列显示并标注组号与带宽 |
| P4 | D 区"分配符号/帧"为前端效率折算近似，与引擎记账口径混排无标注 | v2.js:1400-1405 | 列名改"分配符号/帧（TTP 折算）"并注明公式与"引擎记账口径见容量池区"；禁止与全局池占用直接对比/相减 |
| P5 | "活跃发送终端"命名歧义 | v2.js:1169 | 改"窗口内发送终端"；新增"已入网终端"（online 判定）KPI |
| P6 | 单载波卡标题"物理载波 0（单载波会话）" | v2.js:1089 | 改"单物理载波模式 · 物理载波明细未采集"（引擎仅多载波分支写 allocated_phy_carrier_id） |
| P7 | 2 MHz+5 MHz 频带项易被误读为两条物理载波 | v2.js:1092 | 移入"返向波形组配置"子区，逐组显示（组号/带宽/类型/波形/符号池），明确"波形组=频带配置项，非物理载波" |
| P8 | 单载波 slots 空态文案"单载波会话返向不产生 MF-TDMA 时隙计划"易误读为协议层无时隙分配 | v2_api.py:476-477（后端 reason）+ 前端显示 | 改述："单载波会话下引擎 v6 仅在多载波分支输出时隙明细探针；协议层仍存在 MF-TDMA 时隙资源分配，但可视化接口无法提供明细，故不绘制" |
| P9 | 空载时实发/GW 接收=0 | 现状已正确显示 0 | 保持：真实 0 显示"0"，仅列缺失才显示"未采集"（现状符合） |
| P10 | 无"闭环验证通过"类误导徽标 | 现状无 | 保持；重构时确保不新增（有 CRA/TTP 配置 ≠ 动态 DAMA 闭环验证通过——页面仅展示真实探针状态） |

## 四、时频图口径确认（现状合规项）

- **仅使用真实 TTP 计划** ✓：`/api/v2/slots` 三态（1 未注册/2 已注册无计划/3 有计划），无任何反推/示意数据；多载波计划逐行来自 `ttp_slot_start/slot_count/sym_start/sym_count/plan_kbit/allocated_phy_carrier_id` 原始列，半开区间 [start,end) 由前端计算（v2_api.py:693 明确约定）。
- 空态不虚构：state=1/2 显示原因与所需探针清单，不画示意图。
- 代表超帧保真度如实标注（≈106ms/行、约 4 个超帧取末值、中间超帧不落盘）。
- 待改进（并入第二阶段）：空态文案按 P8 修正；单载波布局区分（不展示空的多载波切换表）。

## 五、待核验项（不虚构，明确标注）

1. **引擎组池占用换算公式**：`carrier{gid}` 池占用 10,720 的引擎侧精确公式（computeDama*PerCarrier：按组容量公式记账 vs 按服务格式效率）——本次以探针差分为权威，UI 不自造换算。需要引擎源码专项核对后补充。
2. **frame_id 恒 0**：slots note 已标注"既有 FIXME 语义"（v2_api.py:693），保持如实。
3. 单载波会话下 `carrier0` 池为何保持满额（终端分配全部在组 1 池记账）：引擎侧 DamaCtrl 记账路径的进一步源码核对——UI 按探针事实展示（c0 未扣减），不解释成因。

## 六、审计结论

- 页面所有指标均来自真实探针/配置，无静态假数据；缺失处理总体规范（真实 0 与"未采集"区分正确）。
- 三个数字"对不上"全部为**口径差异 + 两处前端展示错误**（P1/P3），数据本身自洽（同秒快照三处交叉验证全部吻合）。
- 按本审计修复 P1-P8 后进入第二阶段 UI 重构；第三阶段回归需覆盖九场景（含多载波与 RBDC 活动场景——需用户操作窗口配合，单载波空载为当前实测基准场景）。

> AI生成
