# V2 页面-API-探针 映射（V2_API_MAPPING）

> **版本：V2.0 冻结版（2026-11-05）** · 随代码一同归档于 `releases/v2.0/`；本文档为冻结基线，v6 接入变更将另行追加。

> 每个界面元素 → 后端接口 → 底层数据源（探针 CSV / topology 配置 / SQLite），保证所有展示值可追溯复算。
> 数据口径红线：缺失=null/“未采集”，不以 0 冒充；不同量纲不共轴；配置值与实测值分开标注。

## 一、V2 新增接口（backend/v2_api.py，全部只读）

### 1. `GET /api/v2/terminals?range=<分钟>`（默认 5，1~1440）

| 返回字段 | 数据来源 | 口径说明 |
|---|---|---|
| `mac` | `ethernet2/{st1,st2}/infrastructure_updated.xml` `<entity_st><mac_address>` | 配置静态读取 |
| `online`（已入网/进程在线·未确认/离线） | `platform.console_state()`（进程+netns） ∩ `dama_panel` gw 逐终端 `st{N}_cra_alloc` 序列在场 | 进程在线 ≠ 入网，入网以 GW 上下文为准 |
| `mode/group/cra_kbps/rbdc_max_kbps` | `monitor.dama_panel().config.sts`（源自 topology） | 配置值 |
| `requested_kbps` | ST `rbdc_requested_state` 1s 桶末值 | ST 侧状态量 |
| `allocated_kbps / allocated_remaining` | ST `allocation.total / remaining` 末值 | TTP 反算总分配 |
| `cra_alloc_kbps / rbdc_alloc_kbps` | GW `st{N}_allocation.cra_allocation / rbdc_allocation` 末值 | GW 时隙取整后实际分配 |
| `ttp_frames / ttp_kb / ttp_rate_kbps` | ST `ttp.received_frames / kb`；rate = ttp_kb÷frames÷26.5ms×1000 | 换算值，两级向上取整可略高于总分配 |
| `sent_kbps` | ST `l2_to_sat_after_sched.total` 末值 | ST 发送视角 1s 桶 |
| `received_kbps` | GW `rx_from_st{N}_rate`（calcDeliver） | GW 接收视角，与 ST 侧统计窗口差 ~2.4s |
| `cn_db` | ST CSV 尾部 `phy.total_cn` 最近非空值 | 接收端合成 C/N |
| `forward_modcod` | ST CSV **全文件反向扫描** `down_forward_modcod.received_modcod` 最近非空值（带 mtime/size 缓存 TTL 120s） | 稀疏状态探针，返回 note 标注来源 |
| `return_modcod_st` | ST CSV 尾部 `up_return_modcod.sent_modcod` | 0=无发射；返向 MODCOD 权威口径 |
| `return_modcod_gw / required_modcod` | GW `st{N}_served_modcod / required_modcod` 末值 | GW 决策视角 |
| `carrier_group / candidate_group / switch_count` | GW `st{N}_carrier_group(_before) / carrier_candidate_group / carrier_switch_count` 末值 | v5 波形组（非物理载波） |
| `phy_carrier.gw_allocated` | GW `st{N}_allocation.allocated_phy_carrier_id` | 单载波模式整列空 → null+note |
| `phy_carrier.st_received` | ST `up_return_carrier.received_phy_carrier_id` 尾部最近非空 | 单载波固定 phy0 |
| `queue_kbits / queue_drop_kbits` | ST `queue_size / queue_loss.capacity` 末值 | 丢弃原始比特 ÷1000 折算 kbit |
| `served_modcod.efficiency` | topology `waveforms_dvb_s2[id].efficiency` | 用于符号反推 |

### 2. `GET /api/v2/channels?range=<分钟>`

| 返回块 | 数据来源 | 口径 |
|---|---|---|
| `forward.carriers / return.carriers` | `params.topology_readonly().bands.gw` | 配置值（带宽/类型/波形/组） |
| `symbol_capacity`（Sym/帧、MSym/s） | GW `standard|premium.down/forward_capacity.total.available`（前向）、`cap_total_available`（返向）末值 | 探针实测；MSym/s = Sym/帧 ÷ 帧长 |
| `net_capacity`（净有效 kbps） | Sym/帧 × 平均调制效率 ÷ 帧长；前向效率=各终端前向接收 MODCOD 平均；返向按 TTP 分配 KB 反推符号数加权 | 观测口径，未扣帧头/导频/封装开销，页面黄条警示不可与配置带宽直接比较 |
| `actual_ip.kbps` | 前向=GW `l2_to_sat_after_sched.total`（Standard+Premium）；返向=GW `rx_from_st1_rate + rx_from_st2_rate` | 应用层 1s 桶；与物理层口径严格分离 |
| `gateway_cn_db` | GW `phy.total_cn` 末值 | GW 接收端 C/N |
| `frame_ms` | topology `advanced.links.forward_duration(10ms) / return_duration(26.5ms)` | 帧长配置 |

### 3. `GET /api/v2/events?minutes=30&limit=100`

| 来源 | 数据 | 说明 |
|---|---|---|
| `engine-log` | `platform.scan_events()` → SQLite `anomaly_event`（ts/entity/level/category/pattern/raw_line） | 引擎日志扫描入库 |
| `dama-window` | `monitor.dama_panel().events`（载波切换/CR/TTP 状态沿，含 value/unit/note） | 1s 桶窗口内状态沿检测 |

合并按 ts 倒序，带 `source` 字段区分。

### 4. `GET /api/v2/slots`（v6 第一阶段：三态模型，2026-11-05）

参数：`range`（分钟，默认 5，1~1440）、`limit`（代表超帧条数，默认 600，10~2000，超出均匀抽样保留最新）。

| 态 | 判据 | 返回 |
|---|---|---|
| **1 未注册** `state:1, registered:false, available:false` | CSV 缺失 / 无 `ttp_slot_start` 列 / 列不完整 | `reason` + `required_probes[]` + `missing_columns[]`（不完整时） |
| **2 已注册无计划** `state:2, registered:true, available:false` | 列在场、窗口内全空（单载波返向模式或无分配） | `reason`（明确"无值≠未注册"）+ `window.rows_scanned` |
| **3 有计划** `state:3, available:true` | 7 字段 + phy 列同行非空构成一条计划 | `superframes:[{ts, sf, plans:[{tal, phy_carrier_id, slot_start, slot_count, sym_start, sym_count, plan_kbit, frame_id, sf}]}]` |

公共字段：`stale`（GW CSV mtime 距今 >2.0s，按实测 106ms/行节奏定阈）、`age_s`、`gw_running`、`fidelity.representative/limitation/stale_after_s`、`window{start,end,rows_scanned,superframes_total,sampled}`、`columns`。

| 底层字段 | 数据来源 | 口径 |
|---|---|---|
| `ttp_superframe` | GW CSV `st{N}_allocation.ttp_superframe (superframe number)` | SAMPLE_LAST=输出周期末最后超帧号（引擎 current_superframe_sf） |
| `ttp_frame_id` | 同上 `(frame id)` | addTimePlanExt 首参既有 FIXME 语义，恒 0（0 合法≠缺失） |
| `ttp_slot_start` / `ttp_slot_count` | 同上 `(slot index)/(slot count)` | 区间半开 [start, start+count)，end 由消费端计算 |
| `ttp_sym_start` / `ttp_sym_count` | 同上 `(symbol index)/(symbol count)` | sym_start=slot_start×burst_len；sym_count=slot_count×burst_len |
| `ttp_plan_kbit` | 同上 `(kbit)` | 截断修正后的每超帧计划容量；速率=plan_kbit÷帧数÷26.5ms×1000 |
| `phy_carrier_id` | 复用 v5.1 `allocated_phy_carrier_id (phy carrier id)` | 同观测块同超帧 put，天然对齐 |
| 前端映射 | DAMA 页时频图：x=时隙序号（上限=观测最大 end）、y=物理载波、色=终端、[start,end) 半开矩形 | v2.js `buildSlotChartOption`（`window.__v2SlotChart` 纯函数，已单测） |

## 二、复用的既有接口

| V2 页面 | 调用 | 用途 |
|---|---|---|
| 全部 | `GET /api/console/status` | 实体进程/netns/CSV 新鲜度（顶栏就绪灯、拓扑、实体卡） |
| 总览 | `GET /api/monitor/dama?range=` | DAMA 状态/序列/事件/closure |
| 总览 | `GET /api/monitor/data?scope=gw6&groups=fwd` | 前向吞吐曲线（standard+premium 合并） |
| 总览/终端/DAMA | `GET /api/v2/terminals` | 见上 |
| 总览/信道 | `GET /api/v2/channels` | 见上 |
| 总览/测试 | `GET /api/v2/events` | 见上 |
| DAMA | `GET /api/monitor/dama` + `/api/v2/slots` + `/api/v2/terminals` | 面板主数据 + 空态声明 |
| 测试 | `GET /api/test/entities`、`/api/tasks?limit=12`、`/api/test/status`、`/api/monitor/enginelog` | 表单选项/历史/轮询/日志尾部 |
| 测试（写） | `POST /api/test/start {kind,src,dst,params,confirm:true}` | 仅勾选确认后可点；页面打开不自动触发 |
| MODCOD 标签 | `platform.modcod_table()`（服务端内嵌） | 1~28 权威表 |

## 三、前端页面结构

| 路由 | 页面 | 刷新周期 | 图表 |
|---|---|---|---|
| `#/overview` | 总览 | 5 s | 前向/返向吞吐 2 张（ECharts time 轴） |
| `#/topology` | 拓扑 | 3 s | SVG 静态图 + 状态着色（无动画伪装） |
| `#/terminals` | 终端 | 5 s | 表格 + KPI 四联 |
| `#/channels` | 信道 | 5 s | 三口径容量框 + MODCOD 表 |
| `#/dama` | DAMA | 5 s | ST-1/ST-2 资源 2 张 + 容量池 1 张 + 空态卡 |
| `#/testing` | 测试日志 | 事件 10 s / 任务轮询 2 s | 表格 + 日志框（手动读取） |

## 四、探针缺失语义对照（页面 → 行为）

| 探针状态 | 页面行为 |
|---|---|
| 窗口内无样本（1s 桶缺失） | 曲线断点（connectNulls=false），不插值不补 0 |
| 稀疏状态探针窗口内无变化 | 终端页取 CSV 全文件最近非空值并标注 note；无值则“未采集” |
| 单载波模式 phy 探针整列空 | “未采集（单载波模式不适用）” + 原因说明 |
| 引擎 v6 未装 | MF-TDMA 区域空态卡 + 所需探针清单，不用示意图替代 |
| 实体离线 | 拓扑链路红/橙降级、终端“离线”、就绪灯降级；不显示 0 值伪装在线 |

> AI生成
