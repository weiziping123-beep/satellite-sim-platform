# MF-TDMA v6 探针自动化测试报告（第一阶段：隔离验证）

> 测试时间：2026-11-05 16:00 ~ 17:00 · 环境：生产四实体 v5.1 运行中 + 隔离构建区 + 合成 CSV 夹具
> 原则：能通过源码/单元/隔离测试证明的项目全部完成测试；**未运行 v6 实体，任何端到端项均不标记 PASS**。

## 一、测试总览

| # | 套件 | 方式 | 用例数 | 结果 |
|---|---|---|---|---|
| 1 | 探针语义（C++） | 真实 libopensand_output 单元测试 | 12 | **12/12 PASS** |
| 2 | 时隙 API 三态 + monitor 登记（Python） | 合成 CSV 夹具 + 真实模块 | 13 | **13/13 PASS** |
| 3 | 引擎静态验证 | diff/字符串/位置断言 | 8 | **8/8 PASS** |
| 4 | 性能与体积 | 隔离基准 + 实测行节奏 | 1 组 | **PASS** |
| 5 | 时频图前端（浏览器单元） | 真实 ECharts + 生产 v2.js 纯函数 | 10 断言 | **PASS** |
| 6 | 生产回归（V2 六页 + V1） | Playwright 真浏览器 | 7 | **7/7 PASS** |
| 7 | 基线 | verify_monitor | — | **18/18（改前改后一致）** |

证据文件：`.temp/v6-artifacts/test-outputs/01~05`、`slot-chart-unit.png`。

## 二、逐项验证明细（对照任务书第四节清单）

| 验收项 | 测试方法 | 结果 | 证据 |
|---|---|---|---|
| 7 个探针注册成功 | 引擎静态断言：7 个 `registerProbe<int>(prefix+"TTP …", SAMPLE_LAST)`；新库 strings 含 7 名 | PASS（静态+编译） | 03 / 库字符串差集 |
| 探针 put 路径正确记录 | put 位于 addTimePlanExt/recordAllocation 之后（行号断言）+ put 顺序=注册顺序；**真实 put 数值落盘须实体运行，不标 PASS** | 代码路径已证；数值端到端 **待安装窗口** | 03 |
| ST-1/ST-2 数据隔离 | C++：双探针独立 put/独立列名；API：st1/st2 前缀列索引独立解析、互不串值（含单终端有值用例） | PASS | 01 / 02 |
| SAMPLE_LAST 语义正确 | C++ 真实 Probe<int>：put 100→250→7 后 get()==7 | PASS | 01 |
| 无计划时正确表达空值 | C++：未 put 周期 getData()==""（空单元格非 0）；API：态 2；monitor：空列不生成 0 序列 | PASS | 01 / 02 |
| 探针数据类型与单位正确 | C++：7 字段注册单位逐一断言；METRICS 单位断言；frame_id=0 序列化 "0" 合法 | PASS | 01 / 02 |
| 超帧/帧/时隙/符号字段对应关系 | API 夹具断言：sym_start=slot_start×1000、sym_count=slot_count×1000、sf/frame_id 直通、plan_kbit 直通 | PASS | 02 |
| 物理载波 ID 正确 | 复用 allocated_phy_carrier_id（不重复注册，源码断言无第二个注册）；夹具双载波 0/1 正确分组 | PASS | 03 / 02 |
| 原有 TTP 内容不变 | Ttp.h/Ttp.cpp md5 改前改后一致；线上序列化零改动 | PASS | 03 |
| 原 DAMA/MF-TDMA 算法行为不变 | diff 纯新增（removed==0）、无 LOG 新增、put 在决策后、调度代码零触碰；新旧库字符串差集仅探针名 | PASS（源码级） | 03 |

## 三、任务书第三节新增项测试（缺失/空值/离线/过期）

| 项 | 用例 | 结果 |
|---|---|---|
| 探针缺失（未注册） | v5.1 表头无列 → 态 1；CSV 文件不存在 → 态 1；列不完整（缺 sym_count）→ 态 1 且拒绝猜测映射 | PASS |
| 空值（已注册无计划） | 全空行 → 态 2，registered=true，"无值≠未注册" | PASS |
| 终端离线 | gw_running=false 透传（GW 停止时前端不绘制新图） | PASS |
| 数据过期 | mtime>2s（阈值按实测 106ms 行节奏设定）→ stale=true 且 API 明示"不得当实时"；前端黄条 | PASS |
| 历史代表超帧回放 | 100 超帧均匀抽样 10 条、含最新、时序单调 | PASS |
| 列序无关性 | 字母序/注册序两种表头均按名正确解析 | PASS |
| monitor.collect 新列 | 有值→正确序列；空列→无序列（缺失≠0） | PASS |

## 四、性能与体积（实测）

| 指标 | 实测值 | 结论 |
|---|---|---|
| slots() 解析（5 分钟窗口 2830 行 × 2 终端） | **46 ms**（5s 轮询余量充足） | PASS |
| monitor.collect（含新列） | 12 ms，序列数 16 | PASS |
| put 频率 | 2 终端 × 7 字段 × 37.7 SF/s = **528 次/s 内存 int put**（微秒级，无锁竞争路径） | 无背压 |
| CSV 写放大 | 0（输出周期不变，flush 仅多 14 字段） | 无背压 |
| CSV 体积（单载波空值态） | +14 B/行：421→435 B（**+3.3%**） | 可接受 |
| CSV 体积（多载波有值态，夹具实测） | 新列段 57 B/行，整行估算 478 B（**+13.5%**） | 可接受 |
| 额外 debug 日志 | 0 新增 LOG（diff 断言）；既有 DEBUG 行不动 | PASS |
| 后端 CPU/内存 | API 增量 <50ms/次轮询；无新常驻线程 | 无影响 |

## 五、前端单元与回归

- **图表纯函数（真实 ECharts）**：半开区间 [4,12)/[12,21) 正确绘制于载波 0/1 两行、终端配色区分、tooltip 含区间与容量、x 上限=观测最大 end（21）而非 count、无渲染异常（截图 slot-chart-unit.png）；
- **生产回归**：V2 六页 + V1 全部 200/零 JS 错误；当前生产后端（旧 v2_api 进程内代码）与**新前端文件**向后兼容——旧响应缺 `state` 字段时前端回退为态 1 空态，行为正确；
- 注：批量脚本首轮总览页出现过一次暂态失败（networkidle 等待），定点复测与二轮全量复跑均 7/7 通过，属测试时序噪声而非页面缺陷（证据：两轮 console 均无错误）。

## 六、不能在无实体条件下验证的项目（如实声明，不标 PASS）

1. **put 数值真实落盘**（多载波分支实际执行、CSV 真实产生 14 列值）——须引擎安装 + 实体重启 + 多载波窗口；
2. **第三态（有计划）端到端**：API→前端图表的完整链路在真实数据下的表现；
3. **后端进程内新代码**：8765 当前进程仍持有旧 v2_api/monitor 模块（新前端静态文件已生效）；安装窗口须重启后端后由 v6-postverify.sh 复核；
4. **单载波下态 2 的生产实证**（列在场+空值）——安装重启后即可验证，无需多载波。

## 七、测试资产

| 文件 | 说明 |
|---|---|
| `tests/v6/test_probe_semantics.cpp`（+已编译二进制） | C++ 探针语义 12 用例 |
| `tests/v6/test_slots_api.py` | 三态/隔离/过期/离线/抽样/登记 13 用例 |
| `tests/v6/test_engine_static.py` | 引擎静态 8 用例（diff 纯新增、位置、字符串、生产库未动） |
| `tests/v6/test_perf.py` | 性能与体积基准 |
| `tests/v6/test_slot_chart_browser.js` | 前端图表浏览器单元测试 |
| `.temp/v6-artifacts/test-outputs/01~05` | 全部运行输出证据 |

> 结论：授权范围内的隔离验证**全部通过**；端到端项明确留待安装窗口。等待用户确认 sudo 安装与实体重启窗口后执行 `bash /home/zpwei/opensand/.temp/v6-precheck.sh`（已实测 PASS）→ `sudo bash /home/zpwei/opensand/.temp/install-dama-slot-probes.sh`。

> AI生成
---

## 八、最终验收补录：多载波窗口端到端 + 模式显示修正（2026-11-06，最终版）

本节为 MF-TDMA 时隙观测链路的**最终验收记录**：自本节起，v6 时隙探针体系（引擎 → CSV → slots API → V2 时频图）在生产环境完成单载波与多载波双形态验证，验收闭环。

### 8.1 多载波窗口端到端（第三态，2026-11-06 08:28 ~ 09:22）

| 验收项 | 结果 | 证据 |
|---|---|---|
| 14 列 ttp 探针真实数据（多载波会话） | PASS | ST1 非空 7092 行 / ST2 7001 行，超帧号单调（1264→32546），sym_count=slot×536 自洽 |
| 静态绑定 1:0,2:1 | PASS | GW allocated_phy 0/1；ST received_phy 分布 100% 吻合（ST2 15880 采样） |
| 双载波解复用 | PASS | rx_from_sat_phy0/phy1 均有真实流量（通道门控列在场） |
| slots API 第三态 | PASS | state:3、600 超帧、真实计划（ST1 slot0..14@phy0 / ST2 slot0..3@phy1） |
| V2 时频图真实资源块 | PASS | 载波0 蓝=ST-1 全时隙、载波1 绿=ST-2 0..3（截图 v2-dama-state3.png） |
| 双终端业务 | PASS | ping 10/10×2 零丢包；双 ST 并发 UDP 500K×20s 各 487Kbps、0/864 丢包 |
| RBDC 动态扩时隙 | PASS | 业务期 ST1 14→15、ST2 3→8/10/17/20 时隙 |
| 生产恢复 | PASS | 四配置 md5 回原值 b59ab510…；表头回 163 列；verify_monitor 18/18；slots 态 2；ping 8/8×2 |

### 8.2 模式显示口径修正回归（2026-11-06 10:30）

| 测试 | 结果 |
|---|---|
| tests/v6/test_mode_display.py（四态单元，含真实归档表头用例与"探针值不参与判定"回归锁） | 14/14 PASS |
| tests/v6/test_mode_display_browser.js（纯函数四态 + 真实单载波页面 + mock 多载波/未知/过期） | 4/4 PASS |
| 既有回归（test_slots_api.py 13、test_slot_chart_browser.js、verify_monitor） | 全部 PASS |

四态口径（替换 4 处硬编码"单载波模式"）：单载波（badge-mute）/ 多载波（badge-ok）/ 模式未知（badge-mute）/ 状态数据过期（badge-warn）；模式仅由 GW 会话 CSV 表头结构与 mtime 派生（`_session_mode`），探针值不参与判定。

### 8.3 最终基线声明

- 生产运行形态：单载波（v6 引擎 md5 de56bceb…，v5.1 回滚备份在位）；verify_monitor **18/18**；`/api/v2/slots` 态 2（单载波正确形态，模式字段 single/fresh）；V1/V2 全 200。
- 多载波为已验证的可切换形态：复现流程见《MF-TDMA v6时隙探针实施记录.md》第八节（注入→重启→验证→存证→恢复）。
- 全部证据归档：`releases/v6-mc-window/`（窗口报告、burst 调查报告、evidence/、frontend-fix/、frontend-verify/、production-restore/、baseline-nov5-session/）。

> AI生成
