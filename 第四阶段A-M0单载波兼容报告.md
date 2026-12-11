# 第四阶段 A——M0 单载波兼容门禁报告

**阶段**：M0（carrier_id 编码兼容、TTP 序列化与解析、全树调用点迁移、单载波全量回归）
**依据**：《第四阶段-MF-TDMA多载波架构设计报告.md》+ 用户正式执行指令（2026-10-30）
**执行日期**：2026-10-30 ~ 2026-10-31
**结论**：**M0 通过**。单载波模式下 TTP 线上字节与历史格式逐字节一致、旧配置文件零改动可运行、全树调用点迁移完成、ABI 变化精确受控（+5/-1 符号、SONAME 不变）、单载波全量回归（DAMA/RLE 修复/v5 动态选择/尺寸网格/并发）全部零回归。**具备进入 MA1 的条件。**

---

## 一、改动范围与源码 diff

**修改 7 个文件**（备份：`.temp/phaseA-backup-20261030-182838/`，24 文件含 MD5SUMS）：

| 文件 | 变动行 | 内容 |
|---|---|---|
| `common/CarrierType.h/.cpp` | 61+64 | 统一 carrier_id 编解码函数族；删除隐式 `operator+(uint16_t, CarrierType)`；模式开关 `setReturnMulticarrierMode/isReturnMulticarrierMode` |
| `dvb/utils/Ttp.h/.cpp` | 105+172 | `emu_tp_ext_t`（20B）+ 长度机制 + `addTimePlanExt/getTpExt` + 精确长度校验 + 网络字节序 |
| `conf/OpenSandModelConf.h/.cpp` | 8+46 | `return_multicarrier_mode` 参数注册与解析（readTopology）；10 处 `operator+` 编码迁移为 `encodeCarrierId` |
| `sat/BlockSatDispatcher.cpp` | 6 | SAT 透明转发 IN→OUT 硬编码 `carrier_id + 1` 迁移为 `toOutputCarrierId()` |

**未改动**（红线遵守）：DAMA 的 RBDC/VBDC 核心算法、librle、RLE 插件（二进制原样保留）、DvbFrame.carrier_id 的 sat_carrier 路由语义、v5 组选择决策核心、ST 发送/分片/帧填充路径。

## 二、carrier_id 编码统一（验收：完整清查旧 %10 等判断）

### 2.1 全树清查结果（审计实证）

| 类别 | 数量 | 位置 | 处置 |
|---|---|---|---|
| `operator+(gw_id*10, CarrierType)` 隐式编码 | **10** | `OpenSandModelConf.cpp:1703-1793`（getSpotInfrastructure 通道构造） | 全部迁移为 `encodeCarrierId(gw_id, type)` |
| SAT 透明转发 IN→OUT 硬编码 | **1** | `BlockSatDispatcher.cpp:478`（`carrier_id + 1`） | 迁移为 `toOutputCarrierId(carrier_id)`（legacy=+1，multicarrier=+10） |
| 裸 `%10` 类型判断 | **1**（唯一实现点） | `CarrierType.cpp:47`（extractCarrierType 内部） | 收敛为统一函数内部实现（legacy 分支保留 `%10` 语义，multicarrier 分支 `/10`） |
| `extractCarrierType` 消费点 | 4 | BlockSatAsymetricHandler×2、BlockSatDispatcher×2 | 已是统一函数调用，无需改动 |
| `isDataCarrier` 等 6 个判定函数 | 12 处调用 | sat/ 两个文件 | 判定函数签名未变（入参 CarrierType），零改动 |

### 2.2 新统一函数族（CarrierType.h 导出）

```
encodeCarrierId(gw_id, type, phy_idx=0)  — 唯一编码入口
extractCarrierType(carrier_id)           — 唯一类型解码（替代 %10）
extractCarrierPhyIdx(carrier_id)         — 物理载波索引解码（legacy 恒 0）
toOutputCarrierId(carrier_id)            — SAT 透明转发 IN→OUT 映射（替代 +1 硬编码）
setReturnMulticarrierMode(bool)          — 模式开关（readTopology 时设定一次）
isReturnMulticarrierMode()               — 模式查询（统辖通道编码与 TTP 线格式）
```

编码规则：
- **legacy（默认 false）**：`gw_id*10 + type`——与历史值**逐字节一致**（gw6 通道 60~69 实测核对）
- **multicarrier（true）**：`type*10 + phy_idx`——值域 0~99（uint8 安全；通道集合按 spot 独立无需 gw 分量）
- 全树不再存在 operator+ 与裸 %10 的任何调用点（编译验证：符号 `_Zplt11CarrierType` 全树零引用）

### 2.3 DvbFrame.carrier_id 语义（红线核验）

该字段保持 sat_carrier UDP 通道路由语义**不变**（BlockSatCarrier::send 按 channel_id 匹配通道；接收侧 onReceivePktFromCarrier 反注入）。M0 **未**向其写入物理载波信息——物理载波标识走 TTP 扩展字段（§三），两者字段独立、语义分离。

## 三、TTP 序列化与解析（验收：版本/长度机制、字节序、双端转储）

### 3.1 线格式设计（明确的长度机制，不占用遗留字节）

```
单载波模式（默认）:  线上 TP 条目 = emu_tp_t      (11 字节) —— 与历史逐字节一致
多载波模式:          线上 TP 条目 = emu_tp_ext_t  (20 字节) —— 11B 遗留字段 + 9B 扩展尾部

emu_tp_ext_t 布局（packed，编译期 static_assert 把关）:
  偏移 0~10  遗留字段（与 emu_tp_t 逐字节一致）: tal_id/offset/assignment_count/fmt_id/priority/carrier_id(波形组)
  偏移 11     phy_carrier_id  (uint8,  物理载波标识, ≠波形组 ID)
  偏移 12~13  slot_start      (uint16, 网络字节序, 起始时隙)
  偏移 14~15  slot_count      (uint16, 网络字节序, 时隙数量)
  偏移 16~17  sym_start       (uint16, 网络字节序, 帧内起始符号)
  偏移 18~19  sym_count       (uint16, 网络字节序, 持续符号数)
```

- **模式一致性**：GW 与 ST 读取同一 topology（`advanced_settings/return_multicarrier_mode`），两端模式由同一配置驱动
- **防错校验（长度机制）**：`parseTp` 解析完毕后要求剩余长度**精确为 0**——任何不符即拒绝并报错，可检出两端模式错配与报文损伤（实测：legacy 解析器收到 20B 条目报文 → 拒绝 ✓）
- **字节序声明**：扩展字段全部网络字节序（htons/ntohs）；遗留字段维持历史约定（tal_id/offset/assignment_count/superframe_count 网络序；group_id 与 loop 计数宿主序——历史即如此，为字节兼容不改，已在源码注释声明）
- **超帧/帧标识**：沿用既有结构（`ttp_info.superframe_count` + `frame_info.frame_number`），不重复编码

### 3.2 双端字节转储证据（本地工具直链生产实现，非重实现）

工具：`.temp/phaseA-m0/ttp_dump_baseline.cpp`（改动前基线）与 `ttp_dump_verify.cpp`（改动后验证），均直接编译生产 `Ttp.cpp`。

**V1 单载波字节兼容（核心断言）**——相同逻辑内容（group=1, SF=7735, ST-1: 446KB/fmt8/组1, ST-2: 188KB/fmt12/组0）：

```
基线(改动前): 00 21 15 01 00 1e 37 01 00 02 00 00 01 00 00 00 00 01 be 08 00 01 00 02 00 00 00 00 00 bc 0c 00 00 (33B)
V1(改动后)  : 00 21 15 01 00 1e 37 01 00 02 00 00 01 00 00 00 00 01 be 08 00 01 00 02 00 00 00 00 00 bc 0c 00 00 (33B)
逐字节一致  : PASS（msg_length=33 相同，全部 33 字节相同）
```

**V2 多载波扩展往返**：51B 报文（3+5+3+2×20），`getTpExt` 解析还原 `phy=1, slot=20+7, sym=268+804` 全部正确；遗留视图 `getTp` 在多载波报文上仍正确提取遗留字段（ST 现路径兼容）。

**V3 模式错配检测**：legacy 解析器收到多载波报文 → 精确长度校验**拒绝**（预期行为）。

### 3.3 packed 尺寸与偏移核对

```
sizeof(emu_tp_t)     == 11  (static_assert, 编译期强制)
sizeof(emu_tp_ext_t) == 20  (static_assert)
offsetof(emu_tp_ext_t, phy_carrier_id) == 11  (static_assert, 扩展必须尾随遗留字段)
```

双端共用同一头文件编译（GW buildTTP/addTimePlanExt ↔ ST parseTp/getTpExt 同源），布局一致性由编译期断言+字节转储双重把关。

## 四、旧配置兼容性（验收：旧单载波模式零变化）

**conf_compat 工具实测**（`.temp/phaseA-m0/conf_compat_test.cpp`，走与 Entity.cpp 完全相同的加载序列 createModels→readInfrastructure→readTopology，输入为**现有生产 GW 配置文件**）：

```
parse: infrastructure OK, topology OK on legacy XML files     ← 旧 XML 零改动可解析
return_multicarrier_mode = false (expect false)               ← 缺省参数默认 legacy
channels(gw6): logon_in=60 ctrl_in_st=62 ... data_in_st=66 ... data_out_st=69   ← 历史通道 ID 全保持
legacy channel IDs (gw_id*10+type): PASS ✓
=== M0 legacy XML compat: PASS ===
```

三个实体（gw/st1/st2/sat）的 topology/infrastructure/profile 文件**零改动**——模式开关缺省 false，全部行为走 legacy 路径。

## 五、重编译范围与 ABI 核查（验收：防 ABI 不一致）

**受头文件布局影响的消费者全部重编**（touch 三个头文件后全树 make）：
- 头文件变更：CarrierType.h（新函数声明）、Ttp.h（类私有容器类型变更→sizeof(Ttp) 变化）、OpenSandModelConf.h（新增私有成员）
- 重编范围：opensand-core 全树（common/conf/dvb/dama/dvb/core/sat/sat_carrier/system）→ 主程序（40MB）+ libopensand_dama.so + libopensand_plugin.so 全部重链
- **DamaCtrlRcs2/DamaAgentRcs2 源码零改动**（M0 不动 DAMA；仅因头文件重编，行为等价）
- RLE 插件：编译自安装头（旧布局、无新成员依赖），**二进制零触碰**（MD5 `c603fc08...` 与已验证的 6B 修复版一致）

**ABI 核查结果**：

| 项 | 结果 |
|---|---|
| plugin.so 导出符号 diff | **+5**（encodeCarrierId/extractCarrierPhyIdx/toOutputCarrierId/setReturnMulticarrierMode/isReturnMulticarrierMode）+1 编译器模板实例化；**-1**（operator+） |
| SONAME | `libopensand_plugin.so.0` 不变 |
| 被移除符号的引用者 | 全部已安装库扫描：**零引用**（nm -D -u 核验） |
| 主程序符号 | addTimePlanExt 已链入（T 定义）、toOutputCarrierId 经共享库解析（U 引用） |
| rt/output/conf 框架库 | 未改动（NEEDED 集合不变） |

## 六、受控安装与回滚

**安装**（用户终端 sudo 执行，仅 3 文件）：

| 文件 | 构建产物 MD5 = 安装 MD5 |
|---|---|
| `/usr/local/bin/opensand` | `5cd403c58f9e79bb9bff997e3f8e4e33` |
| `/usr/local/lib/libopensand_dama.so.0.0.0` | `5135d4b71b3ecbeae6b217edcbaa7147` |
| `/usr/local/lib/libopensand_plugin.so.0.0.0` | `8f33d791ab7805aa2c0d9979e481d852` |

符号链接健康、ldconfig 缓存更新、RLE 插件未触碰。

**回滚方案**（备份 `.temp/phaseA-install-backup-20261030-223546/`：binary `c63a4ef2...`、dama `3d67ad27...`、plugin `aad23ffd...`）：

```bash
sudo cp .temp/phaseA-install-backup-20261030-223546/opensand.bin /usr/local/bin/opensand
sudo cp .temp/phaseA-install-backup-20261030-223546/libopensand_dama.so.0.0.0 /usr/local/lib/
sudo cp .temp/phaseA-install-backup-20261030-223546/libopensand_plugin.so.0.0.0 /usr/local/lib/
sudo ldconfig
# 源码回滚（7 文件，见 .temp/phaseA-backup-20261030-182838/）
# 实体重启（平台控制台 sat→gw→st1→st2 依赖序）
```

安装后受控重启：四实体全部登录（ST-1 MAC 1 / ST-2 MAC 2），启动日志仅含历史既有瞬态（登录期组播调度失败、Premium BBFrame 尺寸告警——与 M0 改动无因果，历史启动均存在）。

## 七、单载波全量回归（验收：DAMA/RLE/v5 零回归）

统一口径：平台 `/api/test/start` + 统一时间窗采集（`.temp/phaseA-m0/rounds/*.json`），多层计数器互证。**回归前 ping 预热**（10/10, 0% loss）。

| 用例 | 任务 ID | iperf 丢失 | 吞吐 | GW RLE 错误 | 判定 |
|---|---|---|---|---|---|
| **核心 500K×60s**（RLE 修复场景） | `T20261031-103832-web` | **0.0%**（0/2590） | 496 Kbps 满速 | **0** | PASS |
| 5M×60s 对照 | `T20261031-104019-web` | **0.0%**（0/25898） | 4.95 Mbps | **0** | PASS |
| 500K×size100 | `T20261031-104145-web` | 0.0%（0/18750） | 491 Kbps | 0 | PASS |
| 500K×size400 | `T20261031-104225-web` | 0.0%（0/4688） | 491 Kbps | 0 | PASS |
| 500K×size800 | `T20261031-104306-web` | 0.0%（0/2344） | 491 Kbps | 0 | PASS |
| 500K×size1447 | `T20261031-104346-web` | 0.0%（0/1296） | 491 Kbps | 0 | PASS |
| 并发 ST-2 500K | `T20261031-104453-web` | **0.0%**（0/2590） | 496 Kbps | 0 | PASS |
| 并发 ST-1 5M（重试） | `T20261031-104651-web` | **0.0%**（0/19034） | 3.34 Mbps（容量共享域） | 0 | PASS |

**DAMA 闭环**：核心用例 ST-2 实发均值 436 Kbps = 到队 436 = GW 接收 436，RBDC 受理中位 446 Kbps，FIFO 丢弃增量 0 kbit——资源申请/受理/分配/发送链路与 M0 前基线完全一致。

**v5 动态选择**：并发窗口 ST-1 `carrier_group_id` 分布 {组1: 2985 行, 组0: 2002 行}——**分组切换活跃**；切换原因码 {1: 4982, 6: 5}——降级与既有原因码在场。v5 波形组选择/防抖/一致性链路零回归（组 ID 语义与 M0 改动正交）。

**过程异常（如实记录）**：
1. 首轮并发 ST-1 任务遇 iperf 控制通道瞬态错误（`unable to receive parameters`——平台侧端口复用瞬态，M0 前也出现过），重试后 0% 丢失通过；弃用轮不纳入判定
2. 并发窗口出现 1 条 "sequence number" RLE 错误（噪声级，与 RLE 修复回归期同类窗口 4 条的历史基线一致，非回归）
3. NOTICE 级模式日志（"Return multi-carrier mode: disabled"）被实体 warning 级日志配置过滤，未能直接截取；模式=legacy 的证据由 ①conf_compat 工具（真实配置文件实测 false）②TTP 精确长度校验未拒绝任何分配计划（若模式错配，ST 将收不到有效 TTP、返向链路无数据）③全量回归数据流正常 三重佐证

## 八、环境终态与证据归档

四实体在线（SAT-0/GW-6/ST-1/ST-2，依赖序重启后全部登录），无残留测试进程。

| 证据 | 路径 |
|---|---|
| 源码备份（24 文件+MD5） | `.temp/phaseA-backup-20261030-182838/` |
| 安装备份（3 文件+MD5） | `.temp/phaseA-install-backup-20261030-223546/` |
| TTP 基线/验证工具与输出 | `.temp/phaseA-m0/ttp_dump_baseline.cpp`、`ttp_dump_verify.cpp`、`ttp_baseline_legacy.txt`、`ttp_verify_result.txt` |
| 字节兼容证据 | `.temp/phaseA-m0/ttp_byte_compat_evidence.txt` |
| 旧配置兼容工具与输出 | `.temp/phaseA-m0/conf_compat_test.cpp`（运行输出见 §四） |
| 回归证据 JSON | `.temp/phaseA-m0/rounds/*.json`（8 轮） |
| 回归汇总表 | `.temp/phaseA-m0/regression_summary.txt` |

## 九、M0 判定与下一步

**M0 通过**——单载波兼容门禁全项达成：编码统一、调用点清零、TTP 字节兼容、旧配置兼容、ABI 受控、全量回归零损失。

按既定顺序进入 **MA1：静态双载波分配**（PhyCarrier 资源对象 + CarrierFramePlan + 通道向量扩展 + GW 真实分配计划 + ST 解析使用 + SAT 载波身份保持 + GW 解复用）。MA1 完成并通过全路径验证后再进入 MA2。

*报告完。M0 阶段生产改动仅 7 个源文件与 3 个安装工件，DAMA 核心/librle/RLE 插件/v5 决策零触碰，回滚物料完整。*

> AI生成
