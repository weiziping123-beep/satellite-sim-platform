# MB 执行计划（MB_EXECUTION_PLAN）

**依据**：MB_TASK_SCOPE.md（已明确项）+ 设计报告 §4.2/§6/§八
**模式**：连续执行，仅"受控安装"因需 sudo 为唯一暂停点

## 执行顺序

| # | 任务 | 状态 |
|---|---|---|
| 0 | 环境基线冻结（MA2 成果核对+记录） | ✅ 完成（baseline_ma2_frozen.md） |
| 1 | 代码实现（4 文件最小差异：conf 开关/组跟随映射/切换观测/容量耗尽观测） | ✅ 完成（本地构建+conf 单测 8/8） |
| 2 | 受控安装（用户 sudo make install） | ⏸ 等待用户 |
| 3 | MB.1 C/N 触发迁移（ST2 Ideal 衰减受控劣化 2→8dB） | 待执行 |
| 4 | MB.2 上调确认（衰减恢复爬坡，观察 reason 6→5 + confirm_sf=10） | 待执行 |
| 5 | MB.3 防抖（ST1 自然雨衰扫掠 or ST2 边界抖动；切换次数 vs 边界穿越） | 待执行 |
| 6 | MB.4 并发公平（两终端满载，符号份额——三终端记环境缺项） | 待执行 |
| 7 | MB.5 切换过渡（切换瞬间持续打流，窗口丢包+时隙零重叠） | 待执行 |
| 8 | MB.6 容量耗尽（超载→截断+原因码 9 探针+FIFO 归因） | 待执行 |
| 9 | MB.7 回落（C/N 恢复回迁，探针一致性） | 待执行 |
| 10 | 回归：单载波模式 + MA2 关键场景（500K×2 同/分载波、3M×2） | 待执行 |
| 11 | 环境恢复 + 报告交付 | 待执行 |

## 测试配置基线

- 多载波+动态：`return_multicarrier_mode=true` + `dynamic_carrier_selection=true`（prepare_mb_xml.py 生成）
- 生产 warning 日志级别（MA2 冻结基线）+ 宿主 rmem_max=8388608
- v5 防抖参数：生产 profile（confirm_sf=10、dwell_sf=38）
- C/N 控制手段：ST2=profile 测试副本改 Ideal 衰减值；ST1=自然雨衰（400s 周期）

## 每轮记录字段（本轮指令 §四.4）

配置、测试时间、发送数据量、接收数据量、丢包数、RcvbufErrors、CPU 峰值、队列峰值、端到端时延 + MB 特有：GW 分配 phy/group/fmt/slots、ST 实收 phy、切换事件（NOTICE+探针）、per-socket drops。

## RLE 异常观察规程（本轮指令 §六）

遇 Wrong RLE trailer：记录终端/时间戳/信道状态/MODCOD/帧数据/错误计数 → 对比信道质量与 MODCOD 切换 → 区分格式错误/内容损坏/截断/链路误码 → 独立证据后才考虑修改。不跳过校验、不放宽标准。

> AI生成
