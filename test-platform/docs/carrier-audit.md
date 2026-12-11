# OpenSAND 前向与返向载波参数审计报告（第三阶段·只读审计）

> 生成日期：2026-10-13 | 审计方式：全程只读（未修改任何配置与源码）
> 依据：OpenSAND 8.2.0 源码（/home/zpwei/opensand/）+ 当前运行配置（ethernet2/）实测
> 用途：作为「参数配置 03 前向与返向载波」分组的实现依据。结论以源码行号为准，禁止凭经验猜测。

---

## 1. 运行时配置定位（阶段1结论）

### 1.1 实际加载的文件（以运行中进程为准）

四实体运行中，启动命令引用各自的配置文件（ps 实测 + Opensand_SKILL.md §11 实测记录）：

| 实体 | 启动命令加载的拓扑文件 | profile |
|---|---|---|
| SAT-0 (PID 4886) | `ethernet2/sat/topology_updated.xml` + `infrastructure_updated.xml` | 无（透明转发实体） |
| GW-6 (PID 4919) | `ethernet2/gw/topology_updated.xml` + `infrastructure_updated.xml` | `profile.xml` |
| ST-1 (PID 4956) | `ethernet2/st1/topology_updated.xml` + `infrastructure_updated.xml` | `profile.xml` |
| ST-2 (PID 4993) | `ethernet2/st2/topology_updated.xml` + `infrastructure_updated.xml` | `profile.xml` |

**关键事实：每个实体加载自己目录下的 `topology_updated.xml`。载波参数的"真相源"是 4 份文件，不是单一文件。**

### 1.2 模板与运行时文件的关系（Makefile 实测）

`ethernet2/<实体>/Makefile` 的 `generate-xml` 目标：
```
cp topology.xml topology_updated.xml
sed -i "s|GW_ID|6|g; s|SAT_ID|0|g" topology_updated.xml
```
- `topology.xml` 是模板（仅含 GW_ID/SAT_ID 占位符）；`topology_updated.xml` 是 sed 替换后的**运行时文件**。
- 载波段（forward_band/return_band/wave_forms 等）模板与运行时文件内容一致，无占位符。
- **若只修改 topology_updated.xml，重新执行 `make generate-xml` 会被模板覆盖回滚。** 载波写入方案必须考虑模板同步（见 §7）。

### 1.3 现有后端接口（test-platform/backend/params.py）

- 参数发现：`_conf_dirs()`（扫描含 profile.xml 的目录）、`_defs_for(kind)`（字段白名单定义）
- 读取：`inventory()`（全量清单）、`topology_readonly()`（topology 只读扫描）
- 校验：`validate_changes()`（类型/范围/完整性/跨参数联动）→ 预览 diff
- 写入：`write_changes()`（自动备份 → 原子写 tmp+os.replace → 回读验证；**绝不自动重启实体**）
- 备份/恢复：`backup_profile()`/`list_backups()`/`restore_backup()`/`diff_backup()`
- **现有可编辑字段全部位于 profile.xml**；topology 目前只读展示。载波参数需在 topology_updated.xml 上新增读写链路（复用同一套校验/备份/原子写/回读机制，扩展文件维度）。

### 1.4 载波参数在 XML 中的位置

全部位于 `topology_updated.xml` 的 `root/frequency_plan/spots/item` 节点树下（含 `roll_off`、`forward_band`、`return_band`），以及 `root/st_assignment`（终端分组）、`root/wave_forms`（波形定义）、`root/advanced_settings/schedulers/burst_length`（返向波形过滤条件）。

---

## 2. 当前拓扑载波实测（阶段3结论）

### 2.1 前向链路（GW→SAT→ST，即 DVB-S2 下行）

| 载波 | GW-6 文件 | SAT/ST1/ST2 文件 | 说明 |
|---|---|---|---|
| 前向载波 #0 | bandwidth=10000 kHz, type=ACM, wave_form=1-28, group=Standard | 与 GW 一致 | 全部实体文件相同 |

- 前向载波数量：**1 个**（forward_band 列表仅 1 项）。
- roll_off 前向：0.35（4 文件一致）。
- 前向无 symbol_rate 配置节点——运行时由 `symbol_rate = bandwidth × 1000 / (1 + roll_off)` 计算（OpenSandModelConf.cpp:1916）。10000 kHz / 1.35 ≈ 7407.4 ksym/s。

### 2.2 返向链路（ST→SAT→GW，即 DVB-RCS2 上行）

| 载波 | GW-6 文件 | SAT/ST1/ST2 文件 |
|---|---|---|
| 返向载波 #0 | bandwidth=3000 kHz, type=DAMA, **wave_form=3-6**, group=Standard | bandwidth=3000, type=DAMA, **wave_form=3-12**, group=Standard |
| 返向载波 #1 | bandwidth=2000 kHz, type=DAMA, **wave_form=7-12**, group=Standard | bandwidth=2000, type=DAMA, **wave_form=3-12**, group=Standard |

- 返向载波数量：**2 个**，均为 DAMA。
- roll_off 返向：0.2（4 文件一致）。
- ⚠️ **存量不一致（实测发现，非本次产生）**：GW 的两个载波分别限定 wave_form 3-6 / 7-12，SAT/ST 的两个载波都写 3-12。运行不崩溃（GW 侧 FMT 组按 GW 文件过滤，ST 侧按 ST 文件），但属于历史遗留差异，本页如实展示。
- **当前拓扑不存在 ALOHA（Slotted Aloha）与 SCPC 返向载波**（与随机接入审计 docs/random-access-audit.md 的 `ra_carriers=false` 结论互证）。

### 2.3 波形定义（wave_forms，全部实体文件一致）

- DVB-S2：28 项，id=1-28（QPSK/8PSK/16APSK/32APSK × coding），efficiency 0.49-4.453，threshold −2.35~16.05 dB。**前向 wave_form 只能引用这 28 个 id**。
- DVB-RCS2：20 项，id=3-22，其中 **id 3-12 burst_length=536 sym，id 13-22 burst_length=1616 sym**。
- 运行时过滤：`initModcodDefinitionTypes()`（DvbChannel.cpp:73-91）读 `schedulers/burst_length`（当前 **536 sym**）→ `getRcs2WaveFormsDefinition()`（OpenSandModelConf.cpp:1177-1201）**只加载 burst_length 匹配的波形**。
- **结论：当前配置下返向 wave_form 的有效 id 域 = 3-12**。引用 13-22 的 id 会在 FmtGroup::parse（FmtGroup.cpp:116-122）因查不到 Es/N0 被静默丢弃（仅 ERROR 日志），导致载波 MODCOD 集缩小或为空。

### 2.4 终端分组（st_assignment）

- `defaults/default_gateway=6`（必须等于 GW_ID，结构性）、`defaults/default_group=Standard`。
- `assignments` 列表为**空** → 两个 ST 均按 default_group=Standard 归类。

---

## 3. 运行时消费图（谁读这些字段·源码证据）

### 3.1 读取入口（OpenSandModelConf::getSpotCarriers，OpenSandModelConf.cpp:1819-1925）

1. 遍历 `frequency_plan/spots` 列表，按 `assignments/gateway_id == 本实体 gw_id` 选 spot（**一个 GW 只管理一个 spot**）。
2. 读 `roll_off/{forward|return}`。
3. 遍历 `{forward|return}_band` 每个 item，**依次提取且全部必需**（任一失败 → 返回 false → **实体初始化失败**）：
   - `bandwidth`（uint，kHz）
   - `group`（→ carrier.category）
   - `type`（→ strToAccessType）
   - `wave_form`（→ format_ids）
   - `ratio`：**仅当 type=VCM 时必需**（否则默认 "1000"）；按 ",;- " tokenize，**数量必须与 wave_form 逗号分隔数一致**，否则初始化失败
4. `symbol_rate = bandwidth×1000/(1+roll_off)`（注释掉的原 symbol_rate 配置项已被移除）。
5. `strToAccessType`（OpenSandCore.cpp:58-71）：`"ACM"→TDM`、`"VCM"→TDM`、`"DAMA"→DAMA`、`"ALOHA"→ALOHA`、`"SCPC"→SCPC`、**其他（含大小写不符）→ERROR**。

### 3.2 频带消费（initBand，DvbChannel.cpp:420-598）

- 每个 wave_form token 构建 `FmtGroup(group_id, fmt_ids, modcod_def)`（解析 `;` 分隔 + `-` 范围展开）。
- **硬校验（初始化失败级）**：`(is_vcm || access_type==ALOHA) && 组内 MODCOD 数 > 1` → 报错退出（DvbChannel.cpp:455-460）。即 **ALOHA/VCM 载波每个 wave_form token 只能 1 个 MODCOD；ACM/DAMA 载波允许集合**。
- `carrier.category`（即 `<group>`）作为 **TerminalCategory 标签**：同名 group 的载波归入同一终端类别；类别不存在则创建。
- `computeBandplan`（DvbChannel.cpp:621-671）：**载波数量 = 类别加权比例 × 总带宽/(1+roll_off)**，至少 1 个。**bandwidth 直接决定每类别的载波数与容量**。
- 类别与终端关联（getTerminalAffectation，OpenSandModelConf.cpp:1998-2039）：读 `st_assignment/defaults/default_group` + `assignments` 列表（per-ST 覆盖）。**ST 找不到匹配类别时：ST 不受影响启动，但不会获得该接入类型的载波**（BlockDvbTal.cpp:656-700 "No DAMA carrier"）。

### 3.3 各实体的调用路径

| 实体 | 路径 | 源码位置 | 使用的 MODCOD 表 |
|---|---|---|---|
| GW/SAT 前向发送 | `getSpotForwardCarriers` → initBand(TDM) | SpotDownward.cpp:271-291 | **dvb_s2**（s2_modcod_def） |
| GW 返向接收 DAMA | `getSpotReturnCarriers` → initBand(DAMA) | SpotDownward.cpp:433-450 | dvb_rcs2（按 536 sym 过滤） |
| GW 返向接收 ALOHA | `getSpotReturnCarriers` → initBand(ALOHA) | SpotUpward.cpp:178-197（initSlottedAloha） | dvb_rcs2 |
| GW 返向接收 SCPC | `getSpotReturnCarriers` → initBand(SCPC) | SpotUpward.cpp:397-420 | **dvb_s2** |
| ST 返向发送 DAMA | `getSpotReturnCarriers` → initBand(DAMA) | BlockDvbTal.cpp:613-631 | dvb_rcs2 |
| ST 返向发送 ALOHA | 同上 initBand(ALOHA) | BlockDvbTal.cpp:884-902 | dvb_rcs2 |
| ST 返向发送 SCPC | 同上 initBand(SCPC) | BlockDvbTal.cpp:1049-1080 | **dvb_s2** |
| SAT 转发 | 复用 SpotUpward/SpotDownward 全部路径 | BlockDvbSat | 同上（透明转发不解析内容） |

MODCOD 定义加载：`initModcodDefFile`（DvbChannel.cpp:228-284）：S2 → 28 项全量；RCS2 → burst_length 过滤。

### 3.4 MODCOD 运行时选择（与配置的关系）

- **前向 ACM**：配置的是「允许集合」（如 1-28）。运行时由 GW 侧 ACM 循环（acm_loop_minimal 插件 + minimal_condition）按每 ST 的信道状态**动态选择**；单播初始值为最大 id（DvbChannel.cpp:294-299 addOutputTerminal "set less robust modcod at init"）。
- **前向广播/多播**：选用「当前最低 MODCOD 终端」的 MODCOD 以保证全终端可读（ForwardSchedulingS2.cpp:351-375；无 ST 注册时报 "multicast frame failed / Tal_Id … lower modcod can not be retrieved"，即 2026-10-10 实测错误）。
- **返向 DAMA**：配置「允许集合」（3-6/7-12/3-12）。ST 发送 MODCOD 由 NCC 分配/ACM 反馈动态决定（探针 `up_return_modcod.sent_modcod` 可观测）。
- 运行时实际选择值可由探针复算：GW `up_forward_modcod.sent_modcod`、ST `up_return_modcod.sent_modcod`（parsers.py GW_METRICS/ST_METRICS 已采集）。

---

## 4. 核心概念解释（阶段4结论）

### 4.1 Type（`<type>`，前向/返向含义不同，不是同一参数）

| | 前向（forward_band/item/type） | 返向（return_band/item/type） |
|---|---|---|
| 合法值（MetaModel 枚举） | **ACM / VCM**（OpenSandModelConf.cpp:338） | **DAMA / ALOHA / SCPC**（:339） |
| 运行时映射 | ACM→TDM、VCM→TDM（OpenSandCore.cpp:62-67） | DAMA→DAMA、ALOHA→ALOHA、SCPC→SCPC |
| 语义 | ACM=自适应编码调制（信道自适应，运行时选 MODCOD）；VCM=可变编码调制（按 ratio 时分多波形，需 DVB FIFO 配合） | 资源接入方式：DAMA=按需分配；ALOHA=Slotted Aloha 随机接入；SCPC=单载波单路（用 S2 波形表） |
| 当前值 | ACM | DAMA ×2 |

注意区分：`common/CarrierType.h` 的 `CarrierType`（LOGON/CTRL/DATA ×10 类）是 **sat_carrier UDP 通道分类**，与 topology 的载波 type 完全不同，界面不得混用。

### 4.2 Waveform（`<wave_form>`，MODCOD 集合表达式）

- **它是"允许使用的波形(MODCOD) ID 集合"，不是单个波形**。语法（MetaModel 描述，OpenSandModelConf.cpp:366-368；解析 FmtGroup.cpp:84-169）：
  - `-`：范围内全部 id（"1-28" = id 1..28）
  - `;`：并列多个 id/范围（同一 token 内多段）
  - `,`：**VCM 专用**——分隔多个"波形×占比"段，与 `<ratio>` 逗号数严格一致（getSpotCarriers:1886-1894）
- id 必须存在于对应波形定义表（dvb_s2 1-28；dvb_rcs2 受 schedulers/burst_length 过滤后当前有效 3-12），否则该 id 被丢弃（FmtGroup.cpp:116-122，仅 ERROR 日志）。
- **应实现为选择器**（从真实波形表生成可选项），不允许自由文本输入。

### 4.3 Group（`<group>`，载波分组 = 终端类别标签）

- MetaModel 类型 `carrier_group`，合法枚举 **7 值**：Standard / Premium / Professional / SVNO1 / SVNO2 / SVNO3 / SNO（OpenSandModelConf.cpp:340）。**本质是服务质量/业务等级分组名**。
- 运行时用途（initBand:463-497）：group 名 = **TerminalCategory 标签**。同 group 的载波归入同一终端类别；ST 经 `st_assignment`（default_group 或 per-ST assignments）归入类别后才能使用该类别的载波。
- **联动关系（必须关联校验）**：载波 group 与 `st_assignment/defaults/default_group` 必须能对上；若改载波 group 而 default_group 不匹配 → ST 归不进任何类别 → "No DAMA carrier"（BlockDvbTal.cpp:680-684），ST 启动不报错但**无返向可用载波**，属于静默故障。
- 当前值：全部载波与 default_group 均为 Standard，一致。

### 4.4 MODCOD（三层概念，禁止混合展示）

1. **物理层实现支持的 MODCOD**：wave_forms 表定义（dvb_s2 28 项 / dvb_rcs2 20 项）。MetaModel **整体 setReadOnly(true)**（OpenSandModelConf.cpp:397）→ **不开放编辑**，仅作波形选择器的数据源与只读参考。
2. **载波允许使用的 MODCOD**：`<wave_form>` 配置的集合（本页可编辑，选择器形式，值域=第 1 层有效集）。
3. **运行时 ACM 实际选择的 MODCOD**：动态值（前向 per-ST 单播动态、广播取最低；返向由 NCC 分配）。**只读状态**，由探针观测（运行监控页），不伪装成固定配置。

---

## 5. 参数审计总表（每候选字段）

### 5.1 已确认可配置（本页开放编辑）

| # | 中文名称 | XML 路径（相对 root） | 方向 | 当前值 | 单位 | 类型/范围 | 关联 | 源码证据 | 作用 | 修改后需重启 | 跨文件 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 前向载波带宽 | frequency_plan/spots/item/forward_band/item[N]/bandwidth | 前向 | 10000 | kHz | uint，>0（软范围 100~100000） | roll_off→symbol_rate；类别载波数 | OpenSandModelConf.cpp:1861-1864; DvbChannel.cpp:652-654 | 决定前向载波符号率与容量 | **全部实体**（GW+SAT+ST1+ST2 重启） | 4×topology_updated + 4×topology 模板 |
| 2 | 返向载波带宽（每载波） | frequency_plan/spots/item/return_band/item[N]/bandwidth | 返向 | 3000 / 2000 | kHz | uint，>0 | 同上 | 同上 | 返向载波容量分配 | 同上 | 同上 |
| 3 | 前向滚降系数 roll_off | frequency_plan/spots/item/roll_off/forward | 前向 | 0.35 | — | double（常规 0.35/0.25/0.2，软范围 0.05~0.5） | symbol_rate=bw×1000/(1+roll_off) | OpenSandModelConf.cpp:1846-1848,1916 | 参与符号率计算 | 全部实体 | 同上 |
| 4 | 返向滚降系数 roll_off | frequency_plan/spots/item/roll_off/return | 返向 | 0.2 | — | double（DVB-RCS2 常规 0.2） | 同上 | 同上 | 同上 | 同上 | 同上 |
| 5 | 前向载波允许波形集 | ...forward_band/item[N]/wave_form | 前向 | 1-28 | 波形 id 集合 | 集合表达式，值域=dvb_s2 id 1-28 | FmtGroup；ACM 动态选择范围 | OpenSandModelConf.cpp:1876-1879; FmtGroup.cpp:84-169 | ACM 可用 MODCOD 范围 | 全部实体 | 同上 |
| 6 | 返向载波允许波形集（每载波） | ...return_band/item[N]/wave_form | 返向 | 3-6 / 7-12（GW）vs 3-12 / 3-12（SAT/ST，存量差异） | 波形 id 集合 | 值域=dvb_rcs2 中 burst_length=536 sym 的 id **3-12** | burst_length 过滤；DAMA/NCC 分配范围 | getRcs2WaveFormsDefinition OpenSandModelConf.cpp:1177-1201; DvbChannel.cpp:73-91 | 返向可用 MODCOD 范围 | 全部实体 | 同上 |
| 7 | 前向载波分组 group | ...forward_band/item[N]/group | 前向 | Standard | 枚举 7 值 | 联动 st_assignment/default_group | TerminalCategory 标签 | DvbChannel.cpp:463-497; OpenSandModelConf.cpp:1998-2039 | 终端类别划分 | 全部实体 | 同上 + st_assignment 同文件联动 |
| 8 | 返向载波分组 group（每载波） | ...return_band/item[N]/group | 返向 | Standard | 同上 | 同上 | 同上 | 同上 | 同上 | 同上 |
| 9 | 终端默认分组 | st_assignment/defaults/default_group | 前向+返向 | Standard | 枚举 7 值 | 必须存在于载波 group 集合 | 载波 group | OpenSandModelConf.cpp:2013-2015; initBand:551-564 | ST 归入的默认类别 | 全部实体 | 同上 |

### 5.2 已确认只读（本页只展示，不开放编辑）

| 字段 | 当前值 | 只读原因（源码级） |
|---|---|---|
| 前向载波类型 type | ACM | 合法值 ACM/VCM；**VCM 需同时提供 `<ratio>` 且每段单 MODCOD**（getSpotCarriers:1882-1894；initBand:455-460），且需 profile DVB FIFO access type=vcm 配合（SpotDownward.cpp:294-354 "VCM carriers but no VCM FIFOs" → 终端无法发流量/载波弃用）。当前拓扑无 VCM FIFO，切换属跨文件高危变更，**另行评估** |
| 返向载波类型 type | DAMA×2 | 合法值 DAMA/ALOHA/SCPC；ALOHA 需 ST profile 配置 saloha FIFO + 随机接入参数链（random-access-audit）；SCPC 需 SCPC FIFO 且改用 S2 波形表（BlockDvbTal.cpp:1049-1080）。切换 type 属 topology+profile 跨文件联动，**本轮只读展示并说明** |
| 波形定义 wave_forms（dvb_s2 28 项 / dvb_rcs2 20 项） | 见 §2.3 | **MetaModel setReadOnly(true)**（OpenSandModelConf.cpp:397）；efficiency/threshold 是物理层标定值，改动影响 ACM 判决全链路 |
| spot 归属 assignments（gateway_id=6/sat_id_gw=0/sat_id_st=0/regen_level=Transparent×2） | — | 结构性组网标识（GW-SAT-ST 关系+再生级别），改动等价重建拓扑，与实体目录/网络命名空间强耦合 |
| st_assignment/defaults/default_gateway | 6 | 必须等于本 GW_ID（getSpotCarriers:1829-1840 按 gateway_id 匹配 spot），改动即换网关归属 |
| st_assignment/assignments（per-ST 覆盖） | 空 | 当前为空；新增条目=给特定 ST 改分组，属结构性增改，评估后另行开放 |
| schedulers/burst_length | 536 sym | 返向 RCS2 波形加载过滤条件（DvbChannel.cpp:73-91）；改动会切换返向有效波形域（3-12 ↔ 13-22），牵连所有返向载波 |
| 运行时 ACM 选择的 MODCOD | 动态 | 运行状态非配置；由探针观测（up_forward_modcod / up_return_modcod），展示于运行监控页 |

### 5.3 当前拓扑未使用

| 项 | 证据 |
|---|---|
| VCM 前向载波（ratio 节点） | 当前 forward_band type=ACM，无 ratio 节点（getSpotCarriers:1881-1884 仅 VCM 读取） |
| ALOHA / SCPC 返向载波 | return_band 两项均为 DAMA；`_ra_carriers_present()` 实测 False（与 random-access-audit 一致） |
| dvb_rcs2 id 13-22（1616 sym 波形） | burst_length=536 sym 过滤（OpenSandModelConf.cpp:1199-1201） |
| st_assignment/assignments per-ST 条目 | 列表为空（2.4） |

### 5.4 源码硬编码 / 当前版本未开放

| 项 | 说明 |
|---|---|
| symbol_rate | 非配置项，由 bandwidth 与 roll_off 计算（OpenSandModelConf.cpp:1915-1916；原配置节点在 MetaModel 中已注释 :363/:377） |
| 载波 ID（carrier_id） | initBand 内部自增序号（DvbChannel.cpp:439），非配置 |
| 返向 DAMA 超帧/帧结构（superframe 等） | v8 配置模型中无对应 XML 节点（模型见 OpenSandModelConf.cpp:334-436 全量核对） |
| 波形 id 数值含义（28/20 项物理参数） | 上游标定，MetaModel 只读 |

### 5.5 暂时无法确认（不进入表单）

无。本轮所有候选字段均已在源码与运行配置中闭环确认；未能确认的字段（如 dama.duration 语义）已在既有 READONLY_GROUPS 中单独列示，不属载波范畴。

---

## 6. 跨文件依赖与写入方案（阶段7依据）

### 6.1 依赖图

```
bandwidth ──┐
            ├→ symbol_rate = bw×1000/(1+roll_off) → computeBandplan 载波数/容量
roll_off ───┘                                            │
wave_form(前向) ←→ wave_forms/dvb_s2(1-28)               ↓
wave_form(返向) ←→ wave_forms/dvb_rcs2 ∩ burst_length(536→3-12)
carrier group ←────联动────→ st_assignment/default_group ──→ ST 类别归属
     ↑                                                        （失配 → ST 无可用载波，静默）
topology_updated.xml ×4 实体（各实体加载自己的）
     └── topology.xml 模板 ×4（make generate-xml 会覆盖 updated）
```

### 6.2 写入范围决策

载波参数写入必须同步 **8 个文件**：`ethernet2/{gw,sat,st1,st2}/topology_updated.xml`（运行时文件）+ `ethernet2/{gw,sat,st1,st2}/topology.xml`（模板，防 generate-xml 回滚）。模板载波段无占位符，sed 只替换 GW_ID/SAT_ID，同步安全。

### 6.3 强制校验（写入前）

1. **类型/范围**：bandwidth uint>0；roll_off double；group/default_group 枚举 7 值。
2. **wave_form 值域**：前向 ⊆ dvb_s2 id 1-28；返向 ⊆ burst_length 过滤后的有效集（当前 3-12）。超出值域 → 硬错误（会被运行时丢弃，造成"配置看似生效实际缩小"）。
3. **表达式格式**：ACM/DAMA 载波单 token（`;`/`-` 组合，**不允许逗号**——逗号是 VCM 专用且触发 ratio 数量校验）；选择器生成"连续区间用 -、非连续用 ;"规范表达式。
4. **group ↔ default_group 联动**：写入后 `default_group` 必须存在于前向与返向全部载波的 group 集合中；否则 ST 无类别（静默故障）→ 硬错误，提示同时修改。
5. **XML 合法性**：写后文件必须 well-formed（ET 解析）。
6. **值未变化的文件跳过写入**（减少无关 diff）。

### 6.4 生效条件

- 修改任何载波参数需**按依赖顺序重启全部实体**（SAT→GW→ST），平台不自动重启（沿用现有约定，写入结果提示生效条件）。
- 运行中实体读的是启动时加载的配置，写入不中断当前运行。

### 6.5 已知风险与既有问题（如实呈现，不擅自修改）

1. **GW 与 SAT/ST 返向 wave_form 存量差异**（3-6/7-12 vs 3-12/3-12）：运行兼容但语义不对称。本页写入时同步统一为新值（在 diff 中完整展示），存量差异首次写入前仅展示不处理。
2. **params.py `dama.rbdc_max` 的校验提示硬编码"返向频带总容量 5000 kbit/s"**（params.py:109/289-290）：修改返向 bandwidth 后该提示数字不再准确（校验本身仍正确）。属既有实现提示文案问题，本页不修改该行为，仅在本报告记录。
3. **VCM/ALOHA/SCPC 切换的跨文件链**（type + profile FIFO + 随机接入参数）：未开放，见 §5.2。

---

## 7. 页面实现决策摘要（阶段6依据）

- 「参数配置」新增 **03 前向与返向载波** 分组；入口两卡片：**前向链路 / 返向链路**。
- 每页结构：频带汇总卡（总带宽=Σ载波带宽 只读计算 + roll_off 可编辑）→ 载波列表（**从真实配置动态生成**，当前前向 1 个/返向 2 个）→ 点开载波展开：**基本配置**（带宽/类型只读卡/分组）、**波形配置**（允许 MODCOD 集合多选器，选项从真实波形表生成）、**调制编码**（波形表只读参考折叠 + 运行时 ACM 说明）。
- 终端默认分组卡（default_group，前返向共用，两页同 key 同步展示）。
- 类型 type 一律只读卡展示当前值+合法值+未开放原因（内部路径/源码不出现在普通界面）。
- 校验/备份/原子写/回读/恢复完全复用现有 params.py 机制（扩展 topology 文件维度），禁止默认自动重启。
- 附带只读提示：返向波形有效域受 schedulers/burst_length=536 sym 限制（3-12）；13-22 为 1616 sym 当前未启用。

---

## 8. 结论分类清单（对照任务要求）

1. **已确认可配置（9 项）**：§5.1 前向/返向载波带宽、roll_off×2、wave_form×2、group×2、default_group。
2. **已确认只读（8 项）**：§5.2 前向/返向 type、wave_forms 定义、spot assignments、default_gateway、per-ST assignments、burst_length、运行时 MODCOD。
3. **当前拓扑未使用（4 项）**：§5.3 VCM/ratio、ALOHA/SCPC 载波、1616 sym 波形、per-ST 条目。
4. **源码硬编码/未开放（4 项）**：§5.4 symbol_rate、carrier_id、帧结构、波形物理标定。
5. **暂时无法确认（0 项）**：无。

> 本报告全部结论基于源码行号与运行配置实测，可作为 03 分组开发与验收依据。开发过程中如发现与本报告冲突的证据，以实测为准并回溯更新。

---

## 9. 前向载波最小带宽门槛（源码级推导，2026-12-04 故障复盘沉淀）

**背景**：12-04 机器重启后卫星链路双向不通，根因不是进程/时序，而是前向 Standard
载波 2000kHz 击穿 DVB-S2 正常帧最小承载门槛，雨衰期 ACM 可用 MODCOD 交集为空 →
前向调度死锁（`bbframe_number=0`、ST `ttp.received` 卡 2、ping 100% 丢包）。
修复：`fwd.0.bandwidth` 2000→10000（批次 20261204-160034-127），冷启动后链路恢复。

### 9.1 参数链（每步给值+出处）

1. **符号率** = `带宽kHz × 1000 / (1 + roll_off)`　`OpenSandModelConf.cpp:2179`
   （roll_off 注册 `:363`，注释 "Usually 0.35, 0.25 or 0.2 for DVB-S2"；XML `gw/topology_updated.xml:15` forward=0.35）
   → 10000kHz：7,407,407 符号/s；2000kHz：1,481,481.48 符号/s
2. **帧长** = `forward_duration`（XML `:443` = 10.0 ms；单位注册 `setUnit("ms")` `OpenSandModelConf.cpp:452`；换算 `:1394` ×1000 → 10000µs = **0.01s**）
3. **每帧符号预算** = `ceil(符号率 × 帧长)`　`TerminalCategory.h:210`
   → 10000kHz：**74075**；2000kHz：**14815**（每 kHz 系数 = 1000/1.35×0.01 = **7.407407**）
4. **单载波容量** = `getTotalCapacity()/载波数`　`CarriersGroup.cpp:72-74`、`ForwardSchedulingS2.cpp:906`
5. **BBFRAME 载荷字节** = 查表 `getPayloadSize(coding)`　`ForwardSchedulingS2.cpp:54-85`
   （源码注释 `// see ESTI EN 302 307 v1.2.1 Table 5a`，即 ETSI EN 302 307 v1.2.1 表 5a，
   **正常 FECFRAME 64800 编码比特**；coding 取 XML 每个 MODCOD 的 `<coding>`，如 MODCOD1=`1/4`）
   → 1/4=**2001**、1/3=2676、1/2=4026、3/4=6051、9/10=7274 字节（else 兜底 8100 未被本配置命中）
6. **帧符号数** = `载荷字节 × 8 / η`（截断）　`ForwardSchedulingS2.cpp:700`（`ScpcScheduling.cpp:627` 同式）
   （η = XML `<efficiency>` 物理层标定值，MODCOD1=0.49 `xml:83`）
   → MODCOD1：2001×8/0.49 = **32669**；MODCOD12(8PSK 3/5)：4836×8/1.78 = **21734**；
   MODCOD24(32APSK 3/4)：6051×8/3.703 = **13072**；MODCOD28：7274×8/4.453 = **13068**
7. **硬约束** `checkBBFrameSize()`　`ForwardSchedulingS2.cpp:902-963`：`size ≤ carrier_size_sym`
   才可用，否则记 "This MODCOD will not work"（单载波多 MODCOD 走 WARNING `:953`）

### 9.2 门槛与关键机制

- **门槛**：保住最稳健 MODCOD1（32669 符号）需 `ceil(B × 7.407407) ≥ 32669`
  → 连续边界 B > 4410.18 kHz，**整数最小 4411 kHz**（4410→32667 差 2 不够；4411→32675 够）。
  10000kHz → 74075 符号（余量一倍多）；36MHz 真实转发器 → ≈266667。
- **关键机制**：正常 FECFRAME 固定 64800 编码比特，QPSK 全 11 档均约 32525~32669 符号——
  **降码率只是往同样的 64800 比特里塞冗余（更抗噪），帧并不变小**；帧变小只能靠高阶
  调制（8PSK≈2.17 万、16APSK≈1.63 万、32APSK≈1.31 万符号）但需更高 C/N。
  「更稳健」与「更小」在 DVB-S2 正常帧里是两回事。
- **死锁条件**：信道只解得动低阶（C/N ≤5.78dB 时 MODCOD 1~9，门限 ≤5.18）而它们全要
  32525+ 符号 > 14815；装得下的 24~28 又要 ≥12.73dB → 交集为空 → ACM 无解 → 前向停摆。
- **标准逃生门未实现**：DVB-S2 短 FECFRAME（16200 比特）可让窄载波装下最稳健档，
  但本代码 `getPayloadSize()` 只有正常帧表 5a，无短帧分支——仿真器比真实标准更苛刻。
  （短帧行为为标准推断，非本代码实测）
- **Premium 3000kHz 同理**：每帧 22223 符号，装不下 MODCOD 1~11（启动报 11 条 WARNING
  属预期）；该组当前未承载终端流量，如需承载须 ≥4411kHz。
- **测试建议**：造拥塞压**返向** DAMA/MODCOD/带宽（突发调度，压窄只降容量不死锁）；
  **前向保持 ≥4411kHz**（建议 10000）让其随信道 ACM 降阶保活——前向击穿门槛会整链
  死锁，反而测不了压缩策略差异。


> AI生成