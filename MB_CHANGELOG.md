# MB 变更日志（MB_CHANGELOG）

**日期**：2026-11-01/02 · **性质**：Phase4-B MB 动态载波选择（组跟随映射）
**回滚**：源码快照 `.temp/phaseB-mb/src-backup/`（6 文件+MD5SUMS）；配置回滚=恢复生产 XML

## 源码变更（4 文件，全部最小差异）

| 文件 | 变更 | 理由 | 设计清单对应 |
|---|---|---|---|
| `conf/OpenSandModelConf.h` | +getter `getDynamicCarrierSelection()`（内联）+成员 `dynamic_carrier_selection{false}` | MB 开关读取 | #1 |
| `conf/OpenSandModelConf.cpp` | +`dynamic_carrier_selection` 参数注册（advanced_settings，bool 默认 false）；readTopology 读取（多载波块内）+NOTICE | MB 开关经 XML 配置管理（不硬编码） | #2 |
| `dvb/dama/DamaCtrl.h` | +3 探针声明（allocated_phy/phy_switch_count/capacity_exhausted） | B3/B5 观测 | 探针配套 |
| `dvb/dama/DamaCtrl.cpp` | +3 探针注册（initOutput per-ST 段，v5 同模式） | 同上 | 同上 |
| `dvb/dama/DamaCtrlRcs2.h` | +成员：dynamic 开关/group_to_phy 映射/group_map_built/last_allocated_phy/phy_switch_counts/capacity_exhausted_counts | 状态承载 | #11 |
| `dvb/dama/DamaCtrlRcs2.cpp` | ①initPhyCarriers 读开关+NOTICE；②buildTtpMulticarrier 首次惰性构建组→phy 映射（fmt 集合匹配，一次尝试）；③载波定位改动态优先（组跟随）+静态绑定回退；④截断分支+容量耗尽计数（原因码 9 观测）；⑤recordAllocation 后+切换观测 NOTICE+计数+探针 put | B1/B2/B3/B5 核心 | #11 |

## 未改（红线核实）

ST 侧全部（DamaAgentRcs2/BlockDvbTal——MA1 已动态就绪）、SAT、SpotUpward 接收解复用、
DAMA 受理算法（computeDama*PerCarrier）、v5 决策核心（updateWaveForms 原样）、RLE、
PhyCarrier 分配器、单载波全部路径（开关读取点多载波门控内）。

## 行为变化说明

- **多载波+动态开关关闭**（默认）：与 MA1 静态绑定行为逐字节一致（动态分支短路）
- **多载波+动态开关开启**：终端 phy 跟随 v5 组决策（组跟随映射）；组映射未命中回退静态绑定；每超帧独立计划使切换原子化（旧载波时隙自然释放）
- **单载波模式**：零变化（getDynamicCarrierSelection 读取不触发任何行为）

## 构建与验证记录

- 本地构建：conf(08:39) → plugin(08:39) → dama(08:44→08:47) → 主程序(08:40) 全通过
- conf 单元测试（conf_mb_test.cpp）：8/8 PASS（V-MB1 开关解析+绑定兼容 / V-MB2 缺省 false / V-MB3 单载波零影响）
- 中途修复：并行 make 错误被 tail 掩盖（dama 编译失败未发现）→ 直接重编定位花括号错乱 → 修复；防御性修复：映射构建只尝试一次（空匹配 WARNING 一次防刷屏）

## 增量修复（第二次安装，2026-11-02）

- **日志可见性修复**：MB 离散事件原用 NOTICE 级，生产配置 log_ttp 注册级别为
  WARNING → NOTICE 被过滤、事件不可观测。改为 **4 处 ERROR 级**（DamaCtrlRcs2.cpp：
  ①dynamic enabled 初始化 ②group->phy 映射构建 ③映射未命中回退 ④phy 切换事件）。
  离散事件（切换/初始化）无性能影响，规避 debug 日志背压伪影（MA2 定性结论不被推翻）。
- 产物变化仅 libopensand_dama.so（dama=92e4cc82 / plugin=5ba5850b；opensand 主程序与
  一次安装版本一致）。conf/plugin 源在两装之间无变更。
- 安装前基线与回滚：`.temp/phaseB-mb/install-backup/`（一次安装前 opensand 0241cc85 /
  dama 22f4bd2f；回滚=还原该目录文件 + sudo ldconfig）

> AI生成
