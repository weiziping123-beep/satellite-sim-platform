# P2 生产环境集成 — 阶段 A 报告
## （应用 P2 基线并验证网管服务）

- 执行日期：2026-11-26 08:44 ~ 08:52
- 执行人：agent（经用户维护窗口授权，指令「P2 生产环境集成与实机验收」，A→B→D→C 顺序）
- 结论：**PASS**（全部验证有真实证据；例外项均为环境性如实说明，非失败）

---

## 一、执行前环境发现（重要）

**VM 于 2026-11-26 08:28 重启**（今日凌晨后开机，`who -b` / `last reboot` 确认）。由此：

| 项 | 状态 | 判定 |
|---|---|---|
| 实体进程（SAT/GW/ST） | 全部不存在 | 重启后自然态（P1 已知：netns/进程重启即失） |
| 网络命名空间 sat0/gw6/st1~st3 | 全部不存在 | 同上 |
| 8765 网管 server | 未监听 | start.sh 非自启服务，预期行为 |
| 生产代码/配置文件 | 与 11-25 恢复点 MD5 逐一一致 | 文件未受重启影响 |

影响评估：应用 P2 时无任何运行中进程，应用风险低于原计划；「实体未动」验证口径相应变为「应用动作不主动拉起实体」（已验证成立）。**D3（VM 重启恢复）的前置条件已被本次重启天然满足**，D 阶段直接验证 warmup 重建链即可。

## 二、前置检查（全部通过）

1. **恢复点完整性**：`.p2-branch/RECOVERY/20261125/` 17 文件 `md5sum -c` 全部 OK
   （MANIFEST.md5 自身校验失败为清单自引用瑕疵，不影响 17 个文件本体；回滚有效性不受影响）
2. **生产 = 改造时基线**：抽取 server.py / monitor.py / platform.py / warmup.sh / start.sh / gw Makefile 六文件，MD5 与恢复点清单完全一致 → 11-25 至今生产代码零漂移
3. **工作副本完整性**：apply-p2.sh 引用的全部源文件（backend 14 py、scenarios×3、collector×2、warmup.sh/start.sh/sim-manager、deploy×4、5×Makefile）均在 `.p2-branch/root/` 就位
4. **场景配置基线在档**（S2 态证据）：
   - GW/SAT topology_updated.xml（11-23 09:18）：`return_multicarrier_mode=true`、`dynamic_carrier_selection=true`；wave_forms 全表 id 1-28、dvb_rcs2 表 id 3-22
   - GW profile.xml：`carrier_selection_strategy=joint_link_load`

## 三、执行内容与变更清单（红线⑩：含 MD5）

执行 `bash .p2-branch/apply-p2.sh` 一次成功，退出码 0。变更类型：

### 3.1 改名（1 项）
| 路径 | 处理 |
|---|---|
| `test-platform/backend/platform.py` | 移入 `.p2-branch/applied-superseded/platform.py.20261126-084617`（不删除），由 `entity_probe.py` 接替 |

> 动因：platform.py 与 Python 标准库同名遮蔽，纯净 3.10 下 uuid import 期崩溃（P2.2 已修复）。

### 3.2 覆盖/新增（关键文件 MD5 对照，生产 = 分支逐字节一致）
| 文件 | 应用后 MD5 | 分支 MD5 | 一致 |
|---|---|---|---|
| backend/server.py | 393f4c3d343f99589b68ce1db645315d | 同 | ✓ |
| backend/paths.py（新增） | 36c7cebbeb76e3f73e5b275b31cb8779 | 同 | ✓ |
| backend/entity_probe.py（新增） | 8571a9300b983462e76c88097fff7235 | 同 | ✓ |
| backend/scenario_manager.py（新增） | 6b2d85db6120c0d5ffe07a2a2f3f8ecd | 同 | ✓ |
| sim-manager（新增，+x） | a18e25ca1974f0d4329e1263929f3951 | 同 | ✓ |
| backend/scenarios/S1/S2/S3.json（新增） | 以 S2 为例 8b1ffc1d5493fe63eb0b8d540fa79d8f | 同 | ✓ |
| ethernet2/gw/Makefile（覆盖） | 42042d3de56d740c8a228dd6667eaeb9 | 同 | ✓ |

同批覆盖：v2_api.py、monitor.py、params.py、warmup.py、ingest.py、verify_acceptance.py、dama-carrier-audit.py、terminal_registry.py、tester.py、collector/agent.sh、collector/capture_test.py、warmup.sh、start.sh、sat/st1/st2/st3 Makefile、deploy/×4（install.sh、archive-legacy.sh、opensand-platform.service、opensand-console.desktop）。

**未触碰**：实体 XML 全部保持 11-23 09:18 时间戳；opensandLogs；testviz.db；/usr/local 下引擎与代理；sudoers。

### 3.3 应用后自动校验（脚本内置，通过）
- 生产位 grep 无个人绝对路径残留（config_gen.py:124 为白名单项）
- 后端 .py 语法全检（ast.parse）通过

## 四、网管服务启动与验证

### 4.1 启动
- `bash test-platform/start.sh 8765` → PID 3324，监听 127.0.0.1:8765
- 进程解释器为 **`/usr/bin/python3`（系统 3.10）**——正是此前会触发 platform.py 遮蔽崩溃的环境，现运行正常（证明遮蔽修复在无 3.12 侥幸条件下成立）
- 8766 副本 server 已停（无监听、无进程），无残留

### 4.2 API 冒烟（19/19 通过，全部 HTTP 200）
v2：channels / dama/carrier-strategy / dama/raw / events / scenarios / slots / terminals / terminal-registry
v1：compare / console/agents-status / console/topology-plan / entities / events / overview / monitor/data / monitor/dama / monitor/entities / monitor/aloha-recon / diagnostics / params/inventory

### 4.3 场景识别（新能力）
`/api/v2/scenarios` → `current.scenario = "S2"`，basis 如实标注 topology_rmc=true、dcs=true、gw_profile_strategy=joint_link_load，**session_mode_probe 与 engine_strategy 为 null（实体停机无运行态），note 明示「探针缺失时以配置文件为准，不虚构运行态」**——符合数据红线。

### 4.4 CSV 导出（双窗口口径）
- 默认窗口（近期）：HTTP 404 + 原因「窗口内无数据样本（GW-6/ST-1/ST-2/ST-3）」——**停机时段拒绝导出空文件，如实说明**，符合红线（非失败）
- 历史窗口（2026-11-25 08:00~12:00，S2 运行时段）：HTTP 200，真实采样长表 **500,006 行**——探针 CSV → monitor 差分 → 导出全链路完好

### 4.5 页面渲染（停机态轻量验证，46/46 通过）
V1 首页 + V2 七页（总览/监控/终端/信道/DAMA/测试/诊断）× 2 档分辨率（1920×1080、1006×755）：
- 无 JS 页面错误；主区渲染有内容；导航正常
- 总览页**如实显示实体离线**，无虚构在线数据

> 说明：完整断言套件（如 tests/v2_platform_ui，其前置为三台实体运行）按红线不在停机态强行执行，留待 D 阶段实体拉起后运行；为跑测试不启停实体。

### 4.6 实体未动（终态复核）
应用与启动全程后：实体进程 0、netns 0 —— apply-p2.sh 与 start.sh 均不含实体拉起动作，实测确认。

## 五、回滚方法（如需）
```bash
# 17 文件原样拷回
cd /home/zpwei/opensand/.p2-branch/RECOVERY/20261125
find ethernet2 test-platform -type f ! -name MANIFEST.md5 -exec install -m 0644 {} /home/zpwei/opensand/{} \;
# platform.py 从存证恢复
install -m 0644 ../applied-superseded/platform.py.20261126-084617 /home/zpwei/opensand/test-platform/backend/platform.py
# 删除新增文件（可选彻底回退）
rm -rf /home/zpwei/opensand/test-platform/backend/{paths.py,entity_probe.py,resource_lock.py,scenario_manager.py,scenarios}
rm -f  /home/zpwei/opensand/test-platform/sim-manager
rm -rf /home/zpwei/opensand/test-platform/deploy
# 重启 server
bash /home/zpwei/opensand/test-platform/start.sh 8765
```

## 六、遗留与移交
1. 旧 platform.py 存证于 `.p2-branch/applied-superseded/`（含时间戳，不删除）
2. deploy/ 组件**已就位但未安装**——安装动作属阶段 B（install.sh --no-service）
3. D3 前置（VM 重启）已天然发生，D 阶段直接做 warmup 重建验证
4. 全量页面断言套件与生命周期测试 → D 阶段实体运行后执行

## 七、结论
**阶段 A：PASS**。P2 基线已按批准脚本应用于生产，网管服务在纯净 3.10 下运行，19 API + 46 渲染 + 双口径 CSV 全部通过，实体零触碰，变更全量 MD5 在档，回滚路径明确。

——阶段 A 到此结束，**暂停等待用户验收**。验收通过后进入阶段 B（install.sh --no-service：代理 v1.5.0-p2 重装、sudoers visudo 核验、ip_forward 持久化、.desktop；不启用实体 systemd 自启）。

> AI生成
