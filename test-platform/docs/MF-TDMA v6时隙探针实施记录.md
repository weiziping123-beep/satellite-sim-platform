# MF-TDMA v6 时隙探针实施记录（第一阶段：代码准备与隔离验证）

> 实施日期：2026-11-05 15:47 ~ 17:00 · 执行：TeleAgent
> 授权范围：仅无 sudo 的代码修改、脚本准备、隔离构建、自动化测试与 V2 数据接入准备。
> **本轮未安装、未 sudo、未重启实体、未改生产 XML/sysctl/调度算法；生产 v5.1 库与四实体全程零改动。**

---

## 一、实施前保护（已完成）

| # | 项 | 结果 |
|---|---|---|
| 1 | 通读《V2时隙探针接入实施方案.md》 | 按第十二节顺序执行，插入点与方案一致 |
| 2 | 版本核对 | 生产 .so=v5.1（md5 `bdcd1965…`）=源码构建产物；平台文件 md5 与 V2.0 冻结记录一致 |
| 3 | Git 工作区 | 全项目无 Git 仓库（复确认）；以备份+diff+md5 清单代替版本控制 |
| 4 | 独立备份与可回滚工作区 | `.temp/v6-phase1-backup-20261105-154705/`（7 文件+checksums-before.txt）；隔离构建区 `.temp/v6-build/opensand-core/`（600MB 完整源码树副本） |
| 5 | 生产库/配置/基线 MD5 | 生产 .so `bdcd19654f2cce01cd4ad57eaa6a0628`；DamaCtrl.cpp `18978889…`、DamaCtrl.h `fd5ab2a9…`、DamaCtrlRcs2.cpp `6d8776f5…`；monitor.py `40da2084…`、v2_api.py `2a70091c…`、v2.js `71917e1b…`、verify_monitor.py `97b839a2…`（全部入备份 checksums） |
| 6 | 运行确认 | 四实体（SAT-0 5899/GW-6 6052/ST-1 6440/ST-2 6494）与后端 8765 在线，V1/V2 均 200 |
| 7 | 未覆盖用户修改 | 备份先于修改建立；.temp 历史脚本/备份、DAMA 验收截图、archive/tasks、opensandLogs 零触碰 |

## 二、引擎修改（3 文件，纯观测增量）

### 2.1 DamaCtrl.h（成员声明）

在 v5.1 三探针成员（`probes_st_allocated_phy/phy_switch_count/capacity_exhausted`，第 464-466 行）之后新增 7 个 `ProbeListPerTerminal` 成员：`probes_st_ttp_{superframe,frame_id,slot_start,slot_count,sym_start,sym_count,plan_kbit}`。diff：21 行，全部为注释+声明新增，无删除。

### 2.2 DamaCtrl.cpp（init 期注册）

在逐终端注册循环（第 202-261 行）内、`probes_st_capacity_exhausted` 注册之后、LOG 之前，按终端维度新增 7 个 `registerProbe<int>(prefix + …, true, SAMPLE_LAST)`：

| 注册名 | 单位 | 归一化列名（normalizeName：空格→下划线、小写） |
|---|---|---|
| `TTP superframe` | superframe number | `st{N}_allocation.ttp_superframe` |
| `TTP frame id` | frame id | `st{N}_allocation.ttp_frame_id` |
| `TTP slot start` | slot index | `st{N}_allocation.ttp_slot_start` |
| `TTP slot count` | slot count | `st{N}_allocation.ttp_slot_count` |
| `TTP sym start` | symbol index | `st{N}_allocation.ttp_sym_start` |
| `TTP sym count` | symbol count | `st{N}_allocation.ttp_sym_count` |
| `TTP plan kbit` | kbit | `st{N}_allocation.ttp_plan_kbit` |

注册位于 init 期 `terminal_affectation` 循环（与 v5.1 既有逐终端探针同块），保证 CSV 列头在启动时定稿在场；ST-1（tal 1）/ST-2（tal 2）按 `st{N}_allocation.` 前缀严格分离，不可能混淆。

### 2.3 DamaCtrlRcs2.cpp（观测 put）

在 `buildTtpMulticarrier` 既有观测块（put_probe lambda，第 647-651 行之后）追加 7 个 put：

- **位置证明（零影响硬证据）**：位于 `addTimePlanExt(...)` 成功（第 588-605 行）与 `carrier.recordAllocation(...)`（第 608-610 行）**之后**——决策、时隙分配、容量截断、TTP 写入全部完成后才执行；
- put 值只读拷贝局部变量：`current_superframe_sf`（超帧号）、`0`（帧号，addTimePlanExt 首参数既有 FIXME 语义）、`slot_start`/`slots_actual`/`sym_start`/`sym_count`/`total_allocation_kb`（截断修正后的最终值）；
- 物理载波 ID **复用** v5.1 已有 put `allocated_phy_carrier_id`（同一观测块、同一超帧，天然对齐），未重复注册字段；
- **无新增 LOG**（diff 断言 0 行含 LOG）；不读取任何探针值参与调度。

### 2.4 语义与数据结构（与方案第三节一致，已隔离测试）

- **区间语义**：CSV 落盘「起点+长度」，半开 `[start, start+count)`；与引擎重叠自检 `hasOverlappingAllocation()` 的 `b_start < a_end` 判据一致（PhyCarrier.cpp:148-159）——相邻区间（前 end == 后 start）不判重叠，防双计；
- **采样**：每超帧（26.5ms）put；`SAMPLE_LAST` → CSV 行值=输出周期末最后超帧的代表计划（GW 实测 106ms/行≈4 超帧，ST 53ms/行≈2 超帧）；
- **无数据状态**：`Probe::getData()` 在 `values_count==0` 时序列化为空字符串（opensand-output/src/Probe.h:163-171）——单载波模式探针已注册但整列空值，绝不输出 0 冒充（C++ 单测已证）；
- **类型**：全部 `Probe<int>`（int32），`frame_id=0` 为合法值。

### 2.5 未改动证明

- `Ttp.h` / `Ttp.cpp`（线上 TTP 协议）md5 与改前一致（静态测试断言）；
- diff 全部为纯新增行（无删除/改写，静态测试断言 removed==0）；
- 新旧库字符串差集：仅 7 个探针名 + 4 个新单位 + 7 个调试成员名（二进制噪声除外），**无任何新日志格式串**。

## 三、隔离构建

- 构建区：`.temp/v6-build/opensand-core/`（改前完整树副本，600MB），仅同步 3 个修改文件后 `make -j4`；
- 结果：编译链接成功（唯一 warning 为既有代码 sign-compare，与本次无关）；
- 产物：`.temp/v6-build/.../libopensand_dama.so.0.0.0` → 已固化至 `.temp/v6-artifacts/libopensand_dama.so.0.0.0.v6`，md5 `de56bceb787d935caa71cc472e0a5b99`，11,703,336 B（v5.1 为 11,681,016 B，+22,320 B）；
- **生产库零改动**：`/usr/local/lib/libopensand_dama.so.0.0.0` 安装前后 md5 均为 `bdcd1965…`（多次断言）。

## 四、平台侧同步修改

### 4.1 monitor.py（强制验收项）

1. **METRICS 登记 14 列**（2 终端 × 7 字段）：`kind=state`（SAMPLE_LAST）、`group=dama`、`dir=ret`、单位与 CSV 列单位逐一对应（见测试 02）；
2. **列序一致性说明**：引擎 CSV 列序由其内部 map 决定（字母序），平台**按列名匹配**（`_col_idx`/`_match`），不依赖位置；测试覆盖字母序与注册序两种列序；
3. **既有语义零改动**：无任何既有条目被删除/放宽；顶部注释中过时的"GW ≈1 行/秒"已按实测修正为"≈106ms/行"；
4. **基线不下降**：`verify_monitor` 改前改后均 **18/18**（14 个新登记因 `st*_allocation.*` 既有模式相关豁免不触发"虚构登记"误报；列出现后正向"全列登记"自动满足——未放宽任何检查项）；
5. 新增探针的缺失/空值/过期测试见 tests/v6（空列不生成 0 序列等断言）。

### 4.2 v2_api.py — `/api/v2/slots` 三态 + stale

- **态 1 未注册**：CSV 缺失 / 无 `ttp_slot_start` 列 / 列不完整（拒错误映射，返回 missing_columns）→ `available:false, registered:false, state:1` + 原因 + required_probes；
- **态 2 已注册无计划**：列在场、窗口内全空 → `registered:true, state:2`，原因明确"单载波返向模式不产生计划或窗口内无分配"；**无值≠未注册**；
- **态 3 有计划**：`superframes:[{ts, sf, plans:[{tal, phy_carrier_id, slot_start, slot_count, sym_start, sym_count, plan_kbit, frame_id, sf}]}]`（按 ts 分组、≤limit 均匀抽样保留最新，默认 600 上限 2000）；
- **stale 判定**：基于实测节奏（GW 106ms/行）取阈值 **2.0s**（≈19 行无更新即过期），返回 `stale/age_s`；GW 离线返回 `gw_running:false`；不得把过期数据当实时展示由前端黄条强制声明；
- 保真度字段 `fidelity`：代表超帧口径 + 限制声明（不支持逐超帧全保真回放）。

### 4.3 前端 v2.js / v2.css — 时频图三态渲染（复用 DAMA 页既有卡片）

- **态 1/态 2**：空态卡（保留 required_probes 清单 / 原因说明），徽标区分"未注册 / 已注册·无计划 / 已采集 / 过期"；
- **态 3**：ECharts custom series 矩形——横轴=超帧内时隙序号（上限取观测最大 `start+count`，标注非配置总时隙）、纵轴=物理载波分行、ST-1 蓝 / ST-2 青；矩形按 `[start, start+count)` 半开绘制，右端不占格；tooltip 展示时隙/符号区间、容量、SF；
- **代表超帧回放**：下拉选择窗口内任意代表超帧（时间+SF#），默认最新；每 5s 轮询保持选择不跳变；过期为黄条警告且明示"最后已知计划，非实时"；
- **保真度提示**：图例区固定显示"每行=GW 输出周期末代表超帧（≈106ms≈4 超帧取末值）；不支持逐超帧全保真回放"；
- **无静态示意**：无真实数据时一律空态；`window.__V2_NO_BOOT__` 测试钩子与 `window.__v2SlotChart` 纯函数导出仅供单元测试，不影响生产行为；
- 总览页时隙卡同步升级三态摘要。

## 五、修改文件清单与 diff

| 文件 | 性质 | diff 行数 |
|---|---|---|
| `opensand-core/src/dvb/dama/DamaCtrl.h` | 引擎·新增 | 21（全部新增） |
| `opensand-core/src/dvb/dama/DamaCtrl.cpp` | 引擎·新增 | 26（全部新增） |
| `opensand-core/src/dvb/dama/DamaCtrlRcs2.cpp` | 引擎·新增 | 20（全部新增） |
| `test-platform/backend/monitor.py` | 平台·登记 | +14 条 METRICS + 1 条注释修正 |
| `test-platform/backend/v2_api.py` | 平台·解析 | slots() 重写为三态（_slot_columns→_slot_header/_col_idx/_even_sample/slots） |
| `test-platform/frontend/js/v2.js` | 前端·渲染 | 新增 buildSlotChartOption/三态渲染/测试钩子；约 +190 行 |
| `test-platform/frontend/css/v2.css` | 前端·样式 | +8 条时频图样式 |
| `test-platform/tests/v6/*` | 测试（新增） | 5 个测试文件 |
| `.temp/install-dama-slot-probes.sh` 等 4 脚本 | 脚本（新增） | 安装/预检/后验/回滚 |

完整 diff 存于 `.temp/v6-artifacts/diff-*.diff` 与 `releases/v6-phase1/`。

## 六、当前状态与停止线

- **已完成的代码实现**：引擎 v6（隔离构建通过）、monitor.py 登记、v2_api 三态、前端三态渲染、四脚本；
- **已通过的隔离测试**：语义 12/12、API/登记 13/13、引擎静态 8/8、性能与体积、浏览器图表单测、生产回归 7/7、verify_monitor 18/18；
- **尚未经过实体安装的项目**：引擎 v6 .so 未安装（生产仍 v5.1）；后端 8765 进程内仍为旧 v2_api/monitor 代码（新前端文件已由静态路由实时生效，与旧 API 响应向后兼容，当前页面正常）；
- **必须在安装窗口完成的端到端验证**：用户 `sudo bash .temp/install-dama-slot-probes.sh` → 实体重启窗口（停 ST2→ST1→GW→SAT / 起 SAT→GW→ST1→ST2）→ 后端 8765 重启 → `bash .temp/v6-postverify.sh`（14 列在场、态 2、18/18）；第三态（有计划时频图）需另行授权的多载波窗口。

**本轮到此停止，等待用户确认安装与重启窗口。**

> AI生成
---

## 七、安装与生效记录（2026-11-05 17:14 ~ 17:45 补录）

| 步骤 | 时间 | 结果 |
|---|---|---|
| 用户执行 `sudo bash .temp/install-dama-slot-probes.sh` | 17:14 | 生产库 md5 → `de56bceb…`（v6）；备份 `.bak-20261105-171457`（v5.1）；7 探针字符串+v5.1 兼容标记全部在场 |
| 用户确认重启窗口 | 17:20 | 经问题面板明确确认 |
| 助手经白名单代理停止四实体（ST2→ST1→GW→SAT） | 17:26 | 6494/6440/6052/5899 全部停止 |
| 助手按序启动 SAT→GW→ST1→ST2 | 17:29~17:31 | 新 PID 20592/20654/20713/20753 全部运行 |
| GW CSV 重建 | 17:34 | **163 列**（原 149+14 ttp 列），单载波下 ttp 值为空（态 2 预期，最近 200 行非空=0） |
| 后端 8765 重启（job-20261105-173604-20846-4511） | 17:36 | 新 v2_api/monitor 代码生效；V1/V2 均 200 |
| `v6-postverify.sh` | 17:38 | **全部 PASS**（库 md5/14 列/态 2/18 18/页面），多载波项按预期 SKIP |
| 浏览器回归 | 17:39 | V2 六页+V1 **7/7**，零 JS 错误；DAMA 页时隙卡徽标"已注册·无计划"、空态如实、无示意图形冒充（截图 v2-dama-state2.png） |

**勘误**：重启前询问中"旧 CSV 保留在原文件不删除"表述不准确——引擎在实体重启时按会话重建探针 CSV（gw6_0.csv 为新会话文件，与本项目历次重启行为一致）；此前会话数据不在现文件中，历史结论以文档与归档为准。

**当前基线**：verify_monitor 18/18；`/api/v2/slots` 稳定返回第二态；第三态（有计划时频图）待用户授权的多载波窗口验证。回滚路径保持有效：`sudo bash .temp/v6-rollback.sh 20261105-171457`（+ `--platform` 一并回滚平台文件）。

> AI生成

---

## 八、多载波窗口端到端验证记录（2026-11-06 08:25 ~ 09:22，第三态闭环）

窗口性质：用户 2026-11-05 安排的小规模双载波验证窗口（不改代码、不重装 v6、不改 sysctl）。**结论：14 列探针真实数据、slots 第三态、时频图真实资源块、双 ST 业务零丢包全部达成；生产单载波已按 md5 精确恢复、基线全绿。**

| 步骤 | 时间 | 结果 |
|---|---|---|
| 环境变化处置 | 08:22~08:27 | 机器重启（netns/实体/后端全停）；先归档 11-05 会话 CSV（54MB）→ 改为"注入后一次启动"，省一轮重启 |
| 配置判定补全 | 08:25~08:28 | **SAT 也必须加开关**（sat_carrier_channel_set.cpp:141/164 readSpot 被 SAT 复用，多载波通道对仅模式开启时填充）；static_carrier_binding 仅 GW 消费 |
| 注入 | 08:28 | GW 两行（与 MA1 样例 diff 为空）、ST1/ST2/SAT 各模式行；四文件 XML 合法 |
| 启动 | 08:30~08:32 | init-netns 重建后按序启动，ST1 08:31:06 / ST2 08:31:15 logon |
| 引擎验证 | 08:33~08:45 | GW CSV **165 列**（+rx_from_sat_phy0/1 模式门控列）；**14 ttp 列全部真实值**；绑定 ST1→phy0/ST2→phy1（ST 侧 received_phy 分布 100% 吻合）；换算链复算自洽（529kbps→14kbit/14slot/7504sym→ST 28kbit；151kbps→4kbit/3slot/1608sym→ST 8kbit） |
| API/前端 | 08:49~09:03 | `/api/v2/slots` **state:3**、600 超帧、真实计划（ST1 slot0..14@phy0、ST2 slot0..3@phy1）；V2 时频图真实资源块（截图 v2-dama-state3.png）；业务期间 RBDC 动态扩时隙（ST2 3→8/10/17/20） |
| 业务 | 08:51~08:57 | ping 双终端 10/10 零丢包；双 ST 并发 UDP 500K×20s 各 **487Kbps、0/864 丢包**（复刻 MA1） |
| 存证 | 08:57~09:05 | 会话 CSV/API JSON/截图/日志/任务归档 → `releases/v6-mc-window/evidence/`（38MB） |
| 恢复 | 09:07~09:14 | 逆序停止 → 恢复配置（四文件 md5 回 `b59ab510…`、多载波行清零）→ 重启（PID 5420/5455/5492/5529） |
| 终验 | 09:16~09:22 | 新会话表头回 163 列（门控列消失）；ping 8/8×2 零丢包；verify_monitor **18/18**；slots **state:2**（理由文本正确）；V1/V2 均 200 |

**遗留口径问题**（本窗口不改代码，详见 `releases/v6-mc-window/双载波验证窗口报告.md` 第四节）：
1. 前端 3 处 + 后端 1 处硬编码"单载波模式"静态文案（v2.js:864/951/1127、v2_api.py:330），多载波会话下显示口径错误（数据展示本身正确）；
2. GW CSV 行速率实测 ≈106ms/行（约 4 超帧/行，API fidelity 已固化），与此前"1s/行"记忆口径不符——对比/重采样口径需按实测修正；
3. 引擎日志未见 "MA1: return phy carrier" NOTICE（多载波激活已由三重证据确认，疑似日志级别过滤）；
4. "burst is not valid" 3 次（基线 0）、multicast frame failed 8 次（基线 2，IPv6 NDP 噪声），未影响业务。

**当前基线**：单载波生产态完全恢复——配置 md5 一致、verify_monitor 18/18、slots 态 2、双终端连通、V1/V2 200。第三态随时可按本节流程复现（注入 → 重启 → 验证 → 存证 → 恢复）。

> AI生成

---

## 九、多载波模式显示口径修正与最终归档（2026-11-06 10:00 ~ 10:45）

窗口性质：双载波端到端验证通过后的收尾轮——仅界面口径修正与最终归档，不开发新 MF-TDMA 功能。执行限制：不重启实体、不切生产配置、不改 XML/调度算法/探针/sysctl。

### 9.1 修正内容（4 处硬编码 + 同族 3 处，共 7 处口径）

| 位置 | 修正 |
|---|---|
| `frontend/js/v2.js:864` | 「单载波模式」硬编码徽标 → `id="dama-mode-badge"`，由 slots.mode 派生四态（单载波灰/多载波绿/未知灰/过期橙） |
| `frontend/js/v2.js:938` | 动态载波选择卡 notice"当前生产配置为单载波返向…" → `modeNotice(m)` 按会话表头派生 |
| `frontend/js/v2.js:951` | tc-note fallback"单载波模式：物理载波分配/切换不适用" → 后端派生 note + 中性 fallback |
| `frontend/js/v2.js:1121+1127` | 容量耗尽列硬编码"未采集" → 透传 monitor 既有采集 `phy_switch_count/capacity_exhausted` 真实值；注释按模式派生 |
| `frontend/js/v2.js:742` | modcod 表注"工作载波 phy 在单载波模式不产生" → 中性事实句 |
| `backend/v2_api.py:330` | note 硬编码"单载波生产模式：GW 不写…" → `_phy_note(mode)` 四态派生 |
| slots state2 reason | "单载波返向模式不产生计划，或窗口内无分配" → `_mode_reason(mode)` 按模式/新鲜度派生 |

### 9.2 模式派生设计（判据与红线）

- **判据（会话级表头结构，非探针值）**：表头含 `rx_from_sat_phy` 列 → 多载波（该探针注册受引擎 `return_multicarrier_mode` 门控，MA1 实现）；含 ttp 列而无 phy 列 → 单载波 v6；二者皆无 → 未知（v5.1）。新鲜度：mtime age > 2.0s（与 SLOT_STALE_S 同阈值）→ 过期。
- **红线（用户要求）**：不得以探针值判模式（单/多载波探针值语义不同）；单元测试含防回归锁（`test_probe_values_do_not_affect_mode`：allocated_phy/ttp 有值不改变表头判定）。
- 新增/改动：`v2_api._session_mode/_mode_reason/_phy_note`；slots() 三态注入 `mode`；terminals() 顶层 `session_mode` + rows 透传 `switch_count/capacity_exhausted`；前端 `modeBadge/modeNotice/modeExhaustInfo` 纯函数 + `__v2Mode*` 测试钩子。

### 9.3 测试与回归

| 测试 | 结果 |
|---|---|
| `tests/v6/test_mode_display.py`（新增，四态单元，多载波用例以 releases/v6-mc-window 真实归档 CSV 表头驱动） | 14/14 |
| `tests/v6/test_mode_display_browser.js`（新增：纯函数四态 + 真实单载波页面 + page.route mock 多载波/未知/过期，截图 4 张入 frontend-verify/） | 4/4 |
| `tests/v6/test_slots_api.py`（state2 断言与新文案同步） | 13/13 |
| 既有回归：test_slot_chart_browser.js / verify_monitor / V1/V2/API | 全 PASS（18/18、全 200） |

### 9.4 burst is not valid 调查结论（只读，不改代码）

判定为**引擎既有保护机制的正常触发，非功能缺陷**：帧通过 DVB 解析但 GSE 解封装零用户载荷 → burst 校验拒绝（丢弃 0 个包，零损失）。3 条全部位于 logon 过渡期（ST-2 登录后 1.1s 与启动 2.7 分钟处），报错同行 CSV l2_from_sat 出现小值 25/12 证实帧到达；C/N 9.21dB 平稳排除雨衰成因（对照 MA1 S400 衰落场景为洪流形态）；业务零丢包、queue_loss 零。"昨日基线 0 次"系日志样本过短不构成对照。完整报告：`releases/v6-mc-window/burst-investigation.md`。

### 9.5 最终归档（releases/v6-mc-window/）

| 目录/文件 | 内容 |
|---|---|
| 双载波验证窗口报告.md | 第八节窗口的完整报告 |
| burst-investigation.md | 本节 9.4 完整版 |
| evidence/ | 双载波窗口证据 38MB（会话 CSV/第三态 JSON/截图/任务归档/配置快照/launch 日志） |
| evidence/production-restore/ | 恢复终验：verify_monitor 18/18 输出、slots 态 2 JSON、ping 任务 JSON、配置 md5 校验、页面健康 |
| frontend-verify/ | 四态浏览器回归截图 ×4 |
| frontend-fix/ | 本轮 diff（v2_api/v2.js vs v6-phase1 备份）、新测试文件、单测/浏览器测试输出 |
| baseline-nov5-session/ | 窗口前 11-05 v6 单载波会话原始 CSV（54MB，防重建丢失） |

**最终基线（验收态）**：单载波生产运行（四实体 5420/5455/5492/5529 + 后端 8765）；verify_monitor 18/18；slots 态 2 + mode=single/fresh；V1/V2 全 200；多载波为已验证可切换形态（复现流程见第八节）。本轮重启的仅为平台后端 Web 进程（python 常驻需加载新 v2_api，与 OpenSAND 实体无关）。

> AI生成
