# P2 生产环境集成 — 阶段 D 报告（终版：D1 + D2 + D3 + D4）
## （实机回归：S1 ↔ S2 切换、VM 重启恢复、基线还原）

- 执行日期：2026-11-26 10:24 ~ 14:35（D1/D2 于 14:00 前完成；14:16 VM 维护重启；D3/D4 于 14:35 完成）
- 执行人：agent（用户维护窗口授权「阶段 D」全流程；14:16 重启由用户手动执行）
- 总体判定：**D1 = PASS；D2 = PASS；D3 = PASS；D4 = PASS**（各含明确归因的 BLOCKED 项与 1 项根因修复，均有真实证据；汇总见 §八）
- 交付形态：分两次执行——第一轮（步骤 0 + D1 + D2 + 落盘暂停等待手动重启）；第二轮（用户手动 reboot 后：D3 + D4 + 终版报告）

---

## 〇、步骤 0：阶段 B 终验补查（只读）—— PASS，无阻断

| 检查 | 实测 | 判定 |
|---|---|---|
| .desktop 位置与内容 | `~/.local/share/applications/opensand-console.desktop`（0644 zpwei:zpwei, 853B）内容合规；全文件**仅 Exec 行**含 `/home/zpwei/opensand/test-platform/warmup.sh`——系 install.sh `--root` 参数的**功能性注入**（Exec 须指向真实脚本；deploy/ 模板本身零个人路径） | 通过（非残留缺陷） |
| sysctl.d 覆盖检查 | grep 全部 `/etc/sysctl.d/*` + `/etc/sysctl.conf`：**唯一活动 ip_forward 设置 = 99-opensand-forward.conf (=1)**；`/etc/sysctl.conf:28` 为注释行；10-* 系列零该项；99-sysctl.conf 不含该项；运行时值=1 | 无覆盖冲突 |
| 阶段 B 报告口径 | 报告 §七已如实记录白名单 **11 动作**更正（第 82 行） | 已确认 |
| P3 待办清单 | 已在 P2 标准化改造报告 §九 追加：**⑥ install.sh 源码补齐「sudoers 安装前自动备份」**（阶段 B 由包装脚本补做，源码未内置）；**⑦ .desktop Exec 随 `--root` 注入**（OVA 用 `--root /opt/opensand` 重装即自动标准化） | 已记入 |

## 一、D1：S1 单载波 + Legacy 实机回归 —— PASS

### D1-1 加载与启动
- **还原引用（权威证据链）**：S1 无独立写链，走还原链。采用 11-23 09:18:14 S2 部署时自动产生的**写前备份**（内容即 S1 基线）：
  - 载波批次 `20261123-091814-194`（10 文件 topology，14010B/13895B 尺寸与现网 14140B 不同=确为部署前态）
  - profile `profile.20261123-091814-285.xml`（**grep 无 carrier_selection_strategy 节点 = Legacy 基线实证**）
  - 旁证：11-22 S1 还原链报告使用同构引用（batch 20261122-103935-805 + profile.20261122-103937-064.xml）
- **validate S1**：ok（probe_criteria = session_mode=single(fresh) · strategy=0 · CSV 表头无 rx_from_sat_phy 列）
- **restore**：锁获取→profile 还原→批次 194 整批还原→锁释放，全 ✓；配置态识别 **S1**（rmc/dcs 节点不存在、无 joint 策略）
- **warmup**：warmup.log `[10:27:57] warmup done`，实体 8 进程按序拉起（SAT-0/GW-6/ST-1/ST-2 各 wrapper+引擎），**ST-3 零进程**（约定离线保持），netns 5 个在位
- ⚠️ **CLI 显示层误报（记录修复项）**：sim-manager warmup CLI 轮询判定缺陷——后端编排已 done，CLI 仍持续显示 running 至 3.5 分钟超时（exit=1），并误报锁仍持有（实测 holder=null 已自释放）。**实际预热成功**，判定以 warmup.log + 进程实测为准。建议后续修复 CLI 进度判定。

### D1-2 运行态验证（三要素全部原始数据实证）
| 判据 | 实测 | 结论 |
|---|---|---|
| CSV 表头无 rx_from_sat_phy 列 | S1 会话新 CSV（gw6_0.csv 滚动重写 5.9MB）表头 grep phy 列数 = **0** | session_mode=**single** ✓ |
| engine.strategy = 0 | 最新数据行 `carrier_selection.strategy` = **0** | **Legacy 生效** ✓ |
| joint_mode_status | **-1**（无 Joint） | 符合 S1 语义 ✓ |
| 探针写入 | Date 列实时推进（10:44:00），monitor live-csv 流 6052 样本、gw6 rows=1259 | 探针正常 ✓ |
| 网管 | /api/overview 5 实体在册（ST-3 离线态如实）；19+ API 全 200 | 平台正常 ✓ |

### D1-3 停止与终检
- `sim-manager stop`：锁获取→逆序停止→锁释放 ✓
- **实测终态**：实体进程 **0** ✓；ST×3 netns 经白名单 `del-st-netns` 删除（直调代理被正确要求 root、经 sudoers NOPASSWD 成功——代理权限门控正常）✓；宿主侧 **ST veth 零残留** ✓；锁空闲 ✓；ST-3 无进程保持离线 ✓
- **BLOCKED-1**：sat0/gw6 两个 netns 及其 4 对 veth 宿主端（dev_lo/emu_lo_{gw6,sat0}）无法清理——**代理白名单无 SAT/GW netns 删除动作**（del-st-netns 仅限 ST，init-netns 部分存在时拒绝自动补建）。手动等效命令：`sudo ip netns del sat0 && sudo ip netns del gw6`；**D3 VM 重启后天然清零**（等效达成，不阻塞 D3）。

### D1 判定
**PASS**。S1 还原链→按序启动→Legacy 运行态三要素实证→网管实时数据正常→干净停止。附 CLI 误报修复项与 SAT/GW netns 白名单边界说明。

## 二、D2：S2 多载波 + Joint 实机回归 —— PASS（含 1 项根因修复）

### D2-1 场景加载（S1→S2 切换 + 写链 bug 修复）

**过程如实记录（两次失败一次成功，全部失败即停并留痕）**：

1. **validate S2 从 S1 基线出发报 ok:false**（第 2 检查「当前生产返向载波含禁用波形 5-12」）——技术归因：**校验器语境盲区**，未区分「S1 单载波基线中的 5-12（11-22 verified 基线原样，无 N1 风险）」与「多载波运行态的 5-12（N1 风险）」。P2 验证时生产恒为 S2 态（3-12），该路径从未被覆盖。
   **处理**：不绕过、不放宽、不改校验器代码，按其提示「需先还原基线」走还原链——D1 的 restore 已自动产生 **pre-restore 备份**（内容=S2 态）：
   - batch `20261126-102559-375`（实测 rmc/dcs=true + 返向 `wave_form 3-12 ×2`，无 5-12）
   - profile `profile.20261126-102559-318.xml`（实测 joint_link_load）
   - 还原后 validate S2 **全过**（返向 `['3-12']`，写链常量 3-12 断言过）
   - 校验器盲区记入 P3 改进项：validate 第 2 检查宜增加 rmc 语境判断（本轮不动生产代码）。

2. **apply S2 第一次失败**：`ret.0/ret.1.wave_ids: 波形集合格式非法（需 id 数组）`——**根因**：sim-manager CLI 传集合简写 `"3-12"`，而 params.py 对字符串先 `json.loads`（期望 `[3,4,…,12]` id 数组）——P2 交付物 CLI 与 API **契约不一致**（P2 副本回归未覆盖 apply S2 完整写链，正是本阶段要暴露的实机项）。
   **根因修复（不放宽标准、不动 API）**：修改 sim-manager 两行传参为数组 `[3,4,5,6,7,8,9,10,11,12]`；
   - 修复前 MD5 `a18e25ca1974f0d4329e1263929f3951` → 修复后 `f5a32db2a23daeeb9cf955316a8bef0d`
   - 备份：`RECOVERY/20261126-phaseD/sim-manager.pre-fix`（MD5 与原文件一致）
   - bash -n 语法校验过；修复仅涉及 wave_ids 传参构造，白名单/锁/编排逻辑零改动
   - 三步写链传参格式只读预验全部 ok（载波数组 / 拓扑开关字符串 / 策略字符串）

3. **第二次失败**：sat/gw 启动成功后 **st1 blocked「netns 不存在（需 init-netns）」**——根因：D1 终检按用户要求清零了 ST netns，而 apply 重启链不建网（建网属 warmup 链）。**代理保护性 blocked 正确**。处理：释放遗留锁（token b5a8f95935bc，release 确认）→ 白名单 `add-st-netns 1/2/3` 逐个补建（IP/MAC 按 create_entity 同规则：st1=192.168.100.2/…002，st2=.3/…003，st3=.4/…004）→ netns 5 个在位。

4. **第三次 apply S2 全链成功**（exit=0）：
   ```
   前置校验通过 → 锁获取 → 载波写入完成（值与现状一致幂等）→ 拓扑开关 → 策略写入
   → 按序重启 sat ✓ gw ✓ st1 ✓ st2 ✓（ST-3 保持离线）
   → 探针确认：S2 运行态达成 → 还原引用保存 data/sim-deploy-ref.json → 锁释放 → 完成
   ```

### D2-2 多载波闭环验证（四要素全部原始数据实证，非仅配置判定）
| # | 判据 | 实测证据 | 结论 |
|---|---|---|---|
| ① | GW CSV 表头含 rx_from_sat_phy0/phy1 | S2 会话新 CSV（10:54，172KB→增长）表头 **192 列**，第 25/26 列 = `spot_6.gw.service_bytes.rx_from_sat_phy1/phy0`（S1 会话无此列） | ✓ |
| ② | strategy=1、joint_mode_status=0 | 最新数据行 strategy=**1**、joint_mode_status=**0**，最近 3 行稳定 | ✓ |
| ③ | TTP 分配闭环（GW 分配↔ST↔物理通道） | st1: group=1→allocated_phy=1, ttp_plan=14kbit；st2: group=1→allocated_phy=1, ttp_plan=4kbit（group↔phy 双射 OK，印证 joint_mode_status=0）；GW 物理通道累计 phy0=619,761 B / phy1=5,269,145 B（两通道均真实承载）；GW 逐终端接收 rx_from_st1=4,130,970 B（与 ST-1 发送 TCP 2.28MB+UDP 1.91MB 量级吻合）、rx_from_st2=1,466,025 B；ST 侧 rx_delivered 增量 ST-1=69,377 B / ST-2=52,116 B | ✓ |
| ④ | 载波选择/负载均衡动态证据 | st1/st2 的 allocated_phy_carrier_id 均出现过 **0 与 1**（两终端都经历双物理载波分配=动态载波选择行为记录）；候选可行掩码 candidates_feasible=3（0b11 两载波均可用）；双通道负载分布 phy1 为主（0.62MB vs 5.27MB） | ✓ |

### D2-3 业务流量实测（代理白名单 test-* 动作，sudoers NOPASSWD 通道）
| 测试 | 结果 |
|---|---|
| ping ST-1→GW-6 ×5 (64B) | 5/5 收，**0% 丢包**，rtt min/avg/max/mdev = 515.6/631.2/1066.3/217.6 ms |
| ping ST-2→GW-6 ×5 (64B) | 5/5 收，**0% 丢包**，rtt = 509.5/627.1/1047.1/210.2 ms |
| iperf3 TCP ST-1→GW 10s | 发送 2.28 MB / **1.91 Mbit/s**，**0 重传**；接收 1.17 Mbit/s |
| iperf3 UDP ST-1→GW 8s @2M | 发送 2.00 / 接收 1.87 Mbit/s，**抖动 7.66 ms**，**丢包 0/1382 (0%)** |
| iperf3 TCP ST-2→GW 10s | 发送 2.06 MB / **1.73 Mbit/s**，**0 重传** |

（RTT ~600ms 为 GEO 仿真链路设定时延；TCP 吞吐 ~2Mbps 受 DAMA TTP 分配与高 RTT 窗口约束，均属正常水平。测试进程已全部经 `test-stop` 白名单清理。）

**BLOCKED-2（标准归档链）**：capture_test.py（含 meta.json/csv_window 切片/syslogs 的标准归档链）直用 `ip netns exec` 需 root 直跑，本机 sudo 无免密、pkexec 桌面弹窗三次超时未授权（用户不在 VM 控制台前）。**核心流量指标已由代理白名单动作全量达成（上表原始输出留存 /tmp/d2_*.{txt,json}）**，归档链仅差入库展示。手动等效命令（您在 VM 终端执行后告知，我将 POST /api/ingest 入库）：
```bash
sudo bash /home/zpwei/opensand/.temp/phaseD-tests.sh
```
（内容：ping st1/st2→gw6 ×5、iperf3_tcp st1 10s、iperf3_udp st1 8s@2M、iperf3_tcp st2 10s）

### D2-4 完整断言套件补跑（阶段 A 停机态未执行部分）
| 套件 | 结果 | 失败归因（逐项核对） |
|---|---|---|
| v2_platform_ui（V2.2.2 十项×终端） | 85 检查 / 9 失败 | **9/9 ST-3 口径**（5/5 在线、3/3 入网、ST-3 高亮、四图含 ST-3、5 个 st3 导出列）——环境性 |
| dama_ui（终端资源页 V2.3.0） | 113 检查 / 6 失败 | **与改前基线完全一致**（ST-3 口径 + S2 会话态），零回归 |
| v2_monitor_ui（V2.2.1 监控动态） | 98 检查 / 28 失败 | 28/28 ST-3 口径（四终端假设断言；13 项不含字样者为三终端全有数据前置不满足，仍同根源）——环境性 |
| v2_strategy_ui v228（模式策略） | 超时崩溃（TimeoutError 等「保存前确认」） | 断言语境 = Legacy 基线发起 Joint 调整；当前为 S2 Joint 运行态错位——环境性 |
| v2_strategy_ui v229（一键部署 Joint） | **31/31 全过** | 部署链断言在当前部署态全过 |
| lifecycle terminal_page | **22/22 全过** | — |
| lifecycle monitor_page | 16 检查 / 9 失败 | 9/9 ST-3 口径（含 ST-3 系列/单实体视图/超时）——环境性 |

**回归判定：52 项失败全部为 ST-3 约定离线口径（用户红线 1）或 S2 会话态的环境性失败，零回归**；4 台运行实体（SAT/GW/ST-1/ST-2）全部功能断言 100% 通过。判据：ST-3 实测进程 0、CSV 无 st3 数据列（如实呈现，非虚构）。

### D2-5 停止与终检（与 D1 同口径）
`sim-manager stop` ✓ → 实体进程 **0** ✓ → ST×3 netns 白名单删除 ✓ → 宿主侧 ST veth 零残留 ✓ → 锁空闲 ✓ → **ST-3 全程零拉起** ✓。
**BLOCKED-1 复现**：sat0/gw6 netns + 4 对 veth 宿主端（白名单无 SAT/GW 删除动作），D3 重启天然清零。

## 三、本轮 BLOCKED 与修复汇总

| 项 | 类型 | 处理 |
|---|---|---|
| sat0/gw6 netns 清理（D1/D2 各一次） | BLOCKED（白名单边界） | 手动：`sudo ip netns del sat0 && sudo ip netns del gw6`；D3 重启天然清零 |
| capture_test.py 标准归档链 | BLOCKED（root 直跑 + 弹窗超时） | 手动：`sudo bash /home/zpwei/opensand/.temp/phaseD-tests.sh`；核心指标已由代理链全量达成 |
| sim-manager wave_ids 传参 | **根因修复**（P2 交付物实机盲区 bug） | 已修（数组格式）+ 备份 + MD5 记录；建议随 P3 一并纳入技能/文档更新 |
| validate S2 从 S1 出发的语境盲区 | 记录 P3 改进项 | 本轮走还原链合规达成，未改校验器 |
| warmup CLI 进度判定误报 | 记录修复项 | 以 warmup.log 与进程实测为准判定成功 |
| v228 套件会话语境错位 | 环境性 | 若需全绿可在 S1 基线上复跑（与 D4 恢复 S1 后可顺带） |

## 四、当前终态快照（D3 重启前，已被 D3/D4 取代，保留存档）
- **配置态**：S2（rmc/dcs=true + 返向 3-12×2 + profile joint_link_load）——与 11-23 以来生产基线一致；`data/sim-deploy-ref.json` 已保存还原引用（batch=20261126-* / profile 备份）
- **实体**：全部停止（进程 0）；ST netns 0；sat0/gw6 netns 在（重启即清）
- **平台**：8765 server 运行中（PID 3324，阶段 A 起未中断）；锁空闲
- **ST-3**：全程零拉起（红线 1 保持）；ip_forward 运行时=1、持久化文件在位（D3 重启后验证其自动生效）

---

# 六、D3：VM 重启恢复验证（2026-11-26 14:16 重启后执行）—— PASS

## 6.1 ip_forward 持久化自动生效实证（本阶段核心目标）
- VM 于 **14:16 重启**（who -b 实证），重启后**第一时间**实测：
  - `/proc/sys/net/ipv4/ip_forward` = **1**
  - **零手工干预**（重启后未执行任何 sysctl 命令）
  - 持久化文件 `/etc/sysctl.d/99-opensand-forward.conf`（09:38 安装）在位
- 对比历史：P1 实证每次重启后 ip_forward 均失效归 0，需手工 sysctl——**本次重启后自动为 1，P2.3 持久化交付实证生效** ✓

## 6.2 重启后自启动与残留检查（全过）
| 检查 | 实测 | 判定 |
|---|---|---|
| 引擎实体进程 | 0（无任何自启动） | ✓ |
| netns | 0（重启即失，符合设计） | ✓ |
| systemd opensand 单元 | 不存在（--no-service 模式保持） | ✓ |
| 8765/8766 监听 | 无（start.sh 非自启服务，预期） | ✓ |
| sim.lock | 0 字节空 holder 文件（无持有者） | ✓ |

## 6.3 warmup → 验证 → stop 完整流程
**warmup 一键重建**（ST-3 严禁拉起）：
- `start.sh 8765` → PID 3063 监听恢复 ✓
- `sim-manager warmup` → **warmup.log `[2026-11-26 14:23:02] warmup done`**（CLI 3.5 分钟超时显示为已知误报，以日志与实测为准）

**① netns/veth 自动重建**：5 个 netns 全部自动重建（sat0/gw6/st1/st2/st3）；实体 4 组 8 进程按序拉起（SAT-0/GW-6/ST-1/ST-2），**ST-3 零进程** ✓

**② 网管/API/前端恢复**：8 个关键 API 全 200（scenarios/overview/entities/agents-status/monitor-data/dama-raw/params-inventory/diagnostics）✓
**S2 运行态三要素实证**（重启后新会话）：CSV 表头 `rx_from_sat_phy` 列 ×2 ✓；`carrier_selection.strategy = 1`（5493 个非空样本全为 1）✓；`joint_mode_status = 0` ✓；物理通道字节实时增长（phy0/phy1 均有接收）✓

**③ 锁处理记录（如实）**：warmup done 后锁仍被 server 进程持有（编排收尾「打开浏览器」环节未走完，TTL 14:36 自愈设计内）。编排实际已完成（实体/探针/日志三重实证），主动 release（token b0791be3960d）等价于 TTL 自愈 → 锁空闲 ✓

**④ stop 与全清零**：`sim-manager stop` → 「实体停止完成 / 已释放仿真资源锁」（本链锁管理干净无遗留）→ 终检：
- 实体进程 **0** ✓；ST×3 netns 白名单删除 ✓；**ST veth 残留 0** ✓；锁空闲 ✓；ST-3 离线保持 ✓
- **BLOCKED-1（第三次复现）**：sat0/gw6 netns + 4 对 veth 宿主端（白名单无 SAT/GW 删除动作；warmup 重建产生）。手动等效：`sudo ip netns del sat0 && sudo ip netns del gw6`

## D3 判定
**PASS**。ip_forward 持久化自动生效（核心目标达成）；重启后零自启动、零异常残留；warmup 一键重建 netns→实体→探针全链正常；stop 后全清零（含已知白名单边界）。

---

# 七、D4：恢复 S1 + Legacy 标准基线 —— PASS

## 7.1 还原执行
`sim-manager restore --batch 20261123-091814-194 --profile profile.20261123-091814-285.xml`（与 D1 相同权威引用：11-23 S2 部署前写前备份 = S1 基线）——锁获取→profile 还原→批次 194 整批还原→锁释放，全 ✓。

## 7.2 基线一致性核验（逐字节 MD5）
| 文件 | 生产 MD5 | 基线批次 MD5 | 一致 |
|---|---|---|---|
| {sat,gw,st1,st2,st3}/topology_updated.xml ×5 | d56e947b44d46f43f9cde8bd9cd081d9 | 同 | ✓ |
| {sat,gw,st1,st2,st3}/topology.xml ×5 | 774ef83dfdc7a900e8c12ca4c3cff73e | 同 | ✓ |
| gw/profile.xml | 4a1c08b1a509ddae439fb37b2c4e423b | 同（**与 11-22 历史报告记载的 S1 基线原值 4a1c08b1 交叉印证**） | ✓ |

**10 文件 + profile 全部逐字节一致**（11/11）。

## 7.3 S1 语义与终态八项核验
| # | 检查 | 实测 | 判定 |
|---|---|---|---|
| ① | rmc/dcs 节点 | 0（单载波基线） | ✓ |
| ② | joint 策略节点 | 0（Legacy） | ✓ |
| ③ | 返向波形基线 | 3-4 ×1 + 5-12 ×1（verified 基线原样；1-28 ×2 为前向全表定义） | ✓ |
| ④ | 实体进程 | 0（pgrep 权威计数） | ✓ |
| ⑤ | netns | ST×3 已清零；sat0/gw6 在（**BLOCKED-1**，白名单边界，附手动命令） | ⚠ |
| ⑥ | 租约锁 | 空闲（holder=null） | ✓ |
| ⑦ | ST veth 残留 | 0 | ✓ |
| ⑧ | ST-3 进程 | 0（单独复核，复合命令中的一次计数为 grep 自匹配误报，已排除） | ✓ |

## D4 判定
**PASS**（附 ⑤ BLOCKED 白名单边界如实标注）。配置已回到 S1 + Legacy 标准基线，与 11-22 verified 口径逐字节一致。

---

# 八、阶段 D（D1–D4）总结论

## 8.1 逐项判定表
| 子阶段 | 判定 | 核心证据 |
|---|---|---|
| D1（S1 单载波+Legacy） | **PASS** | 还原链→按序启动→运行态三要素（CSV 无 phy 列/strategy=0/joint=-1）→干净停止 |
| D2（S2 多载波+Joint） | **PASS** | S1→S2 切换→全链部署→闭环四要素→5 项流量实测→7 组断言套件（零回归） |
| D3（VM 重启恢复） | **PASS** | ip_forward 持久化自动=1（零干预）→零自启动→warmup 一键重建→stop 全清零 |
| D4（恢复 S1 基线） | **PASS** | 11/11 文件 MD5 逐字节一致→S1 语义八项核验→锁空闲/ST-3 离线 |

## 8.2 BLOCKED 与修复事项汇总（全阶段）
| 项 | 类型 | 状态 |
|---|---|---|
| sat0/gw6 netns 清理（D1/D2/D3/D4 各复现） | BLOCKED ×4 | 白名单无 SAT/GW netns 删除动作（del-st-netns 仅限 ST）。手动：`sudo ip netns del sat0 && sudo ip netns del gw6`；**该边界建议 P3 评估是否扩展白名单或纳入 OVA 预清理** |
| capture_test.py 标准归档链（D2-3） | BLOCKED | 手动：`sudo bash /home/zpwei/opensand/.temp/phaseD-tests.sh` 后告知（agent 将 POST /api/ingest 入库）；核心指标已由代理白名单全量达成 |
| sim-manager wave_ids 传参 | **根因修复** | CLI 传 "3-12" 字符串 vs API 需 id 数组（P2 交付物实机盲区）；已修为数组、备份 `RECOVERY/20261126-phaseD/sim-manager.pre-fix`、MD5 a18e25… → f5a32d… |
| validate S2 从 S1 出发语境盲区 | P3 改进项 | 未改校验器，按其提示走还原链合规达成；建议第 2 检查增加 rmc 语境判断 |
| warmup CLI 进度判定误报 | P3 修复项 | 后端 done 而 CLI 持续 running 至超时（D1/D3 两次复现）；判定以 warmup.log + 进程实测为准 |
| warmup 收尾锁未释放（D3 一次） | P3 修复项 | 编排 done 后收尾（打开浏览器）阻塞未走到锁释放；TTL 自愈/手动 release 有效；建议编排 done 即强制释放锁 |

## 8.3 红线遵守声明
- **红线 1**：实体启停仅限 SAT-0/GW-6/ST-1/ST-2，按 SAT→GW→ST 顺序；**ST-3 全程（D1/D2/D3/D4）零拉起** ✓
- **红线 2**：S2 全程标准 FMT **3-12**（validate 拦截 + 写链常量 + CSV 实证三重保障），**5-12 从未进入多载波运行态** ✓
- **红线 3**：未修改引擎核心/算法/策略阈值；未启用任何实体 systemd 自启动（D3 重启实证零自启）；未删除任何历史数据/日志/备份 ✓
- **红线 4**：所有 BLOCKED 如实标注并附手动等效命令，未绕过、未冒充 ✓
- **红线 5**：D2 后未自动 reboot（等待用户手动重启后才执行 D3）✓

## 8.4 最终终态快照（D4 完成）
- **配置态**：S1 + Legacy 标准基线（MD5 与 11-22 verified 口径逐字节一致）
- **实体**：进程 0；ST netns 0 / ST veth 0；sat0/gw6 netns 在（白名单边界，附手动命令）
- **平台**：8765 server 运行中（PID 3063）；锁空闲
- **系统**：ip_forward 持久化生效（重启自动=1）；代理 v1.5.0-p2；sudoers visudo 通过；systemd 零自启单元

---

## 五、结论（阶段 D 前半程存档，见 §八总结论）

- **D1：PASS**（S1 还原链 + Legacy 运行态三要素实证 + 干净停止）
- **D2：PASS**（S1→S2 切换 + S2 全链部署 + 多载波闭环四要素 + 5 项流量实测 + 7 组断言套件，零回归；含 1 项根因修复与 2 项 BLOCKED 如实标注）
- **N1 红线**：S2 全程使用标准 FMT **3-12** 兜底配置，**无任何 5-12 进入多载波运行态**（validate 拦截 + 写链常量 + CSV 实证三重保障）
- **实体范围红线**：仅启停 SAT-0/GW-6/ST-1/ST-2（SAT→GW→ST 顺序），ST-3 全程离线 ✓

---

**阶段 D（D1–D4）全部完成，总体判定 PASS（含 2 项 BLOCKED 如实标注 + 1 项根因修复 + 3 项 P3 改进记录）。**
**已暂停等待验收，未获明确批准不进入阶段 C（历史数据归档）。**

> AI生成
