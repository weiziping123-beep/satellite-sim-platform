# RLE 6 字节边界验证与最小修复决策报告

**验证对象**：`opensand-plugins/encapsulation/rle/src/Rle.cpp:239-241` 解封装前置边界检查对 6 字节最小 FPDU 的拒收行为
**验证性质**：测试先行、独立测试分支（直接链接 `librle/build/librle.so`，**未修改任何生产代码、未安装、未重启生产实体**）
**验证日期**：2026-10-28
**结论摘要**：6 字节 FPDU 是 **librle 收发两端一致、结构合法、可完整重组数据** 的最小合法帧（seqnum 保护模式下 END 片段仅携带 1B trailer，SDU 数据全部位于前置片段）。`:239` 检查的边界条件 `<=` 误杀了恰好 6B 的合法帧。**方案 A 成立且充分**：将 `<=` 改为 `<`，只放行 6B 合法边界、5B 及以下仍拒绝（截断防护不回退）；连续流复现中修复后 **150/150 SDU 零丢失零错误**。发送端 librle 无缺陷（1..800 全尺寸扫描零完整性失败），**方案 B 失去必要性**，不建议采用。

---

## 一、任务与验证方法

### 1.1 任务要求（用户指定七项）

1. 明确 `:239` 长度检查的完整条件、变量含义、调用上下文、触发时实际值
2. 依据 librle 实现与 RLE 规范确认 6B 边界载荷结构的合法性
3. 独立测试分支最小边界测试：有效长度边界、短一字节、恰好 6B、长一字节；覆盖发送端封装与接收端解封装；**必须验证数据完整性**
4. 方案 A / 方案 B 的标准符合性、发送路径影响、掩盖截断风险、回归测试对比
5. 若 6B 合法 → 优先方案 A 最小修复，只放宽合法边界
6. 若 6B 不合法 → 不得用方案 A 掩盖错误，追查发送端
7. 自动化回归测试：低速率、正常速率、不同数据报大小、分片重组、截断拒绝；复现 500 Kbps 与 5 Mbps 差异

**红线**：本轮只提交测试、源码证据、方案比较与建议补丁；不安装、不重启生产实体、不修改运行代码。

### 1.2 验证环境

独立测试目录 `/home/zpwei/opensand/.temp/rle-boundary/`，五个测试程序全部直接链接生产同源 `librle/build/librle.so`（版本 2.0.0），调用 librle **公共 API**（`rle_encapsulate` / `rle_fragment` / `rle_pack` / `rle_decapsulate`），保真复现 OpenSAND 真实调用链：

```
ST 发送侧（ReturnSchedulingRcs2::schedulePacket → Rle::encapNextPacket）:
  rle_encapsulate(tx, &sdu, frag_id=4)          ← 每个新 SDU 一次
  label_size = (帧内第一个包) ? 3 : 0            ← Rle.cpp:556
  rle_fragment(tx, 4, 帧剩余空间-label, ...)      ← 每帧一片
  rle_pack(ppdu, size, label, label_size, ...)   ← 产出 FPDU 片段拼入 DvbRcsFrame

GW 接收侧（DvbRcsStd::onRcvFrame → Rle::decapAllPackets → decapNextPacket）:
  帧载荷（label + PPDU×N + padding）作为单一 FPDU
  → :239 插件层前置检查 → rle_decapsulate(rx, fpdu, len, sdus, ...)
```

帧容量 134B、3B payload label（src/dst/qos）、`alpdu_protection = Sequence Number`（GW/ST1/ST2 配置实测值，trailer 1B）均与生产一致。

---

## 二、验收①：`:239` 检查的完整剖析

### 2.1 检查原文与语义

```cpp
// Rle.cpp:49-51 常量
constexpr std::size_t LABEL_SIZE        = 3;  // bytes（payload label：src_tal/dst_tal/qos）
constexpr std::size_t ALPDU_HEADER_SIZE = 3;  // bytes
// Rle.cpp:239-244（decapNextPacket 内，紧随函数入口）
if (packet->getPayloadLength() <= LABEL_SIZE + ALPDU_HEADER_SIZE)   // 即 len <= 6
{
    LOG(this->log, LEVEL_ERROR, "Not enough payload in %s packet\n", ...);
    goto error;   // 整帧丢弃，不进入 librle
}
```

| 变量 | 含义 | 实测/推导值 |
|---|---|---|
| `packet` | 由 `decapAllPackets`（:662）以**整帧载荷**构建的 NetPacket | — |
| `getPayloadLength()` | **FPDU 总长（含 3B label）**，即 GW 收到的 DvbRcsFrame 实际载荷长度 | 故障帧 = **6** |
| `LABEL_SIZE` | payload label 尺寸（OpenSAND 自定义 src/dst/qos 三元组） | 3 |
| `ALPDU_HEADER_SIZE` | 命名上指 ALPDU 头，**在此处实际被用作"最小 PPDU 尺寸"的代理值** | 3 |

### 2.2 调用上下文

`DvbRcsStd.cpp:68 onRcvFrame` → `decapAllPackets(dvb_rcs_frame)` → `build(整帧载荷, 载荷长度)` → `decapNextPacket`。ST 侧 debug 日志实证（上轮调查）：残差 1 时 `queue size=1 → PPDU len=3 → FPDU len=6 → DVB frame used 6 bytes`，该帧作为超帧预算尾部独立成帧发出，GW 收到后 `getPayloadLength()=6`。

### 2.3 触发时的声明长度与可用载荷

- **声明长度**（`getPayloadLength()`）：**6 字节**
- **结构**：label 3B + PPDU 3B（2B 头 + 1B 载荷）
- **label 后可用载荷**：3 字节 = **一个完整合法的 END PPDU**（见第三节），并非"不足"

### 2.4 边界条件的数值错误

真实的最小合法 FPDU（seqnum 模式）：

```
label(3) + PPDU头(2) + 最小载荷(1) = 6 字节
```

最小载荷 1B 出现于：END 片段仅携带 1B seqnum trailer（SDU 数据全部在前置 START/CONT 片段）。作者使用 `<=`（≤6）把恰好 6B 的合法最小帧一并拒绝；正确边界应为 `<`（<6），即拒绝 5B 及以下。数值巧合的是：`ALPDU_HEADER_SIZE=3` 恰好等于"2B PPDU 头 + 1B 最小载荷"，故阈值 6 数值正确、比较符错误。（另注：该常量命名有误导——librle 实际 ALPDU 头为 2B（未压缩 ptype）或 3B（压缩回退），与 librle `push_uncomp_alpdu_hdr` 的 2B 实现不完全对应，但此命名问题不影响修复本身。）

---

## 三、验收②：6B 边界结构的合法性判定

### 3.1 字节级结构（实测实物 `first_6b_frame.bin`）

```
02 01 04 | 40 0c | 00
│  │  │  │  │     └─ seqnum trailer（1B，ALPDU 保护字段）
│  │  │  │  └────── PPDU 头字节2：与字节1共同编码 11-bit 长度字段
│  │  │  └───────── PPDU 头字节1：end_ind=1, start_ind=0, frag_id=4
│  │  └──────────── qos=4（BE，与 frag_id=qos 映射一致）
│  └─────────────── dst_tal_id=1（GW）
└────────────────── src_tal_id=2（ST-2）
```

PPDU 头解码（`rle_ppdu_hdr_cont_end_t` 小端位域，header.h:128-143）：`0x0c40` → `end_ind(bit6)=1`（END 类型）、`start_ind(bit7)=0`、`frag_id(bits8-10)=4` ✓、长度字段 `((0x40&0x3F)<<5)|((0x0c40>>11)&0x1F) = 1`（载荷 1B）✓。**每个字节均有规范语义，无歧义空间。**

### 3.2 规范符合性（ETSI EN 301 545-2）

librle 公共头（rle.h:602 解封装文档）明确引用规范：*"The payload label is extracted ... depending on the size given by the caller. This size is known by the type of FPDU awaited and the predefined size given by **ETSI EN 301 545-2 V1.2.1, tab. 7-10 p. 119**"*——3B payload label 为规范预定义尺寸。PPDU 结构（CONT/END 共用 2B 头：start/end 指示位 + 3bit frag_id + 11bit 长度）与 ALPDU trailer（seqnum 1B / CRC32 4B，trailer.h:33-38）均符合该规范族定义。

**END PPDU 载荷为 1B 的合法性论证**：
1. 11-bit 长度字段取值域 0~2047，载荷 1B 在编码域内；
2. 分片语义上，ALPDU = ALPDU 头 + SDU + trailer，SDU 数据可全部位于 START/CONT 片段，END 片段可仅含 trailer——发送侧 `push_ppdu_hdr` 的 END 条件 `remain_alpdu_len ≤ max_alpdu_frag_len`（header.c:523）在残差恰为 1 时产出此结构，**注释明确说明 `remain_alpdu_len` 含 trailer 长度**，即发送侧有意且确定地产生该结构；
3. 接收侧 `reassembly_end_ppdu`（reassembly.c:492）对 seqnum 模式：`alpdu_frag_len(1) ≥ rle_trailer_len(1)` ✓ → `sdu_frag_len = 0` → 重组长度校验通过 → `check_alpdu_trailer` 校验 seqnum 连续性 → 完整重组。**收发两端逻辑自洽**；
4. **截断数据判定**：6B 帧的 PPDU 长度字段自洽（声明 1B、实际 1B），不是截断产物。真实截断帧的特征是长度字段声明值超过帧剩余空间（librle 报 "Invalid fragment size, fragment length too big for FPDU" 并拒绝，实测验证见 §四）。

### 3.3 判定结论

**6 字节输入属于合法 RLE 结构**——按用户指示第 5 条，优先考虑方案 A 的最小修复；第 6 条（6B 不合法分支）不适用。

---

## 四、验收③：边界测试结果（独立测试分支）

### 4.1 测试程序与场景

| 程序 | 内容 |
|---|---|
| `test_boundary.c` | Part A 核心判定 / Part B 边界矩阵 / Part C 连续流 / Part E 尺寸扫描 |
| `budget_scan.c` | 预算参数扫描（500Kbps 现象复现 + 修复前后对照） |
| `debug_ppdu.c` / `scan_6b.c` / `dbg2.c` | 过程诊断工具（PPDU 级追踪） |
| `first_6b_frame.bin` | 6B 帧实物（6 字节） |
| `results_test_boundary.txt` / `results_budget_scan.txt` | 全量输出归档 |

### 4.2 Part A：核心判定（SDU=254B，扫描确认的最小 6B 产生尺寸）

发送端（真实调用序列）产出帧序列 `[134, 134, 6]`，尾帧即 6B 边界帧。三种模式对照：

| 模式 | 结果 |
|---|---|
| mode0：无插件检查（纯 librle） | decap_err=0，SDU=1，**逐字节完整重组** → 6B 帧合法 |
| mode1：现行生产（`<=6` 拒绝） | rejected=1，SDU=0 → **丢包复现**（整帧丢弃） |
| mode2：修复后（`<6`） | rejected=0，decap_err=0，SDU=1，**逐字节完整** → 修复充分 |

### 4.3 Part B：边界矩阵（基于真实 6B 帧构造，含前置 START/CONT 上下文重放）

| 输入 | librle 行为 | 判定 |
|---|---|---|
| **5B（短一字节：截去尾 trailer）** | status=RLE_DECAP_ERR，拒绝 | librle 自身防护有效，**不完整载荷仍被拒** |
| **6B（恰好：完整 END PPDU）** | status=OK，SDU 完整重组，逐字节一致 | 合法边界，修复后正确放行 |
| **7B（长一字节：+1 padding）** | status=OK，SDU 完整重组 | padding 处理正常 |
| 134B 合法帧截断至 133B / 100B / 8B | 全部 status=ERR 拒绝 | **截断防护完好，修复不掩盖截断错误** |

### 4.4 Part E：SDU 尺寸扫描（1..800 全尺寸）

- **零完整性失败**（800 个尺寸逐一发送→接收→memcmp 全部通过）→ **发送端 librle 无缺陷**
- 6B 尾帧出现于 **S ≡ 125 (mod 129) 且 S ≥ 254**（254/383/512/641/770）：ALPDU 总长 2+S+1 恰好在满 129B 片分片后剩余 1B trailer

### 4.5 Part C + budget_scan：500Kbps 连续流复现与修复对照

连续流模型（600 报 × 1490B、帧 134B、供给 1.113 报/超帧）在固定预算下帧长直方图与真实观测模式一致（大量 134 满帧 + 部分帧）。**预算参数扫描**发现 **1883~2016 B/超帧区间**（恰覆盖真实分配：RBDC 中位 446K + CRA 122K = 568Kbps ≈ 1883B/sf）周期性产生独立 6B 帧。取该区间做 150 报对照（复现真实机制链）：

| 模式 | 6B 帧数 | 被拒 | SDU 完整 | 重组错误 |
|---|---|---|---|---|
| 现行（`<=6`） | 14 | 14 | **12/150**（级联崩塌） | **182**（invalid Start / invalid Cont，**与真实 GW 日志错误签名一致**） |
| 修复后（`<6`） | 14 | 0 | **150/150** | **0** |

现行检查下 6B 帧被拒 → END 丢失 → 重组上下文悬空 → 后续报级联失败——**上轮调查的级联机制在模型中 1:1 复现**；修复后零丢失零错误。（模型丢失率 92% 高于真实 35%，因简化供给模型的 6B 出现密度高于真实 RBDC 波动下的密度；方向与机制完全一致。）

**CRC 模式对照**：同序列 CRC 配置（trailer 4B）**零 6B 帧**（最小 END 载荷 4B → FPDU ≥ 9B）→ 6B 现象为 seqnum 模式特有，与配置实测（`alpdu_protection = Sequence Number`）闭环。

### 4.6 上轮报告"未证实假设 2"的修正

上轮走查仅验证到 `deencap.c` 的循环边界（`offset+1 < 6` 成立、PPDU 长度自洽），未深入 `reassembly_end_ppdu`。本轮源码审查一度发现其内部存在 trailer 长度检查（`alpdu_frag_len < rle_trailer_len` 即拒绝），一度怀疑 6B 不合法；**经实测定论**：seqnum 模式 `rle_trailer_len = sizeof(rle_alpdu_seqno_trailer_t) = 1B`（trailer.h:34-38，非 2B），`alpdu_frag_len = 1 ≥ 1` 恰好通过，随后 `sdu_frag_len = 0` 的零字节数据追加与重组长度校验全部通过。**假设 2 由实测证实为成立**。

---

## 五、验收④：方案 A / 方案 B 对比分析

### 5.1 方案 A：精确放宽解封装边界检查（`<=` → `<`）

| 维度 | 评估 |
|---|---|
| 标准符合性 | **完全符合**：6B 是规范定义的最小合法 FPDU（§3.2），放行合法结构正是消除与规范的行为偏差 |
| 发送路径影响 | **零**：不修改任何发送行为、不修改 librle、ST 侧与传输层零改动 |
| 掩盖截断风险 | **无**：5B 及以下（无法构成完整 PPDU）仍被插件层拒绝；真实截断帧（长度字段超限）被 librle 拒绝（§4.3 实测）；CRC 模式不受影响（最小帧 9B） |
| 改动面 | 单文件单处单运算符 + 注释（GW 侧接收路径），无 ABI/结构体变化 |
| 回归需求 | 低：见 §六回归方案，且本轮独立测试已提供直接验证 |
| 已知限制 | 放行后 librle 对该帧的 seqnum 校验仍完整执行（trailer 错误仍会被拒），错误不会静默 |

### 5.2 方案 B：ST 发送端调整残余片段合并（END 载荷保证 ≥2B，把 1B 残差并入前片）

| 维度 | 评估 |
|---|---|
| 标准符合性 | 产生"规避型"分片（避免合法最小帧），**本身不违反规范但不必要**——发送端现有行为完全符合规范（§4.4 全尺寸零失败） |
| 发送路径影响 | **大**：需修改 librle `push_ppdu_hdr` 的 CONT/END 决策（或 OpenSAND 帧填充），**改变所有经分片业务的 PPDU 边界**； librle 为独立通用库（Thales 实现、支持内核态），改动影响面不可控 |
| 掩盖截断风险 | 不掩盖，但**在发送端为接收端的 bug 做规避**，治标：GW 侧 `:239` 的边界错误依然存在，未来任何其他路径产生 6B 帧（如不同 label 尺寸、其他业务组合）仍会触发 |
| 回归需求 | 高：全速率×全尺寸分片行为回归 + GW 兼容性验证 |
| 本轮新证据下的定位 | 上轮提出方案 B 时假设"6B 帧可能是发送端异常产物"；**本轮证明发送端行为合法且无缺陷**，方案 B 的前提不成立 |

### 5.3 决策结论

**方案 A 为唯一推荐**（最小、规范符合、防护不回退、已实测充分）；方案 B 不建议采用。建议补丁见 `.temp/rle-boundary/patch-A-Rle.cpp-241-boundary.patch`（含完整验证依据与风险说明，**未实施**）。

---

## 六、验收⑦：自动化回归测试方案

### 6.1 单元级（librle 直连，可并入 librle/tests/ 或 OpenSAND CI）

基于本轮测试程序固化（源码即测试资产，位于 `.temp/rle-boundary/`）：

1. **6B 边界矩阵**（Part B）：`5B 拒 / 6B 完整重组+逐字节一致 / 7B 完整重组`，断言 librle 状态与 SDU 内容；
2. **截断拒绝**：134B 合法帧截断至 133/100/8B，断言全部 RLE_DECAP_ERR；
3. **SDU 尺寸扫描**（Part E）：S=1..800 逐一断言重组后与原始 memcmp 一致，且 S≡125(mod 129) 且 S≥254 尺寸断言产出 6B 尾帧并被解封装接受——**将"合法 6B"固化为显式契约**；
4. **插件层边界模拟**（Part A mode1/mode2）：同一帧流分别过 `<=6` 与 `<6` 检查，断言前者丢 SDU、后者零丢失——防止边界条件未来回退；
5. **CRC 模式对照**：同序列断言零 6B 帧（防止保护模式与边界判定的耦合回归）。

### 6.2 端到端（生产仿真环境，修复实施后执行）

| 用例 | 参数 | 断言 |
|---|---|---|
| **低速率回归（核心）** | 500Kbps × size=1447 × 60s（即 r1 场景 `T20261028-210348-web`） | GW RLE 错误 **=0**；iperf 丢失 **=0%**（修复前基线：错误 ~12,538、丢失 35%） |
| 正常速率回归 | 5Mbps × 1447 × 60s（r5 场景） | 维持 0 错误 0 丢失（25,898 报） |
| 爬坡窗口回归 | 1M / 2M × 前 10s | 爬坡期错误显著消除（修复前 12/24 个事件） |
| 数据报尺寸网格 | 500K × size ∈ {100, 400, 800, 1447} | 全部 0 错误 0 丢失 |
| 截断防护在线 | 人工注入截断帧（可选） | GW 仍拒绝并计数（防护不回退） |
| 并发回归 | T6 场景（ST-1 5M + ST-2 500K） | 双终端零 RLE 错误 |

判定口径沿用既有规程：统一时间窗、多层计数器互证（iperf 收发差 ↔ GW RLE 错误签名 ↔ ST FIFO 丢弃 ↔ 传输层告警），每轮独立保存任务 ID 与证据。

### 6.3 500K 与 5M 差异机制的解释（复现证据链）

- **5Mbps**：每超帧分配充足，超帧预算边界与报边界错动后 END 残差长期避开 1B 状态（上轮 r5：25,898 报零错误）+ 1M/2M 仅爬坡期短暂进入敏感相位（上轮 r3/r4）
- **500Kbps**：供给 1.113 报/超帧与预算 ~1883B/超帧的拍频使报起始偏移周期性命中 o≡54 (mod 134) 相位 → END 残差 1 → 独立 6B 帧 → `:239` 拒收 → 级联（模型复现 + 真实 r1/r2/diag 三轮 34~36% 丢失互证）
- 数据报大小主导变量（size≤800B 无分片或残差避开、1447B 必分片）：上轮 s1/s2/s3 零错误 vs r1 35% 丢失

---

## 七、证据归档

| 路径 | 内容 |
|---|---|
| `.temp/rle-boundary/test_boundary.c` | 主测试（Part A/B/C/E），`gcc` 编译命令见文件头注释 |
| `.temp/rle-boundary/budget_scan.c` | 预算扫描 + 修复前后对照（500K 复现） |
| `.temp/rle-boundary/results_test_boundary.txt` | 主测试全量输出（OVERALL: PASS） |
| `.temp/rle-boundary/results_budget_scan.txt` | 扫描全量输出（134 个预算值命中，对照数据） |
| `.temp/rle-boundary/first_6b_frame.bin` | 6B 边界帧实物（`02 01 04 40 0c 00`） |
| `.temp/rle-boundary/patch-A-Rle.cpp-241-boundary.patch` | 建议补丁（方案 A，未实施） |
| `.temp/rle-boundary/debug_ppdu.c` / `scan_6b.c` / `dbg2.c` | 过程诊断工具（PPDU 级追踪、尺寸扫描、帧状态打印） |

关键源码证据（生产源码只读引用）：
- `Rle.cpp:49-51`（常量）、`:239-244`（检查）、`:556`（label 仅帧首）、`:526-533/559-580`（发送调用序列）
- `librle/src/header.c:523`（END 条件，remain_alpdu_len 含 trailer）、`:553-577`（START 分支 push_alpdu_trailer 时机）
- `librle/src/trailer.h:34-38`（seqno trailer 1B / CRC 4B）、`trailer.c:90-114`（push_alpdu_trailer）
- `librle/src/reassembly.c:492-660`（END 重组：trailer 长度检查/重组校验/seqnum 校验）
- `librle/src/deencap.c:60-186`（rle_decapsulate：label 处理 + PPDU 循环 + padding）
- `librle/include/rle.h:602`（ETSI EN 301 545-2 V1.2.1 tab. 7-10 p.119 规范引用）
- 实体配置 `ethernet2/{gw,st1,st2}/profile.xml`（`alpdu_protection = Sequence Number`）

## 八、环境与红线声明

- **未修改任何生产代码**（补丁为建议文件，未应用）；**未安装、未重启任何生产实体**；测试全程在 `.temp/rle-boundary/` 独立分支进行
- 生产环境状态：四实体在线（本轮未触碰），ST-2 日志配置保持上轮恢复后的 warning 级
- 测试过程中曾出现两处**测试程序自身 bug**（扫描循环 break 错误、next_sf flush 遗漏解封装），均已定位修复并重跑，最终结果以修复后输出为准——如实记录，避免误将测试工具缺陷当作被测系统缺陷
- 模型保真度声明：连续流模型为简化供给/预算模型（固定预算 vs 真实 RBDC 波动），6B 出现密度与真实存在差异（模型 14/150 报 vs 真实 ~1/5 报），**不影响 6B 合法性判定与修复充分性结论**（由 Part A/B/E 的确定性测试独立支撑）

---

## 九、待用户决策

1. **是否采纳方案 A**（`Rle.cpp:241` 的 `<=` → `<`，补丁已备妥）——若采纳，按规程实施：改动前备份 → 应用补丁 → 全树重编 → ABI 核查 → 安装核验 → §6.2 端到端回归（先 T1 单载波基线，后 500K 核心用例）
2. 回归测试落地方式：单元级并入 librle 测试套件或 OpenSAND CI；端到端用例纳入平台测试序列
3. 可选：将 `ALPDU_HEADER_SIZE` 常量重命名/加注释澄清其在此处的"最小 PPDU 代理"语义（独立小改动，可与方案 A 合并或单独评审）

*报告完。本轮仅提交测试、源码证据、方案比较与建议补丁，未实施任何修复。*

> AI生成
