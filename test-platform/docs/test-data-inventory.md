# 测试数据源盘点（test-data-inventory）

> 阶段 0 产出 | 盘点日期：2026-10-10 | 全部条目基于当日实测，未实测项标注【待验证】
> 方法说明：本文所有"已验证"结论均来自当日 17:15-17:40 之间的实际命令输出，样例文件保存在 `/home/zpwei/opensand/.temp/phase0-samples/`。

---

## 1. 仿真环境基线

### 1.1 软件版本
| 组件 | 版本 | 实测方式 |
|---|---|---|
| OpenSAND | 8.2.0 | `opensand -V` |
| opensand-network | 8.2.0 | egg-info（`/usr/local/bin/opensand-network`） |
| iperf3 | 3.9 (cJSON 1.7.13) | `iperf3 --version` |
| ping | iputils 20211215 | `ping -V` |
| 内核 | 6.8.0-136-generic Ubuntu 22.04.5 | uname |

### 1.2 实体与终端（当日实测，非假设）
**配置目录 `/home/zpwei/opensand/ethernet2/` 下存在 4 个实体目录：sat、gw、st1、st2 —— 当前终端数量 = 2（无 st3）。**

| 实体 | 进程状态(17:35实测) | netns | TAP IP（业务面） | EMU IP（仿真面） | 探针CSV |
|---|---|---|---|---|---|
| SAT-0 | 运行中 PID 39788 | sat0 | （无，透明转发） | 192.168.18.1 | **无数据**（透明模式无统计） |
| GW-6 | 运行中 PID 39930 | gw6 | 192.168.63.6 | 192.168.18.7 | gw6_0.csv ✅ |
| ST-1 | 运行中 PID 40029 | st1 | 192.168.63.1 | 192.168.18.2 | st1_0.csv ✅ |
| ST-2 | 运行中 PID 39969 | st2 | 192.168.63.2 | 192.168.18.3 | st2_0.csv ✅ |

### 1.3 三个网段的用途（路由实测）
| 网段 | 网段角色 | 接口 | 备注 |
|---|---|---|---|
| 192.168.63.0/24 | **业务测试面**（TAP/桥） | opensand_tap | iperf3/ping 测试走此面，流量穿透仿真卫星链路 |
| 192.168.18.0/24 | 卫星仿真面（EMU） | emu_st1/emu_gw6/emu_sat0 | OpenSAND 实体间 DVB 载波 UDP 流量 |
| 192.168.100.0/24 | 管理面（dev 桥，宿主侧 192.168.100.100） | dev_* | netns→宿主机管理网 |
| 192.168.240.0/24 | 宿主机所在物理网段 | ens33 (192.168.240.128) | 各 netns 有 via 192.168.100.100 的路由 |

### 1.4 有效测试路径（已验证）
经仿真卫星链路（TAP 面），17:35-17:39 实测连通：

| 源 | 目的 | 验证方式 | 结果 | 稳态 RTT |
|---|---|---|---|---|
| ST-1 (192.168.63.1) | GW (192.168.63.6) | ping 5包/iperf3 TCP10s/UDP8s | 0%丢包 | ~510-531ms |
| ST-1 | ST-2 (192.168.63.2) | ping 4包（17:21 前次会话） | 0%丢包 | ~1050ms（2×GW 路径，物理自洽） |
| ST-2 | GW | GW 起过 server、ST2 可达（推定） | 【待验证】ping 样本 | — |
| GW | ST-1/ST-2 | — | 【待验证】 | — |

⚠️ **测试必须知道的时间特性**：单跳 RTT ≈ 0.5s。iperf3 TCP 流的 end-to-end 统计窗口（receiver 侧）比 sender 侧长约 2-3s（管道效应，实测 sender 10.000s vs receiver 12.422s），**平台展示"测试时长"时应以两端 JSON 中的 seconds 字段分别记录**。

## 2. 数据源清单

### 数据源 A：OpenSAND 探针 CSV（已验证·实时）
- 路径：`/home/zpwei/opensand/opensandLogs/`
  - `gw/gw6_0.csv`（69 列，1 秒/行）
  - `st/st1_0.csv`、`st/st2_0.csv`（52 列，~53ms/行，含亚秒稀疏空值）
  - `sat/sat0_0.csv`（仅 5 字节表头——透明转发 SAT 无探针）
- 编码：UTF-8，分隔符 `;`，首行为表头（列名含单位），数值可为空（连续 `;;`）
- 时间戳格式：`YYYY-MM-DD HH:MM:SS.mmm`（本地时区）
- **采样频率差异**：GW 1Hz / ST 53ms（来源于 topology.xml `<timers><statistics>53</statistics>`），多终端对比时需按 1s 重采样对齐
- **文件生命周期（重要）**：实体进程重启后该 CSV **从头重建**（实测 st1_0.csv 首行=17:20:37 重启时刻），无跨重启追加；"按时间窗口取数"是平台必需能力
- 属主：多数 zpwei，root 启动的实体新文件属 root（644，仍可读）
- **联动性已验证**：iperf3 流量期间 GW 前向吞吐列出现 0→5→11→24→35 Kbits/s 爬升（TCP 慢启动特征），证明业务测试与网元指标可时序对齐关联

### 数据源 B：OpenSAND 运行日志（已验证·事件型）
- 路径：`/home/zpwei/opensand/opensandLogs/{gw,sat,st}/*.log`
- 行格式（实测样本）：
  `[YYYY-MM-DD HH:MM:SS.mmm][LEVEL][entity][category][File.cpp:func():line] message`
- 级别：EVENT / ERROR / WARNING / CRITICAL
- 典型事件：`Login sent to GW`、`Login complete with MAC 2`、`Logon request received from ST2 on spot 6`
- 典型错误特征（历史故障）：`Tal_Id ... can not be retrieved`、`scheduling of a multicast frame failed`、`failed to schedule encapsulation packets`、`failed to process event tap`（init 瞬态）、`NCC rebooted`
- 用途：异常事件页数据源；正则按级别/实体/时间段抽取

### 数据源 C：iperf3 JSON 输出（已验证·按测试任务生成）
- 获取方式：`iperf3 -c <dst> [-u -b <rate>] -t <秒> -J`（必须 -J）
- 已验证字段结构（TCP）：
  - `end.sum_sent` / `end.sum_received`：{start, end, seconds, bytes, bits_per_second, retransmits, sender}
  - `intervals[].sum`：每秒 {start, end, seconds, bytes, bits_per_second, retransmits, omitted, sender}
  - `start.timestamp`：{time(GMT文本), timesecs(纪元秒)}
- 已验证字段结构（UDP）：
  - `end.sum`：{seconds, bytes, bits_per_second, **jitter_ms, lost_packets, packets, lost_percent**}
  - ⚠️ 3.9 版 UDP 的丢包/抖动统计只在端到端 sum 中；**UDP receiver 文本补采**（实测 server 文本含 `Jitter 13.380 ms  0/1382 (0%)`）——采集时应同时保存 server 端文本
- 端点：全部 netns（gw6/st1/st2）内 iperf3 可用；server 用 `iperf3 -s -1` 单次模式避免驻留
- TCP 连接元数据：`start.connected[]`（local/remote host+port）、`start.cookie`——可用于会话对账
- 样例：`iperf3-tcp-sample.json`（7.7KB 完整）、`iperf3-udp-sample.json`

### 数据源 D：ping 原始输出（已验证·按测试任务生成）
- 常规行：`64 bytes from 192.168.63.6: icmp_seq=1 ttl=64 time=519 ms`
- 汇总：`rtt min/avg/max/mdev = 510.663/522.350/531.446/7.065 ms`
- **异常格式（已实测）**：`2 packets transmitted, 0 received, +2 errors, 100% loss, pipe 2`——解析器必须处理 0 收包
- `+2 errors` 计数可与丢包区分"进程返回错误"与"网络丢包"【部分验证，错误行为本地网络层 ICMP 不可达，需平台层面明确分类】
- 样例：`ping-sample.txt`（正常+异常两份）

### 数据源 E：Grafana / Logstash / InfluxDB / Collector（实测：全部不可用）
| 服务 | systemctl | 安装状态 | 端口 | 结论 |
|---|---|---|---|---|
| grafana-server | inactive | **dpkg 无记录（未安装）** | 3000 无监听 | 不可用 |
| logstash | inactive | 未安装 | — | 不可用 |
| influxdb | inactive | 未安装 | 8086 无监听 | 不可用 |
| chronograf/kibana/elasticsearch/opensand-collector | inactive | 未安装 | — | 不可用 |

⚠️ 实体 XML 中 `enable_collector=true, collector_address=192.168.240.128`（写本机），但**本机无任何 collector 进程**，该配置当前无效果，探针数据仅落本地 CSV。可视化平台**不能依赖此链路**；复用 Grafana 需全新安装并自建数据源。阶段 0 决策：**不采用 Grafana，自建轻量平台**（理由见 dashboard-design §6）。

### 数据源 F：系统级辅助信号（部分可用）
- `ip netns list`、`ip netns exec <ns> ip -br addr`：拓扑健康（需 root）
- `ps -C opensand`：进程存活（普通用户可读）
- `ss -tlnp`（宿主）：端口占用（已占用：22/53/631/4397/6010/6011/8080/17802/19876——平台需避开 8080）
- CPU/内存：/proc 可读【待验证：per-netns 资源视角】

## 3. 采集限制与风险（必须写入平台设计）

| # | 限制 | 影响 | 平台对策 |
|---|---|---|---|
| L1 | `ip netns exec` 需要 root；测试命令须在 netns 内执行 | **后端以普通用户运行时无法直接发起测试**——当前唯一认证通道是 pkexec（桌面 polkit 弹窗，不适合无人值守） | 后端不直接执行 root 命令；设计"受限采集代理"（白名单脚本 + sudoers NOPASSWD 单条授权，见 schema §5）。授权前，测试由用户在终端触发，平台负责录入原始文件入库 |
| L2 | CSV 被实体进程持续写入；不可 rename/截断 | 采集器只能 tail 追读；取数需窗口过滤 | 增量读取（记录 offset），按 [t_start, t_end] 过滤 |
| L3 | 实体重启 CSV 重建（文件缩小） | 行号/offset 不可长期信任 | 每次读取检测 size < offset → 重置并生成"实体重启"事件 |
| L4 | ST 与 GW 采样节奏不同（53ms vs 1s），ST 有空值 | 跨实体直接对比错位 | 1s 聚合窗口重采样（数值型取均值，计数型取窗口和） |
| L5 | 高 RTT 导致 iperf3 sender/receiver 窗口差 ~2-3s | 吞吐有两个视角数值 | 双视角分别落库，展示默认标明 |
| L6 | 测试自身影响网元指标（MODCOD/RBDC 联动） | ——这本身是测试目的的一部分 | 任务落库带真实起止时间戳，支持重叠窗口提示 |
| L7 | opensand 实体属 root；启停/重配不在平台权限内 | 平台不能管理实体生命周期（阶段0约束） | 运行诊断页对实体仅"只读监控"；启停保留人工流程 |
| L8 | 8080 端口被占用 | 后端端口冲突 | 建议默认 8765，配置化 |
| L9 | 多测试并发会互相干扰指标归因 | 数据可信度 | 平台默认串行队列，仅允许显式声明"并发组"的任务并行 |

## 4. 原始样例文件索引（阶段0实测产出）
| 文件 | 内容 |
|---|---|
| `.temp/phase0-samples/iperf3-tcp-sample.json` | ST1→GW TCP 10s 完整 JSON（1.57Mbps sender，0 重传） |
| `.temp/phase0-samples/iperf3-udp-sample.json` | ST1→GW UDP 8s（2.0Mbps、jitter 13.38ms、0/1382 丢包） |
| `.temp/phase0-samples/ping-sample.txt` | 正常(5包0%loss)+异常(100%loss)两份输出 |
| `/tmp/iperf-udp-server.log` | UDP server 端文本汇总（receiver 视角对照） |
| `/tmp/launch-*.log` | 四实体启动日志（EVENT/ERROR 格式样本） |

> AI生成