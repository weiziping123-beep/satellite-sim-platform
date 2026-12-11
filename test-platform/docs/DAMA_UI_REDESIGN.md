# DAMA · MF-TDMA 页面重构设计（DAMA_UI_REDESIGN）

- 日期：2026-11-07 00:30
- 依据：`DAMA_UI_DATA_AUDIT.md`（先对账后重构；全部指标保持真实探针来源，禁止反推虚构）
- 范围：v2.js DAMA 区块（renderDama/loadDama/renderDamaStrip/renderDamaLoops/renderDamaCharts/renderDamaCarriers/buildCarrierCards/renderDamaSlots/renderDamaResource）重写；v2_api.py 仅 `_mode_reason` 文案修正（P8，纯显示字符串）；v2.css 追加布局样式。**不动 DAMA/MF-TDMA 算法、探针、引擎与 slots 数据链。**

## 页面结构（四区 + 顶部概览）

```
┌ 顶部：全局运行概览（info 行 + KPI 横排，紧凑 strip）
├ A：DAMA 调度闭环（逐终端 16 列表 + 两张统一时间轴时序图）
├ B：波形组与物理载波（单/多载波分支布局）
│   ├ B1 返向波形组配置（2MHz+5MHz 组卡 + 组符号池）
│   └ B2 物理载波真实状态（单载波=聚合+能力边界；多载波=逐物理载波行）
├ C：容量池（总池 + 组池分列，同一统计口径）
└ D：MF-TDMA 时频资源图（仅真实 TTP 计划；空态紧凑）
```

## 顶部：全局运行概览

- 信息行（一行 12px 灰字）：`算法 Legacy` · `会话模式 单物理载波（表头证据：含 ttp_slot_start 列）` · `配置来源 topology_updated.xml / carrier XML` · `统计窗口 N min` · `刷新 5 s` · `最后更新 HH:MM:SS`
- KPI（9 项，紧凑 strip 卡，值 tabular-nums 等宽，单位后缀小号灰字）：

| KPI | 数据来源（审计表 #） | 空载实测值 |
|---|---|---|
| 已入网终端 | `terminals[].online=="已入网"` 计数（#7，P5 新增） | 2 |
| CRA 总分配 | `status.cra_allocated_kbps`（#2） | 638 kbps |
| RBDC 总申请 | `status.rbdc_requested_kbps`（#3） | 0 kbps |
| RBDC 总受理 | `status.rbdc_allocated_kbps`（#4） | 0 kbps |
| GW 总分配 | 前端 Σ(`t.cra_alloc_kbps + t.rbdc_alloc_kbps`)（#10 派生，**权威口径**） | 638 kbps |
| TTP 聚合获配 | 前端 Σ`t.allocated_kbps`（#9，注明"两级取整后"） | 680 kbps |
| 实际发送 | Σ`t.sent_kbps`（#12） | 0 kbps |
| GW 接收 | Σ`t.received_kbps`（#13） | 0 kbps |
| 容量池剩余比例 | `cap_total_remaining/available ×100`（#5） | 93.1% |

## A：DAMA 调度闭环

**A1 逐终端表**（16 列，1920 全列；1366 表格容器内横滚不破页；无数据显示"未采集"，真实 0 显示"0"）：

终端 | 入网状态 | 波形组 | C/N (dB) | CRA | RBDC申请 | RBDC受理 | 其他类别 | GW总分配 | TTP获配 | 分配符号* | 实际发送 | GW接收 | 队列 (kbit) | 丢弃 (kbit) | MODCOD

- GW总分配 = `cra_alloc + rbdc_alloc`（**P1 修复**：不再把 TTP 获配错标为受理）
- 其他类别 = `formulas.categories` 摘要（CRA✓/RBDC✓/VBDC 未启用/AVBDC 未实现/FCA 关闭——如实，当前无额外生效类别）
- 分配符号* 列脚注：`TTP 折算=(ttp_kb÷frames)×1000÷效率，效率近似口径，与引擎组池记账（见 C 区）不互算`
- MODCOD 显示 `served_modcod.label`
- 行尾不加大段说明；整表脚注一行说明量纲与来源

**A2 两张时序图**（统一窗口时间轴，同 legend 位置）：
1. `申请 / 受理 / 获配`：RBDC 申请（ST `rbdc_requested_state`）· GW 分配（`st{N}_cra_alloc+st{N}_rbdc_alloc` 前端逐秒求和）· TTP 获配（ST `alloc_total`）——每终端 3 系列共 6 系列或分面；采用单图多系列（颜色按终端，线型按阶段）
2. `获配 / 实发 / 接收`：TTP 获配（`alloc_total`）· 实际发送（`sent_kbps`）· GW 接收（`rx_from_stN_rate`）
- 删除原 loop 大卡（五步胶囊）与 ST-1/ST-2 两张四系列图（信息并入上两图），删除 loop-foot 的"受理/申请 %（无限流时≈100%）"（**P2 修复**）；如 RBDC 申请真实为 0，图例区显示"当前无 RBDC 申请，受理比例不适用"

## B：波形组与物理载波

**B1 返向波形组配置**（**P7 修复**——2MHz+5MHz 归位）：
- 逐组卡片：`组 0 · 2 MHz · DAMA · 波形 3-4 · 符号池 44,167 Sym/帧（可用/剩余 44,167/44,167）`、`组 1 · 5 MHz · DAMA · 波形 5-12 · 符号池 110,417（110,417/99,697）`
- 组池来自 `cap_c0/c1_*`（#20）；标题明示"波形组 = 返向频带配置项（记账概念），非物理载波"
- 运行时组标记：终端 `carrier_group` 值对应组卡加"工作中"徽标

**B2 物理载波真实状态**（单/多载波分支）：
- 单载波（**P6/P3 修复**）：标题"单物理载波模式 · 物理载波明细未采集"（引擎仅多载波分支写 allocated_phy_carrier_id）；聚合信息（入网终端、返向 MODCOD、总分配）+ 数据采集能力边界说明（modeNotice）+ 逐终端 phy 字段卡（现有 ckv，显示"未采集"而非 0）；**删除"物理载波 0"命名**；不展示空的多载波切换表
- 多载波：保持现有 buildCarrierCards 多载波分支（按 `allocated_phy_carrier_id` 分行、TTP 实时计划、容量利用）——已验证逻辑
- stale/unknown：如实显示"状态数据过期/模式未知"，明细降级为说明文字

## C：容量池

单卡两段式（**P4 修复——同一口径并列，禁止混合计算利用率**）：
- `全局返向总池`：总容量 154,584 / 已用 10,720 / 剩余 143,864 / 利用率 6.9% · 统计口径"up/return_total_capacity 探针末秒 · = 两波形组池之和"
- 组池分列（每行：组号 · 带宽 · 池容量 · 已用（差分）· 剩余 · 利用率）——组 1 的 10,720 记账占用与总池占用自洽呈现
- 每终端 TTP 折算符号仅作参考行并标注近似口径
- 引擎占用换算公式待核验项以脚注标注（不虚构公式）

## D：MF-TDMA 时频资源图

- 保持 `/api/v2/slots` 三态与真实计划绘制（审计确认合规）：
  - state=3：代表超帧选择器 + custom 系列时频图 + 计划表（悬停显示真实字段：tal/phy_carrier_id/[slot_start,end)/[sym_start,end)/plan_kbit/sf/frame）；**新增终端筛选**（ST-1/ST-2/全部 chips）与载波筛选（有真实计划时）
  - state=2：紧凑空态（**P8 文案**：单载波→"引擎 v6 仅多载波分支输出时隙明细探针；协议层仍存在 MF-TDMA 时隙资源分配，可视化接口无明细，不绘制示意图"）+ 采集能力边界一句
  - state=1：所需探针清单 + 原因
- 空态高度收窄（≤160px），不占大面积

## 视觉规范

- 深蓝导航/浅灰底/白卡的 V2.1 tokens 不变；状态色克制：ok 绿仅"已入网/已采集"、warn 琥珀仅"数据过期/待核验"、err 红仅"失败/离线"
- 数值一律 `font-variant-numeric: tabular-nums` + 等宽（Menlo/Consolas 栈）——刷新数字跳动最小化
- 单位统一：速率 kbps、符号量 Sym/帧、容量 kbit、时延 ms；KPI 单位一律小字后缀
- 无重复说明：同一口径只在一处解释（表格/卡片脚注 ≤1 行）；删除 A 区原大段重复说明
- 布局：默认 1920×1080（A 表全列、A2 两图并排、B1 组卡横排）；1366×768（A 表容器横滚、A2 两图纵排或保持并排半宽、无横向溢出）；检查刷新时数字跳动（tabular-nums + 固定小数位）

## 回归场景设计（第三阶段，详见 DAMA_UI_TEST_REPORT.md）

1 单载波无业务（当前实测基准）· 2 单载波 CRA+TTP 聚合计划（当前数据即此态）· 3 多载波真实 TTP（需用户操作窗口，或历史数据回归 test_slot_chart_browser）· 4/5 RBDC 申请与受理（历史数据回放窗口验证渲染；受理不足用历史 fail_metric 窗口）· 6 实发≠GW 接收（历史有流量窗口）· 7 探针缺失（state=1/列缺失负样例）· 8 探针真实零（当前空载）· 9 接口过期（stale 分支——当前 CSV 871s 停更即实测）

> AI生成
