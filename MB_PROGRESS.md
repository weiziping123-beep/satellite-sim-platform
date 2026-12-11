# MB 进度（MB_PROGRESS）

## 2026-11-02（会话进度）

### 已完成

1. **审计**：工作区（无 AGENTS/CLAUDE/SKILL 规范文件；非 git 仓库，版本管理靠 .temp 快照+MD5）；
   MA2 优化报告+关联证据完整阅读；运行环境实测（4 实体生产单载波运行、配置 8/8 MD5 PASS、
   rmem_max=8388608 生效无持久化——重启丢失风险已记录 baseline_ma2_frozen.md）
2. **MB 任务范围确认**：MB_TASK_SCOPE.md 落盘（严格区分已明确/推导/缺失三类；
   R5 决议=组跟随映射依据 A 阶段实测数据；三终端场景记环境缺项）
3. **基线冻结**：.temp/phaseB-mb/baseline_ma2_frozen.md（环境快照+已知结论+操作边界）
4. **代码实现**：4 文件最小差异（详见 MB_CHANGELOG.md）；本地构建全通过；
   conf 单元测试 8/8 PASS（conf_mb_test.cpp，证据 conf_mb_test_result.txt）
5. **进度文档**：MB_EXECUTION_PLAN.md / MB_CHANGELOG.md / 本文件

### 修改文件

opensand-core/src/conf/OpenSandModelConf.{h,cpp}、dvb/dama/DamaCtrl.h、DamaCtrl.cpp、
DamaCtrlRcs2.h、DamaCtrlRcs2.cpp（回滚快照 .temp/phaseB-mb/src-backup/，6 文件 MD5 已存）

### 遇到的问题

- 并行 make 错误被管道 tail 掩盖（dama 首次编译失败未察觉）→ 直接重编定位花括号错乱并修复；
  教训：构建链改用 `grep -E "error"` 检查而非 tail
- initPhyCarriers 中 v5 防抖参数尚未注入（init() 先于 setCarrierSwitchPolicy）→ 映射 NOTICE
  移至首次 buildTtpMulticarrier（届时参数已就绪）

### 下一步（待执行）

**受控安装**（需用户终端执行 sudo make install && sudo ldconfig——唯一暂停点）→
MB.1-MB.7 测试矩阵 → 单载波+MA2 关键场景回归 → 环境恢复 → 报告交付

### 安装影响预估

实际字节变化的产物：opensand 主程序、libopensand_dama.so、libopensand_plugin.so（conf_core 整合）；
其余库内容不变。安装前基线备份将先行完成（.temp/phaseB-mb/install-backup/）。

> AI生成

### 环境差异记录（2026-11-02 08:49，安装准备时发现）

基线冻结时（2026-11-01 21:08）状态：4 实体生产单载波运行 + 平台后端 8765 在线。
本次检查状态：**0 实体运行 + 平台后端已停止**（server.log 时间戳 10-31 10:35 未更新，
进程无 server.py）。差异原因：隔夜后会话/进程终止（无证据指向配置或代码问题；
生产配置 8/8 MD5 复核仍 PASS，rmem_max=8388608 仍生效）。
处置：实体停止态恰好是安装所需前置（无需额外操作）；平台后端为测试必需基础设施，
按 start.sh 重启（数据目录/archive 不受影响）。不覆盖任何配置。

> AI生成

## 2026-11-02（测试执行与收尾）

### 安装（两次，用户终端 sudo 执行）

- 第一次：MB 代码 4 文件产物（opensand 主程序/dama/plugin），安装前基线已备份
  （.temp/phaseB-mb/install-backup/，opensand 0241cc85 / dama 22f4bd2f）
- 第二次：日志可见性修复增量（4 处 MB 事件 NOTICE→ERROR，仅 dama 库变更），
  二装后 dama=92e4cc82 / plugin=5ba5850b（当前已装库复核一致）

### MB 测试矩阵（全部 PASS，证据 .temp/phaseB-mb/evidence/）

| 用例 | 判定 | 核心证据 |
|---|---|---|
| MB.1 C/N 触发迁移 | ✅ | ST2 17dB→组1→组0、phy1→0（SF#9398 事件）；迁移后 288K 0% 丢；rx_phy0 Δ659KB/phy1 Δ0 |
| MB.2 上调路径 | ✅ | 恢复→fmt3→8→组0→1 上调，延迟 ~12s（ACM+confirm 防抖） |
| MB.3 防抖 | ✅ | ST1 自然雨衰 15min：10 次切换 vs ~9 次穿越，间隔 80/121s=深谷半周期，无乒乓 |
| MB.4 并发公平 | ✅ | 2M×2 双 0% 丢；L3 份额 47.3%/52.7%；时隙零冲突（三终端=环境缺项） |
| MB.5 切换过渡 | ✅ | 打流中切换零丢包（中断全在 kill/重启窗）；每超帧独立计划零重叠 |
| MB.6 容量耗尽 | ✅ | 8M→实收 6.69M 0% 丢（载波B 7.08M 容量）；DAMA 受理钳制 7646K；FIFO 零丢弃 |
| MB.7 回落 | ✅ | 恢复→phy0→1 回迁（SF#15715 事件）；探针全程一致无中间态 |

### 回归（全部通过）

- 单载波单终端 491K 0%（T20261102-095503）
- 单载波双终端并发：ST2 0%；ST1 撞雨衰深谷（环境因素，RLE 1 条同步定性，见下）
- ST1 避谷复测 487K 0%（T20261102-095736）
- MA2 回归 A（同载波 500K×2 静态绑定）：双 487K 0% 丢 + 无 MB dynamic 日志（静态兼容）
- GW socket 层：gw6 netns 全会话累计 **RcvbufErrors=0 / InErrors=0**（UDP InDatagrams=494,304）

### RLE 独立观察（evidence/rle_observation.md）

第二实例 1 条 Wrong RLE trailer（09:56:16，Module 6）：时戳精确落于 ST1 雨衰深谷窗
[09:55:57,09:56:23]（logon 09:54:05.289 +125s ±13s），并发回归测试窗内，与 E1c/MA2
既往定性一致（深谷 fmt 切换损坏帧，环境因素非回归）；深谷外（含 MA2 回归 A、避谷复测）
零 RLE 错误。第一实例日志被 09:53 重启覆盖，RLE 计数未采集（如实标注）。

### rmem_max 环境事实修正（10:15 收尾时发现）

- 宿主机 **08:26:56 重启**（uptime 实证）；MA2 的 rmem_max=8388608 无持久化，重启即失。
- 本文件 08:49 段记录的"rmem_max=8388608 仍生效"**不可作为测试期取值依据**（无 journal/
  bash-history 证据可复核用户是否于重启后重设；当前实测 212992）。
- **结论不受影响**：gw6 netns 累计 RcvbufErrors=0 → 今日全部测试在任一 rmem 取值下均
  无 socket 溢出，MB 0% 丢包结论与 rmem 无关。MA2 回归 A（500K×2=1M 聚合）远低于
  11-01 实测的丢包触发等级（6M 聚合），该回归在默认 rmem 下同样成立。
- **当前生产与 MA2 冻结基线存在一项主机侧偏差**：rmem_max=212992（默认）。恢复命令
  （需用户执行）：`sudo sysctl -w net.core.rmem_max=8388608`；回滚：`=212992`。
  agent sudo NOPASSWD 白名单不含 sysctl，助手无权限代执行。

### 环境恢复（10:09-10:13 完成）

1. 停实体（ST→GW→SAT，agent stop，全部 ok 无残留）
2. 还原 4×topology_updated.xml（backup-prod），**8/8 MD5 PASS**，
   多载波测试残留（return_multicarrier_mode/static_carrier_binding）清零
3. ST2 profile 与生产备份 MD5 一致（2dB）；GW 防抖参数完好（confirm_sf=10/dwell_sf=38）；
   infrastructure 4 份本就一致未动
4. 重启实体（SAT→GW→ST1→ST2），ST1 logon MAC1 10:10:13 / ST2 MAC2 10:10:16，
   新日志仅启动与 logon 瞬态错误（与既往模式一致，无持续错误）
5. 数据面冒烟：ST1→GW ping 3/3 收包 0% 丢（T20261102-101335-web，RTT 520-1070ms）
6. 平台状态：4 实体 running + netns_ok + ip_forward=true

### 下一步

撰写最终报告《第四阶段B-MB动态载波选择与时隙分配验证报告.md》→ 交付后停止，
等待用户指示（不自动进入下一阶段）。

> AI生成
