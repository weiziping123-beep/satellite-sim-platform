# V2 升级进度记录（V2_PROGRESS）

> **版本：V2.0 冻结版（2026-11-05 15:10）** · 归档：`releases/v2.0/` · 本版为正式交付基线，后续变更须另立版本记录。
> 更新：2026-11-05 14:30 · V2 主开发完成，浏览器验收 6/6 页通过，V1 回归通过，verify_monitor 18/18。
> 本文档记录 11 个阶段任务的实际完成情况与剩余事项。

## 一、阶段完成情况

| 阶段 | 内容 | 状态 |
|---|---|---|
| 1 审计 | 目录/框架/API/页面/探针/实体控制/Git 状态全面审计；产出 V2_CURRENT_ARCHITECTURE / V2_API_INVENTORY / V2_DATA_DICTIONARY 三份基线文档 | ✅ 完成 |
| 2 布局 | 深色顶栏 + 六模块导航；独立 `/v2` 路由（V1 不受影响）；1440×900 与 1920×1080 适配 | ✅ 完成 |
| 3 首页 | 三栏布局（实体/入网/链路 · 前向/返向信道 · 事件/DAMA 摘要）+ KPI 四联块 + DAMA/时隙底栏 | ✅ 完成 |
| 4 拓扑 | SAT-0↔GW-6↔ST-1/ST-2 SVG 拓扑；链路颜色按真实进程/netns/CSV 新鲜度/入网状态判定；节点与链路可点击查看详情 | ✅ 完成 |
| 5 终端 | 逐终端表（编号/MAC/类型/入网/工作载波/C/N/MODCOD/申请/受理/获配/收发）+ 行点击探针级明细弹窗 | ✅ 完成 |
| 6 信道 | 前向/返向分开；严格三口径（理论符号容量 / PHY 折算净有效 / 实际 IP 吞吐）；口径差异黄条警示 | ✅ 完成 |
| 7 DAMA | 申请/受理/获配曲线（双终端）、动态载波选择观测卡（单载波如实标注）、MF-TDMA 空态说明（不用示意图冒充）、容量池时序、资源统计表 | ✅ 完成（时频图待引擎 v6） |
| 8 测试日志 | 测试发起（勾选确认才启用）/最近任务/事件日志（级别+来源筛选）/引擎日志只读尾部查看 | ✅ 完成 |
| 9 数据红线 | 缺失=未采集、离线不伪装 0、全指标带单位、配置/实测/计算三分离、历史带时间范围、RBDC 缺失不写 0、容量口径不合并、应用层≠物理层 | ✅ 落实在各页 |
| 10 技术栈 | Python 标准库 + 原生 JS + 本地 ECharts；后端架构/DAMA 算法/topology XML/sysctl/实体启停逻辑零改动 | ✅ 遵守 |
| 11 回归交付 | 浏览器实测 6/6 + V1 回归 + verify_monitor 18/18；本文档 + API_MAPPING + TEST_REPORT | ✅ 完成 |

## 二、环境事件记录

- **2026-11-05 13:37**：机器再次重启（前一次 11-04 11:09），四实体/后端/netns 全部丢失。
- **2026-11-05 13:57~14:00**：按交接文档标准流程恢复：`init-netns` → SAT→GW→ST1→ST2 按序启动（PID 5899/6052/6440/6494）→ 后端 8765 启动 → verify_monitor 18/18 确认基线。
- **引擎**：v5.1 持久在 `/usr/local`，无需重装；验收证据随 CSV 恢复。

## 三、本次新增/修改文件

| 文件 | 性质 | 说明 |
|---|---|---|
| `frontend/v2.html` | 新增 | V2 单页骨架（顶栏/导航/子栏/弹窗/Toast） |
| `frontend/css/v2.css` | 新增 | V2 全部样式（约 390 行，深色顶栏+白卡片） |
| `frontend/js/v2.js` | 新增 | V2 前端逻辑（约 1180 行，六页路由+图表+交互） |
| `backend/v2_api.py` | 新增 | V2 只读聚合适配层（539 行，4 个 `/api/v2/*` 端点） |
| `backend/server.py` | 修改 | +`import v2_api`、`/api/v2/*` 分发、`/v2` `/v2.js` `/v2.css` 静态白名单（共 3 处小改，其余零改动） |
| `backend/monitor.py` | 修改（前次会话） | dama_panel 新增 phy 探针映射（v5.1 探针登记） |
| `backend/verify_monitor.py` | 修改（前次会话） | v5.1 探针登记更新 + aloha 幻影豁免，18/18 |
| `docs/V2_CURRENT_ARCHITECTURE.md` 等 3 份 | 新增（前次会话） | 审计基线文档 |
| `docs/V2_PROGRESS.md` / `V2_API_MAPPING.md` / `V2_TEST_REPORT.md` | 新增（本次） | 阶段 11 交付文档 |

## 四、未接入指标（如实声明，不冒充）

| 指标 | 原因 | 页面表现 |
|---|---|---|
| MF-TDMA 时隙时频图 | 引擎 v5.1 未注册 `ttp_slot_start/slot_count/sym_start/sym_count` 探针（计划仅在 PhyCarrier::plan 内存） | DAMA 页与首页显示"未采集"+所需探针清单，不用静态示意图替代 |
| 物理载波分配/切换/耗尽计数 | 单载波生产模式下引擎 `buildTTP` 走 legacy 分支，`allocated_phy_carrier_id` 等仅多载波分支 put | 终端页/拓扑/信道/DAMA 页显示"未采集（单载波模式不适用）"并附原因 |
| 公平性评分 | 任务书明确不提供未经定界的评分 | 不存在此功能 |

## 五、后续可选事项（不阻塞交付）

1. **引擎 v6（时隙观测探针）**：在 `DamaCtrlRcs2::buildTtpMulticarrier` 内把 `slot_start/slots_actual/sym_start/sym_count` put 到新探针列 → `/api/v2/slots` 自动切 `available:true` → 前端时频图启用（半开区间 [start,end) 防重叠）。安装仍需用户执行 `sudo bash .temp/install-dama-multit.sh` 类脚本 + 重启实体的操作窗口。
2. **多载波压测窗口**：当前保持单载波生产运行（任务书要求不触发压测）；如需观察物理载波 A→B→A 切换与 exhausted_count，需用户明确授权后另行安排。
3. GW 日志级别现为 warning，INFO 级 DAMA 决策行不落盘；如需查看可在参数配置页调整。

## 六、回退方法

- V2 为纯增量：删除 `frontend/v2.html`、`frontend/js/v2.js`、`frontend/css/v2.css`、`backend/v2_api.py`，并还原 `backend/server.py` 三处小改即可完全回退（备份在 **`/home/zpwei/opensand/.temp/v2-backup-20261104-114227/`**，含 server.py/monitor.py/verify_monitor.py/index.html 四文件；冻结复核：备份 server.py 与当前版差异恰为 V2 三处小改，回退有效）。
- V1（`/`）与全部既有 API 未做任何行为改动；本次重启后 V1 已实测正常（6 导航项 + 主渲染）。

## 七、访问方式

- **V2（新版）**：`http://127.0.0.1:8765/v2`（六页：#/overview #/topology #/terminals #/channels #/dama #/testing）
- **V1（原版）**：`http://127.0.0.1:8765/`
- **启动方式**：后端 `cd /home/zpwei/opensand/test-platform && python3 backend/server.py 8765`（当前以后台任务运行，注册表 `.temp/background-registry-20261105-135955-6575-19315.tsv`）；实体启动走特权代理白名单（SAT→GW→ST 顺序）。

## 八、V2.0 冻结记录（2026-11-05 15:10）

冻结时完整信息见 `releases/v2.0/FREEZE-RECORD.md`，要点：

- **版本控制现状**：全项目（opensand 根 / opensand-core / test-platform）**无 Git 仓库**；版本管理采用 md5 清单 + releases 归档（清单在 FREEZE-RECORD.md 与归档内 SHA256SUMS）。
- **冻结时基线**：verify_monitor 18/18（15:02 复跑）；浏览器验收 7/7（V2 六页 + V1 回归，15:04）；四实体运行（SAT-0 5899 / GW-6 6052 / ST-1 6440 / ST-2 6494）；引擎 v5.1（md5 `bdcd1965…`）。
- **归档内容**：`releases/v2.0/v2.0-code-20261105.tar.gz`（前后端代码 + 生产配置副本 + V2 全部文档）、`shots/`（6 张 V2 页面截图 + 1 张 V1 回归截图）、`browser-test-v2.0.json`（7 项验收结果）。
- **用户既有备份与历史证据全部保留、未做任何清理**：`.temp/v2-backup-*`、`.temp/install-*.sh`、`.temp/phaseA-*-backup`、`DAMA闭环-七面板截图/`、`archive/tasks/`、`opensandLogs/`。
- **后续工作依据**：时隙探针接入见《V2时隙探针接入实施方案.md》（本轮方案稿，未实施）。

> AI生成

---

## 九、V2 多载波模式显示修正与最终归档（2026-11-06 10:00 ~ 10:40）

背景：双载波验证窗口（第八项实施记录）确认 v6 第三态端到端通过后，发现 4 处硬编码"单载波模式"文案在多载波会话下口径错误。本轮仅做界面口径修正与最终归档，不开发新 MF-TDMA 功能。

| 项 | 内容 | 结果 |
|---|---|---|
| 模式派生（后端） | 新增 `v2_api._session_mode/_mode_reason/_phy_note`：模式仅由 GW 会话 CSV **表头结构**派生（rx_from_sat_phy 列注册受 return_multicarrier_mode 门控→多载波；ttp 列无 phy 列→单载波；二者皆无→未知/v5.1），新鲜度由 mtime age（阈值 2.0s）派生；**绝不看探针值**（单/多载波探针值语义不同） | ✅ |
| API 注入 | `/api/v2/slots` 三态、`/api/v2/terminals` 顶层 session_mode + rows.phy_carrier.note 派生；透传 monitor 既有采集的 switch_count/capacity_exhausted（此前前端硬编码"未采集"） | ✅ |
| 前端四态 | v2.js 新增 modeBadge/modeNotice/modeExhaustInfo 纯函数；864 徽标/938 notice/951 tc-note/949+1121 真实值/1127 注释/742 modcod 注，全部由真实模式派生四态：单载波（灰）/多载波（绿）/模式未知（灰）/状态数据过期（橙） | ✅ |
| 单元测试 | `tests/v6/test_mode_display.py` 14 用例：四态判定、表头真实归档 CSV（多载波用例）驱动、探针值不参与判定（防回归锁）、slots/dama 文案断言；`test_slots_api.py` state2 断言同步（13/13） | ✅ 14/14 |
| 浏览器回归 | `tests/v6/test_mode_display_browser.js`：纯函数四态 + 真实页面（生产真实单载波）+ page.route mock 多载波/未知/过期（不改产品代码）；截图 4 张入 `releases/v6-mc-window/frontend-verify/` | ✅ 4/4 |
| 既有回归 | `test_slot_chart_browser.js` 通过；verify_monitor **18/18**；V1/V2/API 全 200 | ✅ |
| burst 调查 | 只读分析 3 条 "burst is not valid"：帧有效但 GSE 解封装零用户载荷→保护性拒绝，无数据损失；全部在 logon 过渡期（详见 `releases/v6-mc-window/burst-investigation.md`）；判定为正常保护机制 | ✅ |
| 最终归档 | releases/v6-mc-window/：evidence（双载波窗口 38MB）+ baseline-nov5-session（54MB）+ frontend-fix（diff+测试）+ production-restore（终验/verify_monitor/md5/ping 任务）+ burst-investigation.md + 双载波验证窗口报告.md | ✅ |

执行限制遵守：未重启 OpenSAND 实体、未切配置、未改 XML/sysctl/调度算法/探针；仅重启平台后端 8765 Web 进程（python 常驻 import，需重启加载新 v2_api；属必要测试操作，与实体无关）。

> AI生成

---

## 十、V2.1 整体视觉架构重构（2026-11-06 16:30 ~ 18:00）

任务书：布局重构 + 统一设计语言 + 8 页重构（不新增 MF-TDMA 功能）。审计确认用户截图对应 V1（`/` 与 `/#/monitor`）：300px 空白根因 = V1 `style.css:23 main{max-width:1440px}` 宽屏居中留白；V2 旧版另有 1006 溢出（min-width:1280px）。

交付（详见 `releases/v2.1/V2.1-交付报告.md`）：

- **新架构**：顶部全局状态栏（四实体 chips）+ 左侧 8 项导航（220px；<1330 收 64px 图标）+ 中央主区（max 1720px）；V2.1 = `/v2`，V1 保留并做 3 处 CSS 布局修复（空白+溢出根因修复，功能零改动）；
- **设计系统**：深蓝导航/浅灰底/白卡 tokens、任务书字号体系（22/16-18/14/12/28-34px）、统一图表配色与图例；
- **8 页**：总览（4 KPI+拓扑 65/事件 35+底部业务）、**运行监控（新增：5 KPI+四大图两列 296px+CSV 导出+DAMA 摘要不折叠）**、拓扑、终端（表+右侧详情面板）、信道（+返向物理载波区）、DAMA（A 闭环五段胶囊/B 多载波/C 时频图主视觉，v6 四态口径保留）、测试管理（+运行控制区：启停/预热二次确认）、**运行诊断（新增：事件+日志+自检）**；
- **回归**：四分辨率×8 页 32/32 无溢出零错；单测 13+14+8；浏览器 4 态+时频图；verify_monitor 18/18；V1 三页零 JS 错；API 全 200；引擎/探针/XML/sysctl 零改动（v6 库 md5 不变）；
- 后端仅 v2_api 增加 phy_count 显示派生字段（表头判别，不动采集）；后端 Web 进程重启两次（与 OpenSAND 实体无关，四实体 PID 全程未动）；
- 回退：`.temp/v21-backup-20261106-163627/`（五文件原样）+ releases/v2.1/diffs。

> AI生成

---

## 十一、V2.1-port：V1 参数配置页 + DAMA 板块迁入（2026-11-06 19:45 ~ 21:45）

任务书：① V1 `/#/monitor` 的「DAMA 资源调度情况」整块搬入 `/v2#/monitor` 替换原 DAMA 摘要卡；② V1 `/#/params` 全部内容替换 `/v2#/channels` 现有内容；③ 取消折叠，打开即展开。

交付（详见 `releases/v2.1-port/交付报告.md`）：

- **方式**：模块化提取——`frontend/js/v2-port.js`（新增 2080 行）= app.js params 段（1493-3037）+ DAMA 段（4340-4762）原样提取 + IIFE 适配层（私有 $/$$/esc/getJSON、V1 签名 postJSON 随段提取、port 自管 monChart/charts、mState 精简版 range/task/damaCharts、modal 注入、25 个 onclick 函数 window 挂载）；业务逻辑零改动，适配仅显示派生层；
- **channels 页**：V1 参数配置四组（01 信道环境/02 终端接入策略/03 前向与返向载波/04 网络拓扑）同屏无折叠 + 默认展开 01 组第一个实体（"打开就是"增强）；写入链路（草稿→校验→差异确认→写入→回读）、备份恢复、实测 C/N 全保留；去掉 5s 轮询（配置页操作后刷新）；
- **monitor 页**：DAMA 板块无折叠打开即渲染（七面板图/逐终端换算链/11 列载波决策表/容量池对账/调度事件明细/口径说明全部迁入）；同窗口轮询不重建（V1 语义）+ `_damaRenderSeq` 并发防护；
- **新增面板独立窗口选择**（显示层）：V1 板块具备 6h/24h 档位而 V2.1 顶栏仅 5-60 分钟，空闲链路下小窗口会永远空态——面板 topbar 补窗口选择（5m~24h，默认跟随顶部，空态时也渲染）；数据同接口真实采样，不生成模拟数据；
- **样式**：`#port-scope` 作用域——V1 style.css 原样加前缀（pc-*/nt-*/dama-*/V1 badge/button/table/modal），V1 中本无定义的类忠实保持无定义；
- **回归**：port 冒烟 24/24（含 6h 窗口六图真实数据渲染、事件表 129 条、草稿→校验→取消零写入）；单测 35/35；verify_monitor 18/18；slot chart 浏览器测试 ok；V2 8 页冒烟 + 四分辨率×8 页 32/32；V1 三页回归通过（app.js/style.css/index.html md5 与 V2.1 基线一致，零改动）；
- **环境如实记录**：本轮发现四实体已全部停止（GW/ST1/ST2 探针停更 ~18:13、SAT ~08:56，非本会话操作）；15-60 分钟窗口如实空态，6h 窗口含停止前真实采样；test_mode_display_browser「真实单载波」3 项因 CSV 过期显示「状态数据过期」（stale 分支既有正确行为，本轮未触碰 modeBadge 逻辑），实体重启后自愈；
- 后端仅 server.py 静态路由白名单补 `/v2-port.js` 3 行（零 API/数据改动）；后端 Web 进程重启一次（8765，job-20261106-205854；与实体无关，全程未启停任何 OpenSAND 实体）；
- 回退：`.temp/v21-port-backup-20261106-194842/`（v2 三文件 V2.1 原样）+ `releases/v2.1-port/diffs/`（含 server.py 反推基线）。

> AI生成

---

## 十二、V2.1-port 追加：V1 业务测试工作台迁入 + 发起失败根因修复（2026-11-06 22:15 ~ 23:00）

- **根因**：V2 发起卡下拉传 conf_dir（gw）vs 后端 tester.validate 只认 netns 名（gw6）→ 发起必败（与实体状态无关；21:56 用户 V1 页发起 ping pass 佐证）。迁移 V1 工作台（正确传参）自然修复；
- **改动**：v2-port.js 追加 testing 段（1016-1490 原样，+494 行，适配 __v2RenderTesting/showNote 挂载点/15 个 window 挂载）；v2.js renderTesting 保留运行控制卡、发起区替换为 port 工作台、删旧发起链；v2.css +68 行 tb-* 作用域样式；
- **验收**：闭环 PASS（发起→归档 done→徽标翻转→组汇总实测值 RTT 523/541ms、丢包 0%）；今晚 6 个真实任务全部发起成功并归档（含 1 个链路瞬断期间 fail_metric 真实记录）；四分辨率 4/4；单测 35/35；verify_monitor 18/18；
- **如实记录**：后端归档 collecting 阶段含 3×5 万行 CSV 全文件逐行解析，停留数分钟为平台既有特性（V1 同）；当晚机器高负载（用户 Firefox 大窗口查询+TeleAgent），8 页冒烟待补；
- 回退：`.temp/v21-testing-backup-20261106-221450/` + releases/v2.1-port/diffs/*.testing.diff。

> AI生成

---

## 十三、V2.1-dama：DAMA · MF-TDMA 页面四区重构（2026-11-07 00:15 ~ 01:30）

任务书三阶段：①数据正确性审计（建立数据来源映射、查明 42 kbps 分配速率差额与容量符号数差额、修复业务状态语义、修正单载波与时频图解释）；②UI 重构为四区（顶部全局概览+KPI、A 调度闭环逐终端表+时序图、B 波形组与物理载波分开展示、C 容量池同口径并列、D 时频图仅真实 TTP）；③九场景回归验收。

交付（详见 `releases/v2.1-dama/交付报告.md`，审计/设计/测试报告在 `docs/DAMA_UI_*.md`）：

- **审计结论**：42 kbps 差额=两级向上取整增益（516→ceil 14 kbit/帧→529、122→4→151，无"其他分配类别"，VBDC 未启用/AVBDC 未实现/FCA 关闭）；容量三口径澄清（全局池 154,584=组0 44,167+组1 110,417，占用 10,720 全在组 1 引擎记账差分，13,110 为前端效率折算近似口径不互算）；closure.active_sts=发送活动判定≠已入网数（分列）；session_mode=表头证据派生。P1-P10 语义问题清单全部定位到代码行；
- **重构**：v2.js DAMA 区段 423→564 行四区重写（信息行+10 KPI/A1 16 列表+A2 两图（GW 分配=cra+rbdc 同秒合并、TTP 虚线、接收半透明）/B1 波形组按组号并列+B2 单多载波分支/C 容量池全局+组池并列不互算/D 仅真实 TTP+终端/载波筛选 chips+超帧切换+slim 空态）；baseLineOption +dashed/opacity 可选字段；v2.css +23 行；v2_api.py 仅 _mode_reason 单载波显示文案 5 行（P8：协议层仍有时隙分配，仅引擎多载波分支写逐时隙计划）；旧 8 函数零残留；`window.__v2SlotChart` 第三参可选向后兼容；
- **验收**：九场景 8 过 + 场景 5（RBDC 受理不足）如实标注未复现（窗口内申请≤13kbps<<CRA 余量无真实不足样本）；四区断言 42×4 分辨率=168/168 零 JS 错误零溢出；单测 35/35+perf、verify_monitor 18/18、slot-chart 兼容 ok、V2 冒烟 8/8、V1 6/6（上轮高负载欠账一并补齐）；
- **过程缺陷**：phy chip 绑定漏 onclick 包装致 forEach 绑定期自调用递归（RangeError 栈溢出，DOM 先写故表面正常）——最小复现抓栈定位修复；另修 C 区 unknown 注记误称单载波等共 5 处（拼接前复查 3+2）；
- **测试方法**：6h 窗口为脚本注入 option（生产 UI 仅 5-60 分钟）；document.hidden 抑制轮询 + AbortController 豁免（实测四路 6h 并行最慢 ~32s 超前端 30s 中止线，生产窗口秒级无影响）；场景 3/7 用 ctx.route 构造 payload（结构与生产一致并自标注）；
- **环境如实记录**：系统 23:43 被用户重启，四实体停止、CSV 停更 23:42:53，全程未启停任何实体；后端 Web 进程按平台模板重启 3 次（性能基线恢复，与实体无关）；测试归档 `releases/v2.1-dama/`（diffs 616+23+5 行、7 张截图、baseline 三文件）；
- 回退：`releases/v2.1-dama/baseline/` 或 `.temp/dama-backup-20261107-002304/`（三文件拷回 + 重启后端）。

> AI生成

## 十四、V2.2-LoadAwareCarrier：链路质量+负载联合感知载波选择（引擎+平台，2026-11-08）
- **引擎**（树内构建零警告，未安装生产·红线）：`dama/` 新增 3 个 header-only 策略头（CarrierSelectionStrategy 接口 / LegacyModcodCarrierSelection=v5 逐字迁移 / JointLinkLoadCarrierSelection=两级联合感知+滑动窗口）；DamaCtrlRcs2 六处集成（探针×2/顶部钩子/上调段策略化替换 62 行/4 新方法 ensureStrategyReady·ensureJointMapping·observeJointLoads·terminalAllocatedSymLastSf/createTerminal 联合落位+轮询回退）；SpotDownward 6 参数注册+注入（profile.xml network 块，缺省 legacy_modcod 零行为变化）；Makefile.am 零改动（断言锁定）；位序双射 group_id==phy_id + V1-V6 启动校验门 + 失败回退 Legacy 绝不静默降级（status 探针码表 -2/-1/0-6）；
- **实现期修复的真实缺陷**：①触发阈值 IEEE 边界（0.35−0.30=0.049999… 拒触发）→ 算法 ε=1e-9 容差；②getFmtIds() 返回临时 list——两次调用 begin/end 跨对象迭代 UB → 物化后比对；③time_sf_t 提升符号比较警告 → 显式 cast 保持 v5 同值语义零警告；
- **平台**（全部纯新增）：params.py +6 可编辑参数+联合生效预检警告；monitor.py +2 序列键（ttp_sym_count 符号记账）；v2_api.py 新增只读聚合端点 `/api/v2/dama/carrier-strategy`（configured/session/engine 三层分离·五态推导·负载面板 v6 真实符号聚合·策略内部量如实不可用）；前端 DAMA 页新增 E 区（策略配置+五态徽标+负载监控两卡，validate→confirm 二次确认流复用 params 写入链，轮询防清空契约，四分辨率零溢出零 JS 错误）；
- **测试**（全绿）：策略 32/32（T1 五千例随机对照零偏差）、配置链 20/20（真实注册链含 Plugin::loadPlugins）、静态红线 15/15、写入链沙盒 6/6（生产 XML md5 前后不变）、浏览器 34/34、性能 0.03µs/SF（0.0001% 预算）；v6 回归 8/8+13/13+perf（纯新增断言按惯例更新为 LA 已知修改区白名单）；模式显示 3/4（唯一失败=预存数据依赖：mock 多载波耗尽探针在当前单载波会话为空，非本轮回归）；
- **NOT TESTED-live**（引擎未装·红线）：ensureJointMapping 实机路径/T2 实机映射/T9 迁移端到端/探针列全链——补验计划 05 §六；
- **环境如实**：四实体用户运行中全程未动（CSV 持续更新）；生产库仍 v6、生产 XML 未改、引擎未安装——页面 E 区如实显示"未启用"+"引擎探针未上报"；后端按平台模板重启 1 次加载新代码；chromium 缓存被清理经 npmmirror 镜像重下（v6 浏览器路径基线 1248→1254 同步）；
- **交付**：`docs/LoadAwareCarrier/01-07`（7 份）+ `releases/v2.2-loadaware/`（diffs 840+1370 行、5 截图、baseline pre 6+post 平台 5、evidence 8 份、交付报告）；验收入口 http://127.0.0.1:8765/v2#/dama（E 区）；
- **回退**：配置切回 legacy_modcod 即恢复 v5 行为；引擎 .bak 恢复（test_loadaware_static.test_production_lib_installed_baseline 兼作回滚验证器，部署后改断言生产基线与 .bak 链在位）；源码 `releases/v2.2-loadaware/baseline/pre/` 拷回+删 3 新头；部署步骤与授权清单见 07 文档。

> AI生成

---

## 第十五节 · V2.3 TerminalLifecycle（2026-11-09）：终端实体动态新增/删除与全生命周期管理（阶段 A 交付）

- **审计先行**（doc 01）：六层资源模型（配置目录/XML 身份/netns+veth+tap/GW 注册/运行时上下文/平台注册）；GW 识别=infrastructure terminals（SARP+spot）启动时读入→**新增终端必须重启 SAT/GW**；引擎 logon 路径运行时全动态（FMT/DAMA/探针）但 SARP 缺失则 IP 业务不通；真实 ST 无 logoff 发送代码→**删除后 GW 侧 CRA 残留至重启**（UI 如实标注）；历史路径 /home/zpwei/projects/ethernet2 不存在（以 ethernet2/ 为准，无 st3 目录）
- **实现**：terminal_registry.py（注册表/状态机/8 步新增/4 步删除/锁/审计/失败自动回滚）+ config_gen.py（身份四方查重/ST-2 基线生成/文本精确关联编辑/G5 类别校验/归档撤销）+ agent v1.4.0（add/del-st-netns 单实体网络动作，失败逆序回滚，**生产安装待批**）+ monitor/platform/v2_api/tester/前端 20+ 处硬编码动态化（st1/st2 行为逐字保留零漂移）
- **测试**：离线 183/183（config_gen 31+registry 38+agent 静态 28+浏览器 20+verify_monitor 18/18 不降+slots 13+mode 14+slot 浏览器）；v6 mode 浏览器 30/34——4 项数据新鲜类断言因用户已停全部实体 4.7h 不可满足（mode 判定代码零改动，环境态非回归）；**测试驱动修复 4 缺陷**（ET 格式漂移→文本编辑/归档同名互覆→父目录前缀/st_assignment 插入点不对称→锚点修正/拓扑连线清理标记）
- **红线**：生产 ethernet2/引擎/实体/sysctl/代理安装版全程零触碰（沙盒隔离验证）；Premium 无返向载波在生成前拒绝；ST-1 雨衰不复制
- **环境变化**：用户于 09:05 停止全部实体并清空 netns——平台如实显示未运行；**当前全停状态是冷启动最佳批准窗口**
- **交付**：docs/TerminalLifecycle/01-08（8 份）+ releases/v2.3-lifecycle/（baseline 5+diffs 1330 行+evidence 7+screenshots 4+清单+报告+md5）；验收入口 http://127.0.0.1:8765/v2#/terminals（新增终端向导/生命周期注册表/拓扑动态）
- **待批**：① sudo install 代理 v1.4.0 ② 界面新增 ST-3+冷启动序列 ③ T3-T7/T9 生产验证 ④ 与 LoadAwareCarrier 安装合并同窗口；**回滚**：见 doc 08 三重方法

> AI生成

---

## 第十六节 · V2.3 TerminalLifecycle 阶段 B（2026-11-09 17:58 ~ 2026-11-10 16:00）：生产执行与验证完成

- **批准与执行**：用户批准①全程执行②合并安装 LA 引擎③保留 ST-3 在线。引擎安装 11-09 17:58（dama e043c4b3 + opensand e68bde90，用户手动；软链误指 .bak 由用户 `ln -sfn` 修复，三条解析链核对）；ST-3 配置 17:06 十一步入册；冷启动一次调用 SAT→GW→ST-1→ST-2→ST-3 全起；**代理 v1.4.0 未安装（如实：生产仍 v1.3.0，add/del-st-netns 不可用，netns 由 init-netns 全量路径覆盖）**
- **生产验证全 PASS**：T3 入网（GW 日志 Logon ST3 双向两次、24 st3 探针列、CRA 122/rbdc_max 10000/carrier_group_id 1）；T4 ping 10 发 6 收（前 4 包 ARP，RTT min/avg 1046/1603ms）/UDP 465K 0% 丢包/TCP 1.47M↔592K；T5 返向 UDP 800K→746K 0% 丢包 + 换算链同窗口分配峰值 2145kbps（CRA122+RBDC2023）↔ ST TTP 2150.9kbps（+0.28% 取整增益）；T7 并发接收 373+373K、并发返向 459+285K 全部 0% 丢包；T6 如实（单载波逐时隙需多载波）；T9 由 11-10 08:34 系统重启天然验证（netns 全丢→init-netns 重建 5 个含 st3、注册表持久、ST-3 重新 logon）
- **阶段 B 缺陷 4 项全部修复**：①LOG_FOLDER 推导少一层目录（config_gen 继承基线 path_local + validate 5b 对账 + 回归闸，修复归档 st3-fixlogpath-20261110-094214）②沙盒测试误杀生产 ST-3（09:41 事故；platform.ETHERNET2 env 覆盖 + apply_delete /proc 归属守卫；09:52 ST-3 重新 logon）③make install 软链指向 .bak 旧库（用户修复）④`_detect_la_probes` 表头空单位后缀 `" ()"` 漏检致 E 区误报"引擎未装"（按 monitor 同口径 rsplit 修复，E 区 34/34）
- **测试终态全绿**：config_gen 33 + registry 38 + agent 28 + verify_monitor 19 + mode 14 + slots 13 + engine 8 + loadaware 15 + params_write 6 + perf + 浏览器 20/20（B5 等待实测 4836ms 如实记录）+ mode 浏览器四态全过 + slot 浏览器 ok + E 区 34/34；部署态断言更新（引擎/loadaware 生产基线 e043c4b3 + 两级 .bak 链；mode stub 按 ST_KEYS 动态）
- **证据**：`releases/v2.3-lifecycle/evidence/stage-b/`（T3/T4/T5/T7/T9 原始输出 + T5 换算链 + stage-b-summary）；截图 prod-3st-topology-online/terminals-online/overview/dama
- **当前生产态**：五实体全运行（SAT/GW/ST-1/ST-2/ST-3），三终端已入网，后端 8765 在线（job-20261110-153708，pid 16727，含探针解析修复）
- **回滚**：引擎 .bak 链（`.bak-20261109-175800` v6 / `.bak-20261105-171457` v5.1）+ 软链核对；平台代码 `releases/v2.3-lifecycle/baseline/` 拷回；配置 legacy_modcod 即 v5 行为。详见 doc 08

> AI生成

---

## 第十七节 · 特权代理 v1.4.0 安装（2026-11-11 10:21）：单终端 netns 动作能力就位

- **执行**：用户在其终端运行幂等脚本 `sudo bash /home/zpwei/opensand/.temp/install-agent-v1.4.0.sh`（源 md5 82a17f20 双校验 → v1.3.0 双备份 → install root:root 0755 → 装后 selfcheck）。通道记录（如实）：pkexec 图形授权两次 180s/150s 超时未完成，转用户终端执行；期间生产零触碰
- **核验全过**：生产 v1.4.0（md5 与源一致、21911 字节）；`sudo -n` 平台同源路径 selfcheck → `{version 1.4.0, euid 0}`；动作白名单 add-st-netns/del-st-netns 在场；平台 `/api/console/agents-status` installed/authorized=true；新增向导（已给出下一身份 ST-4/tal 4/MAC 05/18.5）与删除预览（st3）的版本门均由 agent_version_low 转为放行；agent 静态断言 28/28
- **能力变化**：新增终端后无需 init-netns 全量路径（解除"全部 netns 缺失才可建"限制，单实体补建）；删除终端的 netns 清理可由平台执行
- **回滚**：`sudo cp /usr/local/sbin/opensand-platform-agent.bak-v1.3.0-20261110 /usr/local/sbin/opensand-platform-agent`（双备份：系统路径 + releases baseline）
- **环境如实**：系统 11-11 08:38 又一次重启——实体全停、netns 全丢、后端消失（与 T9 同场景）；后端已按平台模板恢复（job-20261111-102505）
- **冷启动恢复已执行**（用户批准窗口"代执行启停（经特权代理）"，11:15 完成全量恢复）：`/api/console/init-netns` 一次全建 5 netns → `/api/console/start {"entity":"all"}` 五实体 verified_running=true（sat 5020 / gw 5058 / st1 5099 / st2 5139 / st3 5179）→ 三终端 logon 双向（11:15:32/33/34）→ 实时判定 3×已入网 → 端到端 ping st1→st3 **PASS**（T20261111-134346-web）；证据 `evidence/stage-b/T9-recovery-20261111.txt`
- **记账差异如实**：生命周期注册表 status 无自动推进代码路径（create=已配置/delete=已删除），ST-3「在线」为阶段 B 人工推进、ST-1/ST-2 保持入册初始值「离线」——页面权威显示为终端行实时判定（3×已入网），与 11-10 T9 证据一致，非本次回归
- 文档同步：doc 08 §2.2 改为已执行实录（含核验表与通道记录）

> AI生成

---

## 第十八节 · 运行监控动态终端与平台性能修复（2026-11-11 ~ 11-12）：ST-3 全区域显示 + 轮询子进程风暴根治

- **用户诉求**：新增的 ST-3 在「运行监控」页四张主图（前向业务速率/返向业务速率/链路 C/N/链路 MODCOD）不显示
- **根因（前后端双硬编码 + 平台性能缺陷）**：
  ① `server.py /api/monitor/data` overview 实体清单硬编码 `["gw6","st1","st2"]`——新增终端数据根本不随总览下发（阶段 A 漏改）；
  ② V1 监控页前端多区域硬编码 `["st1","st2"]`（四主图/KPI/DAMA 七面板/折叠模块/对账下拉/导出/控制台对账卡）；
  ③ 平台级：控制台页每 10s 轮询时**每标签页每次真实 spawn ≈7 个子进程**（`sudo selfcheck` + `ip netns list` + `ps`，console_state 在 agents-status/console-status/warmup-status 三处被调），fork 在 GIL 内拷页表，多标签页并发烧满一核 → SQLite 轻端点饿死（terminal-registry 实测 12.8s）→ 终端页测试从 20/20 跌至 3/11；更早无缓存时期 monitor/data 三终端计算 ≈5s > 5s 刷新间隔，无界线程池 9 分钟堆积至 RSS 4.6GB/115 线程
- **修复**：
  - 前端 app.js 全量动态化（monStKeys/monStColor/monStName/monEntExtend；色环与 v2-port `_EXTRA_ST_COLORS` 同源，ST-3=#0891B2）
  - 后端 4 处硬编码改 `monitor_mod.ST_KEYS` 动态（overview/export/aloha-recon×2）
  - **读写分离 TTL 缓存**：`agent_status` 15s / `console_state` 3s（轮询读缓存；启停/init/test/warmup 门控与 verified_running/verified_stopped 复核强制 `fresh=True`，动作语义不变）；monitor/data live 缓存 3s/8 键 + 计算互斥；`BoundedThreadingHTTPServer`（16 worker 超额即断连）；favicon 204
  - **访问日志**：`.temp/access.log`（时长/状态码/断连 -1，4MB 轮转）——性能问题今后可直接归因到端点，不再靠外部计时猜测
  - 新增回归测试 `test_monitor_page_browser.js`（17 检查项）+ 修复测试 FATAL 路径浏览器泄漏
- **验证（全部真实输出）**：监控页 17/17（四主图含 ST-3：前向 3 系/返向 4 系/C-N 6 系/MODCOD 3 系；KPI/对账下拉/单实体视图/DAMA 面板均含 ST-3；零 JS 错误）；终端页 20/20 恢复（实体运行态，节点状态如实「运行 · CSV <1s」）；控制台对账卡 4 张含 ST-1/2/3；Python 套件全绿（config_gen 33/registry 38/agent 28/slots/mode/perf/engine/loadaware）；热路径 console/status、agents-status <1ms，terminal-registry 8ms；截图 `screenshots/monitor-overview-3st.png`/`monitor-st3-view.png`/`monitor-dama-3st.png`/`console-recon-3st-20261112.png`
- **T10 第二次天然重启恢复（11-12 11:35 系统重启）**：用户批准窗口内经代理恢复——init-netns 重建 5 netns → SAT ok → **GW SIGSEGV（缺陷 12：SONAME 软链 12:13 再次指向 .bak 旧库，doc05 缺陷 7 复发）** → 用户终端重指软链（18:06:46）→ GW/ST-1/ST-2/ST-3 全部 verified_running=true → 三终端 logon 双向（18:09:10/11/12）→ ping st1→st3 **PASS**（T20261112-181048-web，10/10 包 0% 丢包，RTT avg 1369.963ms）
- **根因加固**：`.temp/install-loadaware-engine.sh` 增 [4/5] SONAME 软链自愈步（`ln -sfn` 归位 + readlink 断言，防 make install 升级再留坏链）
- **证据**：`releases/v2.3-lifecycle/evidence/stage-b/T10-recovery-20261112.txt`；当前生产态五实体全运行、三终端已入网、后端 8765（job-20261112-143457-8684-2091）
- **如实遗留**：V1 参数页/探针浏览/事件过滤仍硬编码 st1/st2（本轮范围外，V2 已动态）；注册表 status 记账字段无自动推进（页面实时「已入网」为权威）；GW CSV 跨重启追加不清理（≈118MB，尾块快路径不受影响，容量治理另立）
- **回滚**：阶段 C 改动按 `fix 2026-11-11/12` 注释逆向（doc 08 §3.2.1 逐文件清单）；引擎/软链按 doc 08 §3.1（软链必须指向当前 .so.0.0.0）

> AI生成

---

## 第十九节 · netns 动作页面化（2026-11-13）：新增/删除终端彻底免命令行

- **用户诉求**：此前新增/删除终端需用户在终端手敲 `sudo /usr/local/sbin/opensand-platform-agent add-st-netns 4` 等命令，操作链有断点
- **核实**：控制台已有「按序启动全部/逆序停止全部」按钮（重启步骤本就页面内），唯一断点是 add/del-st-netns 无界面入口（代理 v1.4.0 白名单动作从未接平台端点）
- **实现**：
  - 后端新增 `/api/console/{add,del}-st-netns`：confirm 门控 + 沙盒守卫（OPENSAND_ET2 一律拒绝，防误杀类事故）+ add 限已注册未删除/del 限 tombstone + tal 1~254 范围 + 幂等预检（目标态已满足直接 skipped，省 sudo；agent 层 add 对已存在 netns 返回错误，平台层补齐端到端幂等）+ netns 实测复核
  - 前端生命周期表：tombstone 行「清理网络」按钮、恢复计划 netns 缺失行「补建网络」按钮（确认弹窗→执行→结果含实测复核与下一步指引）
  - 顺带修复缺陷 14：预览「重启影响面」写死 ST-1/ST-2、关联编辑写死 {gw,sat,st1,st2}、agent_actions 写死 3——三处按目录现有 ST 动态化
  - pending_production_ops 批准清单文案全部指向页面按钮（含控制台启停链）
- **验证（真实输出）**：守卫 5 分支（400×3/404/活动终端 del 拒绝）；幂等 skipped 实测（add st1 已存在→跳过未起 sudo）；预览动态（restart=['SAT-0','GW-6','ST-1 / ST-2 / ST-3','ST-4']、assoc_edits 含 st3、agent_actions=4）；终端页 20/20 零 pageError；registry 38/config_gen 33/agent 28 零回归；截图 wizard-preview-netns-ui-20261113.png
- **如实说明**：两按钮为条件渲染——当前生产 netns 全在且无 tombstone，故暂不显示；完整点击链路由 API 实测覆盖，下次新增 ST-4/重启后重建场景即页面实操
- **文档**：doc 05 §7（缺陷 13/14）、doc 07 §6、doc 08 §2.6、修改文件清单阶段 D

> AI生成
---

## 第二十节 · 空白带填充与审计修复（2026-11-14）：ldconfig 根因闭环 + GW CSV 事故如实记录

- **用户诉求**：终端管理页「终端清单/终端详情」与生命周期注册表之间的空白很难看
- **排查**：1366/1440 下详情卡 966px（23 字段 × 2 列）vs 清单卡 255px，左列下方 ~700px 竖向空白；1006 及以下两卡堆叠无此问题。顺带发现审计卡自上线起恒空（库里实有 4 条记录）
- **缺陷 15（审计恒空）**：`v2_api.py` 顶层缺 `import json`，视图内 `json.loads` NameError 被 `except Exception` 吞掉 → recent_ops 恒 `[]`。补 import 后 API 实测返回 4 条（st1/st2 入册、st3 注册/创建），页面审计表 4 行显示
- **缺陷 16（空白带）**：清单卡 `align-self:stretch` 与详情卡等高 + 清单卡内新增「选中终端 · 实时走势」ECharts 图（数据源 `/api/monitor/data?scope=stN&groups=kpi,fwd,link`，kpi 组强制纳入 rx_delivered.rate / l2_to_sat_after_sched.total / phy.total_cn 三序列；窗口无样本如实空态不虚构；实例随选中联动 + 页面重建回收 + resize 自适应）。1366/1440 两卡底部对齐 966=966，走势区 661px；实体运行态三曲线 237/237/238 点渲染
- **软链复发根因闭环（缺陷 12 终章）**：第三次复发精确锁定 **unattended-upgrade 升级 libc-bin → ldconfig 重扫 /usr/local/lib → .bak 备份 ELF 同 SONAME 后扫描胜出**（10:37:24-25 升级与软链被改同秒；11-12 12:13 同因；11-13 无 apt 未复发）。根治：.bak 移至 `/usr/local/lib/opensand-backup/`（子目录不扫描）+ 软链归位（用户 11:05 执行）；安装脚本备份目标同步迁移；测试新增红线 `test_ldconfig_scan_dir_no_backup_elf`
- **GW CSV 数据事故（如实记录）**：11-14 10:44 软链仍坏时用户启动 GW → 崩溃前用旧库 188 列表头重写 gw6_0.csv（118MB → 10KB）。verify_monitor「无虚构登记列」当即捕获。ST 三份 CSV（各 ~117MB）/任务快照/归档幸存；软链修复后 GW 重启以 190 列正确表头重建，verify_monitor 恢复 19/19。探针表头变化时引擎重写 CSV 的行为已记入 doc 08 §2.7
- **第四次恢复（用户批准）**：GW pid 12666 + ST-1/2/3（12734/12775/12816）全 verified_running=true，三终端 logon（12:26:29/30/32），四 CSV live
- **验证**：终端页 **22/22**（20→22：新增审计 ≥1 行 + 走势区断言）、监控页 **17/17**、verify_monitor **19/19**、loadaware **16/16**（15→16 红线）、registry 38 / config_gen 33 / agent 28 / slots / engine 全过、零 pageError；截图 terminals-trend-filled-20261114.png / terminals-trend-filled-1006-20261114.png
- **文档**：doc 05 §8（缺陷 15/16 + 根因闭环 + 数据事故）、doc 07 §7、doc 08 §2.7/§3.1、修改文件清单阶段 E

> AI生成

## 第二十一节 · DAMA/MF-TDMA 页面 V2.2 五标签重构（2026-11-14）

- **任务**：页面整体信息架构重构与交互升级（docs/DAMA_UI/01-07 七文档交付）：A-E 五区单页 → 五一级标签（调度总览默认/终端资源/载波与资源三子标签/载波选择策略/专家诊断），功能等价保留、数据不丢失、指标不混算
- **审计先行（01 文档）**：复用 11-06 逐指标对账基线增量更新至 3 终端+5 API+E 区；定位 5 项状态矛盾（顶栏 60s 与页面 2s 双口径并存/已入网判定不含新鲜度/D 区"已注册无计划"与"过期"并存/C 区无三态区分/KPI 聚合部分缺测退化）与 10 项动态终端硬编码（**A2/D 区硬编码 st1/st2——生产 ST-3 曲线与计划实际缺失，当前页面即可复现**）
- **统一状态机（03）**：7 态（正常/离线/未注册/已注册无数据/数据过期/有效数据/状态未知）+ 优先级 过期>离线>未注册>已注册无数据；9 组概念口径全局统一；顶部单一权威数据状态徽标
- **实现**：v2.js 2348→3001 行（五标签骨架+调度总览六 KPI/闭环六阶段卡可点击弹明细/9 列简表行展开/底部事件·业务·新鲜度三卡；终端资源简表+17 字段详情+两图动态系列+16 列总表折叠保留；B1 增支持 MODCOD 集合（topology 波形表区间解析）；C1 增采样时间戳/C3 折叠；D 区 state_effective 优先级+全动态 chips/图例/颜色；E 区七态+前置清单 6 项+高级参数折叠；专家诊断 10 分节含 GW CSV live 190 列表头与 5 API 原始 JSON）；v2_api.py 只读适配（state_effective/gw_data_stale/checklist——joint_mode_status=-1 经引擎源码核实为探针注册先行占位非位序失败，如实标"无法验证"/modcods/新增 dama_raw 端点，server.py 零改动）
- **性能根治（发现并修复）**：一次轮询 4 端点各自全量扫描同窗 CSV，GIL 串行化单轮 ~7s 超过 5s 轮询间隔 → 请求雪崩（access.log 实测 terminals 11.2s/channels 13.0s）。monitor.py dama_panel 改 3s 桶读缓存 + **single-flight 并发合并**（同桶并发 miss 不再各自开扫）：**首帧 13s → 1.75s**，稳态 ≤1.5s/请求；数据仍为真实扫描值，stale 判定按 mtime 实时计算不受缓存影响；前端配套在途防重叠 + events 仅总览标签隔轮（≈10s）
- **验证**：新增专项 test_dama_v22_browser.js **89/89**（含状态机四场景 mock：过期优先级不再与"已注册无计划"并存/离线优先级/多载波三终端 ST-3 色 #D97706/顶部"部分指标过期"；四分辨率×五标签 20 组合零溢出零错误）；既有套件全绿零回归：e_zone **37/37**（入口更新+3 新增）、mode_display 四态、slots 13/mode 14/engine 8/loadaware 16/params_write 6/registry 38/config_gen 33/agent 28/终端页 22/监控页 17——**合计 245 项零失败**
- **如实声明**：多载波真实分支（B2 逐载波卡/D 真实多载波计划/策略运行态）当前生产为单载波无法验证，S3 受控 mock 验证渲染逻辑并已在 06 报告标注；**范围外发现**：V2 监控页（/v2#/monitor）四主图/KPI/导出仍硬编码 ST-1/ST-2（11-11 缺陷 9/10 修复对象是 V1 页），ST-3 在 V2 监控页缺失——属任务书修改范围外未动，待用户决策
- **回滚**：releases/v2.2-dama/baseline/ 四文件精确基线（monitor.py 为反推生成并校验）+ md5sums + 07 文档文件级回滚步骤；新旧对比截图 6 张（old-vs-new/：11-07~12 旧 A-E 单页/E 区/D 区 state3 vs 新五标签）

> AI生成

## 第二十二节 · 运行监控页 V2.2.1 动态终端适配（2026-11-14）

- **任务**：第二十一节如实报告的范围外缺陷获正式授权修复——V2 运行监控页（/v2#/monitor）四主图/KPI 求和/CSV 导出硬编码 ST-1/ST-2、ST-3 缺失（11-11 动态化修复对象是 V1 app.js，V2 未同步）
- **审计先行（docs/V2.2.1/01）**：7 处硬编码定位（KPI `["st1","st2"]` 求和 L786-787/四图 s1-s2 取数/CSV 13 序列写死），改前四图系列名实测取证；后端逐项验证**已全动态**（entities 目录发现、kpi 逐终端映射、dama gw stN_* 探针、3s 缓存两处齐备）→ **纯前端修复、零后端改动零重启**；附带发现范围外同类缺陷 4 处（总览页返向聚合漏 ST-3 属数据口径缺陷/总览 KPI 注脚/诊断页日志下拉/拓扑页文案），如实报告未擅改
- **实现（02）**：v2.js 3001→3073 行——终端枚举唯一来源 entities 目录发现（真实 terminal_id 直出不归并）；配色 **stN→PALETTE[N-1] id 稳定**（与 DAMA 页同序，ST-3 橙 #D97706）；GW 专属系列改深板岩 #334155 分色；返向图/MODCOD 图同终端双系列同色线型区分（实发实线 vs GW 收虚线；返向决策实线 vs 前向所需虚线）——数据来源不混用；**notMerge 智能策略**（系列集合变化才全量重建清旧系列，稳态合并保留框选缩放，优于 DAMA 页每轮 notMerge）；四态诚实呈现（缺测不画零线→信息行「未采集/离线」枚举/真实零如实显示实测全零）；KPI 逐终端部分求和+「计入 X/Y」角标+逐台末值 note+st_number/st_online 双口径并列；CSV 导出逐终端模板化（ST-1/2 列名逐字向后兼容）并补齐 fwd_gw_total_kbps 与 modcod_stN_required（导出=页面图表）；baseLineOption 增 gridTop 参数与 legend.data 显式化（缺省行为不变，全站回归零影响）；新增 __v2MonReload 测试钩子
- **验证**：新增专项 test_v2_monitor_dynamic_browser.js **98/98**（T1 单终端/T2 双终端与改前等价/T3 生产真实三终端含 tooltip/图例/配色/信息行/T4 四终端免改码+颜色不漂移+gridTop 自适应/T5 离线「计入 2/3」+名单/T6 部分缺失+CSV 中段缺测留空+整序列不造行/T7 无窗口采样不画零线/T8 增删自动纳入与 notMerge 清理/T9 生产真实导出 21 序列+BOM+文件名/四分辨率溢出与 JS 错误零）；T10 V1 监控页 17/17；既有全绿零回归：DAMA V2.2 **89/89**、终端页 22、e_zone 37、v6 浏览器两套、Python 九套（engine 8/mode 14/slots 13/perf/agent 28/config_gen 33/registry 38/loadaware 16/params_write 6）——**合计约 360 项零失败**；首跑 4 失败中 3 处为测试自身错误（T5 期望值/T8 phase 路由/legend 断言方式）已修正并全量重跑，未删断言未放宽标准
- **真实数据佐证**：GW standard 0.5 kbps 与 ST-3 交付 0.56 kbps 同秒尖峰（20:00:23/20:09:07）双端口径吻合；ST-3 四图序列 900+ 真实样本；空载真实零如实显示
- **交付**：docs/V2.2.1/01-04；releases/v2.2.1-monitor/（baseline 三文件、screenshots 22 张含 old-vs-new 12 张、修改文件清单、md5sums）；基线 v2.js md5 732036e3…，改后 09706967…，回滚 ≤1 分钟（cp 基线 + Ctrl+F5）
- **如实声明**：四台以上终端仅受控 mock 验证渲染（生产三台在册），真实四台窗口待部署后验收；范围外 4 处同类缺陷（总览页返向聚合为数据口径缺陷）待用户决策；页头 SAT-0 黄色为 11-14 恢复后已知预存状态（sat0_0.csv 5 字节表头）

> AI生成

## 第二十三节 · 全平台动态终端一致性收尾 V2.2.2（2026-11-14）

- **任务**：第二十二节交付时报告的 4 处范围外同类缺陷获正式授权修复——总览返向接收聚合硬编码 st1/st2（数据口径缺陷）/总览 KPI 注脚与拓扑摘要 C/N 漏 ST-3/诊断页日志实体下拉缺 ST-3/拓扑页固定文案；并审计顺带修复 3 处潜在缺陷（`ch.foreward` 拼写致链路弹层 C/N 恒未采集、enginelog 参数名错位致 V2 行数选择与关键词过滤自上线从未生效、init-netns 弹窗文案与代理实际行为不符）
- **审计（docs/V2.2.2/01）**：八页面逐页读码 + API 实测形状核对，产出分类清单——**A 类错误硬编码 8 处**（前端 F2/F3/F4/F5/F7/F8 + 后端 B1 + 参数错位 B2）全部修复；**B 类合理引用**（新增终端模板的 ST-2 历史事实/注释）与 **C 类良性默认值**（termSelected 回退已有）如实记录不机械替换；确认拓扑节点/rebuildTopoStNodes、终端管理、信道管理、DAMA、监控四页已动态零改动；**删除终端历史不丢失机制核实**（terminal_registry `history_kept` 保留 opensandLogs CSV/log，本轮零触碰）
- **实现（02）**：v2.js 3073→3120 行——返向接收聚合分母=dama.config.sts 会话在册（空时回退扫序列键）、分子=有非空 rx_from 序列者、缺测追加「计入 X/Y 台（缺 ST-N）」不补零；KPI 注脚按 cs.entities 拼接；拓扑摘要 C/N 按 cn_by_st 逐台；拓扑节点弹层补注册表 MAC/IP（dev/emu/tap，/api/v2/terminal-registry 既有端点，失败降级）；日志下拉注册表动态生成（全部实体/固定 GW/SAT/在册/已删除·历史）；`foreward→forward`；init-netns 文案改实体发现口径。**后端仅 server.py enginelog 一处**（任务书授权的必要数据适配，其余全部复用既有动态端点避免重复实现终端识别）：白名单 stN(1-254) 纯数字模板构造（st1/evil、st0、st999 实测 400 拒绝）+ entity=all 文件存在性发现聚合（逐实体前缀）+ keyword|q、lines|limit 双兼容（保 V1 与对账入口零破坏）+ limit 上限 200→500 对齐前端
- **后端重启**：rev4→rev5（PID 46944，注册表 job-20261114-211214-46940-29931 已记录；第一次误在根目录启动退出码 2 亦如实记录）；五实体全程未动，重启窗口仅控制台数秒不可用
- **验证（03）**：新专项 test_v222_consistency_browser.js **85/85**——生产真实三台 38 项（含节点弹层 IP 192.168.100.4/MAC 00:...:04 与注册表一致、ST-3 链路弹层 C/N 7.58 dB 恢复真实值、ST-3 日志可读、关键词过滤首次生效）+ 受控 mock M1/M2/M4（1/2/4 台免改码）/M5 部分缺测「计入 2/3 台（缺 ST-3）」/M6 已删除终端历史选项与如实空返回 + 四分辨率三页零溢出零 JS 错误；全量回归零失败：V2.2.1 监控 **98/98**、DAMA V2.2 **89/89**（首轮与三套并行时 1 项偶发失败系资源争用，顺序复跑 ×2 全绿）、V1 17/17、终端页 22/22、e_zone 37/37、v6 两套、Python 九套（engine 8/mode 14/slots 13/perf/agent 28/config_gen 33/registry 38/loadaware 16/params_write 6）——**合计约 500 项断言**
- **交付**：docs/V2.2.2/01-04；releases/v2.2.2-consistency/（baseline 五文件含 server.py rev4 精确重建——块外逐字节一致已校验、screenshots 32 张含 old-vs-new 8 张、修改文件清单、md5sums）；回滚 ≤2 分钟（cp 基线 + 重启后端 + Ctrl+F5）
- **如实声明**：四台以上仅受控 mock 验证渲染；生产注册表无 tombstone，已删除终端历史验证 = mock 下拉 + 真实后端模式 + history_kept 机制证据，真实删除窗口待后续增删操作验收；DAMA 套件 1 项并行争用偶发已如实记录；页头 SAT-0 黄色仍为 11-14 事故恢复后已知预存状态

> AI生成

## 第二十四节 · DAMA 调度总览中文文案通俗化与可读性优化（2026-11-14，V2.2.3）

- **任务**：纯展示层文字工作——把调度总览页面向开发者的代码变量、探针名与实现说明转换为普通卫星通信网管人员可直读的中文；保留专业指标/数值/技术含义；技术细节移入点击详情与专家诊断；辅助字号 ≥13px 多行自然换行；红线零算法/API/探针/公式/阈值/刷新周期/实体改动
- **实现**：v2.js 3120→3175 行（信息栏七项通俗化+单载波/配置频带澄清句、六 KPI 新名+通俗说明+新增点击详情弹窗（技术口径入详情）、六阶段新标题+通俗说明（探针小字下屏改说明上屏、probe 入 modal、池剩余角标保留跳转容量池）、简表 9 列新列名+物理载波单载波语义化「不适用（当前为单载波模式）」、展开详情 9 字段重命名+候选组 -1 语义化、业务状态/事件通俗映射+五类资源分配方式中文说明、数据新鲜度→数据更新时间三列表格+2s 阈值统一说明）；v2.css +11 条页面作用域规则（13-13.5px、strip-note 换行）
- **数值不变严格证明**：改前/改后跨时间快照差异（757→770、组 0→1、C/N 波动）经核实为生产实时波动；采用冻结同一 payload 的 A/B 渲染对比——基线 v2.js 与改后 v2.js 渲染同份数据，六 KPI/六阶段/简表 8 列**逐位一致**、双端零 JS 错误
- **验证**：新增终验 36/36（字号实测 13-13.5px、文案逐项落位、点击详情可用、四分辨率零溢出零错误）；DAMA 89 项套件 6 处断言同步新文案（只更新不删）后 **89/89**；全量回归零失败——V2.2.1 98/98、V2.2.2 85/85、V1 17/17、终端页 22/22、e_zone 37/37、v6 两套、Python 九套，合计约 380 项
- **交付**：《DAMA调度总览中文文案优化报告.md》（原文/新文案/位置/回归全对照）；releases/v2.2.3-dama-copy/（baseline 双文件+md5sums、before/after 四分辨率截图 9 张）；基线 v2.js md5 bf848df4…→改后 1dcce609…，v2.css 7ecc5476…→7067af1e…，回滚 ≤1 分钟（cp 基线 + Ctrl+F5，纯前端零重启）
- **如实声明**：跨时间数值差异为实时波动已用 A/B 法证明；「最近 15 分钟」随 app.range 动态；事件翻译仅覆盖任务书指定映射其余原文显示；DAMA 套件首轮一次请求层偶发崩溃未复现顺序复跑全绿；.ds-probe 类保留未引用（无害，便于回滚）

> AI生成

## 第二十五节 · 载波选择策略页面可读性重构 V2.2.4（2026-11-16）

- **任务**：DAMA 第 4 标签「载波选择策略」面向普通网管人员重构——五区域布局（当前运行情况→两种载波选择方式→联合感知启用条件→策略切换与配置→物理载波资源使用情况）+ 技术详情折叠收纳；目标：不懂 OpenSAND 的用户 10 秒内答出"现在用什么/另一种有什么用/为什么不能启用"；红线：算法/判据/阈值/写入流程/API/探针结构/实体启停零改动
- **环境如实**：任务开始时机器已重启（后端 PID 46944→3312，server.py rev5 md5 一致）、**ST-3 既存离线**（netns 在、进程停、CSV 龄期 ≈51505s）——按红线未擅自启动，全量回归中 ST-3 相关断言失败均如实标注并用**基线/改后 A/B 渲染对照逐位一致**证明与本轮无关
- **实现**：v2.js 3120→3461 行（策略页函数群全部重写为五区域：区域1 探针驱动四态运行卡【legacy/joint/数据过期/暂时无法确认，stale 阈值沿用全局 2s，禁止配置推断】+单载波直白说明段；区域2 两方式卡 4 条说明+「当前系统正在使用/可选增强功能」标注+算法真实语义注记"更高效率波形始终优先、等效率才比较负载"；区域3 六项清单普通名+三态【已满足/未满足/暂无法确认】严格分样式+每项可展开"为什么需要/当前情况/探针证据原文"+过期标记检查时间；区域4 主按钮动态文案【保存策略配置/检查启用条件/恢复传统方式】+联合未全满足**只解释不提交**（列明未满足 3 项/暂无法确认 1 项，无技术错误码）+全满足才放行原 validate→confirm 链【保存前确认/确认保存/自动备份/重启提示】+保存后不显示已启用；区域5 无 per_phy 真实计划→空态"当前没有可用的多载波资源计划"【不画 0%/0 时隙/空白图】；技术详情 5 节折叠保留 profile.xml/topology/探针原始值/组池符号记账/写入流程，含策略内部量无独立探针如实标注）；v2.css +58 行页面作用域新类；自研缺陷修复：切换选择后清空旧 gate 结果防误导残留
- **测试同步**：DAMA 套件 3 处断言更新（多载波会话开启→多载波运行环境/无法验证→暂无法确认/组池表→空态）；e_zone 37→41 项重构（四格状态行→运行卡提示行、联合预览改为受控 mock 条件全满足验证原链，写入红线不变）；新增专项 test_v224_strategy_readability_browser.js **97/97**（十条验收逐项+区域顺序+三态+阻断/放行+空态+技术详情+mock 过期标记+四分辨率首屏可见+全程零 write 调用）
- **验证**：专项 97/97、e_zone 41/41（一次请求层偶发崩溃未复现、顺序复跑 ×2 全绿）、DAMA 86/89·V2.2.1 70/98·V2.2.2 76/85·V1 7/16 的失败项**全部为 ST-3 离线既存**（A/B 取证逐位一致；V1 用 app.js 与 v2.js 无交集）、终端页 22/22、v6 两套、Python 九套（engine 8/mode 14/slots 13/perf/agent 28/config_gen 33/registry 38/loadaware 16/params_write 6）全绿；全程零实体重启/零 sudo/零写入接口调用（request 监听断言）
- **交付**：《载波选择策略页面可读性重构报告.md》（/home/zpwei/opensand/docs/，原文/新文案/位置全对照+十条验收映射+ST-3 A/B 取证）；releases/v2.2.4-strategy-readability/（baseline 双文件+md5sums、修改文件清单、截图 9 张=改前 4+改后 4+阻断 1）；v2.js md5 `1dcce609…`→`b0944a7d…`，v2.css `7067af1e…`→`17e270be…`；回滚 ≤1 分钟（cp 基线 + Ctrl+F5，纯前端零重启）
- **如实声明**：ST-3 恢复后应复跑 V2.2.1/V2.2.2/V1 三套件恢复全绿基线（无需改码）；真实多载波下区域5 表格为既有代码路径未做真实窗口验证（延续 V2.2 声明）；保存写入链未在真实后端执行（界面断言+params_write 沙盒佐证）；DAMA 顶部 SAT-0 黄色为 11-14 预存状态

> AI生成

## 第二十六节 · 载波选择策略页面领导展示版 UI 重构（2026-11-17，V2.2.5）

- **任务**：DAMA 第 4 标签面向领导与业务人员的展示化重构——最终只保留四区域（01 当前运行策略状态卡 / 02 策略原理对比卡+核心原则 / 04 策略配置应用化流程 / 05 物理载波资源三态可视化）；**彻底删除**原「03 启用条件」区域（六项清单/三态标记/未满足计数/检查时间/诊断说明）、技术详情区、高级参数输入；红线：仅前端、算法/后端接口/探针/数据口径/写入链/其他页面/V1 零改动
- **实现**：v2.js 3461→3352 行（策略页函数群重写：01 探针驱动三态状态卡【策略名+正常运行/数据待更新/暂时无法确认+运行模式+返向频带数；不冒充运行中】；02 两卡任务书原文介绍+核心原则横条；04 静态态「当前配置策略+调整策略」→ 选择流程 → 内部启用校验未通过时**业务语言阻断**（"当前系统处于单载波运行环境…请联系系统管理员"，无清单/无错误码）→ 原 validate→confirm write+自动备份+重启生效链原样保留；05 单载波状态卡/多载波载波资源卡【利用率大字+真实阈值配色进度条+分配符号+终端】/联合感知「负载均衡调度中」+近期负载均衡动作；真实数据红线：无 per_phy 不画表图 0%，利用率直接用后端 utilization，缺失如实「待采集」）；v2.css 982→971 行（新增 la-metrics/la-principle/la-cfg-static/la-gate-biz/la-phy-* 等 30 条页面作用域规则；删除 lc-* 清单与高级参数旧样式）
- **测试**：专项套件按任务书重写 `test_v225_leader_ui_browser.js`（原 v224 断言对象被任务书删除的更新为反向断言，未放宽）——**127/127 全绿**：四区域+删除项彻底移除、01/02/04/05 内容、业务语言阻断（零清单/零错误码/零确认按钮）、防误留回归、mock 全满足放行二次确认（业务名称/自动备份/重启提示/编辑态保护）、多载波联合感知 mock（2 卡 4%/7% 真实复算、进度条一致、均衡动作）、多载波传统对照（待采集如实）、数据过期态、**单载波传统模式（fresh 探针 mock）12 项完整验收**、四分辨率零溢出、跨标签隔离、零写入/零 JS 错误
- **环境如实**：任务期间虚拟机重启，OpenSAND 实体停机（CSV 停 11-16 18:30、netns 空）；按安全约束未启动实体，生产页如实显示「暂时无法确认/数据待更新」；页面冒烟 V2 八路由+V1 全 PASS；零触碰核验 server.py `09b51a53…`/v2_api.py `d57a5f8d…` 不变
- **交付**：《载波选择策略页面领导展示版UI重构报告.md》（/home/zpwei/opensand/docs/）；releases/v2.2.5-leader-ui/（baseline 三文件、md5sums、修改文件清单、截图 8 张=单载波传统+联合感知 mock+四分辨率全页+视口复核+冒烟）；v2.js `b0944a7d…`→`f6bf702e…`，v2.css `17e270be…`→`e3260d0c…`；回滚 ≤1 分钟（cp 基线 + Ctrl+F5，纯前端零重启）
- **实体恢复与真实态复验**：任务中途用户报告「一键启动无反应」，排查确认为虚拟机重启后 5 个 netns 全丢失致「按序启动全部」被前置校验 blocked（前端弹窗/代理授权均正常，零 JS 错误）；经用户确认执行「一键预热」成功恢复（10:43-10:44：netns 重建、SAT/GW/ST-1/ST-2 启动 PID 9451/9497/9537/9579、ping 冒烟 RTT 703.9ms、ready=true、ST-3 保持离线）；真实运行态复跑专项 **126/126 全绿**（生产探针 strategy=0/fresh/单载波），四分辨率截图按真实态重生成，页面实际显示「传统链路质量自适应·正常运行」
- **如实声明**：单载波传统模式既经受控 mock 12 项验证、也经真实运行态 126/126 验收；多载波/联合感知渲染为 mock（数据取 11-16 实机验证真实口径），真实多载波窗口目视验收待开启多载波会话；保存写入链未真实执行（界面断言+零写入监听，链码零改动）；profile 未显式配置策略参数，确认表当前值如实显示「未配置」；fullPage 长图 sticky 拼接伪影已用视口截图复核无重叠

> AI生成

## 第二十七节 · DAMA「载波与资源」并入「终端资源」标签（2026-11-17，V2.2.6）

- **任务**：用户授权——「载波与资源」标签下三块内容（波形组与物理载波-返向波形组配置 / 容量池 / MF-TDMA 时频资源池）全部挪到「终端资源」标签页，删除「载波与资源」顶级标签；红线：子标签结构、渲染函数、数据口径、后端、其他页面零改动
- **实现**：v2.js 3352→3359 行（DAMA_TABS 5→4；renderDamaTabBody/Content 删 resources 分支；renderDamaTerminalsSkeleton 尾部追加区块头+原骨架【更名 renderDamaResourcesContent 复用，面板/子标签 id 全不变】；renderDamaTerminalsTab 尾挂 renderDamaResourcesTab【含无终端数据边界修复】；总览「资源池剩余」chip 跳转 resources→terminals）；CSS/后端零变更
- **测试**：三套件断言同步（更新不放宽）——DAMA V2.2 套件：88 项 85 PASS + **3 项 ST-3 离线既存失败（A/B 取证：基线版跑出逐位一致的相同三项，与本轮无关）**；顺带清偿该套件 V2.2.5 领导展示版形态的测试债（策略页断言从 V2.2.4 同步为四区域形态）；V2.2.5 专项 **128/128 全绿**（标签 5→4 + 新增子标签断言；**顺带修复 probeLive 分支判定缺陷**：独立 fetch 与页面轮询秒级时序抖动致 available 瞬时 null 时分支误判，改以页面 01 卡终态为分支依据、两分支断言标准不变）；v6 模式显示四态全绿；V2 八路由+V1 冒烟全 PASS；四分辨率零溢出 + fullPage 目检（一级标签 4 个/三子标签完整/无重叠）+ chip 跳转实测通过
- **交付**：《DAMA页面载波与资源并入终端资源报告.md》（/home/zpwei/opensand/docs/）；releases/v2.2.6-terminals-merge/（baseline 五文件、md5sums、修改文件清单、截图 5 张）；v2.js md5 `f6bf702e…`→`77d56bd2…`，回滚 ≤1 分钟（cp 基线 + Ctrl+F5，纯前端零重启）
- **如实声明**：DAMA 套件 3 项失败为 ST-3 离线既存（恢复在线后复跑应全绿）；时频图多载波渲染由既有 mock 场景覆盖，真实多载波窗口目视验收待多载波会话（延续声明）；probeLive 判定修复属测试自身缺陷修正非断言放宽

> AI生成

## 第二十八节 · 终端资源页载波与资源三区平铺（2026-11-17，V2.2.7）

- **任务**：用户授权——「载波与资源」三块内容（波形组与物理载波/容量池/MF-TDMA 时频资源图）在终端资源页**直接从上到下展示**，删除子标签选择模式；删除「物理载波真实状态」区块；红线：渲染函数与数据口径零改动
- **实现**：v2.js 3359→3240 行（资源区骨架改三区直排无切换；renderDamaResourcesTab 每轮全渲染；模式徽标迁区头 id 不变；删除 renderDamaPhy 整函数 78 行 / bindDamaTabEvents / damaResTab 状态；总览 chip 跳转终端资源页后滚动定位容量池；无终端数据边界同步平铺渲染）；v2.css 971→967 行（删子标签样式五条，平铺复用既有样式）；B1/C/D 渲染函数零改动
- **过程管理**：首轮 multiedit 宽松匹配误删 disposeDamaCharts/damaMkChart/renderDamaTabContent 三个无关函数（node 语法检查当场暴露），从基线恢复并以逐处精确断言脚本重做 8 处编辑、diff 复核确认改动仅限预期——工具宽松匹配风险已实测，后续大文件编辑一律走精确断言脚本
- **测试**：三套件断言同步——DAMA V2.2：90 项 **87 PASS + 3 项 ST-3 离线既存**（选择器已删/B2 已删/三区同时渲染/顺序断言/免点击场景全过；首轮一次 waitForFunction 偶发超时复跑正常）；V2.2.5 专项 **128/128**（首轮 route.fetch 关闭竞态偶发，顺序复跑全绿）；v6 四态徽标全过（B2 删除后 notice/耗尽 DOM 断言移除，口径由纯函数断言完整覆盖）；全页冒烟 V2 八路由+V1 零错误；四分辨率零溢出三区完整；AI 目检确认平铺结构/无 B2/徽标迁位/无重叠
- **交付**：《DAMA终端资源页载波与资源三区平铺报告.md》（/home/zpwei/opensand/docs/）；releases/v2.2.7-resources-flat/（baseline 五文件、md5sums、修改文件清单、截图 5 张）；v2.js `77d56bd2…`→`2082988e…`，v2.css `e3260d0c…`→`b958d674…`；回滚 ≤1 分钟（cp 基线双文件 + Ctrl+F5，纯前端零重启）
- **如实声明**：物理载波信息保留路径＝终端明细物理载波段＋策略页 05 区（真实 TTP），被删 B2 为会话级模式说明卡且模式信息由区头徽标+页头双重保留；DAMA 套件 3 项失败为 ST-3 离线既存（V2.2.6 A/B 取证在案）；两次偶发（超时/竞态）均顺序复跑全绿且与既往记录类型一致

> AI生成

## 第二十九节 · 载波选择策略页面运行模式与策略统一管理（2026-11-17，V2.2.8）

- **任务**：用户任务书——基于 V2.2.5 升级（不推倒重做）：运行模式（单/多载波）与载波策略（Legacy/Joint）双维度统一管理；01 增实际运行载波+配置待生效；02 增网关统一调度说明；04 升级「运行模式与策略配置」A/B 双项（多载波无在线部署接口→预览+缺口，不放假开关）；05 三态（多载波 Legacy 无均衡标识/Joint 含迁移或暂无）；红线：算法/探针/口径/实体/拓扑/生产策略零改动，12 项验收全覆盖
- **实现检查先行**（禁止凭空设计接口）：核实 return_multicarrier_mode 在 topology advanced_settings（生产 null=缺省关）、参数写入链仅 profile.xml+载波子集（advanced_settings 只读预检 L590）、11-16 成功路径（开关 true+同集合 3-12+产物同步+按序重启+探针判据）→ **接口缺口=多载波会话开关无在线写入/部署接口**，04A 按任务书采用预览+缺口方案
- **实现**：v2.js 3240→3349 行（laPhyRunCount/laPendingInfo 助手；01 三指标+待生效条幅【期望策略 vs 探针+期望模式 vs 探针双维】；02 任务书文案+网关统一调度说明；renderLaGateResult 单载波短原因分支【任务书原文】；04 A【生效模式/期望配置/部署状态+两模式说明卡+五步部署预览+缺口声明】+ B【配置/运行策略+调整策略配置】；laMain 模式联动：单+Joint 短原因阻断、多+Joint 走映射校验业务线；toast"配置已保存，等待部署/重启生效"；05 联合徽标改"联合感知运行中"、近期载波迁移记录、无迁移如实句、卡增可用容量）；v2.css 967→987 行（la-cfg-*/la-mode-*/la-pending-strip 等 12 类）；写入链/二次确认/自动备份零改动
- **测试**：套件演进 test_v228_mode_strategy_browser.js（V2.2.5 断言资产承接，更新不放宽）**156/156**（复跑×2；新场景：mock B2 Joint 无迁移不虚构、mock E2 配置待生效不冒充运行态；竞态防护=unhandledRejection 仅忽略 context disposed）；12 项验收逐项 PASS；DAMA 套件 87 PASS+3 项 ST-3 既存；v6 四态全过；V2 八路由+V1 冒烟零错误；四分辨率零溢出且全部按钮真实回调断言
- **交付**：《载波选择策略页面运行模式与策略统一管理报告.md》（/home/zpwei/opensand/docs/，含接口复用说明+缺口清单）；releases/v2.2.8-mode-strategy/（baseline 三文件含旧套件归档、md5sums、修改文件清单、截图 13 张）；回滚 ≤1 分钟（cp 基线双文件+Ctrl+F5）
- **生产核验**：拓扑模板/产物/GW·ST profile md5 与 11-16 O10 基线逐一致；后端双文件未变零新增接口；任务窗口零启停零写入（如实记录：19:56 系统重启+20:02 用户侧预热 warmup done 为环境事件，与本任务无涉）；多载波各态为受控 mock 验证（11-16 实机真实口径），真实多载波窗口目视验收延续待开启
- **版本说明**：任务书建议名 V2.2.6 已被第二十七节占用，本轮按序记为 V2.2.8

> AI生成

## 第三十节 · 载波策略页一键部署多载波并启用联合感知（2026-11-18，V2.2.9）

- **任务**：用户诉求「在操作界面点击就能启用 Joint」→ 打通在线部署链路（载波同集合→拓扑多载波开关→网关联合感知策略→按序重启→探针确认）+ 反向一键还原单载波+传统。范围红线：不触碰生产配置/实体（阶段0-3），实机验证另授权
- **实现检查先行**：侦察确认三写链就绪（载波 carrier 链可在线改 ret.N.wave_ids / 拓扑 nettopo 链 8文件整批备份+原子写+回读+联动 / 网关策略 params 链 V2.2.8 已用）+ console 启停 + warmup 探针模式；**唯一缺口＝nettopo 键白名单缺多载波两开关**。O1 变体规范（advanced_settings 双开关 true + return_band 两载波 wave_form 均 5-12，带宽 2000/5000 不变）
- **实现**：后端 params.py 增量（NETTOPO_DEFS 新增 nt.mode.return_multicarrier/nt.mode.dynamic_carrier_selection 两 bool 键；_nt_component/_nt_xml_path 支持根级直接子节点；_nt_changes_parse 加 bool 枚举；_nt_apply 支持缺省自动创建；nettopo_validate 新增联动4 一致性+同集合前置只提示）；前端 v2.js 3349→新增「一键部署」动作区（启用Joint/还原两按钮+进度区，更新缺口声明为已打通）+编排函数（确认弹窗含影响面+勾选禁用态/分步进度/失败即停+一键还原），走真实接口；v2.css 987→新增部署样式
- **测试**：后端沙盒单测 15/15（环境变量 OPENSAND_ET2/BACKUP_DIR 隔离，validate/write/回滚/非法值/白名单拒绝/联动/同集合不误报）；V2.2.9 专项 test_v229_deploy_joint_browser.js **27/27**（mock 拦截写链+console+carrier-strategy，零真实写、零JS错误、四分辨率无溢出）；全量回归 V2.2.8 **156/156**、v6 四态全过、DAMA **87+3 ST-3 既存**（非本轮引入）；生产配置 md5 与部署前基线逐一致（774ef83d/d56e947b/4a1c08b1）零触碰
- **交付**：《V2.2.9 一键启用联合感知 实施报告.md》《V2.2.9 载波策略页一键启用联合感知部署方案.md》（/home/zpwei/opensand/docs/）；releases/v2.2.9-deploy-joint/（baseline v2.js/v2.css 回退+params.py 快照、md5sums、修改文件清单、截图 6 张）；回退 ≤1 分钟（前端 cp 基线双文件+Ctrl+F5；params.py 增量回退按 7 处撤销）
- **如实声明**：一键编排在阶段0-3 仅经受控 mock 验证（界面状态测试），**未在生产实机执行**；实机「一键启用Joint/一键还原」需用户另行授权窗口（复用 11-16 O1-O11 清单与六项恢复核验）；params.py 为纯增量改动，无独立改动前备份（长期未变，回退按改动点撤销）

> AI生成

## 第三十一节 · V2.2.9 阶段4前置检查：三缺陷修复与实机执行方案（2026-11-19）

- **任务**：用户阶段4任务书——实机验证一键部署Joint/一键还原；先只读前置检查（依据 11-16 最终成功快照、禁用 N1 崩溃变体），提交执行方案后等待授权
- **只读检查发现三个阻断缺陷（全部拦截在实机前）**：①编排波形硬编码 5-12（11-16 两次 GW 崩溃的 N1 变体，且遗漏 ret.1）——报告10 实证 16:48 修正为 3-12（fmt3/4 兜底）后才五项 PASS；②开关节点 ET.SubElement 追加到 advanced_settings 末尾，违反引擎 xs:sequence（源码核实 OpenSandModelConf L415-473 模型顺序 rmc→dcs→links→…，toXSD 生成 sequence 严格校验；11-16 成功变体开关在最前）——实体启动会被拒；③还原写 false/legacy 残留节点，无法达成 O11 的 19/19 md5 基线核验
- **修复（生产零触碰）**：前端 LA_RET_JOINT_3_12=[3..12] 双载波同批写入（ret.0+ret.1）+ 还原改备份恢复链（/api/params/restore + /api/params/carrier/restore 整批，批次=部署步骤1 返回的部署前基线；中途失败按引用选择性恢复、未变更步骤如实跳过）；后端 _nt_mode_normalize 按 XSD 顺序归位开关节点；弹窗/UI 文案同步 3-12
- **重测全绿**：沙盒单测修订版 19/19（新增 XSD 顺序断言/3-12 部署组合/回滚逐字节回 3-4/5-12）；V2.2.9 专项 30/30（3-12 断言、还原 4 步、恢复链 mock）；回归 V2.2.8 156/156、v6 四态、DAMA 87+3 ST-3 既存；生产 md5 复核与基线一致、实体运行中、ST-3 离线
- **如实声明**：11-16 最终成功变体（3-12）无文件级快照存档（stageB 仅存 5-12 崩溃变体与部署前单载波基线），参数以报告10 文字记录为准；V2.2.9 经写入链重建等价配置并沙盒逐项验证；N1 未修复（红线），以 3-12 兜底规避
- **交付**：《V2.2.9 阶段4实机部署执行方案.md》（docs/，含当前状态/目标配置/差异/写入文件/备份恢复/重启顺序/停止条件/预期证据）；releases/v2.2.9-deploy-joint/ 更新（md5sums 修订版：params.py 6f17e1ed、v2.js 08e4cc27；修改文件清单 §七；baseline 更正为 V2.2.8 回退基线 2082988e/b958d674；params.v2.2.9.snapshot.py）
- **状态**：方案已提交，停止等待用户维护窗口执行授权（授权前不执行任何生产写入与重启）

> AI生成
