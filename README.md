# satellite-sim-platform

基于 [OpenSAND](https://www.opensand.org/) 的 **DVB-RCS2 卫星通信仿真与网管平台**。在上游仿真器（卫星 / 网关 / 终端三实体协议栈仿真）之上，自研了一套 Web 网管控制台，实现全网运行态势监控、DAMA 多载波资源调度观测、载波参数配置、终端生命周期管理与视频链路传输对比。

上游 OpenSAND 组件遵循 GNU GPLv3 / LGPLv3 许可证；本仓库中的自研部分（`test-platform/`、`ethernet2/`）可按需选择许可。

## 平台功能

| 模块 | 说明 |
|---|---|
| 运行总览 | 全网 KPI、卫星链路拓扑（实时代码判据）、实时事件流 |
| DAMA 资源调度 | 前向 / 返向载波容量、时隙分配、MODCOD（ACM）闭环、终端分配与迁移观测 |
| 参数配置 | 前向 / 返向载波带宽、滚降、波形组、分组、终端分组绑定（validate → 自动备份 → 原子写） |
| 终端生命周期 | 终端注册表、创建 / 删除、netns 补建、重启恢复计划、操作审计 |
| 测试 | netns 内 ICMP ping / UDP 打流任务（按 PID 精确回收，零残留） |
| 视频链路传输对比 | 任意终端间视频流（ST↔ST / ST↔GW），多档压缩策略，实测帧率 / 码率 / 帧龄 / 卫星时延，拥塞时发射端本地预览不受牵连 |

## 安装流程

### 1. 编译安装上游仿真器

各组件构建方式不同（autotools / Python / CMake），按类型处理：

```bash
# autotools 组件（仿真器核心、配置工具、实时内核模块）
cd opensand-core && ./autogen.sh && ./configure && make && sudo make install
cd opensand-conf && ./autogen.sh && ./configure && make && sudo make install
cd opensand-rt   && ./autogen.sh && ./configure && make && sudo make install   # 需内核头

# Python 组件（网络管理 CLI；系统 Python 3.10+）
cd opensand-network && pip install .

# CMake 组件（RLE 低速率封装库）
cd librle && mkdir -p build && cd build && cmake .. && make && sudo make install
```

编译细节见 `opensand-packaging/README.md`（Compilation Manual）；物理层信道插件已内置于 opensand-core。

### 2. 安装特权代理（root）

控制台经此受限代理执行实体启停、netns 建删等特权操作（动作白名单、无 eval、只按 PID 回收）。
**代理安装必须注入项目根路径**（安装到 /usr/local/sbin 后无法按相对路径推断 ethernet2/），
推荐走平台安装脚本（幂等：自动备份 + 注入 ROOT + 写 sudoers 单条授权）：

```bash
sudo test-platform/deploy/install.sh --root <项目根绝对路径> --user <运行用户> [--no-service]
```

或手工两步（ROOT 注入这步不可省，否则 agent 报 ROOT_DIR invalid）：

```bash
sed "s|^_P2_ROOT_DIR__=.*|_P2_ROOT_DIR__=\"<项目根绝对路径>\"|" \
    test-platform/collector/agent.sh > /tmp/agent.$$
sudo install -o root -g root -m 0755 /tmp/agent.$$ /usr/local/sbin/opensand-platform-agent
echo "<user> ALL=(root) NOPASSWD: /usr/local/sbin/opensand-platform-agent" | sudo tee /etc/sudoers.d/opensand-agent
```

### 3. 配置并启动实体

`ethernet2/` 是平台拓扑配置（SAT / GW / ST 的 XML 拓扑、载波参数、雨衰剖面），按本机网络修改后：

- 控制台「一键预热」：自动建 netns → 按 SAT→GW→ST 顺序启动 → 登录校验 → ping 冒烟
- 或手动按 `ethernet2/` 配置启动（需要 root）

### 4. 启动网管控制台

```bash
cd test-platform
./start.sh          # 默认端口 8765，浏览器打开 http://127.0.0.1:8765
```

控制台零外部网络依赖（Python 标准库；前端图表组件 ECharts 本地内联），普通用户即可运行；实体未运行时控制台如实显示离线，绝不为演示伪造在线。

## 目录导览

```
test-platform/     自研网管控制台（后端 backend/ · 前端 frontend/ · 特权代理 collector/）
ethernet2/        平台拓扑与业务配置（SAT/GW/ST 实体目录 + 载波 / 雨衰 XML）
docs/             平台设计文档（终端生命周期、DAMA UI、载波策略、标准化交付方案等）
opensand-core/    上游仿真器核心（GPLv3，含编译说明）
opensand-conf/    上游配置工具
opensand-network/ 上游网络管理 CLI
opensand-rt/      上游实时内核模块源码
opensand-deploy/  上游 Web 部署
opensand-plugins/ 上游 encapsulation 插件（物理层信道插件内置于 core）
librle/           上游 RLE 低速率封装
```

## 环境要求

- Linux（netns / veth / tap 命名空间特性），实体启停需 root（经代理）
- Python 3.10+（控制台，仅标准库）
- 实体进程按真实时间运行，监控数据为实测值（探针 CSV），缺失如实标注

