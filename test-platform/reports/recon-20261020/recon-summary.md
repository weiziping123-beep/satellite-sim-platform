# 返向 ALOHA 流量对账专项验证 · 汇总报告

- 日期：2026-10-20 ｜ 引擎：opensand md5 `f1e90b95`（本轮新装，含 18 个对账账本探针）
- 数据源：全部真实探针累计（st1/st2 CSV 53ms 行按 1s 桶聚合 + gw6 CSV 1s 行），无估算无填充
- 测试窗口：场景1 = 11:10:25~11:11:59（150Kbps 打流 40s + 排空观测）；场景2 = 11:19:54~11:24:59（10Mbps 打流 40s + 排空观测 4.5 分钟）
- 工具：`backend/verify_recon.py`（逐秒 CSV 与报告生成）；明细见同目录 4 份 per-second-*.csv 与 recon-*.md

---

## 一、根因

旧口径三缺口使对账差额不可分解（均已在引擎侧修复、配真实探针）：

1. **st_send 只计 DvbFifo 出队字节**（BlockDvbTal.cpp updateStats）：重传不经 FIFO、副本在 addPacketInFrames 复制，均不计入 → 空口真实发送量系统性低估（场景2 全窗口缺失 4.94MB 重传字节，占真实空口发送 45%）。
2. **容量拒绝只有包计数**（aloha.capacity_drops），字节靠固定片长估算（cap_est = 包数×771B）→ 场景2 估算 4.13MB vs 真实拒绝 5.17MB，偏差 −1.04MB。
3. **GW 侧到达/准入/去重/REJECT/孤片无字节探针** → "未对账差额" 无法归因，只能笼统写入"协议开销/孤片/在途"。

另清除两项登记表漂移（verify T1 依据当前 CSV 逐列对账）：GW premium 组 36 列未登记、ST perf.sof_interval 未登记；7 条 DAMA/MF-TDMA 专有列在 saloha 配置下为虚构登记。

## 二、修改文件

| 文件 | 修改 |
|---|---|
| opensand-core/src/dvb/saloha/SlottedAlohaTal.h/.cpp | 新增 5 探针：tx_first/tx_retx/tx_dup/drop_bytes/retx_queue；backoff 探针改三段名 Aloha.backoff.cw（原名两段式从不进 CSV）；addPacketInFrames 增 is_retransmission 参数 |
| opensand-core/src/dvb/saloha/SlottedAlohaNcc.h/.cpp | 新增 13 探针：rx_bytes/rx_pkts/admitted_bytes/admitted_pkts/cap_drop_bytes/dup_drop_pkts+bytes/sim_drop_pkts+bytes/reject_pkts+bytes/pdu_done_bytes+pkts/build_fail_pkts；记账点在 onRcvFrame（到达/REJECT）与 scheduleCategory（分类互斥）及重组交付处 |
| test-platform/backend/monitor.py | METRICS 登记 20 个新探针；补登记 premium 组 36 列 + ST perf.sof_interval；移除 7 条虚构列（standard carrier1×2、up_return_modcod、request.rbdc/allocation×2/vbdc）；ST QoS 循环收窄至 be；wait 口径转 verified |
| test-platform/backend/verify_recon.py | 新增：双窗口逐秒对账核算工具（1s 桶拉平 ST/GW 采样、逐级账本、等式校验、新旧口径占比重算） |
| test-platform/frontend/js/app.js | 修复 F5 导航 bug（恢复误删的 hashchange/resize 两行监听器） |
| test-platform/docs/metrics-audit.md | 由 METRICS 重新生成（单一事实源） |

## 三、两组实测结果

### 场景1：150 Kbps 低负载（iperf 报文 1413B，replicas=1）

| 层级 | 量（全窗口累计） | 值 |
|---|---|---|
| 应用 | iperf 客户端/服务端 | **518/518 数据报 0% 丢包**（服务端全收） |
| ST 空口 | 首次发射 / 重传 / 副本 | 793,746B / 31,430B / 0B，**合计 825,176B** |
| ST 空口 | 旧口径 st_send | 793,349B（≈tx_first，缺重传） |
| GW 到达 | rx_bytes | **825,176B（=空口合计，差 0）** |
| GW 分类 | admitted + cap_drop(真实) | 793,746B + 31,430B = rx（**精确闭合，差 0**） |
| GW 分类 | dup/sim/REJECT/FIFO入队丢弃/重试耗尽 | 全 0 |
| GW 重组 | pdu_done | 773,644B；admitted − 19B×1058片头开销 − 0 孤片 = pdu_done（**精确闭合**） |
| GW 交付 | gw_deliver（LAN） | 772,617B；pdu_done − gw_deliver = 1,027B（管道在途） |
| 排空 | 停流后观测 34s | wait/retx_queue/FIFO 全部归零，**残余 0** |

**6.9K 差额的成分**（用户上轮数字 157.9/151.0/0.9 的同机制）：① saloha 分片头开销——ST 口径含头、LAN 交付无头，19B×1058 片=20.1KB（占差额主体，≈ST 发送的 2.6%）；② 容量拒绝是重传镜像——31,430B 容量拒绝与重传字节**逐字节相等**（迟到 ACK 伪重传到达即被拒，业务无损，iperf 0% 丢包证实），旧等式计入 cap_est 会双计；③ 管道在途与 1s 桶边界差（±1-2KB）。

### 场景2：10 Mbps 超容（物理预算 ≈226.6 Kbps）

| 层级 | 量（全窗口 306s 累计） | 值 |
|---|---|---|
| 应用 | iperf 客户端注入 | 45.6MB / 33,034 数据报 |
| 应用 | 服务端实收 | 1.47MB / 1062 数据报（见"尚未解释"注 2：服务端 79s 时异常退出，该数字不完整不作链路真值） |
| ST 输入 | FIFO 入队丢弃 | **28,856 分片**（10M 输入 vs 发射能力，未上空口的第一道损耗） |
| ST 空口 | 首次 / 重传 / 合计 | 6,049,878B / 4,941,614B / **10,991,492B** |
| ST 空口 | 旧口径 st_send | 6,064,942B（缺 4.94MB 重传=真实发送的 45%） |
| ST | 重试耗尽丢弃 | 206 包 / 228,724B |
| GW 到达 | rx_bytes | 11,000,660B（空口合计 − 9,168B 窗口边界在途） |
| GW 分类 | admitted + cap_drop(真实) | 5,830,322B + 5,170,338B = rx（**精确闭合，差 0**） |
| GW 重组 | pdu_done | 5,629,266B / 3,905 PDU；admitted − 头149,036B − 孤片滞留 52,020B = pdu_done（**精确闭合**） |
| GW 交付 | gw_deliver | 5,611,804B；pdu_done − gw_deliver = 17,462B（LAN 采样管道差） |
| 排空 | 停流后观测 4 分 25 秒 | FIFO 9.2Mb 积压 + 2121 重传分片逐步排空，11:24:49 三队列归零，**残余 0** |

**峰值核实**（同窗口逐秒值，非跨窗对比）：旧口径 st_send 峰 **315.4 Kbps** @11:19:59（上轮报告 315K ✓）；真实空口峰 470.9 Kbps @11:24:08（首次+重传叠加排空期）；gw_deliver 峰 248.8 Kbps @11:24:10（排空期借用机制允许短时超 226.6K 预算）；容量拒绝峰 **33 包/s** @11:20:24（上轮 22 包/s 为上一轮实测，同机制不同负载时序）。容量拒绝总量 5,352 分片，其中打流期 667、排空期占大部分（重传期预算持续被拒）。

## 四、14.6% 的重算结果

- **公式**（monitor.py:625 mean_abs_ratio，对账图"窗口均值 |差额|/发送"）：`占比 = Σ|st_send − gw_deliver − cap_est| / Σst_send × 100`（活跃秒 >1 Kbps，三要素同秒齐备；cap_est = 容量拒绝包数 × 771B × 8）
- **本轮同公式重算**：全窗口 **14.1%**，打流期 17.5%（与上轮 14.6% 同量级，公式与机制完全一致）
- **为何失真**（同窗口可精确归因）：重传缺失 4.94MB（st_send 不含）＋ cap_est 估算偏差 −1.04MB（771B 折算低估被拒分片实际大小）＋ 头开销 149KB（左含头右无头）
- **真实口径**（tx_total − gw_deliver − cap_drop 真实字节）：全窗口 **8.4%**，打流期 10.9%
- **8.4% 残差 209,350B 已 100% 分解**：头开销 149,036B + 孤片滞留 52,020B + LAN 管道/采样差 17,462B − 窗口边界在途 9,168B = 209,350B（**无未解释残差**；场景1 同法分解同样精确闭合）

## 五、测试结果

- `backend/verify_monitor.py`：**18/18 通过**（T1 全列登记 0 缺失 0 虚构 / T2 聚合对账 6 项 / T3 API 与安全 9 项；项数从 21 变 18 系删除 3 个虚构登记检查项）
- `backend/verify_acceptance.py`：**24/24 通过**（V1-V7 全部基于真实归档数据复算）

## 六、尚未解释的差额（未知项明确标记，未强行归因）

1. **build_fail 净荷字节数**：无探针，仅包数（本轮两场景均 0 PDU，无贡献）。
2. **场景2 端到端 iperf 实收不完整**：服务端 iperf3 在 79s 时异常退出（`select failed: Bad file descriptor`），其后 GW LAN 交付的帧无接收 socket 被内核丢弃；引擎账本（LAN 交付 5.61MB）为准，内核侧丢弃不计入引擎账本。
3. **场景1 伪重传的拒绝分支**：40 次重传全部被容量拒绝（重传字节=拒绝字节）已成账本事实；具体走预算分支还是 PDU 亲和分支因 GW 日志 WARNING 级别抑制 NOTICE 输出而无法从日志区分（业务无损，iperf 0% 丢包证实）。
4. **展示层残留**：前端对账图 cap_est 仍为估算口径（展示层），引擎真实探针已就位；将其集成入 UI 属已停止的六阶段任务范围，本轮未动。

> AI生成
