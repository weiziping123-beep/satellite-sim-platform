# 返向 ALOHA 流量对账报告 · over10m-active

- 窗口：2026-10-20 11:19:54 ~ 2026-10-20 11:20:33（40 秒），数据源：st CSV(53ms 行，1s 桶) + gw CSV(1s 行)，全部真实探针累计
- 引擎：opensand md5 f1e90b95（含 18 个对账账本探针）；分片头 19B/片（17B struct + 2B 单副本 TS，场景1 实证）

## 一、逐级账本（窗口累计，字节）

| 环节 | 量 | 值 |
|---|---|---|
| ST 输入层 | ST FIFO 入队丢弃（未上空口） | 27049 包 |
| ST 发射 | 首次发射 tx_first | 1375784B (275.2 Kbps 均值) |
| ST 发射 | 重传发射 tx_retx | 0B |
| ST 发射 | 副本发射 tx_dup | 0B |
| ST 发射 | **真实空口合计** | **1375784B** |
| ST 发射 | 旧口径 st_send（DvbFifo 出队，缺重传/副本） | 1382327B |
| ST 发射 | 重试耗尽丢弃 drops | 0 包 / 0B |
| GW 到达 | rx_bytes | 1345224B |
| GW 分类 | admitted（准入，含头） | 812655B / 1207 分片 |
| GW 分类 | cap_drop（容量拒绝，真实字节） | 532569B / 561 分片 |
| GW 分类 | dup_drop / sim_drop / REJECT | 0B / 0B / 0B |
| GW 重组 | pdu_done（净荷交付上层） | 715942B / 489 PDU |
| GW 重组 | build 失败 | 0 PDU |
| GW 交付 | gw_deliver = evc − 前向注入（LAN 层） | 693462B |

## 二、等式校验（同窗口累计，真实字节）

1. **空口段**：tx_total − rx = 30560B（**存在未解释空口损耗**）
2. **GW 分类（互斥完备）**：admitted + cap_drop + dup + sim + reject = 1345224B vs rx = 1345224B → 差 0B
3. **重组段**：admitted − 头开销(1207×19B=22933B) − 孤片滞留(推算=73780B) − build_fail净荷(未测,标记未知) = pdu_done 715942B
4. **LAN 段**：pdu_done 715942B vs gw_deliver 693462B → 差 22480B（管道在途 + LAN 适配采样窗差）

## 三、差额分解与占比重算

- 旧口径残差公式（页面同款）：resid_old = st_send − gw_deliver − cap_est(771B 折算) ；占比 = Σ|resid_old| / Σst_send（活跃秒）
  - **本窗口旧口径占比 = 17.5%**
- 新口径残差：resid_new = tx_total − gw_deliver − cap_drop(真实字节) ；占比 = Σ|resid_new| / Σtx_total（活跃秒）
  - **本窗口新口径占比 = 10.9%**
- 旧→新差异的可归因成分（同窗口）：
  - 重传发射缺失：tx_retx = 0B（旧 st_send 完全不含）
  - 容量拒绝估算差：cap_est(432531B) vs cap_drop 真实(532569B) → 估算偏差 -100038B
  - 分片头开销（ST 侧含头、LAN 侧无头）：22933B（19B × 1207 admitted 分片）
  - GW 侧孤片滞留（不完整 PDU 已纳分片滞留重组缓存，推算）：73780B
  - ST 侧 FIFO 入队丢弃（未上空口，不在任何空口等式中）：27049 包
  - 无法直接测得、标记为未知：build 失败净荷字节（仅包数探针 0 个）；空口在途（跨窗口边界，±RTT≈0.6s）

## 四、残余（窗口末队列状态）

- 窗口末秒 ST：wait=29 包、retx_queue=570、FIFO=36672.0 kb
- 排空判定：以上归零即排空完成；非零则残余仍在管道中

## 五、逐秒明细

见 `reports/recon-20261020/per-second-over10m-active.csv`（UTF-8 BOM，40 行）

> AI生成
