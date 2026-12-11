# 04 GW 与 DAMA 接入设计（含特权代理 v1.4.0）

> 依据 doc 01 §4（引擎动态性证据）与 doc 03（关联编辑）。目标：新终端获得与 ST-1/ST-2 **完全等同**的 DAMA/MF-TDMA 能力，**不改引擎**。

---

## 1. 接入机制与生效矩阵（引擎证据见 doc 01 §4.1/§4.2）

| 配置面 | 写入位置 | 何时生效 | 不重启的后果 |
|---|---|---|---|
| GW SARP 表（IP 路由） | gw/infrastructure_updated.xml terminals | **重启 GW** | GW 无法路由 ST-3 业务包（SarpTable 查无）→ IP 业务不可用 |
| GW spot st_ids / SAT 同构 | gw+sat infrastructure terminals | 重启 GW/SAT | spot 拓扑缺 ST-3 |
| terminal_affectation（DAMA 组） | 四实体 topology st_assignment 条目 | 重启 GW/SAT | default_category(Standard) 兜底——组归属退化为默认 |
| init 期探针预注册 | 同上 | 重启 GW | logon 兜底注册路径补上（2026-10-23 fix），**功能等价**但列序与 ST-1/2 有差异 |
| FMT/DAMA 上下文/TTP | 运行时（logon 驱动） | 即时 | —（引擎天然动态） |

**结论**：标准流程 = 完整配置 + **重启 SAT→GW**（顺序依据引擎依赖：GW 需 SAT 运行；ST 需两者）。既有 ST-1/ST-2 无需重启即继续运行，但其会话在 GW 重启期间中断、之后需各自重启进程重新 logon（预览如实列出——重启 GW 影响全 spot，这是物理事实）。向导预览（步 2）必须显示此影响面与顺序，缺一不可。

## 2. 特权代理 v1.4.0（源 `test-platform/collector/agent.sh`）

### 2.1 新增白名单动作

```
add-st-netns <st_id>    # 单建一个 ST 的网络资源（不动任何既有 netns/桥）
del-st-netns <st_id>    # 单删一个 ST 的网络资源（仅限确证属于该 ST 的资源）
```

### 2.2 参数校验（代理内，先于一切执行）

- `st_id`：`^[0-9]+$` ∧ 1≤id≤254 ∧ id∉{0,6} 之外还需 **目录 `ethernet2/st<id>` 存在**（add：待启动前提；del：防误删不存在实体）
- add：netns `st<id>` **必须不存在**（存在→error"已存在"，不幂等跳过——防误用于 init-netns 场景）；桥 opensand_dev/opensand_emu 必须存在（否则 error"先 init-netns"——桥是全局共享的）
- del：netns `st<id>` 必须存在；**该 netns 内不得有 opensand 进程**（`ip netns pids` 逐一核对命令行含 `opensand -v`→error"先 stop"，杜绝删除运行中实体资源）

### 2.3 add-st-netns 执行序列（数组参数，零拼接，与 opensand-network 同规则）

```
ip netns add stN ; ip -n stN link set lo up
ip link add dev_stN type veth peer name dev_lo_stN
ip link set dev_stN netns stN ; ip -n stN addr add 192.168.100.{N+1}/24 dev dev_stN
ip link set dev_lo_stN master opensand_dev ; ip link set dev_lo_stN up ; ip -n stN link set dev_stN up
（emu 同构：emu_stN/emu_lo_stN → 192.168.18.{N+1}/24 → opensand_emu）
ip -n stN tuntap add mode tap opensand_tap
ip -n stN link set opensand_tap address 00:00:00:00:00:{N+1:02X}
ip -n stN addr add 192.168.63.{N}/24 dev opensand_tap ; ip -n stN link set opensand_tap up
ip -n stN route replace 192.168.240.0/24 via 192.168.100.100
```
每步失败→**自动回滚已建资源**（按已执行清单逆序 del）→JSON error；成功→校验（netns 存在+dev/emu/tap 接口与地址齐备）→ok。审计日志与既有动作同款。

### 2.4 del-st-netns 执行序列

```
ip netns del stN                 # netns 内 veth/tap 随之消失
ip link del dev_lo_stN || true    # 根侧对端清理（netns del 后可能残留）
ip link del emu_lo_stN || true
```
成功校验：netns 不存在 ∧ 根侧无 `dev_lo_stN`/`emu_lo_stN` 接口。**不动 ip_forward/桥/其他 netns**。

### 2.5 安装与授权

源改后需 `sudo install -o root -g root -m 0755 collector/agent.sh /usr/local/sbin/opensand-platform-agent`（NOPASSWD 条目不变——授权按路径不变路径）。**该安装属生产变更，列入阶段 B 批准清单**；平台对旧版本代理（<1.4.0）的探测：`selfcheck` 返回 version，后端对 add/del 动作给出"代理版本过低"如实错误。

## 3. DAMA / MF-TDMA 接入验证点（平台侧落地）

| 检查（doc 01 §4.3 十项） | 平台验证方式 |
|---|---|
| DAMA 上下文（1） | logon 后 `st{n}_allocation.cra_allocation` 序列出现（v2_api 在线判据沿用） |
| 逐终端探针（2） | monitor T1 全列登记自动覆盖 stN CSV；GW 侧 stN_allocation.* 列登记动态生成 |
| 受理链（3） | `rbdc_requested_capacity`（GW）vs ST `request.rbdc` 对拍 |
| TTP（4） | ST `ttp.received`/`ttp.assignment_kb` >0；`allocation.total` ≥ CRA |
| 类别/载波组（5） | 生成期校验（doc 03 §5.5）；运行后 `stN_carrier_group` 序列存在 |
| MF-TDMA v6（6） | 多载波会话下 `ttp_slot_start/count/sym_*` 出现；单载波会话如实缺失（现行口径，不虚构） |
| 容量池（7） | DAMA 面板容量 available/remaining 对三终端自然分摊（不加硬编码） |
| ST agent（8） | profile 模板即 DAMA_RBDC ×5 FIFO |
| CSV/日志命名（9） | stN_0.csv/stN.log 自动（引擎），平台字典动态化 |
| logon 载波（10） | topology 继承，无操作 |

**LoadAwareCarrier 交互**：联合感知策略（若用户已批准部署）按 terminals map 轮询分配，ST-3 logon 后自动纳入（size()%groups.size() 轮询点）——**无需任何改动**；E 区负载面板的实体集合动态化后自动含 ST-3。

## 4. 删除流程的 GW 侧清理（G6 落地）

1. agent `stop st N`（TERM，复核退出）
2. agent `del-st-netns N`
3. 撤销 XML 条目（doc 03 §5 撤销，归档）
4. **GW/SAT 重启选项**：默认预览标注——"不重启：GW 侧 ST-N 的 DAMA 上下文与 CRA 容量占用保留至 GW 重启；重启 SAT→GW 后彻底释放"。重启在生产批准窗口执行（与新增共用清单模式）
5. 历史：stN/ 目录归档移入 `archive/terminals/`；CSV/日志/任务记录**原样保留**（终端管理页按 tombstone 提供历史视图入口）
6. 注册表 tombstone；恢复计划不含已删终端（doc 02 §8）

## 5. 阶段 B 生产操作清单模板（停止待批输出）

```
新增 ST-3：
  1. [平台自动] 创建 ethernet2/st3/（4 文件，不动任何人）
  2. [平台自动] 归档并编辑 gw/sat/infrastructure_updated.xml + 四实体 topology_updated.xml
  3. [需 sudo install] 特权代理 v1.4.0（新增 add/del-st-netns 动作）
  4. [平台自动] agent add-st-netns 3
  5. [批准窗口] 停 ST-1 ST-2 → 重启 SAT → 重启 GW → 重启 ST-1 ST-2 → launch st 3
  6. [平台自动] 验证：logon/探针/业务/DAMA 十项 → 注册表 commit
回滚（任一步失败）：archive 拷回 + del-st-netns 3 + 删 st3 目录（agent v1.4.0 前 1-4 步均可独立回滚，第 5 步重启后恢复原 XML 再重启即回原拓扑）
```

> AI生成
