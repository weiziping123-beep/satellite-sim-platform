# P3-B 干净 VM 安装与验收极简操作单

> 适用：全新 Ubuntu 22.04.5 VM（推荐 4C/8G，磁盘 ≥80GB）从传输包到全验收。
> 配套文件：`l1-opensand-engine.tar.gz`、`L1-INSTALL-MANIFEST.md`、`whl/`、
> `opensand-p3a-20261127-112738.tar.gz`、`SHA256SUMS`。
> 全部命令按序执行；每步带「通过标准」，不过不进下一步。

## 0. 传输包校验（拷贝进 VM 后第一步）

```bash
cd <传输目录>
sha256sum -c SHA256SUMS          # 全部 OK
```

主包 SHA256（对照）：
- L1：`f4343efad4cf6b5d52cdc720769b21cf07e70eea7dae59e4d3b07c4832275296`
- L2：`c72dede3676d457bb1bd204439a1587a2d2ebc4cadb8c3cf9e7768189476e328`

## 1. VM 基础

```bash
# Ubuntu 22.04.5 LTS；确认内核与模块
uname -r && ip link help >/dev/null && echo iproute2-ok
sudo modprobe veth 2>/dev/null || true; sudo modprobe bridge 2>/dev/null || true
```

通过标准：`ip netns list` 可执行（空列表正常），磁盘 ≥80GB（`df -h /`）。

## 2. L1 安装（OS 依赖 + 引擎 + opensand-network）

```bash
# 2.1 apt 运行依赖（含 P3-B 补充：python3-pip / curl / jq 为平台运行必需）
sudo apt-get update
sudo apt-get install -y python3 python3-pip iproute2 iputils-ping iperf3 sudo \
  curl jq libxml2 libstdc++6 liblzma5 libicu70 zlib1g libunwind8 libgoogle-perftools4

# 2.2 引擎（包内路径 usr/local/…，-C / 直达系统）
sudo tar -xzf l1-opensand-engine.tar.gz -C /
sudo ldconfig

# 2.3 opensand-network 8.2.0（离线 whl，零第三方依赖）
sudo /usr/bin/python3 -m pip install --no-index \
  --find-links whl/ opensand-network==8.2.0

# 2.4 L1 冒烟
opensand -h | head -3
opensand-network --help | head -3
ldd /usr/local/bin/opensand | grep -c "not found"     # 必须 0
ldconfig -p | grep -c libopensand                     # 必须 ≥5
```

通过标准：三条冒烟正常；`not found` 计数为 0；5 个 libopensand 库在 ldconfig 缓存。

## 3. L2 安装（平台 + 服务化）

```bash
# 3.1 服务账号（install.sh 不自建用户，需先建）
sudo useradd --system --no-create-home --shell /usr/sbin/nologin opensand 2>/dev/null || true

# 3.2 解包到标准根
sudo mkdir -p /opt/opensand
sudo tar -xzf opensand-p3a-20261127-112738.tar.gz -C /opt/opensand --strip-components=1
cd /opt/opensand && sudo sha256sum -c MANIFEST.sha256 | grep -v ": 成功$"    # 无输出=83/83 全过

# 3.3 L2/L3 边界补偿（install.sh 不创建/chown 运行目录，此处显式落实）
sudo chown -R opensand:opensand /opt/opensand/var
sudo install -d -o opensand -g opensand /opt/opensand/test-platform/.temp

# 3.4 安装（代理 / sudoers / ip_forward / systemd 单元 / 桌面入口）
cd /opt/opensand/test-platform/deploy
sudo ./install.sh --root /opt/opensand --user opensand

# 3.5 桌面入口恢复为纯浏览器形态（install.sh 会覆写 Exec=warmup.sh；发布形态应为浏览器入口）
DESK="$HOME/.local/share/applications/opensand-console.desktop"
[ -f "$DESK" ] && sed -i 's|^Exec=.*|Exec=xdg-open http://127.0.0.1:8765/v2|; s|^Terminal=.*|Terminal=false|' "$DESK"

# 3.6 启动 Web 服务并验证
sudo systemctl enable --now opensand-platform
systemctl is-active opensand-platform
curl -s -o /dev/null -w "v2 HTTP %{http_code}\n" http://127.0.0.1:8765/v2      # 200
sudo -u opensand sudo -n /usr/local/sbin/opensand-platform-agent selfcheck | head -1   # euid:0
```

通过标准：MANIFEST 全过；服务 active；`/v2` 200；代理 selfcheck 以 euid=0 正常返回
（证明 sudoers 单条 NOPASSWD 生效）；`var/` 属主 opensand；**systemd 仅此一个平台服务**
（`systemctl list-units 'opensand*'` 无任何实体单元）。

## 4. L3 首启（空库/空日志新环境）

```bash
sudo -u opensand /opt/opensand/test-platform/sim-manager precheck   # 只读预检全过
sudo -u opensand /opt/opensand/test-platform/sim-manager warmup     # SAT→GW→ST1→ST2 按序拉起
```

通过标准：warmup 终态 ready；`test-platform/data/testviz.db` 自动新建（空库）；
`var/opensandLogs/` 出现探针 CSV；页面「运行监控」显示真实采集；
**ST-3 不出现在运行列表**（按约定离线，不以虚构数据展示）。

## 5. S1 实机回归（基线场景）

```bash
md5sum /opt/opensand/ethernet2/gw/topology_updated.xml   # d56e947b44d46f43f9cde8bd9cd081d9
md5sum /opt/opensand/ethernet2/gw/profile.xml            # 4a1c08b1a509ddae439fb37b2c4e423b
curl -s http://127.0.0.1:8765/api/v2/scenarios | jq -r '.current'
```

通过标准：两个基线 MD5 一致；scenarios 当前=S1；页面发起一次 ping（st1→gw6）成功且
归档 meta `via_agent=true`；监控曲线有数据。

## 6. S2 实机回归（联合感知场景）

```bash
sudo -u opensand /opt/opensand/test-platform/sim-manager validate S2   # 必须通过
sudo -u opensand /opt/opensand/test-platform/sim-manager apply S2      # 锁+校验+写链+按序重启+探针
curl -s http://127.0.0.1:8765/api/v2/scenarios | jq -r '.current'      # S2
# 还原基线
sudo -u opensand /opt/opensand/test-platform/sim-manager restore --batch <批次> --profile <profile备份>
```

通过标准：validate 通过；apply 后 current=S2、探针 ready、3-12 波形集合生效
（5-12 被拒为正确行为）；restore 后 current=S1 且基线 MD5 不变。

## 7. B3（Z3）代理化 capture_test 实机验收（承诺项）

```bash
cd /opt/opensand/test-platform
sudo /usr/bin/python3 collector/capture_test.py ping st1 gw6 2 '' normal
sudo /usr/bin/python3 collector/capture_test.py iperf3_tcp st1 gw6 2 '' normal
/usr/bin/python3 backend/ingest.py        # 归档导入（幂等）
```

通过标准：两条测试 exit_code=0；meta.json `via_agent=true`；归档落
`var/archive/tasks/`；页面「测试管理」可见；iperf3 结果有真实吞吐；
另测一条非法目标（如 192.168.63.99）——**如实拒绝**（exit_code=-1 + notes），不虚构。

## 8. VM 重启恢复验证（交付关键项）

```bash
sudo reboot
# —— 重启后 ——
systemctl is-active opensand-platform       # active（systemd 自启仅 Web 服务）
ip netns list                                # 空（netns 重启即失，属设计事实）
cat /proc/sys/net/ipv4/ip_forward            # 1（sysctl.d 持久化）
sudo -u opensand /opt/opensand/test-platform/sim-manager warmup   # 按序重建并拉起
md5sum /opt/opensand/ethernet2/gw/topology_updated.xml           # 仍 d56e947b…
ls /opt/opensand/var/archive/tasks | head                        # 重启前归档仍在（L3 持久）
```

通过标准：Web 自启；ip_forward=1；warmup 后实体恢复、探针 ready；
基线 MD5 与重启前一致；var/ 数据与归档零丢失；页面可用。

## 9. 通过标准总表

| 阶段 | 判定 |
|---|---|
| L1 | 三条冒烟 + ldd 0 not-found + 库缓存 5 条 |
| L2 | MANIFEST 83/83 + 服务 active + `/v2` 200 + 代理 selfcheck euid=0 + 无实体自启单元 |
| L3 | 空库自建 + 探针 CSV 生成 + ST-3 不虚构 |
| S1 | 基线 MD5 + current=S1 + ping 经代理成功 |
| S2 | validate/apply/restore 全过 + 3-12 生效 + 5-12 拒 |
| B3 | capture_test 双测 exit 0 + via_agent + 拒绝场景如实记录 |
| 重启 | Web 自启 + ip_forward=1 + warmup 重建 + 数据零丢失 |

## 10. 已知边界与补偿（本操作单已包含补偿步骤）

1. `install.sh` 不创建服务账号 → 步骤 3.1 先建 `opensand` 用户
2. `install.sh` 不创建/chown `var/` 与 `test-platform/.temp` → 步骤 3.3 显式落实
3. `install.sh` 会把桌面入口 Exec 覆写为 `warmup.sh` → 步骤 3.5 恢复浏览器入口
   （规避登录用户无特权链时误点失败；建议后续版本在 install.sh 内条件化）
4. 依赖清单以本操作单为准：在封版 `docs/L1-依赖清单.md` 基础上**增补 `python3-pip`、
   `curl`、`jq`**（sim-manager 脚本硬依赖 curl+jq）

## 11. 回滚

- 单组件：代理/sudoers 按 `.bak-<时间戳>` 还原；场景用 restore 备份链
- 整平台：保留 `/opt/opensand/var/`，替换回旧 L2 目录即可（用户资产不动）
- 全清：`systemctl disable --now opensand-platform` 后再处理文件（先备份 var/）

> AI生成