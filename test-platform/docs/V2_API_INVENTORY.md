# V2 API 清单（V2_API_INVENTORY）

> 依据：`backend/server.py` 实测（2026-11-04，运行中服务 8765）。返回均为 JSON；时间 `YYYY-MM-DD HH:MM:SS`（本地 CST）。

## A. 只读 GET 接口

| # | 路径 | 参数 | 返回要点 | 用途 |
|---|---|---|---|---|
| 1 | `/api/console/agents-status` | — | `{agent_authorized, reason, version}` | 特权代理授权状态 |
| 2 | `/api/console/topology-plan` | — | `{init:{...}, ...}` | 网络初始化计划（init-netns 预览） |
| 3 | `/api/console/status` | — | `{ip_forward, netns_present[], entities:[{kind,id,display,conf_dir,netns,running,pid,start_time,netns_ok,csv{path,size_bytes,mtime,age_s},deps[],xml_ok,can_start,block_reasons[]}]}` | **实体总状态（V2 左栏/拓扑主数据源）** |
| 4 | `/api/params/inventory` | — | profile 参数清单（按实体分组） | 参数配置页 |
| 5 | `/api/monitor/entities` | — | `{scopes:[{id,label,running}], live:{gw6:{csv,mtime,live,age_s},...}}` | 监控实体发现 + CSV 新鲜度 |
| 6 | `/api/monitor/data` | `scope=overview|gw6|st1|st2`、`range=<分钟>|time`、`start/end`、`task=<id>`、`groups=<逗号组>` | `{entities:{...series,meta}, kpi, ...}`；1 秒桶序列 | 监控曲线主接口 |
| 7 | `/api/monitor/export` | 同 data + 格式 | 长表 CSV 导出 | 导出 |
| 8 | `/api/monitor/dama` | `range=<分钟>`（默认15）或 `task=<id>` | `{config,series{gw,st1,st2},status{st1_mode,st2_mode,cra_allocated_kbps,rbdc_requested_kbps,rbdc_allocated_kbps,...},formulas{st1,st2,transmission,queue,symbols,vbdc,categories,stale_note},events[],closure,available}` | **DAMA 闭环七面板主数据源** |
| 9 | `/api/monitor/aloha-recon` | `scope=overview|st1|st2`、窗口 | ALOHA 对账 | 随机接入对账 |
| 10 | `/api/monitor/aloha-recon/export` | 同上 | CSV | 对账导出 |
| 11 | `/api/monitor/enginelog` | `entity=gw6|st1|st2|sat0`、`lines`、`keyword`、`file`（launch log 或 engine log） | `{entity,file,scanned_lines,lines[]}` | 引擎日志查看 |
| 12 | `/api/params/topology` | — | `{bands:{gw[],st[]}, waveforms_dvb_s2, timers, advanced, ra_carriers, ra_timeout_floor, roll_off, return_waveform_consistent}`（只读） | 载波/波形/定时器配置 |
| 13 | `/api/params/backups` / `/api/params/carrier/backups` | — | 备份清单 | 参数备份 |
| 14 | `/api/params/diff` / `/api/params/carrier/diff` | `file` 等 | 备份 diff | 参数对比 |
| 15 | `/api/params/nettopo` | — | 网络拓扑参数（advanced_settings） | 网络参数页 |
| 16 | `/api/overview` | — | `{kpis:{total_today,pass_rate,tcp_sender_mbps,tcp_receiver_mbps,udp_mbps,udp_jitter_ms,udp_loss_pct,ping_avg_ms,...}, entities[], ...}` | 首页 KPI 卡片 |
| 17 | `/api/entities` | — | 实体列表（同 console 精简） | 兼容旧接口 |
| 18 | `/api/warmup/status` / `/api/warmup/log` | — | 预热状态机/日志 | 预热进度 |
| 19 | `/api/test/entities` | — | `{entities:[{kind,id,conf_dir,netns,display,ip,ips[],running,netns_ok}]}` | 测试目标实体（iperf 端点 IP） |
| 20 | `/api/test/status` | `task_id` | 任务状态/结果 | 测试进度轮询 |
| 21 | `/api/tasks`、`/api/tasks/<id>` | — | 历史任务列表/详情（SQLite） | 测试记录 |
| 22 | `/api/compare` | 多任务 | 任务对比 | 记录页 |
| 23 | `/api/export` | 任务 | 导出 | 记录页 |
| 24 | `/api/diagnostics` | — | 实体进程/网络/CSV 诊断 | 诊断页 |
| 25 | `/api/probe_live` | `entity=gw6|st1|st2` | `{entity,columns,raw_rows,series[]}`（原始行直读） | 探针实时诊断 |
| 26 | `/api/events` | `limit`（默认约 100） | `{events:[{event_id,ts,entity,level,category,pattern,is_transient,task_id,raw_line,file_path}]}` | **日志事件（V2 右栏数据源之一，SQLite）** |

## B. 写操作 POST 接口（V2 复用，全部要求 confirm 或校验）

| 路径 | 参数 | 说明 |
|---|---|---|
| `/api/warmup/start` | `{confirm:true}` | 一键预热（启动实体+ping 冒烟）；需代理授权 |
| `/api/console/start` | `{entity: sat|gw|stN|sat-gw|all-st|all}` | 受控启动；逐个真实执行并复核进程 |
| `/api/console/stop` | `{entity, confirm:true}`；`all` 逆序一键停止 | 依赖保护（SAT 需下级全停；GW 需 ST 全停） |
| `/api/console/init-netns` | `{confirm:true}`（需变更时） | 重建 netns + 路由 + ip_forward |
| `/api/test/start` | `{kind: ping|iperf3_tcp|iperf3_udp, src, dst, params}` | 启动测试；需代理授权 |
| `/api/test/stop` | `{task, confirm:true}` | 停止测试 |
| `/api/params/validate` / `write` | `{entity, changes, confirm}` | profile 参数写入（自动备份） |
| `/api/params/carrier/validate` / `write` / `restore` | `{changes, confirm}` / `{batch, confirm}` | 四实体载波文件批量写（自动备份） |
| `/api/params/nettopo/validate` / `write` | `{changes, confirm}` | 网络参数写 |
| `/api/params/backup` / `restore` | `{entity, file, confirm}` | 备份/恢复 |
| `/api/ingest` | — | 历史任务重新入库 |

## C. 静态资源

| 路径 | 文件 |
|---|---|
| `/` | `frontend/index.html`（V1） |
| `/style.css` `/app.js` `/echarts.min.js` | V1 资源（白名单） |
| **`/v2`（新增）** | `frontend/v2.html`（V2 单页） |
| **`/v2.js` `/v2.css`（新增）** | `frontend/js/v2.js`、`frontend/css/v2.css` |

## D. 刷新方式

- V1：前端 5s 轮询 `/api/monitor/data`（live 模式可选 10/30s）；DAMA 面板随监控刷新重取
- V2：自管轮询（首页 5s、DAMA 页 5s、拓扑 3s、日志 10s），页面切换即停旧定时器；后端无推送

## E. V2 需要的补充（本次新增，只读）

| 路径 | 说明 |
|---|---|
| `/api/v2/terminals` | 逐终端聚合：入网状态（GW rbdc_max 探针在场=上下文已建）、工作载波（allocated_phy_carrier_id）、C/N、MODCOD、申请/受理/获配、实发/接收 —— 组合 `dama_panel` + `data` 结果，服务端组装 |
| `/api/v2/events` | 事件聚合视图：SQLite 日志事件（level 分类）＋ DAMA 事件（载波切换/申请变化/TTP 状态沿）＋ 测试任务事件；按时间倒序，带 source 字段 |
| `/api/v2/slots` | 时隙时频数据：读 GW CSV 新增探针列 `ttp_slot_start/ttp_slot_count/ttp_sym_start/ttp_sym_count`（引擎 v6 待安装）→ `{available:false, reason:"引擎 v6 未安装"}` 时前端显示未采集 |
| `/api/v2/channels` | 前向/返向信道参数（配置）＋ 实时测量（C/N、MODCOD、吞吐）＋ 三口径容量（理论符号 / 净有效折算 / 实测 IP），逐项来源标注 |

> 注：以上 4 个接口仅读取现有 CSV/配置，不改变任何调度/采集行为；若数据缺失一律返回 `null`/`available:false`，不以 0 冒充。

> AI生成
