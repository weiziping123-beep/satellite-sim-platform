# MA2 后续优化报告——同载波多终端 UDP 接收丢包问题

**任务**：MA2 发现同载波多终端 UDP 丢包 23-49%（端口 55261 drops +13,873 与 RcvbufErrors 一致），找到最小、可靠的接收端性能优化方法，为 MB 建立数据面基础。
**执行日期**：2026-11-01 16:28 – 19:55（审计 → 受控实验 → 验证矩阵 → 环境恢复）
**核心结论**：问题定性完成并部分修正——**MA2 观测的 23-49% 丢包主因是 dvb=debug 日志的观测伪影**（生产 warning 级同流量 0% 丢包）；真实瓶颈是 SO_RCVBUF 被内核钳制在 425,984 B（配置 1MB 无效）在高负载（>5,400 报/s）下不足。**最小修复 = 宿主机 `net.core.rmem_max` 212,992→8,388,608（一条 sysctl，OpenSAND 零改动）**，验证矩阵证明：同载波 3M×2（5,588 报/s）drops 5,431→**0**、分载波与单载波模式均无副作用、生产基线零回归。**无需修改接收代码**（CPU 22-24% 未饱和）。

---

## 一、第一步审计结果（端口 55261 接收机制）

### 1.1 Socket 归属与创建

| 项 | 结果 |
|---|---|
| 所属进程/netns | GW 实体 opensand（gw6），socket 绑定 gw6 netns |
| 通道 | `data_out_gw_multi[1]`（载波B 返向，SAT→GW 方向，55200+gw*10+phy 编码） |
| 创建代码 | `opensand-core/src/common/UdpChannel.cpp:106` `socket(AF_INET, SOCK_DGRAM)` |
| SO_RCVBUF 设置 | `UdpChannel.cpp:174`（仅 is_input 通道） |
| rmem 值来源 | `OpenSandModelConf.cpp:1706` 代码默认 1,048,580；可经 infrastructure XML `gateways/item/udp_rmem` 配置（已注册，XML 未配置） |

帧路径：ST×2 →(55161, SAT 侧零丢包)→ SAT 转发 →(55261)→ GW。**丢包唯一发生在 GW 接收 socket**（per-socket drops 差分铁证，MA2 轮次 E 已证）。

### 1.2 SO_RCVBUF 实际生效值（关键发现）

独立 probe 程序（`/tmp/rcvbuf_probe`，证据 `evidence/rcvbuf_probe_host_default.txt`）：

```
请求 1048580（OpenSAND 默认）→ 实际 425,984 B   ← 被内核钳制
请求 4194304 / 8388608        → 同样 425,984 B   ← 调配置无效
```

**根因**：`net.core.rmem_max=212,992`（内核钳制=2×rmem_max）。opensand-network 创建 netns 时不设置 rmem sysctl，netns 为内核默认。

### 1.3 内核参数审计

| 参数 | 调整前 | 说明 |
|---|---|---|
| net.core.rmem_default | 212,992 | 未动 |
| net.core.rmem_max | **212,992** | **钳制源，本次唯一调整项** |
| net.ipv4.udp_mem | 378309 504413 756618（页） | 全局充裕，无需动 |
| net.ipv4.udp_rmem_min | 4096 | 无需动 |

**内核机制要点（6.8）**：`net.core.rmem_max` **非 per-netns 参数**——netns 内 `/proc/sys/net/core/rmem_max` 不存在（`ip netns exec gw6 sysctl` 报 ENOENT，已实测），值为全局共享，仅能在宿主机设置。这解释了用户首轮执行失败。

### 1.4 接收循环与线程结构

```
RtChannelBase::executeThread (opensand-rt/src/RtChannelBase.cpp:489)
  select() 多路复用 → 每 fd 就绪仅 recvfrom 1 个数据报（无 recvmmsg）
  ↓ BlockSatCarrier::onEvent (BlockSatCarrier.cpp:111)
  do { receive() } while (STACKED)   ← STACKED 循环只排水重排栈，不读 socket
  ↓ UdpChannel::receive (UdpChannel.cpp:327)
  首字节序号 0-255 按序重排（缺号扣后续，max_stack=5 后跳过——放大效应）
  ↓ enqueueMessage → 块间 Fifo（容量 DEFAULT_FIFO_SIZE=3！）
  满 → semaphore 阻塞接收线程 → 停止读 socket → rcvbuf 填满 → 内核丢报
```

### 1.5 运行时指标（gw_sampler.py：10ms 队列采样+500ms CPU/snmp）

| 场景 | rx_queue 峰值 | drops | GW CPU | 报文率 |
|---|---|---|---|---|
| E0a debug 500K×2 | **426,240B=钳制值打满** | +4,295 | **27-32%** | 560/s |
| E0b warning 500K×2 | 18,240B | 0 | **3-4%** | 560/s |
| warning 2M×2 | 44,160B | 0 | 14% | 4,285/s |
| warning 3M×2 | **426,240B 打满** | +5,431 | 22% | 5,750/s |

**审计结论**：
a. **MA2 丢包主因 = debug 日志观测伪影**——debug 级使 DVB 接收路径每帧写 2-3 行日志 → CPU 27-32% → fifo(容量3) 背压 → 接收线程停读 → 队列打满。**MA2 报告 P1 的"同载波 23-49% 丢包"在生产日志级别下不存在**（500K×2 warning 级 0% 丢包，两轮复现）
b. **真实瓶颈**：钳制缓冲 425,984 B 在 >5,400 报/s（≈3M×2 级）时不足——队列精确打满 426,240B（=425,984 向上取整到报文边界）
c. **CPU 22-24% 未饱和** → 缓冲扩容即可，无需改接收算法/线程结构

## 二、第二步受控实验（调整前后对比）

### 2.1 调整内容（最小修改）

**唯一变更**：宿主机 `sudo sysctl -w net.core.rmem_max=8388608`（运行时生效、重启失效、非持久化）。

- OpenSAND **零代码、零配置改动**：通道请求值本就是 1,048,580，钳制放开后实际生效自动变 **2,097,160 B（5×）**
- 不动 rmem_default（其他进程零影响——仅显式请求大缓冲的 socket 受影响）；不动 udp_mem/udp_rmem_min（全局充裕）
- 作用域说明（如实）：rmem_max 为全局共享值，无法限定 gw6 netns（内核机制）；但它是**上限**语义，仅影响显式 setsockopt 更大值的进程
- **恢复命令**：`sudo sysctl -w net.core.rmem_max=212992`

### 2.2 调整前后 Socket 参数实测

| | 调整前 | 调整后 |
|---|---|---|
| net.core.rmem_max | 212,992 | **8,388,608** |
| OpenSAND SO_RCVBUF 请求 | 1,048,580 | 1,048,580（不变） |
| **实际生效** | **425,984** | **2,097,160（5×）** |
| 队列观测上限 | 426,240B（打满即丢） | >1.23MB 实测容纳 |

## 三、第三步验证矩阵（调整后全场景）

| # | 场景 | iperf 结果 | drops | RcvbufErrΔ | rx_queue 峰值 | CPU |
|---|---|---|---|---|---|---|
| E1a | **同载波 3M×2**（原失败场景） | ST1 1.08M*/ST2 **2.92M 0%** | **0**（原 +5,431） | **0** | **1,232,640B**（涨过旧钳制值，被新上限容纳） | 24% |
| E1b | 分载波 3M×2 | 2.13/2.91M 双 0% | 0 | 0 | 131/134KB（双通道均衡） | 20% |
| E1c-1 | 单载波 500K×2 | 482/483K 双 **0%** | 0 | 0 | 20KB | 5% |
| E1c-2 | 单载波 2M×2 | ST1 412K（深谷窗）/ST2 1.86M | 0 | 0 | 20KB | 5% |
| E1c-2' | 单载波 ST1 2M **避谷复测** | **1.93M 0% 丢包** | 0 | 0 | — | — |

\*E1a ST1 1.08M 与 E1c-2 ST1 412K 的"丢包"均为雨衰深谷期请求衰减+fmt 切换的环境因素——**drops=0/RcvbufErrΔ=0 证明非 socket 丢包**；E1c-2' 避谷复测 0% 佐证。

**排除"流量减少"与"窗口变化"**：所有场景 client 发送端 `sender` 行均为满速率（3M×2=6M）；任务 ID 与原始 iperf 输出归档（`evidence/e1/`）；每轮差分窗口由采样器时间戳锁定。

**时延对比**：E0b warning 500K×2 jitter 5.2-6.4ms → E1c-1 500K×2 jitter 4.8-6.3ms（无恶化）。

## 四、第四步：是否需要修改接收代码的判定

**不需要**（性能证据支持）：
1. 缓冲修复后 3M×2（5,588 报/s）drops=0——原瓶颈场景已消除
2. CPU 峰值 24%（3M×2）——接收线程远未饱和，无单线程处理瓶颈证据
3. 每唤醒单报 recvfrom 的局限仅在"CPU 饱和但仍有余量"时才成为瓶颈——当前不满足触发条件

**备选路径（如 MB 阶段负载进一步提升）**：按证据触发原则记录在案——若未来出现 CPU 饱和+队列余量大仍丢包，则考虑 recvmmsg 批量读（`NetSocketEvent.cpp:70` 单点）或调大块间 fifo（`RtFifo.cpp:47` DEFAULT_FIFO_SIZE=3）；当前不动数据面。

**遗留观察（非本轮范围）**：UdpChannel 按序重排机制（序号缺号扣后续、max_stack=5 跳过）在真实丢包时放大损失——现有行为属既有设计，缓冲修复后不触发，不做改动。

## 五、交付清单

1. **审计结果**：§一（55261 归属/创建代码/钳制实证/接收链路/运行时指标，`evidence/audit_summary.txt`）
2. **优化前后 Socket 参数**：§2.2（425,984→2,097,160）
3. **同载波双终端前后对比**：E0a vs E1a（drops 5,431→0；且发现 MA2 原数据含 debug 伪影——warning 级 500K×2 本就 0%）
4. **RcvbufErrors/per-socket drops 对比**：§三表格（全场景归零）
5. **CPU/内存/接收队列变化**：CPU 27-32%（debug 伪影期）→3-24%（正常）；RSS 18.4-19.2MB 平稳；队列峰值 426,240B（打满）→1,232,640B（容纳）
6. **最小修改方案**：宿主机一条 sysctl（运行时生效，OpenSAND 零改动）；如需更高余量可再注入 XML `udp_rmem=4194304`（获得 8MB）——当前 5× 已满足验证矩阵
7. **恢复与回滚**：`sudo sysctl -w net.core.rmem_max=212992`（立即生效）；生产配置 8/8 MD5 核验已恢复；无代码改动即无代码回滚项

## 六、环境最终状态与如实声明

- **生产配置**：四实体 topology+infrastructure 已恢复基线（8/8 MD5 PASS），实体以生产单载波模式运行（logon 完成）
- **sysctl rmem_max=8388608 保持生效**（按最小修复保留，重启失效——如需还原执行上述命令）
- **测试中环境事件**：E1c-2 出现 14 条 "Wrong RLE trailer" 集中在 ST1 深谷窗（19:49:28-36）——避谷复测 0% 丢包、错误零新增、librle 库三处 MD5 一致（9104a227=10-30 修复版）→ **定性为雨衰深谷 fmt 切换期损坏帧（环境因素），非 RLE 修复回归**
- **证据目录**：`.temp/phaseA-ma2-opt/`（evidence/{e0a,e0b,stress,e1}/iperf 原始输出 + 采样 CSV + 审计摘要 + probe 前后对照；gw_sampler.py 可复用）
- **边界声明**：本轮全部为接收端 UDP 缓冲范畴；未修改 DAMA/CarrierFramePlan/载波选择/时隙调度算法（零触碰）；MA2 报告 P1 定性需修正为"debug 日志伪影为主因+高负载真实缓冲瓶颈为次因"

**等待进一步指令，不自动进入 MB。**

> AI生成
