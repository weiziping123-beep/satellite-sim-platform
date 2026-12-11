---
name: opensand-project-context
description: OpenSAND 项目的背景知识与运行参考，涵盖项目目录、卫星/网关/终端实体、网络命名空间、XML 配置生成、人工启动方式、常见故障与可视化管理目标。用于在处理 OpenSAND 项目任务时理解项目语境；具体环境状态仍以当前机器中的源码、配置和实测结果为准。
---

# OpenSAND 项目知识参考

本文是项目背景与操作知识的集中记录，不代表所有命令均已在当前 Ubuntu 虚拟机中验证，也不意味着每次任务都需要执行本文中的全部步骤。记录中的历史命令、当前状态和待核实事项应当区分理解。

## 1. 项目背景与目标

项目基于 OpenSAND，在 Ubuntu 虚拟机中编译和运行。当前主要通过命令行创建网络环境、为各实体生成 XML 配置，然后分别启动卫星（SAT）、网关（GW）和卫星终端（ST）。

长期目标是形成便于实验使用的 OpenSAND 管理工具，包括统一启动/停止、终端增删、参数配置、运行状态和日志查看，以及拓扑与性能数据可视化。Grafana 曾被纳入日志或监控展示流程，但 Grafana 安装完成并不等于 OpenSAND 数据已经接入；实际数据源和采集链路仍需根据当前 Python 日志接收脚本、Logstash 配置及已有服务确认。

## 2. 实体模型与当前规模

OpenSAND 场景涉及以下类型：

- **SAT**：卫星实体。
- **GW**：网关实体。
- **ST**：卫星终端实体。终端数量不是固定为 1、2 或 3；项目设计上需要能够按实验需求扩展多个 ST。

现有记录中出现过 SAT ID `0`、GW ID `6`，以及以 `st1`、`st2`、`st3` 命名的目录/命名空间。用户当前说明实际只配置了两个终端实体。具体是哪两个终端、其编号和目录名，应以当前虚拟机里的实体目录、网络命名空间、配置内容和运行进程为准，不能仅凭旧命令推断。

历史记录出现过如下网络初始化命令：

```bash
cd /usr/local/bin
sudo ./opensand-network setup -g 6 -s 0 -t 1 2 3
```

这条命令中的三个终端编号与“当前实际只配置两个终端”的状态说明不完全一致。它仅作为曾整理过的命令记录，不能据此认定它在当前环境执行过、执行成功，或代表当前拓扑。`setup` 参数中 `-t` 的具体语义、重复执行的行为以及当前程序版本，应由实际 `opensand-network` 程序及其帮助/源码确认。

## 3. 路径与目录结构

历史操作记录中涉及以下目录与文件：

```text
opensand-network/
  opensand-network            # 网络实体与命名空间管理程序（实际位置需确认）

ethernet2/
  sat/                         # SAT 配置目录
  gw/                          # GW 配置目录
  st1/                         # 某个 ST 配置目录的历史示例
  st2/                         # 某个 ST 配置目录的历史示例
  ...                          # 可能存在更多终端目录
```

各实体目录中曾出现或预期使用以下文件：

- `topology_updated.xml`：更新后的拓扑配置。
- `infrastructure_updated.xml`：更新后的基础设施配置。
- `profile.xml`：实体运行参数/配置文件；是否需要取决于实体类型和当前调用方式。
- `Makefile` 及输入参数文件：用于生成或更新 XML 配置。

**路径记录存在差异。** 历史命令中既出现过 `/home/opensand/ethernet2/...`，也出现过 `/home/zpwei/ethernet2/...`；网络管理程序也同时出现 `/usr/local/bin/opensand-network` 和源码/工作目录内的 `opensand-network`。这些路径不能默认等价。实际项目根目录、程序版本、构建目录和配置目录应从当前文件系统核实。

## 4. XML 配置生成方式

人工记录表明，实体配置通常在启动前生成。对应目录中存在 `Makefile` 时，曾使用：

```bash
cd <实体配置目录>
sudo make generate-xml
```

历史示例包括：

```bash
cd <项目根目录>/ethernet2/sat
sudo make generate-xml

cd <项目根目录>/ethernet2/gw
sudo make generate-xml

cd <项目根目录>/ethernet2/st1
sudo make generate-xml

cd <项目根目录>/ethernet2/st2
sudo make generate-xml
```

这些命令是人工操作记录。`generate-xml` 的实际输入、输出、是否覆盖已有文件、是否必须用 `sudo`，以相应目录中的 `Makefile` 和相关脚本为准。新增 ST 时，不能只复制目录；还需理解并调整终端 ID、拓扑关系、基础设施、载波/波束关联及所有与实体编号相关的参数，并验证生成结果。

## 5. 网络命名空间、IPv4 转发和管理面路由

历史操作记录包含以下步骤。

### 5.1 IPv4 转发

```bash
sudo sysctl -w net.ipv4.ip_forward=1
```

该命令设置当前系统运行时的 IPv4 转发参数。是否需要持久化、是否适用于当前网络拓扑，应按实际部署需求判断。

### 5.2 管理面路由

记录中的目标网络为 `192.168.240.0/24`，下一跳为 `192.168.100.100`：

```bash
sudo ip netns exec st1 ip route add 192.168.240.0/24 via 192.168.100.100
sudo ip netns exec gw6 ip route add 192.168.240.0/24 via 192.168.100.100
sudo ip netns exec st2 ip route add 192.168.240.0/24 via 192.168.100.100
sudo ip netns exec st3 ip route add 192.168.240.0/24 via 192.168.100.100
```

这些命令是按旧的 `st1`、`st2`、`st3` 命名整理的示例，不代表这些命名空间都存在或都属于当前两个终端的配置。实际路由应依据当前存在的实体配置逐一确认。

旧记录的注释还出现过 `172.19.234.0`，与命令中的 `192.168.240.0/24` 不一致。该差异可能是注释遗留或网络规划变化，尚不能直接判断。管理面网段、宿主机地址、下一跳地址及接口关系应结合 `ip addr`、各 namespace 的路由和实际连通性测试核实。

### 5.3 命名空间状态

命名空间名称如 `gw6`、`st1`、`st2` 等来自历史操作。当前实体集合、命名规则以及 `opensand-network setup` 的行为，应以运行中的系统状态和工具实现为准。已有命名空间存在时，不应假设再次执行 setup 是无副作用的。

## 6. 人工启动命令记录

历史操作记录显示，启动命令从包含 `opensand-network` 可执行文件的目录执行，形式如下。下列路径是旧记录中的示例，不一定是当前虚拟机的有效路径。

### 6.1 SAT-0

```bash
sudo ./opensand-network launch sat 0 \
  /home/opensand/ethernet2/sat/topology_updated.xml \
  /home/opensand/ethernet2/sat/infrastructure_updated.xml
```

### 6.2 GW-6

```bash
sudo ./opensand-network launch gw 6 \
  /home/opensand/ethernet2/gw/topology_updated.xml \
  /home/opensand/ethernet2/gw/infrastructure_updated.xml \
  /home/opensand/ethernet2/gw/profile.xml
```

### 6.3 ST-1

```bash
sudo ./opensand-network launch st 1 \
  /home/opensand/ethernet2/st1/topology_updated.xml \
  /home/opensand/ethernet2/st1/infrastructure_updated.xml \
  /home/opensand/ethernet2/st1/profile.xml
```

这些记录表明，SAT、GW、ST 的调用参数可能不同，例如 SAT 示例没有传入 `profile.xml`，而 GW/ST 示例传入了 `profile.xml`。参数顺序和要求以当前 `opensand-network` 版本的实际接口为准。

目前记录中没有足够证据证明以上全部实体命令在当前环境均启动成功，也没有足够证据证明历史路径和当前项目路径一致。对多个实体的启动顺序、前台/后台行为、PID 管理、日志位置和停止方式，也应从现有脚本、程序实现及实际运行结果确认。

## 7. 日志、服务和可视化记录

历史操作中曾使用：

```bash
sudo systemctl stop logstash
sudo systemctl start grafana-server
```

这只记录了对两个系统服务的操作，不说明它们在当前环境中的安装状态或用途已经完全核实。

项目还涉及由宿主机 Python 脚本接收实体日志的设想/操作记录。管理面网络连通、日志接收进程运行、Logstash 数据处理、Grafana 数据源和面板，是相互关联但不同的环节。Grafana 服务处于 `active` 状态，并不能单独证明数据采集和可视化链路已贯通。

## 8. 已知故障线索

项目运行记录中曾出现过以下类型的错误，需要作为排查线索，而不是假定当前一定存在：

- XML Schema validity error，例如 `infrastructure_updated.xml` 中元素不符合当前 Schema。
- `profile.xml` 中元素或结构不符合当前 Schema。
- `Tal_Id` 无法检索或映射到使用较低 MODCOD 的终端。
- multicast frame 调度失败。
- DVB FIFO 中的封装数据无法完成调度。

遇到此类错误时，应把 XML 文件、Schema、拓扑中的实体标识、载波/波束配置、程序版本和实际日志关联分析。不能仅凭单条报错认定是某个单独 XML 标签或协议算法导致，也不能把“实体进程存在”视为端到端通信成功。

## 9. 后续管理工具的业务背景

预期的管理工具不是简单地同时打开多个终端窗口，而是对 OpenSAND 的配置、进程和状态进行统一管理。概念上包括：

- 管理 SAT、GW 和可扩展数量的 ST 实体。
- 读取和编辑实体参数，生成并校验 XML 配置。
- 统一启动、停止并检查实体进程。
- 按实体收集日志，显示初始化失败和运行异常。
- 以拓扑图展示实体及关系。
- 为终端新增/移除提供完整配置流程，而不仅是增加一个目录或窗口。
- 在数据链路实际可用后，通过 Grafana 或其他可视化方式展示日志和测量指标。

自动化实现应建立在对现有程序、配置和手工步骤的理解上，并区分只读检查、文件修改、网络变更、系统服务变更等不同影响范围。有关具体任务的执行计划应由每次任务的实际目标决定，而不是由本文件预先规定。

## 10. 当前信息可信度说明

本文中的信息分为三类：

1. **用户提供的人工操作记录**：命令及其用途来自项目使用者整理，保留了原始操作意图，但不代表所有步骤已在当前虚拟机成功验证。
2. **当前状态描述**：用户说明项目能在 Ubuntu 虚拟机中编译，且目前只配置了两个终端实体；具体实体 ID 和目录仍应以实际环境确认。
3. **待核实内容**：项目根路径、`opensand-network` 实际版本和位置、历史命名空间命令与当前实体数量的差异、管理面网段注释冲突、ST 启动配置是否完整、服务与日志链路是否实际贯通。

当本文与当前源码、配置、系统状态或真实执行结果不一致时，应先确认差异来源，再根据可复现的证据更新本文，保留历史差异的说明，避免将旧记录静默覆盖成未经证明的新结论。

## 11. 2026-10-10 实测启动记录（已验证）

以下内容为 2026-10-10 在本机实际执行并验证过的事实，与上文的历史记录区分。

### 11.1 当前实际拓扑与路径（实测确认）

- 实体配置目录：`/home/zpwei/opensand/ethernet2/`，含 `sat/`、`gw/`、`st1/`、`st2/` 四个实体目录（**无 st3/，当前就是两个终端**）。
- 实体标识（Makefile 实测）：SAT_ID=0，GW_ID=6，ST_ID(st1)=1，ST_ID(st2)=2。
- 网络地址：EMU 链路 GW=192.168.18.7、SAT=192.168.18.1、ST1=192.168.18.2、ST2=192.168.18.3；各实体 TAP IP 为 192.168.63.{6,0,1,2}（由 `opensand-network setup` 自动分配 192.168.63.{entity_id}）。
- 可执行文件：`opensand` 在 `/usr/local/bin/opensand`（8.2.0），`opensand-network` 在 `/usr/local/bin/opensand-network`（8.2.0）。源码树在 `/home/zpwei/opensand/`（上游源码 + 本地 ethernet2 定制）。
- 历史命令中的 `/home/opensand/...`、`/home/zpwei/ethernet2/...` 均已失效，项目实际位于 `/home/zpwei/opensand/` 下。

### 11.2 opensand-network 实测行为（源码 + 实测确认）

- `launch {sat|gw|st} ID topology infrastructure [profile]`：SAT 不需要 profile，GW/ST 需要。进程为前台阻塞式，需自行后台化（如 `setsid nohup ... &`）。
- **root 运行要求（实测确认的关键点）**：`opensand-network setup` 创建的 TAP 设备不设 user，属 root。launch 会按 `SUDO_USER` 环境变量降权运行 opensand（`sudo -u SUDO_USER`）；降权后进程无法打开 root 的 TAP，表现为持续 `failed to process event tap` 错误（8-11 日志即此原因）。因此启动时应用 `env -u SUDO_USER` 保持 root 运行。root 运行时仅初始化窗口出现 1-2 次瞬时 tap 错误，随后稳定。
- `setup -g 6 -s 0 -t 1 2` 会创建 netns `gw6`、`sat0`、`st1`、`st2` 及 dev/emu 两层桥（dev 桥宿主机侧地址 192.168.100.100 即旧记录中的管理面下一跳；emu 桥即 192.168.18.x 链路）。此时在 netns 内执行 `pgrep` 能看到全局进程（PID 不随 netns 隔离），**不能**用 `ip netns exec X pgrep opensand` 判断实体是否在运行（本次曾因此误判跳过 GW/ST 启动；应改用逐实体 launch 输出/日志或根因检查）。
- 管理面路由 `ip route replace 192.168.240.0/24 via 192.168.100.100` 实测有效（ens33 所在网段 192.168.240.0/24，collector 地址 192.168.240.128 配置于各实体 storage 段）。

### 11.3 本次启动流程（实测成功顺序）

```
1. sysctl -w net.ipv4.ip_forward=1
2. opensand-network setup -g 6 -s 0 -t 1 2                 # 创建 sat0/gw6/st1/st2
3. 四个 netns 各: ip route replace 192.168.240.0/24 via 192.168.100.100
4. make generate-xml 于 ethernet2/{sat,gw,st1,st2}          # 纯 cp+sed，当前与存量一致
5. 依序启动 SAT → GW → ST1 → ST2（env -u SUDO_USER 后台化 launch；等 ST1 注册完成再启 ST2 亦可）
```

### 11.4 已验证的结果与根因结论

- 启动成功后 GW 日志出现 `Logon request received from ST1/ST2`，探测 CSV `spot_6.gw.global.st_number` 由 0 变 2。
- **multicast 调度失败 / Tal_Id 无法检索 / DVB FIFO 调度失败三种错误的根因已实证为"无 ST 注册"**：GW 先启、ST 未注册时每帧报错；首个 ST 完成注册（实测 ST2 于启动后 0.5s 完成注册）后错误即刻停止，此后带真实流量无复发。
- 端到端通信实测（2026-10-10 17:21，走仿真卫星链路）：ST1→GW 4/4 包 0% 丢包，稳态 RTT≈510-530ms；ST1→ST2 4/4 包 0% 丢包，稳态 RTT≈1050ms（约为 ST-GW 两倍，物理自洽）。ping 期间探测 CSV 记录到峰值 29 Kbits/s 吞吐。
- ST1 曾启动失败：`st1/profile.xml` 中上下行 `file_attenuation_file` 指向旧路径 `/home/zpwei/ethernet2/rain_fade.csv`（项目迁移后失效），File 衰减插件加载失败导致实体退出。已修正为 `/home/zpwei/opensand/ethernet2/rain_fade.csv` 后重启成功；修改前备份于 `/home/zpwei/opensand/.temp/logs-backup-171821/st1_profile.xml.bak`。st2 用 Ideal 衰减，不受影响。
- SAT/GW 的 infrastructure.xml（从 GW 模板复制定制）中 `entity` 节点的 `entity_st` 等元素对 SAT 实体触发生成 Schema 的 `Schemas validity error: Element 'entity_st': This element is not expected.` 告警，实测非致命（SAT 正常转发，与 8-11 成功运行一致），属可清理项。
- 实体运行日志/探测数据按 storage 配置写入 `/home/zpwei/opensand/opensandLogs/{gw,sat,st}/`；root 运行时新文件（如 st2_0.csv）属 root。
- Grafana 与 Logstash 服务当日均为 inactive 且非启动必需（本地 CSV 日志链路独立可用）；未做启停操作。

### 11.5 本次遗留/待办

- `make check` 单元测试仍未执行（沿用第一阶段基线结论）。
- SAT/GW infrastructure 的 entity_st 冗余元素可择机清理（先备份），减少 Schema 告警。
- 三个 st 目录（ethernet2/st、opensandLogs/st 共用）：st1/st2 均写 `opensandLogs/st/`，按终端分目录存储需调整各实体 LOG_FOLDER。
- 若要恢复 collector→Logstash→Grafana 展示链路，需另行确认本机 3000 端口 Grafana 与 logstash 服务及其配置，本次未涉及。
- 旧文件清理注意：`/tmp/launch-*.log` 为本次各实体 stdout/stderr。

> AI生成
