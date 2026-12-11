# 第四阶段 A——MA1 静态双载波实现与验证报告

**阶段**：MA1（PhyCarrier 资源模型、多载波通道、静态绑定、TTP 真实计划、端到端验证、单载波回归）
**依据**：《第四阶段-MF-TDMA多载波架构设计报告.md》+ 用户正式执行指令（M0 → MA1 → MA2 严格顺序，每步编译+测试）
**执行日期**：2026-10-31（代码实现 11:26-11:43，安装 16:04，多载波验证 16:07-16:12，单载波回归 16:17-16:50）
**结论**：**MA1 通过**。七步骤全部实现并验证：ST-1/ST-2 分别独立使用载波 A/B（1,378/1,299 个采样恒 0/1）、双 ST 并发 500K 零丢包、GW 按物理载波解复用字节精确对账、两载波容量按各自符号速率独立核算（44,167/110,417 sym，比值精确等于带宽比 2.5）、五环节物理载波身份一致、静态绑定经 XML 配置管理。过程中发现并修复一处真实缺陷（`static_carrier_binding` 参数未注册导致绑定 XML 硬失败）。单载波全量回归 11 轮中 9 轮全绿、2 轮命中已完整定责的雨衰深谷环境现象（避谷复测通过）。**具备进入 MA2 的条件。**

---

## 一、MA1 七步骤实现清单

**修改 7 个文件 + 新增 2 个文件**（源码备份：`.temp/phaseA-backup-20261030-182838/` 已含本轮全部 25 文件）：

| 步骤 | 文件 | 内容 |
|---|---|---|
| ① PhyCarrier 资源模型 | `dvb/dama/PhyCarrier.h/.cpp`（**新增**） | 每物理载波独立配置/容量/时隙表；每超帧 `resetPlan`；first-fit 游标分配 + 容量截断；`hasOverlappingAllocation` 分配重叠自检 |
| ② sat_carrier 多载波通道 | `sat_carrier/sat_carrier_channel_set.cpp` | 多载波模式按 `data_in_st_multi/data_out_gw_multi` 向量为每载波创建通道（ST 发送/SAT 接收、SAT 发送/GW 接收双侧） |
| ③ GW 调度计划 | `dvb/dama/DamaCtrlRcs2.h/.cpp` | `initPhyCarriers()`（含绑定越界校验）；`buildTTP` 模式分派；`buildTtpMulticarrier()`：DAMA 决策原样保留 → 静态绑定定位载波 → clampFmt 波形截断 → KB→符号→时隙换算 → `addTimePlanExt` 写真实计划字段 → `recordAllocation` 对账 |
| ④ TTP 扩展双端一致 | M0 已建 `emu_tp_ext_t` + `addTimePlanExt/getTpExt`（MA1 打通真实数据路径：GW 侧写入、ST 侧消费） | |
| ⑤ ST 按计划选通道 | `dvb/dama/DamaAgentRcs2.h/.cpp` + `dvb/core/BlockDvbTal.cpp` | `getTpExt` 解析扩展字段；`current_phy_carrier_id` + 探针 `Up_Return_carrier.Received_phy_carrier_id`；`sendBursts` 前按物理载波选返向通道（单载波模式仍用固定 carrier_id_data） |
| ⑥ SAT 转发 + GW 解复用 | `dvb/core/SpotUpward.h/.cpp`（SAT 零代码改动，逐载波独立 UDP 通路天然获得） | `extractCarrierPhyIdx(frame->getCarrierId())` 按到达通道归组；`service_bytes.rx_from_sat_phy0/1` 探针（单载波模式不注册保持 CSV 兼容）；未知物理载波到达即记错误日志 |
| ⑦ 静态绑定 XML 管理 | `conf/OpenSandModelConf.h/.cpp` | `return_carrier_config` 结构、`getReturnPhyCarrierConfigs`、`getStaticCarrierBinding`（"tal:phy,..." 格式）、多载波通道向量生成（ID=type×10+phy，端口 55100/55200 段）、`static_carrier_binding` 参数注册（本轮修复项） |

**红线遵守**：未修改 DAMA 申请/受理/公平分配算法（`buildTtpMulticarrier` 复用既有 `total_allocation_kb` 决策）、未修改 RLE 已修复逻辑（RLE 插件二进制 MD5 `c603fc08…` 与 10-30 一致）、未修改 v5 动态波形组选择核心（物理载波 ID 走扩展字段，不复用 group 字段——ST1 group=1 与 phy=0 并存即为分离证据）、未复用 DvbFrame.carrier_id 的路由语义（类型+物理载波索引统一编码函数）、保留单载波模式兼容（全部改动经 `isReturnMulticarrierMode()` 门控）。

## 二、发现并修复的真实缺陷（测试先行定位）

**缺陷**：`static_carrier_binding` 参数被 `getStaticCarrierBinding()` 读取、被 GW 调度层消费，但**未在 `createModels()` 中注册**。

**暴露方式**：`conf_mc_test` 首轮即失败（测试先行）——含绑定表的 topology XML 触发 `loadRootFromXML` **硬失败**（非静默忽略）：

```
Error: Loading root from XML failed.
topology_mc_gw.xml:431: element static_carrier_binding: Schemas validity error :
  Element 'static_carrier_binding': This element is not expected. Expected is ( links ).
```

即 MA1 第⑦步此前**完全不可用**——任何配置了绑定表的 XML 均无法加载。

**修复**（最小改动，15 行）：`OpenSandModelConf.cpp` 的 `advanced_settings` 中、`return_multicarrier_mode` 之后 `addParameter("static_carrier_binding", …, types->getType("string"))`，注册为 advanced string。按依赖序重编：conf_core.a（11:53）→ plugin.so（11:53）→ 主程序（11:54）。

**修复后验证**：多载波模式 28 项检查 + 单载波兼容 10 项检查全部 PASS；M0 兼容测试与 TTP 字节验证复跑均 PASS（无回归）。

## 三、验证结果

### 3.1 配置集成测试（conf_mc_test，38 项全 PASS）

用生产 XML 副本注入开关，走与 Entity.cpp 完全相同的加载序列（createModels → readInfrastructure → readTopology）：

| 组 | 断言 | 结果 |
|---|---|---|
| V1 通道向量 | data_in_st_multi ID 60/61 端口 55160/55161；data_out_gw_multi ID 70/71 端口 55260/55261；地址 SAT 192.168.18.1 / GW 192.168.18.7；编码往返一致 | PASS |
| V2 物理载波配置 | phy0=2000kHz fmt{3,4} 1,666,666.7 sym/s；phy1=5000kHz fmt{5..12} 4,166,666.7 sym/s（=带宽/1.2，符合 roll_off 0.2） | PASS |
| V3 绑定表 | "1:0,2:1" → {tal1→phy0, tal2→phy1} | PASS |
| V4 单载波兼容 | 原始 XML：mode=false、向量为空、data_in_st.id=66 历史值、绑定表空 | PASS |

### 3.2 多载波模式端到端验证（验收标准 A-F 对照）

配置：`return_multicarrier_mode=true`、`static_carrier_binding="1:0,2:1"`（四实体 XML 临时注入，验证后已恢复）。

| 验收标准 | 证据 | 结果 |
|---|---|---|
| B. ST-1 独立用载波A、ST-2 独立用载波B | ST1 `received_phy_carrier_id` **1,378 采样恒 0**；ST2 **1,299 采样恒 1**；物理载波 ID（扩展字段）与波形组 ID（legacy 字段）分离正确（均为 group 1） | **PASS** |
| E. 真实发送经过不同返向 UDP 仿真通道 | 双 ST 并发 500K×20s：**双双 0% 丢包**（864/864 数据报各）；GW 在 55260/55261 两个不同 UDP 通道分别收到：`rx_from_sat_phy0` 增量 **1,399,543 B**（ST1 流量+12.3% L2 开销）、`rx_from_sat_phy1` 增量 **1,345,749 B**（ST2 流量+8.0% 开销，载波B 波形效率更高）——每通道增量精确对应各自 ST 流量，无串扰 | **PASS** |
| C. 五环节物理载波身份一致 | GW 分配计划（TTP ext）→ ST 接收计划（phy=0/1 恒定）→ ST 发送通道（通道增量对账）→ SAT 逐载波转发 → GW 接收通道（rx_from_sat_phy0/1）——全链一致；解复用错误计数（"unknown phy carrier"）= **0** | **PASS** |
| D. 两载波资源容量与时隙分配独立核算 | carrier0.available=**44,167** sym/frame（=1,666,666.7×26.5ms 精确）；carrier1.available=**110,417**（=4,166,666.7×26.5ms）；比值 2.5 = 带宽比 5000/2000——各自符号速率独立计算 | **PASS** |
| 附加 | ping 冒烟 3/3 零丢包；ST TTP 持续消费（st1 8,883 / st2 8,807 个非零分配采样） | PASS |
| F. 载波间无时隙冲突/重复分配/错误解复用 | 解复用错误 0（机制断言）；时隙冲突/重复分配的并发压力验证归 **MA2**（本轮不做动态并发压力测试） | 部分（按计划归 MA2） |

### 3.3 单载波模式全量回归（11 轮 + 异常定责）

恢复生产 XML（MD5 与原始一致 `b59ab510…`、无注入残留）重启四实体后执行：

| 轮次 | 源 | 参数 | 丢包 | GW 错误 | 备注 |
|---|---|---|---|---|---|
| ma1_reg_core_500k | st1 | 500K×60s | 0% | 0 | |
| ma1_reg_5m | st1 | 5M×60s | 0% | 0 | |
| ma1_reg_s100 | st1 | 500K×30s, 100B | 0% | 0 | |
| ma1_reg_s400 | st1 | 500K×30s, 400B | **37%** | 79,052 | **雨衰深谷命中（见 3.4）** |
| ma1_reg_s800 | st1 | 500K×30s, 800B | 0% | 0 | |
| ma1_reg_s1447 | st1 | 500K×30s, 1447B | 0% | 0 | |
| ma1_isolate_st2_s400 | st2 | 500K×30s, 400B | 0% | 0 | M0 等价条件对照 |
| ma1_isolate_st1_s400_rerun | st1 | 500K×30s, 400B | 35% | 75,813 | 深谷命中复现（按周期预测） |
| **ma1_reg_s400_avoid_fade** | st1 | 500K×30s, 400B | **0%** | **0** | **避谷复测：同构建/同参数/同终端，仅避开深谷** |
| ma1_reg_st2_core_500k | st2 | 500K×60s | 0% | 0 | |
| ma1_reg_st2_s1447 | st2 | 500K×30s, 1447B | 0% | 0 | |

**判定：单载波回归 PASS**（9 正常轮全绿；2 失败轮定责闭环且有避谷对照通过）。

单载波模式核验：GW CSV 无 phy 探针（列集与历史一致）；ST CSV 新增一列观察项 `up_return_carrier.received_phy_carrier_id`（单载波恒 0；平台解析器按列名子串匹配，不受影响）。

### 3.4 s400 异常定责（环境现象，非代码回归）

**现象**：st1/s400 两次均 ~11 秒返向完全中断 + "burst is not valid" 洪流（19,759 个突发解码失败）。

**定位**（多层证据）：ST1 侧完全正常（分配持续、TTP 持续到达）→ GW 侧返向 CN 从 0.73 dB 跌至 **-0.41 dB**，跌破 wf3 解调门限 **0.22 dB**（QPSK 1/3）→ 驱动源为 `st1/profile.xml` 的 **File 型雨衰**（`rain_fade.csv`，400s 循环，峰值 18dB）。

**周期性铁证**：深谷时刻严格锁定雨衰文件 400s 周期的 **125s/325s 相位**（±2s，上升/下降段对称穿越 ~10dB 点）：

```
16:23:03(324s)  16:26:22(123s)  16:29:44(325s)  16:33:04(125s)
16:36:23(324s)  16:39:45(126s)  16:43:06(327s)   ← 每周期两次交替
```

**排除代码回归**：① st2/s400 同构建 0%（st2 用 Ideal 2dB 恒定衰减不受雨衰影响）；② st1 其余 5 轮避谷全 0%；③ **避谷复测 0%**（唯一变量=避开深谷）；④ MA1 单载波路径全部门控关闭；⑤ M0 会话 6 窗口全部以 4~45 秒之差侥幸避开（连续避谷概率 ≈26%，且 M0 从未测过 st1）——**属既有环境特性被新增测试覆盖首次暴露**。

**运维提示**：涉及 st1 的吞吐测试应避开深谷时刻（ST1 启动 + 125s/325s mod 400s，各 ±13s），或测试前核对 GW 返向 CN > 0.5 dB。

## 四、功能边界声明（如实标注）

1. **仿真层载波分离 ≠ 真实 RF 多频率测试**：独立 UDP 通道对（55160/55161、55260/55261）证明的是**软件仿真层面**的物理载波分离与解复用正确性；不等于真实射频多频率硬件的同频段共存、邻道干扰、相位噪声等物理层测试。
2. **静态绑定 ≠ 动态载波选择**：MA1 为静态配置绑定（XML 管理），动态负载迁移/载波切换/并发压力归 MA2 与 MB。
3. **时隙冲突/重复分配的深度验证归 MA2**：本轮已验证解复用零错误与容量独立核算，但满载并发、时隙冲突注入、多 ST 同载波争用等场景未做（按既定范围规划在 MA2）。
4. **ST CSV 新增一列观察项**：`received_phy_carrier_id`（两模式均注册，单载波恒 0）——不改变行为，平台解析按列名匹配无影响。
5. **雨衰深谷环境特性**：st1 上行 File 型雨衰周期性穿越 wf3 门限（既有配置，非本轮引入），吞吐测试需避谷（见 3.4 运维提示）。

## 五、安装与回滚

- **安装时间**：2026-10-31 16:04（用户终端执行 `sudo make install && sudo ldconfig`）
- **安装核验**：三产物 MD5 与本地构建树逐一致——`opensand 0241cc85…`、`libopensand_dama.so 8251117c…`、`libopensand_plugin.so 7cf67a0c…`；符号链接正确；已安装库冒烟 PASS
- **附带影响**：`make install` 同时重装了 opensand-plugins 的物理层衰减类插件（源码树重链，行为不变）；RLE 插件**未被触碰**（MD5 `c603fc08…` 与 10-30 M0 安装一致，6B 修复二进制原样）
- **回滚基线**：`.temp/phaseA-ma1-install-backup/`（安装前 3 文件：opensand `5cd403c5…`、dama `5135d4b7…`、plugin `8f33d791…`，与 M0 部署一致）
- **生产配置**：四实体 topology XML 已恢复原始（MD5 `b59ab510…` 核验、无注入残留）；多载波验证用的注入版留档 `.temp/phaseA-ma1/`（`topology_mc_gw.xml` + `prepare_mc_xml.py` 可复现）

## 六、证据归档

| 目录/文件 | 内容 |
|---|---|
| `.temp/phaseA-ma1/conf_mc_test.cpp` | 配置集成测试源码（V1-V4） |
| `.temp/phaseA-ma1/mc_test_run1.txt` | 缺陷暴露首轮证据（硬失败） |
| `.temp/phaseA-ma1/mc_test_run2.txt` / `single_test_run1.txt` | 修复后 28+10 项全 PASS |
| `.temp/phaseA-ma1/evidence/` | 多载波端到端证据（iperf 客户端输出、CSV 窗口、任务元数据、摘要、雨衰定责） |
| `.temp/phaseA-ma1/rounds/*.json` | 单载波回归 11 轮统一证据（collect.py 采集） |
| `.temp/phaseA-ma1/regression_summary.txt` | 回归最终汇总 |
| 平台归档 | `test-platform/archive/tasks/T20261031-16*`（含 csv_window/sha256） |

## 七、MA2 待办（下一阶段）

七场景并发测试矩阵：①单终端独占载波基线；②双终端不同载波并发（本轮已含基础版）；③同载波不同时隙多终端；④终端停止后资源释放与再分配；⑤双载波满载容量边界；⑥单载波模式回归（MA1 已建立基线）；⑦时隙冲突注入与拒绝验证 → MA2 报告 → A 阶段总验收报告（含回滚方案与功能边界）。

---

**执行摘要**：MA1 七步骤全部完成，验收标准 A-E 全 PASS（F 部分按计划归 MA2）；发现并修复 `static_carrier_binding` 未注册缺陷（测试先行暴露、最小改动修复、38 项验证）；单载波回归 11 轮 9 绿 2 环境命中（雨衰深谷完整定责 + 避谷复测通过）；生产 XML 已恢复、安装可回滚。

> AI生成
