# P3-A 封版执行与验收报告

- 执行日期：2026-11-27
- 依据批复：B1=X2 / B2=Y2 / B3=Z3 / B4=W2 / B5=V1；A 类整体批准（A4 硬约束）；C 类按草案 + 3 项修正
- 执行范围红线：除 B4（已批 root 归档动作，实测见 §七）外，全部改动仅在 `.p3-staging/` 工作副本；生产文件、S1 基线、生产特权代理零触碰；未启停任何引擎实体、未重启 VM、未删除任何历史数据
- 状态：**7 项修复完成且测试全绿；Release Bundle 产出并通过端到端验证；B4 归档已完成（实测证据见 §七）；现暂停等待 P3-A 终验**

---

## 一、执行摘要

| 交付项 | 结果 |
|---|---|
| A 类 7 项修复（A2/A3/A4/A5/A6/B1/B2） | 全部完成，**95 项断言全绿**（10+7+11+21+22+24） |
| Release Bundle | `opensand-p3a-20261127-112738.tar.gz`（812K，83 文件 + 3 符号链接），SHA256 `c72dede3676d457bb1bd204439a1587a2d2ebc4cadb8c3cf9e7768189476e328`，解包验证 83/83 |
| L2/L3 目录解耦（修正②） | `var/` 结构 + 3 符号链接（零代码改动），写入穿透验证通过 |
| L1 依赖核全（修正③） | ldd 收敛定稿（**boost 核销**）；共享配置目录实测不存在（自包含） |
| 生产终态 | S1 基线一致、实体 0、netns 0、锁空闲、8765 服务在线、代理 v1.5.0-p2 零触碰（实测） |
| B4 归档 | **已完成**：`test.20261127-133700.db`（0 字节）实测在 `/opt/opensand-archive/db/`，源位置已空，只移未删 |

---

## 二、A 类修复执行明细（7 项 + 测试证据）

| 项 | 文件（release 树） | 修复内容 | 测试 |
|---|---|---|---|
| A2 | deploy/install.sh | 覆盖既有 sudoers 前自动 `cp -a .bak-<时间戳>` 备份 | test_a2.sh **10/10** |
| A3 | deploy/archive-legacy.sh | 活动日志误归档缺陷：`exit 0→continue` + 进程替换 `while done < <(find…)` + 计数修正 | test_a3.sh **7/7**（旧版对照 0 归档确证缺陷） |
| A4 | backend/scenario_manager.py | rmc 语境判定（复用 `_adv_switch`）：**凡当前或目标场景 rmc=true 无条件拒绝 5-12**；S1 基线语境放行附说明；写链常量检查不削弱 | test_a4.sh **11/11** |
| A5 | sim-manager | warmup 终态判定必现缺陷根因：旧版拿 `.status` 与字面量 `"ready"` 比较（status 取值集不含 ready，`ready` 为独立布尔字段）→ 改用 `.ready==true` + failed/partial 快速失败 + 超时 warmup.log 复核兜底 | test_a5a6.sh **21/21**（六场景 + 旧版必现超时对照） |
| A6 | sim-manager | 锁残留（与 A5 同源）：全局 `trap 'lock_release' EXIT` + `trap INT TERM` + `die` 内静默释放 | （与 A5 同套 21/21） |
| B1 | collector/agent.sh | **v1.6.0-p3**：新增 `del-entity-netns`——硬编码白名单仅 `sat0|gw6`、删除前强制校验实体引擎进程为 0（全进程表扫描 + netns 内双保险）、只清本 netns 与 dev_lo_/emu_lo_ 对端、12 动作口径全量同步 | test_b1.sh **22/22** |
| B2 | collector/capture_test.py | 代理化：ping/iperf3 全经 `test-ping/test-server/test-client/test-stop` 白名单动作（`sudo -n` + `OPENSAND_AGENT` 可注入）；`iperf3_client.txt` 文本归档（ingest 兜底链兼容）；meta 新增 `via_agent`/代理形态 `command`；代理拒绝如实记 `exit_code=-1` + notes；finally 幂等 `test-stop` | test_b2.sh **24/24** |

发布树 agent.sh 与测试沙盒版唯一差异为第 67 行 `require_root` 测试桩（测试必要替换，test_b1.sh 另对**未替换版本**单独验证真实 root 门控）；发布树内 `require_root` 门控完好。

## 三、B2 测试装置缺陷（本轮发现与修复）

首轮 B2 测试 16/24。归档 meta.json 全部出现 `"notes": "agent 拒绝: sudo: 需要密码"`——
根因：test_b2.sh 装置段 `printf` 写入 `$SB/bin/fake-sudo` 而 `chmod` 作用于 `$SB/bin/sudo`（不存在），
PATH 注入失效，子进程命中**真实 /usr/bin/sudo**（非白名单命令无免密 → 拒绝）。

值得记录：该缺陷反而从侧面验证了 B2 的**错误路径设计正确**——真实 sudo 拒绝被如实记录
（exit_code=-1 + notes），归档完整生成、脚本不崩溃。修正文件名后 24/24 全绿。

## 四、B 类批复落实状态

- **B1=X2**：已实现（v1.6.0-p3，硬编码白名单 + 进程 0 强制校验 + 12 动作口径），22/22
- **B2=Y2**：已实现（零新增特权面），24/24
- **B3=Z3**：当前生产 S1 终态不再折腾；**代理化 capture_test + 归档链实机验收并入 P3-B 干净 VM**（见 §九）
- **B4=W2**：已完成（§七，只移不删，实测在归档区）；发布包已排除 `data/test.db`
- **B5=V1**：封版不含会话留存/快照特性，留作 L2 后续独立升级包

---

## 五、C 类打包交付

### 5.1 发布包

- 路径：`/home/zpwei/opensand/.p3-staging/releases/opensand-p3a-20261127-112738.tar.gz`
- 校验：`sha256sum -c opensand-p3a-20261127-112738.tar.gz.sha256`（c72dede3…86e328）
- 构建：`build-bundle.sh` 可重复执行（9 步，内置排除终检/语法扫描/符号链接冒烟，任一失败即停）
- 内容：83 文件（MANIFEST.sha256 全量 SHA256）+ 3 符号链接（RELEASE-SYMLINKS.txt）
  + VERSION / RELEASE-NOTES.md / docs×4（部署指南/操作手册/场景说明/L1-依赖清单）
- 端到端验证：解包后 tar 校验 ✓、符号链接原样且指向正确 ✓、三链写入穿透 var/ ✓、**MANIFEST 83/83 ✓**

### 5.2 L2/L3 解耦（批复修正②，零代码改动）

```
test-platform/data  -> ../var/data         （锁/库/参数备份：sim.lock、testviz.db 自建、param-backups）
test-platform/archive -> ../var/archive     （测试归档 tasks + 终端生命周期 terminals）
opensandLogs        -> var/opensandLogs     （引擎日志与探针 CSV；代码读取基准在根级，方案草图位置有误已按代码实况实施）
```

升级时只替换 L2（test-platform/ethernet2/docs），`var/` 用户资产原样保留。

### 5.3 发行形态转换（打包期在 bundle 副本完成，release 源树保持本机口径）

1. **生成产物路径重定位**（6 文件，RELOCATED.md5list 随包）：5 个 `infrastructure_updated.xml`
   的 `<path_local>` 与 `st1/profile.xml` 的 `file_attenuation_file` 系 **P2 改造前旧 Makefile
   烘焙的 `/home/zpwei/opensand` 绝对路径**——干净 VM 上会写日志到不存在路径。已在 bundle 内
   重定位为 `/opt/opensand` 并逐一验证 XML 可解析；非标准根部署时按 docs 用 `make generate-xml`
   （P2.1 根自动推断）重新生成即可。S1 基线口径文件（gw topology/profile）不含路径项，**MD5 口径不变**。
2. **身份与文案中性化**：install.sh 注释示例（`--root /opt/opensand --user opensand`）、
   agent.sh sudoers 示例注释、entity_probe.py 诊断文案（"zpwei 可写"→"普通用户可写"）、
   前端 dama-note 探针安装指引（引用的 `.temp` 脚本不随包分发，改为指向运维文档）——
   bundle 内 `/home/zpwei` 与 `zpwei` 双清零（build 脚本硬校验）。
3. **前缀碰撞陷阱**（记录）：config_gen.py 历史注释含 `/home/zpwei/opensandLogs`（无 `/opensand` 段），
   是主替换规则的**前缀**，统一 sed 会误产 `/opt/opensandLogs`——已单独处理。

### 5.4 systemd 红线（批复修正①）

`opensand-platform.service` 仅托管 8765 Web 服务（User=opensand）；单元注释明文承诺
"绝不自动启动任何场景"；SAT/GW/ST 实体仅可经页面按钮 / sim-manager CLI 主动发起。
`.desktop` 已按 C1 改为**纯浏览器入口**（`xdg-open http://127.0.0.1:8765/v2`，无特权链），
原版备份 `RECOVERY/opensand-console.desktop.pre-c1`。

### 5.5 L1 依赖核全（批复修正③，实测）

- **libboost 核销**：引擎二进制 + 全部 5 个自研 .so 的 ldd 并集**不含任何 boost 运行库**——
  草案中"按 ldd 收敛"一项收敛完毕，干净 VM 无需安装 boost
- **共享配置目录**：`/usr/lib/opensand`、`/usr/share/opensand`、`/etc/opensand` 均不存在，
  全盘无 `.xsd`——OpenSAND 配置完全自包含项目树，打包无需迁移系统目录
- **插件目录**：13 族实测在位；发现 1 个历史残留
  `libopensand_gse_encap_plugin.so.0.0.0.bak-20261021-154135` → **P3-B 制作镜像时归档至
  `/opt/opensand-archive/libs/`，不随镜像分发**（同批归档建议含
  `/usr/local/lib/opensand-backup/`、`/usr/local/lib/opensand-bak-archive/`）
- **opensand-network 8.2.0 为 pip 包**：离线 VM 需提前 `pip3 download opensand-network==8.2.0
  -d whl/` 备齐（含声明依赖）后离线安装
- 全部结论固化于发布包 `docs/L1-依赖清单.md`

---

## 六、生产终态复核（2026-11-27 全部只读实测）

| 项 | 实测 | 判定 |
|---|---|---|
| S1 基线 gw/topology_updated.xml | MD5 `d56e947b44d46f43f9cde8bd9cd081d9` | ✓ 口径一致 |
| S1 基线 gw/profile.xml | MD5 `4a1c08b1a509ddae439fb37b2c4e423b` | ✓ 口径一致 |
| 引擎实体进程 | 0 | ✓ |
| netns | 0（空） | ✓ |
| 8765 Web 服务 | 运行中（PID 6891，`/v2` 与关键 API 200） | ✓ |
| 资源锁 | `{"holder": null}` | ✓ 空闲 |
| 生产特权代理 | selfcheck 实测 `version 1.5.0-p2`（staging 的 v1.6.0-p3 **未装生产**） | ✓ 零触碰 |
| ip_forward | `1` 且 `/etc/sysctl.d/99-opensand-forward.conf` 在位 | ✓ **跨重启持久化实战验证** |

附注：机器于今晨 08:25:56 重启（上轮会话遗留的 server 进程随之消失、netns 因重启清空）。
本轮仅按标准幂等方式恢复 Web 服务（`start.sh 8765`，非实体操作，未触碰任何引擎）——
重启恰好实证了 P2.3 ip_forward 持久化交付有效。ST-3 按约定保持离线（netns 0 下天然离线，无虚构数据）。

## 七、B4 归档执行结果（已完成，实测）

归档区为 root:root，经您终端 sudo 执行幂等脚本完成（pkexec 通道两轮超时后的标准兜底）：

- 归档实测：`/opt/opensand-archive/db/test.20261127-133700.db`（0 字节，2026-11-27 13:37，mv 保留属主 zpwei）
- 源位置实测：`test-platform/data/test.db` 已不存在；data/ 其余文件（testviz.db 活动库、sim.lock、param-backups 等）原样未动
- 方式：只移不删（W2 批复）；发布包排除清单已含 `data/test.db`
- 恢复命令（如需还原）：`sudo mv /opt/opensand-archive/db/test.20261127-133700.db /home/zpwei/opensand/test-platform/data/test.db`

## 八、回退方法

| 层级 | 方法 |
|---|---|
| 7 项修复（单文件） | `RECOVERY/` 对应 `*.pre-*` 原版拷回 release 树（7 份备份 MD5 齐备：agent.sh.pre-b1 `5a2b…`、archive-legacy.sh.pre-a3 `4f36…`、capture_test.py.pre-b2 `fcbf…`、install.sh.pre-a2 `cbda…`、opensand-console.desktop.pre-c1 `aed2…`、scenario_manager.py.pre-a4 `6b2d…`、sim-manager.pre-a5a6 `f5a3…`） |
| 发布包 | 保留旧版 `var/`，替换回旧版 L2 目录即可（用户资产不受影响） |
| 安装产物 | install.sh 自动备份 `.bak-<时间戳>`（代理与 sudoers 各自同目录还原） |
| 场景基线 | `sim-manager restore --batch <批次> --profile <profile备份>` |

---

## 九、P3-B 干净 VM 安装部署手册（草案）

> 目标：全新 Ubuntu 22.04.5 VM 从零部署本发布包并完成 L1/L2/L3 分层验收；
> 含 B3（Z3）承诺的代理化 capture_test + 归档链实机验收。

### 9.1 前置归档（本机，制作镜像/迁移前）

1. `/usr/local/lib/opensand-backup/`、`/usr/local/lib/opensand-bak-archive/`、
   插件 `.bak-20261021-154135` → 归档 `/opt/opensand-archive/libs/`（只移不删）
2. 确认 `/opt/opensand-archive/`（bin-backups/db/logs/tasks）不随镜像分发

### 9.2 L1 安装（干净 VM）

```bash
# ① apt 依赖（ldd 收敛口径）
sudo apt-get install -y python3 iproute2 iputils-ping iperf3 sudo \
  libxml2 libstdc++6 liblzma5 libicu70 zlib1g libunwind8 libgoogle-perftools4
# ② OpenSAND C++ 组件（当前为源码编译产物，迁移 /usr/local/bin/opensand、
#    /usr/local/lib/libopensand_{conf,dama,plugin,rt,output}.so.0*、
#    /usr/local/lib/opensand/plugins/ 13 族——排除 .bak 残留）
# ③ opensand-network：离线 whl 安装（pip3 download opensand-network==8.2.0 备包）
pip3 install --no-index --find-links whl/ opensand-network==8.2.0
# ④ 引擎冒烟：opensand --help；ldd 全解析（无 "not found"）
```

### 9.3 L2 部署

```bash
sudo mkdir -p /opt/opensand
sudo tar -xzf opensand-p3a-20261127-112738.tar.gz -C /opt/opensand --strip-components=1
cd /opt/opensand/test-platform/deploy
sudo ./install.sh --root /opt/opensand --user opensand    # 发布形态：systemd 托管 Web 服务
sha256sum -c /opt/opensand/MANIFEST.sha256                 # 应 83/83
```

### 9.4 首启与分层验收矩阵

| 层 | 组成 | 最小验收 |
|---|---|---|
| L1 | OS+apt+内核模块+引擎+库+插件+opensand-network | `opensand --help` 可跑；opensand-network 可执行；ldd 全解析 |
| L2 | test-platform+agent v1.6.0-p3+sudoers+sysctl 持久化+systemd+.desktop+S1 基线 | install.sh 全绿 → `sim-manager precheck` → `warmup` 探针 ready → 页面可开 |
| L3 | var/ 空结构（testviz.db 自动建、param-backups 空、opensandLogs 空结构） | 首次 ingest/监控/测试流正常；数据缺失如实显示 |

```bash
/opt/opensand/test-platform/sim-manager precheck
/opt/opensand/test-platform/sim-manager warmup      # SAT→GW→ST 按序；ST-3 不拉起
# 浏览器 http://127.0.0.1:8765/v2 —— 运行监控出现真实采集数据
```

### 9.5 B3（Z3）承诺项：代理化 capture_test 实机验收

```bash
# 经白名单代理真实执行（IP 白名单与 sudoers 生效为前提）
cd /opt/opensand/test-platform
sudo /usr/bin/python3 collector/capture_test.py ping st1 gw6 2 '' normal
sudo /usr/bin/python3 collector/capture_test.py iperf3_tcp st1 gw6 2 '' normal
python3 backend/ingest.py        # 归档扫描导入（幂等）
```

验收点：meta.json `via_agent=true`、exit_code 真实、归档落 `var/archive/tasks/`、
页面「测试管理」可见任务；ST-3 离线不虚构数据；拒绝场景（非法 IP）如实 exit_code=-1。

### 9.6 P3-B 出口条件

L1/L2/L3 矩阵全绿 + 9.5 实机验收通过 → 制作 OVA 镜像（不含归档区/历史库/`.bak`）→ 新 VM 全链路复验。

---

## 十、红线遵守声明

- 全程未修改生产文件（生产代理实测仍 v1.5.0-p2；S1 基线 MD5 口径一致）
- 未启停任何引擎实体、未重启 VM（今晨重启发生在会话外）；仅按标准幂等方式恢复 8765 Web 服务（非实体操作）
- 未删除任何数据（B4 归档为"只移不删"，实测文件完好存于归档区；其余历史库/备份原样在位）
- 测试沙盒与生产隔离；为跑测试未动生产实体

## 十一、待您事项

1. **P3-A 终验**：审阅本报告与发布包；批准后 P3-A 封版生效，P3-B（干净 VM/OVA）依 §九 手册推进

> AI生成
