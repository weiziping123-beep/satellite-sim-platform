# P2 生产环境集成 — 阶段 B 报告
## （系统组件安装，install.sh --no-service 模式）

- 执行日期：2026-11-26 09:21 ~ 09:45
- 执行人：agent（经用户维护窗口授权，pkexec 图形授权完成 root 动作）
- 结论：**PASS**（全部计划动作完成，含真实证据；一项口径更正：白名单实为 11 动作）

---

## 一、root 授权过程说明（不影响结论，如实记录）

install.sh 强制 root 执行（`id -u=0` 检查），本机普通 sudo 无免密、agent shell 无 TTY。按特权操作授权阶梯推进：

| 尝试 | 通道 | 结果 |
|---|---|---|
| 1 | `sudo -n` 探测 | 需要密码，失败（预期内） |
| 2 | pkexec 桌面弹窗 ×2 | 120s/180s 超时（用户未在 VM 控制台前） |
| 3 | pkexec 桌面弹窗（第 3 次，用户主动选择） | ✅ 用户在 GNOME 授权框输入密码，euid=0 执行成功 |

两次超时后均实测确认**零部分执行**（代理仍 v1.4.0、无日志残留），状态干净后再次发起；实际执行采用幂等包装脚本 `.temp/phaseB-root.sh`（bash -n 预校验；备份 sudoers → install.sh --no-service → 证据快照；全程 `set -euo pipefail` 失败即停；完整输出留痕 `RECOVERY/20261126-phaseB/phaseB-root-execution-20261126-093851.log`）。

## 二、步骤 1：install.sh 只读审计（执行前）

- `--no-service` 分支明确跳过 systemd 安装与 enable（脚本 65-67 行）✓
- 脚本不含任何 systemctl start/stop/restart、实体启停、VM 重启动作 ✓
- 写路径白名单：`/usr/local/sbin/opensand-platform-agent`（先备份 .bak-ts）、`/etc/sudoers.d/opensand-platform-agent`（visudo -cf 预校验）、`/etc/sysctl.d/99-opensand-forward.conf`、`$HOME/.local/share/applications/opensand-console.desktop`、/tmp 临时文件 ✓
- 不触碰：实体 XML、DAMA/MF-TDMA/Legacy/Joint 算法、场景配置、opensandLogs、testviz.db、引擎二进制 ✓
- **审计发现并补强一处**：install.sh 覆盖 sudoers 前不备份 → 已在包装脚本中补备份（见 3.2）

## 三、文件变更清单（含安装前后对比与备份位置）

### 3.1 特权代理 `/usr/local/sbin/opensand-platform-agent`
| 项 | 前（v1.4.0） | 后（v1.5.0-p2） |
|---|---|---|
| MD5 | 82a17f207a35e507dca30798242cfe6f | e54c91460eb74325c394628c51a42a65 |
| 大小 | 21,911 B（11-11 10:21） | 22,908 B（11-26 09:38） |
| 属主/权限 | root:root 0755 | root:root 0755（不变） |
| ROOT_DIR | `readonly ROOT_DIR="/home/zpwei/opensand"` 写死 | `_P2_ROOT_DIR__="/home/zpwei/opensand"`（install.sh sed 注入） |

**行为差异审计（diff 全量）**：两版唯一差异 = 30-31 行 → 30-43 行（版本头 + ROOT_DIR 解析块），其余 355 行逐行一致 → **白名单、防拼接、审计、stop 确权机制零改动**。
selfcheck 实测：`{"status":"ok","action":"selfcheck","version":"1.5.0-p2","euid":0}`（走生产 sudoers NOPASSWD 通道）。

备份（双份）：
- `RECOVERY/20261126-phaseB/opensand-platform-agent.v1.4.0.bak`（agent 主动备份，MD5 已核对一致）
- `/usr/local/sbin/opensand-platform-agent.bak-20261126-093851`（install.sh 自动）

### 3.2 sudoers `/etc/sudoers.d/opensand-platform-agent`
| 项 | 前 | 后 |
|---|---|---|
| 内容 | `zpwei ALL=(root) NOPASSWD: /usr/local/sbin/opensand-platform-agent` | 同左（**逐字节等价**，确认无语义变化） |
| 属性 | -r--r----- root:root 67B（10-10） | -r--r----- root:root 67B（11-26） |

备份：`RECOVERY/20261126-phaseB/sudoers.d-opensand-platform-agent.pre.20261126-093851.bak`（0644 zpwei 可读，内容已存证于执行日志）。

### 3.3 ip_forward 持久化 `/etc/sysctl.d/99-opensand-forward.conf`
- **前**：不存在（P1 实证：/etc/sysctl.conf 与 99-sysctl.conf 中均为注释行）→ **后**：新增，内容两行（注释 + `net.ipv4.ip_forward = 1`），0644 root:root
- 运行时值：安装前 0（VM 重启后丢失）→ 安装后 1（install.sh 内 `sysctl -w` root 执行成功）
- **有效性判定**（不重启 VM）：① key 名正确（root 下 sysctl -w 成功，若失败 set -e 会中断安装，实际完整完成）；② 文件位于 /etc/sysctl.d/ 标准路径（systemd-sysctl 开机自动加载）；③ 格式标准。普通用户 `sysctl -p` 无写权限属预期，不构成缺口。
- 重启后生效将在阶段 D3 验证。

### 3.4 桌面入口 `~/.local/share/applications/opensand-console.desktop`
- **前**：不存在 → **后**：新增 853B，0644 zpwei:zpwei
- Exec=/home/zpwei/opensand/test-platform/warmup.sh（双击 = 幂等预热入口：server 在跑不重复拉起、已运行实体跳过、完成后打开 V2；不自动启动未经用户选择的场景）

### 3.5 未变项（确认清单）
systemd 单元（未安装，见 §六）、实体 XML（时间戳仍 11-23）、算法与场景配置、`/usr/local/bin/opensand` 引擎、opensandLogs、testviz.db、8765 server 进程（阶段 A 启动的 PID 3324 全程未中断，安装后仍稳定运行）、/usr/local/sbin 下既有 bak 文件（v1.3.0 历史备份未动）。

## 四、sudoers 校验结果
`visudo -c` 全量校验：`/etc/sudoers` 解析正确、`/etc/sudoers.d/README` 解析正确、**`/etc/sudoers.d/opensand-platform-agent` 解析正确** ✓
授权范围：单条精确授权（仅 opensand-platform-agent 二进制本体，无参数白名单逃逸面，无其他命令扩权）——与 v1.4.0 时代一致，最小权限原则保持。

## 五、ip_forward持久化检查结果
见 §3.3。摘要：文件正确落位、运行时已生效、重启自动加载依据充分、VM 未重启。

## 六、systemd 状态与实体自启动
- `/etc/systemd/system/opensand-platform.service`：**确认不存在**（--no-service 模式，实测 ls 验证）✓
- 本阶段执行的全部命令中无任何 systemctl 类操作（install.sh 分支跳过 + 包装脚本无）✓
- 实体管理方式不变：仍由 warmup.sh / start.sh / 平台 UI 编排，无 systemd 自启动，实体不会被系统开机拉起 ✓

## 七、代理白名单与安全检查结果

**⚠ 口径更正（诚实红线）**：此前记忆与文档中「白名单 12 动作」为误记；实测 v1.5.0-p2 源码主 `case` 分支与报错提示均为 **11 个动作**：
`selfcheck | init-netns | launch | stop | add-st-netns | del-st-netns | netip | test-ping | test-server | test-client | test-stop`

安全实测 5/5（全部走生产 sudoers NOPASSWD 通道）：

| # | 测试 | 结果 |
|---|---|---|
| 1 | `selfcheck` | ✅ ok，version 1.5.0-p2，euid=0 |
| 2 | 未知动作 `bogus-action` | ✅ 拒绝 exit=1，报错并列出白名单全集 |
| 3 | 命令拼接注入 `'selfcheck; id'` | ✅ 整串不匹配白名单被拒，`id` 未执行、无注入痕迹 |
| 4 | 参数超量 `selfcheck extra-arg` | ✅ 严格 `$#` 校验拒绝（防参数注入面） |
| 5 | 实体类型校验 `stop bogus 99` | ✅ kind 白名单拒绝（stop 深层防御第一层） |

**审计日志**：`/var/log/opensand-platform-agent.log`（root 0600）。写入实证：4 次 error 调用前后 stat 对比，size 233472→234032（+560B，4 条 ERROR 留痕）、mtime 更新至 09:40:03 ✓。selfcheck 分支设计上不写审计（只读自检无特权副作用，代码可核查）。日志逐行内容普通用户不可读（预期属主权限），如需逐行核阅可 root cat（不影响写入已验证结论）。

## 八、网管 API 检查结果
代理更换后平台后端调用链复测（同 server 进程，代码阶段 A 已更新）：
`/api/console/agents-status` 200、`/api/console/status` 200、`/api/entities` 200、`/api/v2/scenarios` 200（current=S2）、`/api/overview` 200 —— **5/5 通过**。

## 九、实体进程、netns 与 ST-3 状态
| 检查 | 结果 |
|---|---|
| 引擎进程数（pgrep opensand） | **0** ✓（安装动作零拉起） |
| netns 数量 | **0** ✓ |
| 8765 server | PID 3324 稳定运行（阶段 B 全程未中断）✓ |
| ST-3 | 配置目录完好（topology_updated.xml 460 行），未被拉起，与 ST-1/2 同为如实离线态（API proc:null）✓ 约定「长期离线」保持 |
| VM | 未重启（阶段 B 前后同一 boot，08:28）✓ |

## 十、PASS / BLOCKED / FAIL 总结

| 计划动作 | 状态 |
|---|---|
| 1. install.sh 只读审计 | PASS |
| 2. 代理/sudoers 现状检查与备份 | PASS |
| 3. 安装 agent v1.5.0-p2 | PASS |
| 4. sudoers 检查 + visudo -c | PASS |
| 5. ip_forward 持久化安装与检查（不重启 VM） | PASS |
| 6. .desktop 桌面入口安装 | PASS |
| 7. --no-service（无 systemd、无实体自启） | PASS |
| 8. 白名单/防拼接/审计日志/平台 API 验证 | PASS（白名单动作数口径更正 12→11） |
| 9. 8765/实体/netns/ST-3 终态检查 | PASS |
| 10. 变更清单与报告 | PASS（本文件） |

**无 BLOCKED 项**。root 授权经三次 pkexec 尝试后由用户在桌面完成，「不绕过权限限制」红线全程保持。
**无 FAIL 项**。

## 十一、回滚方法（如需）
```bash
# 代理回滚（任选一份备份）
sudo install -o root -g root -m 0755 /home/zpwei/opensand/.p2-branch/RECOVERY/20261126-phaseB/opensand-platform-agent.v1.4.0.bak /usr/local/sbin/opensand-platform-agent
# sudoers 回滚（内容本就等价，如需恢复原文件属主时间戳）
sudo install -o root -g root -m 0440 /home/zpwei/opensand/.p2-branch/RECOVERY/20261126-phaseB/sudoers.d-opensand-platform-agent.pre.20261126-093851.bak /etc/sudoers.d/opensand-platform-agent
# ip_forward 持久化移除
sudo rm /etc/sysctl.d/99-opensand-forward.conf && sudo sysctl -w net.ipv4.ip_forward=0
# 桌面入口移除
rm ~/.local/share/applications/opensand-console.desktop
```

## 十二、遗留与移交
1. ip_forward「重启后自动生效」的实证 → 阶段 D3（VM 重启恢复验证）
2. 审计日志逐行内容核阅（可选）→ 需 root，用户终端 `sudo tail /var/log/opensand-platform-agent.log`
3. .desktop 双击行为实测（打开 GNOME 应用列表可见「OpenSAND 控制台」）→ 用户桌面环境自验或 D 阶段顺带
4. systemd service 文件已就位 `test-platform/deploy/` 但未安装 —— 属后续计划（P4/OVA 阶段评估），非本阶段范围

——阶段 B 到此结束，**暂停等待用户验收**。验收通过后按序进入**阶段 D**（实机回归：D1 S1 加载验证 → D2 S2 多载波验证 → D3 VM 重启恢复 → D4 恢复 S1 基线），期间将按 D 阶段授权启停实体（SAT→GW→ST 顺序、ST-3 不拉起）。

> AI生成
