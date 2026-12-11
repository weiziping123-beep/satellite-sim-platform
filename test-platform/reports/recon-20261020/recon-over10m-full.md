# 返向 ALOHA 流量对账报告 · over10m-full

- 窗口：2026-10-20 11:19:54 ~ 2026-10-20 11:24:59（306 秒），数据源：st CSV(53ms 行，1s 桶) + gw CSV(1s 行)，全部真实探针累计
- 引擎：opensand md5 f1e90b95（含 18 个对账账本探针）；分片头 19B/片（17B struct + 2B 单副本 TS，场景1 实证）

## 一、逐级账本（窗口累计，字节）

| 环节 | 量 | 值 |
|---|---|---|
| ST 输入层 | ST FIFO 入队丢弃（未上空口） | 28856 包 |
| ST 发射 | 首次发射 tx_first | 6049878B (158.2 Kbps 均值) |
| ST 发射 | 重传发射 tx_retx | 4941614B |
| ST 发射 | 副本发射 tx_dup | 0B |
| ST 发射 | **真实空口合计** | **10991492B** |
| ST 发射 | 旧口径 st_send（DvbFifo 出队，缺重传/副本） | 6064942B |
| ST 发射 | 重试耗尽丢弃 drops | 206 包 / 228724B |
| GW 到达 | rx_bytes | 11000660B |
| GW 分类 | admitted（准入，含头） | 5830322B / 7844 分片 |
| GW 分类 | cap_drop（容量拒绝，真实字节） | 5170338B / 5352 分片 |
| GW 分类 | dup_drop / sim_drop / REJECT | 0B / 0B / 0B |
| GW 重组 | pdu_done（净荷交付上层） | 5629266B / 3905 PDU |
| GW 重组 | build 失败 | 0 PDU |
| GW 交付 | gw_deliver = evc − 前向注入（LAN 层） | 5611804B |

## 二、等式校验（同窗口累计，真实字节）

1. **空口段**：tx_total − rx = -9168B（零损耗/仅窗口边界在途）
2. **GW 分类（互斥完备）**：admitted + cap_drop + dup + sim + reject = 11000660B vs rx = 11000660B → 差 0B
3. **重组段**：admitted − 头开销(7844×19B=149036B) − 孤片滞留(推算=52020B) − build_fail净荷(未测,标记未知) = pdu_done 5629266B
4. **LAN 段**：pdu_done 5629266B vs gw_deliver 5611804B → 差 17462B（管道在途 + LAN 适配采样窗差）

## 三、差额分解与占比重算

- 旧口径残差公式（页面同款）：resid_old = st_send − gw_deliver − cap_est(771B 折算) ；占比 = Σ|resid_old| / Σst_send（活跃秒）
  - **本窗口旧口径占比 = 14.1%**
- 新口径残差：resid_new = tx_total − gw_deliver − cap_drop(真实字节) ；占比 = Σ|resid_new| / Σtx_total（活跃秒）
  - **本窗口新口径占比 = 8.4%**
- 旧→新差异的可归因成分（同窗口）：
  - 重传发射缺失：tx_retx = 4941614B（旧 st_send 完全不含）
  - 容量拒绝估算差：cap_est(4126392B) vs cap_drop 真实(5170338B) → 估算偏差 -1043946B
  - 分片头开销（ST 侧含头、LAN 侧无头）：149036B（19B × 7844 admitted 分片）
  - GW 侧孤片滞留（不完整 PDU 已纳分片滞留重组缓存，推算）：52020B
  - ST 侧 FIFO 入队丢弃（未上空口，不在任何空口等式中）：28856 包
  - 无法直接测得、标记为未知：build 失败净荷字节（仅包数探针 0 个）；空口在途（跨窗口边界，±RTT≈0.6s）

## 四、残余（窗口末队列状态）

- 窗口末秒 ST：wait=0 包、retx_queue=0、FIFO=0 kb
- 排空判定：以上归零即排空完成；非零则残余仍在管道中

## 五、逐秒明细

见 `reports/recon-20261020/per-second-over10m-full.csv`（UTF-8 BOM，306 行）

> AI生成
