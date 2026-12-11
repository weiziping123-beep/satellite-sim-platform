# P2 生产环境集成 — 阶段 C 报告
## （历史数据归档：只移动不删除）

- 执行日期：2026-11-26 15:40 ~ 16:00
- 执行人：agent（步骤 1/3/4）+ 用户终端执行归档脚本（root，pkexec 三次超时后由用户手动执行 `sudo bash deploy/archive-legacy.sh`）
- 结论：**PASS**（1 项脚本缺陷记录为 P3 修复项，不影响本次执行；无 FAIL）

---

## 一、步骤 1：前置同步与只读审查

### 1.1 热修同步核查（C-1a）
**发现未同步并已修复**：`.p2-branch/root/test-platform/sim-manager` 仍是修复前版本（a18e25… 含 wave_ids 字符串传参 bug），若 P3 打包将遗漏热修。
- 已同步生产修复版到工作副本：MD5 双向一致 **f5a32db2a23daeeb9cf955316a8bef0d**，bash -n 语法校验通过
- 台账：`RECOVERY/20261126-phaseD/HOTFIX-SYNC.md`（含修复前后 MD5、备份位置、回滚命令）

### 1.2 archive-legacy.sh 只读审查（C-1b，53 行逐行）
| 审查项 | 结论 |
|---|---|
| 移动清单 | ① `/usr/local/bin/opensand.bak-*` → `bin-backups/`；② `data/testviz.db` → `db/testviz.<时间戳>.db`；③ opensandLogs 超 `--logs-days`（默认 30 天）日志 → `logs/`；④ `--tasks` 可选归档 tasks（默认保留在位） |
| 破坏性命令 | **全文零 rm/unlink/shred/truncate，纯 mv** ✓ |
| 幂等性 | bak `[ -f ]||continue`、db `[ -f ]` 守卫、find mmin 移走后不再匹配、归档名带时间戳防覆盖 ✓ |
| 回滚路径 | 全部可逆 mv；db 回滚需改回原名（命令见 §二.3）✓ |
| 活动文件保护 | 实体运行中跳过对应日志（pgrep 判定）✓ |
| **缺陷记录（P3 修复项）** | 第 42-43 行活动文件用 `exit 0` 而非 `continue`——`find|while` 管道子 shell 中会提前终止整个归档循环（下一轮归档不完整）。**本次实体全停未触发，不影响本轮**；修复建议：改 `continue` 并改 `while read` 为进程替换避免子 shell |

### 1.3 实时依赖核查（C-1c，对应安全红线 3）
| 对象 | 核查方法与结果 | 处置 |
|---|---|---|
| testviz.db（2.49GB） | ① `/proc/<PID>/fd` + lsof：8765 server（PID 3063）**未持有持久句柄**；② 代码检索：db.py 为**按需连接**（每次 `connect()` → `sqlite3.connect` + `CREATE TABLE IF NOT EXISTS`），文件缺失时下次访问自动建空库；③ server.py 启动时自动 ingest archive/tasks | **可移动，无需停 8765**：移动后首次 db 访问自动建空库，API 不报错（实测见 §三） |
| 历史日志（opensandLogs 153MB） | `find -mtime +30` 超期文件 = **0**（现存 10 文件全部为 11-23/11-26，保留期内）；最大项 st3_0.csv 150MB（11-23，ST-3 历史会话数据） | **日志类空操作**（不强行移动保留期内文件，符合红线） |
| tasks/（165MB） | 默认 `--tasks` 不启用 | **保留在位**（且为历史任务数据再生源，见 §三.2） |
| bak 二进制（14 个/539MB） | root:root 只读，无进程依赖 | 移动归档 |

**口径澄清（如实）**：P1 审计记录「opensandLogs 389MB、bak 16 个/640MB」；当前实测 **153MB、14 个/539MB**——差异原因：① 日志大头为 P1 时点的历史活动 CSV（211MB 级），已在 11-26 引擎会话重启时被引擎固有的 CSV 重建行为覆盖（非本阶段动作）；② bak 数量以当前 14 个为准（历史清理痕迹）。

### 1.4 遗留临时脚本登记（C-1d）
- `.temp/p2_phaseA_render_check.js`（阶段 A 渲染验证）、`.temp/phaseB-root.sh`（阶段 B root 包装）、`.temp/phaseD-tests.sh`（阶段 D 测试序列，**尚未成功执行**——capture_test.py 标准归档链待运行，保留供用户终端 `sudo bash .temp/phaseD-tests.sh`）
- `.temp/` 全部历史脚本**保留不动**（P3 打包清单按 archive-legacy.sh 尾注排除 `.temp/`、`releases/`）
- `/tmp/d2_*` D2-3 原始输出已随重启清空——指标已全部存证于阶段 D 报告，无信息损失
- 归档前快照存 `.temp/phaseC-archive-manifest/`（bak/db 前后 MD5 清单）

## 二、步骤 2：受控归档执行

### 2.1 执行记录
- pkexec 桌面弹窗 ×3 超时（用户不在 VM 控制台）→ 如实转用户终端执行：`sudo bash /home/zpwei/opensand/test-platform/deploy/archive-legacy.sh`
- 归档目标：`/opt/opensand-archive/`（单分区 `/dev/sda3`，全部 mv 为瞬时 rename，零复制）

### 2.2 归档清单（15 文件 / 3.1GB）
**① 引擎备份二进制 14 个（539MB）→ `/opt/opensand-archive/bin-backups/`**
| 原路径 | 归档后 | MD5（前后一致） |
|---|---|---|
| /usr/local/bin/opensand.bak-20261016 | 同名 | 26f765207c56b17442df83540190799b |
| /usr/local/bin/opensand.bak-20261021-154135 | 同名 | f1e90b95ae31778981c9e76304237e07 |
| /usr/local/bin/opensand.bak-20261022-084350 | 同名 | c879bf53b69cdf825945fbdce5251a2e |
| /usr/local/bin/opensand.bak-20261022-104044 | 同名 | 3206d720c33885f888ae8821e4081ef9 |
| /usr/local/bin/opensand.bak-20261022-112309 | 同名 | cfa5d4803b19fae869d3594d3ceb2645 |
| /usr/local/bin/opensand.bak-20261023-110958 | 同名 | c3e699eeb17547b978014e8628c32a82 |
| /usr/local/bin/opensand.bak-20261023-111553 | 同名 | 5b49627462d990ec8c1f6cd1b9c8e765 |
| /usr/local/bin/opensand.bak-20261023-112830 | 同名 | 5b49627462d990ec8c1f6cd1b9c8e765 |
| /usr/local/bin/opensand.bak-20261026-082909 | 同名 | 9c4ad33b4d2588e64387c913da26e71b |
| /usr/local/bin/opensand.bak-20261026-110244 | 同名 | 9978bb75f6d9e1f6030b5daf92955509 |
| /usr/local/bin/opensand.bak-20261026-230459 | 同名 | 9978bb75f6d9e1f6030b5daf92955509 |
| /usr/local/bin/opensand.bak-20261027-195025 | 同名 | 4ea64b25afe370582e675ffd7e848e73 |
| /usr/local/bin/opensand.bak-20261027-211724 | 同名 | 596433fb6c028d5268cf5ae5eeb0f31d |
| /usr/local/bin/opensand.bak-20261109-175800 | 同名 | 3c0290b226e102f948f45cd3f8d881de |

**逐字节核验：14/14 MD5 与归档前快照完全一致 ✓；原位置残留 0 ✓**

**② testviz.db（2.49GB）→ `/opt/opensand-archive/db/testviz.20261126-154909.db`**
- MD5：`5b7c22a5c05f9bb295e04876648a1ef6`（归档前后一致 ✓），大小 2,668,417,024 B 前后一致
- 原位置已移走，新库自动初始化（见 §三）

**③ 日志类**：30 天口径超期文件 0 → **空操作**（未动任何保留期内日志；st3 150MB 历史 CSV 留位，如后续需归档可调 `--logs-days`）
**④ tasks/**：默认保留在位（165MB）

### 2.3 一键恢复（回滚）命令
```bash
# 引擎备份二进制（14 个）
sudo mv /opt/opensand-archive/bin-backups/opensand.bak-* /usr/local/bin/
# testviz.db（改回原名）
sudo mv /opt/opensand-archive/db/testviz.20261126-154909.db /home/zpwei/opensand/test-platform/data/testviz.db
# 数据一致性校验参考：.temp/phaseC-archive-manifest/（前后 MD5 清单）
```

## 三、步骤 3：归档后回归验证

### 3.1 空库自动初始化（如实、无 500）
- 移走 db 后首次 db 访问（/api/compare → `/api/ingest`）：`data/testviz.db` **自动重建 86KB 空库**（15:52，db.py 按需连接 + `CREATE TABLE IF NOT EXISTS`）✓
- `/api/compare` 空库响应：`{"tasks": []}`（如实空态，无 500）✓
- `POST /api/ingest` 将 `archive/tasks` 全量导入新库（数十个历史任务结果逐条返回）——**历史任务数据由 tasks 再生，零丢失** ✓

### 3.2 关键 API 回归（9 项）
8/9 通过；唯一非 200 为 `/api/monitor/export` 历史窗口（08:00-09:00）**404 = 设计内如实行为**：「选定范围内无采样记录，不导出空文件（GW-6/ST-1/ST-2/ST-3: 窗口内无数据样本）」——该时段 CSV 数据在引擎会话重启时已被重建（引擎固有行为），如实拒绝导出空文件，**非错误、无 500**。

### 3.3 页面渲染（空库/空历史窗口下）
V1 `/` 与 V2 `/v2` 均 200；浏览器实测 **总览/DAMA/测试管理/诊断 4 页渲染正常、零 JS 错误** ✓

### 3.4 终态核验
| 项 | 结果 |
|---|---|
| S1+Legacy 基线 MD5（gw topology_updated.xml） | `d56e947b44d46f43f9cde8bd9cd081d9`（与 D4 终态一致，未漂移）✓ |
| profile.xml | `4a1c08b1a509ddae439fb37b2c4e423b`（未漂移）✓ |
| 实体进程 | 0 ✓ |
| netns | 0（用户已手动清理 sat0/gw6）✓ |
| 租约锁 | 空闲 ✓ |
| ST-3 | 无进程（保持离线）✓ |
| 8765 server | 运行中，未因归档中断（未持有 db 句柄设计规避了停机需求）✓ |

### 3.5 空间统计
- 归档总量 **3.1GB**（bak 539M + db 2.5G + 空目录）；工作区冗余清理达成
- 说明：单分区内 mv 为 rename，磁盘可用空间不变（43G 可用）；P3 OVA 制作时排除 `/opt/opensand-archive` 即实现镜像减重 3.1GB

## 四、PASS / BLOCKED / FAIL 结论

| 步骤 | 判定 |
|---|---|
| 1a 热修同步（发现未同步→已同步+台账） | PASS |
| 1b 脚本只读审查（1 缺陷记录，无阻断） | PASS |
| 1c 依赖核查（无句柄冲突，方案安全） | PASS |
| 1d 临时脚本登记 | PASS |
| 2 受控归档（15 文件，MD5 15/15 一致） | PASS |
| 3 回归验证（API/页面/空库/基线/终态） | PASS |
| 4 报告与 P3 清单 | PASS |

**BLOCKED：0；FAIL：0。** 归档全程只移动未删除（`rm` 零执行），未触碰 S1 基线、未启停实体、未重启 VM。

---

# 五、P3 待修清单汇总（阶段 B + D + C 沉淀，P3/OVA 前须处理）

## A. P2 交付物缺陷修复（代码级）
| # | 项 | 来源 | 状态/建议 |
|---|---|---|---|
| A1 | `sim-manager` wave_ids 传参（字符串→id 数组） | D2 实机暴露 | **已修**（f5a32d…，生产+工作副本双同步）；P3 打包须确认包含，并补自动化用例覆盖 `apply S2` 全链 |
| A2 | `install.sh` 未内置 sudoers 安装前备份 | B 阶段发现 | 待修：第 41 行覆盖前增加 `.bak-$(ts)` 备份（当前由包装脚本代做） |
| A3 | `archive-legacy.sh` 活动文件 `exit 0` → `continue` | C 阶段审查 | 待修（管道 while 子 shell 提前终止缺陷） |
| A4 | `validate S2` 第 2 检查缺 rmc 语境判断 | D2 语境盲区 | 待修：仅当当前拓扑 rmc=true（多载波语境）时 5-12 才判禁用；S1 单载波基线的 3-4/5-12 应放行写链切换 |
| A5 | `sim-manager warmup` CLI 进度判定误报（done 后仍 running 至超时） | D1/D3 复现 ×2 | 待修：轮询状态机对 done 终态判定 + 超时后复核 warmup.log 再定 failed |
| A6 | `sim-manager` 编排 done 后未释放锁（收尾阻塞） | D3 复现 ×1 | 待修：编排完成即强制 release（不依赖收尾步骤走到终点） |

## B. 系统/白名单边界（决策项）
| # | 项 | 来源 | 建议 |
|---|---|---|---|
| B1 | 代理白名单无 SAT/GW netns 删除动作（sat0/gw6 清理依赖 root 手工 `ip netns del`） | D1/D2/D3/D4 四次复现 | P3 评估：新增 `del-entity-netns sat|gw` 白名单动作（严格确权校验）或 OVA 预清理脚本 |
| B2 | `capture_test.py` 标准归档链需 root 直跑（sudo 无免密/桌面授权不稳定） | D2-3 BLOCKED | P3 评估：capture_test.py 改经代理 test-* 动作复用 + 归档留平台侧组装；或提供系统级 sudoers 白名单入口 |
| B3 | `.temp/phaseD-tests.sh` 待用户手动执行（标准归档链补跑） | D2-3 BLOCKED | 用户终端 `sudo bash .temp/phaseD-tests.sh` 后 agent POST /api/ingest |
| B4 | `data/test.db`（0 字节僵尸文件，零代码引用） | C 阶段发现 | P3 评估归档/清理（本轮授权范围外，保留） |
| B5 | 引擎会话重启时 CSV 重建覆盖历史数据（211MB 级 CSV 于 D1 被覆盖） | 口径澄清 | 非缺陷但影响历史留存策略：P3 若需保留长历史，考虑引擎 CSV 滚动配置或周期归档任务（谨慎评估，属引擎行为不擅改） |

## C. 文档/打包清单
| # | 项 | 说明 |
|---|---|---|
| C1 | P3 打包排除清单：`/opt/opensand-archive`、`.temp/`、`releases/`、`opensandLogs` 历史留位文件 | archive-legacy.sh 尾注口径 |
| C2 | `.desktop` Exec 随 `--root /opt/opensand` 重装标准化 | B 阶段已记入 P2 报告 §九待办⑦ |
| C3 | 白名单 11 动作口径已更正入阶段 B 报告 | 文档一致性 |
| C4 | v228 策略套件建议在 S1 基线上复跑（当前 S2 态语境错位） | 可选回归增强 |
| C5 | 阶段 A/B/D/C 报告均已落盘 `docs/P2-standardization/` | 本报告为阶段 C |

---

**阶段 C 执行完毕（PASS，零 BLOCKED/FAIL），已暂停等待验收。未获明确批准不进入 P3（干净 VM / OVA 制作）。**
当前终态：S1+Legacy 标准基线 · 实体全停 · netns 0 · 锁空闲 · 归档区 3.1GB 隔离就绪 · 8765 在线。

> AI生成
