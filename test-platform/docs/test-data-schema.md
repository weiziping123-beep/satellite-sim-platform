# 测试数据结构设计（test-data-schema）

> 阶段 0 产出 | 2026-10-10 | 实现：SQLite（Python sqlite3 标准库）
> 设计原则：原始数据永不改写、展示值可复算、失败三分类、与 OpenSAND 核心完全解耦（本库独立于 opensandLogs 与 ethernet2/，只读引用）。

---

## 1. 总体存储布局

```
/home/zpwei/opensand/test-platform/          ← 平台独立目录（与 OpenSAND 源码/配置/日志解耦）
├── docs/                                    ← 本设计文档组
├── backend/                                 ← Web 后端（Python 3 标准库）
├── frontend/                                ← 静态前端（HTML/CSS/JS + 本地 ECharts）
├── collector/                               ← 受限采集代理（白名单命令封装，root 授权后启用）
├── data/
│   └── testviz.db                           ← SQLite（任务/指标/事件索引与解析结果）
└── archive/                                 ← 原始文件库（只追加，永不改写）
    └── tasks/{task_id}/
        ├── meta.json                        ← 任务元数据（同 DB 副本，便于脱离平台阅读）
        ├── iperf3_client.json               ← iperf3 JSON 原文
        ├── iperf3_server.txt                ← server 端文本（UDP 丢包/抖动 receiver 视角必须）
        ├── ping_raw.txt                     ← ping 原文
        ├── collector.log                    ← 采集过程日志（含命令、退出码、耗时）
        ├── csv_window/{gw6,st1,st2}.csv     ← 测试时间窗 CSV 快照（含表头）
        ├── syslogs_slice/                   ← 相关实体 .log 切片
        └── parser_version.txt               ← 解析规则版本号
```

- 归档规则：`task_id` 采用 `T{yyyymmdd}-{hhmmss}-{seq}`（本地时区，秒级防重）；目录创建后**只写不删不改**
- CSV 窗口快照定义：`[task.t_start - 5s, task.t_end + 5s]`（两端 padding 补偿管道效应；GW 取 1Hz 全行，ST 取 53ms 原始行并额外生成 1s 聚合副本 `*_1s.csv`——聚合规则见 §4.3）

## 2. SQLite 表结构（DDL）

### 2.1 测试任务 `test_task`
```sql
CREATE TABLE test_task (
  task_id        TEXT PRIMARY KEY,           -- T20261010-174530-001
  test_kind      TEXT NOT NULL,              -- 'ping' | 'iperf3_tcp' | 'iperf3_udp'
  src_entity     TEXT NOT NULL,              -- 'st1' | 'st2' | 'gw6'（白名单枚举）
  dst_entity     TEXT NOT NULL,              -- 同上，且 <> src_entity
  params         TEXT NOT NULL,              -- JSON：{"duration_s":10} 或 {"duration_s":8,"rate_mbps":2.0}
  status         TEXT NOT NULL,              -- 状态机见 §4.1
  result         TEXT,                       -- 终态分类：'pass'|'fail_metric'|'fail_process'|'fail_collect'|'cancelled'|NULL
  t_start        TEXT NOT NULL,              -- 实际开始（本地 ISO8601 'YYYY-MM-DD HH:MM:SS.mmm'，与CSV对齐）
  t_end          TEXT,                       -- 实际结束（同上；iperf3 取 sender seconds 口径并另存 receiver 秒数）
  t_end_receiver TEXT,                       -- TCP/UDP receiver 视角结束时刻（管道效应，可为 NULL）
  trigger_mode   TEXT NOT NULL DEFAULT 'manual', -- 'agent'（平台发起）| 'manual'（人工执行后登记）
  exit_code      INTEGER,                    -- 测试命令退出码（ping/iperf3）
  archive_dir    TEXT NOT NULL,              -- archive 相对路径
  notes          TEXT,                       -- 操作者备注
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
```

### 2.2 任务结果摘要 `test_task_summary`（每任务一行，面向列表页）
```sql
CREATE TABLE test_task_summary (
  task_id        TEXT PRIMARY KEY REFERENCES test_task,
  -- TCP
  tcp_bps_sender   REAL,  tcp_bps_receiver REAL,  tcp_retransmits INTEGER,
  tcp_bytes        INTEGER,
  -- UDP
  udp_bps          REAL,  udp_jitter_ms    REAL,
  udp_lost         INTEGER, udp_total INTEGER, udp_loss_pct REAL,
  -- ICMP
  rtt_min_ms REAL, rtt_avg_ms REAL, rtt_max_ms REAL, rtt_mdev_ms REAL,
  pkt_sent INTEGER, pkt_recv INTEGER, icmp_loss_pct REAL, icmp_errors INTEGER,
  -- 派生
  achievement_pct REAL,           -- 吞吐达成率（UDP）
  stability_cv_pct REAL,          -- 逐秒吞吐变异系数
  summary_json     TEXT NOT NULL  -- 全量摘要 JSON（冗余列，防 schema 变更丢精度）
);
```

### 2.3 时序指标点 `metric_point`（原始→单位规范化）
```sql
CREATE TABLE metric_point (
  task_id   TEXT NOT NULL,        -- NULL=平台自主采集（基线监控），非测试窗口
  ts        TEXT NOT NULL,        -- 本地时间戳与 CSV/任务对齐
  entity    TEXT NOT NULL,        -- 'gw6'|'st1'|'st2'|'biz'（业务层）
  metric    TEXT NOT NULL,        -- 指标名，规范见指标字典§4（biz.tcp.bps_sender 等）
  value     REAL,                 -- NULL 允许（保留 CSV 空值语义）
  unit      TEXT NOT NULL,        -- 'bit/s'|'ms'|'%'|'count'|'modcod'...
  src_col   TEXT,                 -- 来源溯源：CSV列名 / JSON路径（复算入口）
  CONSTRAINT pk_metric PRIMARY KEY (task_id, ts, entity, metric)
);
CREATE INDEX idx_metric_ts ON metric_point(entity, metric, ts);
```

### 2.4 网元指标窗口（快照型，避免重复解析 CSV）
```sql
CREATE TABLE csv_probe_row (     -- 测试窗口内网元原始行（1s 聚合后）
  task_id TEXT NOT NULL,
  ts      TEXT NOT NULL,
  entity  TEXT NOT NULL,
  raw     TEXT NOT NULL,         -- 原始分号行（原样保存，可全文复算）
  parsed  TEXT NOT NULL,         -- JSON：{列名→值}，空值保留 null
  PRIMARY KEY (task_id, ts, entity)
);
```

### 2.5 异常事件 `anomaly_event`
```sql
CREATE TABLE anomaly_event (
  event_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  entity    TEXT NOT NULL,        -- 'gw6'|'st1'|'st2'|'sat0'
  level     TEXT NOT NULL,        -- 'EVENT'|'WARNING'|'ERROR'|'CRITICAL'
  category  TEXT NOT NULL,        -- 日志分类（dvb.scheduling / lan_adaptation.downward.rt ...）
  pattern   TEXT NOT NULL,        -- 归一化事件模式：multicast_sched_fail|tal_id_missing|fifo_sched_fail|tap_event_fail|ncc_reboot|logon|schema_validity|other
  is_transient INTEGER DEFAULT 0, -- 1=已知瞬态（如 init 窗口 tap 错误：进程启动后≤5s 且不重现）
  task_id   TEXT,                 -- 关联任务（可空=平台自主巡检发现）
  raw_line  TEXT NOT NULL,        -- 日志原文行
  file_path TEXT NOT NULL         -- 来源日志文件
);
```

### 2.6 实体与环境快照 `topology_snapshot`
```sql
CREATE TABLE topology_snapshot (
  snap_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL,
  entities   TEXT NOT NULL,      -- JSON：[{kind:'sat'|'gw'|'st', id, netns, tap_ip, emu_ip, pid, proc_alive}]
  discovered_from TEXT NOT NULL, -- 'ethernet2_dirs'|'ip_netns_list'|'ps'（自动发现，非硬编码）
  notes      TEXT
);
```
> 实体清单每次平台启动与每次测试前**重新发现**（目录枚举 + netns + 进程三源核对），保证终端扩容后无需改代码。

## 3. meta.json 结构（任务归档内的人类可读副本）
```json
{
  "task_id": "T20261010-174530-001",
  "test_kind": "iperf3_tcp",
  "src_entity": "st1", "dst_entity": "gw6",
  "src_addr": "192.168.63.1", "dst_addr": "192.168.63.6",
  "params": {"duration_s": 10},
  "command": ["iperf3", "-c", "192.168.63.6", "-t", "10", "-J"],
  "t_start": "2026-10-10 17:45:30.100", "t_end": "2026-10-10 17:45:40.350",
  "status": "done", "result": "pass",
  "exit_code": 0,
  "files": {
    "iperf3_client.json": {"sha256": "...", "bytes": 7729},
    "csv_window/gw6.csv": {"sha256": "...", "rows": 21}
  },
  "parser_version": "1.0.0",
  "topology_snapshot_id": 17
}
```

## 4. 关键语义规则（平台实现必须遵守）

### 4.1 任务状态机
```
created → running → {done | fail_process | fail_collect | cancelled}
done → result ∈ {pass | fail_metric}   （业务判定与执行成功分离）
```
- `fail_process`：测试命令非零退出/被 kill/超时无输出（例：server 未启动、参数非法）
- `fail_collect`：命令疑似执行但原始文件缺失/JSON 解析失败/CSV 窗口为空
- `fail_metric`：**执行与采集全部成功**，但结果没达标（如丢包率>阈值、UDP 实测<目标速率的 X%）
- 阈值在 `params` 中可选传入，缺省用平台预设（`ping loss>0%`、`udp 达成率<80%` 判 fail_metric——阈值配置化，不写死代码）

### 4.2 时间与单位
- 全链路时间统一本地时区字符串 `YYYY-MM-DD HH:MM:SS.mmm`（与 OpenSAND CSV 完全一致，避免时区换算错误；epoch 值仅在 metric_point.value 特殊指标保留）
- iperf3 `start.timestamp.time` 为 GMT（实测样本 "Sat, 10 Oct 2026 09:36:49 GMT" 对应本地 17:36:49，偏移 +8h），**入库时必须转换为本地并与任务 t_start 校验**（误差 >2s 记 collect 告警）
- 单位规范化：CSV 吞吐 Kbits/s→存 `value` 原值 + `unit:'Kbit/s'`；展示层再换算 Mbps（换算在视图，不在入库——避免精度与口径漂移）

### 4.3 ST 53ms→1s 聚合规则（多终端对齐）
- 数值型速率（吞吐/请求速率）：秒窗口内**非空值平均**
- 计数型（队列包数）：秒窗口内**最后非空值**（水位语义）
- 计数增量型（丢包累计若有）：秒窗口**最大值-最小值**（本期 CSV 实测均为速率/水位，此规则预留）
- 秒窗口无任何非空值 → 该秒记录 NULL（**禁用前值填充**，防止制造假数据）；聚合副本保留 `*_raw.csv` 中原始空值语义

### 4.4 复算与追溯要求
- 每个 `test_task_summary` 值必须可由：`archive/tasks/{id}/` 原始文件 + `parser_version` 的解析规则 100% 复算（验收 V3 的依据）
- 解析器版本变更必须递增版本号并保留旧版解析函数（重新入库生成新 summary 表字段，旧值不覆盖——用 `summary_json` 全量 JSON 兜底）
- metric_point.src_col 与 csv_probe_row.raw 双保留：列名级 + 原始行级两级溯源

## 5. 受限采集代理（collector/，阶段2落地清单）
**问题**：`ip netns exec` 需 root；Web 后端绝不 root 运行（安全红线）。
**方案**：独立脚本 + sudoers 精确 NOPASSWD 白名单（用户一次性授权落地）：

```
# /etc/sudoers.d/testviz-collector（示意，落地时与用户确认后添加）
zpwei ALL=(root) NOPASSWD: /home/zpwei/opensand/test-platform/collector/run-test.sh
```

`run-test.sh` 内部自校验（**所有参数必须通过脚本内白名单**，即使拿到 sudo 调用权也无法执行任意命令）：
1. argv 数量固定（≤6）；`kind ∈ {ping,iperf3_tcp,iperf3_udp}` 硬编码映射
2. `src/dst ∈ {st1,st2,gw6}`（该清单由 topology_snapshot 动态生成并签名至脚本变量，**扩容终端=更新该清单文件**，平台不重启）
3. `duration ∈ {3,5,10,30,60}`、`rate ∈ {0.5,1,2,5}` 数字正则白名单
4. 只调用固定三模板（ping 模板、iperf3 -s -1 模板、iperf3 -c 模板），参数位置注入（数组 exec，不进 shell）
5. 输出只写 `archive/tasks/{task_id}/`；运行前 `pgrep -c iperf3` 查重（防并发），server 用 `-1` 单次自灭
6. 全程 stdout/stderr 落 collector.log（含命令、退出码）；超时硬熔断（duration+30s 后 SIGKILL）
7. 脚本自身 hash 由安装脚本固化，sudoers 指向绝对路径；平台 Web 后端通过 `subprocess.run(['sudo','-n','/abs/path/run-test.sh',...])` 调用且不传 shell 字符串

**授权未落地期间**（阶段1）的降级路径：`trigger_mode='manual'` ——用户在自身终端执行等价命令后，把原始文件拖入"手工任务登记"页，后端用同一套解析器入库。**两条路径共用同一归档 schema 与解析版本，数据完全等价**。

## 6. 与 OpenSAND 侧的严格边界（红线固化）
| 允许（只读） | 禁止 |
|---|---|
| 读取 ethernet2/ 配置用于实体发现/参数展示 | 修改任何 ethernet2/ 文件、重跑 generate-xml |
| tail 读取 opensandLogs/ CSV 与 .log | rename/截断/删除日志；kill opensand 进程 |
| `ps`、读取 /proc 查看 opensand 进程 | `opensand-network clean/setup`；ip netns 增删 |
| iperf3 server 用 `-1` 自灭模式 | 常驻 server；修改 netns 路由/转发 |
| 在 netns 内执行 ping/iperf3（经白名单代理） | 任何 `rm -rf` 类清理；sudo 交互提权 |

> AI生成
