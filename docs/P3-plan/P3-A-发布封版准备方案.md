# P3-A：发布封版准备方案（待批复）
## 基于阶段 C 报告 15 项 P3 清单 · 2026-11-26 · 只读梳理产出（未改任何生产文件）

- 本轮约束：仅只读检查与方案输出；未修改生产代码/基线/系统文件/归档区；未启停实体/VM。
- 批复方式：B 类逐项选择（如「B1选X2、B2选Y2…」）；A 类整体批准后在工作副本（.p2-branch/root/）执行修复；C 类确认清单与路径。

---

# 一、B 类决策清单（5 项，逐项现状/风险/选项/推荐）

## B1. SAT/GW netns 白名单扩展（D1–D4 四次 BLOCKED 复现）
- **现状**：代理 v1.5.0-p2 白名单 11 动作中 `del-st-netns` 仅限 ST；sat0/gw6 的 netns 及 4 对 veth 宿主端清理必须 root 手工 `ip netns del`（D1/D2/D3/D4 各复现一次；本轮 D4 后由用户手动清理）
- **风险**：不扩展 → 以后每次「干净停机」验收都需人工 root 介入，自动化闭环缺一环；扩展 → 白名单权限面 +1 动作，需严格确权防误删
- **选项**：
  - **X1 不扩展**：维持最小权限；OVA 制作时由 root 安装脚本/预清理脚本一次性处理 netns；文档化手工命令
  - **X2 新增 `del-entity-netns sat|gw`**：复用 del-st-netns 的严格校验模式（目标 netns 存在、其内无 opensand 进程、只删本实体 netns/veth/管理路由，绝不触碰桥与 ip_forward）
  - **X3 批量 teardown all**（sat+gw+st+桥全清）：权限面最大，不推荐
- **默认推荐：X2**。理由：单动作增量最小、与 stop 语义配套、四次实测确有需要；校验沿用现有 del-st-netns 模板（已生产验证）。若您倾向绝对最小权限则选 X1。

## B2. capture_test.py 代理化范围（D2-3 标准归档链 BLOCKED）
- **现状**：capture_test.py 直用 `ip netns exec`（第 174 行起）需 root；本机 sudo 无免密，pkexec 弹窗不稳定 → 标准归档链（meta.json/csv_window/syslogs）未能自动化跑通；核心流量指标已由代理白名单 test-* 动作达成并存证
- **风险**：保持现状 → 每次「标准测试」都需人工终端授权，Web 端测试管理页与 CLI 归档链脱节；直授权 → 新增 NOPASSWD 面
- **选项**：
  - **Y1 保持现状** + 文档化管理员操作（最小改动）
  - **Y2 改造为经代理执行**：capture_test.py 的 netns 执行段改用 `sudo -n opensand-platform-agent test-ping|test-server|test-client|test-stop`（11 动作白名单**已含**、已验证）；归档组装（meta/csv_window/syslogs）留在用户态脚本；**零新增权限面**
  - **Y3 sudoers 直授权 capture_test.py**：新增授权面（安全审查风险高）
- **默认推荐：Y2**。理由：复用既有白名单与已验证执行链（平台测试页本就经代理），改造集中在一个脚本的执行函数层；同时天然满足 B3 自动化。

## B3. `.temp/phaseD-tests.sh` 补跑决策（D2-3 标准归档链缺口）
- **现状**：5 项标准测试（ping×2、TCP×2、UDP）未进归档链；指标已存证于阶段 D 报告 §二
- **选项**：
  - **Z1 现在补跑**：您在 VM 终端执行 `sudo bash /home/zpwei/opensand/.temp/phaseD-tests.sh`（约 90 秒）→ agent 执行 `POST /api/ingest` 入库
  - **Z2 跳过**：证据已完备，不补
  - **Z3 并入 P3-B**：在干净 VM 的 L2 验收中作为首轮业务测试（顺便验证新环境）
- **默认推荐：Z1**（若您不便到终端则 Z3；Z2 亦可接受，因 D2 核心结论不依赖它）。

## B4. `data/test.db`（0 字节僵尸文件）
- **现状**：10-16 创建、0 字节、代码库零引用（自查 grep 确认）
- **风险**：无功能风险；仅清单整洁问题
- **选项**：
  - **W1 保留** + Release Bundle 排除清单带过
  - **W2 归档**：随下次维护窗口 `mv data/test.db /opt/opensand-archive/db/`（符合只移不删原则）
- **默认推荐：W2**（统一归档原则；0 字节零风险）。

## B5. CSV/日志历史留存策略（引擎会话重启覆盖问题）
- **现状**：引擎每次启动重写 `gw6_0.csv` 等会话文件（11-25 的 211MB 历史 CSV 在 D1 引擎重启时被覆盖，属引擎固有行为）；平台侧目前无留存机制，历史监控窗口仅限当前会话
- **风险**：不处理 → 每次场景切换/重启丢失上会话监控数据（对诊断与验收留证不利）；改引擎 → 触碰 C++ 探针行为（红线谨慎）
- **选项**：
  - **V1 保持默认**：每会话重写，文档明示「历史窗口=当前会话」
  - **V2 平台层会话快照**：在 warmup/stop 编排前后（或实体启动前）把活动 `*_0.csv`/`*.log` 快照到 `opensandLogs/history/<yyyyMMdd-HHMMSS>/`，保留最近 N 次可配置；**零引擎改动**，纯平台脚本/编排钩子
  - **V3 引擎 CSV 滚动**：改 C++ 探针输出策略（高风险，不推荐）
- **默认推荐：V2**（P3-B 实施，最小实现为「启动前快照」一次 mv/cp 钩子；N 默认 10 次）；若您要求发布零新增行为则 V1。

---

# 二、A 类代码缺陷修复方案（余下 5 项，全部先在工作副本落地）

> 全部改动在 `.p2-branch/root/` 工作副本完成 + 单测/沙盒验证，**不直接改生产**；验证通过后随 P3-B 发布包一次性生效。修复前均备份并记录 MD5（沿用 RECOVERY 机制）。

## A2. install.sh 内置 sudoers 安装前备份
- **文件**：`test-platform/deploy/install.sh`（第 36–43 行「2) sudoers」段）
- **现状**：第 41 行 `install ... /etc/sudoers.d/opensand-platform-agent` 直接覆盖，未先备份（阶段 B 由包装脚本代做）
- **改动思路**：在 visudo 校验通过后、install 覆盖前插入：
  ```bash
  [ -f /etc/sudoers.d/opensand-platform-agent ] && \
    cp -a /etc/sudoers.d/opensand-platform-agent "/etc/sudoers.d/opensand-platform-agent.bak-$(ts)"
  ```
  （同目录 .bak-时间戳，继承 0440；与代理 .bak-ts 风格一致）
- **验证用例**：① 沙盒（tmp 根模拟 /etc/sudoers.d 路径参数化或容器内）连跑两次：第二次前生成 .bak 且内容与首次一致；② `visudo -c` 全过；③ 幂等（重复执行产出相同最终状态）；④ `--no-service` 全流程输出对照。

## A3. archive-legacy.sh 活动文件跳过逻辑（exit 0 → continue + 子 shell 修正）
- **文件**：`test-platform/deploy/archive-legacy.sh`（第 38–46 行）
- **现状两缺陷**：① `find|while read` 管道子 shell 中 `exit 0` 会**提前终止整个归档循环**（活动文件之后的所有文件都不处理）；② `n` 计数在子 shell 中累加，父 shell 输出恒为 0（统计失真）
- **改动思路**：
  ```bash
  n=0
  while IFS= read -r f; do
    ent=$(basename "$f")
    case "$ent" in
      gw6_0.csv|gw6.log) pgrep -f "ethernet2/gw/" >/dev/null && continue ;;
      st?_0.csv|st?.log) pgrep -f "ethernet2/st${ent:2:1}/" >/dev/null && continue ;;
    esac
    mv "$f" "$ARCHIVE_DIR/logs/" && n=$((n+1))
  done < <(find "$ROOT/opensandLogs" -type f \( -name '*.log' -o -name '*_0.csv' \) -mmin +$((LOGS_DAYS*1440)) 2>/dev/null)
  echo "  ✓ 超过 ${LOGS_DAYS} 天的历史日志/CSV 归档 $n 个（活动文件自动跳过）"
  ```
  （进程替换避开子 shell + continue 正确跳过）
- **验证用例**：沙盒 opensandLogs 放 3 个超期文件；起一个命令行含 `ethernet2/gw/` 的占位进程模拟活动 GW → ①活动文件被跳过；②其余 2 个归档；③计数输出=2；④旧版对照（应全停于活动文件）；⑤重跑幂等（0 归档）；⑥真实环境 dry-run（实体全停时 3 个留存文件按新逻辑无超期项、零动作）。

## A4. validate S2 的 S1→S2 语境盲区
- **文件**：`backend/scenario_manager.py`（第 95–106 行，第 2 检查「当前生产返向载波含禁用波形」）
- **现状**：只要当前 topology 的返向 `wave_form` 含 `5-12` 即拒绝——未区分「S1 单载波基线语境（rmc=false，5-12 为 11-22 verified 基线原样，无 N1 风险；写链会先原子改写 3-12 再重启）」与「多载波运行语境（rmc=true，5-12 真实 N1 风险）」
- **改动思路**：解析当前 `return_multicarrier_mode` 值（tree 内查找 advanced_settings 子节点），仅当 `cur_multi == True` 时对 5-12 判 fail；`cur_multi == False/缺失` 时对 5-12 输出 ok:True 附语境说明（"S1 基线原样；写链先写 3-12 再重启，无多载波 5-12 运行窗口"）。不改写链常量、不放宽任何多载波校验。
- **验证用例**（沙盒 OPENSAND_ROOT 指向临时副本 + 构造 XML）：
  1. S1 基线 tree（无 rmc / false）+ 3-4/5-12 → `validate S2` **ok=True**（新行为）
  2. rmc=true + 5-12 → **ok=False**（拒绝，保持 N1 红线）
  3. rmc=true + 3-12 → ok=True（现状不回归）
  4. 回归：D2 实机路径（S1→restore→S2）仍通过；`validate S3` 不受影响。

## A5. warmup CLI 终态判定误报（根因已精确定位——比清单描述更严重：**必现**）
- **文件**：`test-platform/sim-manager`（`cmd_warmup`，第 189–202 行）
- **根因**：CLI 轮询 `/api/warmup/status` 后取 `.status` 值与字面量 `"ready"` 比较；但后端状态集为 `idle|running|done|failed|partial`（warmup.py:43），`ready` 是**独立布尔字段**（`.ready`）——**该条件永远不成立**，每次 warmup 必超时（D1/D3 两次 100% 复现印证；此前「偶发误报」判断应更正为必现 bug）
- **改动思路**：
  ```bash
  RD=$(echo "$S" | jq -r '.ready // false')
  ST=$(echo "$S" | jq -r '.status // empty'); SP=$(echo "$S" | jq -r '.step // empty')
  if [ "$RD" = "true" ]; then c_ok "预热完成（实体在线 · 探针新鲜）"; lock_release; return 0; fi
  case "$ST" in
    failed|partial) c_err "预热失败（$ST）: $(echo "$S" | jq -r '.error // .ready_detail // ""')"; lock_release; return 1 ;;
  esac
  c_info "  $ST $SP"
  ```
  超时兜底：循环结束后 `tail -3 "$DATA_DIR/warmup.log" | grep -q "warmup done"` → 成功+release；否则 release 后 die。
- **验证用例**：① 实体未运行 → warmup 完整成功 **< 3.5 分钟 exit 0**（D3 场景复现）；② 已 ready 幂等 warmup → 秒级 exit 0；③ 模拟失败（锁被占/代理未授权）→ 快速报错（不空转）且锁释放；④ 输出与 warmup.log 一致性。

## A6. 编排 done 即强制释放锁（与 A5 同一修复点 + 防御增强）
- **文件**：`test-platform/sim-manager`（`cmd_warmup` 及 `cmd_apply`/`cmd_restore` 的锁管理）
- **归因（本轮确认）**：编排锁由 CLI 侧持有（第 191/198 行 lock_acquire/release），后端无锁；A5 的必现超时路径走 `die` **未执行 lock_release** → 锁残留唯一根因。修复 A5 即消除主因。
- **防御增强**：`cmd_warmup`/`cmd_apply`/`cmd_restore` 入口处 `trap 'lock_release' EXIT`（lock_release 幂等：无 holder/token 不匹配时安全空操作），保证任何异常路径不留锁；编排锁窗口（写请求 409 保护）不缩短。
- **验证用例**：① 正常 warmup/apply → 完成后 `holder=null`；② 编排中 kill CLI 进程 → trap 释放（或 TTL 自愈兜底）；③ 编排期间他人写请求仍正确 409（锁语义不回归）。

### A 类修复总体执行与验证安排
1. 工作副本修改（`.p2-branch/root/`）＋每文件 RECOVERY 备份 + MD5 台账
2. 沙盒/单测验证（上述用例全绿）
3. 汇总 diff 与验证记录提交您审阅
4. **不直接改生产**；P3-B 发布包以工作副本为源（生产如需热更另行窗口批准）

---

# 三、C 类：干净 VM 打包与依赖清单（草案）

## C1. 标准部署根路径（彻底脱离 /home/zpwei）
- **发布根**：`/opt/opensand`（install.sh 默认值已支持 `--root /opt/opensand`）
- **服务账号**：`opensand`（系统用户 nologin，无家目录特权）；`install.sh --user opensand` 生成 sudoers 绑定
- **运行形态（发布版差异点）**：
  - 网管 server 由 **systemd 单元**托管（`opensand-platform.service`，User=opensand）——发布版启用 `--service`（现网是 `--no-service` warmup 管理模式）
  - `.desktop` 改为**纯浏览器入口**（`Exec=xdg-open http://127.0.0.1:8765/v2`），不含特权链——与 P4 Windows 启动器定位一致；预热由页面按钮/CLI 触发（服务用户已授权代理）
  - 登录桌面用户**无需 sudo/代理授权**（特权链只属于 opensand 服务用户）
- **备选路径**：独立标准服务路径如 `/srv/opensand`；不推荐用户家目录（阻断 P4 与多用户场景）。**默认推荐 `/opt/opensand`**。

## C2. Release Bundle 清单
### 包含
```
/opt/opensand/
├── VERSION / RELEASE-NOTES.md
├── test-platform/
│   ├── backend/            # P2 全套（paths.py/entity_probe.py/scenario_manager.py/scenarios×3/resource_lock.py 等）
│   ├── frontend/           # V1+V2（7 页，网络拓扑已并入总览）
│   ├── collector/          # agent.sh v1.5.0-p2、capture_test.py
│   ├── deploy/             # install.sh、archive-legacy.sh、opensand-platform.service、opensand-console.desktop、99-opensand-forward.conf
│   ├── sim-manager         # 含 A2–A6 修复后的发布版
│   ├── warmup.sh / start.sh
│   ├── data/param-backups/ # 空目录（含 .gitkeep）
│   ├── opensandLogs/{gw,sat,st}/  # 空目录
│   └── archive/tasks/      # 空目录
├── ethernet2/              # 五实体模板（Makefile）+ 标准 S1 基线产物（*_updated.xml、profile.xml，MD5=d56e947b…/4a1c08b1… 口径）
└── docs/                   # 精简：部署指南、操作手册、场景说明（S1/S2/S3 口径+N1 红线）
```
### 强制排除
- `.temp/`、`releases/`、`.p2-branch/`、`RECOVERY/`、`__pycache__/`、`*.pyc`、`test-platform/.temp/`
- `data/testviz.db`（历史库）、`data/test.db`、`param-backups/` 历史批次、`sim-deploy-ref.json`、`sim.lock*`
- `opensandLogs/` 全部现存文件（含 st3 150MB 历史 CSV）、`archive/tasks/` 历史任务（165MB）
- `/opt/opensand-archive/`（镜像制作时整体不打包）
- **新发现须纳入**：`/usr/local/lib/opensand-backup/`、`/usr/local/lib/opensand-bak-archive/`（引擎 .so 历史备份，约数十 MB，建议 P3-B 前归档至 /opt/opensand-archive/libs/）；`/usr/local/bin/opensand.bak-*`（已归档）
- 个人路径与身份：全包 `grep -rn "/home/zpwei"` 清零校验（代码已解耦；仅部署期 --root 注入）；`grep -rn "zpwei"` 人工复核（sudoers 模板、文档示例）
- 运行时噪声：日志、锁、pid、浏览器缓存

## C3. L1 基础环境依赖清单（Ubuntu 22.04 clean，L1/L2 矩阵打底）
### OS 与内核
- Ubuntu 22.04.5 LTS（jammy）；内核 6.8.0-149-generic（HWE）或 GA 5.15+
- `veth`/`bridge` 内核模块（主线自带，已实测 `.ko` 在位）；无需第三方模块
- 单分区即可（P2 归档策略按目录隔离）；建议 ≥ 40GB 磁盘（引擎+日志余量）

### apt 运行依赖（含本轮 ldd 实测依据）
| 包 | 依据 | 说明 |
|---|---|---|
| python3（3.10.12） | 平台硬约束 | **仅系统解释器 + 标准库，零第三方依赖**（P2 全量验证）；脚本一律显式 `/usr/bin/python3` |
| iproute2（5.15+） | netns/veth/桥管理 | 核心 |
| iputils-ping | 冒烟/warmup ping | 核心 |
| iperf3（3.9+） | 测试链 | 核心 |
| sudo | sudoers NOPASSWD 代理链 | 核心 |
| systemd | 服务化（发布版） | 核心 |
| libxml2 / libstdc++6 / liblzma5 / libicu70 / zlib1g / libunwind8 | opensand 引擎 ldd 实测 | 运行库 |
| libtcmalloc（libgoogle-perftools4） | opensand ldd 实测（libtcmalloc.so.4） | 运行库 |
| libboost-*（1.74 运行库） | opensand-* .so 的编译期依赖（发布前以 `ldd /usr/local/lib/libopensand_*.so` 并集复验收敛） | 按 ldd 收敛 |
| ethtool | 诊断（可选） | 可选 |
| gnome/桌面组件 | 仅交互机（纯服务器模式可无） | 可选 |

### OpenSAND C++ 组件来源
- **首选**：官方 `opensand-packaging`（jammy 套件）可复用自动化安装；当前生产为 **autotools 源码编译**产物：
  - `/usr/local/bin/opensand`（引擎）
  - `/usr/local/bin/opensand-network`（pip 包 8.2.0，easy-install 包装）
  - `/usr/local/lib/libopensand_{conf,dama,plugin,rt,output}.so.0*` + `/usr/local/lib/opensand/plugins/`
  - **L1 清单须将 opensand-network 的 pip 依赖离线 whl 化**（干净 VM 无外网时的关键）
- N1 红线随包文档化：标准场景 3-12 兜底、禁 5-12（引擎缺陷不修）

### L1/L2/L3 分层验收矩阵（打底）
| 层 | 组成 | 最小验收 |
|---|---|---|
| L1 OS+引擎 | Ubuntu+apt 依赖+内核模块+opensand 二进制/库+opensand-network | 引擎 `--help` 可跑；`opensand-network` 可执行；ldd 全解析 |
| L2 平台 | test-platform+agent v1.5.0-p2+sudoers+sysctl 持久化+systemd 单元+.desktop+场景基线 | `install.sh` 全绿 → `sim-manager warmup` → S1 探针 ready → 页面可开 |
| L3 数据 | 空库 schema 自动建+空日志结构+param-backups 空 | 首次 ingest/监控/测试流正常；testviz.db 自动初始化 |

---

# 四、批复模板

```
B1：X1 | X2(推荐) | X3
B2：Y1 | Y2(推荐) | Y3
B3：Z1(推荐) | Z2 | Z3
B4：W1 | W2(推荐)
B5：V1 | V2(推荐) | V3
A 类修复：整体批准 / 逐项批准（A2 A3 A4 A5 A6）
C 类清单：按草案执行 / 修改意见（部署根、服务账号、排除项增删）
```

> 本轮仅输出方案；未修改任何生产文件、未启停实体、未触碰归档区。批准后 A 类修复将在 `.p2-branch/root/` 工作副本执行并单测验证，验证记录提交后再进入打包。

> AI生成
