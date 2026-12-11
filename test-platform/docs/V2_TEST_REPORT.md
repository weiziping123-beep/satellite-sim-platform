# V2 测试报告（V2_TEST_REPORT）

> **版本：V2.0 冻结版（2026-11-05）** · 冻结时复验 7/7 + verify_monitor 18/18（15:02~15:04），完整复验记录见 `releases/v2.0/FREEZE-RECORD.md`。

> 测试时间：2026-11-05 13:57 ~ 14:30（机器当日重启后环境恢复完成之时起）
> 环境：SAT-0 pid 5899 / GW-6 6052 / ST-1 6440 / ST-2 6494，单载波生产模式，后端 8765（后台任务 job-20261105-140018-6577-11843）
> 方法：真实探针数据端到端验收；浏览器 Chromium 1600×900（`/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1248`）+ Playwright 脚本 + 人工目检截图；不使用任何 mock。

## 一、验收项与结果

| # | 验收项 | 方法 | 结果 |
|---|---|---|---|
| 1 | 引擎/环境基线 | `init-netns` 后按序冷启动四实体；`verify_monitor.py` | ✅ 18/18 通过 |
| 2 | V2 静态资源 | curl `/v2` `/v2.js` `/v2.css` | ✅ 200 |
| 3 | V2 新增 API | curl `/api/v2/terminals` `/channels` `/events` `/slots` | ✅ 200 且结构符合 V2_DATA_DICTIONARY |
| 4 | 总览页 | 浏览器渲染 + 截图目检 | ✅ 三栏/KPI/图表/事件/DAMA 摘要/时隙空态全部真实数据 |
| 5 | 拓扑页 | 浏览器渲染 + 截图目检 | ✅ 链路颜色随真实状态（SAT CSV 21min 陈旧→馈电链路橙，ST 链路绿）；节点/链路点击弹窗正常 |
| 6 | 终端页 | 浏览器渲染 + 截图目检 | ✅ KPI 与明细行内自洽（680=529+151，TTP 679≈528.3+150.9）；行点击弹窗正常 |
| 7 | 信道页 | 浏览器渲染 + 截图目检 | ✅ 三口径分列（前向 7.408 MSym/s / 7319 kbps / 0 kbps；返向 5.833 MSym/s / 8797 kbps / 0 kbps）；口径差异黄条在位 |
| 8 | DAMA 页 | 浏览器渲染 + 截图目检 | ✅ 六状态条、双终端曲线、载波选择卡、时频空态（含所需探针清单）、容量池时序、资源统计表 |
| 9 | 测试日志页 | 浏览器渲染 + 截图目检 | ✅ 确认复选框门禁（未勾选按钮置灰）；历史任务、事件筛选、日志只读查看正常；页面打开未自动触发任何测试 |
| 10 | 控制台错误 | Playwright console/pageerror 捕获 | ✅ 0 错误（初轮发现的 2 个缺陷已修复复测，见下） |
| 11 | V1 回归 | 浏览器打开 `/` | ✅ 6 导航项 + 主容器正常渲染，无 JS 错误 |

## 二、测试过程发现并修复的缺陷

| # | 缺陷 | 根因 | 修复 | 复测 |
|---|---|---|---|---|
| 1 | 点击导航无路由切换（六页全部停在总览） | `bindChrome()` 漏注册 `hashchange` 监听 | v2.js 添加 `window.addEventListener("hashchange", navigate)` | ✅ 6/6 路由激活正确 |
| 2 | 总览加载中断（toast 报 `renderOverviewDamaTable is not defined`，"更新"时间不刷新） | loadOverview 调用了不存在的函数（表渲染实际内嵌在 renderOverviewDama 中） | 移除冗余调用 | ✅ 更新时间正常、无 toast |
| 3 | UDP 历史任务指标串标为 "TCP x.x Mbps" | 指标判定顺序先查 tcp_bps_sender（UDP 任务该字段非空） | 按 `test_kind` 分派指标标签 | ✅ ping→RTT、udp→UDP、tcp→TCP |
| 4 | 拓扑节点状态文字换行（"21 min"） | 节点状态无 nowrap | v2.css `.node-state` 加 `white-space:nowrap` | ✅ |
| 5 | `/favicon.ico` 404 控制台噪声 | v2.html 无 favicon 声明 | 添加 `<link rel="icon" href="data:,">` | ✅ 0 控制台错误 |

## 三、关键实测数据快照（验收时刻）

- 实体：4/4 运行，GW/ST CSV 新鲜（<1 s），SAT CSV 21 min（透明模式探针稀疏，链路如实降级为橙）
- 终端：ST-1 已入网（C/N 7.37 dB，CRA 526 / 总分配 529 / TTP 528.3 kbps）；ST-2 已入网（C/N 7.58 dB，CRA 122 / 151 / 150.9 kbps）
- 返向容量池：154 584 Sym/帧，剩余 144 936（93.8%）
- DAMA：Legacy 算法，CRA 总 628 kbps，RBDC 申请/受理 0/0（空闲态真实反映）
- 工作载波：组 1；物理载波 GW 未采集（单载波模式）/ ST 0（固定 phy0）——页面如实标注
- 时隙图：available:false + 原因 + 所需探针清单（引擎 v6 未安装）

## 四、结论

1. V2 六模块在真实探针数据下端到端可用；关键值（总分配、TTP 获配、容量池、C/N、MODCOD）均可按 V2_API_MAPPING 追溯复算，且与 V1/DAMA 面板口径一致。
2. 数据可靠性红线全部落实：缺失显示"未采集"（如物理载波、时隙、容量耗尽），离线不伪装 0，三口径容量不合并，RBDC 空闲态显示真实 0 申请而非探针缺失。
3. 交付保持单载波生产运行，未触发 MF-TDMA 压测，未改动底层算法、生产 topology XML 与 sysctl；实体仍由用户自主管理，页面不自动启停。
4. 剩余事项（时频图启用、物理载波观测）均需引擎 v6 探针 + 用户授权的重启窗口，见 V2_PROGRESS 第五节。

> AI生成

---

## 五、多载波模式显示修正回归（2026-11-06 10:30）

> 版本：双载波窗口后续（fix 2026-11-06）· 环境：SAT-0 5420 / GW-6 5455 / ST-1 5492 / ST-2 5529（单载波生产，恢复态），后端 8765（job-20261106-102412）
> 方法：四态覆盖 = 生产真实单载波（不 mock）+ page.route mock 多载波/未知/过期（仅改写 /api/v2/slots 响应 mode 块，不改产品代码/实体/配置）；单测以 releases/v6-mc-window 真实双载波归档 CSV 表头驱动多载波用例。

| # | 验收项 | 方法 | 结果 |
|---|---|---|---|
| 1 | 纯函数四态映射（modeBadge/modeNotice/modeExhaustInfo） | __V2_NO_BOOT__ 空页加载生产 v2.js，8 组徽标 + 4 组 notice + 3 组 exhaust 断言 | PASS |
| 2 | 真实单载波态 | 生产会话直接打开 #/dama：徽标「单载波模式」(badge-mute)、notice「当前会话为单载波返向（表头含 ttp 列而无 rx_from_sat_phy 列）」、tc-note 单载波口径、时频图「已注册·无计划」 | PASS |
| 3 | 多载波态 | mock mode={multicarrier}：徽标「多载波模式」(badge-ok)、notice「多载波返向」、容量耗尽次数/物理载波切换字段在场 | PASS |
| 4 | 模式未知态 | mock mode={unknown}：徽标「模式未知」、notice「会话模式未知」 | PASS |
| 5 | 状态数据过期态 | mock mode={freshness:stale}：徽标「状态数据过期」(badge-warn)、notice 过期口径 | PASS |
| 6 | 单元测试 | tests/v6/test_mode_display.py：14 用例（四态判定/真实归档表头/探针值不参与判定回归锁/slots 文案/dama 透传与 note） | 14/14 PASS |
| 7 | 既有回归 | test_slots_api.py（state2 断言同步后）13/13；test_slot_chart_browser.js PASS；verify_monitor 18/18；V1/V2/API 全 200 | PASS |

关键口径：模式判定只依据 GW 会话 CSV 表头结构（rx_from_sat_phy 列注册受引擎 return_multicarrier_mode 门控）与文件新鲜度，**不以探针值判模式**——单元测试含防回归锁（allocated_phy/ttp 有值不改变单载波表头判定，多载波表头行全空仍判多载波）。截图：`releases/v6-mc-window/frontend-verify/v2-dama-mode-{single-real,multicarrier,unknown,stale}.png`。

> AI生成
