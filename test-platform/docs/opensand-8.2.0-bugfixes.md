# OpenSAND 8.2.0 官方缺陷修复记录（累计 21 个）

> 本文档记录 test-platform 迭代过程中在本环境实测发现并修复的 OpenSAND 8.2.0 官方缺陷。
> 修复均在本地源码树 `/home/zpwei/opensand/opensand-core` 落地并编译进
> `/usr/local/bin/opensand`；#13 类动态库修复同时安装 `libopensand_dama.so`。
> 原始备份：`.temp/opensand.bin.bak-20261014`（官方版）、`.temp/install-bak-*/`（历次安装前版本）。

## 索引

| # | 位置 | 一句话描述 | 状态 |
|---|------|-----------|------|
| 1-12 | 多处（DAMA/SAC/探针/采集） | 前期会话修复（详情见会话记录，待补全） | ✅ 已修复 |
| 13 | dvb/dama/ForwardSchedulingS2.cpp | 双前向类别时探针撞名返回 nullptr，send 即 SIGSEGV；6 处 put 判空 | ✅ |
| 14 | dvb/core/BlockDvbTal.cpp | saloha 终端无 DAMA agent 不发 SAC，GW fmt 不更新致单播帧全丢；支持纯 ACM SAC + 每 tick 触发 | ✅ |
| 15 | dvb/saloha/SlottedAlohaNcc.cpp | 多分片源识别：裸以太载荷 getSrc 伪成功返回 tal=0 致误丢；src=0 回退 MAC 表 + pdu_id 缓存 | ✅ |
| 16 | test-platform/backend/ingest.py | CRDSA 副本 ICMP DUP 行致 metric_point UNIQUE 冲突、整任务入库失败；按 seq 去重 | ✅ |
| 17 | dvb/saloha/SlottedAlohaAlgoCrdsa.cpp | **官方 CRDSA 成功解码任一包必崩**：slot 内残留 null 条目 + 二轮扫描空指针解引用；另有 vector erase 失效迭代器 UB | ✅ 2026-10-16 |
| 18 | dvb/saloha/SlottedAlohaTal.cpp + SlottedAlohaNcc.cpp | **随机接入路径无大包支持**：>saloha 帧容量（~1.2KB）的包 addPacket 失败被 ST 静默丢弃；实现 ST 分片 + GW 重组拼接 | ✅ 已装并线上验证 2026-10-16 |
| 18c | dvb/utils/TerminalContextSaloha.cpp | 分片重组被跨窗口重复副本污染（1180+1180=2360B 畸形帧）；按 uniqueId 拒重复 | 🔶 已编译待装（a99e81c7） |
| 18d | dvb/saloha/SlottedAlohaNcc.cpp | 重组/解包 build() 对畸形载荷返回 nullptr 未判空，burst->add(null) 致 GW SIGSEGV（实测在 iperf 验证时触发，GW 已恢复） | 🔶 已编码待装（a99e81c7） |
| 20 | dvb/saloha/SlottedAlohaNcc.cpp | scheduleSaloha 双线程无锁并发产出垃圾包；schedule 全程持锁 | ✅ 2026-10-16 |
| 21 | lan_adaptation/Ethernet.cpp | 空 burst 的 front() 未定义行为穿过空判，getName 段错误；空判改 empty() | ✅ 2026-10-16 |
| 19（emu 结构性结论，非缺陷） | saloha 时序 | 两终端到达确定互斥致冲突恒零（CRDSA 无用武之地）；emu 透明转发不模拟波形混叠，帧传输时长 > 冲突累积窗 | 📄 定性（见文末附录） |

## #17 CRDSA 解码崩溃（SIGSEGV）

**发现**：GW `saloha_algo` 由 DSA 切 CRDSA 后约 15 秒必崩（SIGSEGV）。此前一直用 DSA 从未触发。

**根因**（SlottedAlohaAlgoCrdsa::removeCollisions，两处叠加）：

1. 单时隙解出包后 `accepted_packets.push_back(std::move(packet))` 直接从 `slot->front()` move，
   槽内残留 null 的 `Rt::Ptr`（unique_ptr 语义）但 `size()` 仍为 1；
   成功解码设 `stop=false` → do-while 立即进入第二轮扫描 → 同一槽的空条目被
   `packet->getSrcTalId()` 解引用 → 段错误。**即官方 CRDSA 只要成功解出任何一个包必崩。**
2. 信号擦除循环里 `slot->erase(pkt_it)` 后 `continue` 复用已失效迭代器
   （saloha_packets_data_t 为 std::vector，erase 使全部迭代器失效）——未定义行为。

**修复**：
- `pkt_it = slot->erase(pkt_it); continue;`（复用 erase 返回值）；
- 取包改为 `auto packet = std::move(slot->front()); ... slot->clear();`（移出所有权后立刻清槽，
  该包在其它槽的副本由下一轮 uniqueId 擦除线消除）。

**验证**：装后 GW CRDSA 带载连续运行 >25 分钟（修复前 15 秒必崩）；双 ST 随机接入 ping
各 10/10 全通。

## #18 随机接入无大包支持（ST 静默丢弃 + GW 无重组拼接）

**发现**：双 ST 随机接入下 iperf3 默认数据报 100% 丢失。证据链：
- 两侧 ST launch 日志 `failed to add a Slotted Aloha packet in Slotted Aloha frame` 各 **5180 次
  == iperf 客户端各自发送的数据报数**（一次未上星）；
- `ping size=1400` → 10 发 0 收；`ping size=64` → 10/10 全通（尺寸阈值特征）；
- 帧容量常量：`MSG_SALOHA_SIZE_MAX = 1200 + sizeof(T_DVB_PHY)` ≈ 1.23KB，iperf 默认数据报
  ~1.4KB+ 整包装不进任一帧。

**根因**：随机接入数据路径 ST 侧对每个下网包仅构造一个 saloha 包（无分片），
`SlottedAlohaFrame::addPacket()` 对超限包返回失败，调用方仅打一条 ERROR 后**静默丢弃**；
GW 侧虽有完整的 `(PDU id, seq, pdu_nb)` 分片重组机器（TerminalContextSaloha），但从未被
ST 使用，且重组完成后的交付循环把多片**各自独立** build（未拼接载荷），对真分片语义也是
不完整的。

**修复**（三处，一次编译落地）：
1. **ST 分片**（SlottedAlohaTal）：
   - init 时用 fresh `SlottedAlohaFrameData::getFreeSpace()` 减去包头（含 replicas 数组）
     实测出每片最大载荷 `sa_max_chunk`（不再硬编码 1200）；
   - `addSalohaHeader()` 重写为返回 `vector<SlottedAlohaPacketData>`：超限包拆成 n 片，
     共享同一 PDU id（`seq=0..n-1`，`pdu_nb=n`）；原 `offset/burst_size` burst 级参数弃用
     （每个下网包独立消耗一个 PDU id，顺带消除"burst 丢一片整 PDU 悬挂"的隐患）；
   - 调用方 BlockDvbTal 逐片入 FIFO。
2. **GW 重组拼接**（SlottedAlohaNcc::scheduleCategory）：PDU 完成且 `pdu.size()>1` 时按
   seq（重组机器已排好序）**拼接载荷 build 成一个包**交付；单片维持原路径。
3. **GW QoS 取线上字段**（onRcvFrame）：分片 1..n-1 不带以太网头，载荷 QoS 提取必然读到
   垃圾；改为直接用 saloha 线包头里的 qos 字段（ST `setQos` 本就写线上头部），
   避免分片落入错误 QoS 桶导致 PDU 永不完整。

**分片源识别**：复用 #15 的 pdu_id→tal 缓存（片 0 带以太头先解析；片 1+ 依缓存解析）。
已知边界：分片 1+ 比片 0 先到且缓存未命中（含 256 条缓存被清）时该片被丢，由 ST 的
per-分片 ACK/重传机制（分片独立进 packets_wait_ack）兜底重传。

## #18c 分片重组被重复副本污染（追加于 #18 线上验证时发现）

**现象**：#18 修复后 iperf3 TCP 打通（此前 100% 丢弃），但 GW 出现
`reassembled 2 fragments into one 2360B packet`——原始帧只有 1514B（1180+334 分片），
2360=1180×2，即**同一分片的两个 CRDSA 副本被当成两个不同分片拼接**，产出的畸形帧被上层
丢弃，吞吐只有 ~20kbps 且大量 PDU 悬挂（split=15 / reassembled=4）。

**根因**（TerminalContextSaloha::addPacket）：GW 的副本压制（signal suppression）只在单个
冲突窗口内生效；副本跨 16ms 窗口先后到达时各自独立入重组队列。对单分片 PDU 无害（先到的
立即传播、后到的悬挂等待清理），对多分片 PDU 则"凑数"成错误组合并传播。

**修复**：入队前按 `getUniqueId()` 对该 PDU 已存分片做重复拒绝（NoPropagation），
上层已拿到该分片，冗余副本只在冲突消解层起作用。

**状态**：**已生效并线上验证**。首版修复误插在 /* */ 注释块内未编译（教训：改注释环绕的代码必须 read 确认生效行），重写后 iperf 中 2360B 畸形包归零、1514B 正确重组（`reassembled 2 fragments into one 1514B packet`）。

## #20 scheduleSaloha 双线程无锁并发（扩展：全程锁）

**发现**：#18c/#18d 修复后 GW 仍段错误（iperf 必崩、每次同一栈：
`Ethernet::deencapsulate:568 → NetContainer::getName(this=0x555500000000)`，gdb 三次捕获）。

**根因**：`SpotUpward::scheduleSaloha` 被两个线程调用——SoF 分支（BlockDvbNcc
下行线程，BlockDvbNcc.cpp:1148）与 SalohaData 分支（上行线程，每收到 ST 数据帧后，
BlockDvbNcc.cpp:1188）。scheduleCategory 的传播段对共享 `accepted_packets`
vector 迭代+erase+std::move、对共享 wait_propagation 读写，两线程并发产出垃圾
NetPacket 指针入 burst。首版锁只盖 removeCollisions 段，漏了传播段。

**修复**：`SlottedAlohaNcc::schedule()` 整体持 `slots_mutex`（内部 removeCollisions/
simulateTraffic 的嵌套锁移除同一把 mutex 不可重入）；onRcvFrame 入槽段共用同一锁。

## #21 空 burst 的 front() 未定义行为（GW 崩溃直接死因）

**发现**：#20 锁住传播段后仍崩同栈——空 NetBurst（std::list 基类）时
`Ethernet::deencapsulate:561` 的 `burst->front() == nullptr` 对空 list 解引用，
返回堆残留垃圾指针；垃圾非 null 时穿过空判，568 行 `getName(垃圾)` 段错误。

**修复**：空判改为 `burst->empty()`；全项目无其它同模式。

**验证**：iperf3 TCP 30s 全程存活；吞吐 684kbps（修复前 20kbps）；服务端真实
收到 877KB（修复前 0）；分片重组率 92%（1054/1142）。iperf 后 GW 持续存活>

## #18d 重组畸形载荷致 GW SIGSEGV（18c 验证时实测触发）

**现象**：#18 线上验证（iperf3 TCP）期间 GW SIGSEGV 崩溃。日志特征：``reassembled 
2360B``（18c 污染包）→ lan_adaptation ``failed to handle packet in Ethernet context``
/``empty burst received`` → SIGSEGV。

**根因**：`pkt_hdl->build()` 对无法解析的畸形载荷返回 nullptr，官方 `removeSalohaHeader`
路径与重组拼接路径都直接 `burst->add(...)` 未判空，空指针流入上层。

**修复**：两条交付路径均先判空，失败打 ERROR 并丢弃该 PDU（拒绝服务面收敛为丢包）。

**状态**：已编码编译（待装引擎 a99e81c7）；GW 已用现行引擎重启恢复，因污染源（iperf
测试）已停止，链路稳定。

## #18d 重组畸形载荷致 GW SIGSEGV（18c 验证时实测触发）

**现象**：#18 线上验证（iperf3 TCP）期间 GW SIGSEGV 崩溃。日志特征：``reassembled 
2360B``（18c 污染包）→ lan_adaptation ``failed to handle packet in Ethernet context``
/``empty burst received`` → SIGSEGV。

**根因**：`pkt_hdl->build()` 对无法解析的畸形载荷返回 nullptr，官方 `removeSalohaHeader`
路径与重组拼接路径都直接 `burst->add(...)` 未判空，空指针流入上层。

**修复**：两条交付路径均先判空，失败打 ERROR 并丢弃该 PDU（拒绝服务面收敛为丢包）。

**状态**：已装并验证（配合 #18c/#20/#21 修复链）。

## 附：随机接入冲突实验记录（#19 定性结论：emu 层冲突不可自发产生）

**终审证据（per-tal 窗口分解，2026-10-16 14:04 洪泛实验）**：500kHz 载波 + 25pps 总速率
（两 ST 各 12.5pps×400B×2 副本，1500 ping 0% 丢包），23 个忙窗口的 detail 字段**全部
为"同一终端的双副本"**（如 `8[1] 12[1]`=ST1 双副本、`7[2] 19[2]`=ST2 双副本），
**没有任何一个窗口同时含两终端的包**——冲突探针恒 0。

**物理机理定性**：返向一个 1230B saloha 帧在 500kHz/QPSK1-3（有效 ~280kbps）载波上的
传输时长 ≈ 35ms，**大于 GW 的冲突累积窗口**（saloha 帧 = 3×5.3ms ≈ 16ms，每 tick 清槽）；
emu 的 SAT 为透明包转发（不模拟波形混叠），两终端即使同时发帧也被载波**串行化**，
到达 GW 时已错开 ≥1 个累积窗 → 物理冲突在 emu 中不可自发产生。CRDSA/DSA 的差别仅在
"冲突发生后的恢复"，而 emu 里 GW 永远看到的是无冲突的时分序列。

**三层排除法全过程**：
1. 2000kHz + 20pps：探针 0（排除低负载）；
2. 500kHz + 40pps×800B（2× 过饱和）：每忙窗恒 `pkts=1`（SAT 串行化摊开 + 44s 积压）；
3. 500kHz + 25pps×400B（容量内，0% 丢包）：3720+ 窗口两终端互斥（统计期望 ~36 次冲突、
   实测 0）→ 排除统计涨落，per-tal 终审钉死互斥。

**结论**：这不是软件缺陷，是 **emu 仿真层的结构性属性**。要在 emu 中验证 CRDSA 冲突
消解收益，可用以下途径（后续工作项）：
- GW 的 `simulateTraffic`（SlottedAlohaSimu，官方自带的虚拟终端冲突注入，拓扑/参数配置）；
- SAT 侧加同 slot 冲突丢弃模拟（需改 sat_carrier）；
- 或接受 emu 边界，将 CRDSA 收益验证列入真机/波形级仿真范围。

实测节拍（CollTick 埋点）：GW 每 ~16ms 清槽（62.5 tick/s）；ST SoF 驱动 tick 同源
（BlockDvbTal:1940-1975 counter 同步 sfn）；每 ST 每窗 ≤8 时隙抽取（max_pkts=4×
replicas=2），槽池 20（500kHz）。单终端双副本可同窗（`pkts=2 colliding=0`）→ 冲突
检测/消解路径本身可用（#17 修复后的 CRDSA 引擎已验证稳定）。

拓扑变更（配合实验）：返向 Premium ALOHA 载波 2000→500 kHz（四目录 topology.xml 已改
并重生成、生效运行中）。

> AI生成