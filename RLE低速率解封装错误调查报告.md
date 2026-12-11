# OpenSAND 返向链路 RLE 低速率解封装错误调查报告

**调查对象**：ST-2 低速率 UDP 业务（500 Kbps）返向传输时 GW 侧 RLE 解封装错误与约 35% 丢包
**调查性质**：只读调查与复现（未修改任何生产代码，未改动载波选择 / DAMA 调度 / 现有配置）
**调查日期**：2026-10-27 ~ 2026-10-28
**结论摘要**：根因已实证闭环——**GW 侧 RLE 解封装前置边界检查（`Rle.cpp:241`）把合法的 6 字节最小 RLE 帧整帧丢弃**。该帧由 1447B 数据报经 13 片分片后 END 残差恰好为 1 字节载荷时产生，属既有缺陷（v4 即存在），与 v5 载波改动无关；低速率大包组合历史从未测过，故首次暴露。

---

## 一、问题背景

### 1.1 发现经过

T7（并发不对称测试，任务 `T20261027-235740-web`）中 ST-2 以 500 Kbps 向 GW 发送 UDP 业务，iperf 接收端丢失 33~36%，GW 日志出现大量 RLE 解封装错误。随后的判别实验（`T20261028-001558-web`）确认 5 Mbps 同配置完全正常（0 错误 0 丢失），问题只在低速率出现。

### 1.2 调查任务与验收标准（用户指定，共六项）

1. 可重复的最小故障场景
2. 速率与数据报大小对照结果
3. 错误发生的源码位置及证据
4. v4 / v5 是否存在可疑差异
5. 最可能的根因及尚未证实的假设
6. 最小修复方案和需补充的自动化测试

**红线约束**：根因得到证据支持后不实施修复，完成报告后由用户决策；不修改生产代码与现有配置（临时 debug 日志插桩除外，事后已恢复）。

---

## 二、测试环境与方法

### 2.1 环境

| 项 | 状态 |
|---|---|
| 版本 | v5 引擎（载波映射与动态选择，2026-10-27 安装，md5 核验通过） |
| 实体 | SAT-0 / GW-6 / ST-1 / ST-2 四实体在线（netns：sat0 / gw6 / st1 / st2） |
| ST-2 归属 | 全程组 1（5 MHz 波形组/容量池），served MODCOD 8，零载波切换 |
| 测试入口 | 平台 `/api/test/start`（参数键 `duration`，UDP 数据报大小 `size` 支持 8~1472） |

### 2.2 采集方法（统一口径）

- 自研采集脚本 `.temp/rle-inv/collect.py`：每轮按 `meta.json` 时间窗对齐采集 iperf 客户端/服务端、GW CSV 探针、ST-2 CSV 探针、GW 实体日志（RLE 错误逐行分类计数）、传输层 stderr（SAT/GW/ST2）。
- 每轮独立保存任务 ID 与精确时间窗；轮间确认稳态后再执行下一轮。
- 丢包定位**不依赖** iperf loss 百分比单层证据，而采用多层计数器互证（iperf 收发差 ↔ GW RLE 错误签名 ↔ ST 侧 FIFO 丢弃 ↔ 传输层告警）。

### 2.3 环境事件（如实记录）

调查期间机器重启导致监控环境一度不可用；恢复时发现 `ldconfig` 曾把 dama 库符号链接指向 v4 备份导致 GW ABI 崩溃。用户已在终端执行修复（33 个 `.bak` 归档至 `/usr/local/lib/opensand-bak-archive/`，链接重建，ldconfig），后端 8765 与四实体全量恢复。重启前的 GW 实体日志（含 T6/T7/判别实验全部错误窗口，18,321 条 ERROR）已抢救归档至 `.temp/rle-inv/evidence-pre-restart/`。

---

## 三、验收①：可重复最小故障场景

### 3.1 场景定义

**ST-2 → GW 单终端 UDP，500 Kbps，数据报大小 1447B（平台默认，加 IP/UDP 头后 SDU 1490B），时长 60s，无并发背景业务。**

### 3.2 复现结果（三轮独立）

| 轮次 | 任务 ID | 时间窗 | iperf 收/发 | 丢失 | RLE 错误事件数 |
|---|---|---|---|---|---|
| r1 | `T20261028-210348-web` | 21:03:49~21:04:58 | 1674/2587 | **35%**（913） | 306 |
| r2 | `T20261028-210941-web` | 21:09:42~21:10:51 | 1668/2590 | **36%**（922） | 308 |
| diag（debug 插桩） | `T20261028-212953-web` | 21:29:54~21:31:03 | 1709/2587 | **34%**（878） | 294 |

三轮丢失率 34~36%、事件数 294~308，**完美复现**；debug 插桩轮与普通轮现象无差异（插桩不扰动现象）。

### 3.3 排除调度/资源原因（diag 轮探针）

- ST-2 全程组 1（721/721 秒），served MODCOD 恒为 8，`received_carrier` 探针恒为组 1 —— **零载波切换**
- RBDC 请求中位 412 Kbps + CRA 122 Kbps，分配中位 446+122 Kbps —— **资源充足**
- ST 侧 FIFO 丢弃增量 = 0，队列深度中位 11 kbit —— **无发送侧排队丢弃**
- 组 1 剩余容量中位 95,945 —— **非容量墙**
- 传输层（SAT/GW/ST2 stderr）故障窗口零告警 —— **排除传输栈丢帧**

丢包发生在 GW 侧 RLE 解封装层，证据充分。

---

## 四、验收②：速率与数据报大小对照矩阵

### 4.1 速率对照（数据报 1447B，60s）

| 轮次 | 速率 | iperf 丢失 | RLE 事件 | 事件时间分布 |
|---|---|---|---|---|
| r1/r2/diag | 500K | 34~36% | 294~308 | 全程稳态（错误率 205~246 行/s 恒定） |
| r3 | 1M | 0.65%（33/5095） | 12 | 11 个集中于 t+6~7s（RBDC 爬坡期 21:11:58~59）+ 1 个稳态孤立事件（21:12:24） |
| r4 | 2M | 0.62%（63/10186） | 24 | 全部集中于爬坡期 21:15:22~23（t+6~7s） |
| r5 | 5M | **0%**（0/25898） | **0** | 全程零错误零丢失 |

### 4.2 数据报大小对照（速率固定 500K，60s）

| 轮次 | size | SDU | 分片数 | iperf 丢失 | RLE 事件 |
|---|---|---|---|---|---|
| s1 | 100B | 143B | 1（不分片） | **0%**（0/37500） | 0 |
| s2 | 400B | 443B | ~4 片 | **0%**（0/9375） | 0 |
| s3 | 800B | 843B | ~7 片 | **0%**（0/4688） | 0 |
| r1 | 1447B | 1490B | ~13 片 | 35% | 306 |

### 4.3 结论

- **数据报大小是主导变量**：同速率下 800B（7 片）完全干净、1447B（13 片）重故障，分片数阈值尖锐存在于两者之间。size=100 时包速率高达 625 pps 依然零错误——**排除包速率与速率本身**。
- **速率是相位条件变量**：1447B 下 500K 稳态持续触发；1M/2M 仅爬坡期（RBDC 由 CRA 向目标速率爬升的过渡区）触发；5M 稳态完全不触发。机制解释见 §八，其相位数学细节标注为未证实假设。

---

## 五、验收③：错误发生的源码位置与证据

### 5.1 错误签名（每事件恒定组合）

每事件 = **1×NotEnough + 1×invalidStart + 10×invalidCont + 1×invalidEnd + 1 对 seqnum/trailer 错误**（约 41 个日志行）。diag 轮 294 事件的分类计数完全吻合：not_enough_payload=294、invalid_start=294、invalid_cont=2940（=10×294）、invalid_end=294、other=586（≈2×294 的 seqnum/trailer 对；reassembly_err/decap_fail=3821 为同一行的总类重叠计数）。事件间隔中位 186 ms ≈ 7 个超帧（26.5 ms）。

原始日志摘录（重启前归档 `evidence-pre-restart/gw/gw6.log`）：

```
[23:57:49.349][ERROR][gw6][encap][Rle.cpp:decapNextPacket():241] Not enough payload in RLE packet
[23:57:49.375][ERROR][gw6][default][rle_log():92] [reassembly.c:297][reassembly_start_ppdu][Module 6] invalid Start on context not free, frag id [4].
[23:57:49.375][ERROR][gw6][default][rle_log():92] [reassembly.c:440][reassembly_cont_ppdu][Module 6] invalid Cont on context free, frag id [4].
[23:53:09.363][ERROR][gw6][default][rle_log():92] [trailer.c:160][check_alpdu_trailer][Module 12] sequence number inconsistency: received 156, expected 155
[23:53:09.364][ERROR][gw6][default][rle_log():92] [reassembly.c:606][reassembly_end_ppdu][Module 6] Wrong RLE trailer.
```

`frag id [4]` = BE 队列（`DamaAgentRcs2.cpp:469` frag_id=qos，iperf 默认 DSCP 对应 BE），与 iperf 业务一致。

### 5.2 源码链（逐层定位，非日志文字猜测）

**ST 发送侧（封装/分片/帧填充）**：

- `opensand-core/src/dvb/dama/ReturnSchedulingRcs2.cpp`：帧填充调度。实测 ST-2 每 DvbRcsFrame 载荷容量 **134B**。
- `librle/src/fragmentation.c:64`（rle_fragment）：1490B SDU 分片为 PPDU 序列——131B CONT PPDU（2B PPDU 头 + 129B 载荷）×12 + END PPDU。
- `librle/src/header.c:459`（push_ppdu_hdr）：CONT/END 最小合法 PPDU 为 3B（2B 头 + 1B 载荷）。
- `Rle.cpp:395-660`（encapNextPacket）：label 仅首包携带（:556），FPDU 构建后按帧剩余容量填充。

**GW 接收侧（解封装/重组）——故障点所在**：

- `opensand-core/src/dvb/core/DvbRcsStd.cpp:68`：onRcvFrame → decapAllPackets，把整帧载荷作为 FPDU 流逐个解封装（`Rle.cpp:662` decapAllPackets → decapNextPacket）。
- **`opensand-plugins/encapsulation/rle/src/Rle.cpp:239-241`（decapNextPacket）**：前置检查 `payload <= LABEL_SIZE(3) + ALPDU_HEADER_SIZE(3) = 6` 时直接丢弃整帧并报 "Not enough payload"——**这是主丢弃点**。
- `librle/src/deencap.c:60`（rle_decapsulate）：任何重组错误强制 free_context（级联根源）。
- `librle/src/reassembly.c:297/440/528/606`、`trailer.c:160`：invalid Start/Cont/End 与 seqnum 校验失败的报错位置。

### 5.3 debug 插桩直接观测（diag 轮）

ST-2 临时开启 dvb/encap/default=debug（事后已恢复 warning），观测到完整分片-成帧链：

1. **END 残差相位链实测**：每数据报推进 −51 (mod 129)，循环 76→25→103→52→**1**。观测到 residue=1 时的实际日志行：`queue size=1 → PPDU len=3 → FPDU len=6 → DVB frame used 6 bytes`。
2. residue=1 时 END PPDU 仅 3B（2B 头 + 1B 载荷），加 label 3B = **6B FPDU 独立成帧**（一个 DVB 帧只装这一个 6B FPDU）。
3. 该 6B 帧到达 GW 后触发 `Rle.cpp:241` 的 NotEnough 检查（6 ≤ 6）被整帧丢弃。

### 5.4 1:1 因果验证

- ST 侧 6B FPDU 构建数 306 ↔ GW 侧 NotEnough 294：**294/294 传播延迟匹配全中**，延迟中位 0.254s（分布极窄 0.253~0.261s）——确定性因果，非概率性巧合。
- 级联放大定量核对：每事件损失 3 个数据报（END 被丢 → 该 SDU 重组上下文悬空 → 下一 SDU 的 START 报 "invalid Start on context not free" 其 CONT/END 全弃 → 再下一 SDU 序号校验失败被弃）；事件率 ~5.1/s × 3 报 ≈ 15.3 报/s ÷ 42 报/s（500Kbps÷1490B×8）≈ **36%**，与实测 34~36% 吻合。

---

## 六、验收④：v4 / v5 相关性审查

### 6.1 diff 终审（pre-v5 快照 `.temp/backup/pre-v5/` 对照生产源码）

| 文件 | v5 改动 | 数据面影响 |
|---|---|---|
| `dvb/utils/Ttp.h/.cpp` | emu_tp_t 尾部追加 `carrier_id`（packed，uint8 免字节序）；addTimePlan 增参 | **前向控制消息**（GW→ST 分配计划），不在返向数据路径；双端同一头文件编译，序列化（GW `data.append(sizeof(emu_tp_t))`）与解析（ST `getTp` 同 sizeof 步进）对称 |
| `dvb/dama/DamaAgentRcs2.cpp/.h` | 仅纯观测探针（current_carrier_id 记录） | 零行为改动 |
| `dvb/dama/DamaCtrl.h/.cpp` | 纯新增策略参数 setCarrierSwitchPolicy + 探针 | GW 侧调度器状态 |
| `dvb/dama/DamaCtrlRcs2.h` | **零差异** | — |
| `dvb/dama/DamaCtrlRcs2.cpp` | TTP 条目携带 carrier_id + 动态选择评估 | GW 侧调度控制面 |
| `dvb/dama/ReturnSchedulingRcs2.cpp` | **快照缺失该文件（v5 未改动，此前已审计）** | ST 帧填充零改动 |
| `dvb/core/SpotDownward.cpp` | 配置参数注册/读取 | GW 侧 |
| `conf/OpenSandModelConf.cpp` | **零差异** | — |
| RLE 插件 / librle 全部 | **零改动** | 故障点所在层完全未动 |
| `dvb/utils/TerminalContextDamaRcs.h/.cpp` | 动态选择状态跟踪 | GW 侧终端上下文 |

### 6.2 结论

1. **v5 全部改动位于 GW 侧调度/控制面与 TTP 控制消息字段**；ST 返向数据发送路径（RLE 封装→分片→帧填充）与 GW 接收解封装路径（decapAllPackets→rle_decapsulate）无任何 v5 改动。
2. 故障期间零载波切换、组/fmt/C/N 恒定（探针实证），即使 carrier_id 逻辑有误也不改变分片边界数学。
3. **历史测试覆盖分析**：R1~T7 全部历史测试使用 5 Mbps 业务（含 1447B 默认包），从未测过 500K×1447B 组合——判定为**既有缺陷（v4 即存在）首次暴露**，非 v5 回归。
4. 受控 v4/v5 A/B 未执行。理由：机制上分片残差数学与版本无因果面，diff 终审已覆盖全部 ST 数据路径文件；如需最终钉死，v4 回滚物料可用（`/usr/local/bin/opensand.bak-20261027-211724` + `/usr/local/lib/opensand-bak-archive/`），但需再次处理 ldconfig 链接问题并安排专门窗口。

---

## 七、验收⑤：根因结论与未证实假设

### 7.1 已实证根因链（每环均有直接证据）

```
1447B UDP 数据报（SDU 1490B）
  └→ RLE 分片：131B CONT ×12 + END（载荷=残差）        [librle fragmentation.c]
      └→ 残差相位每报推进 −51 (mod 129)：76→25→103→52→1  [ST debug 日志实测]
          └→ residue=1：END PPDU=3B + label=3B = 6B FPDU 独立成帧 [ST debug 日志实测]
              └→ GW Rle.cpp:241 检查 payload ≤ 6 → 整帧丢弃（"Not enough payload"）
                  └→ END 丢失 → 重组上下文悬空 → rle_decapsulate 强制 free_context
                      └→ 级联损失后续 2 个数据报（invalidStart / seqnum 校验失败）
                          └→ 每事件 3 报 × ~5.1 事件/s ≈ 36% 丢失      [定量吻合]
```

**直接根因**：`Rle.cpp:241` 的边界检查把 6B 帧（label 3B + 最小合法 PPDU 3B）误判为非法。6B 恰是"label + 最小 END PPDU"的**合法**组合，属边界判定 bug（`<=` 应为 `<`，或该检查的语义本意是不含 label 的纯载荷下限）。

**触发条件**（两者同时满足）：① 数据报需分片且分片残差相位进入 1B 载荷状态（1447B/13 片在 500K 稳态下周期性进入）；② GW 侧该 6B 帧作为独立 FPDU 成帧到达。

### 7.2 未证实假设（如实标注）

1. **≥1M 稳态干净的相位数学**：1M/2M 稳态不触发、5M 完全干净的确切残差演化尚未推导。定性解释（稳态速率改变每超帧 SDU 数与帧内偏移演化，使相位长期避开 residue=1；爬坡过渡区短暂复现 500K 类相位）与观测一致但未做数学验证。**可选补充实验**：对 1M 稳态做同款 debug 残差分析（ST-2 debug 插桩已验证方法可行）。
2. **6B 帧放宽检查后 librle 可完整重组**：代码走查可行（deencap 偏移 3 后余 3B，ppdu_length=3，`while 4<6` 边界满足、payload=1 ≥ ALPDU 载荷最小值），但未实测。修复后需回归验证（见 §九测试建议）。
3. 事件间隔中位 186 ms（≈7 超帧）与残差循环 76→25→103→52→1（5 报循环）在节拍上的对应关系未做精确推导（观测值与简单模型存在差额，可能涉及 RBDC 分配节拍对发送相位的影响）。

### 7.3 表述澄清

- 本报告中"组 0 / 组 1"均指**波形组/容量池**（GW 侧容量记账概念），非物理频率载波；物理频率级多载波为仿真器架构限制，未实现，未以容量池切换冒充。
- r3/r4 的 iperf summary 字段缺失，丢失数由 per_sec 逐秒汇总补算（口径：receiver 侧 lost/total），已标注。

---

## 八、验收⑥：最小修复方案与自动化测试建议

### 8.1 修复方案（待用户决策，均不实施）

**方案 A（首选，GW 侧单行改动）**：`opensand-plugins/encapsulation/rle/src/Rle.cpp:241` 的前置检查由 `payload <= LABEL_SIZE + ALPDU_HEADER_SIZE` 放宽——允许 6B 合法帧（label 3B + 最小 PPDU 3B）进入解封装。改动最小、不动发送行为、不影响任何正常尺寸帧路径；风险点是需确认 librle 对 1B 载荷 END PPDU 的重组路径（§7.2 假设 2，修复后以回归测试闭环）。

**方案 B（备选，ST 侧发送行为改动）**：分片时保证 END 载荷 ≥2B（将 1B 残差并入前一片，前片 130B 载荷）。改动发送侧行为，影响面大于 A（所有经过分片的业务帧填充模式都会变化），仅在方案 A 验证失败时考虑。

**不推荐**：修改 librle 对 NotEnough 的容忍逻辑或关闭该检查——该检查对真实欠长帧仍有防护价值。

### 8.2 自动化测试建议

1. **librle 单元测试**：构造 6B FPDU（label 3B + END PPDU 3B，1B 载荷）直接调用 rle_decapsulate，断言完整重组出原始 1B 载荷 SDU、无错误返回；同时保留欠 6B 的非法帧用例断言仍被拒绝（防护不回退）。
2. **端到端回归测试**：`500 Kbps × size=1447 × 60s` 断言零 RLE 错误、iperf 丢失 0%（即本轮 r1 场景作为永久回归用例）；配套 `1M/2M 爬坡窗口`（前 10s）与 `5M` 全速用例。
3. **残差相位参数化用例**（可选，进阶）：在仿真器内直接注入不同 SDU 尺寸序列，覆盖 residue ∈ {0,1,2,128} 边界，防止未来分片参数变化重新引入边界态。

---

## 九、数据归档与可复现性

### 9.1 证据文件

| 路径 | 内容 |
|---|---|
| `.temp/rle-inv/rounds/*.json` | 9 轮统一证据（含时间窗、iperf、探针、RLE 错误分类计数、not_enough_ts） |
| `.temp/rle-inv/evidence-pre-restart/` | 重启前幸存日志（gw6.log 含 T6/T7/判别窗口 18,321 条 ERROR；各实体 log/CSV） |
| `.temp/rle-inv/collect.py` | 采集脚本（可复用） |
| `.temp/rle-inv/backup/st2-infrastructure-pre-debug.xml` | debug 插桩前配置（已用于恢复） |
| `.temp/rle-inv/backup/st2-infrastructure-post-debug.xml` | debug 版配置归档 |
| `test-platform/archive/tasks/` | 平台任务归档 |

### 9.2 任务 ID 索引

| 轮次 | 任务 ID |
|---|---|
| r1 500K | `T20261028-210348-web` |
| r2 500K 复跑 | `T20261028-210941-web` |
| r3 1M | `T20261028-211151-web` |
| r4 2M | `T20261028-211515-web` |
| r5 5M | `T20261028-211740-web` |
| s1 500K×100B | `T20261028-211945-web` |
| s2 500K×400B | `T20261028-212151-web` |
| s3 500K×800B | `T20261028-212413-web` |
| diag 500K debug | `T20261028-212953-web` |
| T7 原始发现 | `T20261027-235740-web` |
| 判别实验 | `T20261028-001558-web` |

### 9.3 数据保存状态声明（如实）

- ST-2 debug 插桩轮的原始 debug 日志行（残差相位链、6B FPDU 构建时间戳）因环境恢复重启 ST-2 未及归档，**观测结论（相位链 76→25→103→52→1、306↔294 因果匹配、延迟 0.253~0.261s）为日志存在时的会话内直接分析结果**；GW 侧 294 个 not_enough_ts 完整保留于 diag JSON。复现方法已固化（ST-2 开 debug + 500K×1447B 业务），如需复核可随时重新插桩观测。
- 环境终态：ST-2 日志配置已恢复 warning（md5 与备份一致）并重启验证；四实体在线。

---

## 附录 A：v4/v5 diff 终审方法说明

以 `.temp/backup/pre-v5/` 快照为基准，对 ST 发送路径与 TTP 序列化链全部涉改文件逐一 `diff -u` 复核：Ttp.h/.cpp（结构体追加字段 + 序列化对称性确认）、DamaCtrlRcs2.h/.cpp、DamaCtrl.h/.cpp、DamaAgentRcs2.cpp（此前已审计）、SpotDownward.cpp、TerminalContextDamaRcs.h/.cpp、OpenSandModelConf.cpp（零差异）、ReturnSchedulingRcs2.cpp（快照中无此文件 = v5 未改动）、RLE 插件与 librle（零改动）。TTP 消息为 GW→ST 前向控制消息（分配计划），序列化（GW 侧按 `sizeof(emu_tp_t)` 打包）与解析（ST 侧 `getTp` 按同一结构体步进）双端同头文件编译，布局对称；carrier_id 为 uint8 追加于 packed 结构体尾部，无字节序问题。

## 附录 B：关键源码位置速查

| 层 | 文件:行 | 说明 |
|---|---|---|
| **修复点** | `opensand-plugins/encapsulation/rle/src/Rle.cpp:239-241` | decapNextPacket NotEnough 前置检查 |
| GW 接收 | `opensand-core/src/dvb/core/DvbRcsStd.cpp:68` | onRcvFrame → decapAllPackets |
| GW 解封装 | `Rle.cpp:662` decapAllPackets | 整帧载荷作 FPDU 流 |
| ST 分片 | `librle/src/fragmentation.c:64` | rle_fragment |
| PPDU 头 | `librle/src/header.c:459` | push_ppdu_hdr 最小 3B |
| 重组级联 | `librle/src/deencap.c:60` | 错误强制 free_context |
| 重组报错 | `librle/src/reassembly.c:297/440/528/606`、`trailer.c:160` | invalid Start/Cont/End、seqnum |
| ST 帧填充 | `opensand-core/src/dvb/dama/ReturnSchedulingRcs2.cpp` | v5 零改动 |
| ST 队列映射 | `opensand-core/src/dvb/dama/DamaAgentRcs2.cpp:469` | frag_id=qos（[4]=BE） |

---

*报告完。修复决策（方案 A / 方案 B / 暂不修复）与可选补充实验（1M 稳态残差分析、v4/v5 受控 A/B）待用户指示。*

> AI生成
