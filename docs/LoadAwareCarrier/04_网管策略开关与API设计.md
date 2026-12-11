# 04 · 网管策略开关与 API 设计
> 轮次：LoadAwareCarrier ｜日期：2026-11-08 ｜前置：02 §2.3-2.4 ｜实现：v2_api.py / params.py / v2.js E 区

## 一、三层数据模型（任务书"三态区分"落地）

页面禁止三层互相冒充，全部真实来源：

| 层 | 含义 | 数据来源 | 变更方式 |
|---|---|---|---|
| `configured` | 载波选择算法配置（调度层意图） | GW `profile.xml` `<network>` 块真实解析（6+2 参数，缺失=未配置） | E 区表单 / 参数控制台（validate→confirm→write） |
| `session` | 多物理载波会话事实（基础设施层） | GW `topology_updated.xml`：return_multicarrier_mode / dynamic_carrier_selection / static_carrier_binding / DAMA 载波数 | 拓扑重生成+实体重启（本页只读呈现） |
| `engine` | 当前真实生效状态（运行层） | GW 探针 CSV 列检测：`spot_6.gw.carrier_selection.strategy` / `…joint_mode_status` 末值 | 引擎安装+GW 重启后自动出现（本轮未装 → 如实"未上报"） |

### 1.1 五态推导（GET `/api/v2/dama/carrier-strategy` → `state`）

| 配置 | 引擎探针 | joint_mode_status | state | 徽标 |
|---|---|---|---|---|
| legacy_modcod（或缺省） | 任意 | — | **未启用** | 灰 badge-mute |
| joint_link_load | 无探针列 | — | **待生效**（配置已持久化；运行中引擎不含 LA 代码，安装并重启 GW 后生效） | 黄 badge-warn |
| joint_link_load | 有 | 0 | **运行中**（位序双射校验通过，两级生效） | 绿 badge-ok |
| joint_link_load | 有 | 1 | **降级运行**（位序校验失败回退 Legacy，明细见 GW ERROR 日志） | 黄 badge-warn |
| joint_link_load | 有 | 2/3/4/5/6/-2 | **不可用**（对应原因码，见 §1.2） | 红 badge-err |

### 1.2 joint_mode_status 码表（引擎探针 ↔ 页面呈现一一对应）

| 码 | 页面状态 | 原因 | 引擎决策点 |
|---|---|---|---|
| -2 | 不可用 | 策略对象构造失败（OOM，上调评估停用） | ensureStrategyReady catch |
| -1 | 未启用 | Legacy 策略（联合不适用，占位值） | 探针初始 put(-1) |
| 0 | 运行中 | 位序双射校验通过 | ensureJointMapping 尾部 |
| 1 | 降级运行 | V3 数量/ID 位序、V4 fmt 集合、V5 容量任一失败（明细在 ERROR 日志一次列出） | V3/V4/V5 |
| 2 | 不可用 | 非多载波会话（V1） | isReturnMulticarrierMode/phy 空 |
| 3 | 不可用 | 物理载波数 <2（V2，无均衡空间） | phy_carriers.size() |
| 4 | 不可用 | 负载数据不可用（V6，预留——phy 记账随对象常驻，结构性满足） | — |
| 5 | 不可用 | 与显式 static_carrier_binding 冲突（默认拒绝） | 前置门 |
| 6 | 不可用 | 需 topology dynamic_carrier_selection=true（组切换必须物理执行） | 前置门 |

## 二、API 规格

### 2.1 GET `/api/v2/dama/carrier-strategy?minutes=N`（只读，新增）
```jsonc
{
  "configured": { "file": "…/ethernet2/gw/profile.xml", "present": true,
    "params": { "carrier_selection_strategy": null, "load_balance_threshold": null, …,
                "carrier_switch_confirm_sf": "10", "carrier_switch_min_dwell_sf": "38" } },
  "session": { "return_multicarrier_mode": null, "dynamic_carrier_selection": null,
               "static_carrier_binding": null, "dama_carriers": 2 },
  "engine": { "available": false, "strategy": null, "joint_status": null,
              "reason": "CSV 无 carrier_selection 探针列——运行中引擎不含 LoadAwareCarrier 代码…", "csv": "…gw6_0.csv" },
  "state": { "configured_strategy": "legacy_modcod", "state": "未启用", "reason": "…" },
  "load": {
    "available": true,
    "basis": "GW TTP 时隙计划符号记账（v6 探针 ttp_sym_count）按 allocated_phy 聚合；组池容量=组容量探针。全部为引擎符号记账，无 Kbps 折算。",
    "per_phy": [ { "phy_id": 0, "allocated_sym": …, "terminals": ["ST-1"] } ],   // 单载波会话为空（真实缺失）
    "groups": [ { "group_id": 0, "capacity_sym": 44167, "allocated_sym": null,
                  "utilization": null, "terminals": [] }, … ],
    "recent_switches": [ { "ts": "…", "terminal": "ST-1", "from_group": 0, "to_group": 1,
                           "reason_code": 5, "reason": "上调切换已确认" } ],
    "strategy_internal": { "available": false, "fields": ["projected_util…"], "reason": "…引擎未安装新库…" },
    "notes": [ "…缺失不当 0（红线）", "…当前会话为单载波：phy 记账探针未上报，组池容量仍有效…" ]
  },
  "notes": [ "三态数据分层呈现…禁止互相冒充", "写配置走既有 /api/params/*（confirm 门控+自动备份）；本端点只读", "策略为调度层参数：需安装引擎并重启 GW 才实际生效" ]
}
```
- 引擎探针检测：CSV 表头列名匹配（注册名规范化，03 §4.1）；尾读 64KB 取末值（5s 轮询防全量扫描）。
- **负载口径红线**：仅符号记账（v6 ttp_sym_count/allocated_phy/组容量探针），`strategy_internal`（预测负载/候选）在引擎未装时如实标注不可用；终端任一维度缺失不计入聚合（缺失不当 0）。
- `ET2_BASE` 支持 `OPENSAND_ET2` 环境变量覆盖（与 params.py 同源）——平台测试可整链沙盒化。

### 2.2 写入链（复用既有端点，**无旁路写入**）
| 步骤 | 端点 | 门控 |
|---|---|---|
| 1 预览校验 | `POST /api/params/validate` `{entity:"gw", changes}` | 语法/类型/范围硬校验 + **联合生效预检**（§2.3） |
| 2 确认写入 | `POST /api/params/write` `{entity:"gw", changes, confirm:true}` | confirm 二次确认 + 自动备份 + 原子写 + 回读验证 |
| 3 回滚 | `POST /api/params/restore` | 备份恢复（07 §回滚） |

新参数写入位置 = `profile.xml` `<network>` 块（与 v5 carrier_switch_* 同区，02 §2.1 更正版）；缺失元素自动创建（`_apply` 支持既有父节点下建叶）。

### 2.3 联合生效预检（validate 阶段，仅警告不阻止）
镜像引擎 V1-V6/前置门（写入时提前告知；最终由引擎裁决并经 status 探针呈现）：
- `return_multicarrier_mode ≠ true` → 警示 V1 拒绝（status=2）；
- 多载波但 `dynamic_carrier_selection ≠ true` → 警示 status=6；
- 显式 `static_carrier_binding` → 警示 status=5（建议移除绑定表或保持 Legacy）；
- `load_confirm_sf=0` → 提示第二级负载迁移关闭（合法配置）；
- 固定提示：需安装 LA 引擎并重启 GW 生效（网管不自动安装/重启）。

## 三、前端 E 区（DAMA 页，v2.js + v2.css）

### 3.1 布局（A-E 五区；E 区两卡并排）
```
E · 载波选择策略（LoadAwareCarrier）
├─ [策略配置与生效状态]  状态徽标（五态）于卡头
│   ├ 状态行：生效状态徽标 · 配置策略 · 会话模式 · 引擎探针（四格）
│   ├ 原因行（state.reason 全文）
│   ├ 策略单选：legacy_modcod（缺省·v5 等价）/ joint_link_load（两级联合感知）
│   ├ 负载参数 ×5：threshold / confirm_sf / dwell_sf / window / max_proj（缺省占位）
│   ├ [校验并预览] [重置]（+固定提示：需安装引擎并重启生效）
│   └ 预览区：写入 diff 表 + 联合切换警示横幅 + 错误/警告列表 + [确认写入][取消]
└─ [物理载波负载监控]
    ├ 组池表：容量 / 已分配符号 / 利用率 / 终端归属（缺失=未采集，不当 0）
    ├ 物理载波表（有 phy 记账时）：已分配符号 / 终端
    ├ 近期组切换事件表（时间/终端/组切换/原因-桶末近似）
    └ 口径注脚：basis + notes + strategy_internal 不可用原因
```

### 3.2 交互契约
1. **二次确认**：校验并预览（第一次：呈现真实 diff+校验结果）→ 确认写入（第二次：confirm 门控）；切向 joint_link_load 时预览区追加警示横幅（影响调度行为 + 引擎校验门 + 回退不静默语义）。
2. **轮询防清空**：任一输入变更置 `laState.editing`；5s 轮询期间表单不重建，仅更新状态行/徽标/负载卡；写入完成后自动刷新。
3. **最小 diff**：`changes` 仅含与基线（配置值 ?? 引擎缺省）不同的字段——只切策略时其余参数保持未配置（引擎缺省语义）。
4. **切回 Legacy**：同流程双向支持；切回不清除负载参数（便于再启用），写入值与引擎读取值一致。
5. **待重启生效**：写入成功 toast + 状态行即显"待生效"（探针缺失判定），提示安装引擎并重启 GW。

### 3.3 状态徽标映射
未启用=badge-mute（灰）/ 待生效=badge-warn（黄）/ 运行中=badge-ok（绿）/ 降级运行=badge-warn（黄）/ 不可用=badge-err（红）——与全局徽标体系一致。

## 四、参数控制台联动（既有页面增强，零新代码）

`params.py _defs_for("gw")` 新增 6 个可编辑参数定义（含 evidence/verify/soft 范围/枚举），参数控制台 GW 表单**自动**出现该组参数，共享同一 validate→confirm→write→backup 链。E 区与参数控制台写同一文件同一区块，互为入口、无冲突。

## 五、红线遵守（平台侧）
- 本端点**只读**；无任何绕过 confirm 的写入路径。
- 生产 XML 写入本轮未执行（浏览器联调仅到 validate 预览；写入链在沙盒全链验证，05 §四）。
- Kbps 数据（rbdc_requested_kbps）仅按"CR 申请速率"原样展示，不参与负载率计算；负载率唯一口径 = 符号记账。
- 页面无自动启停实体、无自动测试、无 localStorage 伪装（配置状态全部来自后端真实读取）。

> AI生成
