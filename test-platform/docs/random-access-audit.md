# 随机接入与入网参数审计报告（OpenSAND 8.2.0）

> 审计日期：2026-10-12 · 审计对象：本机 `/home/zpwei/opensand/opensand-core`（8.2.0 源码）与
> `/home/zpwei/opensand/ethernet2/{gw,st1,st2}`（运行时配置）
> 方法：每个字段均 traced 配置注册（addParameter / 配置模型）→ 解析（extractParameterData）→ 运行时使用位置三段链路，未凭字符串匹配直接认定。
> 关键部署事实：**当前 topology 返向频带载波类型均为 DAMA（无 saloha 载波）**，这决定了多数随机接入参数当前处于「预置不生效」状态，详见各字段「生效条件」。

## 1. 已确认可编辑参数（开放编辑，均为 profile.xml，重启对应实体后生效）

### 1.1 网关 GW-6 · 接入算法

| # | 中文名称 | XML 路径 | 当前值 | 类型/单位 | 合法值 | 运行时作用 | 生效条件 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 1 | 随机接入算法 | `access/random_access/saloha_algo` | `CRDSA` | 枚举 | `DSA` / `CRDSA` | GW/NCC 侧随机接入冲突消除算法：DSA 逐时隙解码，CRDSA 利用副本迭代消解 | **重启 GW 后生效；且仅当 topology 返向频带存在随机接入(saloha)载波时该参数才被读取**。当前载波全为 DAMA → 本参数现处于预置状态，运行不读取（不报错） | 注册：`dvb/saloha/SlottedAlohaNcc.cpp:77`（枚举 DSA/CRDSA）、`:83`；读取：`:148`；实例化：`:156-169`。初始化跳过条件：`dvb/core/SpotUpward.cpp:192-197`（无 saloha 载波直接 return） |

### 1.2 终端 ST-1 / ST-2 · 接入控制（每 ST 独立 profile，互不影响）

ST 当前配置 `<random_access />` 为空元素、`access/settings/ra_enabled` 不存在（缺失即 false，见读取链），即**随机接入未启用**。以下参数写入后均需 `ra_enabled=true` + **重启 ST** 才被读取。

| # | 中文名称 | XML 路径 | 当前值 | 类型/单位 | 合法值 | 运行时作用 | 生效条件 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 2 | 随机接入开关 | `access/settings/ra_enabled` | 未配置（=false） | 布尔 | true/false | 控制整个 `random_access` 节点是否启用（setProfileReference 条件引用）；false 时终端不初始化随机接入 | 重启 ST 生效；**且需 topology 存在 saloha 载波（当前无）才能真正工作** | 注册：`SlottedAlohaTal.cpp:76-79`；读取：`dvb/core/BlockDvbTal.cpp:971-981`（未开启则不再初始化 SalohaTal） |
| 3 | 帧副本数 | `access/random_access/replicas` | 未配置 | ushort / 包 | 0–65535（运行时会按每载波时隙数钳制并警告） | 每包发送副本数（CRDSA 消解依赖） | 同上；启用时必填，缺失将导致 ST 初始化失败 | `SlottedAlohaTal.cpp:81,127`；钳制 `:139-147` |
| 4 | 每帧最大包数 | `access/random_access/max_packets` | 未配置 | ushort / 包 | 0–65535（同上钳制） | 每个 Slotted Aloha 帧内最大发送包数（与副本数乘积受时隙数约束） | 同上；启用时必填 | `SlottedAlohaTal.cpp:82,120`；钳制 `:139-147` |

### 1.3 终端 ST-1 / ST-2 · 超时与重试

| # | 中文名称 | XML 路径 | 当前值 | 类型/单位 | 合法值 | 运行时作用 | 生效条件 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 5 | 接入超时 | `access/random_access/timeout` | 未配置 | ushort / Slotted Aloha 帧（1 帧 = crdsa_frame 个 DVB-RCS2 超帧） | **≥ 8**（按当前链路参数计算：timeout_ms = timeout × 3 × 26.5ms 必须大于 2×250ms + 79.5ms = 579.5ms → timeout > 7.29） | 从发出随机接入包到等待 ACK 的超时；超时后按重传策略处理 | 同上；启用时必填且过小会导致 **ST 启动失败**（硬校验） | 读取：`SlottedAlohaTal.cpp:149-173`（超时下限公式 `2×crdsa_delay + sf_duration`）；超时处理：同文件 retransmission 逻辑 |
| 6 | 最大重传次数 | `access/random_access/max_retry` | 未配置 | ushort / 次 | 0–65535 | 随机接入包最大重传次数，超过后丢弃 | 同上；启用时必填 | `SlottedAlohaTal.cpp:83,175` |
| 7 | 退避算法 | `access/random_access/backoff_algo` | 未配置 | 枚举 | `BEB` / `EIED` / `MIMD` | 冲突后的退避策略：BEB（二进制指数）、EIED（指数增长指数递减）、MIMD（乘性增减） | 同上；启用时必填 | 枚举注册：`SlottedAlohaTal.cpp:72`；实例化：`:205-223` |
| 8 | 最大退避窗口 | `access/random_access/max_cw` | 未配置 | ushort / Slotted Aloha 帧 | 0–65535 | 退避窗口上限，传入所选退避算法 | 同上；启用时必填 | `SlottedAlohaTal.cpp:85,190` |
| 9 | 退避倍数 | `access/random_access/backoff_multiple` | 未配置 | ushort（无量纲） | 0–65535 | 退避窗口增长/收缩倍率，传入所选退避算法 | 同上；启用时必填 | `SlottedAlohaTal.cpp:86,198` |

**完整性约束（平台写入校验依据）**：`ra_enabled=true` 时 #3–#9 七个参数必须全部填写（源码逐一 extractParameterData，任一缺失 ST 初始化失败返回 false）；`timeout` 启用状态下须满足上表计算下限，否则实体将无法启动——写入校验按硬错误拦截。

## 2. 只读参考参数（topology_updated.xml，Makefile generate-xml 生成，平台既定原则不提供编辑——手动修改会在重新生成时被覆盖）

| # | 中文名称 | 位置 | 当前值 | 单位 | 作用与依据 |
|---|---|---|---|---|---|
| R1 | CRDSA 帧长度 | `advanced_settings/schedulers/crdsa_frame` | `3` | DVB-RCS2 超帧 | 1 个 Slotted Aloha 帧包含的超帧数，GW/ST 共享读取。注册 `conf/OpenSandModelConf.cpp:423`；读取 `dvb/saloha/SlottedAloha.cpp:65` |
| R2 | CRDSA 最大星上时延 | `advanced_settings/schedulers/crdsa_delay` | `250` | ms | ST 侧计算接入超时下限的卫星传播时延上界。注册 `OpenSandModelConf.cpp:424`；读取 `SlottedAlohaTal.cpp:157` |
| R3 | 同步周期 | `advanced_settings/timers/synchro` | `1000` | ms | ST 入网后周期发送同步信令的间隔；另隐式决定 RBDC 超时（= 同步周期帧数 + 1，派生量非独立参数）。读取 `BlockDvbTal.cpp:752`；RBDC 派生 `:772` |

## 3. 未开放或不适用项

| 项 | 类别 | 原因与依据 |
|---|---|---|
| GW `access/simulations`（category / max_packets / replicas / ratio 列表） | **接入负载模拟**——不开放 | 该列表是 GW 侧随机接入**流量模拟器**（RandomSimulator 生成虚拟冲突流量测试算法），非协议接入行为配置。当前 GW 配置 `<simulations />` 为空、未启用；仅当列表项 max_packets>0 且对应类别含 saloha 载波才生效（`SlottedAlohaNcc.cpp:174-233`，运行 `:359-364` simulateTraffic）。按任务要求「当前部署未使用的模拟功能不默认开放」，不制作编辑面板 |
| logon 定时器（入网重试间隔） | 硬编码，未开放 | `BlockDvbTal.cpp:1259` `addTimerEvent("logon", 5000, ...)` —— 5000ms 写死，无任何配置入口，不得虚构 XML 标签 |
| QoS 服务器连接检查定时器 | 硬编码，未开放 | `BlockDvbTal.cpp:1262` `addTimerEvent("qos_server", 5000)` —— 同上 |
| RBDC 请求超时 | 派生值，不可直接配置 | `BlockDvbTal.cpp:772` `rbdc_timeout_sf = sync_period_frame + 1`，由 R3 派生；修改需改 topology（只读原则） |
| ST `random_access` 全部子参数的当前生效性 | 预置警告 | topology 返向频带两个载波均为 `type=DAMA`（`ethernet2/gw/topology_updated.xml:26-38`），无 saloha 载波。`BlockDvbTal.cpp:950-967`：无 saloha 载波时 FIFO 被移除、SalohaTal 不初始化。因此**当前部署下随机接入整体未激活**——已写入参数为「预置」，待未来 topology 增加随机接入载波并重启后才会被读取。UI 已逐字段标注此生效条件，不虚构「已生效」 |
| SAT-0 随机接入参数 | 不适用 | 透明转发实体，无 profile.xml / topology 独立配置，不制作表单 |
| GW 侧 saloha 算法与 ST 侧算法的关系 | 归属说明 | 算法选择（DSA/CRDSA）是 **GW/NCC 配置**（冲突消除在网关侧执行）；ST 侧配置的是自身发包行为（副本/重传/退避）。两者在各自实体独立配置、互不覆盖。「所有 ST 共用 GW 的算法配置」——源码中算法仅 NCC 实例化（`SlottedAlohaNcc.cpp:156-169`），ST 无算法选择字段 |

## 4. 平台接口复用说明

- 编辑走既有白名单链路：`backend/params.py` 的 `_defs_for`（参数定义/校验）、`_path_for`（XML 路径映射）、`validate_changes`（校验+差异+完整性）、`write_changes`（备份+原子写+回读）——仅扩展白名单与校验规则，不重写安全机制。
- 只读项通过既有 `/api/params/topology` 读取（本次仅补充 schedulers 段返回，仍为只读展示）。
- 全部参数写入后需**重启对应实体**才生效（平台不自动重启）；当前无 saloha 载波，生效性以上表「生效条件」为准。

## 5. 已确认可配置项清单（汇总）

| 字段 | 实体 | 当前值 | 合法值 | 文件 | 状态 |
|---|---|---|---|---|---|
| `access/random_access/saloha_algo` | GW-6 | CRDSA | DSA / CRDSA | gw/profile.xml | 可编辑 |
| `access/settings/ra_enabled` | ST-1/ST-2 | 未配置(false) | true/false | st*/profile.xml | 可编辑 |
| `access/random_access/replicas` | ST-1/ST-2 | 未配置 | ushort | st*/profile.xml | 可编辑（启用时必填） |
| `access/random_access/max_packets` | ST-1/ST-2 | 未配置 | ushort | st*/profile.xml | 可编辑（启用时必填） |
| `access/random_access/timeout` | ST-1/ST-2 | 未配置 | ushort，启用时 ≥8（当前链路计算） | st*/profile.xml | 可编辑（启用时必填，下限硬校验） |
| `access/random_access/max_retry` | ST-1/ST-2 | 未配置 | ushort | st*/profile.xml | 可编辑（启用时必填） |
| `access/random_access/backoff_algo` | ST-1/ST-2 | 未配置 | BEB/EIED/MIMD | st*/profile.xml | 可编辑（启用时必填） |
| `access/random_access/max_cw` | ST-1/ST-2 | 未配置 | ushort | st*/profile.xml | 可编辑（启用时必填） |
| `access/random_access/backoff_multiple` | ST-1/ST-2 | 未配置 | ushort | st*/profile.xml | 可编辑（启用时必填） |

> AI生成
