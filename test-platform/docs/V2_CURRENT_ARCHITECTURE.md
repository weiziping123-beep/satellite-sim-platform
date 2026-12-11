# V2 现状架构审计（V2_CURRENT_ARCHITECTURE）

> 生成：2026-11-04 · 只读审计（除 V2 新增文件外未改动现有代码）
> 运行态：四实体运行中（SAT 3370 / GW 3426 / ST-1 3480 / ST-2 3524，11:09 预热启动），
> 后端 `python3 backend/server.py 8765`（PID 2939）。本次审计以运行中实测为准。

## 1. 技术栈与启动方式

| 项 | 现状 |
|---|---|
| 后端 | Python 3 标准库（`http.server.ThreadingHTTPServer`），无第三方框架；SQLite（`db.py`）；入口 `backend/server.py`，端口 **8765**，`start.sh` 启动 |
| 前端 | 原生 HTML/CSS/JS（无构建、无框架）；单文件 `frontend/js/app.js`（4832 行）；ECharts 本地 `frontend/vendor/echarts.min.js`（服务路径 `/echarts.min.js`） |
| 页面 | `frontend/index.html` 单页 + hash 路由（`#/console #/monitor #/params #/testing #/records #/diagnostics`） |
| 静态服务 | server.py 内联：`/` → index.html，`/style.css`、`/app.js`、`/echarts.min.js`（白名单精确匹配） |
| 数据采集 | 引擎探针 CSV：`/home/zpwei/opensand/opensandLogs/{gw,st}/`（`;` 分隔，`spot_6.{gw,st}.` 前缀）；按需读，无守护进程 |
| 后台任务 | 前端 5s 轮询 live 数据（可选 10/30s）；任务快照模式读 `archive/tasks/<id>/csv_window` |
| 启动 | `cd test-platform && ./start.sh`（或 `python3 backend/server.py 8765`）；前端 `http://127.0.0.1:8765/` |

## 2. 后端模块职责

| 文件 | 职责 |
|---|---|
| `server.py` (951 行) | HTTP 路由、参数校验、静态文件、POST 控制分发（见 V2_API_INVENTORY） |
| `monitor.py` (1834 行) | 核心：探针登记表（METRICS，gw6 159 / st1 97 / st2 134 项）、CSV 读取与 1 秒桶重采样（`collect`）、`dama_panel`（DAMA 闭环七面板数据/公式/事件/载波决策）、KPI、导出、ALOHA 对账、引擎日志读取 |
| `platform.py` | 实体发现/状态（进程、netns、CSV 新鲜度）、特权代理调用（`/usr/local/sbin/opensand-platform-agent`，白名单 launch/stop/init-netns/selfcheck） |
| `params.py` (112KB) | profile/topology 参数清单、校验、原子写、备份/恢复、载波参数读写 |
| `warmup.py` | 一键预热（init-netns → SAT→GW→ST 启动 → ping 冒烟），状态机 |
| `tester.py` | iperf3/ping 测试任务（启动、停止、结果采集） |
| `ingest.py` + `parsers.py` | 历史任务归档入库（SQLite metric_point、summary） |
| `verify_monitor.py` | 21 项验收（T1 列登记 / T2 聚合复算 / T3 API 安全），**当前 15/21（见 §6 已知问题）** |
| `dama-carrier-audit.py` | 独立诊断：载波容量池 ↔ 探针 ↔ 逐终端分配对账 |

## 3. 前端结构（V1）

- 顶部：品牌 + 导航（控制台/运行监控/参数配置/业务测试/测试记录/运行诊断）+ 实体灯 + 系统就绪灯
- 页面模块（app.js 内函数）：`renderConsole`（实体启停/预热）、`renderMonitor`（KPI/主图/高级模块/DAMA 闭环）、`renderParams`（profile + 载波 + 网络拓扑参数编辑）、`renderTesting`（iperf/ping 工作台）、`renderRecords`（历史任务）、`renderDiagnostics`（日志/事件/探针诊断）
- DAMA 闭环区块：`#mon-dama` 折叠 details（`renderMonDama` :3688 / `renderDamaBody` :4346），七面板 + 流程卡 + 载波决策表 + 事件表 + 类别状态折叠
- 轮询：`loadMonitorData` 5s（live 模式），与实体/任务状态灯联动

## 4. 数据流

```
引擎(opensand/libopensand_dama) → 探针 CSV（~53ms 行，SAMPLE_LAST/AVG/MAX/SUM）
  → monitor.collect()：按整秒切桶聚合（rate→均值 / state→末值 / count→求和 / maxval→最大；缺失不填充）
  → API JSON（series/status/formulas/events）
  → 前端 ECharts（统一 1 秒时间轴）
特权代理（sudo NOPASSWD 白名单）← platform.call_agent ← /api/console/* /api/warmup/*
iperf3/ping（netns 内）→ tester.py → 结果 JSON + 任务归档 → SQLite（历史记录页面）
引擎日志（/tmp/opensand-launch-*.log、opensandLogs/*/*.log）→ /api/monitor/enginelog、/api/events（SQLite 事件）
```

## 5. 当前运行配置要点（配置真相源：`ethernet2/<实体>/topology_updated.xml`）

- 前向：6000 kbps ACM Standard（wave_form 1-28）+ 4000 kbps ACM Premium
- 返向：2000 kbps DAMA Standard（wave_form 3-4）+ 5000 kbps DAMA Standard（wave_form 5-12）——**多载波配置**；当前生产为单载波运行状态（见 §6）
- ST-1 CRA 500 / ST-2 CRA 100（DAMA_RBDC），rbdc_max 12000 / 10000
- 返向帧长 26.5 ms；符号预算 Standard 组 132500 Sym/帧（量纲修复后）
- 引擎已装 v5.1（2026-11-02 18:14）：含逐终端载波决策探针、phy 物理载波分配/切换/耗尽探针、TTP 扩展时隙计划（slot_start/slots_actual/sym_start/sym_count，**当前仅内存记录未落盘**）

## 6. 已知问题与缺口（V2 必须处理）

1. **verify_monitor 当前 15/21**：T1 有 6 项失败——
   - 新引擎列未登记：`st{N}_allocation.phy_capacity_exhausted_count`、`allocated_phy_carrier_id`（st1/st2）、`phy_carrier_switch_count`（st1/st2）；`st up_return_carrier.received_phy_carrier_id`
   - 幻影登记（CSV 已无此列）：`aloha.{collisions,capacity_drops,rx_bytes,rx_pkts,admitted_bytes}.premium`（ST-2 已切 DAMA，Premium 组消失）、`gse_filtered_bytes.total`
2. **时隙计划未落盘**：TTP 扩展时隙字段仅在引擎内存（PhyCarrier::plan），历史回放需要新增观测探针（SAMPLE_LAST，纯观测）→ 待接入项
3. **容量三口径未分离**：现有 P2/符号面板的"分配占用"是计算值（预算−剩余），与调制效率折算的净有效容量、实际 IP 吞吐未在 UI 层严格三分；V2 信道页必须分开呈现，禁止合并为单一"利用率"
4. P3 公平调度未最终定界 → V2 不提供公平性评分
5. 无 Git 仓库 → 改动前须建立文件级备份（已建 `.temp/v2-backup-<ts>/`）
6. `queue_loss` 原始值为比特（列头 kbits 错标），消费端 ÷1000
7. GW 日志级别 warning → 引擎 INFO 日志（request expired/underflow guard）默认不可见

## 7. V1 兼容边界（本次升级不改动）

- 不修改 `frontend/index.html`、`frontend/js/app.js`、`frontend/css/style.css`（V1 原样保留）
- `server.py` 仅新增静态路由（/v2、/v2.js、/v2.css）与只读 API，不改现有接口行为
- `monitor.py` 仅新增探针登记与只读辅助函数，`dama_panel` 保持兼容
- 不改 DAMA/MF-TDMA 算法、不改生产 topology XML、不改 sysctl、不动实体启停逻辑

> AI生成
