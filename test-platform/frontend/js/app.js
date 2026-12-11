/* app.js — DVB-RCS2 卫星通信业务测试与性能分析平台 前端（原生JS，无框架） */
"use strict";
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
const main = $("#main");
let charts = [];

// ---------- 工具 ----------
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const getJSON = async url => { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); };
const fmtTs = ts => (ts || "").slice(5, 19);
const mbps = bps => bps == null ? "—" : (bps / 1e6).toFixed(3);
const fx = (v, d = 2) => v == null ? "—" : Number(v).toFixed(d);
const RESULT = {
  pass: ["b-pass", "通过"], fail_metric: ["b-failm", "测试未达标"],
  fail_process: ["b-failp", "测试进程异常"], fail_collect: ["b-failc", "数据采集失败"],
  cancelled: ["b-failc", "已取消"], null: ["b-info", "进行中"],
};
const resultBadge = r => { const [c, t] = RESULT[r || "null"]; return `<span class="badge ${c}">${t}</span>`; };
const negTag = t => ((t.notes || "").includes("负样例") ? ` <span class="badge b-failc" title="${esc(t.notes)}">验收负样例</span>` : "");
const KIND = { ping: "ICMP", iperf3_tcp: "TCP", iperf3_udp: "UDP" };
const MODCOD_NAME = "loading";
let MODCOD = {};

function chartInit(id) {
  if (typeof echarts === "undefined") return null;
  const el = document.getElementById(id);
  if (!el) return null;
  const c = echarts.init(el);
  charts.push(c);
  return c;
}
function baseAxis(tsArr) {
  return { type: "category", data: tsArr.map(fmtTs), axisLabel: { fontSize: 10, rotate: tsArr.length > 14 ? 38 : 0 } };
}
const lineOpt = (title, series, yAxis = [{ type: "value", scale: true }]) => ({
  title: { text: title, left: 4, top: 2, textStyle: { fontSize: 13, color: "#5A6B7D" } },
  tooltip: { trigger: "axis", textStyle: { fontSize: 11 } },
  legend: { top: 24, textStyle: { fontSize: 11 } },
  grid: { left: 52, right: 22, top: 58, bottom: 34 },
  xAxis: series.xAxis, yAxis, series: series.list,
});

async function refreshLights() {
  try {
    const ents = await getJSON("/api/entities");
    const box = $("#entity-lights");
    box.innerHTML = ents.map(e => {
      const dot = e.proc ? "g" : (e.netns ? "y" : "r");
      const csvAge = e.csv && e.csv.age_s != null ? `CSV ${e.csv.age_s.toFixed(0)}s前更新` : "无CSV";
      const st = e.conf_dir === "sat" ? "SAT" : e.conf_dir === "gw" ? "GW" : "ST";
      return `<div class="light" title="${esc(csvAge)} ${e.proc ? "PID " + e.proc.pid : "进程未运行"}"><span class="dot ${dot}"></span>${st}-${esc(e.conf_dir === "gw" ? "6" : e.conf_dir === "sat" ? "0" : e.conf_dir.slice(2))}</div>`;
    }).join("");
  } catch (e) { /* 静默 */ }
}

// ---------- 系统就绪灯（预热编排状态 + 实时环境核查，数据源 /api/warmup/status） ----------
let _warmupTimer = null;
let _warmupPrevStatus = null;
const SYS_READY_CN = {
  idle: "未预热",
  running: "预热中…",
  done: "系统就绪",
  failed: "预热失败",
  partial: "部分就绪",
};
async function refreshReadyLight() {
  let w = null;
  try { w = await getJSON("/api/warmup/status"); } catch (e) { return; }
  const el = document.getElementById("sys-ready");
  if (!el) return;
  const st = (w && w.status) || "idle";
  const ready = !!(w && w.ready);
  // 灯态：ready=绿（含环境天然就绪）；running=黄闪；failed=红；idle=灰
  let dot = "gy", txt = SYS_READY_CN[st] || st, tip = "环境尚未就绪：点击控制台「一键预热」或运行 warmup.sh";
  if (ready) { dot = "g"; txt = "系统就绪"; tip = (w.ready_detail || "") + " · 顶栏灯=进程/探针实时状态"; }
  else if (st === "running") { dot = "y pulse"; txt = "预热中…"; tip = `当前步骤：${w.step || ""}`; }
  else if (st === "failed") { dot = "r"; txt = "预热失败"; tip = `${w.error || ""}（控制台页查看详情）`; }
  el.innerHTML = `<span class="dot ${dot}"></span>${esc(txt)}`;
  el.title = tip;
  el.className = "light sys-ready-light" + (ready ? " on" : "");
  // 预热进行中/刚结束时加速轮询；稳定态 15s 慢轮询（灯实时但不拖页面）
  if (_warmupTimer) { clearTimeout(_warmupTimer); _warmupTimer = null; }
  const iv = (st === "running") ? 1500 : 15000;
  _warmupTimer = setTimeout(refreshReadyLight, iv);
  // 状态切换回调（控制台预热卡若打开则刷新）
  if (_warmupPrevStatus !== st && typeof onWarmupStateChange === "function") onWarmupStateChange(st, w);
  _warmupPrevStatus = st;
}
refreshReadyLight();
document.getElementById("modal-close").onclick = () => $("#modal-mask").classList.add("hidden");
$("#modal-mask").onclick = e => { if (e.target.id === "modal-mask") $("#modal-mask").classList.add("hidden"); };
function showRaw(title, url) {
  $("#modal-title").textContent = title;
  fetch(url).then(r => r.text()).then(t => { $("#modal-body").textContent = t || "(空文件)"; $("#modal-mask").classList.remove("hidden"); });
}

// ---------- 总览 ----------
async function viewOverview() {
  document.title = "测试记录 · 统计摘要 · OpenSAND 仿真控制台";
  const d = await getJSON("/api/overview");
  MODCOD = d.modcod_table || {};
  const k = d.kpis;
  main.innerHTML = `
  <h2 class="page-title">统计摘要 <span class="desc">业务测试关键指标 · 全部来自实测任务</span></h2>
  <div class="grid kpi">
    <div class="card kpi"><h3>最近 TCP 吞吐（发端→GW）<span title="iperf3 end.sum_sent.bits_per_second，发送端视角">ⓘ</span></h3>
      <div class="num">${mbps(k.tcp_sender_mbps)}<small>Mbps</small></div>
      <div class="cite">收端视角 ${mbps(k.tcp_receiver_mbps)} Mbps（高RTT管道效应，两端分开统计）</div></div>
    <div class="card kpi"><h3>最近 UDP 吞吐 / 抖动</h3>
      <div class="num">${mbps(k.udp_mbps)}<small>Mbps</small></div>
      <div class="cite">抖动 ${fx(k.udp_jitter_ms, 2)} ms · 丢包 ${fx(k.udp_loss_pct, 2)}%（iperf3 end.sum）</div></div>
    <div class="card kpi"><h3>最近 ping RTT（均值）</h3>
      <div class="num">${fx(k.ping_avg_ms, 1)}<small>ms</small></div>
      <div class="cite">${esc(k.ping_path || "")} · 单跳≈0.5s（配置时延）双终端路径约2倍</div></div>
    <div class="card kpi"><h3>测试完成率</h3>
      <div class="num">${k.total_today}<small>次</small> <span class="muted small">通过率 ${k.pass_rate == null ? "—" : k.pass_rate + "%"}</span></div>
      <div class="cite">含 1 条验收负样例（fail_collect，用于失败分类验证，非真实业务测量）；未达标/进程异常/采集失败分别分类，不做合并统计</div></div>
  </div>
  <div class="charts">
    <div class="card"><h3>最近任务时序 · 吞吐趋势（TCP/UDP 发端，Mbps）</h3><div id="c-trend" class="chart"></div></div>
    <div class="card"><h3>最近任务时序 · ping RTT 均值（ms）</h3><div id="c-rtt" class="chart"></div></div>
  </div>
  <div class="grid" style="grid-template-columns:1.5fr 1fr;margin-top:14px">
    <div class="card"><h3>最近测试记录 <span class="small muted">点击任务ID进入分析页</span></h3>
      <table><thead><tr><th>任务</th><th>类型</th><th>路径</th><th>开始</th><th>关键结果</th><th>结论</th></tr></thead>
      <tbody>${d.recent.map(t => `<tr>
        <td><span class="link" onclick="location.hash='#/records/detail/${t.task_id}'">${t.task_id}</span></td>
        <td>${KIND[t.test_kind]}</td><td class="muted">${t.src_entity}→${t.dst_entity}</td>
        <td class="muted small">${fmtTs(t.t_start)}</td>
        <td class="small">${sumText(t)}</td><td>${resultBadge(t.result)}${negTag(t)}</td></tr>`).join("")}
      </tbody></table></div>
    <div class="card"><h3>异常事件（最近 8 条 ERROR/CRITICAL）</h3>
      ${d.recent_errors.length ? d.recent_errors.map(e => `
        <div class="evline"><span class="badge ${e.is_transient ? "b-trans" : "b-failp"}">${e.level}</span>
        <span class="muted small">${fmtTs(e.ts)}</span><span>${esc(e.entity)}</span>
        <span class="small">${esc(patternName(e.pattern))}${e.is_transient ? "（瞬态）" : ""}</span></div>`).join("")
      : `<div class="small muted" style="padding:30px 0;text-align:center">无 ERROR 级事件</div>`}
      <div class="note">事件库累计 ${d.anomaly_total.c} 条（其中 ERROR/CRITICAL ${d.anomaly_total.e ?? 0} 条）。瞬态=实体启动后 5 秒内出现且未重现的已知干扰。</div>
    </div>
  </div>
  <div class="note mt">■ 口径说明：所有数值直接来自归档原始文件（iperf3 JSON / ping 文本 / OpenSAND 探针 CSV），解析规则 v1.0.0，展示值可复算。
  TCP 发端/收端分别统计；ST 与 GW 探针按 1 秒窗口对齐；缺失不填充。<br>
  ■ 数据来源分三类：① <b>业务测试指标</b>（iperf3/ping 真实测量）；② <b>OpenSAND 运行时探针</b>（网元自身状态，非业务测量）；
  ③ <b>验收负样例</b>（TVERIFY-NEG-* 为注入的解析失败样本，仅用于验证失败识别能力，不是真实业务测量结果）。</div>`;

  // 趋势图
  const tcpUdp = d.recent.filter(t => ["iperf3_tcp", "iperf3_udp"].length ).slice().reverse();
  const t1 = chartInit("c-trend");
  if (t1) t1.setOption(lineOpt("", {
    xAxis: baseAxis(tcpUdp.map(t => t.task_id)),
    list: [
      { name: "TCP发端Mbps", type: "line", data: tcpUdp.map(t => t.tcp_bps_sender ? +(t.tcp_bps_sender / 1e6).toFixed(3) : null), connectNulls: false, smooth: true },
      { name: "TCP收端Mbps", type: "line", data: tcpUdp.map(t => t.tcp_bps_receiver ? +(t.tcp_bps_receiver / 1e6).toFixed(3) : null), connectNulls: false, smooth: true },
      { name: "UDP Mbps", type: "line", data: tcpUdp.map(t => t.udp_bps ? +(t.udp_bps / 1e6).toFixed(3) : null), connectNulls: false, smooth: true, lineStyle: { type: "dashed" } },
    ] }));
  const pings = d.recent.filter(t => t.test_kind === "ping").slice().reverse();
  const t2 = chartInit("c-rtt");
  if (t2) t2.setOption(lineOpt("", {
    xAxis: baseAxis(pings.map(t => t.task_id)),
    list: [{ name: "RTT均值ms", type: "line", smooth: true,
      data: pings.map(t => [t.rtt_min_ms, t.rtt_max_ms]) }] }), [{ type: "value", scale: true }] );
  if (t2) t2.setOption({ series: [{ name: "RTT均值ms", type: "line", smooth: true, symbol: "circle",
    data: pings.map(t => t.rtt_avg_ms) }], xAxis: baseAxis(pings.map(t => t.task_id)) });
}

function isNeg(t) { return !!(t.notes && String(t.notes).includes("负样例")) || /^TVERIFY-NEG/.test(t.task_id || ""); }

function sumText(t) {
  if (t.test_kind === "iperf3_tcp") {
    if (t.result === "fail_process") return esc(t.result_reason || "");
    return `发端 ${mbps(t.tcp_bps_sender)} / 收端 ${mbps(t.tcp_bps_receiver)} Mbps · 重传 ${t.tcp_retransmits ?? "—"} 次`;
  }
  if (t.test_kind === "iperf3_udp") {
    if (t.result === "fail_process") return esc(t.result_reason || "");
    return `${mbps(t.udp_bps)} Mbps · 抖动 ${fx(t.udp_jitter_ms)}ms · 丢包 ${fx(t.udp_loss_pct)}%`;
  }
  if (t.result === "fail_metric") return esc(t.result_reason || "");
  return `RTT均 ${fx(t.rtt_avg_ms, 1)}ms · 丢包 ${fx(t.icmp_loss_pct)}%（${t.pkt_recv ?? 0}/${t.pkt_sent ?? 0}包）`;
}
function patternName(p) {
  const m = { multicast_sched_fail: "多播帧调度失败", tal_id_missing: "Tal_Id 无法检索", fifo_sched_fail: "DVB FIFO 调度失败",
    ncc_reboot: "NCC 重启", logon: "终端注册", schema_validity: "配置Schema告警", rle_decap_fail: "RLE 解封装错误",
    other: "其他" };
  return m[p] || p.replace(/_/g, " ");
  // event_*_fail 动态
}

// ---------- 测试数据分析 ----------
async function viewAnalyze(taskId) {
  const tasks = await getJSON("/api/tasks?limit=100");
  if (!taskId) taskId = tasks.tasks.length ? tasks.tasks[0].task_id : null;
  if (!taskId) { main.innerHTML = '<h2 class="page-title">任务详情</h2><div class="note">暂无测试任务，请先执行采集。</div>'; return; }
  const d = await getJSON("/api/tasks/" + taskId);
  MODCOD = (await getJSON("/api/diagnostics")).modcod_table || {};
  document.title = `测试记录 · 任务详情 · ${taskId}`;
  const p = JSON.parse(d.params || "{}");
  const s = d.summary || {};
  let cards = "";
  if (d.test_kind === "iperf3_tcp") {
    cards = `
    <div class="kv">
      <div class="item"><b>发送端吞吐（sum_sent）ⓘiperf3 end.sum_sent</b><span>${mbps(s.tcp_bps_sender)} Mbps</span></div>
      <div class="item"><b>接收端吞吐（sum_received）ⓘiperf3 end.sum_received</b><span>${mbps(s.tcp_bps_receiver)} Mbps</span></div>
      <div class="item"><b>发送端时长 / 接收端时长</b><span>${fx(s.tcp_seconds_sender, 3)}s / ${fx(s.tcp_seconds_receiver, 3)}s</span></div>
      <div class="item"><b>重传次数（发端累计）</b><span>${s.tcp_retransmits ?? "—"} 次</span></div>
      <div class="item"><b>传输总量（发端）</b><span>${s.tcp_bytes != null ? (s.tcp_bytes / 1048576).toFixed(2) : "—"} MB</span></div>
      <div class="item"><b>吞吐稳定性 CV（逐秒）</b><span>${s.stability_cv_pct != null ? s.stability_cv_pct + "%" : "—"}</span></div>
    </div>
    <div class="note">两端吞吐差异属高 RTT（≈0.5s）链路的管道效应：接收端统计窗口更长，两端分别保存未做平均。</div>`;
  } else if (d.test_kind === "iperf3_udp") {
    cards = `
    <div class="kv">
      <div class="item"><b>吞吐（end.sum）</b><span>${mbps(s.udp_bps)} Mbps</span></div>
      <div class="item"><b>目标速率</b><span>${fx(s.udp_rate_target / 1e6, 1)} Mbps</span></div>
      <div class="item"><b>达成率</b><span>${s.achievement_pct ?? "—"}%</span></div>
      <div class="item"><b>抖动 jitter</b><span>${fx(s.udp_jitter_ms)} ms</span></div>
      <div class="item"><b>丢包</b><span>${s.udp_lost ?? "—"} / ${s.udp_total ?? "—"} 包（${fx(s.udp_loss_pct)}%）</span></div>
      <div class="item"><b>吞吐稳定性 CV</b><span>${s.stability_cv_pct != null ? s.stability_cv_pct + "%" : "—"}</span></div>
    </div>`;
  } else {
    cards = `
    <div class="kv">
      <div class="item"><b>RTT 最小 / 均值</b><span>${fx(s.rtt_min_ms)} / ${fx(s.rtt_avg_ms)} ms</span></div>
      <div class="item"><b>RTT 最大 / 抖动 mdev</b><span>${fx(s.rtt_max_ms)} / ${fx(s.rtt_mdev_ms)} ms</span></div>
      <div class="item"><b>发收包数</b><span>${s.pkt_recv ?? 0} / ${s.pkt_sent ?? 0}</span></div>
      <div class="item"><b>丢包率</b><span>${fx(s.icmp_loss_pct)}%</span></div>
      <div class="item"><b>ICMP 错误包</b><span>${s.icmp_errors ?? 0}</span></div>
    </div>`;
  }
  main.innerHTML = `
  <h2 class="page-title">任务详情
    <select id="task-sel" class="mt0">${tasks.tasks.map(t => `<option value="${t.task_id}" ${t.task_id === taskId ? "selected" : ""}>${t.task_id} · ${KIND[t.test_kind]} ${t.src_entity}→${t.dst_entity} ${fmtTs(t.t_start)}</option>`).join("")}</select>
    <span class="desc">单任务全量视图：业务指标 + OpenSAND 网元探针联动 + 原始数据（数据来源口径区分见指标卡片标注）</span>
  </h2>
  <div class="card"><div class="flexb">
    <div class="small">
      <span class="badge b-info">${KIND[d.test_kind]}</span>
      <b>${d.src_entity}(${esc(d.src_addr)}) → ${d.dst_entity}(${esc(d.dst_addr)})</b>
      <span class="muted">参数 ${esc(JSON.stringify(p))} · ${fmtTs(d.t_start)} ~ ${fmtTs(d.t_end)}</span>
      <span title="测试命令以参数数组执行，无 shell 拼接">退出码 ${d.exit_code}</span>
    </div>
    <div>${resultBadge(d.result)}${isNeg(d) ? ' <span class="badge b-failc" title="' + esc(d.notes || "") + '">验收负样例</span>' : ""} ${d.result_reason ? `<span class="small" style="color:var(--warn)">${esc(d.result_reason)}</span>` : ""}</div>
  </div>
  <div class="mt">${cards}</div></div>
  ${isNeg(d) ? `<div class="note warn mt">■ 验收负样例：${esc(d.notes || "")}。本条为人工构造的解析失败用例，无有效业务测量，仅用于验证平台的失败识别与分类能力。</div>` : ""}
  <div class="charts">
    <div class="card"><h3>业务指标时序 <span class="small muted">真实业务测量（iperf3/ping 归档解析）</span></h3><div id="c-biz" class="chart"></div></div>
    <div class="card"><h3>OpenSAND 网元指标联动 <span class="small muted">运行时探针 CSV（非业务测试数据）· 1s 窗口对齐 · 返向MODCOD 仅 DAMA 接入路径注册探针（ALOHA 分组下无此列属预期，非故障）</span></h3><div id="c-net" class="chart tall"></div></div>
  </div>
  <div class="grid mt" style="grid-template-columns:1fr 1fr">
    <div class="card"><h3>任务窗口异常事件</h3><div style="max-height:220px;overflow:auto">${
      d.events.length ? d.events.filter(e => e.pattern !== "logon").slice(0, 60).map(e => `
      <div class="evline"><span class="badge ${e.level === "ERROR" ? "b-failp" : "b-info"}">${e.level}</span>
      <span class="muted small">${fmtTs(e.ts)}</span><span>${esc(e.entity)}</span>
      <span class="small">${esc(patternName(e.pattern))}${e.is_transient ? "（瞬态）" : ""}</span></div>`).join("") || '<div class="small muted" style="padding:22px;text-align:center">窗口内无异常事件</div>'
      : '<div class="small muted" style="padding:22px;text-align:center">窗口内无事件</div>'}</div></div>
    <div class="card"><h3>原始数据（只读，点击查看全文）</h3>
      <div class="raw-list">${d.files.map(f => `<span class="tag" onclick="showRaw('${esc(f.name)}','/api/tasks/${d.task_id}/raw/${encodeURIComponent(f.name)}')">${esc(f.name)} <span class="muted">${(f.bytes / 1024).toFixed(1)}K</span></span>`).join("")}</div>
      <div class="note" style="margin-top:10px">CSV 窗口快照=任务前后 4 秒；syslogs_slice=窗口日志；每文件记录 SHA256（见 meta.json），展示值均可复算。</div>
    </div>
  </div>`;
  $("#task-sel").onchange = e => { location.hash = "#/records/detail/" + e.target.value; };

  // 业务时序
  const bizKeys = Object.keys(d.series).filter(k => k.startsWith("biz."));
  const t = chartInit("c-biz");
  if (t) {
    const xAxis = bizKeys.length ? baseAxis(d.series[bizKeys[0]].ts) : { type: "category", data: [] };
    const list = bizKeys.map(k => {
      const se = d.series[k];
      const nm = k.includes("rtt") ? "RTT(ms)" : k.includes("retrans") ? "重传(次/秒)"
        : k.includes("udp_bps") ? "UDP吞吐(Mbps)" : "TCP发端吞吐(Mbps)";
      const isMbps = k.includes("bps");
      return { name: nm, type: "line", smooth: true, data: se.value.map(v => isMbps ? +(v / 1e6).toFixed(4) : v),
        step: k.includes("retrans") ? "middle" : false };
    });
    t.setOption(lineOpt("", { xAxis, list }));
  }
  // 网元联动: gw 前向吞吐 + ST上行吞吐 + MODCOD阶梯(双Y轴)
  // 前向链路 MODCOD 主口径 = ST 接收端(down_forward_modcod.received_modcod，与 ST 前向 C/N phy.total_cn 一一对应)；
  // 旧任务未归档该列时回退 GW 发送端(gw6.fwd_modcod)，并在系列名标注视角。
  // 返向链路 MODCOD = ST 发送端(up_return_modcod.sent_modcod→ret_modcod，DAMA 接入路径探针)；
  // ALOHA 分组下该探针不注册（SlottedAlohaTal 无 MODCOD 探针）→ 序列自然缺空，属预期。
  const gw = d.series["gw6.gw_fwd_total_kbps"];
  const stRecv = d.src_entity ? d.series[`${d.src_entity}.fwd_recv_modcod`] : null;
  const mc = stRecv || d.series["gw6.fwd_modcod"];
  const mcView = stRecv ? `前向MODCOD(${d.src_entity.startsWith("st") ? "ST-" + d.src_entity.slice(2) : d.src_entity.toUpperCase()}接收)` : "前向MODCOD(GW发送)";
  const stRet = d.src_entity ? d.series[`${d.src_entity}.ret_modcod`] : null;
  const retView = d.src_entity ? `返向MODCOD(${d.src_entity.startsWith("st") ? "ST-" + d.src_entity.slice(2) : d.src_entity.toUpperCase()}发送)` : "返向MODCOD(ST发送)";
  const stUp = d.series[`${d.src_entity}.st_up_total_kbps`] || d.series["st1.st_up_total_kbps"] || d.series["st2.st_up_total_kbps"];
  const rbdc = d.series[`${d.src_entity}.rbdc_requested_kbps`] || d.series["gw6.rbdc_requested_kbps"];
  const t2 = chartInit("c-net");
  if (t2) {
    const base = gw || mc || stUp;
    const xData = base ? base.ts.map(fmtTs) : [];
    const list = [];
    if (gw) list.push({ name: "GW前向吞吐(Kbit/s)", type: "line", smooth: true, showSymbol: false, itemStyle: { color: "#2E7CF6" }, connectNulls: false,
      data: gw.value });
    if (stUp) list.push({ name: "ST上行吞吐(Kbit/s)", type: "line", smooth: true, showSymbol: false, itemStyle: { color: "#16A34A" }, connectNulls: false,
      data: stUp.value });
    if (rbdc) list.push({ name: "RBDC请求(Kbit/s)", type: "line", smooth: true, yAxisIndex: 0, itemStyle: { color: "#9333EA" }, connectNulls: false,
      data: rbdc.value });
    function MODOC_LABEL(v){ return (MODCOD && MODCOD[v]) || ""; }
    // MODCOD 序列按原始时间戳对齐到图 x 轴（base.ts）；数值 0=周期内无事件 → 空隙不画 0
    const alignMod = se => {
      if (!se) return null;
      if (se === base) return se.value.map(v => v ? v : null);
      const m = Object.fromEntries(se.ts.map((t, i) => [t, se.value[i]]));
      return base ? base.ts.map(t => { const v = m[t]; return v ? v : null; }) : [];
    };
    const mkModSeries = (se, name, color, symbol) => se ? {
      name, type: "line", step: "middle", yAxisIndex: 1, symbol,
      itemStyle: { color }, lineStyle: { color },
      data: alignMod(se),
      tooltip: { valueFormatter: v => v == null ? "—" : `#${v} ${MODOC_LABEL(v)}` } } : null;
    const mcSeries = mkModSeries(mc, mcView, "#D97706", "diamond");
    const retSeries = mkModSeries(stRet, retView, "#7C3AED", "triangle");
    if (mcSeries) list.push(mcSeries);
    if (retSeries) list.push(retSeries);
    // 数据按各自ts对齐到图表x轴（各自长度可能不同——按各自ts数组）
    t2.setOption({
      title: { text: "业务流量 ↔ 网元指标（同一时间窗）", left: 4, top: 2, textStyle: { fontSize: 13, color: "#5A6B7D" } },
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 } },
      legend: { top: 24, textStyle: { fontSize: 11 } },
      grid: { left: 56, right: 46, top: 56, bottom: 34 },
      xAxis: { type: "category", data: xData, axisLabel: { fontSize: 10, rotate: 34 } },
      yAxis: [
        { type: "value", scale: true, name: "Kbit/s" },
        { type: "value", min: 0, max: 28, name: "MODCOD#", interval: 7,
          axisLabel: { formatter: v => ["", "QPSK1/4", "8PSK3/5", "16APSK3/4", "32APSK9/10"][v / 7 | 0] } },
      ],
      series: list,
    });
  }
}

// ---------- 历史测试 ----------
let histSel = new Set();
async function viewHistory() {
  document.title = "测试记录 · 历史记录 · OpenSAND 仿真控制台";
  const f = { type: $("#f-type") && $("#f-type").value, src: $("#f-src") && $("#f-src").value,
    dst: $("#f-dst") && $("#f-dst").value, result: $("#f-result") && $("#f-result").value,
    date: $("#f-date") && $("#f-date").value };
  const qs = Object.entries(f).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("");
  const d = await getJSON("/api/tasks?limit=300" + qs);
  const all = d.tasks;
  main.innerHTML = `
  <h2 class="page-title">历史记录 <span class="desc">真实测试任务档案 · 支持筛选 / 对比 / 导出 · 数据来源三类区分见任务列表标注</span></h2>
  <div class="filters">
    <select id="f-type"><option value="">全部类型</option><option value="ping" ${f.type === "ping" ? "selected" : ""}>ICMP</option><option value="iperf3_tcp" ${f.type === "iperf3_tcp" ? "selected" : ""}>TCP</option><option value="iperf3_udp" ${f.type === "iperf3_udp" ? "selected" : ""}>UDP</option></select>
    <select id="f-src"><option value="">全部源</option><option ${f.src === "st1" ? "selected" : ""}>st1</option><option ${f.src === "st2" ? "selected" : ""}>st2</option><option ${f.src === "gw6" ? "selected" : ""}>gw6</option></select>
    <select id="f-dst"><option value="">全部目的</option><option ${f.dst === "st1" ? "selected" : ""}>st1</option><option ${f.dst === "st2" ? "selected" : ""}>st2</option><option ${f.dst === "gw6" ? "selected" : ""}>gw6</option></select>
    <select id="f-result"><option value="">全部结论</option><option value="pass" ${f.result === "pass" ? "selected" : ""}>通过</option><option value="fail_metric" ${f.result === "fail_metric" ? "selected" : ""}>未达标</option><option value="fail_process" ${f.result === "fail_process" ? "selected" : ""}>进程异常</option><option value="fail_collect" ${f.result === "fail_collect" ? "selected" : ""}>采集失败</option></select>
    <input type="date" id="f-date" value="${esc(f.date || "")}">
    <button class="ghost" onclick="viewHistory()">筛选</button>
    <button class="ghost" onclick="resetHistFilters()">重置筛选</button>
    <span style="flex:1"></span>
    <button id="btn-cmp" onclick="doCompare()">对比选中 (${ all.filter(t => histSel.has(t.task_id)).length })</button>
    <button class="ghost" onclick="doExport()">导出 CSV/Excel</button>
  </div>
  <div class="card">
  <table><thead><tr>
    <th><input type="checkbox" onchange="$$('.rowchk').forEach(c=>{c.checked=this.checked; toggleSel(c.value,c.checked)})" ${all.length && all.every(t => histSel.has(t.task_id)) ? "checked" : ""}></th>
    <th>任务</th><th>类型</th><th>源→目的</th><th>开始时间</th><th>持续</th><th>关键指标</th><th>结论</th><th>原始</th>
  </tr></thead><tbody>
  ${all.map(t => `<tr>
    <td><input type="checkbox" class="rowchk" value="${t.task_id}" ${histSel.has(t.task_id) ? "checked" : ""} onchange="toggleSel('${t.task_id}',this.checked)"></td>
    <td><span class="link" onclick="location.hash='#/records/detail/${t.task_id}'">${t.task_id}</span></td>
    <td>${KIND[t.test_kind]}</td><td>${t.src_entity}→${t.dst_entity}</td>
    <td class="muted small">${fmtTs(t.t_start)}</td>
    <td class="small muted">${durText(t)}</td>
    <td class="small">${sumText(t)}</td>
    <td>${resultBadge(t.result)}${t.result_reason ? `<div class="small" style="color:var(--warn)">${esc(t.result_reason)}</div>` : ""}${isNeg(t) ? '<div class="small mt4"><span class="badge b-failc">验收负样例</span> <span class="muted">非真实业务测量，用于验证失败识别</span></div>' : ""}</td>
    <td><span class="link small" onclick="showRaw('${t.task_id}', '/api/tasks/${t.task_id}/raw/${t.test_kind === "ping" ? "ping_raw.txt" : "iperf3_client.json"}')">查看</span></td>
  </tr>`).join("")}
  </tbody></table>
  <div class="note mt" style="margin-bottom:0">共 ${all.length} 条（含验收负样例 ${all.filter(isNeg).length} 条，已在列表中标注，其余为真实业务测量）。导出文件含 UTF-8 BOM，可直接用 Excel 打开；对比支持最多 8 个同类任务叠加。</div>
  </div>
  <div id="cmp-area" class="mt"></div>
  <div id="cmp-chart" style="display:none" class="charts"><div class="card"><h3>吞吐时序对比（发端 Mbps）</h3><div id="c-cmp" class="chart tall"></div></div><div class="card"><h3>指标对比表</h3><div id="cmp-table"></div></div></div>`;
  window.viewHistory = viewHistory;
}
function resetHistFilters() {
  ["f-type", "f-src", "f-dst", "f-result", "f-date"].forEach(id => { const el = $("#" + id); if (el) el.value = ""; });
  histSel.clear(); viewHistory();
}
function durText(t) {
  if (t.t_start && t.t_end) { const a = new Date(t.t_start), b = new Date(t.t_end); return ((b - a) / 1000).toFixed(1) + "s"; }
  return "—";
}
function toggleSel(id, on) { on ? histSel.add(id) : histSel.delete(id); const b = $("#btn-cmp"); if (b) b.textContent = `对比选中 (${histSel.size})`; }
async function doExport() {
  const ids = Array.from(histSel);
  if (!ids.length) { alert("请先勾选要导出的任务"); return; }
  location.href = "/api/export?ids=" + ids.join(",");
}
async function doCompare() {
  const ids = Array.from(histSel).slice(0, 8);
  if (ids.length < 2) { alert("对比至少勾选 2 个任务"); return; }
  const d = await getJSON("/api/compare?ids=" + ids.join(","));
  $("#cmp-chart").style.display = "grid";
  const c = chartInit("c-cmp");
  const palette = ["#2E7CF6", "#16A34A", "#D97706", "#DC2626", "#9333EA", "#0891B2", "#BE185D", "#475569"];
  let xData = [];
  d.tasks.forEach((t, i) => {
    const sk = Object.keys(t.series)[0] || (t.test_kind === "ping" ? "biz.ping_rtt_ms" : null);
    const se = sk && t.series[sk];
    if (se) { xData = xData.concat(se.ts); }
  });
  xData = Array.from(new Set(xData)).sort();
  const list = d.tasks.map((t, i) => {
    const sk = Object.keys(t.series).find(k => k.endsWith("bps_sender") || k.endsWith("udp_bps"));
    const se = sk && t.series[sk];
    const m = new Map();
    if (se) se.ts.forEach((ts, j) => m.set(ts, +(se.value[j] / 1e6).toFixed(4)));
    return { name: `${t.task_id.slice(-7)} ${KIND[t.test_kind]} ${t.src_entity}`, type: "line", smooth: true, showSymbol: false,
      itemStyle: { color: palette[i] }, lineStyle: { color: palette[i] }, connectNulls: false,
      data: xData.map(ts => m.has(ts) ? m.get(ts) : null) };
  });
  if (c) c.setOption({
    title: { text: "逐秒吞吐（发送端视角，Mbps）", left: 4, top: 2, textStyle: { fontSize: 13, color: "#5A6B7D" } },
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 } },
    legend: { top: 24, textStyle: { fontSize: 10 } },
    grid: { left: 52, right: 20, top: 56, bottom: 36 },
    xAxis: { type: "category", data: xData.map(fmtTs), axisLabel: { fontSize: 10, rotate: 40, hideOverlap: true } },
    yAxis: { type: "value", scale: true },
    series: list,
  });
  $("#cmp-table").innerHTML = `<table><thead><tr><th>任务</th><th>类型</th><th>路径</th><th>吞吐(Mbps)</th><th>RTT均值</th><th>丢包/抖动</th><th>结论</th></tr></thead><tbody>${
    d.tasks.map(t => `<tr><td class="small">${t.task_id}</td><td>${KIND[t.test_kind]}</td><td class="muted">${t.src_entity}→${t.dst_entity}</td>
    <td>${t.test_kind === "ping" ? "—" : mbps(t.summary.udp_bps || t.summary.tcp_bps_sender)}</td>
    <td>${t.summary.rtt_avg_ms ? fx(t.summary.rtt_avg_ms, 1) : "—"}</td>
    <td class="small">${t.summary.udp_loss_pct != null ? `丢包${fx(t.summary.udp_loss_pct)}% 抖动${fx(t.summary.udp_jitter_ms)}ms` : t.summary.tcp_retransmits != null ? `重传${t.summary.tcp_retransmits}` : "—"}</td>
    <td class="small">${t.src_entity ? "" : ""}—</td></tr>`).join("")}</tbody></table>`;
  window.scrollTo(0, document.body.scrollHeight);
}

// ---------- 运行诊断 ----------
async function viewDiagnostics() {
  document.title = "运行诊断 · DVB-RCS2 测试平台";
  const d = await getJSON("/api/diagnostics");
  MODCOD = d.modcod_table || {};
  main.innerHTML = `
  <h2 class="page-title">运行诊断 <span class="desc">仿真平台健康 · 网元指标实时读取 · 事件关联（仅显示实际可获取的数据源）</span></h2>
  <div class="card"><h3>实体状态（目录/netns/进程/探针CSV 四方核对）</h3>
    <table><thead><tr><th>实体</th><th>配置目录</th><th>netns</th><th>进程</th><th>启动时刻</th><th>探针CSV</th><th>最后写入</th></tr></thead><tbody>
    ${d.entities.map(e => `<tr>
      <td><b>${e.conf_dir === "sat" ? "SAT-0" : e.conf_dir === "gw" ? "GW-6" : "ST-" + e.conf_dir.slice(2)}</b></td>
      <td class="muted">ethernet2/${e.conf_dir}</td>
      <td>${e.netns ? `<span class="badge b-pass">${e.netns}</span>` : '<span class="badge b-failp">缺失</span>'}</td>
      <td>${e.proc ? `<span class="badge b-pass">PID ${e.proc.pid}</span>` : '<span class="badge b-failp">未运行</span>'}</td>
      <td class="small muted">${e.proc ? esc(e.proc.start) : "—"}</td>
      <td class="small">${e.csv ? (e.csv.exists === false ? "不存在" : `${(e.csv.size_bytes / 1024).toFixed(0)} KB`) : "—"}</td>
      <td class="small ${e.csv && e.csv.age_s > 10 ? "trend-bad" : ""}">${e.csv && e.csv.age_s != null ? e.csv.age_s.toFixed(0) + " 秒前" : "—"}</td>
    </tr>`).join("")}</tbody></table>
    <div class="note">终端数量从 ethernet2/ 目录与 netns 实时发现（当前 ${d.entities.filter(e => e.conf_dir.startsWith("st")).length} 个终端），不写死。</div>
  </div>
  <div class="chart-tools card" style="margin-top:14px"><div class="flexb"><h3 style="margin:0">网元指标实时曲线（最近10分钟，1s 对齐，缺失不填充）</h3>
    <div><select id="pv-entity" onchange="pvEntityChanged()"><option value="gw6">GW-6</option><option value="st1">ST-1</option><option value="st2">ST-2</option>
    <option value="sat0">SAT-0</option></select>
    <select id="pv-metric"></select>
    <button class="ghost" onclick="loadProbe()">刷新</button></div></div>
    <div id="c-live" class="chart tall" style="margin-top:10px"></div>
  </div>
  <div class="grid mt" style="grid-template-columns:1.3fr 1fr">
    <div class="card"><h3>异常事件流（最近 30 分钟，实时扫描实体日志）<button class="ghost" style="padding:3px 10px;font-size:11px" onclick="viewDiagnostics()">重新扫描</button></h3>
      <div id="ev-box" style="max-height:340px;overflow:auto" class="small muted">扫描中…</div>
    </div>
    <div class="card"><h3>数据源可用性说明</h3>
      ${d.availability.map(a => `<div class="evline"><span style="min-width:60px" class="${a.status === "可用" ? "avail-ok" : a.status === "待验证" ? "avail-wait" : "avail-no"}">${a.status}</span>
      <span><b class="small">${esc(a.source)}</b><div class="muted" style="font-size:11.5px">${esc(a.note)}</div></span></div>`).join("")}
    </div>
  </div>
  <div class="note warn mt">■ 事件与业务的相关性提示：UDP/ping 流量窗口内观察到 GW 侧 RLE 解封装错误（rle failed to decapsulate SDU），
  与 UDP 丢包在时间上重合；两者为统计相关，是否因果未验证。TCP 测试窗口未观察到该类错误。</div>`;
  buildMetricSel();
  loadProbe();
  loadEvents();
  window.viewDiagnostics = viewDiagnostics;
}
let metricDefs = {};
async function buildMetricSel() {
  await loadProbeDefs("gw6");
}
async function pvEntityChanged() {
  // 切换实体 → 重新加载该实体的指标列表并重画曲线（原先需手动点"刷新"，易误读为另一实体的指标）
  const entBox = $("#pv-entity");
  if (!entBox) return;
  await loadProbeDefs(entBox.value);
  loadProbe();
}
async function loadProbeDefs(ent) {
  try {
    const d = await getJSON(`/api/probe_live?entity=${ent}&minutes=0.2`);
    metricDefs[ent] = d.metric_defs || {};
    const box = $("#pv-metric"); if (!box) return; // 页面已切换则静默退出（防异步回写已卸载 DOM）
    box.innerHTML = Object.entries(metricDefs[ent]).map(([k, u]) =>
      `<option value="${k}">${k} (${u})</option>`).join("") || "<option>（无数据）</option>";
  } catch (e) { const box = $("#pv-metric"); if (box) box.innerHTML = "<option>（获取失败）</option>"; }
}
async function loadProbe() {
  const entBox = $("#pv-entity");
  if (!entBox) return; // 页面已切换则静默退出（防异步回写已卸载 DOM）
  const ent = entBox.value;
  if (!metricDefs[ent]) await loadProbeDefs(ent);
  const metricBox = $("#pv-metric");
  if (!metricBox) return;
  const metric = metricBox.value;
  if (!metric) return;
  const d = await getJSON(`/api/probe_live?entity=${ent}&minutes=10`);
  const c = chartInit("c-live");
  const rows = d.series || [];
  if (ent === "sat0") { if (c) c.setOption({ title: { text: "SAT 为透明转发模式，无探针数据（实测仅表头）", left: "center", top: "middle", textStyle: { color: "#94A3B8", fontSize: 13 } }, xAxis: { type: "category", data: [] }, yAxis: { type: "value" }, series: [] }); return; }
  const rowsWith = rows.filter(r => r[metric] != null);
  if (c) c.setOption({
    title: { text: `${ent} · ${metric} ${metricDefs[ent] && metricDefs[ent][metric] ? "(" + metricDefs[ent][metric] + ")" : ""} · 原始行 ${d.raw_rows ?? 0} → 1s 聚合`,
      left: 4, top: 2, textStyle: { fontSize: 13, color: "#5A6B7D" } },
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 },
      valueFormatter: v => metric.includes("modcod") ? `#${v} ${MODCOD[v] || ""}` : v },
    grid: { left: 56, right: 30, top: 44, bottom: 36 },
    xAxis: { type: "category", data: rows.map(r => fmtTs(r.ts)), axisLabel: { fontSize: 10, rotate: 40, hideOverlap: true } },
    yAxis: { type: "value", scale: true },
    series: [{ name: metric, type: "line", step: metric.includes("modcod") ? "middle" : false, smooth: !metric.includes("modcod"),
      showSymbol: false, connectNulls: false, itemStyle: { color: "#2E7CF6" }, data: rows.map(r => r[metric] ?? null) }],
  });
}
$("#nav").addEventListener("click", () => {});
async function loadEvents() {
  try {
    const d = await getJSON("/api/events?minutes=30");
    const box = $("#ev-box"); if (!box) return; // 页面已切换则静默退出（防异步回写已卸载 DOM）
    box.innerHTML = d.events.length ? d.events.slice(0, 120).map(e => `
      <div class="evline"><span class="badge ${e.level === "ERROR" || e.level === "CRITICAL" ? "b-failp" : e.level === "WARNING" ? "b-failm" : "b-info"}">${e.level}</span>
      <span class="muted">${fmtTs(e.ts)}</span><span><b>${esc(e.entity)}</b> ${esc(patternName(e.pattern))}${e.is_transient ? "（瞬态）" : ""}</span>
      <span class="muted" style="flex:1;font-size:11px">${esc((e.raw_line || "").split("] ", 3).slice(-1)[0] || "").slice(0, 90)}</span></div>`).join("")
      : '<div style="padding:22px;text-align:center">最近 30 分钟无事件</div>';
  } catch (e) { const box = $("#ev-box"); if (box) box.textContent = "事件扫描失败: " + e; }
}

// ---------- 控制台（阶段1）----------
let consoleTimer = null;
let consoleAuth = null;

// ---- 一键预热卡（数据源 /api/warmup/*；状态灯全局轮询回调也驱动它）----
async function renderWarmupCard() {
  const head = $("#warmup-head"), body = $("#warmup-body"), act = $("#warmup-actions");
  if (!head || !body || !act) return;   // 已切离控制台
  let w = null;
  try { w = await getJSON("/api/warmup/status"); } catch (e) { head.textContent = "状态不可用"; return; }
  window._warmupState = w;   // 供全局灯回调与外部查阅
  const st = w.status, ready = w.ready;
  // fix 2026-10-21 控制台改版：预热进行中自动展开详情折叠区，结束后保留手动状态
  const det = $("#cc-warmup-detail");
  if (det && st === "running") det.open = true;
  // 头部状态徽标
  const badge = ready ? '<span class="badge b-pass">系统就绪</span>'
    : st === "running" ? '<span class="badge b-warn">预热中…</span>'
    : st === "failed" ? '<span class="badge b-failp">预热失败</span>'
    : '<span class="badge b-off">未预热</span>';
  const when = w.finished_at || w.started_at || "";
  head.innerHTML = `${badge}<span class="xsmall muted">${esc(when ? when : "")}${st === "running" ? " · " + esc(w.step || "") : ""}</span>`;
  // 动作区
  const canStart = st !== "running";
  act.innerHTML = `
    ${canStart ? `<span class="tag op" onclick="warmupStart()">🚀 ${ready ? "重新预热" : "一键预热"}</span>` : `<span class="tag" style="background:#FFF7E6;color:#B45309">⏳ 编排进行中…</span>`}
    ${w.ping_task ? `<span class="tag" onclick="location.hash='#/records/detail/${esc(w.ping_task)}'">📋 冒烟测试记录 ${esc(w.ping_task.slice(1, 15))}</span>` : ""}
    <span class="tag" onclick="warmupShowLog()">📄 预热日志</span>`;
  // 步骤区（编排真实步骤 + 实时环境核查）
  const dots = { ok: "g", skip: "gy", fail: "r", cur: "y pulse" };
  const stCn = { ok: "✓", skip: "跳过", fail: "✗", cur: "…" };
  const stepsHtml = (w.steps || []).map(s =>
    `<div class="ws"><span class="dot ${dots[s.status] || "gy"}"></span><span class="sts">${s.status === "skip" ? "跳过" : s.name}</span><span class="wd">${esc(s.detail || "")}</span></div>`).join("");
  // 实时核查行（实体在线 + CSV 新鲜，每 10s 与灯同源）
  const envRows = (w.live_entities || []).map(e =>
    `<div class="ws"><span class="dot ${e.running ? "g" : "r"}"></span><span class="sts">${esc(e.display)}</span><span class="wd">${e.running ? "进程在线" : "未运行"}</span></div>`).join("")
    + Object.entries(w.live_csv || {}).map(([k, v]) =>
      `<div class="ws"><span class="dot ${v.fresh ? "g" : (v.age_s != null ? "y" : "r")}"></span><span class="sts">${k.toUpperCase()} 探针</span><span class="wd">${v.age_s != null ? `${v.age_s}s 前更新${v.fresh ? "（新鲜）" : "（停滞）"}` : "无 CSV"}</span></div>`).join("");
  body.innerHTML = `
    ${stepsHtml ? `<div class="warmup-steps">${stepsHtml}
      ${st === "running" ? `<div class="ws cur"><span class="dot y pulse"></span><span class="sts">${esc(w.step || "")}</span><span class="wd">进行中</span></div>` : ""}</div>` : ""}
    ${st === "failed" ? `<div class="note" style="border-color:#FCA5A5;background:#FEF2F2">失败原因：${esc(w.error || "未知")}。已完成步骤见上；实体保留当前状态（不回滚），可修复后重新预热。</div>` : ""}
    <div class="note small mt">实时核查（每 10s 刷新，与顶栏灯同源）：
      <div class="warmup-steps">${envRows}</div>
      ${st === "idle" && !ready ? "开机后点「一键预热」或运行 warmup.sh；预热会自动跳过已在运行的实体。" : ""}</div>`;
}
async function warmupStart() {
  if (!confirm("一键预热将：重建网络命名空间 → 按依赖序启动未运行的实体 → 等 ST 注册 → 跑 3 秒 ping 冒烟测试（ST-1→GW-6）→ 确认探针有新数据。\n已在运行的实体会跳过（不会重启/停止）。确认执行？")) return;
  const { data } = await postJSON("/api/warmup/start", { confirm: true });
  if (!data.ok && data.error) { alert("预热发起失败：" + data.error); return; }
  renderWarmupCard();
}
async function warmupShowLog() {
  try {
    const d = await getJSON("/api/warmup/log");
    $("#modal-title").textContent = "预热日志（data/warmup.log 尾部）";
    $("#modal-body").textContent = (d.lines || []).join("\n") || "（暂无日志）";
    $("#modal-mask").classList.remove("hidden");
  } catch (e) { alert("日志读取失败：" + e.message); }
}
// 全局就绪灯状态变化回调：控制台打开时联动刷新预热卡
function onWarmupStateChange(st, w) { if ($("#warmup-card")) renderWarmupCard(); }

async function viewConsole() {
  document.title = "控制台 · OpenSAND 仿真控制台";
  if (consoleTimer) clearInterval(consoleTimer);
  // fix 2026-10-21 控制台改版：工况/拓扑/对账/网元四区结构；"GW 实时指标"与"ST 上行吞吐"
  // 两张趋势图已移除（能力完整保留在「运行监控」页，含更全的方向/MODCOD/CN 图与自定义窗口）
  main.innerHTML = `
  <h2 class="page-title">仿真控制台 <span class="desc">OpenSAND Control Center · 网元自动发现 · 真实状态 · 受控启停（SAT → GW → ST）</span></h2>
  <div id="console-banner"></div>
  <div class="card" id="cc-status-card">
    <div class="flexb"><h3 style="margin:0">当前运行工况</h3>
      <div id="warmup-head"></div></div>
    <div class="grid cc-kv">
      <div class="card pc-kv-live" style="margin:0;box-shadow:none" id="cc-mode"><div class="small muted">运行模式</div><span class="muted small">读取中…</span></div>
      <div class="card pc-kv-live" style="margin:0;box-shadow:none" id="cc-delay"><div class="small muted">仿真链路时延</div><span class="muted small">读取中…</span></div>
    </div>
    <div class="cc-actions">
      <button class="op-btn" onclick="warmupStart()">🚀 一键预热</button>
      <button class="op-btn light" onclick="doStart('all')">▶ 启动全部</button>
      <button class="op-btn stopping" onclick="doStopAll()">⏹ 停止全部</button>
      <button class="op-btn ghost" onclick="doInitNetns()">🛠 网络维护初始化</button>
    </div>
    <div id="console-result" class="mt"></div>
    <details class="cc-warmup-detail" id="cc-warmup-detail">
      <summary><b>预热详情 · 实时核查</b> <span class="small muted">命名空间 → 四实体启动 → 等待注册 → ping 冒烟 → 探针确认</span></summary>
      <div class="mt"><div class="raw-list" id="warmup-actions"></div><div id="warmup-body"></div></div>
    </details>
  </div>
  <div class="card">
    <div class="flexb"><h3 style="margin:0">链路拓扑与连通性</h3></div>
    <div class="grid cc-topo" id="cc-topo"></div>
    <div class="cc-note small muted">前向 GW → SAT → ST 地球站（DVB-S2 TDM 共享载波）· 返向 ST → SAT → GW（MF-TDMA / DAMA・随机接入）· 双向链路状态独立</div>
    <div class="cc-actions cc-actions-3">
      <button class="op-btn ghost" onclick="gotoTestTask('ping')">📡 Ping 诊断</button>
      <button class="op-btn ghost" onclick="location.hash='#/params'">⚙ 链路参数</button>
      <button class="op-btn ghost" onclick="location.hash='#/params'" title="衰减插件 / 差错插入在参数页配置（Ideal/File/OnOff/Triangular）">⚡ 故障注入</button>
    </div>
  </div>
  <div class="card">
    <div class="flexb"><h3 style="margin:0">业务流量对账 <span class="small muted">最近 15 分钟窗口</span></h3>
      <div class="seg">
        <button class="chip on" id="cc-recon-rate" onclick="setReconMode('rate')">速率</button>
        <button class="chip" id="cc-recon-count" onclick="setReconMode('count')">累计</button>
      </div></div>
    <div class="grid cc-stat-grid" id="cc-recon"></div>
  </div>
  <h3 class="cc-sec-title">网元运行状态 <span class="small muted">SAT → GW → ST · 卡片内为真实进程/探针数据</span></h3>
  <div id="console-cards" class="grid cc-ent-grid"></div>
  <div class="cc-note small muted mt">注：未采集处标注「—」，不以 0 冒充；趋势与历史曲线见「运行监控」页（双向业务交付、载波、C/N、MODCOD、队列等完整图表）；「链路参数 / 故障注入」本页仅入口，修改与生效规则见参数页。</div>`;
  await renderConsoleBanner();   // 先取授权状态（consoleAuth），再渲染含按钮的网元卡——并发会读到旧授权态致按钮误禁用
  await Promise.all([renderConsoleStatus(), renderConsoleCards(), renderReconCards(true)]);
  renderWarmupCard();   // 涉及 warmup 状态接口，尾部加载不阻塞首屏
  consoleTimer = setInterval(async () => {
    await Promise.all([renderConsoleBanner(), renderConsoleCards(), renderReconCards(true), renderWarmupCard()]);
  }, 10000);
}

async function renderConsoleBanner() {
  const d = await getJSON("/api/console/agents-status");
  consoleAuth = d;
  const a = d.agent || {};
  const chips = [];
  chips.push(`<span class="light">${a.agent_installed ? '✅ 特权代理已安装' : '⚠️ 特权代理未安装'}<span class="dot ${a.agent_installed ? 'g' : 'y'}"></span></span>`);
  chips.push(`<span class="light">${a.agent_authorized ? '✅ sudo 已授权' : '⛔ 未授权，暂不可执行'}<span class="dot ${a.agent_authorized ? 'g' : 'r'}"></span></span>`);
  chips.push(`<span class="light">IPv4 转发: ${d.ip_forward ? '开启' : '关闭'}<span class="dot ${d.ip_forward ? 'g' : 'r'}"></span></span>`);
  const nsOK = d.netns_expected.every(n => d.netns_present.includes(n));
  chips.push(`<span class="light">命名空间 ${d.netns_present.length}/${d.netns_expected.length}<span class="dot ${nsOK ? 'g' : 'r'}"></span></span>`);
  let warn = "";
  if (!a.agent_installed) warn = `<div class="note warn mt">⚠️ 特权代理未安装。按安全约束，Web 后端拒绝调用项目内可写脚本；安装命令：` +
    `<code style="user-select:all">sudo install -o root -g root -m 0755 ${esc(a.agent_source)} ${esc(a.agent_path)}</code>` +
    `　随后添加单条 sudoers 授权（详见交付说明）。安装前仅可查看状态与计划。</div>`;
  else if (!a.agent_authorized) warn = `<div class="note warn mt">⛔ ${esc(a.reason || '未授权，暂不可执行')}。所有启动/停止/初始化操作将被拒绝；只读状态与计划预览可用。</div>`;
  else if (d.init_needed) warn = `<div class="note warn mt">⚠️ 检测到网络前置条件未满足（转发/命名空间，通常在虚拟机重启后出现）——<span class="link" onclick="doInitNetns()" style="cursor:pointer">执行网络初始化</span> 后即可启动实体。</div>`;
  else warn = `<div class="note mt">✅ 前置条件全部满足（授权可用、转发开启、命名空间齐全）。</div>`;
  $("#console-banner").innerHTML = `<div class="lights" style="flex-wrap:wrap;gap:8px">${chips.join("")}</div>${warn}`;
}

// —— fix 2026-10-21 控制台改版：工况/拓扑/网元卡全部挂真实数据源 ——

// 当前运行工况：运行模式（ST 接入方式）+ 链路时延（ConstantDelay 配置值），来自 /api/params/inventory
async function renderConsoleStatus() {
  const modeEl = $("#cc-mode"), delayEl = $("#cc-delay");
  if (!modeEl || !delayEl) return;
  let inv = null;
  try { inv = await getJSON("/api/params/inventory"); } catch (e) {
    modeEl.innerHTML = delayEl.innerHTML = `<span class="muted small">参数读取失败：${esc(e.message)}</span>`; return;
  }
  const val = (ent, key) => {
    const e = (inv.entities || {})[ent];
    if (!e || e.error) return null;
    const p = (e.params || []).find(x => x.key === key);
    return p ? p.value : null;
  };
  const stMode = (ent) => {
    const dama = val(ent, "dama_enabled") === "true", ra = val(ent, "ra.enabled") === "true",
          scpc = val(ent, "scpc_enabled") === "true";
    return dama ? "DAMA（按需分配）" : scpc ? "SCPC（专属载波）" : ra ? "随机接入 SALOHA" : "未知（各模式均未启用）";
  };
  modeEl.innerHTML = `<div class="small muted">运行模式（接入方式）</div>
    <b class="pc-kv-val">ST-1 ${esc(stMode("st1"))} · ST-2 ${esc(stMode("st2"))}</b>`;
  const dv = val("gw", "delay_value");
  delayEl.innerHTML = `<div class="small muted">仿真链路时延</div>
    <b class="pc-kv-val">${esc(dv ?? "—")} <i>ms · 单向一跳</i></b>`;
}

// 跳转业务测试页并预选任务（Ping 诊断等入口用）
function gotoTestTask(taskId) {
  location.hash = "#/testing";
  const t = setInterval(() => {
    if (document.getElementById("tb-scns")) { clearInterval(t); try { setTask(taskId); } catch (e) {} }
  }, 120);
  setTimeout(() => clearInterval(t), 8000);
}

async function renderConsoleCards() {
  const d = await getJSON("/api/console/status");
  const authorized = consoleAuth && consoleAuth.agent && consoleAuth.agent.agent_authorized;
  const ents = d.entities || [];
  // —— 拓扑节点卡（GW / SAT / 终端群）——
  const gw = ents.find(e => e.kind === "gw"), sat = ents.find(e => e.kind === "sat"),
        sts = ents.filter(e => e.kind === "st");
  const nodeBadge = (on, txt) => `<span class="badge ${on ? 'b-pass' : 'b-failp'}">${on ? txt : '离线'}</span>`;
  const nodeRow = (title, badge, line1, line2) =>
    `<div class="card cc-node"><div class="flexb"><b>${esc(title)}</b>${badge}</div>
      <div class="small muted mt" style="line-height:1.9">${line1}<br>${line2}</div></div>`;
  const stNum = sts.filter(e => e.running).length;
  const topo = [];
  if (gw) topo.push(nodeRow(gw.display, nodeBadge(gw.running, "连接在线"),
    `netns <b>${esc(gw.netns)}</b> · ${gw.running ? "PID " + gw.pid : "未运行"}`,
    `网关侧：前向调度 / 返向接收 · CSV ${gw.csv && gw.csv.age_s != null ? gw.csv.age_s.toFixed(0) + "s 前" : "—"}`));
  if (sat) topo.push(nodeRow(sat.display, nodeBadge(sat.running, "透明转发"),
    `netns <b>${esc(sat.netns)}</b> · ${sat.running ? "PID " + sat.pid : "未运行"}`,
    `透明转发中继（无业务日志）· 上下行物理层透传`));
  topo.push(nodeRow(`终端群（${sts.length} 个）`, nodeBadge(sts.length > 0, `${stNum} 个在线`),
    sts.map(s => `<span class="dot ${s.running ? 'g' : 'r'}"></span>${esc(s.display)} `).join(""),
    `接入：见「当前运行工况」· CSV 新鲜度见网元卡`));
  const topoEl = $("#cc-topo");
  if (topoEl) topoEl.innerHTML = topo.join("");
  // —— 网元卡 2×2 ——
  $("#console-cards").innerHTML = ents.map(e => {
    const entKey = e.kind === "st" ? "st" + e.id : e.kind;
    const logEnt = e.kind === "gw" ? "gw6" : (e.kind === "sat" ? null : "st" + e.id);
    const csvAge = e.csv && e.csv.age_s != null ? `${e.csv.age_s.toFixed(0)}s 前更新` : (e.csv ? "无CSV" : "—");
    const btns = [];
    btns.push(logEnt
      ? `<button class="op-btn ghost entb" onclick="showEntityLog('${logEnt}')">日志</button>`
      : `<button class="op-btn ghost entb" disabled title="SAT 透明转发进程无业务日志白名单">日志</button>`);
    if (e.running) {
      btns.push(`<button class="op-btn ghost entb" ${!authorized ? "disabled" : ""} onclick="doRestart('${entKey}', '${e.display}')">重启</button>`);
      btns.push(`<button class="op-btn ghost entb stopping" ${!authorized ? "disabled" : ""} onclick="doStop('${entKey}', '${e.display}')">停止</button>`);
    } else {
      btns.push(`<button class="op-btn ghost entb" disabled>重启</button>`);
      btns.push(`<button class="op-btn light entb" ${(!authorized || !e.can_start) ? "disabled" : ""} onclick="doStart('${entKey}')">启动</button>`);
    }
    return `<div class="card ent-card">
      <div class="flexb"><b style="font-size:15px">${e.display}</b>
        <span class="badge ${e.running ? 'b-pass' : 'b-failp'}">${e.running ? '运行中 PID ' + e.pid : '未运行'}</span></div>
      <div class="small muted mt" style="line-height:2">
        <span class="dot ${e.netns_ok ? 'g' : 'r'}"></span> netns <b>${esc(e.netns)}</b> ${e.netns_ok ? "存在" : "缺失"}　·
        <span class="dot ${e.csv && e.csv.age_s != null && e.csv.age_s < 10 ? 'g' : (e.running ? 'y' : 'gy')}"></span> 探针 CSV：${esc(csvAge)}${e.start_time ? `　·　🕒 ${esc(e.start_time)}` : ""}<br>
        ${e.deps.length ? `依赖：${e.deps.map(x => x.toUpperCase()).join(" + ")}` : "无依赖"}
      </div>
      ${e.block_reasons && e.block_reasons.length && !e.running ? `<div class="note" style="margin:8px 0">⚠ ${e.block_reasons.map(esc).join("；")}</div>` : ""}
      <div class="mt ent-btns">${btns.join("")}</div>
    </div>`;
  }).join("");
}

// 实体日志查看（只读白名单接口，取尾部窗口）
async function showEntityLog(ent) {
  try {
    const d = await getJSON(`/api/monitor/enginelog?entity=${encodeURIComponent(ent)}&limit=120`);
    $("#modal-title").textContent = `${ent} 引擎日志（尾部 ${d.lines ? d.lines.length : 0} 行）`;
    $("#modal-body").textContent = (d.lines || []).join("\n") || "（无日志内容）";
    $("#modal-mask").classList.remove("hidden");
  } catch (e) {
    $("#modal-title").textContent = ent + " 日志读取失败";
    $("#modal-body").textContent = e.message;
    $("#modal-mask").classList.remove("hidden");
  }
}

// 受控重启：先 TERM 停止（复核退出）再按依赖拉起；两步均为白名单代理动作
async function doRestart(entity, disp) {
  if (!(consoleAuth && consoleAuth.agent && consoleAuth.agent_authorized)) {
    showResult("⛔ 未授权，暂不可执行"); return;
  }
  if (!confirm(`确认重启 ${disp}？\n先受控停止（仅 TERM 该实体进程，检查下级依赖），退出复核后自动拉起。`)) return;
  showResult(`重启 ${disp} 中…（停止 → 等待退出 → 启动，约 5~10 秒）`);
  let okStop = false, okStart = false, detail = "";
  try {
    let r = await fetch("/api/console/stop", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity, confirm: true }) });
    let d = await r.json();
    okStop = (d.status !== "error");
    detail += `${disp} 停止：${esc(d.status || d.error || "")}；`;
    if (okStop) {
      r = await fetch("/api/console/start", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity }) });
      d = await r.json();
      okStart = (d.status !== "error");
      detail += `启动：${esc(d.status || d.error || "")}`;
    } else {
      detail += `启动未执行（停止失败）`;
    }
  } catch (e) { detail += "请求异常：" + esc(String(e)); }
  showResult(`${okStop && okStart ? "✅" : "⚠️"} ${detail}`);
  await Promise.all([renderConsoleCards(), renderConsoleStatus()]);
}

// —— 业务流量对账卡（4 卡 2×2 · 速率/累计切换）——
let ccReconMode = "rate";   // "rate"（Mbps 窗口峰值/均值）| "count"（窗口累计字节）
let ccReconCache = null;
function setReconMode(m) {
  if (m !== "rate" && m !== "count") return;
  ccReconMode = m;
  const a = $("#cc-recon-rate"), b = $("#cc-recon-count");
  if (a) a.classList.toggle("on", m === "rate");
  if (b) b.classList.toggle("on", m === "count");
  renderReconCards(false);
}
function _ccRateStat(vals) {  // Kbps 数组 → 峰值/均值/样本数
  if (!vals || !vals.length) return null;
  const vs = vals.filter(v => v != null);
  if (!vs.length) return null;
  return { peak: Math.max(...vs), mean: vs.reduce((a, b) => a + b, 0) / vs.length, n: vs.length };
}
function _ccWinDelta(series) { // counter 序列 {ts,v}（1s 桶末值）→ 窗口字节差
  if (!series || !series.v || series.v.length < 2) return null;
  const a = series.v[0], b = series.v[series.v.length - 1];
  return (a != null && b != null && b >= a) ? (b - a) : null;
}
function _ccWinSum(series) {   // count 型序列窗口求和
  if (!series || !series.v || !series.v.length) return null;
  const vs = series.v.filter(v => v != null);
  return vs.length ? vs.reduce((a, b) => a + b, 0) : null;
}
async function renderReconCards(refresh) {
  const el = $("#cc-recon"); if (!el) return;
  if (refresh || !ccReconCache) {
    try { ccReconCache = await getJSON("/api/monitor/data?scope=overview&range=15&groups=service,ra"); }
    catch (e) { el.innerHTML = `<div class="note">对账数据不可用：${esc(e.message)}</div>`; return; }
  }
  const d = ccReconCache, ents = (d.entities || {});
  const ser = (ent, key) => ((ents[ent] || {}).series || {})[key] || null;
  const noData = `<span class="muted">未采集<span class="xsmall muted">（探针列无窗口样本）</span></span>`;
  const mbps = v => v == null ? null : (v / 1000).toFixed(Math.abs(v) >= 10000 ? 1 : 2);
  const fmtB = v => v == null ? "—" : (v >= 1048576 ? (v / 1048576).toFixed(2) + " MB" : (v >= 1024 ? (v / 1024).toFixed(1) + " KB" : v + " B"));

  // 四卡数据源（全部 lan_service_bytes 真实探针 + ra 容量拒绝计数）
  // fix 2026-11-11 TerminalLifecycle：此前固定 ST-1/ST-2，st3+ 的收发与丢弃不计入合计。
  // 改为按响应实体键动态聚合（后端按目录发现终端）；缺序列终端自动跳过，不虚构。
  const stKeysCc = Object.keys(ents).filter(k => /^st\d+$/.test(k)).sort((a, b) => +a.slice(2) - +b.slice(2));
  const stNameCc = k => "ST-" + k.slice(2);
  const txOf = k => ser(k, "lan_service_bytes.tx_tap_read"), txrOf = k => ser(k, "lan_service_bytes.tx_tap_read.rate");
  const rxOf = k => ser(k, "lan_service_bytes.rx_delivered"), rxrOf = k => ser(k, "lan_service_bytes.rx_delivered.rate");
  const gwDeliv = ser("gw6", "lan_service_bytes.rx_delivered"), gwDelivR = ser("gw6", "lan_service_bytes.rx_delivered.rate");
  const wf = ["gw6", ...stKeysCc].map(en => ser(en, "lan_service_bytes.rx_write_fail"))
    .map(_ccWinDelta).reduce((a, b) => (a == null ? b : (b == null ? a : a + b)), null);
  const ld = ["gw6", ...stKeysCc].map(en => ser(en, "lan_service_bytes.rx_link_down_drop"))
    .map(_ccWinDelta).reduce((a, b) => (a == null ? b : (b == null ? a : a + b)), null);
  const capDrop = _ccWinSum(ser("gw6", "aloha.capacity_drops.premium"));
  // 丢弃卡数据存在性：任一输入列有窗口样本即视为已采集（值 0 = 无丢弃，真实数据；全部缺样本才显示未采集）
  const dropColsPresent = ["gw6", ...stKeysCc].some(en =>
    ["lan_service_bytes.rx_write_fail", "lan_service_bytes.rx_link_down_drop", "aloha.capacity_drops.premium"]
      .some(ky => ser(en, ky)));
  const dropView = () => !dropColsPresent ? noData
    : `<b class="cc-stat-val" style="font-size:22px">交付失败 ${fmtB(wf ?? 0)} · 链断丢弃 ${fmtB(ld ?? 0)}</b>
      <div class="cc-stat-sub">容量预算拒绝（SALOHA/Premium）：${capDrop == null ? "未采集" : capDrop + " 包"}</div>`;

  const rateView = (rs, note) => {   // 速率视图主值+副行
    const s = _ccRateStat(rs);
    return s ? `<b class="cc-stat-val">${mbps(s.peak)}<i>Mbps</i></b>
      <div class="cc-stat-sub">均值 ${mbps(s.mean)} · ${s.n} 秒样本（主值=窗口峰值）</div>${note || ""}` : noData;
  };
  const cntView = (delta, note) => delta == null ? noData
    : `<b class="cc-stat-val">${fmtB(delta)}</b><div class="cc-stat-sub">窗口累计（近 15 分钟）· counter 首末差</div>${note||""}`;

  let cards;
  if (ccReconMode === "rate") {
    const sPk = k => _ccRateStat((txrOf(k) || {}).v), gPk = k => _ccRateStat((rxrOf(k) || {}).v);
    const anyS = stKeysCc.some(k => sPk(k)), anyG = stKeysCc.some(k => gPk(k));
    const sumS = anyS ? stKeysCc.reduce((a, k) => a + (sPk(k) ? sPk(k).peak : 0), 0) : null;
    const sumG = anyG ? stKeysCc.reduce((a, k) => a + (gPk(k) ? gPk(k).peak : 0), 0) : null;
    const perSt = pk => `<div class="cc-stat-sub">${stKeysCc.map(k => `${stNameCc(k)} ${pk(k) ? mbps(pk(k).peak) : "—"}`).join(" / ")} Mbps（各自峰值）</div>`;
    cards = [
      { t: "ST 发送 · 返向业务输入", v: anyS ? `<b class="cc-stat-val">${mbps(sumS)}</b><i>Mbps合计峰值</i>` : noData,
        n: perSt(sPk) },
      { t: "GW 接收交付 · 返向", v: rateView((gwDelivR || {}).v) },
      { t: "ST 接收交付 · 前向", v: anyG ? `<b class="cc-stat-val">${mbps(sumG)}</b><i>Mbps合计峰值</i>` : noData,
        n: perSt(gPk) },
      { t: "丢弃与交付失败（窗口内）", v: dropView() },
    ];
  } else {
    const td = k => _ccWinDelta(txOf(k)), rd = k => _ccWinDelta(rxOf(k)), gd = _ccWinDelta(gwDeliv);
    const anyT = stKeysCc.some(k => td(k) != null), anyR = stKeysCc.some(k => rd(k) != null);
    const sumT = anyT ? stKeysCc.reduce((a, k) => a + (td(k) || 0), 0) : null;
    const sumR = anyR ? stKeysCc.reduce((a, k) => a + (rd(k) || 0), 0) : null;
    const subSt = dOf => `<div class="cc-stat-sub">${stKeysCc.map(k => `${stNameCc(k)} ${fmtB(dOf(k))}`).join(" · ")}</div>`;
    cards = [
      { t: "ST 发送 · 返向业务输入", v: anyT ? `<b class="cc-stat-val">${fmtB(sumT)}</b>` : noData,
        n: subSt(td) },
      { t: "GW 接收交付 · 返向", v: gd == null ? noData : `<b class="cc-stat-val">${fmtB(gd)}</b>` },
      { t: "ST 接收交付 · 前向", v: anyR ? `<b class="cc-stat-val">${fmtB(sumR)}</b>` : noData,
        n: subSt(rd) },
      { t: "丢弃与交付失败（窗口内）", v: dropView() },
    ];
  }
  el.innerHTML = cards.map(c => `
    <div class="card cc-stat">
      <div class="cc-stat-lab">${esc(c.t)}</div>
      <div class="cc-stat-main">${c.v}</div>
      ${c.n || ""}
    </div>`).join("");
}

async function doStart(entity) {
  if (!(consoleAuth && consoleAuth.agent && consoleAuth.agent.agent_authorized)) {
    showResult("⛔ 未授权，暂不可执行（安装/授权步骤见页面顶部横幅）"); return;
  }
  showResult(entity === "all" ? "启动中… SAT → GW → ST（未运行的实体按顺序启动）" : "执行中… " + entity);
  try {
    const r = await fetch("/api/console/start", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity }) });
    const d = await r.json();
    renderOpResult(d);
  } catch (e) { showResult("请求失败: " + e); }
  await renderConsoleCards();
}

async function doStopAll() {
  if (!(consoleAuth && consoleAuth.agent && consoleAuth.agent.agent_authorized)) {
    showResult("⛔ 未授权，暂不可执行"); return;
  }
  if (!confirm("确认停止全部实体？\n将按 ST → GW → SAT 逆序逐个受控停止并复核，未运行的自动跳过。")) return;
  showResult("停止中… ST → GW → SAT");
  try {
    const r = await fetch("/api/console/stop", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: "all", confirm: true }) });
    const d = await r.json();
    renderOpResult(d);
  } catch (e) { showResult("请求失败: " + e); }
  await renderConsoleCards();
}

async function doStop(entity, disp) {
  if (!(consoleAuth && consoleAuth.agent && consoleAuth.agent.agent_authorized)) {
    showResult("⛔ 未授权，暂不可执行"); return;
  }
  if (!confirm(`确认受控停止 ${disp}？（仅 TERM 该实体进程，先自动检查下级依赖）`)) return;
  try {
    const r = await fetch("/api/console/stop", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity, confirm: true }) });
    const d = await r.json();
    renderOpResult(d);
  } catch (e) { showResult("请求失败: " + e); }
  await renderConsoleCards();
}

async function doInitNetns() {
  if (!(consoleAuth && consoleAuth.agent && consoleAuth.agent.agent_authorized)) {
    showResult("⛔ 未授权，暂不可执行"); return;
  }
  try {
    let r = await fetch("/api/console/init-netns", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    let d = await r.json();
    if (d.status === "plan_required") {
      renderOpResult(d, "检测到需网络变更，计划如下（确认后执行）");
      if (!confirm("将执行网络初始化（见页面计划），确认？")) return;
      r = await fetch("/api/console/init-netns", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
      d = await r.json();
    }
    renderOpResult(d);
  } catch (e) { showResult("请求失败: " + e); }
  await renderConsoleCards();
}

// 拓扑计划预览按钮已按需移除；只读 API /api/console/topology-plan 保留（诊断用途）
function showResult(text) {
  const el = $("#console-result");
  if (el) el.innerHTML = `<div class="note">${esc(text)}</div>`;
}

function renderOpResult(d, pre) {
  const el = $("#console-result");
  if (!el) return;
  const rows = (d.results || []).map(x => {
    const st = x.status || x.agent?.status || "?";
    const badge = { ok: "b-pass", skipped: "b-info", blocked: "b-failm", error: "b-failp",
                    unauthorized: "b-failp" }[st] || "b-info";
    const extra = x.reason || x.agent?.reason || "";
    const verified = x.verified_running ? "已复核运行中" : (x.verified_stopped ? "已复核已停止" : "");
    return `<div class="evline"><span class="badge ${badge}">${st}</span><b>${esc(x.entity || x.action)}</b>` +
      `<span class="small muted">${esc(extra)} ${verified}</span>` +
      (x.agent?.pid ? `<span class="small">PID ${x.agent.pid}</span>` : "") +
      (x.agent?.log ? `<span class="link small" onclick="showRaw('启动日志','/api/tasks/x')" style="pointer-events:none">${esc(x.agent.log)}</span>` : "") +
      `</div>`;
  }).join("") || `<div class="small muted">${esc(d.reason || d.error || "无结果")}</div>`;
  const plan = d.plan ? `<div class="small muted mt">计划: ${esc(JSON.stringify(d.plan.steps?.map(s => s.step + " → " + s.state)))}</div>` : "";
  el.innerHTML = `${pre ? `<div class="small muted">${esc(pre)}</div>` : ""}<div class="note">${rows}</div>${plan}`;
}

// ---------- 测试记录（三视图整合页） ----------
const RECORDS_TABS = [["", "统计摘要"], ["history", "历史记录"], ["detail", "任务详情"]];
function recordsTabs(active) {
  return `<div class="rtabs">${RECORDS_TABS.map(([k, name]) =>
    `<a class="rtab ${k === active ? "on" : ""}" href="#/records${k ? "/" + k : ""}">${name}</a>`).join("")}</div>`;
}
async function viewRecords(sub, arg) {
  if (sub === "history") { await viewHistory(); }
  else if (sub === "detail") { await viewAnalyze(arg); }
  else { await viewOverview(); }
  main.insertAdjacentHTML("afterbegin",
    recordsTabs(sub === "history" ? "history" : (sub === "detail" ? "detail" : "")));
}

// ---------- 业务测试（Web 一键执行：Ping / TCP / UDP，真实进程 + 实时窗口） ----------
const TEST_STATUS_CN = {
  preparing: "准备中", starting_server: "正在启动接收端", testing: "正在测试",
  collecting: "正在汇总结果", archiving: "正在归档", done: "已完成",
  failed: "测试失败", stopped: "已取消",
};

// ---------- 业务测试工作台（能力对照后端 tester.py + agent 白名单，未实现的能力不放控件） ----------
/* 真实能力边界（审计结论，控件据此渲染）：
   ping: 时长1~3600s / 间隔0.1~60s / 报文0~1400B；超时固定3s（代理命令白名单），count=时长/间隔自动推导。
   tcp : 时长1~3600s / 统计间隔1~60s；并行流(-P)/反向模式(-R)/MSS 白名单未开放 → 不提供控件。
   udp : 速率≤100M(KMG)；报文长8~1472B，不传则用 iperf3 默认动态长度；传 size 需特权代理≥1.3.0（旧版被后端明确拒绝）。
   并发 ≤4（MAX_CONCURRENT），超出直接拒绝（无排队）；取消=按任务PID受控TERM。 */
const TEST_PROTO = {
  ping: { name: "Ping", kind: "ping", sub: "链路可达 / RTT / 丢包" },
  tcp: { name: "TCP", kind: "iperf3_tcp", sub: "吞吐速率（发送/接收分别统计）" },
  udp: { name: "UDP", kind: "iperf3_udp", sub: "丢包率 / 抖动 / 实际送达速率" },
};
/* 5 个编号任务入口（fix 2026-10-21 用户决策精简）：01/02/03 单协议任务；04 多终端并发；05 双向同时。
   原「长时间运行」= 02/03 加长时长（时长预设含 1800/3600，能力无损）；
   原「更多测试（参数对比）」= 01/02/03 多次发起改参数实现（历史记录全归档可对比）。
   全部由真实执行引擎支撑（单任务或并发多任务），无虚构场景 */
const TEST_TASKS = [
  { id: "ping",  title: "Ping 测试", sub: "链路可达 · RTT · 丢包率", fixed: "ping" },
  { id: "tcp",   title: "TCP 测试", sub: "吞吐速率 · 收发分别统计", fixed: "tcp" },
  { id: "udp",   title: "UDP 测试", sub: "丢包率 · 抖动 · 实际送达速率", fixed: "udp" },
  { id: "multi", title: "多终端上下行测试", sub: "多对一 / 一对多 / 双向并发", protos: ["ping", "tcp", "udp"] },
  { id: "dual",  title: "双向同时传输测试", sub: "同一对实体正反双向 · 各向独立统计", protos: ["ping", "tcp", "udp"] },
];
let _State = { entities: [], task: null, scn: "ping", dirMode: "fwd", combo: null, tasks: {}, pollTimer: null,
  src: null, dst: null, mtopo: "sts-gw", msts: [], dur: 10, iv: 1, size: 64, udpSize: "", tcpSize: "", statIv: 1, rate: "10M",
  pendingSig: null };
// _State.task: 当前任务（null=未选）；scn: 协议 ping/tcp/udp；combo: multi/dual 组合任务标记
// mtopo: sts-gw 多ST→GW(多对一) | gw-sts GW→多ST(一对多) | mesh 双向并发(每个选定终端与 GW 互发)
// msts: 选中的终端 netns 列表（动态来自 /api/test/entities，不写死）；udpSize/tcpSize: ""=不传（iperf3 默认）

async function viewTesting() {
  document.title = "业务测试 · OpenSAND 卫星通信仿真控制台";
  main.innerHTML = `
  <h2 class="page-title">业务测试 <span class="desc">真实执行 · 结果自动归档 · 支持多终端并发与双向同时传输</span></h2>
  <div class="tb-steps">
    <span class="tb-step on" id="tbs-1"><i>1</i>选择任务</span><span class="tb-arrow">→</span>
    <span class="tb-step" id="tbs-2"><i>2</i>配置对象</span><span class="tb-arrow">→</span>
    <span class="tb-step" id="tbs-3"><i>3</i>配置参数</span><span class="tb-arrow">→</span>
    <span class="tb-step" id="tbs-4"><i>4</i>执行与结果</span>
  </div>
  <div class="card"><div class="small muted mb">选择测试任务 · 选中后按 测试对象 → 测试参数 逐步配置</div><div class="tb-scn-grid" id="tb-scns"></div></div>
  <div class="card mt" id="tb-config"></div>
  <div id="exec-cards"></div>`;
  await loadTestEntities();
  renderTaskBar();
  renderConfig();
  // 恢复运行中的任务卡
  Object.entries(_State.tasks).forEach(([tid, t]) => { if (t.open) addTaskCard(tid, t.dir); else delete _State.tasks[tid]; });
  if (Object.values(_State.tasks).some(t => t.open)) _startPoll();
}

async function loadTestEntities() {
  try { const d = await getJSON("/api/test/entities"); _State.entities = d.entities || []; }
  catch (e) { _State.entities = []; }
}

// 步骤条：n=当前已到达的最大步骤（1=仅选任务，3=对象与参数已配置；4 由任务卡激活）
function setSteps(n) {
  ["1", "2", "3", "4"].forEach((x, i) => { const el = document.getElementById("tbs-" + x); if (el) el.classList.toggle("on", i < n); });
}

function renderTaskBar() {
  const box = $("#tb-scns"); if (!box) return;
  box.innerHTML = TEST_TASKS.map((t, i) =>
    `<button class="tb-scn ${_State.task === t.id ? "on" : ""}" onclick="setTask('${t.id}')">
      <b><i class="tb-no">${String(i + 1).padStart(2, "0")}</i>${esc(t.title)}</b><span>${esc(t.sub)}</span></button>`).join("");
}

// 选中任务：设置组合标记与协议，进入对象/参数配置
function setTask(id) {
  const t = TEST_TASKS.find(x => x.id === id); if (!t) return;
  _State.task = id;
  _State.combo = id === "multi" ? "multi" : (id === "dual" ? "dual" : null);
  _State.dirMode = "fwd";                       // 方向在各任务内显式选择，不跨任务残留
  if (t.fixed) _State.scn = t.fixed;            // 单协议任务：协议固定
  else if (!t.protos.includes(_State.scn)) _State.scn = t.protos[0];
  renderTaskBar(); renderConfig();
  const c = document.getElementById("tb-config");
  if (c) c.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function setProto(p) {
  if (!TEST_PROTO[p]) return;
  _State.scn = p; renderConfig();
}
function setUdpSize(v) {        // UDP 报文长：空=不传；非法输入归空并回显提示
  const s = (v == null ? "" : String(v)).trim();
  if (s === "") _State.udpSize = "";
  else { const n = Math.round(+s); _State.udpSize = (n >= 8 && n <= 1472) ? n : ""; }
  renderConfig();
}
function setTcpSize(v) {        // TCP 写块长（iperf3 -l）：空=不传（默认 128K）；非 8~65536 归空
  const s = (v == null ? "" : String(v)).trim();
  if (s === "") _State.tcpSize = "";
  else { const n = Math.round(+s); _State.tcpSize = (n >= 8 && n <= 65536) ? n : ""; }
  renderConfig();
}

function entOptions(cur) {
  const running = _State.entities.filter(e => e.running);
  return running.map(e => `<option value="${esc(e.netns)}" ${e.netns === cur ? "selected" : ""}>${esc(e.display)}（${esc(e.netns)}${e.ip ? " · " + esc(e.ip) : " · 无IP"}）</option>`).join("");
}
function entLabel(netns) { const e = _State.entities.find(x => x.netns === netns); return e ? e.display : netns; }
function testSelChange() { _State.src = $("#sel-src").value; _State.dst = $("#sel-dst").value; renderConfig(); }
function swapTestDir() {
  const s = $("#sel-src").value, d = $("#sel-dst").value;
  $("#sel-src").value = d; $("#sel-dst").value = s;
  _State.src = d; _State.dst = s; renderConfig();
}
function setDirMode(m) { _State.dirMode = m; renderConfig(); }
function setDur(n) { _State.dur = +n; renderConfig(); }
function setMTopo(m) { _State.mtopo = m; renderConfig(); }
function toggleMSt(n) {
  const i = _State.msts.indexOf(n);
  if (i >= 0) { if (_State.msts.length > 1) _State.msts.splice(i, 1); }  // 至少保留一个
  else _State.msts.push(n);
  renderConfig();
}
// 协议公共参数组装（ping: 间隔/报文长；tcp: 统计间隔/可选写块长 8~65536；udp: 速率/统计间隔/可选报文长 8~1472）
function protoParams() {
  const k = TEST_PROTO[_State.scn].kind;
  const p = { duration: _State.dur };
  if (k === "ping") { p.interval = _State.iv; p.size = _State.size; }
  else if (k === "iperf3_tcp") { p.interval = _State.statIv; if (_State.tcpSize !== "" && _State.tcpSize != null) p.size = _State.tcpSize; }
  else { p.interval = _State.statIv; p.rate = _State.rate; if (_State.udpSize !== "" && _State.udpSize != null) p.size = _State.udpSize; }
  return p;
}
function dirOf(src, dst) { return entKind(dst) === "gw" ? "up" : "down"; }  // 目的为 GW=上行

// 多终端拓扑任务计划（multi 任务）：sts-gw=每终端→GW；gw-sts=GW→每终端；mesh=每终端↔GW 双向（各向独立任务）
function topoJobs() {
  if (_State.combo !== "multi") return null;
  const ents = _State.entities.filter(e => e.running);
  const gw = ents.find(e => e.kind === "gw");
  const sts = ents.filter(e => e.kind === "st" && _State.msts.includes(e.netns));
  if (!gw || !sts.length) return null;
  const kind = TEST_PROTO[_State.scn].kind;
  const jobs = [];
  for (const st of sts) {
    if (_State.mtopo === "sts-gw" || _State.mtopo === "mesh")
      jobs.push({ kind, src: st.netns, dst: gw.netns, params: protoParams(),
        label: `${st.display} → ${gw.display}`, dir: "up" });
    if (_State.mtopo === "gw-sts" || _State.mtopo === "mesh")
      jobs.push({ kind, src: gw.netns, dst: st.netns, params: protoParams(),
        label: `${gw.display} → ${st.display}`, dir: "down" });
  }
  return jobs;
}

// 组合任务计划：dual=同一对实体正反两任务并发，各向独立统计
function comboJobs() {
  if (_State.combo !== "dual") return null;
  const kind = TEST_PROTO[_State.scn].kind;
  const [s0, d0] = _State.dirMode === "rev" ? [_State.dst, _State.src] : [_State.src, _State.dst];
  return [[s0, d0], [d0, s0]].map(([s, d], i) => ({
    kind, src: s, dst: d, params: protoParams(),
    label: `${entLabel(s)} → ${entLabel(d)}（${i ? "反向" : "正向"}）`, dir: dirOf(s, d) }));
}

function renderConfig() {
  const f = $("#tb-config"); if (!f) return;
  const running = _State.entities.filter(e => e.running);
  if (!_State.task) {
    f.innerHTML = `<div class="note">请先在上方选择测试任务（01~05），再配置测试对象与参数。<br>
      <span class="xsmall muted">长时间运行 = 02/03 选时长 1800/3600；参数对比 = 多次发起 01/02/03 各改参数（历史记录可对比）。</span></div>`;
    setSteps(1); return;
  }
  if (!running.length) { f.innerHTML = `<div class="note warn">当前没有运行中的实体，无法配置测试对象。请先在仿真控制台启动实体。</div>`; setSteps(1); return; }
  _State.src = _State.src && running.some(e => e.netns === _State.src) ? _State.src : (running.find(x => x.kind === "st") || running[0]).netns;
  _State.dst = _State.dst && running.some(e => e.netns === _State.dst) && _State.dst !== _State.src ? _State.dst
    : (running.find(x => x.kind === "gw" && x.netns !== _State.src) || running.find(x => x.netns !== _State.src) || running[0]).netns;
  const t = TEST_TASKS.find(x => x.id === _State.task);
  const srcCur = _State.src, dstCur = _State.dst;
  const fwdName = `${entLabel(srcCur)} → ${entLabel(dstCur)}`;
  const revName = `${entLabel(dstCur)} → ${entLabel(srcCur)}`;
  // ---- 协议行：单协议任务固定显示；多协议任务（04/05）可选 ----
  let protoRow;
  if (t.protos) {
    protoRow = `<div class="kv-row"><label>测试协议</label>${t.protos.map(p =>
      `<button class="chip ${_State.scn === p ? "on" : ""}" onclick="setProto('${p}')">${TEST_PROTO[p].name}</button>`).join("")}
      <span class="xsmall muted">${esc(TEST_PROTO[_State.scn].sub)}</span></div>`;
  } else {
    protoRow = `<div class="kv-row"><label>测试协议</label><span class="chip on" style="cursor:default">${TEST_PROTO[t.fixed].name}</span>
      <span class="xsmall muted">本任务固定使用 ${TEST_PROTO[t.fixed].name}（${esc(TEST_PROTO[t.fixed].sub)}）</span></div>`;
  }
  const srcDst = `<div class="test-dir-row">
    <div class="dir-col"><span class="lbl">发送端（源）</span><select class="in-sel" id="sel-src" onchange="testSelChange()"><option value="">— 选择 —</option>${entOptions(srcCur)}</select></div>
    <div class="dir-swap" onclick="swapTestDir()" title="交换发送/接收端">⇄</div>
    <div class="dir-col"><span class="lbl">接收端（目的）</span><select class="in-sel" id="sel-dst" onchange="testSelChange()"><option value="">— 选择 —</option>${entOptions(dstCur)}</select></div>
  </div>`;
  const dirRow = `<div class="kv-row"><label>执行方向</label>
    ${[["fwd", "正向 " + fwdName], ["rev", "反向 " + revName]]
      .filter(([m]) => m !== "rev" || dstCur !== srcCur)
      .map(([m, l]) => `<button class="chip ${_State.dirMode === m ? "on" : ""}" onclick="setDirMode('${m}')">${esc(l)}</button>`).join("")}
    <span class="xsmall muted">需要双方向同时测？请选择「05 双向同时传输测试」</span></div>`;
  // ---- 步骤 2 · 测试对象（按任务类型分支） ----
  let objHtml;
  if (_State.task === "multi") {
    const ents = _State.entities.filter(x => x.running);
    const gws = ents.filter(x => x.kind === "gw");
    const stsAll = ents.filter(x => x.kind === "st");
    if (gws.length && stsAll.length) {
      if (!_State.msts.length) _State.msts = stsAll.map(s => s.netns);
      _State.msts = _State.msts.filter(n => stsAll.some(s => s.netns === n));
      if (!_State.msts.length) _State.msts = [stsAll[0].netns];
    }
    const topoRow = `<div class="kv-row"><label>终端拓扑</label>
      ${[["sts-gw", "多终端 → GW（多对一·上行）"], ["gw-sts", "GW → 多终端（一对多·下行）"], ["mesh", "双向并发（每终端与 GW 互发，各向独立）"]]
        .map(([m, l]) => `<button class="chip ${_State.mtopo === m ? "on" : ""}" onclick="setMTopo('${m}')">${esc(l)}</button>`).join("")}</div>`;
    const stSelRow = `<div class="kv-row"><label>参与终端</label>
      ${stsAll.map(s => `<button class="chip ${_State.msts.includes(s.netns) ? "on" : ""}" onclick="toggleMSt('${s.netns}')" title="${esc(s.ip || "无IP")}">${esc(s.display)}</button>`).join("")}
      <span class="xsmall muted">已选 ${_State.msts.length} 个（至少 1 个）</span></div>`;
    const _jobs = comboJobs() || topoJobs();
    const pathMatrix = `<div class="tb-matrix"><div class="small muted mb">执行路径（${_jobs ? _jobs.length : 0} 条，每路径独立任务与结果）</div>
      ${_jobs ? _jobs.map(j => `<span class="tb-path">${j.dir === "down" ? "⬇ 下行" : "⬆ 上行"} ${esc(j.label)}</span>`).join("") : ""}</div>`;
    objHtml = `${protoRow}${topoRow}${stSelRow}${_State.mtopo === "mesh" ? `<div class="xsmall muted">双向并发将创建 ${stsAll.filter(s => _State.msts.includes(s.netns)).length * 2} 个任务（并发上限 4）</div>` : ""}${pathMatrix}`;
  } else {
    objHtml = `${protoRow}${srcDst}${_State.task === "dual" ?
      `<div class="xsmall muted">双向同时传输 = 正向、反向各 1 个任务并发执行，各方向独立统计并归档</div>` : dirRow}`;
  }
  // ---- 步骤 3 · 测试参数 ----
  const k = TEST_PROTO[_State.scn].kind;
  // 时长预设含长档（1800/3600）：长稳测试 = 02/03 选长时长即可（原独立任务已精简合并）
  const durPresets = [10, 30, 300, 1800];
  let commonP = `<div class="kv-row"><label>测试时长</label>
    ${durPresets.map(n => `<button class="chip ${+(_State.dur) === n ? "on" : ""}" onclick="setDur(${n})">${n < 60 ? n + " 秒" : (n % 3600 === 0 ? n / 3600 + " 小时" : n / 60 + " 分钟")}</button>`).join("")}
    <input type="number" class="tb-num" min="1" max="3600" value="${_State.dur}" onchange="_State.dur=+this.value;renderConfig()"> 秒</div>`;
  let advP = "";
  if (k === "ping") {
    commonP += `<div class="kv-row"><label>探测间隔 / 报文大小</label>
      <input type="number" class="tb-num" step="0.1" min="0.1" max="60" value="${_State.iv}" onchange="_State.iv=+this.value;renderConfig()"> 秒
      <input type="number" class="tb-num" min="0" max="1400" value="${_State.size}" onchange="_State.size=+this.value;renderConfig()"> 字节
      <span class="xsmall muted">共 ${Math.max(1, Math.round(_State.dur / Math.max(_State.iv, 0.1)))} 次探测</span></div>`;
    advP = `<div class="xsmall muted">探测超时固定 3 秒、每包单次发送（由特权代理命令白名单固定，前端不开放修改）。ICMP 响应重复（DUP）已在结果解析中按序号去重。</div>`;
  } else if (k === "iperf3_tcp") {
    commonP += `<div class="kv-row"><label>接收端统计间隔</label>
      <input type="number" class="tb-num" min="1" max="60" value="${_State.statIv}" onchange="_State.statIv=+this.value;renderConfig()"> 秒</div>
      <div class="kv-row"><label>写块大小</label>
        <input type="number" class="tb-num" placeholder="留空=默认128K" value="${_State.tcpSize}" onchange="setTcpSize(this.value)"> 字节
        <span class="xsmall muted">8~65536 字节，留空=默认（iperf3 -l 128K）；此处为应用层写块，空口报文长由 MSS/分片决定，不受此参数控制</span></div>`;
    advP = `<div class="xsmall muted">并行流（iperf3 -P）、反向模式（-R）、MSS / 套接字缓冲区等未在特权代理白名单开放，本平台不提供这些配置。双向同时测试请使用「05 双向同时传输测试」（正反两任务并发，各向独立统计）。</div>`;
  } else {
    commonP += `<div class="kv-row"><label>目标发送速率</label>
      <input type="text" class="tb-num" style="width:90px" value="${esc(_State.rate)}" onchange="_State.rate=this.value.trim()||'10M'">
      <span class="xsmall muted">如 10M / 500K，上限 100M</span></div>
      <div class="kv-row"><label>报文大小</label>
      <input type="number" class="tb-num" placeholder="留空=默认" value="${_State.udpSize}" onchange="setUdpSize(this.value)"> 字节
      <span class="xsmall muted">8~1472 字节，留空=不指定（iperf3 默认动态长度）；指定需特权代理 ≥1.3.0</span></div>
      <div class="kv-row"><label>统计间隔</label>
      <input type="number" class="tb-num" min="1" max="60" value="${_State.statIv}" onchange="_State.statIv=+this.value;renderConfig()"> 秒</div>`;
    advP = `<div class="xsmall muted">丢包率与抖动取自接收端 iperf3 receiver 汇总，与发送端统计分别记录、不混合计算。UDP 报文长度与 TCP 写块大小需特权代理 ≥1.3.0，旧版代理将被后端明确拒绝（不会静默忽略产生伪数据）。</div>`;
  }
  const jobs = comboJobs() || topoJobs();
  const planNote = jobs ? `<div class="note" style="margin:10px 0"><b>任务计划</b> · 将同时创建 ${jobs.length} 个并发任务（真并行、各任务独立结果）：<br>${jobs.map(j => "· " + esc(j.label)).join("<br>")}${jobs.length > 4 ? '<br><span class="trend-bad">超过并发上限 4，超出的任务将被拒绝</span>' : ""}</div>`
    : `<div class="note" style="margin:10px 0">将创建 1 个任务：${esc(_State.dirMode === "rev" ? revName : fwdName)}（${TEST_PROTO[_State.scn].name}）</div>`;
  // 启动按钮：并发任务需页面内二次点击确认（pendingSig 与当前计划签名一致时为确认态）；配置变化→签名变化→立即作废，改回原样也须重新两步确认
  const curSig = jobs ? "n=" + jobs.length + ";" + jobs.map(j => j.label).join("|") : null;
  if (_State.pendingSig && _State.pendingSig !== curSig) _State.pendingSig = null;
  const pending = jobs && _State.pendingSig === curSig;
  const startLabel = jobs ? (pending
      ? `⚠ 再次点击确认启动（${jobs.length} 个并发任务）`
      : `▶ 启动并发（${jobs.length} 个任务）`)
    : "▶ 启动测试";
  const startBtn = pending
    ? `<button class="op-btn btn-confirm" onclick="startTest(true)">${startLabel}</button><button class="op-btn ghost" onclick="cancelLaunch()">取消</button>`
    : `<button class="op-btn" onclick="startTest()">${startLabel}</button>`;
  f.innerHTML = `
  <h3 style="margin:0 0 10px"><i class="xsmall muted" style="font-style:normal;color:var(--blue)">步骤 2 · 测试对象 · ${esc(t.title)}</i></h3>
  ${objHtml}
  <h3 style="margin:16px 0 10px"><i class="xsmall muted" style="font-style:normal;color:var(--blue)">步骤 3 · 测试参数 · ${TEST_PROTO[_State.scn].name}</i></h3>
  ${planNote}${commonP}
  <details class="tb-adv"><summary><b>高级参数与说明</b></summary><div class="mt">${advP}</div></details>
  <div class="test-actions">${startBtn}
    <span class="xsmall muted">并发上限 4 任务，超出将被拒绝（不排队）</span></div>`;
  setSteps(3);
}

// 页面内通知条（替代原生 alert，避免被浏览器拦截时完全无反应）
function showNote(msg, kind) {   // kind: err | warn | info；err 不自动消失
  let box = document.getElementById("tb-notes");
  if (!box) {
    box = document.createElement("div");
    box.id = "tb-notes";
    const m = document.getElementById("main");
    m.insertBefore(box, m.firstChild);
  }
  const bar = document.createElement("div");
  bar.className = "tb-note " + (kind || "warn");
  bar.innerHTML = `<span>${esc(msg).replace(/\n/g, "<br>")}</span><b onclick="this.parentNode.remove()" title="关闭">✕</b>`;
  box.appendChild(bar);
  if (kind !== "err") setTimeout(() => { bar.isConnected && bar.remove(); }, 6000);
  bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function cancelLaunch() { _State.pendingSig = null; renderConfig(); }

async function startTest(confirmed) {
  if (!_State.entities.filter(e => e.running).length) return showNote("无可用实体", "warn");
  // 统一任务列表：多终端拓扑 / 组合对比 / 单任务（含方向）
  const topo = topoJobs();
  const jobs = topo || comboJobs();
  const list = [];
  if (jobs) {
    jobs.forEach(j => list.push({ req: { kind: j.kind, src: j.src, dst: j.dst, params: j.params }, label: j.label, dir: j.dir }));
    // 页面内二次点击确认（原生 confirm 可能被浏览器静默拦截返回 false，表现为点了毫无反应）
    const sig = "n=" + jobs.length + ";" + jobs.map(j => j.label).join("|");
    if (!confirmed) {
      _State.pendingSig = sig;
      renderConfig();
      showNote(`即将启动 ${jobs.length} 个并发任务（真并行，各任务独立结果），请在按钮上【再次点击】确认执行` +
        (jobs.length > 4 ? `；\n注意：超过并发上限 4，超出的 ${jobs.length - 4} 个将被后端拒绝` : ""), "info");
      return;
    }
    _State.pendingSig = null;
    const cbtn = document.querySelector("#tb-config .op-btn.btn-confirm");
    if (cbtn) { cbtn.disabled = true; cbtn.textContent = "启动中…"; }   // 防双击重复提交
  } else {
    if (!$("#sel-src") || !$("#sel-dst")) return showNote("无可用实体", "warn");
    const src = $("#sel-src").value, dst = $("#sel-dst").value;
    if (!src || !dst || src === dst) return showNote("请选择不同的发送端与接收端", "warn");
    const [s, d] = _State.dirMode === "rev" ? [dst, src] : [src, dst];
    list.push({ req: { kind: TEST_PROTO[_State.scn].kind, src: s, dst: d, params: protoParams() },
      label: `${entLabel(s)} → ${entLabel(d)}`, dir: dirOf(s, d) });
  }
  const errs = [];
  await Promise.all(list.map(async it => {   // Promise.all 并发创建（后端逐个接收，执行线程各自独立 → 真并行）
    const { data } = await postJSON("/api/test/start", it.req);
    if (data.ok) addTaskCard(data.task_id, it.label, it.dir); else errs.push(it.label + "：" + data.error);
  }));
  if (errs.length) showNote("部分任务启动失败：\n" + errs.join("\n"), "err");
  if (list.length > errs.length) { _startPoll(); renderGroupSummary(); }
  renderConfig();   // 无论成败都重渲染：按钮回到普通态，确认态不残留（防二次点击重复启动）
}

function entKind(netns) { const e = _State.entities.find(x => x.netns === netns); return e ? e.kind : ""; }

// ---------- 任务卡（执行与结果区） ----------
function addTaskCard(taskId, dir, d) {
  _State.tasks[taskId] = { last: 0, open: true, dir, t0: Date.now(), ud: d };
  const box = $("#exec-cards"); if (!box) return;
  box.insertAdjacentHTML("afterbegin", `
  <div class="card t-task" id="tcard-${esc(taskId)}">
    <div class="t-task-head">
      ${d ? `<span class="badge ${d === "up" ? "b-up" : "b-down"}">${d === "up" ? "上行" : "下行"}</span>` : ""}
      <b>${esc(taskId)}</b>
      <span class="small muted">${esc(dir)}</span>
      <span class="badge b-info" id="tst-${esc(taskId)}">准备中</span>
      <span class="small muted" id="tel-${esc(taskId)}"></span>
      <span style="flex:1"></span>
      <button class="ghost op-btn" id="tstop-${esc(taskId)}" onclick="stopTest('${esc(taskId)}')">取消任务</button>
    </div>
    <details class="t-task-logbox" open id="tdet-${esc(taskId)}"><summary class="xsmall muted">执行日志</summary>
    <div class="t-task-log" id="tlog-${esc(taskId)}"><div class="log-line muted">任务已创建，等待执行…</div></div></details>
  </div>`);
  const step4 = document.getElementById("tbs-4"); if (step4) step4.classList.add("on");
  const el = document.getElementById(`tcard-${taskId}`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function _startPoll() { if (!_State.pollTimer) _State.pollTimer = setInterval(pollTasks, 900); }
function _stopPoll() { if (_State.pollTimer) { clearInterval(_State.pollTimer); _State.pollTimer = null; } }

async function pollTasks() {
  const ids = Object.keys(_State.tasks);
  if (!ids.length) { _stopPoll(); return; }
  await Promise.all(ids.map(async tid => {
    const t = _State.tasks[tid];
    if (!t || !t.open) return;
    try {
      const st = await getJSON("/api/test/status?task=" + encodeURIComponent(tid));
      const badge = document.getElementById("tst-" + tid);
      if (badge) {
        badge.textContent = TEST_STATUS_CN[st.status] || st.status;
        badge.className = "badge " + ({ done: "b-pass", failed: "b-failp", stopped: "b-failm", testing: "b-run" }[st.status] || "b-info");
      }
      const el = document.getElementById("tel-" + tid);
      if (el && st.t_start) el.textContent = `已运行 ${Math.max(0, Math.round((Date.now() - st.t_start) / 1000))} 秒`;
      const logEl = document.getElementById("tlog-" + tid);
      if (logEl && st.logs && st.logs.length > t.last) {
        const pinned = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 12;
        for (let i = t.last; i < st.logs.length; i++)
          logEl.insertAdjacentHTML("beforeend", `<div class="log-line">${esc(st.logs[i])}</div>`);
        t.last = st.logs.length;
        if (pinned) logEl.scrollTop = logEl.scrollHeight;
      }
      if (["done", "failed", "stopped"].includes(st.status)) {
        t.open = false;
        const btn = document.getElementById("tstop-" + tid);
        if (btn) btn.remove();
        const el2 = document.getElementById("tel-" + tid);
        if (el2 && st.t_start) el2.textContent = `共运行 ${Math.max(0, Math.round((Date.now() - st.t_start) / 1000))} 秒`;
        const card = document.getElementById("tcard-" + tid);
        if (card) card.classList.add("t-task-done");
        const det = document.getElementById("tdet-" + tid);
        if (det) det.open = false;  // 完成后日志收起，保持列表紧凑
        fillGroupSummary();  // 有任务完成 → 刷新组汇总
      }
    } catch (e) { /* 忽略瞬时错误 */ }
  }));
  if (!Object.values(_State.tasks).some(t => t.open)) _stopPoll();
}

async function stopTest(taskId) {   // 双击确认（原生 confirm 可能被浏览器静默拦截，5 秒未确认自动复位）
  if (!taskId || !_State.tasks[taskId]) return;
  const btn = document.getElementById("tstop-" + taskId);
  if (btn && !btn.dataset.confirming) {
    btn.dataset.confirming = "1";
    btn.textContent = "再次点击确认取消";
    btn.classList.add("btn-confirm");
    setTimeout(() => {
      if (btn.isConnected && btn.dataset.confirming) {
        delete btn.dataset.confirming; btn.textContent = "取消任务"; btn.classList.remove("btn-confirm");
      }
    }, 5000);
    return;
  }
  if (btn) { delete btn.dataset.confirming; btn.remove(); }
  await postJSON("/api/test/stop", { task: taskId, confirm: true });
}

// ---------- 并发组汇总（上行/下行吞吐分开统计，完成后由归档库真实数据渲染） ----------
function renderGroupSummary() {
  let box = document.getElementById("tb-groupsum");
  if (!box) {
    const c = document.createElement("div");
    c.id = "tb-groupsum"; c.className = "card mt";
    const ec = document.getElementById("exec-cards");
    ec.parentNode.insertBefore(c, ec);
    box = c;
  }
  const tids = Object.keys(_State.tasks);
  if (!tids.length) { box.remove(); return; }
  box.innerHTML = `<h3>并发组汇总 <span class="small muted">$共 ${tids.length} 个任务 · 完成后展示各任务实测指标与上/下行吞吐合计</span></h3><div id="tb-gsum-body" class="small muted">等待任务完成…</div>`;
}
async function fillGroupSummary() {
  const body = document.getElementById("tb-gsum-body");
  if (!body) return;
  const tids = Object.keys(_State.tasks);
  try {
    const d = await getJSON("/api/tasks?limit=50");
    const byId = {}; (d.tasks || []).forEach(t => byId[t.task_id] = t);
    const rows = tids.map(tid => byId[tid]).filter(Boolean);
    const fin = rows.filter(t => ["done"].includes(t.status));
    if (!fin.length) { body.innerHTML = "等待任务完成…"; return; }
    const fx = (v, u) => v == null ? "—" : `${(+v).toFixed(v >= 100 ? 0 : 2)}${u}`;
    const sumDir = dir => {
      const ups = tids.filter(t => _State.tasks[t].ud === dir).map(t => byId[t]).filter(t => t && t.test_kind !== "ping");
      if (!ups.length || !ups.some(t => t.tcp_bps_sender != null || t.udp_bps != null)) return null;
      const kb = ups.reduce((a, t) => a + (t.tcp_bps_sender != null && t.src_entity !== "gw6" ? 0 : 0) +
        ((t.test_kind === "iperf3_udp" ? t.udp_bps : t.tcp_bps_sender) || 0), 0);
      return { n: ups.length, kbps: kb };
    };
    const up = sumDir("up"), down = sumDir("down");
    const M = v => v == null ? "—" : (v / 1000).toFixed(2) + " Mbps";
    body.innerHTML = `
    <table class="pc-diff"><thead><tr><th>任务</th><th>方向</th><th>结果</th><th>丢包率</th><th>RTT均值/最大</th><th>吞吐(发送/接收)</th></tr></thead><tbody>
    ${tids.map(tid => { const t = byId[tid]; if (!t) return "";
      const ud = _State.tasks[tid].ud;
      const th = t.test_kind === "iperf3_udp" ? `${fx(t.udp_rate_target ? +t.udp_rate_target / 1e3 : null, "") ? "" : ""}${t.udp_bps != null ? (t.udp_bps / 1e3).toFixed(2) : "—"}/${t.udp_bps != null ? (t.udp_bps / 1e3).toFixed(2) : "—"} Mbps`
        : (t.tcp_bps_sender != null ? `${(t.tcp_bps_sender / 1e3).toFixed(2)}` : "—") + "/" + (t.tcp_bps_receiver != null ? `${(t.tcp_bps_receiver / 1e3).toFixed(2)}` : "—") + " Mbps";
      const pl = t.test_kind === "ping" ? fx(t.icmp_loss_pct, "%") : (t.udp_loss_pct != null ? fx(t.udp_loss_pct, "%") : "—");
      return `<tr><td class="xsmall">${esc(tid)}</td><td>${ud === "up" ? "⬆" : (ud === "down" ? "⬇" : "—")}</td>
        <td>${t.result === "pass" ? '✅' : (t.result ? '❌' : '…')}</td><td>${pl}</td>
        <td>${t.test_kind === "ping" ? `${fx(t.rtt_avg_ms, "ms")} / ${fx(t.rtt_max_ms, "ms")}` : "—"}</td>
        <td class="xsmall">${t.test_kind === "ping" ? "—" : th}</td></tr>`; }).join("")}
    </tbody></table>
    ${up || down ? `<div class="mt"><b>吞吐合计（各自方向发送端口径，不跨向相加）</b>：⬆ 上行 ${up ? `${M(up.kbps)}（${up.n} 任务）` : "—"} · ⬇ 下行 ${down ? `${M(down.kbps)}（${down.n} 任务）` : "—"}</div>` : ""}
    <div class="xsmall muted mt">指标均取自 SQLite 归档实测值；未完成任务显示 …，不虚构数据</div>`;
  } catch (e) { body.innerHTML = "汇总加载失败：" + esc(e.message); }
}


// ---------- 参数配置（01 信道环境 · 02 随机接入与入网） ----------
const postJSON = async (url, body) => {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let d = null; try { d = await r.json(); } catch (e) { d = { error: "响应解析失败 HTTP " + r.status }; }
  return { status: r.status, data: d };
};

/* 信道方向语义 —— 经源码与探针数值双重核实（GroundPhysicalChannel.cpp: UpwardChannel 用 downlink 配置、
   DownwardChannel 用 uplink 配置；发射端在帧上戳段 C/N，接收端合成 total_cn 写探针）：
   GW：uplink=前向发射段 / downlink=返向接收段；ST：uplink=返向发射段 / downlink=前向接收段 */
const PC_DIR_NOTE = {
  gw: { uplink: "前向发射段 · GW → 卫星 → 各 ST", downlink: "返向接收段 · 各 ST → 卫星 → GW" },
  st: { uplink: "返向发射段 · 本 ST → 卫星 → GW", downlink: "前向接收段 · GW → 卫星 → 本 ST" },
};
const PC_LINKS = ["uplink", "downlink"];
const PC_LINK_CN = { uplink: "上行信道", downlink: "下行信道" };

/* 四种衰落（衰减）模型及各自真实参数（依据插件源码 Ideal/File/OnOff/Triangular.cpp 注册参数） */
const P_MODELS = {
  "Ideal": { explain: "恒定衰减：链路衰减固定为设定值，不随时间变化。适合设定稳定 C/N 基准。",
    fields: [{ k: "ideal_attenuation_value", label: "恒定衰减值", u: "dB", t: "number" }] },
  "File": { explain: "文件衰减：按 CSV 时间序列读取衰减（首列秒，次列衰减 dB），到文件尾可循环。适合模拟雨衰等时变信道。",
    fields: [{ k: "file_attenuation_file", label: "衰减文件路径", u: "", t: "path" },
             { k: "file_attenuation_loop", label: "循环播放", u: "", t: "bool" }] },
  "On/Off": { explain: "方波衰减：ON 时段衰减为设定幅度、OFF 时段为 0，按衰减刷新周期交替。适合模拟间歇性遮挡。",
    fields: [{ k: "onoff_attenuation_on", label: "ON 时长", u: "个刷新周期", t: "int" },
             { k: "onoff_attenuation_off", label: "OFF 时长", u: "个刷新周期", t: "int" },
             { k: "onoff_attenuation_amplitude", label: "ON 衰减幅度", u: "dB", t: "number" }] },
  "Triangular": { explain: "三角波衰减：衰减按斜率在一个周期内线性上升后回落。适合模拟渐变过程。",
    fields: [{ k: "triangle_attenuation_period", label: "周期", u: "个刷新周期", t: "int" },
             { k: "triangle_attenuation_slope", label: "斜率", u: "dB/刷新周期", t: "number" }] },
};
const P_PROBE_ENT = { gw: "gw6", st1: "st1", st2: "st2" };

/* 随机接入枚举（源码注册：SlottedAlohaNcc.cpp:77 saloha_algo；SlottedAlohaTal.cpp:72 backoff_algo） */
const RA_ALGOS = ["DSA", "CRDSA"];
const RA_BACKOFF = ["BEB", "EIED", "MIMD"];
const RA_ALGO_CN = { "DSA": "分集时隙 ALOHA", "CRDSA": "竞争解决分集时隙 ALOHA" };
const RA_BACKOFF_CN = { "BEB": "二进制指数退避", "EIED": "指数增指数减", "MIMD": "乘性增减" };

const pcState = {
  chEnt: null,       // 信道环境组当前展开实体（null=收起）
  raEnt: null,       // （兼容旧版保留，不再作为 02 组入口）
  accEnt: null,      // 终端接入策略组当前展开实体
  accMode: "dama",   // 终端接入策略当前选中模式卡: dama | aloha | scpc
  carrierLink: null, // 载波组当前选中链路 'fwd'|'ret'（null=入口页）
  carrierSel: { fwd: null, ret: null }, // 当前展开的载波索引
  carrierInv: null,  // GET /api/params/carrier 结果
  nettopoOpen: false, // 04 网络拓扑组是否展开（false=入口页）
  nettopoInv: null,   // GET /api/params/nettopo 结果
  draftCtx: null,    // 草稿所属表单上下文 'ch:gw' | 'ra:st1' | 'carrier:topo' | 'acc:st1' ...
  inv: null, topo: null,
  draft: {},         // 待应用修改 {key: 字符串新值}
  probes: {},
  stage: null, vr: null, wr: null,
  doneCtx: null,   // 最近一次写入成功所属表单上下文（note 精确归属，防跨实体误显）
  backups: null,
};

async function viewParams() {
  document.title = "参数配置 · OpenSAND 卫星通信仿真控制台";
  main.innerHTML = `
  <h2 class="page-title">参数配置</h2>
  <div id="pc-body"><div class="loading">正在读取实体配置…</div></div>`;
  pcState.inv = await getJSON("/api/params/inventory");
  pcState.topo = await getJSON("/api/params/topology");
  pcState.carrierInv = await getJSON("/api/params/carrier");
  pcState.nettopoInv = await getJSON("/api/params/nettopo");
  if (pcState.chEnt && !(pcState.chEnt in pcState.inv.entities)) pcState.chEnt = null;
  if (pcState.raEnt && !(pcState.raEnt in pcState.inv.entities)) pcState.raEnt = null;
  pcRender();
  if (pcState.chEnt) pcLoadProbes();
  pcLoadBackups();
}

function pcEnt(d) { return pcState.inv.entities[d] || {}; }
function pcByKey(d) { const b = {}; (pcEnt(d).params || []).forEach(p => b[p.key] = p); return b; }
function pcFileVal(key) { const ctx = pcState.draftCtx; const d = ctx ? ctx.split(":")[1] : (pcState.chEnt || pcState.raEnt); const p = pcByKey(d)[key]; return p ? p.value : null; }
function pcEntOfCtx(ctx) { return ctx ? ctx.split(":")[1] : null; }
function pcEntName(d) { const it = pcEnt(d); return `${it.kind === "gw" ? "网关" : "终端"} ${it.display || d}`; }

// ---------- 分组 SVG 图标 ----------
const PC_ICON_CH = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 20v-8"/><path d="M8 20l4-8 4 8"/><path d="M6.5 11a7.5 7.5 0 0 1 11 0"/><path d="M4 8.5a11 11 0 0 1 16 0"/></svg>`;
const PC_ICON_RA = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4.4l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7"/><path d="M14 10a4.5 4.5 0 0 0-6.4-.4l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7"/></svg>`;

// ---------- 渲染总入口 ----------
function pcRender() {
  const body = $("#pc-body"); if (!body) return;
  const ents = pcState.inv.entities;
  if (pcState.chEnt && !(pcState.chEnt in ents)) pcState.chEnt = null;
  if (pcState.raEnt && !(pcState.raEnt in ents)) pcState.raEnt = null;

  // ===== 01 信道环境 =====
  const chRows = Object.keys(ents).map(d => {
    const it = ents[d];
    const open = pcState.chEnt === d;
    const badge = `${it.running ? '<span class="badge b-pass">运行中</span>' : '<span class="badge b-failc">未运行</span>'}
                   ${it.modified_since_start ? '<span class="badge b-failm">改待重启</span>' : ""}`;
    return `<div class="pc-row ${open ? "open" : ""}" onclick="pcToggleEntity('${d}','ch')">
        <span class="pc-row-arrow">${open ? "▾" : "▸"}</span>
        <b class="pc-row-name">${esc(pcEntName(d))}</b>
        <span class="pc-row-status">${badge}</span>
      </div>
      ${open ? pcChExpandedHtml() : ""}`;
  }).join("");
  const sat = pcState.inv.sat_display
    ? `<div class="pc-sat-row muted">${esc(pcState.inv.sat_display)}　只读 · 透明转发实体</div>` : "";

  // ===== 02 终端接入策略 =====（并入原「随机接入策略」，避免两处重复入口；接入模式按后端 access_mode 实测呈现）
  const accGroupNote = "改后需重启实体生效；SCPC 未生效前保存为预置值";

  body.innerHTML = `
  <div class="pc-group">
    <div class="pc-group-head"><span class="pc-group-no">01</span><span class="pc-group-ic">${PC_ICON_CH}</span><b>信道环境</b></div>
    <div class="pc-rows">${chRows}${sat}</div>
  </div>
  <div class="pc-group">
    <div class="pc-group-head"><span class="pc-group-no">02</span><span class="pc-group-ic">${PC_ICON_RA}</span><b>终端接入策略</b>
      <span class="xsmall muted pc-group-desc">接入模式：DAMA / 随机接入 / SCPC（按当前配置实测状态呈现）</span></div>
    <div class="pc-rows">${pcAccessRows()}
      <div class="pc-sat-row muted">${accGroupNote}</div>
    </div>
  </div>
  <div class="pc-group">
    <div class="pc-group-head"><span class="pc-group-no">03</span><span class="pc-group-ic">${PC_ICON_CA}</span><b>前向与返向载波</b></div>
    <div class="pc-rows">${pcCarrierRows()}
      <div class="pc-sat-row muted">载波参数写入同步四实体运行文件与模板并回读验证 · 修改后需按 SAT→GW→ST 顺序重启全部实体生效（平台不自动重启）</div>
    </div>
  </div>
  <div class="pc-group">
    <div class="pc-group-head"><span class="pc-group-no">04</span><span class="pc-group-ic">${PC_ICON_NT}</span><b>网络拓扑</b></div>
    <div class="pc-rows">${pcNettopoRows()}
      <div class="pc-sat-row muted">参数修改后需按 SAT→GW→ST 顺序重启全部实体生效（平台不自动重启）</div>
    </div>
  </div>`;
  pcRenderApplyArea();
  pcRenderBackups();
}

// 展开/收起（group: 'ch' | 'ra'；切换或跨表单时若有草稿先确认）
function pcToggleEntity(d, group) {
  const merged = group === "ch" ? "chEnt" : "raEnt";
  const closing = pcState[merged] === d;
  const targetCtx = `${group}:${d}`;
  const hasOtherDraft = pcDirtyCount() > 0 && pcState.draftCtx && pcState.draftCtx !== (closing ? pcState.draftCtx : targetCtx);
  if (!closing && pcDirtyCount() > 0 && pcState.draftCtx !== targetCtx) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（属于 ${esc(pcEntName(pcEntOfCtx(pcState.draftCtx)))}），切换将放弃这些修改。确认切换？`)) return;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
  }
  if (closing) {
    if (pcDirtyCount() > 0) {
      if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改，收起将放弃这些修改。确认收起？`)) return;
      pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
    }
    pcState[merged] = null;
  } else {
    pcState[merged] = d;
  }
  if (!pcDirtyCount()) pcState.draftCtx = pcState[merged] && `${group}:${pcState[merged]}` || null;
  pcRender();
  if (group === "ch" && pcState.chEnt) pcLoadProbes();
  pcLoadBackups();
  const el = document.querySelector(".pc-row.open");
  if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ---------- 01 · 信道环境展开表单 ----------
function pcChExpandedHtml() {
  const d = pcState.chEnt;
  const it = pcEnt(d);
  const kind = it.kind;
  const by = pcByKey(d);
  const modifiedBadge = it.modified_since_start ? ` <span class="badge b-failm">配置已修改 · 待重启生效</span>` : "";
  const note = pcState.stage === "done" && pcState.wr && pcState.wr.ok && pcState.doneCtx === `ch:${d}`
    ? `<div class="note ok-note">✅ 配置已保存${pcState.wr.committed === false ? "（值与文件一致，无实际写入）" : ""} · 修改将在<b>重启实体后生效</b></div>` : "";
  const blocks = PC_LINKS.map(dir => pcChannelBlock(dir, d, kind, by)).join("");
  const ctx = `ch:${d}`;
  const draftBar = pcDraftBarHtml(ctx);
  return `<div class="pc-exp" data-ctx="${ctx}">
    <div class="pc-exp-head">
      <h3 class="pc-ent-title">${esc(pcEntName(d))}${modifiedBadge}</h3>
      <div class="pc-live-strip" id="pc-live">正在读取实测 C/N…</div>
    </div>
    ${blocks}
    <div class="pc-apply-area"></div>
    ${draftBar}
    ${note}
    ${pcBackupsHtml(ctx)}
  </div>`;
}

// 单个信道块：晴空条件 + 衰落类型 + 当前模式参数（已验证逻辑，保持不变）
function pcChannelBlock(dir, d, kind, by) {
  const csKey = dir + ".clear_sky";
  const tpKey = dir + ".attenuation_type";
  const curType = (pcState.draft[tpKey] != null ? pcState.draft[tpKey] : null) || ((by[tpKey] || {}).value);
  const model = P_MODELS[curType] || { fields: [] };
  const csVal = (pcState.draft[csKey] != null ? pcState.draft[csKey] : (by[csKey] || {}).value) ?? "";
  const typeCards = Object.keys(P_MODELS).map(t =>
    `<button class="pc-type-card ${t === curType ? "on" : ""}" onclick="pcSetType('${ctxOf(dir)}','${t}','${dir}')">
       <b>${t}</b><span class="xsmall muted">${pcModelShort(t)}</span>
     </button>`).join("");
  const fieldRows = model.fields.map(f => {
    const key = `${dir}.${f.k}`;
    const fileV = (by[key] || {}).value;
    const val = pcState.draft[key] != null ? pcState.draft[key] : (fileV ?? "");
    const dirty = pcState.draft[key] != null && String(pcState.draft[key]) !== String(fileV);
    const input = f.t === "bool"
      ? `<select id="pc-in-${key}" onchange="pcSetDraft('${key}', this.value, '${ctxOf(dir)}')">
           <option value="true" ${String(val) === "true" ? "selected" : ""}>开启</option>
           <option value="false" ${String(val) === "false" ? "selected" : ""}>关闭</option>
         </select>`
      : `<input id="pc-in-${key}" type="${f.t === "number" || f.t === "int" ? "number" : "text"}" step="${f.t === "number" ? "0.1" : "1"}"
           value="${esc(String(val))}" placeholder="${fileV == null ? "未配置（保存前需填写）" : ""}"
           ${f.t === "path" ? 'style="min-width:320px"' : ""}
           oninput="pcSetDraft('${key}', this.value, '${ctxOf(dir)}')">`;
    return `<div class="pc-field-row ${dirty ? "dirty" : ""}">
      <label>${f.label}${f.u ? ` <span class="xsmall muted">(${f.u})</span>` : ""}
        <span title="profile.xml 字段：${esc(key)}${fileV != null ? ` · 当前文件值: ${esc(fileV)}` : " · 当前文件未配置"}"> ⓘ</span></label>
      <span class="pc-field-in">${input}</span>
      <span class="pc-file-val xsmall muted">文件当前值：${fileV == null ? "未配置" : esc(fileV)}</span>
    </div>`;
  }).join("");
  function ctxOf(dir) { return `ch:${pcState.chEnt}`; }
  return `<div class="card pc-ch mt" id="pc-${dir}">
    <h3>${PC_LINK_CN[dir]} <span class="badge b-info">${esc((PC_DIR_NOTE[kind] || {})[dir] || "")}</span>
      <span class="pc-ch-live xsmall muted" id="pc-live-${dir}"></span></h3>
    <div class="pc-ch-body">
      <div class="pc-sec-t">晴空条件 <span title="clear_sky，单位 dB。单链路 C/N = 晴空条件 − 当前衰减；总 C/N 由上下行串联合成">ⓘ</span></div>
      <div class="pc-field-row ${pcState.draft[csKey] != null && String(pcState.draft[csKey]) !== String((by[csKey] || {}).value) ? "dirty" : ""}">
        <label>晴空条件 C/N <span class="xsmall muted">(dB)</span></label>
        <span class="pc-field-in"><input type="number" step="0.1" id="pc-in-${csKey}" value="${esc(String(csVal))}" oninput="pcSetDraft('${csKey}', this.value, 'ch:${pcState.chEnt}')"></span>
        <span class="pc-file-val xsmall muted">文件当前值：${(by[csKey] || {}).value == null ? "未配置" : esc((by[csKey] || {}).value)} dB</span>
      </div>
      <div class="pc-sec-t">衰落类型 <span title="attenuation_type 衰减插件；单链路 C/N 随当前衰减动态变化">ⓘ</span></div>
      <div class="pc-type-grid">${typeCards}</div>
      <div class="pc-model-tip xsmall muted">${esc(model.explain || "")}</div>
      <div class="pc-fields" id="pc-fields-${dir}">${fieldRows}</div>
    </div>
  </div>`;
}
function pcModelShort(t) {
  return { "Ideal": "恒定衰减", "File": "文件时序", "On/Off": "方波", "Triangular": "三角波" }[t] || "";
}

// ---------- 随机接入拓扑状态 / 写入成功提示（按后端实测动态呈现，不写死「无载波」；
// ST 优先用 access_mode 的本组载波判定（分组内无 ALOHA 载波时如实提示），GW 回落全网拓扑）----------
function pcRaTopoNote(d) {
  const am = (d && pcEnt(d).access_mode) || null;
  let rc;
  if (am && am.modes && am.modes.aloha) rc = !!am.modes.aloha.carrier;
  else rc = pcState.topo && pcState.topo.ra_carriers;
  const grp = am && am.st_group ? `（当前分组：${am.st_group}）` : "";
  if (rc === true) return { title: "已检测到随机接入载波",
    text: `当前返回链路本分组已配置随机接入载波${grp}，本表单参数在实体重启后参与运行。` };
  if (rc === false) return { title: "暂不参与运行",
    text: `当前${grp ? `分组${am.st_group}内` : "拓扑"}未配置随机接入载波${grp}，本表单修改保存后为预置值，实体重启后也不会被读取；需在 topology 返向频带增加随机接入载波并使终端分组包含它后方可生效。` };
  return { title: "拓扑状态未知",
    text: "无法读取拓扑返向频带载波信息，暂不能确认本参数是否参与运行。" };
}
function pcDoneNoteHtml(ctx) {
  // 写入成功说明：仅归属本次写入的表单；体现队列联动项与重启引导（不区分拓扑 ra 载波——接入模式以 access_mode 实测为准）
  if (pcState.stage !== "done" || !pcState.wr || !pcState.wr.ok || pcState.doneCtx !== ctx) return "";
  const applied = pcState.wr.applied || {};
  const fifoN = Object.keys(applied).filter(k => k.startsWith("fifo.") && applied[k].old !== applied[k].new).length;
  const modeSw = ["dama_enabled", "ra.enabled", "scpc_enabled"].some(k => applied[k] && applied[k].old !== applied[k].new);
  const assignChg = Object.keys(applied).filter(k => k.startsWith("st.assign.") && applied[k].old !== applied[k].new)
    .map(k => applied[k].old == null ? `→${applied[k].new}` : `${applied[k].old}→${applied[k].new}`).join("、");
  let eff;
  if (pcState.wr.committed === false) eff = "配置已保存 · 值与文件一致，无实际写入";
  else {
    const bits = [];
    if (assignChg) bits.push(`分组归属已切换（${esc(assignChg)}）`);
    if (modeSw) bits.push("接入模式已切换");
    if (fifoN) bits.push(`已联动 ${fifoN} 个业务队列接入类型`);
    const head = bits.length ? bits.join("，") : "配置已保存";
    const restart = assignChg ? "需全部实体重启（SAT→GW→ST）" : "需重启该实体";
    eff = `${head} · <b>${restart}后生效</b>（不自动重启）`;
  }
  return `<div class="note ok-note mt">✅ ${eff}</div>`;
}
// 行内开关：切换随机接入（未展开时先展开，含跨表单草稿确认），并阻止冒泡到行点击
function pcRowRaSwitch(d, ev) {
  if (ev) ev.stopPropagation();
  const ctx = `ra:${d}`;
  const cur = String((pcByKey(d)["ra.enabled"] || {}).value || "false").toLowerCase() === "true";
  const next = String(!cur);
  if (pcState.raEnt !== d) {
    if (pcDirtyCount() > 0 && pcState.draftCtx !== ctx) {
      if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（属于 ${esc(pcEntName(pcEntOfCtx(pcState.draftCtx)))}），切换将放弃这些修改。确认切换？`)) return;
      pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
    }
    pcState.raEnt = d;
  }
  pcSetDraft("ra.enabled", next, ctx);
}

// ---------- 02 · 随机接入展开表单 ----------
function pcRaExpandedHtml() {
  const d = pcState.raEnt;
  const it = pcEnt(d);
  const kind = it.kind;
  const by = pcByKey(d);
  const ctx = `ra:${d}`;
  const modifiedBadge = it.modified_since_start ? ` <span class="badge b-failm">配置已修改 · 待重启生效</span>` : "";
  const topo = pcRaTopoNote(d);
  const doneNote = pcDoneNoteHtml(ctx);
  // GW：仅接入算法选择 + 拓扑状态（无只读参考 / 源码路径 / 英文键名）
  if (kind === "gw") {
    const cur = (pcState.draft["ra.saloha_algo"] != null ? pcState.draft["ra.saloha_algo"] : (by["ra.saloha_algo"] || {}).value) || "CRDSA";
    const algoCards = RA_ALGOS.map(a => `<button class="pc-type-card ${a === cur ? "on" : ""}" onclick="pcSetRaEnum('ra.saloha_algo','${a}','${ctx}')">
        <b>${a}</b><span class="xsmall muted">${esc(RA_ALGO_CN[a])}</span></button>`).join("");
    return `<div class="pc-exp" data-ctx="${ctx}">
      <div class="pc-exp-head"><h3 class="pc-ent-title">接入算法${modifiedBadge}</h3>
        <span class="xsmall muted">冲突消除算法在网关侧执行，全部终端共用</span></div>
      <div class="card pc-ch mt pc-ra">
        <div class="pc-sec-t">接入算法 <span title="网关侧冲突消除算法：DSA 逐时隙消除，CRDSA 通过副本竞争消解，决定终端随机接入的冲突处理方式">ⓘ</span></div>
        <div class="pc-type-grid ra2">${algoCards}</div>
        <div class="note mt"><b>${esc(topo.title)}</b> · ${esc(topo.text)}</div>
      </div>
      <div class="pc-apply-area"></div>
      ${pcDraftBarHtml(ctx)}
      ${doneNote}
    </div>`;
  }
  // ST：发送控制 + 超时与重试（中文短标签、无文件当前值列、未配置占位「未设置」）
  const raOn = (pcState.draft["ra.enabled"] != null ? pcState.draft["ra.enabled"] : (by["ra.enabled"] || {}).value || "false").toString().toLowerCase() === "true";
  const floor = pcState.topo && pcState.topo.ra_timeout_floor;
  const timeoutTip = "接入超时：等待接入结果的最长帧数；按当前链路参数运行时需 ≥ " + (floor != null ? `${floor} 帧` : "一定下限") + "，过小终端启动失败";
  const raf = (key, label, unit, tip) => {
    const fileV = (by[key] || {}).value;
    const val = pcState.draft[key] != null ? pcState.draft[key] : (fileV ?? "");
    const dirty = pcState.draft[key] != null && String(pcState.draft[key]) !== String(fileV);
    return `<div class="pc-field-row ${dirty ? "dirty" : ""}">
      <label>${label}${unit ? ` <span class="xsmall muted">(${unit})</span>` : ""} <span title="${esc(tip)}">ⓘ</span></label>
      <span class="pc-field-in"><input id="pc-in-${key}" type="number" step="1" value="${esc(String(val))}" placeholder="${fileV == null ? "未设置" : ""}"
        oninput="pcSetDraft('${key}', this.value, '${ctx}')"></span>
    </div>`;
  };
  const backoffCur = (pcState.draft["ra.backoff_algo"] != null ? pcState.draft["ra.backoff_algo"] : (by["ra.backoff_algo"] || {}).value) || "BEB";
  const backoffCards = `<span class="pc-ra-enum">${RA_BACKOFF.map(a => `<button class="pc-type-card sm ${a === backoffCur ? "on" : ""}" onclick="pcSetRaEnum('ra.backoff_algo','${a}','${ctx}')"><b>${a}</b><span class="xsmall muted">${esc(RA_BACKOFF_CN[a])}</span></button>`).join("")}</span>`;
  const enabledRow = `<div class="pc-field-row ${pcState.draft["ra.enabled"] != null && String(pcState.draft["ra.enabled"]) !== String((by["ra.enabled"] || {}).value || "false") ? "dirty" : ""}">
    <label>随机接入开关 <span title="关闭时终端不进行随机接入；开启后须填写下方全部参数，否则终端无法启动">ⓘ</span></label>
    <span class="pc-field-in">
      <button class="pc-switch ${raOn ? "on" : ""}" onclick="pcSetDraft('ra.enabled', '${!raOn}', '${ctx}')"><span></span></button>
      <b class="small">${raOn ? "已启用" : "未启用"}</b>
    </span>
  </div>`;
  return `<div class="pc-exp" data-ctx="${ctx}">
    <div class="pc-exp-head"><h3 class="pc-ent-title">${esc(pcEntName(d))} · 接入参数${modifiedBadge}</h3>
      <span class="xsmall muted">终端侧发包行为配置，与网关接入算法相互独立</span></div>
    <div class="card pc-ch mt pc-ra">
      <div class="pc-sec-t">发送控制</div>
      ${enabledRow}
    ${raf("ra.replicas", "每包副本数", "包", "每个数据包发送的副本数量：1=单副本（即 DSA 式发送）；>1=多副本随机散布时隙（即 CRDSA 式发送），GW 算法选 CRDSA 时才能用副本消解冲突")}
      ${raf("ra.max_packets", "每帧最大包数", "包", "接入时每帧最多发送的包数；与副本数的乘积受每载波时隙数约束")}
      <div class="pc-sec-t">超时与重试</div>
      ${raf("ra.timeout", "接入超时", "帧", timeoutTip)}
      ${raf("ra.max_retry", "最大重传次数", "次", "接入失败后最多重传次数，超过后丢弃该包")}
      <div class="pc-field-row ${pcState.draft["ra.backoff_algo"] != null && String(pcState.draft["ra.backoff_algo"]) !== String((by["ra.backoff_algo"] || {}).value || "BEB") ? "dirty" : ""}">
        <label>退避方式 <span class="xsmall muted">退避窗口</span> <span title="接入冲突后再次尝试等待的策略，决定退避窗口如何扩大">ⓘ</span></label>
        <span class="pc-field-in">${backoffCards}</span>
      </div>
      ${raf("ra.max_cw", "最大退避窗口", "帧", "退避随机等待的最大窗口上限")}
      ${raf("ra.backoff_multiple", "退避倍数", "倍", "重传时退避窗口扩大的倍数")}
      <div class="note mt"><b>${esc(topo.title)}</b> · ${esc(topo.text)}</div>
    </div>
    <div class="pc-apply-area"></div>
    ${pcDraftBarHtml(ctx)}
    ${doneNote}
  </div>`;
}

// ---------- 02 · 终端接入策略（DAMA / 随机接入 / SCPC；状态按后端 access_mode 实测呈现，不伪造） ----------
const ACC_CN = { dama: "DAMA", aloha: "随机接入", scpc: "SCPC" };
function pcAccModes(d) { return (pcEnt(d).access_mode || { modes: {}, current: "none", carrier_types: null }); }

function pcToggleAcc(d) {
  const closing = pcState.accEnt === d;
  const ctx = `acc:${d}`;
  if (!closing && pcDirtyCount() > 0 && pcState.draftCtx !== ctx) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（属于 ${esc(pcEntName(pcEntOfCtx(pcState.draftCtx)))}），切换将放弃这些修改。确认切换？`)) return;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
  }
  if (closing) {
    if (pcDirtyCount() > 0) {
      if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改，收起将放弃这些修改。确认收起？`)) return;
      pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
    }
    pcState.accEnt = null;
  } else {
    pcState.accEnt = d;
  }
  if (!pcDirtyCount()) pcState.draftCtx = ctx;
  pcRender();
  pcLoadBackups();
}
function pcSetAccMode(d, mode) {
  if (pcDirtyCount() > 0 && pcState.draftCtx !== `acc:${d}`) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改，切换将放弃这些修改。确认切换？`)) return;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
  }
  pcState.accMode = mode;
  pcState.draftCtx = `acc:${d}`;
  // 终端：切换模式 = 写入互斥模式开关草稿（目标模式 true，其余 false；与文件值一致时自动清除草稿）
  if (pcEnt(d).kind === "st") {
    const by = pcByKey(d);
    const onKey = mode === "dama" ? "dama_enabled" : (mode === "scpc" ? "scpc_enabled" : "ra.enabled");
    for (const k of ["dama_enabled", "ra.enabled", "scpc_enabled"]) {
      const want = k === onKey ? "true" : "false";
      const cur = String(((by[k] || {}).value) ?? (k === "dama_enabled" ? "true" : "false")).toLowerCase();
      if (cur === want) delete pcState.draft[k];
      else pcState.draft[k] = want;
    }
    // 载波-分组自动联动：目标模式在当前分组无返向载波、且恰有一个其他分组有 → 自动带出分组变更草稿
    // （用户可改选，应用前预览表可见；避免「切了模式忘改分组 → 重启后不生效」）
    const am = pcAccModes(d);
    const modeType = { dama: "DAMA", aloha: "ALOHA", scpc: "SCPC" }[mode];
    const hereCarrier = ((am.modes || {})[mode] || {}).carrier;
    if (!hereCarrier && am.tal_id != null) {
      const gt = accGroupReturnTypes();
      const others = Object.keys(gt).filter(g => am.st_group && g !== am.st_group && gt[g].includes(modeType));
      if (others.length === 1) pcState.draft[`st.assign.${am.tal_id}`] = others[0];
      else if (others.length > 1) pcState.draft[`st.assign.${am.tal_id}`] = pcState.draft[`st.assign.${am.tal_id}`] || others[0];
      else delete pcState.draft[`st.assign.${am.tal_id}`];
    }
  }
  pcRender();
}
// 返向载波分组→类型映射（读 topology 实测，不猜测；band=返向）
function accGroupReturnTypes() {
  const bands = (pcState.topo && pcState.topo.bands && pcState.topo.bands.gw) || [];
  const gt = {};
  for (const b of bands) {
    if (b.band !== "返向" || !b.group) continue;
    (gt[b.group] = gt[b.group] || []).push(b.type);
  }
  return gt;
}
// 02 接入策略区·分组归属草稿（st.assign.N；走 topology 写入链路，随「应用」一并提交）
function pcSetAccAssign(d, val) {
  const ctx = `acc:${d}`;
  if (pcDirtyCount() > 0 && pcState.draftCtx && pcState.draftCtx !== ctx) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（属于 ${esc(pcEntName(pcEntOfCtx(pcState.draftCtx)))}），切换将放弃这些修改。确认切换？`)) { pcRender(); return; }
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
  }
  pcState.draftCtx = ctx;
  const am = pcAccModes(d);
  if (am.tal_id == null) { pcRender(); return; }
  const akey = `st.assign.${am.tal_id}`;
  const norm = String(val).trim();
  if (!norm || norm === String(am.st_group)) delete pcState.draft[akey];
  else pcState.draft[akey] = norm;
  if (!pcDirtyCount()) pcState.draftCtx = null;
  pcRender();
}
// ST 行内随机接入开关（展开时显示；阻止冒泡）
function pcAccSwitchHtml(d) {
  const raOn = String(((pcByKey(d)["ra.enabled"] || {}).value) || "false").toLowerCase() === "true";
  return `<span class="pc-row-switch" onclick="pcAccRowSwitch('${d}', event)" title="随机接入开关"><button class="pc-switch ${raOn ? "on" : ""}"><span></span></button></span>`;
}
function pcAccRowSwitch(d, ev) {
  if (ev) ev.stopPropagation();
  const ctx = `acc:${d}`;
  if (pcState.accEnt !== d) {
    if (pcDirtyCount() > 0 && pcState.draftCtx !== ctx) {
      if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改，切换将放弃这些修改。确认切换？`)) return;
      pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.doneCtx = null;
    }
    pcState.accEnt = d;
  }
  pcState.draftCtx = ctx;
  const cur = String((pcByKey(d)["ra.enabled"] || {}).value || "false").toLowerCase() === "true";
  const want = !cur;
  // 开启随机接入 = 切换接入模式：互斥关闭 DAMA / SCPC
  for (const k of ["dama_enabled", "ra.enabled", "scpc_enabled"]) {
    const t = k === "ra.enabled" ? String(want) : String(!want);
    const fileV = String(((pcByKey(d)[k] || {}).value) === null ? (k === "dama_enabled" ? "true" : "false") : ((pcByKey(d)[k] || {}).value || "false")).toLowerCase();
    if (fileV === t) delete pcState.draft[k];
    else pcState.draft[k] = t;
  }
  if (want) pcState.accMode = "aloha";
  pcRender();
}
function pcAccessRows() {
  const ents = pcState.inv.entities;
  return Object.keys(ents).map(d => {
    const it = ents[d];
    const open = pcState.accEnt === d;
    const am = pcAccModes(d);
    const curK = am.current;
    const curCn = curK && curK !== "none" ? (ACC_CN[curK] || curK) : "未生效";
    const curCls = curK && curK !== "none" ? "b-pass" : "b-off";
    const carriers = (am.carrier_types || []).join("/") || "未知";
    // ST 徽标按实际分组呈现（st_group 由后端按 st_assignment 实测）；GW 为 spot 全部返向载波
    const carrierBadge = it.kind === "st"
      ? `<span class="badge b-info">分组 ${esc(am.st_group || "默认")} · 本组返向载波：${esc(carriers)}</span>`
      : `<span class="badge b-info">返向载波：${esc(carriers)}</span>`;
    // 接入模式（DAMA/随机/SCPC）仅 ST 有 access/settings 开关；GW 无该开关，不显示「当前模式」徽标（避免误导为可切换）
    const sw = it.kind === "st" ? pcAccSwitchHtml(d) : "";
    const modeBadge = it.kind === "gw" ? "" : `<span class="badge ${curCls}">当前模式：${curCn}</span>`;
    return `<div class="pc-row ${open ? "open" : ""}" onclick="pcToggleAcc('${d}')">
        <span class="pc-row-arrow">${open ? "▾" : "▸"}</span>
        <b class="pc-row-name">${esc(pcEntName(d))}</b>
        <span class="pc-row-status">
          ${modeBadge}
          ${carrierBadge}
          ${sw}
        </span>
      </div>
      ${open ? pcAccessExpandedHtml(d) : ""}`;
  }).join("");
}
// 模式卡单张：显示生效/未启用/缺载波状态（来源于后端 access_mode 实测）
function pcAccModeCard(d, k, m) {
  let st, cls;
  if (!m) { st = "不可用"; cls = "b-off"; }
  else if (m.effective) { st = "生效"; cls = "b-pass"; }
  else if (!m.enabled && !m.carrier) { st = "未启用（无载波）"; cls = "b-off"; }
  else if (!m.enabled) { st = "开关未启用"; cls = "b-off"; }
  else { st = "缺少载波"; cls = "b-warn"; }
  return `<button class="pc-type-card ${pcState.accMode === k ? "on" : ""}" onclick="pcSetAccMode('${d}','${k}')">
    <b>${ACC_CN[k] || k}</b><span class="xsmall muted ${cls}">${st}</span></button>`;
}
function pcAccessExpandedHtml(d) {
  const it = pcEnt(d);
  const ctx = `acc:${d}`;
  const am = pcAccModes(d);
  const M = am.modes || {};
  const curK = am.current;
  const curCn = curK && curK !== "none" ? (ACC_CN[curK] || curK) : "未生效";
  const modifiedBadge = it.modified_since_start ? ` <span class="badge b-failm">配置已修改 · 待重启生效</span>` : "";
  // GW 无模式卡也无说明卡：直接进入下方实测承载状态（pcAccGwBody）
  const isGw = it.kind === "gw";
  // 业务队列接入类型（随接入模式联动改写；后端实测呈现）
  const fifoTypes = am.fifo_types || {};
  const fifoEntries = Object.entries(fifoTypes);
  const fifoHtml = !isGw && fifoEntries.length ? `<div class="pc-field-row">
      <label>队列接入类型 <span title="随接入模式自动同步（DAMA→DAMA_RBDC、随机接入→SALOHA），不可单独修改">ⓘ</span></label>
      <span class="pc-field-in">${fifoEntries.map(([n, t]) => `<span class="badge ${/DAMA/.test(t) ? "b-info" : "b-pass"}">${n} ${esc(t)}</span>`).join(" ")}</span>
      ${am.fifo_mismatch ? `<span class="pc-file-val xsmall"><span class="badge b-failm">不一致</span>（保存后自动修正）</span>` : ""}
    </div>` : "";
  const modeCards = `<div class="pc-type-grid acc3">
      ${pcAccModeCard(d, "dama", M.dama)}${pcAccModeCard(d, "aloha", M.aloha)}${pcAccModeCard(d, "scpc", M.scpc)}
    </div>
    <div class="note small mt">当前生效：<b>${curCn}</b> · 分组 <b>${esc(am.st_group || "—")}</b>${it.modified_since_start ? ' · <span class="b-failm">改后待重启</span>' : ""} <span class="xsmall muted" title="模式生效需分组内有对应返向载波；无载波时保存为预置。分组或模式变更后需全部实体 SAT→GW→ST 依次重启（不会自动重启）">ⓘ</span></div>
    ${pcAccGroupRow(d, am)}
    ${fifoHtml}`;
  const bodyHtml = it.kind === "gw" ? pcAccGwBody(d) : pcAccStBody(d);
  return `<div class="pc-exp" data-ctx="${ctx}">
    <div class="pc-exp-head"><h3 class="pc-ent-title">${esc(pcEntName(d))} · 接入策略${modifiedBadge}</h3>
      <span class="xsmall muted">改后需重启实体生效（不自动重启）</span></div>
    ${isGw ? "" : `<div class="card pc-ch mt">
      <div class="pc-sec-t">接入模式</div>
      ${modeCards}
    </div>`}
    ${bodyHtml}
    <div class="pc-apply-area"></div>
    ${pcDraftBarHtml(ctx)}
    ${pcDoneNoteHtml(ctx)}
  </div>`;
}
// 拓扑随机接入载波提示（一句话；详细规则见 ⓘ）
function pcRaTopoNoteHtml() {
  const rc = pcState.topo && pcState.topo.ra_carriers;
  if (rc === true) return `<div class="note small mt">已检测到随机接入载波 · 重启后参与运行</div>`;
  if (rc === false) return `<div class="note small mt"><b>本分组无随机接入载波</b> · 保存为预置值，需先在「03 前向与返向载波」增加 ALOHA 载波</div>`;
  return `<div class="note small mt">拓扑载波信息不可读</div>`;
}
// 只读行
function pcRoRow(label, val, note) {
  return `<div class="pc-field-row"><label>${label}</label>
    <span class="pc-field-in"><b class="small">${esc(val == null ? "未配置" : val)}</b></span>
    <span class="pc-file-val xsmall muted">${esc(note || "")}</span></div>`;
}
// 通用可编辑字段行（number/bool；草稿优先，回退文件值）
function pcAccField(key, label, unit, tip, ctx, type) {
  const fileV = (pcByKey(pcEntOfCtx(ctx))[key] || {}).value;
  const val = pcState.draft[key] != null ? pcState.draft[key] : (fileV ?? "");
  const dirty = pcState.draft[key] != null && String(pcState.draft[key]) !== String(fileV);
  const input = type === "bool"
    ? `<select id="pc-in-${key}" onchange="pcSetDraft('${key}', this.value, '${ctx}')">
         <option value="true" ${String(val) === "true" ? "selected" : ""}>开启</option>
         <option value="false" ${String(val) === "false" ? "selected" : ""}>关闭</option>
       </select>`
    : `<input id="pc-in-${key}" type="number" step="1" value="${esc(String(val))}" placeholder="${fileV == null ? "未设置" : ""}" oninput="pcSetDraft('${key}', this.value, '${ctx}')">`;
  return `<div class="pc-field-row ${dirty ? "dirty" : ""}">
    <label>${label}${unit ? ` <span class="xsmall muted">(${unit})</span>` : ""} <span title="${esc(tip)}">ⓘ</span></label>
    <span class="pc-field-in">${input}</span>
    <span class="pc-file-val xsmall muted">文件当前值：${fileV == null ? "未配置" : esc(fileV)}</span>
  </div>`;
}
// ST 接入体：按当前模式卡返回 DAMA / 随机接入 / SCPC 参数
function pcAccStBody(d) {
  const ctx = `acc:${d}`;
  const by = pcByKey(d);
  const am = pcAccModes(d);
  const ro = pcEnt(d).readonly || {};
  const damaCard = `<div class="card pc-ch mt">
    <div class="pc-sec-t">DAMA 参数 <span class="xsmall muted">终端侧申请（profile.xml access/dama）</span></div>
    ${pcAccField("dama_enabled", "DAMA 模式开关", "", "启用 DAMA 接入；与随机接入/SCPC 互斥，切换后需重启实体生效", ctx, "bool")}
    ${pcAccField("dama.cra", "固定分配 CRA", "kbit/s", "无论是否有业务，终端持续占用的固定容量", ctx, "number")}
    ${pcAccField("dama.rbdc_enabled", "RBDC 按需分配", "", "开启后终端按队列需求申请带宽（受 RBDC 上限约束）", ctx, "bool")}
    ${pcAccField("dama.rbdc_max", "RBDC 请求上限", "kbit/s", "单终端按需请求容量上限", ctx, "number")}
    ${pcRoRow("DAMA 算法（只读）", ro.dama_algorithm_st || ro.dama_algorithm, "ST profile access/dama/algorithm · 当前 Legacy")}
    ${pcRoRow("RBDC 时长（只读）", ro.dama_duration, "access/dama/duration · 语义未完全核实，暂不开放编辑")}
    <div class="note small mt">VBDC 未启用（需队列 access_type=dama_vbdc；当前随模式统一为 DAMA_RBDC/SALOHA）。</div>
  </div>`;
  const alohaCard = pcRaAlohaBody(am, ctx, by);
  const scpcCard = `<div class="card pc-ch mt">
    <div class="pc-sec-t">SCPC 参数 <span class="xsmall muted">专属载波接入（profile 侧）</span></div>
    ${pcAccField("scpc_enabled", "SCPC 模式开关", "", "启用 SCPC 专属载波接入；与 DAMA/随机接入互斥，切换后需重启生效", ctx, "bool")}
    ${pcAccField("scpc.carrier_duration", "SCPC 载波时长", "ms", "SCPC 载波占用时长（BlockDvbTal.cpp 读取，单位毫秒）", ctx, "number")}
    <div class="note mt"><b>本分组无 SCPC 载波</b>，保存为预置值，需先在「03 前向与返向载波」增加 SCPC 载波。</div>
  </div>`;
  return pcState.accMode === "aloha" ? alohaCard : (pcState.accMode === "scpc" ? scpcCard : damaCard);
}
// 02 接入策略展开区·分组归属行（与接入模式一起应用；走 topology 写入链路同步四实体文件）
function pcAccGroupRow(d, am) {
  if (pcEnt(d).kind !== "st" || am.tal_id == null) return "";
  const opts = (ntInv().st_group_opts || []);
  const gt = accGroupReturnTypes();
  const cur = am.st_group || "";
  const draftV = pcState.draft[`st.assign.${am.tal_id}`];
  const val = draftV != null ? draftV : cur;
  const optList = opts.includes(val) ? opts : [...opts, val];
  // 各分组返向载波类型徽标（帮用户把分组选对：目标模式必须落在所选分组的载波里）
  const groupBn = g => ((gt[g] || []).join("/") || "无返向载波");
  const cards = optList.map(g => {
    const wantType = { dama: "DAMA", aloha: "ALOHA", scpc: "SCPC" }[pcState.accMode];
    const ok = (gt[g] || []).includes(wantType);
    return `<span class="badge ${g === val ? (ok ? "b-pass" : "b-warn") : (ok ? "b-info" : "b-off")}">${esc(g)}: ${esc(groupBn(g))}</span>`;
  }).join(" ");
  return `<div class="pc-field-row ${draftV != null && draftV !== cur ? "dirty" : ""}">
    <label>终端分组 <span title="决定该终端使用哪组前向/返向载波；随接入模式一并保存">ⓘ</span></label>
    <span class="pc-field-in">
      <select onchange="pcSetAccAssign('${d}', this.value)">
        ${optList.map(g => `<option value="${esc(g)}" ${g === val ? "selected" : ""}>${esc(g)}</option>`).join("")}
      </select>
    </span>
    <span class="pc-file-val xsmall">${cards}</span>
  </div>`;
}
// GW 接入体：单卡三行实测状态——按各 ST profile 开关 × 返向载波聚合哪些模式在用；GW 侧仅随机接入解码算法可配
function pcAccGwBody(d) {
  const ctx = `acc:${d}`;
  const by = pcByKey(d);
  const ro = pcEnt(d).readonly || {};
  const stEnts = Object.keys(pcState.inv.entities).filter(k => pcEnt(k).kind === "st");
  const modeState = mode => {
    const eff = stEnts.filter(k => ((pcAccModes(k).modes || {})[mode] || {}).effective).map(pcEntName);
    if (eff.length) return { cls: "b-pass", text: `已启用 · ${eff.join("、")}` };
    const preset = stEnts.filter(k => { const m = (pcAccModes(k).modes || {})[mode]; return m && m.enabled && !m.effective; }).map(pcEntName);
    if (preset.length) return { cls: "b-warn", text: `预置未生效（无载波）· ${preset.join("、")}` };
    return { cls: "b-off", text: "未启用" };
  };
  const raSt = modeState("aloha"), damaSt = modeState("dama"), scpcSt = modeState("scpc");
  const cur = (pcState.draft["ra.saloha_algo"] != null ? pcState.draft["ra.saloha_algo"] : (by["ra.saloha_algo"] || {}).value) || "DSA";
  const algoCards = `<span class="pc-ra-enum">${RA_ALGOS.map(a => `<button class="pc-type-card sm ${a === cur ? "on" : ""}" onclick="pcSetRaEnum('ra.saloha_algo','${a}','${ctx}')"><b>${a}</b></button>`).join("")}</span>`;
  return `<div class="card pc-ch mt">
    <div class="pc-sec-t">接入承载 <span class="xsmall muted">按各终端 profile 实测 · 解码算法修改后需重启 GW 生效</span></div>
    <div class="pc-field-row">
      <label>随机接入</label>
      <span class="pc-field-in"><span class="badge ${raSt.cls}">${esc(raSt.text)}</span></span>
      <span class="pc-file-val">${algoCards}</span>
    </div>
    <div class="pc-field-row">
      <label>DAMA</label>
      <span class="pc-field-in"><span class="badge ${damaSt.cls}">${esc(damaSt.text)}</span></span>
      <span class="pc-file-val xsmall muted">算法 ${esc(ro.dama_algorithm || "—")}（只读）</span>
    </div>
    <div class="pc-field-row">
      <label>SCPC</label>
      <span class="pc-field-in"><span class="badge ${scpcSt.cls}">${esc(scpcSt.text)}</span></span>
      <span class="pc-file-val xsmall muted"></span>
    </div>
  </div>`;
}
// 随机接入参数体（ST 全部发送参数）
function pcRaAlohaBody(am, ctx, by) {
  const raOn = (pcState.draft["ra.enabled"] != null ? pcState.draft["ra.enabled"] : (by["ra.enabled"] || {}).value || "false").toString().toLowerCase() === "true";
  const floor = pcState.topo && pcState.topo.ra_timeout_floor;
  const timeoutTip = "接入超时：等待接入结果的最长帧数；按当前链路参数运行时需 ≥ " + (floor != null ? `${floor} 帧` : "一定下限") + "，过小终端启动失败";
  const raf = (key, label, unit, tip) => {
    const fileV = (by[key] || {}).value;
    const val = pcState.draft[key] != null ? pcState.draft[key] : (fileV ?? "");
    const dirty = pcState.draft[key] != null && String(pcState.draft[key]) !== String(fileV);
    return `<div class="pc-field-row ${dirty ? "dirty" : ""}">
      <label>${label}${unit ? ` <span class="xsmall muted">(${unit})</span>` : ""} <span class="title" title="${esc(tip)}">ⓘ</span></label>
      <span class="pc-field-in"><input id="pc-in-${key}" type="number" step="1" value="${esc(String(val))}" placeholder="${fileV == null ? "未设置" : ""}" oninput="pcSetDraft('${key}', this.value, '${ctx}')"></span>
    </div>`;
  };
  const backoffCur = (pcState.draft["ra.backoff_algo"] != null ? pcState.draft["ra.backoff_algo"] : (by["ra.backoff_algo"] || {}).value) || "BEB";
  const backoffCards = `<span class="pc-ra-enum">${RA_BACKOFF.map(a => `<button class="pc-type-card sm ${a === backoffCur ? "on" : ""}" onclick="pcSetRaEnum('ra.backoff_algo','${a}','${ctx}')"><b>${a}</b><span class="xsmall muted">${esc(RA_BACKOFF_CN[a])}</span></button>`).join("")}</span>`;
  const enabledRow = `<div class="pc-field-row ${pcState.draft["ra.enabled"] != null && String(pcState.draft["ra.enabled"]) !== String((by["ra.enabled"] || {}).value || "false") ? "dirty" : ""}">
    <label>随机接入开关 <span class="title" title="关闭时终端不进行随机接入；开启后须填写下方全部参数，否则终端无法启动">ⓘ</span></label>
    <span class="pc-field-in">
      <button class="pc-switch ${raOn ? "on" : ""}" onclick="pcSetDraft('ra.enabled', '${!raOn}', '${ctx}')"><span></span></button>
      <b class="small">${raOn ? "已启用" : "未启用"}</b>
    </span>
  </div>`;
  return `<div class="card pc-ch mt">
    <div class="pc-sec-t">随机接入 · 终端发送控制 <span class="xsmall muted">终端侧发包行为，与网关算法相互独立</span></div>
    ${enabledRow}
    ${raf("ra.replicas", "每包副本数", "包", "每个数据包发送的副本数量，CRDSA 解码依赖副本消解竞争")}
    ${raf("ra.max_packets", "每帧最大包数", "包", "接入时每帧最多发送的包数；与副本数的乘积受每载波时隙数约束")}
    <div class="pc-sec-t">超时与重试</div>
    ${raf("ra.timeout", "接入超时", "帧", timeoutTip)}
    ${raf("ra.max_retry", "最大重传次数", "次", "接入失败后最多重传次数，超过后丢弃该包")}
    <div class="pc-field-row ${pcState.draft["ra.backoff_algo"] != null && String(pcState.draft["ra.backoff_algo"]) !== String((by["ra.backoff_algo"] || {}).value || "BEB") ? "dirty" : ""}">
      <label>退避方式 <span class="xsmall muted">退避窗口</span> <span class="title" title="接入冲突后再次尝试等待的策略，决定退避窗口如何扩大">ⓘ</span></label>
      <span class="pc-field-in">${backoffCards}</span>
    </div>
    ${raf("ra.max_cw", "最大退避窗口", "帧", "退避随机等待的最大窗口上限")}
    ${raf("ra.backoff_multiple", "退避倍数", "倍", "重传时退避窗口扩大的倍数")}
    ${pcRaTopoNoteHtml()}
  </div>`;
}

// ---------- 03 前向与返向载波（审计 docs/carrier-audit.md；清单/校验/写入由后端 /api/params/carrier* 提供） ----------
const PC_ICON_CA = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 14h3l2-6 3 12 3-16 3 14 2-4h4"/></svg>`;
const CA_LINK_CN = { fwd: "前向链路", ret: "返向链路" };
const CA_LINK_DESC = { fwd: "DVB-S2 下行 · 网关 → 卫星 → 终端", ret: "DVB-RCS2 上行 · 终端 → 卫星 → 网关" };

function caInv() { return pcState.carrierInv || {}; }
function caKeyOf(lk) { return lk === "fwd" ? "forward" : "return"; }
function caCarriers(lk) { return ((caInv().carriers || {})[caKeyOf(lk)]) || []; }
function caDirtyCount() { return Object.keys(pcState.draft).filter(k => k.startsWith("fwd.") || k.startsWith("ret.") || k === "st.default_group").length; }

function caGuardCtx() {
  // 载波独立草稿保护：与 01/02 表单互斥（避免通用文案把虚拟实体名拼进提示）
  if (pcDirtyCount() > 0 && pcState.draftCtx && pcState.draftCtx !== "carrier:topo") {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（其他分组），继续编辑载波将放弃这些修改。确认？`)) return false;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
  }
  pcState.draftCtx = "carrier:topo";
  pcState.stage = null; pcState.vr = null; pcState.wr = null;
  return true;
}

function pcCarrierRows() {
  const inv = caInv();
  if (inv.error) return `<div class="pc-row"><span class="muted">载波配置读取失败：${esc(inv.error)}</span></div>`;
  if (!inv.carriers) return `<div class="pc-row"><span class="muted">载波数据为空</span></div>`;
  if (!pcState.carrierLink) {
    const mk = lk => {
      const cars = caCarriers(lk);
      const bw = cars.reduce((s, c) => s + (+c.bandwidth || 0), 0);
      const ro = ((inv.carriers.roll_off || {})[caKeyOf(lk)]) || "—";
       return `<div class="pc-link-entry" onclick="pcCarrierOpenLink('${lk}')">
         <div><b>${CA_LINK_CN[lk]}</b><span class="small muted">　${CA_LINK_DESC[lk]}</span></div>
         <div class="small mt">${cars.length} 个载波 · 总带宽 ${bw} kHz · 滚降系数 ${esc(ro)}</div>
       </div>`;
    };
    return mk("fwd") + mk("ret");
  }
  return pcCarrierLinkHtml();
}

function pcCarrierOpenLink(lk) {
  if (!caGuardCtx()) { pcRender(); return; }
  pcState.carrierLink = lk;
  pcRender();
}
function pcCarrierBackToEntry() {
  if (caDirtyCount() > 0 && !confirm(`当前有 ${caDirtyCount()} 项未保存的载波修改，返回入口将放弃这些修改。确认？`)) return;
  pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
  pcState.draftCtx = null; pcState.carrierLink = null;
  pcState.carrierSel = { fwd: null, ret: null };
  pcRender();
}
function pcCarrierToggleSel(i) {
  const lk = pcState.carrierLink;
  if (pcState.carrierSel[lk] === i) {
    if (caDirtyCount() > 0 && !confirm("当前有未保存的载波修改，收起将放弃这些修改。确认？")) return;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.draftCtx = null;
    pcState.carrierSel[lk] = null;
  } else {
    if (!caGuardCtx()) { pcRender(); return; }
    pcState.carrierSel[lk] = i;
  }
  pcRender();
}

function caEntityWaveNote() {
  // 各实体当前载波波形如实展示（存量差异不隐藏；写入时四文件统一为新值）
  const inv = caInv(); const es = inv.entity_state || {};
  const seg = d => {
    const st = es[d]; if (!st) return null;
    const f = (st.forward || []).map(x => x.wave_form).join("/");
    const r = (st.return || []).map(x => x.wave_form).join("/");
    return `${d.toUpperCase()}: 前 ${f} / 返 ${r}`;
  };
  const parts = (inv.entities || []).map(seg).filter(Boolean);
  return parts.length ? parts.join("　·　") : "";
}

// 四实体波形存在差异时才提示（一致时不显示，减少噪声）
function caWaveDiffers() {
  const es = (caInv().entity_state || {});
  const ds = Object.keys(es).filter(d => !es[d].error);
  if (ds.length < 2) return false;
  const norm = d => JSON.stringify(((es[d].forward || []).concat(es[d].return || [])).map(x => x.wave_form));
  return ds.some(d => norm(d) !== norm(ds[0]));
}

function pcCarrierLinkHtml() {
  const inv = caInv(); const lk = pcState.carrierLink;
  const cars = caCarriers(lk);
  const key = caKeyOf(lk);
  const roFile = (inv.carriers.roll_off || {})[key] || "";
  const roKey = `${lk}.roll_off`;
  const roVal = pcState.draft[roKey] != null ? pcState.draft[roKey] : roFile;
  const bwTotal = cars.reduce((s, c) => s + (+c.bandwidth || 0), 0);
  const dgKey = "st.default_group";
  const dgFile = inv.st_default_group || "";
  const dgVal = pcState.draft[dgKey] != null ? pcState.draft[dgKey] : dgFile;
  const ctx = "carrier:topo";
  const doneNote = (pcState.stage === "done" && pcState.wr && pcState.wr.ok && pcState.doneCtx === ctx)
    ? `<div class="note ok-note">✅ 载波配置已保存${pcState.wr.committed === false ? "（值与当前一致，无实际写入）" : "（四实体运行文件与模板已同步写入并回读验证）"} · 修改将在<b>重启全部实体后</b>生效（SAT→GW→ST 顺序）</div>` : "";
  const rows = cars.map((c, i) => {
    const open = pcState.carrierSel[lk] === i;
    return `<div class="pc-row ${open ? "open" : ""}" onclick="pcCarrierToggleSel(${i})">
      <span class="pc-row-arrow">${open ? "▾" : "▸"}</span>
      <b class="pc-row-name">载波 #${i}</b>
      <span class="pc-row-status">${esc(c.type)} · ${esc(c.bandwidth)} kHz · 波形 ${esc(c.wave_form)} · 分组 ${esc(c.group)}</span>
    </div>${open ? pcCarrierFormHtml(lk, i) : ""}`;
  }).join("");
  const burstNote = lk === "ret" && inv.return_burst_length
    ? `<div class="small muted">返向波形仅可引用 burst_length=${esc(inv.return_burst_length)} 的条目（当前有效 id ${(inv.return_valid_ids || []).join("、")}）</div>` : "";
  const waveNote = lk === "ret" && caWaveDiffers()
    ? `<div class="small muted">四实体波形存在差异（如实呈现；写入时统一为新值）：${esc(caEntityWaveNote())}</div>` : "";
  return `<div class="pc-exp" data-ctx="${ctx}">
    <div class="pc-carrier-head">
      <button class="ghost op-btn light" onclick="pcCarrierBackToEntry()">◂ 返回</button>
      <h3 class="pc-ent-title">${CA_LINK_CN[lk]}</h3>
      <span class="small muted">${CA_LINK_DESC[lk]}</span>
    </div>
    ${doneNote}
    <div class="pc-carrier-summary">
      <span>频带总带宽 <b>${bwTotal} kHz</b>（各载波之和，只读计算）</span>
      <span class="pc-field-inline"><label>滚降系数 roll-off</label>
        <input type="number" step="0.05" min="0" max="1" value="${esc(String(roVal))}" placeholder="${esc(roFile)}"
          onchange="caSetDraft('${roKey}', this.value)">
        <span class="xsmall muted">${lk === "fwd" ? "DVB-S2 常用 0.35 / 0.25 / 0.2" : "DVB-RCS2 常用 0.2"} · 参与符号率计算</span></span>
    </div>
    ${rows}
    ${burstNote}${waveNote}
    ${pcDraftBarHtml(ctx)}
    <div class="pc-apply-area"></div>
    ${pcCarrierBackupsHtml()}
  </div>`;
}

function pcCarrierFormHtml(lk, idx) {
  const inv = caInv();
  const car = caCarriers(lk)[idx];
  if (!car) return "";
  const bwKey = `${lk}.${idx}.bandwidth`;
  const grKey = `${lk}.${idx}.group`;
  const bwFile = car.bandwidth || "";
  const bwVal = pcState.draft[bwKey] != null ? pcState.draft[bwKey] : bwFile;
  const grVal = pcState.draft[grKey] != null ? pcState.draft[grKey] : (car.group || "");
  const wfBlock = pcCarrierWfHtml(lk, idx);
  const table = lk === "fwd" ? (inv.waveforms || {}).dvb_s2 : (inv.waveforms || {}).dvb_rcs2;
  const wfRows = (table || []).map(w => `<tr><td>${esc(w.id)}</td><td>${esc(w.modulation)}</td><td>${esc(w.coding)}</td><td>${esc(w.efficiency)}</td><td>${esc(w.threshold)}</td>${w.burst_length ? `<td>${esc(w.burst_length)}</td>` : ""}</tr>`).join("");
  const typeCn = { ACM: "自适应编码调制（信道自适应，运行时动态选择 MODCOD）", DAMA: "按需分配（DVB-RCS2）", VCM: "可变编码调制", ALOHA: "随机接入", SCPC: "单载波单路" }[car.type] || car.type;
  return `<div class="pc-exp" data-ctx="carrier:topo">
    <div class="pc-carrier-form">
      <h4>基本配置</h4>
      <div class="pc-carrier-grid">
        <span class="pc-field-inline"><label>带宽</label>
          <input type="number" step="1" min="1" value="${esc(String(bwVal))}" placeholder="${esc(bwFile)}"
            onchange="caSetDraft('${bwKey}', this.value)"><span class="xsmall muted">kHz · 决定该类别载波数与容量</span></span>
        <span class="pc-field-inline"><label>载波分组</label>
          <select onchange="caSetDraft('${grKey}', this.value)">
            ${(inv.groups_enum || []).map(g => `<option value="${esc(g)}" ${g === grVal ? "selected" : ""}>${esc(g)}</option>`).join("")}
          </select></span>
        <span class="pc-field-inline"><label>类型</label>
          <span class="pc-readonly-chip">${esc(car.type)}</span>
          <span class="xsmall muted">${esc(typeCn)} · 只读（切换涉及跨文件联动）</span></span>
      </div>
      <h4>波形配置</h4>
      ${wfBlock}
      <details class="pc-backup">
        <summary><b>波形表参考（只读）</b> <span class="small muted">${lk === "fwd" ? "DVB-S2" : "DVB-RCS2"} 物理层标定 · 不可编辑</span></summary>
        <div class="mt"><table class="pc-diff"><thead><tr><th>ID</th><th>调制</th><th>码率</th><th>频谱效率</th><th>门限 dB</th>${lk === "ret" ? "<th>突发长度</th>" : ""}</tr></thead><tbody>${wfRows}</tbody></table></div>
      </details>
      <div class="small muted mt">调制编码说明：此处配置的是该载波<b>允许使用的 MODCOD 集合</b>；运行时实际选择由 ACM 动态决定（见运行监控页探针），广播/多播取最低档以保证全终端可收</div>
    </div>
  </div>`;
}

function pcCarrierWfHtml(lk, idx) {
  const inv = caInv();
  const valid = lk === "fwd" ? (inv.forward_valid_ids || []) : (inv.return_valid_ids || []);
  const wfKey = `${lk}.${idx}.wave_ids`;
  const car = caCarriers(lk)[idx];
  const cur = pcState.draft[wfKey] != null ? pcState.draft[wfKey] : (car.wave_ids || []);
  const table = lk === "fwd" ? (inv.waveforms || {}).dvb_s2 : (inv.waveforms || {}).dvb_rcs2;
  const byId = {}; (table || []).forEach(w => byId[+w.id] = w);
  const chips = valid.map(id => {
    const w = byId[id] || {};
    const on = cur.includes(id);
    return `<button type="button" class="pc-wf-chip ${on ? "on" : ""}" onclick="pcCarrierWfToggle('${wfKey}', ${id})"
      title="ID ${id} · ${esc(w.modulation || "?")} ${esc(w.coding || "?")} · 效率 ${esc(w.efficiency || "?")} · 门限 ${esc(w.threshold || "?")} dB">
      <b>${id}</b><span class="xsmall">${esc((w.modulation || "?") + " " + (w.coding || "?"))}</span></button>`;
  }).join("");
  const all = cur.length === valid.length && valid.length > 0;
  const expr = cur.length ? (cur.length === 1 ? String(cur[0]) :
    (cur.every((v, i) => i === 0 || v === cur[i - 1] + 1) ? `${cur[0]}-${cur[cur.length - 1]}` : cur.join(";"))) : "（空）";
  return `<div class="pc-field">
    <div class="pc-wf-head"><label>允许波形集（MODCOD）</label>
      <span class="small muted">已选 ${cur.length}/${valid.length} 项 · 写入为 <b>${esc(expr)}</b></span>
      <button type="button" class="ghost op-btn light" onclick="pcCarrierWfAll('${wfKey}', ${all})">${all ? "全不选" : "全选"}</button></div>
    <div class="pc-wf-grid">${chips}</div>
  </div>`;
}
function pcCarrierWfToggle(key, id) {
  if (!caGuardCtx()) { pcRender(); return; }
  const m = key.match(/^(fwd|ret)\.(\d+)\.wave_ids$/);
  const car = caCarriers(m[1])[+m[2]];
  const base = pcState.draft[key] != null ? [...pcState.draft[key]] : [...(car.wave_ids || [])];
  const i = base.indexOf(id);
  if (i >= 0) base.splice(i, 1); else base.push(id);
  base.sort((a, b) => a - b);
  const same = base.length === (car.wave_ids || []).length && base.every((v, j) => v === car.wave_ids[j]);
  if (same) delete pcState.draft[key]; else pcState.draft[key] = base;
  if (!pcDirtyCount()) pcState.draftCtx = null;
  pcRender();
}
function pcCarrierWfAll(key, allOn) {
  if (!caGuardCtx()) { pcRender(); return; }
  const m = key.match(/^(fwd|ret)\.(\d+)\.wave_ids$/);
  const inv = caInv();
  const valid = m[1] === "fwd" ? (inv.forward_valid_ids || []) : (inv.return_valid_ids || []);
  const car = caCarriers(m[1])[+m[2]];
  const next = allOn ? [] : [...valid];
  const same = next.length === (car.wave_ids || []).length && next.every((v, j) => v === car.wave_ids[j]);
  if (same) delete pcState.draft[key]; else pcState.draft[key] = next;
  if (!pcDirtyCount()) pcState.draftCtx = null;
  pcRender();
}
function caSetDraft(key, val) {
  if (!caGuardCtx()) { pcRender(); return; }
  const inv = caInv();
  let fileV = null;
  const m = key.match(/^(fwd|ret)\.(\d+)\.(bandwidth|group)$/);
  if (key === "st.default_group") fileV = inv.st_default_group;
  else if (m && m[2] === "roll_off") fileV = (inv.carriers.roll_off || {})[caKeyOf(m[1])];
  else if (m) { const c = caCarriers(m[1])[+m[2]]; fileV = c ? c[m[3]] : null; }
  else { const lk = key.split(".")[0]; if (key.endsWith("roll_off")) fileV = (inv.carriers.roll_off || {})[caKeyOf(lk)]; }
  const norm = String(val).trim();
  if (norm === "" || norm === String(fileV)) delete pcState.draft[key];
  else pcState.draft[key] = norm;
  if (!pcDirtyCount()) pcState.draftCtx = null;
  pcRender();
}

// ---------- 载波备份与恢复（整批：写入同步 8 文件 ⇒ 回滚也整批，保持四实体与模板一致） ----------
function pcCarrierBackupsHtml() {
  return `<details class="pc-backup" ontoggle="if(this.open)pcLoadCarrierBackups()">
    <summary><b>载波配置备份与恢复</b> <span class="small muted">每次写入自动整批备份（四实体运行文件+模板） · 恢复前自动再备份 · 恢复后重启全部实体生效</span></summary>
    <div class="pc-batch-box mt"><div class="small muted">展开加载…</div></div></details>`;
}
async function pcLoadCarrierBackups() {
  try { const b = await getJSON("/api/params/carrier/backups"); pcState.carrierBackups = b.batches || []; }
  catch (e) { pcState.carrierBackups = []; }
  pcRenderCarrierBackups();
}
function pcRenderCarrierBackups() {
  $$(".pc-batch-box").forEach(box => {
  const bs = pcState.carrierBackups;
  if (!bs) { box.innerHTML = `<div class="small muted">展开加载…</div>`; return; }
  const rows = (bs || []).slice(0, 8).map(b => `<tr>
      <td class="xsmall">${esc(b.time || b.batch)}</td>
      <td class="xsmall muted">${esc(b.reason || "")}</td>
      <td><button class="ghost op-btn" onclick="pcCarrierBackupDiff('${esc(b.batch)}')">对比</button>
          <button class="op-btn" onclick="pcCarrierRestore('${esc(b.batch)}')">整批恢复</button></td></tr>`).join("");
  box.innerHTML = rows
    ? `<table class="pc-diff"><thead><tr><th>备份时间</th><th>原因</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<div class="small muted">暂无备份</div>`;
  });
}
async function pcCarrierBackupDiff(batch) {
  const dd = await getJSON(`/api/params/carrier/diff?batch=${encodeURIComponent(batch)}`);
  $("#modal-title").textContent = `载波备份对比 · 批次 ${batch}（与当前）`;
  $("#modal-body").textContent = dd.ok ? (dd.diff || "（无差异）") : (dd.errors || ["参数不合法"]).join("\n");
  $("#modal-mask").classList.remove("hidden");
}
async function pcCarrierRestore(batch) {
  if (!confirm(`将整批恢复批次 ${batch}：覆盖四实体的 topology_updated.xml 与模板（当前状态会先自动整批备份）。运行中实体不受影响，重启全部实体后按备份参数生效。确认恢复？`)) return;
  const { data } = await postJSON("/api/params/carrier/restore", { batch, confirm: true });
  if (data.ok) {
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.draftCtx = null;
    pcState.carrierInv = await getJSON("/api/params/carrier");
    pcState.nettopoInv = await getJSON("/api/params/nettopo");
    pcRender(); pcLoadCarrierBackups();
  } else alert("恢复失败：" + (data.errors || [data.error]).join("；"));
}

// ---------- 04 网络拓扑（topology advanced_settings；清单/校验/写入由后端 /api/params/nettopo* 提供） ----------
const PC_ICON_NT = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="5" r="2.2"/><circle cx="19" cy="5" r="2.2"/><circle cx="12" cy="19" r="2.2"/><path d="M6.8 6.5l3.7 10M17.2 6.5l-3.7 10M7.2 5h9.6"/></svg>`;
const NT_CTX = "nettopo:topo";

function ntInv() { return pcState.nettopoInv || {}; }
function ntDirtyCount() { return Object.keys(pcState.draft).filter(k => k.startsWith("nt.") || k.startsWith("st.assign.")).length; }
function ntParam(key) { return (ntInv().params || {})[key] || null; }

function ntGuardCtx() {
  // 网络拓扑独立草稿保护：与 01/02/03 表单互斥
  if (pcDirtyCount() > 0 && pcState.draftCtx && pcState.draftCtx !== NT_CTX) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（其他分组），继续编辑网络拓扑将放弃这些修改。确认？`)) return false;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
  }
  pcState.draftCtx = NT_CTX;
  pcState.stage = null; pcState.vr = null; pcState.wr = null;
  return true;
}

function pcNettopoRows() {
  const inv = ntInv();
  if (inv.error) return `<div class="pc-row"><span class="muted">网络拓扑配置读取失败：${esc(inv.error)}</span></div>`;
  if (!inv.params) return `<div class="pc-row"><span class="muted">网络拓扑数据为空</span></div>`;
  if (!pcState.nettopoOpen) {
    const consBadge = inv.consistent ? "" : '<span class="badge b-warn">四实体存在差异</span>';
    return `<div class="pc-link-entry" onclick="pcNettopoToggle(true)">
      <div><b>网络拓扑参数</b> ${consBadge}</div>
    </div>`;
  }
  return pcNettopoExpandedHtml();
}

function pcNettopoToggle(open) {
  if (open) {
    if (!ntGuardCtx()) { pcRender(); return; }
    pcState.nettopoOpen = true;
  } else {
    if (ntDirtyCount() > 0 && !confirm(`当前有 ${ntDirtyCount()} 项未保存的网络拓扑修改，收起将放弃这些修改。确认？`)) return;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
    pcState.draftCtx = null; pcState.nettopoOpen = false;
  }
  pcRender();
  const el = document.querySelector(".pc-exp[data-ctx='" + NT_CTX + "']");
  if (open && el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// 参数行：第一行 名称+输入框（两端对齐），第二行 一句话灰色说明
// CRDSA 帧长的说明含数字（跨越的回传帧数），随当前输入值实时变化，不用后端静态文案
function ntRowDesc(key, val) {
  const d = ntParam(key);
  if (key !== "nt.sched.crdsa_frame") return esc(d ? d.desc : "");
  const n = parseInt(val, 10);
  return isNaN(n) ? esc(d.desc) : `表示 1 个 CRDSA 超帧（Saloha 帧）跨越了 ${esc(String(n))} 个回传帧`;
}
function ntRow(key) {
  const d = ntParam(key);
  if (!d) return "";
  const fileV = d.value || "";
  const val = pcState.draft[key] != null ? pcState.draft[key] : fileV;
  let input;
  if (d.ptype === "sym") {
    const opts = ntInv().burst_options || [];
    input = `<select onchange="ntSetDraft('${key}', this.value)">
      ${opts.map(o => `<option value="${esc(o.value)}" ${o.value === val ? "selected" : ""}>${esc(o.value)}</option>`).join("")}
    </select>`;
  } else {
    const step = d.ptype === "double" ? "0.5" : "1";
    input = `<input type="number" step="${step}" value="${esc(String(val))}" placeholder="${esc(fileV)}"
      onchange="ntSetDraft('${key}', this.value)">`;
  }
  return `<div class="nt-form-row">
    <div class="nt-row-top"><span class="nt-param-label">${esc(d.label)}</span>${input}</div>
    <span class="nt-param-desc">${ntRowDesc(key, val)}</span>
  </div>`;
}

// 组内分段（链路组按前向/返向分列）
const NT_SUBTITLES = { forward: "前向链路", return: "返向链路" };
function ntGroupRows(g) {
  const keys = Object.keys(ntInv().params || {}).filter(k => k.startsWith(g.prefix + "."));
  if (g.id !== "links") return keys.map(ntRow).join("");
  const fwd = keys.filter(k => k.startsWith("nt.links.forward")).map(ntRow).join("");
  const ret = keys.filter(k => k.startsWith("nt.links.return")).map(ntRow).join("");
  return `<div class="nt-sub">${NT_SUBTITLES.forward}</div>${fwd}<div class="nt-sub">${NT_SUBTITLES.return}</div>${ret}`;
}

// 终端分组归属卡（st_assignment）已移除（fix 2026-10-22 用户决策）：与「02 终端接入策略」
// 展开区的「终端分组」行功能重复（同写 st.assign.N 草稿、同走 topology 写入链路），
// 且接入策略区更完善（分组返向载波类型徽标 + 接入模式自动联动）。后端写入链路保留。

// 联动简短提示（SA 帧时长 + 随机接入超时下限，随输入实时更新）
function ntLinkNote() {
  const p = ntInv().params || {};
  const dv = k => {
    const s = pcState.draft[k] != null ? pcState.draft[k] : (p[k] ? p[k].value : "");
    const f = parseFloat(s);
    return isNaN(f) ? null : f;
  };
  const rd = dv("nt.links.return_duration"), cf = dv("nt.sched.crdsa_frame"), cd = dv("nt.sched.crdsa_delay");
  if (rd == null || cf == null || !(cf >= 1)) return "";
  const sf = rd * cf;
  let html = `<div class="nt-link-hint">Slotted Aloha 帧时长 <b>${sf.toFixed(1)} ms</b>`;
  if (cd != null) {
    const floor = Math.floor((2 * cd + sf) / sf) + 1;
    html += ` · 随机接入超时下限 <b>${floor} 帧</b>`;
  }
  return html + `</div>`;
}

// 四实体一致性差异（实测如实呈现；写入时四实体统一为新值）
function ntConsNote() {
  const inv = ntInv();
  if (inv.consistent) return "";
  const es = inv.entity_state || {};
  const baseVals = (es[inv.base] || {})["topology_updated.xml"] || {};
  const diffEnts = Object.keys(es).filter(d => {
    const row = es[d] || {};
    return JSON.stringify(row["topology_updated.xml"] || {}) !== JSON.stringify(baseVals)
      || JSON.stringify(row["topology.xml"] || {}) !== JSON.stringify(baseVals);
  });
  const list = diffEnts.length ? `（${diffEnts.map(x => esc(x.toUpperCase())).join("、")}）` : "";
  const errs = (inv.entity_state_errors || []).length
    ? `；读取异常：${esc((inv.entity_state_errors || []).join("；"))}` : "";
  return `<div class="note warn">⚠️ 实测发现四实体运行文件/模板存在存量差异${list}（如实呈现，非本页产生）——写入时四实体将统一为新值${errs}</div>`;
}

// 四分组卡片 SVG 小图标（沿用项目线性图标风格）
const NT_ICONS = {
  links: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2-5 3 10 3-8 1.5 3H21"/></svg>`,
  schedulers: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h13M21 17h-1"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="19" cy="17" r="2"/></svg>`,
  timers: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5"/><path d="M9 2h6"/></svg>`,
  delay: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v6m0 0c-3 0-6 2.5-6 6h12c0-3.5-3-6-6-6zM9 20h6M7.5 17.5h9"/></svg>`,
  // assign 图标随「终端分组归属」卡移除（fix 2026-10-22），不再使用
};

function pcNettopoExpandedHtml() {
  const doneNote = (pcState.stage === "done" && pcState.wr && pcState.wr.ok && pcState.doneCtx === NT_CTX)
    ? `<div class="note ok-note">✅ 网络拓扑参数已保存${pcState.wr.committed === false ? "（值与当前一致，无实际写入）" : "（四实体运行文件与模板已同步写入并回读验证）"} · 修改将在<b>重启全部实体后</b>生效（SAT→GW→ST 顺序）</div>` : "";
  const cards = (ntInv().groups || []).map(g => {
    return `<section class="nt-card">
      <header class="nt-card-head">${NT_ICONS[g.id] || ""}<b>${esc(g.title)}</b></header>
      <div class="nt-card-body">${ntGroupRows(g)}${g.id === "schedulers" ? ntLinkNote() : ""}</div>
    </section>`;
  }).join("");
  return `<div class="pc-exp" data-ctx="${NT_CTX}">
    <div class="pc-carrier-head">
      <button class="ghost op-btn light" onclick="pcNettopoToggle(false)">◂ 收起</button>
      <h3 class="pc-ent-title">网络拓扑 · advanced_settings</h3>
      <span class="small muted">参数写入同步四实体运行文件与模板 · 重启后生效</span>
    </div>
    ${doneNote}${ntConsNote()}
    <div class="nt-cards">${cards}</div>
    ${pcDraftBarHtml(NT_CTX)}
    <div class="pc-apply-area"></div>
    ${pcNettopoBackupsHtml()}
  </div>`;
}

function pcNettopoBackupsHtml() {
  return `<details class="pc-backup" ontoggle="if(this.open)pcLoadCarrierBackups()">
    <summary><b>网络拓扑配置备份与恢复</b> <span class="small muted">与载波共用整批备份（写入同步同一批 8 文件，回滚须整批） · 每次写入自动备份 · 恢复后重启全部实体生效</span></summary>
    <div class="pc-batch-box mt"><div class="small muted">展开加载…</div></div></details>`;
}

function ntSetDraft(key, val) {
  if (!ntGuardCtx()) { pcRender(); return; }
  const d = ntParam(key);
  const fileV = d ? d.value : null;
  const norm = String(val).trim();
  if (norm === "" || norm === String(fileV)) delete pcState.draft[key];
  else pcState.draft[key] = norm;
  if (!ntDirtyCount()) pcState.draftCtx = null;
  pcRender();
}

function pcDraftBarHtml(ctx) {
  if (pcState.draftCtx !== ctx || !pcDirtyCount()) return "";
  const busy = pcDirtyCount();
  return `<div class="pc-draft-bar">
    <span><b>待应用修改 ${busy} 项</b> <span class="small muted">未应用前不影响实体</span></span>
    <span>
      <button class="ghost op-btn light" onclick="pcDiscard()">取消修改</button>
      <button class="op-btn" onclick="pcApply()">应用配置</button>
    </span>
  </div>`;
}

// ---------- 交互：草稿 / 切换（带上下文隔离） ----------
function pcGuardCtx(ctx) {
  // 若草稿属于其他表单 → 询问丢弃
  if (pcDirtyCount() > 0 && pcState.draftCtx && pcState.draftCtx !== ctx) {
    if (!confirm(`当前有 ${pcDirtyCount()} 项未保存的修改（属于 ${esc(pcEntName(pcEntOfCtx(pcState.draftCtx)))}），继续编辑将放弃这些修改。确认？`)) return false;
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null;
  }
  pcState.draftCtx = ctx;
  pcState.stage = null; pcState.vr = null; pcState.wr = null;
  return true;
}
function pcSetDraft(key, val, ctx) {
  if (!pcGuardCtx(ctx)) { pcRender(); return; }
  const fileV = pcFileVal(key);
  const norm = String(val).trim();
  if (norm === "" && fileV == null) delete pcState.draft[key];
  else if (norm === String(fileV)) delete pcState.draft[key];
  else pcState.draft[key] = val;
  if (!pcDirtyCount()) pcState.draftCtx = null;
  pcRender();
  if (ctx.startsWith("ch:")) pcRenderLive();
}
function pcSetRaEnum(key, val, ctx) {
  if (!pcGuardCtx(ctx)) { pcRender(); return; }
  const fileV = pcFileVal(key);
  if (val === fileV) delete pcState.draft[key];
  else pcState.draft[key] = val;
  pcRender();
}
function pcSetType(ctx, t, dir) {
  // 调用：onclick="pcSetType(ctxOf(dir), 类型名, dir)" → (ctx='ch:实体', t=类型, dir='uplink'|'downlink')
  // 修复历史参数错位：此前签名 (dir, t, ctxIgnore) 与调用不匹配，导致 key 拼成 'ch:xxx.attenuation_type'，
  // 读不到文件值、写不进草稿、重渲染后类型不变——"点击没反应"。
  if (!pcGuardCtx(ctx)) { pcRender(); return; }
  const fileT = pcFileVal(dir + ".attenuation_type");
  if (t === fileT) delete pcState.draft[dir + ".attenuation_type"];
  else pcState.draft[dir + ".attenuation_type"] = t;
  pcRender(); pcRenderLive();
}
function pcDiscard() {
  pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.wr = null; pcState.draftCtx = null; pcState.doneCtx = null;
  pcRender();
  if (pcState.chEnt || pcState.raEnt) pcRenderLive();
}
function pcDirtyCount() { return Object.keys(pcState.draft).length; }

// ---------- 应用流程（按草稿上下文收集；校验 → 差异 → 写入 → 回读，链路复用backend） ----------
function pcCollectChanges() {
  const ctx = pcState.draftCtx || "";
  const [group, d] = ctx.split(":");
  const by = pcByKey(d);
  const changes = {};
  const assign = {};  // acc 上下文：分组草稿（st.assign.N，走 topology 写入链路，随应用一并提交）
  if (group === "ch") {
    for (const dir of PC_LINKS) {
      const csKey = dir + ".clear_sky", tpKey = dir + ".attenuation_type";
      const curType = pcState.draft[tpKey] != null ? pcState.draft[tpKey] : (by[tpKey] || {}).value;
      const csVal = pcState.draft[csKey] != null ? pcState.draft[csKey] : (by[csKey] || {}).value;
      if (csVal != null && String(csVal).trim() !== "") changes[csKey] = String(csVal).trim();
      if (curType) changes[tpKey] = curType;
      for (const f of (P_MODELS[curType] || { fields: [] }).fields) {
        const key = dir + "." + f.k;
        const v = pcState.draft[key] != null ? pcState.draft[key] : (by[key] || {}).value;
        if (v != null && String(v).trim() !== "") changes[key] = String(v).trim();
      }
    }
  } else if (group === "ra" || group === "acc") {
    const kind = pcEnt(d).kind;
    if (kind === "gw") {
      const cur = pcState.draft["ra.saloha_algo"] != null ? pcState.draft["ra.saloha_algo"] : (by["ra.saloha_algo"] || {}).value;
      if (cur) changes["ra.saloha_algo"] = String(cur).trim();
    } else {
      // 接入模式开关（切换模式时随 draft 提交）
      for (const k of ["dama_enabled", "scpc_enabled", "scpc.carrier_duration"]) {
        const v = pcState.draft[k] != null ? pcState.draft[k] : (by[k] || {}).value;
        if (v != null && String(v).trim() !== "") changes[k] = String(v).trim();
      }
      // DAMA 参数（接入策略组：draft 优先，回退文件值；空则跳过——完整性由后端校验把关）
      for (const k of ["dama.cra", "dama.rbdc_enabled", "dama.rbdc_max"]) {
        const v = pcState.draft[k] != null ? pcState.draft[k] : (by[k] || {}).value;
        if (v != null && String(v).trim() !== "") changes[k] = String(v).trim();
      }
      // 提交全部 ra 字段（draft 优先，回退文件值；空则跳过——完整性由后端校验把关）
      for (const k of ["ra.enabled", "ra.timeout", "ra.replicas", "ra.max_packets", "ra.max_retry", "ra.backoff_algo", "ra.max_cw", "ra.backoff_multiple"]) {
        const v = pcState.draft[k] != null ? pcState.draft[k] : (by[k] || {}).value;
        if (v != null && String(v).trim() !== "") changes[k] = String(v).trim();
      }
      // backoff_algo 默认回退（未配置且未选择时给源码合法值以通过完整性；用户改动可覆盖）
      if (!changes["ra.backoff_algo"]) changes["ra.backoff_algo"] = "BEB";
      for (const k of Object.keys(pcState.draft)) {
        if (k.startsWith("st.assign.")) assign[k] = pcState.draft[k];
      }
    }
  } else if (group === "carrier") {
    for (const k of Object.keys(pcState.draft)) {
      if (k.startsWith("fwd.") || k.startsWith("ret.") || k === "st.default_group" || k.startsWith("st.assign.")) changes[k] = pcState.draft[k];
    }
    return { entity: "carrier", changes };
  } else if (group === "nettopo") {
    for (const k of Object.keys(pcState.draft)) {
      if (k.startsWith("nt.") || k.startsWith("st.assign.")) changes[k] = pcState.draft[k];
    }
    return { entity: "nettopo", changes };
  }
  return { entity: d, changes, assign };
}
async function pcApply() {
  const { entity, changes, assign } = pcCollectChanges();
  const hasMain = entity && Object.keys(changes).length > 0;
  const hasTopo = assign && Object.keys(assign).length > 0;
  if (!hasMain && !hasTopo) return;
  pcState.stage = "validating"; pcState.vr = null; pcRenderApplyArea();
  const ctx = pcState.draftCtx;
  let vrMain = null, vrTopo = null;
  if (hasTopo) {
    const { data } = await postJSON("/api/params/nettopo/validate", { entity: "nettopo", changes: assign });
    if (pcState.draftCtx !== ctx) return;
    vrTopo = data;
  }
  if (hasMain) {
    const url = entity === "carrier" ? "/api/params/carrier/validate" : entity === "nettopo" ? "/api/params/nettopo/validate" : "/api/params/validate";
    const { data } = await postJSON(url, { entity, changes });
    if (pcState.draftCtx !== ctx) return;
    vrMain = data;
  }
  // 合并双链路结果（都执行时汇总 errors/warnings/applied；单链路直接透传）
  let vr;
  if (vrMain && vrTopo) {
    vr = { ok: vrMain.ok && vrTopo.ok,
           errors: [...(vrTopo.errors || []).map(e => `[分组/拓扑] ${e}`), ...(vrMain.errors || []).map(e => `[接入参数] ${e}`)],
           warnings: [...(vrTopo.warnings || []).map(w => `[分组/拓扑] ${w}`), ...(vrMain.warnings || [])],
           applied: Object.assign({}, vrTopo.applied, vrMain.applied) };
  } else vr = vrMain || vrTopo;
  pcState.vr = vr; pcState.stage = "preview";
  pcRenderApplyArea();
}
function pcParamLabel(key) {
  if (key.startsWith("nt.")) {
    const d = ((pcState.nettopoInv || {}).params || {})[key];
    return d ? d.label : key;
  }
  if (key.startsWith("ra.")) return { "ra.saloha_algo": "接入算法", "ra.enabled": "随机接入开关", "ra.replicas": "每包副本数 (包)",
    "ra.max_packets": "每帧最大包数 (包)", "ra.timeout": "接入超时 (帧)", "ra.max_retry": "最大重传次数 (次)",
    "ra.backoff_algo": "退避方式", "ra.max_cw": "最大退避窗口 (帧)", "ra.backoff_multiple": "退避倍数 (倍)" }[key] || key;
  if (key === "dama_enabled") return "接入模式 · DAMA 开关";
  if (key === "scpc_enabled") return "接入模式 · SCPC 开关";
  { const m = key.match(/^fifo\.([^.]+)\.access_type$/);
    if (m) return `接入模式 · 队列 ${m[1]} 接入类型（随模式联动）`; }
  if (key === "scpc.carrier_duration") return "SCPC · 载波时长 (ms)";
  if (key.startsWith("dama.")) return { "dama.cra": "DAMA · 固定分配 CRA (kbit/s)", "dama.rbdc_enabled": "DAMA · RBDC 按需分配开关",
    "dama.rbdc_max": "DAMA · RBDC 请求上限 (kbit/s)" }[key] || key;
  if (key === "st.default_group") return "终端默认分组";
  const ma = key.match(/^st\.assign\.(\d+)$/);
  if (ma) return `终端 ST-${ma[1]} · 分组归属`;
  if (key.startsWith("fwd.") || key.startsWith("ret.")) {
    const parts = key.split(".");
    const lcn = parts[0] === "fwd" ? "前向" : "返向";
    if (parts.length === 2) return `${lcn} · 滚降系数 roll-off`;
    const fcn = { bandwidth: "带宽 (kHz)", group: "载波分组", wave_ids: "允许波形集 (MODCOD)" }[parts[2]] || parts[2];
    return `${lcn} · 载波 #${parts[1]} · ${fcn}`;
  }
  const dir = key.split(".")[0], tag = key.split(".")[1];
  const dirCn = PC_LINK_CN[dir] || dir;
  if (tag === "clear_sky") return `${dirCn} · 晴空条件 (dB)`;
  if (tag === "attenuation_type") return `${dirCn} · 衰落类型`;
  for (const t of Object.keys(P_MODELS)) for (const f of P_MODELS[t].fields)
    if (f.k === tag) return `${dirCn} · ${f.label}${f.u ? ` (${f.u})` : ""}`;
  return key;
}
function pcRenderApplyArea() {
  // 每个展开表单各有一个应用区（带 data-ctx）：仅草稿所属上下文渲染内容，其余清空
  $$(".pc-apply-area").forEach(el => {
    const ctxEl = el.closest(".pc-exp");
    const ctx = ctxEl ? ctxEl.dataset.ctx : null;
    const mine = pcState.stage && ctx && pcState.draftCtx === ctx;
    if (!mine) { el.innerHTML = ""; return; }
    if (pcState.stage === "validating" || pcState.stage === "writing") {
      el.innerHTML = `<div class="card mt"><div class="loading">${pcState.stage === "validating" ? "校验中…" : "写入中…"}</div></div>`;
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    if (pcState.stage === "preview" && pcState.vr) {
      const vr = pcState.vr;
      const entTitle = ctx === "carrier:topo" ? "四实体载波配置（同步写入运行文件与模板）" :
                       ctx === "nettopo:topo" ? "四实体网络拓扑参数（同步写入运行文件与模板）" : pcEntName(pcEntOfCtx(ctx));
      const changed = Object.entries(vr.applied || {}).filter(([k, v]) => v.old !== v.new);
      const rows = changed.map(([k, v]) => `<tr>
          <td>${esc(pcParamLabel(k))}</td><td class="muted">${esc(v.old == null ? "未配置" : v.old)}</td>
          <td><b>${esc(v.new == null ? "（空）" : v.new)}</b></td></tr>`).join("");
      const errs = (vr.errors || []).map(e => `<li class="pc-err">${esc(e)}</li>`).join("");
      const warns = (vr.warnings || []).map(w => `<li class="pc-warn">${esc(w)}</li>`).join("");
      el.innerHTML = `<div class="card mt pc-apply-card">
        <h3>应用配置 <span class="small muted">${esc(entTitle)} · 校验${vr.ok ? "通过" : "未通过"}</span></h3>
        ${changed.length ? `<table class="pc-diff"><thead><tr><th>参数</th><th>当前文件值</th><th>写入值</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="small muted">所有值与当前文件一致，无实际变更</div>`}
        ${errs ? `<ul class="pc-list pc-err-list">${errs}</ul>` : ""}
        ${warns ? `<ul class="pc-list pc-warn-list">${warns}</ul>` : ""}
        <div class="pc-apply-btns">
          <button class="ghost op-btn" onclick="pcDiscard()">取消修改</button>
          ${vr.ok && changed.length ? `<button class="op-btn" onclick="pcConfirmWrite()">确认写入</button>` : ""}
        </div>
      </div>`;
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    if (pcState.stage === "error" && pcState.wr) {
      const data = pcState.wr;
      el.innerHTML = `<div class="card mt"><h3>写入失败</h3>
        <ul class="pc-list pc-err-list">${(data.errors || [data.error]).map(e => `<li class="pc-err">${esc(String(e))}</li>`).join("")}</ul>
        <div class="small muted mt">${esc(data.note || "原文件未受影响（已自动备份）")}</div>
        <div class="pc-apply-btns mt"><button class="ghost op-btn" onclick="pcDiscard()">取消修改</button></div></div>`;
    }
  });
}
async function pcConfirmWrite() {
  pcState.stage = "writing"; pcRenderApplyArea();
  const { entity, changes, assign } = pcCollectChanges();
  const ctx = pcState.draftCtx;
  const hasMain = entity && Object.keys(changes).length > 0;
  const hasTopo = assign && Object.keys(assign).length > 0;
  // 先写分组/拓扑（四实体同步），再写接入参数（profile）；任一步失败即停并如实提示
  let wrTopo = null, wrMain = null;
  const url = entity === "carrier" ? "/api/params/carrier/write" : entity === "nettopo" ? "/api/params/nettopo/write" : "/api/params/write";
  if (hasTopo) {
    const { data } = await postJSON("/api/params/nettopo/write", { entity: "nettopo", changes: assign, confirm: true });
    if (pcState.draftCtx !== ctx) return;
    wrTopo = data;
    if (!data.ok) {
      pcState.wr = Object.assign({}, data, { errors: data.errors || [data.error] });
      pcState.stage = "error"; pcRenderApplyArea(); return;
    }
  }
  if (hasMain) {
    const { data } = await postJSON(url, { entity, changes, confirm: true });
    if (pcState.draftCtx !== ctx) return;
    wrMain = data;
    if (!data.ok) {
      // 分组已写入成功但接入参数失败：如实提示部分成功（两者均有自动备份可回滚）
      pcState.wr = Object.assign({}, data, { errors: data.errors || [data.error],
        note: (wrTopo ? "注意：分组/拓扑已写入成功，接入参数写入失败。两者均有自动备份，可通过参数恢复回滚，或重新应用接入参数。　" : "") + (data.note || "") });
      pcState.stage = "error"; pcRenderApplyArea(); return;
    }
  }
  // 合并完成结果（供完成提示/预览表使用）
  const parts = [];
  if (wrTopo) parts.push(wrTopo);
  if (wrMain) parts.push(wrMain);
  pcState.wr = { ok: parts.every(x => x.ok),
                 committed: parts.some(x => x.committed !== false),
                 committed_changes: Object.assign({}, ...parts.map(x => x.committed_changes || {})),
                 applied: Object.assign({}, ...parts.map(x => x.applied || {})),
                 warnings: [].concat(...parts.map(x => x.warnings || [])),
                 backup: (wrTopo && wrTopo.backup) || (wrMain && wrMain.backup),
                 hasTopoWrite: !!wrTopo };
  pcState.draft = {}; pcState.stage = "done"; pcState.vr = null; pcState.draftCtx = null; pcState.doneCtx = ctx;
  pcState.inv = await getJSON("/api/params/inventory"); // 重新读取实际配置
  if (wrTopo) pcState.nettopoInv = await getJSON("/api/params/nettopo"); // 分组变更后同步刷新
  if (entity === "carrier") pcState.carrierInv = await getJSON("/api/params/carrier");
  if (entity === "nettopo") pcState.nettopoInv = await getJSON("/api/params/nettopo");
  pcRender(); pcRenderLive(); pcLoadBackups();
}

// ---------- 实测 C/N（仅信道环境分组） ----------
async function pcLoadProbes() {
  const sel = pcState.chEnt; if (!sel) return;
  const pe = P_PROBE_ENT[sel] || sel;
  const want = new Set([pe]);
  if (sel === "gw") { want.add("st1"); want.add("st2"); }
  if (sel && sel.startsWith("st")) want.add("gw6");
  await Promise.all([...want].map(async e => {
    try {
      const d = await getJSON(`/api/probe_live?entity=${e}&minutes=3`);
      const s = d.series || [];
      pcState.probes[e] = s.length ? s[s.length - 1] : null;
    } catch (err) { pcState.probes[e] = null; }
  }));
  pcRenderLive();
}
function pcRenderLive() {
  if (!pcState.chEnt) return;
  const strip = $("#pc-live");
  const kind = pcEnt(pcState.chEnt).kind;
  const own = pcState.probes[P_PROBE_ENT[pcState.chEnt] || pcState.chEnt];
  const fxv = v => v == null ? "—" : Number(v).toFixed(2);
  if (own && own.ts) {
    const s1 = pcState.probes["st1"], s2 = pcState.probes["st2"], g = pcState.probes["gw6"];
    let fwdCn, retCn;
    if (kind === "gw") {
      fwdCn = (s1 || s2) ? `ST-1 ${s1 && s1.total_cn_db != null ? fxv(s1.total_cn_db) : "—"} / ST-2 ${s2 && s2.total_cn_db != null ? fxv(s2.total_cn_db) : "—"} dB` : "暂无数据";
      retCn = own.total_cn_db != null ? `${fxv(own.total_cn_db)} dB` : "暂无数据";
    } else {
      fwdCn = own.total_cn_db != null ? `${fxv(own.total_cn_db)} dB` : "暂无数据";
      retCn = g && g.total_cn_db != null ? `${fxv(g.total_cn_db)} dB` : "暂无数据";
    }
    if (strip) strip.innerHTML = `
      <span><b>实测链路 C/N</b>（只读 · 探针 ${esc(own.ts)}）</span>
      <span>前向链路：${fwdCn}<span class="xsmall muted">（ST 接收视角）</span></span>
      <span>返向链路：${retCn}<span class="xsmall muted">（GW 接收视角）</span></span>
      <span>上行段衰减 ${fxv(own.uplink_attenuation_db)} dB · 下行段衰减 ${fxv(own.downlink_attenuation_db)} dB</span>
      <span class="xsmall muted">C/N 为运行测量结果，受本页配置（晴空条件 / 衰落模型）影响，重启实体后按新配置运行</span>`;
  } else if (strip) {
    strip.innerHTML = `<span><b>实测链路 C/N</b>：暂无数据（最近 3 分钟内无探针样本，不虚构数值）</span>`;
  }
  for (const dir of PC_LINKS) {
    const el = $("#pc-live-" + dir); if (!el) continue;
    const akey = dir + "_attenuation_db";
    const av = own && own[akey] != null ? `${fxv(own[akey])} dB` : "暂无数据";
    el.innerHTML = `实测段衰减 ${av}`;
  }
}

// ---------- 备份与恢复 ----------
async function pcLoadBackups() {
  const d = pcEntOfCtx(pcState.draftCtx) || pcState.chEnt || pcState.raEnt;
  if (!d) { pcState.backups = null; gc(null); return; }
  try { const b = await getJSON(`/api/params/backups?entity=${d}`); pcState.backups = { ent: d, list: b.backups || [] }; }
  catch (e) { pcState.backups = null; }
  pcRenderBackups();
  function gc(x) { return x; }
}
function pcRenderBackups() {
  const box = $("#pc-backup-box"); if (!box) return;
  if (!pcState.backups) { box.innerHTML = `<div class="small muted">展开加载…</div>`; return; }
  const bs = pcState.backups.list || [];
  const ed = pcState.backups.ent;
  const rows = bs.slice(0, 8).map(b => `<tr>
      <td class="xsmall">${esc(b.time || b.file)}</td>
      <td class="xsmall muted">${esc(b.reason || "")}</td>
      <td><button class="ghost op-btn" onclick="pcBackupDiff('${ed}','${esc(b.file)}')">对比</button>
          <button class="op-btn" onclick="pcRestoreBackup('${ed}','${esc(b.file)}')">恢复</button></td></tr>`).join("");
  box.innerHTML = `${rows ? `<table class="pc-diff"><thead><tr><th>备份时间</th><th>原因</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="small muted">暂无备份</div>'}`;
}
function pcBackupsHtml(ctx) {
  const d = ctx.split(":")[1];
  return `<details class="pc-backup" ontoggle="if(this.open)pcLoadBackupsOf('${d}')">
    <summary><b>备份与恢复</b> <span class="small muted">每次写入自动备份 · 恢复前自动再备份 · 恢复后重启实体生效</span></summary>
    <div id="pc-backup-box" class="mt"><div class="small muted">展开加载…</div></div></details>`;
}
async function pcLoadBackupsOf(d) {
  try { const b = await getJSON(`/api/params/backups?entity=${d}`); pcState.backups = { ent: d, list: b.backups || [] }; }
  catch (e) { pcState.backups = { ent: d, list: [] }; }
  pcRenderBackups();
}
async function pcBackupDiff(d, fn) {
  const dd = await getJSON(`/api/params/diff?entity=${d}&file=${encodeURIComponent(fn)}`);
  $("#modal-title").textContent = `备份对比 · ${fn}`;
  $("#modal-body").textContent = dd.ok ? (dd.diff || "（与当前文件无差异）") : (dd.errors || ["无差异或参数不合法"]).join("\n");
  $("#modal-mask").classList.remove("hidden");
}
async function pcRestoreBackup(d, fn) {
  if (!confirm(`将用备份 ${fn} 覆盖 ${d}/profile.xml（当前文件会先自动备份）。运行中实体不受影响，重启后按备份参数生效。确认恢复？`)) return;
  const { data } = await postJSON("/api/params/restore", { entity: d, file: fn, confirm: true });
  if (data.ok) {
    pcState.draft = {}; pcState.stage = null; pcState.vr = null; pcState.draftCtx = null;
    pcState.inv = await getJSON("/api/params/inventory");
    pcRender(); pcRenderLive();
  } else alert("恢复失败：" + (data.errors || [data.error]).join("；"));
}
// ---------- 运行监控（指标审计依据 docs/metrics-audit.md；数值不做伪造，缺失显示空态） ----------
let mState = { scope: "overview", range: "15", task: null, scopes: [], live: null, data: null, modcod: {},
                auto: false, autoSec: 5, autoTimer: null, reqSeq: 0, queueMode: "capacity", schedDetail: false, busy: false,
                advOpen: false, open_link: false, open_sched: false, open_queue: false, open_loss: false, open_resource: false, open_adv: false,
                reconScope: null, reconCharts: [],
                winStart: null, winEnd: null, preRange: null, expOpen: false,
                exp: { ents: null, dirs: { fwd: 1, ret: 1, both: 1, "-": 1 }, groups: { kpi: 1, fwd: 1, ret: 1, link: 1, modcod: 1, service: 1 } },
                legendKey: "", legendSel: {}, _monMain: [] };
let _filterKey = "";  // 监控工具栏结构指纹：相同则跳过重建，避免自动刷新打断用户操作
let _modsKey = "";     // 折叠区结构指纹：相同且 preserve 时完全不动 DOM（保展开内容/图例/滚动位置）

const M_RANGE = [["5", "最近 5 分钟"], ["15", "最近 15 分钟"], ["60", "最近 1 小时"], ["360", "最近 6 小时"], ["1440", "最近 24 小时"], ["time", "自定义时间范围…"], ["task", "当前测试任务"]];
const M_RANGE_LABEL = Object.fromEntries(M_RANGE);
const M_TZ_LABEL = (() => { const h = -new Date().getTimezoneOffset() / 60; return `UTC${h >= 0 ? "+" : ""}${h}`; })();
const monTsToInput = ts => (ts || "").replace(" ", "T");   // "YYYY-MM-DD HH:MM:SS" → datetime-local 值
const monInputToTs = v => { const [d, t] = String(v).split("T"); return `${d} ${t}`; };
const M_KBPS_MBPS = v => v == null ? null : +(v / 1000).toFixed(4); // Mbps = Kbit/s ÷ 1000（十进制）

async function viewMonitor() {
  document.title = "运行监控 · OpenSAND 卫星通信仿真控制台";
  main.innerHTML = `
  <h2 class="page-title">运行监控</h2>
  <div id="mon-filters" class="filters mon-toolbar"></div>
  <div id="mon-export"></div>
  <div id="mon-kpi"></div>
  <div id="mon-charts"></div>
  <div id="mon-dama"></div>
  <div id="mon-mods"></div>`;
  mState.busy = false;
  await loadMonitorScopes();
  await loadMonitorData();
}
const liveRgMode = () => mState.range !== "task" && mState.range !== "time";

async function loadMonitorScopes() {
  try {
    const d = await getJSON("/api/monitor/entities");
    mState.scopes = d.scopes; mState.live = d.live;
  } catch (e) { mState.scopes = [{ id: "overview", label: "平台总览" }]; }
  if (!mState.scopes.find(s => s.id === mState.scope)) mState.scope = "overview";
  renderMonFilters();
}

function renderMonFilters() {
  const box = $("#mon-filters");
  if (!box) return;
  const tasks = mState.tasks || [];
  // 结构指纹：各项控件的取值与可见性组成 key，未变化则跳过重建。
  // 自动刷新（5s 级）下频繁重建 DOM 会打断用户操作（如下拉展开/选择瞬间），且 mon-live 状态由 renderMonStatus 独立更新。
  const key = [mState.range, mState.scope, mState.task || "", mState.autoOK ? 1 : 0, mState.auto ? mState.autoSec : 0,
    mState.winStart || "", mState.winEnd || "", mState.expOpen ? 1 : 0,
    (mState.scopes || []).map(s => s.id + (s.running === false ? "!" : "")).join(","),
    tasks.map(t => t.task_id).join(",")].join("|");
  if (key === _filterKey && $("#m-scope")) return;
  _filterKey = key;
  const liveRg = mState.range !== "task" && mState.range !== "time";
  box.innerHTML = `
    <span id="mon-live" class="mon-live small">检测中…</span>
    <select id="m-scope">${mState.scopes.map(s =>
      `<option value="${s.id}" ${s.id === mState.scope ? "selected" : ""}>${esc(s.label)}${s.running === false ? "（未运行）" : ""}</option>`).join("")}</select>
    <select id="m-range">${M_RANGE.map(([v, l]) => `<option value="${v}" ${v === mState.range ? "selected" : ""}>${l}</option>`).join("")}</select>
    ${mState.range === "time" ? `
      <span class="small muted">起（${M_TZ_LABEL}）</span><input type="datetime-local" step="1" id="m-start" value="${esc(monTsToInput(mState.winStart))}">
      <span class="small muted">止</span><input type="datetime-local" step="1" id="m-end" value="${esc(monTsToInput(mState.winEnd))}">
      <button onclick="monApplyTime()">应用</button>
      <span id="m-time-err" class="small trend-bad"></span>` : ""}
    ${mState.range === "task" ? `<select id="m-task">${tasks.map(t =>
      `<option value="${t.task_id}" ${t.task_id === mState.task ? "selected" : ""}>${t.task_id} ${KIND[t.test_kind] || ""} ${t.src_entity}→${t.dst_entity} ${fmtTs(t.t_start)}</option>`).join("") || "<option value=''>（无任务）</option>"}</select>` : ""}
    <button onclick="loadMonitorData()">刷新</button>
    ${liveRg && mState.autoOK ? `<select id="m-auto" class="small" onchange="setMonitorAutoSec(this.value)">
      <option value="0" ${!mState.auto ? "selected" : ""}>手动刷新</option>
      <option value="5" ${mState.auto && mState.autoSec === 5 ? "selected" : ""}>自动 5s</option>
      <option value="10" ${mState.auto && mState.autoSec === 10 ? "selected" : ""}>自动 10s</option>
      <option value="30" ${mState.auto && mState.autoSec === 30 ? "selected" : ""}>自动 30s</option>
    </select>` : ""}
    <button onclick="monToggleExport()">导出</button>
    <span style="flex:1"></span>
    <details class="mon-src"><summary class="small muted">数据详情</summary>
      <div id="mon-src-body" class="xsmall muted" style="line-height:1.8"></div>
    </details>`;
  const sc = $("#m-scope"); if (sc) sc.onchange = e => { mState.scope = e.target.value; loadMonitorData(); };
  const rg = $("#m-range"); if (rg) rg.onchange = e => {
    mState.range = e.target.value; mState.auto = false; setMonitorAutoSec(0);
    if (e.target.value === "task") {
      (mState.tasks ? Promise.resolve() : loadMonitorTasks()).then(() => { renderMonFilters(); loadMonitorData(); });
    } else if (e.target.value === "time") {
      // 首次进入自定义模式：预填默认窗口（最近 15 分钟），不动已有拖选窗口
      if (!mState.winStart || !mState.winEnd) {
        const e2 = new Date(Date.now() - 60000).toISOString().slice(0, 19);
        mState.winStart = monInputToTs(e2); mState.winEnd = monInputToTs(new Date().toISOString().slice(0, 19));
      }
      renderMonFilters();
    } else { mState.winStart = mState.winEnd = null; mState.preRange = null; renderMonFilters(); loadMonitorData(); }
  };
  const tk = $("#m-task"); if (tk) tk.onchange = e => { mState.task = e.target.value; loadMonitorData(); };
  // datetime-local：innerHTML 属性注入会被浏览器截去秒，改为 property 赋值保秒（step=1）
  const si = $("#m-start"), ei = $("#m-end");
  if (si) si.value = monTsToInput(mState.winStart || "");
  if (ei) ei.value = monTsToInput(mState.winEnd || "");
}

// 自定义时间范围校验 + 应用（历史窗口查询，不自动刷新）
function monApplyTime() {
  const s = $("#m-start"), e = $("#m-end"), err = $("#m-time-err");
  if (!s || !e) return;
  // 兼容分钟精度输入（秒缺省为 00）
  const norm = v => { const m = String(v).match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/); return m ? m[1] + (m[2] || ":00") : null; };
  const v1 = norm(s.value), v2 = norm(e.value);
  const bad = msg => { if (err) err.textContent = msg; };
  if (!v1 || !v2) return bad("需精确到秒（格式 2026-10-21 10:00:00）");
  const t1 = Date.parse(v1), t2 = Date.parse(v2);
  if (!(t1 < t2)) return bad("开始时间需早于结束时间");
  if (t2 - t1 > 24 * 3600 * 1000) return bad("查询窗口最大 24 小时，请分段查询或使用导出");
  if (err) err.textContent = "";
  mState.winStart = monInputToTs(v1); mState.winEnd = monInputToTs(v2);
  mState.preRange = null; mState.auto = false; setMonitorAutoSec(0);
  loadMonitorData();
}

// 恢复拖选前的时间范围（退出自定义窗口）
function monRestoreRange() {
  mState.range = mState.preRange && mState.preRange !== "time" ? mState.preRange : "15";
  mState.preRange = null; mState.winStart = mState.winEnd = null;
  renderMonFilters(); loadMonitorData();
}

async function loadMonitorTasks() {
  try {
    let ts = (await getJSON("/api/tasks?limit=50")).tasks;
    if (!ts || !ts.length) ts = [];
    mState.tasks = ts;
  } catch (e) { mState.tasks = []; }
  if (mState.tasks.length && !mState.task) mState.task = mState.tasks[0].task_id;
}

function setMonitorAutoSec(sec) {
  sec = +sec || 0;
  if (sec > 0) mState.autoSec = sec;
  mState.auto = sec > 0;
  if (mState.autoTimer) { clearInterval(mState.autoTimer); mState.autoTimer = null; }
  if (mState.auto) mState.autoTimer = setInterval(() => { if (!mState.busy) loadMonitorData(); }, mState.autoSec * 1000);
}
function setMonitorAuto(on) { setMonitorAutoSec(on ? (mState.autoSec || 5) : 0); }  // 兼容旧入口

function monQuery(groups) {
  if (mState.range === "task") return `/api/monitor/data?scope=${mState.scope}&task=${encodeURIComponent(mState.task || "")}&groups=${groups}`;
  if (mState.range === "time") return `/api/monitor/data?scope=${mState.scope}&start=${encodeURIComponent(mState.winStart || "")}&end=${encodeURIComponent(mState.winEnd || "")}&groups=${groups}`;
  return `/api/monitor/data?scope=${mState.scope}&range=${mState.range}&groups=${groups}`;
}

async function loadMonitorData() {
  const seq = ++mState.reqSeq;  // 竞态防护：每次请求自增序号；用户切换 scope/任务后，旧响应若后到则丢弃，
  // 否则旧 overview 响应会覆盖新 scope 数据，导致已选单实体视图又冒出其他实体曲线。
  const st = $("#mon-live"); if (st) st.innerHTML = "加载中…";
  mState.busy = true;
  try {
    const d = await getJSON(monQuery("kpi,fwd,ret,link,modcod,ref"));
    if (seq !== mState.reqSeq) return;  // 过期响应：已被更新的请求取代，不渲染
    mState.data = d; mState.modcod = d.modcod_table || {};
    // 自动刷新可用性：仅实时相对窗口（最近 N 分钟）。历史查询（task / 自定义窗口）绝不自动覆盖，
    // 需手动点刷新重新查询——查询与刷新分离。
    mState.autoOK = liveRgMode() && Object.values(d.entities).some(e => e.available && e.last_ts
      && (Date.now() - new Date(e.last_ts.replace(" ", "T"))) < 30000);
    renderMonFilters();
    monRenderExport();
    renderMonStatus();
    renderMonKpi();
    renderMonCharts();
    renderMonDama();
    renderMonMods(true); // preserve：同条件自动刷新不动折叠区 DOM（保住展开内容/图表状态）；条件变化时内部自行重建
  } catch (e) {
    const box = $("#mon-live"); if (box) box.innerHTML = `<span class="trend-bad">加载失败：${esc(e.message)}</span>`;
  }
  mState.busy = false;
}

function renderMonStatus() {
  const el = $("#mon-live"); if (!el) return;
  const d = mState.data;
  const q = d.query || {};
  const hist = mState.range === "task" || (q.mode === "task");
  const winMode = mState.range === "time" || q.mode === "window";
  const anyLive = liveRgMode() && Object.values(d.entities).some(e => e.available && e.last_ts
    && (Date.now() - new Date(e.last_ts.replace(" ", "T"))) < 30000);
  const badge = hist ? `<span class="mon-live-badge off"><span class="dot gy"></span>历史查询</span>`
    : winMode ? `<span class="mon-live-badge off"><span class="dot gy"></span>历史窗口</span>`
    : anyLive ? `<span class="mon-live-badge on"><span class="dot g"></span>LIVE</span>`
    : `<span class="mon-live-badge off"><span class="dot gy"></span>离线</span>`;
  // 查询范围 + 点数 + 最后更新（time/task 模式为历史快照，不随自动刷新变化）
  let spanText;
  if (hist) spanText = `任务快照 ${esc(d.task || "")}`;
  else if (winMode && q.start && q.end) spanText = `${esc(q.start)} ~ ${esc(q.end)}`;
  else if (q.start && q.end) spanText = `最近 ${M_RANGE_LABEL[mState.range] || ""}（${fmtTs(q.start)} ~ ${fmtTs(q.end)}）`;
  else if (mState.range === "time") spanText = `${esc(mState.winStart || "—")} ~ ${esc(mState.winEnd || "—")}`;
  else spanText = M_RANGE_LABEL[mState.range] || "";
  const restore = (winMode && mState.preRange)
    ? ` <button class="ghost op-btn light" style="padding:1px 8px" onclick="monRestoreRange()">✕ 恢复${esc(M_RANGE_LABEL[mState.preRange] || "完整范围")}</button>` : "";
  const noData = q.no_data ? ` <span class="trend-bad small">窗口内无采样记录（不虚构数据）</span>` : "";
  el.innerHTML = `${badge}<span class="mon-last">范围：${spanText} · ${q.samples != null ? q.samples : "—"} 原始行 · 更新 ${esc(d.generated || "—")}${restore}${noData}</span>`;
  const body = $("#mon-src-body");
  if (!body) return;
  const src = d.task ? `数据来源：任务 ${esc(d.task)} 的采集快照（csv_window）` : "数据来源：运行中实体探针 CSV（live）";
  const unit = "主图单位 Mbps = Kbit/s ÷ 1000（十进制），缺失不填充";
  const ents = Object.entries(d.entities).map(([ent, e]) => {
    const nm = { gw6: "GW-6", st1: "ST-1", st2: "ST-2" }[ent] || ent;
    const lv = (mState.live && mState.live[ent]) || {};
    if (!e.available) return `<span class="trend-bad">${nm}：${esc(e.reason || "无数据")}</span>`;
    return `${nm}：最新样本 ${esc(e.last_ts)}（${e.rows} 行原始数据${lv.live ? "" : "，写入停滞"}）`;
  }).join("<br>");
  body.innerHTML = `${src}<br>${unit}<br>${ents}`;
}

const fmtK = v => v == null ? "—" : `${M_KBPS_MBPS(v)} Mbps`;
// ---- 图表拖选：toolbox 框选/滚轮缩放 → 换算为时间窗口 → 全页重新查询（KPI/四图/折叠区同步）----
function monBrushToolbox() {
  return { right: 10, top: 0, itemSize: 13,
    feature: { dataZoom: { title: { zoom: "框选时间范围（全页联动，可恢复）", back: "取消选区" } } } };
}
let _brushTimer = null;
function bindMonBrush(chart) {
  if (!chart) return;
  chart.on("datazoom", () => {
    // toolbox 框选 / inside 滚轮均会更新 dataZoom[0] 的 start/end 百分比（未缩放时为 undefined）
    const dz = (chart.getOption().dataZoom || [])[0] || {};
    monBrushApply(dz.start == null ? 0 : dz.start, dz.end == null ? 100 : dz.end);
  });
}
function monBrushApply(sPct, ePct) {
  clearTimeout(_brushTimer);
  _brushTimer = setTimeout(() => {
    const raw = mState._masterRaw || [];
    if (!raw.length) return;
    const full = sPct <= 0.01 && ePct >= 99.99;
    if (full) {
      // 选区恢复到全范围：若是拖选产生的自定义窗口 → 回到拖选前的范围
      if (mState.range === "time" && mState.preRange) monRestoreRange();
      return;
    }
    const i0 = Math.min(raw.length - 1, Math.max(0, Math.round((raw.length - 1) * sPct / 100)));
    const i1 = Math.min(raw.length - 1, Math.max(0, Math.round((raw.length - 1) * ePct / 100)));
    if (i1 - i0 < 1) return;
    if (mState.range !== "time") mState.preRange = mState.range;  // 记住拖选前的时间范围（可一键恢复）
    mState.range = "time";
    mState.winStart = raw[i0]; mState.winEnd = raw[i1];
    mState.auto = false; setMonitorAutoSec(0);   // 历史窗口查询，停止自动刷新
    loadMonitorData();
  }, 400);
}

// ---- 数据导出面板（CSV 长表 / 图表 PNG；按实体 × 方向 × 指标组筛选，缺测不填充）----
const M_EXP_DIRS = [["fwd", "前向"], ["ret", "返向"], ["both", "双向"], ["-", "其他"]];
const M_EXP_GRPS = [["kpi", "核心 KPI"], ["fwd", "前向吞吐"], ["ret", "返向吞吐"], ["link", "链路质量"],
  ["queue", "队列与 QoS"], ["loss", "丢弃与异常"], ["resource", "资源调度"], ["modcod", "MODCOD"],
  ["perf", "帧间隔"], ["ra", "随机接入"], ["service", "业务交付对账"], ["ref", "参考"]];
function monToggleExport() {
  mState.expOpen = !mState.expOpen;
  mState.exp.ents = null;  // 每次打开按当前 scope 重置实体勾选
  monRenderExport();
}
function monExpChk(type, k, on) {
  mState.exp[type][k] = on ? 1 : 0;
  monRenderExport();
}
function monExpSelAll(type, on) {
  const src = type === "dirs" ? M_EXP_DIRS : (type === "groups" ? M_EXP_GRPS : null);
  if (type === "ents") Object.keys(mState.exp.ents).forEach(k => mState.exp.ents[k] = on ? 1 : 0);
  else if (src) src.forEach(([k]) => mState.exp[type][k] = on ? 1 : 0);
  monRenderExport();
}
function monRenderExport() {
  const el = $("#mon-export"); if (!el) return;
  if (!mState.expOpen) { el.innerHTML = ""; return; }
  const entOpts = mState.scope === "overview" ? [["gw6", "GW-6"], ...monStKeys().map(k => [k, monStName(k)])] : [[mState.scope, mState.scope.toUpperCase()]];
  if (!mState.exp.ents) mState.exp.ents = Object.fromEntries(entOpts.map(([k]) => [k, 1]));
  const chk = (type, k, label) => `<label class="small" style="margin-right:10px"><input type="checkbox" ${mState.exp[type][k] ? "checked" : ""} onchange="monExpChk('${type}','${k}',this.checked)"> ${label}</label>`;
  const span = mState.range === "task" ? `任务 ${esc(mState.task || "")}（采集快照）`
    : mState.range === "time" ? `${esc(mState.winStart || "—")} ~ ${esc(mState.winEnd || "—")}`
    : (M_RANGE_LABEL[mState.range] || "");
  const entChkN = Object.values(mState.exp.ents).filter(Boolean).length;
  const dirChkN = M_EXP_DIRS.filter(([k]) => mState.exp.dirs[k]).length;
  const grpChkN = M_EXP_GRPS.filter(([k]) => mState.exp.groups[k]).length;
  el.innerHTML = `
  <div class="card" style="margin:6px 0 10px">
    <h3 style="margin-bottom:6px">导出数据 <span class="small muted">当前范围：${span} · ${M_TZ_LABEL} · 仅实际采样，缺测不填充</span></h3>
    <div style="margin:4px 0"><b class="small">实体：</b>${entOpts.map(([k, l]) => chk("ents", k, l)).join("")}
      ${entOpts.length > 1 ? `<button class="ghost op-btn light" style="padding:0 8px" onclick="monExpSelAll('ents',true)">全选</button>` : ""}</div>
    <div style="margin:4px 0"><b class="small">方向：</b>${M_EXP_DIRS.map(([k, l]) => chk("dirs", k, l)).join("")}
      <button class="ghost op-btn light" style="padding:0 8px" onclick="monExpSelAll('dirs',true)">全选</button></div>
    <div style="margin:4px 0"><b class="small">指标组：</b>${M_EXP_GRPS.map(([k, l]) => chk("groups", k, l)).join("")}
      <button class="ghost op-btn light" style="padding:0 8px" onclick="monExpSelAll('groups',true)">全选</button>
      <button class="ghost op-btn light" style="padding:0 8px" onclick="monExpSelAll('groups',false)">清空</button></div>
    <div style="margin-top:8px">
      <button class="op-btn" onclick="monDoExportCsv()">生成 CSV${entChkN && dirChkN && grpChkN ? "" : "（筛选未选全）"}</button>
      <button class="ghost op-btn" onclick="monDoExportPng()">导出四图 PNG</button>
      <button class="ghost op-btn light" onclick="monToggleExport()">收起</button>
      <span class="xsmall muted">CSV 为长表（时间戳/实体/方向/指标/数值/单位/来源），单次上限 50 万行；PNG 为当前时间趋势图。</span>
    </div>
  </div>`;
}
function monDoExportCsv() {
  const ents = Object.keys(mState.exp.ents || {}).filter(k => mState.exp.ents[k]);
  const dirs = M_EXP_DIRS.map(([k]) => k).filter(k => mState.exp.dirs[k]);
  const grps = M_EXP_GRPS.map(([k]) => k).filter(k => mState.exp.groups[k]);
  if (!ents.length || !dirs.length || !grps.length) { alert("实体、方向、指标组至少各选一项"); return; }
  if (mState.range === "time" && (!mState.winStart || !mState.winEnd)) { alert("请先设置有效的时间范围"); return; }
  const q = new URLSearchParams();
  q.set("scope", mState.scope);
  if (mState.range === "task") q.set("task", mState.task || "");
  else if (mState.range === "time") { q.set("start", mState.winStart); q.set("end", mState.winEnd); }
  else q.set("range", mState.range);
  q.set("ents", ents.join(",")); q.set("dirs", dirs.join(",")); q.set("groups", grps.join(","));
  window.open("/api/monitor/export?" + q.toString(), "_blank");
}
function monDoExportPng() {
  [["c-m-fwd", "前向速率"], ["c-m-ret", "返向速率"], ["c-m-cn", "链路C-N"], ["c-m-att", "MODCOD"]].forEach(([id, name]) => {
    const el = document.getElementById(id);
    const inst = el && echarts.getInstanceByDom(el);
    if (!inst) return;
    const a = document.createElement("a");
    a.href = inst.getDataURL({ pixelRatio: 2, backgroundColor: "#fff" });
    a.download = `monitor_${name}_${(mState.data && mState.data.generated || "").replace(/[-: ]/g, "")}.png`;
    a.click();
  });
}


// fix 2026-10-21 业务交付整改：删除旧 calcDeliver 差值推算（evc 双向 − before_sched 注入）。
// 根因：evc(Ethernet 模块) 与注入(DVB 模块) 采样窗口错位，流量上升沿差值出毛刺
//（实测返向任务 ST 误报 1.36Mbps、前向任务 GW 误报 10.3Mbps），负噪声截 0 治不了上升沿。
// 主 KPI 改用引擎真实交付边界探针 lan_service_bytes.rx_delivered（TAP write() 成功字节累计，
// BlockLanAdaptation.cpp UpwardChannel::writePacket），差分衍生列 .rate 由后端生成
//（8×ΔB/Δt_actual，回退/缺失窗置空）。物理层载波接收（l2_from_sat）不再用于业务展示（仅登记导出）。
// 窄屏 x 轴标签降旋转密度，避免时间戳重叠
const monXLabel = () => window.innerWidth < 1000
  ? { fontSize: 10, rotate: 12, hideOverlap: true }
  : { fontSize: 10, rotate: 40, hideOverlap: true };

function kpiCard(title, sub, valHtml, tip) {
  return `<div class="card kpi"><h3>${title}${tip ? `<span title="${esc(tip)}"> ⓘ</span>` : ""}</h3>
    <div class="num">${valHtml}</div><div class="cite">${sub || ""}</div></div>`;
}

function renderMonKpi() {
  const el = $("#mon-kpi"); if (!el) return;
  const k = (mState.data && mState.data.kpi) || {};
  const entName = { gw6: "GW-6", st1: "ST-1", st2: "ST-2" };
  monEntExtend(null, entName);  // fix 2026-11-11：动态终端名补齐（st3+），KPI 卡行名不缺省
  const fmtV = v => v == null ? "—" : `${M_KBPS_MBPS(v)}<small> Mbps</small>`;
  // 终端 KPI：直接从窗口序列取「峰值为主 + 均值小字」（与网关侧卡一致）。
  // 原因：live 模式后端 last_of 取窗口末值，业务结束后恒为 0，掩盖窗口内真实流量（实测窗口内有 10.5Mbps 峰值却显示 0）；
  // 统一为峰值展示后与网关两张卡、图表口径一致。
  const twoStPeak = (sts, short) => sts.map(st => {
    const s = serOf(st, short);
    if (!s || !s.v.length) return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val muted small">暂无数据</span></div>`;
    const vs = s.v.filter(v => v != null);
    if (!vs.length) return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val muted small">暂无数据</span></div>`;
    const peak = Math.max(...vs), mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val">${fmtV(peak)}</span><span class="th-max muted">均值 ${fmtV(mean)}</span></div>`;
  }).join("");
  // 序列版（接受预构造序列；fix 2026-10-21 后行口径均为真实探针/后端衍生列，无前端差值计算）
  const seqStat = s => {
    if (!s || !s.v.length) return '<span class="muted small">暂无数据</span>';
    const vs = s.v.filter(v => v != null);
    if (!vs.length) return '<span class="muted small">暂无数据</span>';
    const peak = Math.max(...vs);
    const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    return `${fmtV(peak)} <span class="th-max muted">均值 ${fmtV(mean)}</span>`;
  };
  const twoStSeqPeak = (sts, seqFn) => sts.map(st => {
    const s = seqFn(st);
    if (!s || !s.v.length) return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val muted small">暂无数据</span></div>`;
    const vs = s.v.filter(v => v != null);
    if (!vs.length) return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val muted small">暂无数据</span></div>`;
    const peak = Math.max(...vs), mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    return `<div class="th-row"><span class="th-ent">${entName[st]}</span><span class="th-val">${fmtV(peak)}</span><span class="th-max muted">均值 ${fmtV(mean)}</span></div>`;
  }).join("");
  // GW 侧 KPI：DVB 发送列 l2_to_sat_after_sched.total 为调度级稀疏采样（约2.7%秒级行非零，峰值与测试流量一致），
  // 取窗口峰值为主 + 均值小字（与 EVC 卡一致）；GW DVB 层 l2_from_sat 列长期为空不可用，
  // fix 2026-10-21 起返向接收改用真实交付边界探针 lan_service_bytes.rx_delivered（TAP write 成功差分）。
  const gwSeriesStat = (short) => seqStat(serOf("gw6", short));
  const gwRecvCalc = () => seqStat(serOf("gw6", "lan_service_bytes.rx_delivered.rate"));  // GW 返向接收 = 真实交付边界差分速率（TAP write 成功，fix 2026-10-21 整改）
  const gwSendDvb = () => gwSeriesStat("standard.throughputs.l2_to_sat_after_sched.total");
  const kpi = [
    kpiCard("在线终端",
      `动态注册（LOGON）：${k.st_number == null ? "—" : k.st_number} 个`,
      k.st_online == null ? '<span class="muted small">暂无数据</span>' : `${k.st_online}<small> 个</small>`,
      "主值 = 平台实体运行状态中的终端数（ST 进程 + 命名空间真实在线，实时核查）；副行 = 引擎探针 spot_6.gw.global.st_number（DamaCtrl.cpp:348 仅在动态 LOGON 事件时 +1，静态配置仿真终端不走 LOGON 故恒 0，属探针口径预期而非异常）"),
    kpiCard("网关前向发送", "",
      gwSendDvb(),
      "GW 发射段 L2 吞吐（spot_6.gw.standard.throughputs.l2_to_sat_after_sched.total）· 调度级稀疏采样（窗口内约2.5%秒级行非零，测试流量峰值可见），主值=窗口峰值，小字=窗口均值"),
    kpiCard("终端前向业务交付", "",
      twoStSeqPeak(monStKeys(), st => serOf(st, "lan_service_bytes.rx_delivered.rate")),
      "各终端真实成功交付到用户侧 LAN 的业务速率（lan_service_bytes.rx_delivered 累计探针差分，fix 2026-10-21 整改）· 交付边界=TAP write() 成功（BlockLanAdaptation.cpp），已过 GSE 终端过滤与 isPacketForMe 判定· 主值=窗口峰值，小字=窗口均值· 逐终端独立：非目标终端为真实 0（非载波口径）；发送方向流量不会误入（无差值推算）· 无业务交付且探针有效时显示 0；探针未部署/无采样时显示缺失"),
    kpiCard("终端返向发送", "",
      twoStPeak(monStKeys(), "throughputs.l2_to_sat_after_sched.total"),
      "ST 发射段 L2 吞吐（spot_6.st.throughputs.l2_to_sat_after_sched.total，返向发送方向已实测核实）· 主值=窗口峰值，小字=窗口均值"),
    kpiCard("网关返向业务交付", "",
      gwRecvCalc(),
      "GW 真实成功交付到用户侧 LAN 的返向业务速率（lan_service_bytes.rx_delivered 累计探针差分，fix 2026-10-21 整改）· 交付边界=TAP write() 成功· 主值=窗口峰值，小字=窗口均值· 弃用旧 evc−注入差值推算（采样错位致前向任务误报 10.3Mbps）；发送方向流量不会误入接收 KPI· 转发帧（rx_forwarded）与过滤帧（rx_filtered）不计入交付"),
  ];
  el.innerHTML = `<div class="grid mon-kpi">${kpi.join("")}</div>`;
}

// ---- 图表 ----
function mTooltipKbps(p, d, name, ent) {
  const raw = p.value;
  return `${p[0].axisValue}<br/>` + p.map(x =>
    `${x.marker}${x.seriesName}<br/>&nbsp;&nbsp;${raw != null ? (raw / 1000).toFixed(4) : "—"} Mbps（原始 ${raw != null ? Number(raw).toFixed(1) : "—"} Kbit/s，${fmtTsEnt(x)}）`).join("<br/>");
}
function fmtTsEnt(x) { return x.data == null ? "" : ""; }

function monChart(divId, main) {
  const el = document.getElementById(divId);
  if (!el) return null;
  const c = echarts.init(el); charts.push(c);
  if (main) mState._monMain.push(c);  // 主图登记：下次重建前统一 dispose（自动刷新下旧实例不能泄漏）
  return c;
}

// 主图图例状态记忆：用户点图例显隐或点曲线单显后，记入 mState.legendSel；
// 自动刷新重建图表时把 selected 传回 ECharts，选中状态不再被重置（scope/range/task 变化时自动清空）。
function monLegendOpt(divId, extra) {
  return Object.assign({ top: 4, textStyle: { fontSize: 11 },
    selected: (mState.legendSel || {})[divId] || {} }, extra || {});
}
function bindMonLegend(c, divId) {
  if (!c) return;
  c.on("legendselectchanged", e => {
    mState.legendSel = mState.legendSel || {};
    mState.legendSel[divId] = Object.assign({}, mState.legendSel[divId] || {}, e.selected);  // 图例点击：显隐 toggle，记忆
  });
  // 点击曲线本体 = 只看这条（再点同一条恢复全部）；单系列图无操作
  c.on("click", p => {
    if (p.componentType !== "series") return;
    const names = c.getOption().series.map(s => s.name);
    if (names.length < 2) return;
    const cur = (c.getOption().legend[0] || {}).selected || {};
    const vis = names.filter(n => cur[n] !== false);
    const alreadyOnly = vis.length === 1 && vis[0] === p.seriesName;
    const sel = {};
    names.forEach(n => sel[n] = alreadyOnly ? true : n === p.seriesName);
    mState.legendSel = mState.legendSel || {};
    mState.legendSel[divId] = sel;
    c.setOption({ legend: { selected: sel } });
  });
}

function serOf(ent, short) {
  const e = (mState.data.entities || {})[ent];
  if (!e || !e.available) return null;
  const s = e.series[short];
  if (!s || !s.ts.length) return null;
  return { ts: s.ts.map(fmtTs), raw: s.ts, v: s.v, meta: (e.meta || {})[short] || {} };
}

// fix 2026-11-11 TerminalLifecycle：V1 运行监控页实体集合此前硬编码 ["st1","st2"]，
// 网管新增终端（st3+）在总览视图四张主图/KPI/折叠模块均不显示。统一改为数据驱动：
// monStKeys() 取当次 /api/monitor/data 响应 entities 中的 stN 键（后端 ST_KEYS 已按目录动态发现），
// st3+ 自动出现；序列缺失照旧跳过/置 null，不虚构。色环与 v2-port._EXTRA_ST_COLORS 同源同序，
// 保证 V1/V2 两套页面同一终端同色（ST-3=#0891B2）。
function monStKeys() {
  const ents = (mState.data && mState.data.entities) || {};
  return Object.keys(ents).filter(k => /^st\d+$/.test(k))
    .sort((a, b) => parseInt(a.slice(2), 10) - parseInt(b.slice(2), 10));
}
const MON_ST_EXTRA_COLORS = ["#0891B2", "#C026D3", "#65A30D", "#EA580C", "#7C3AED", "#DB2777", "#0D9488"];
function monStColor(k) {
  if (k === "st1") return "#16A34A";
  if (k === "st2") return "#9333EA";
  const n = parseInt(k.slice(2), 10);
  return MON_ST_EXTRA_COLORS[(n - 3 + MON_ST_EXTRA_COLORS.length * 100) % MON_ST_EXTRA_COLORS.length];
}
function monStName(k) { return "ST-" + k.slice(2); }
function monEntExtend(PAL, entName) {  // 动态 ST 键补进既有映射表（不覆盖既有键）
  monStKeys().forEach(k => {
    if (PAL && !PAL[k]) PAL[k] = monStColor(k);
    if (entName && !entName[k]) entName[k] = monStName(k);
  });
}

function renderMonCharts() {
  const box = $("#mon-charts"); if (!box) return;
  // 图例状态重置时机：监控条件（实体/时间窗/任务）变化 → 选择集可能不同，清空记忆；
  // 同条件自动刷新 → 保留记忆（修复“自动刷新后被点掉的曲线又回来”）
  const lk = `${mState.scope}|${mState.range}|${mState.task || ""}`;
  if (mState.legendKey !== lk) { mState.legendKey = lk; mState.legendSel = {}; }
  // 释放上一次的主图实例（innerHTML 重建后旧实例挂已分离 DOM，不 dispose 会泄漏，5s 刷新下尤其）
  (mState._monMain || []).forEach(c => { try { c.dispose(); } catch (e) {} c.__monDisposed = true; });
  mState._monMain = mState._monMain || [];
  charts = charts.filter(c => !c.__monDisposed);
  const scope = mState.scope;
  const showAll = scope === "overview";
  const ents = showAll ? ["gw6", ...monStKeys()] : [scope];
  // 本视图应显示的 ST 列表：overview→全部已发现 ST（fix 2026-11-11 数据驱动，st3+ 自动出现）；
  // 单实体 ST 视图→该 ST；GW 单实体视图→空（链路级曲线仅由 ST 观测）。
  // 四张图统一使用，防止“选定某 ST 后 C/N、MODCOD 图仍冒出其他终端曲线”。
  const stList = showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []);
  box.innerHTML = `
  <div class="note small xsmall" style="margin:0 0 6px">图内单击曲线=只看该条（再点恢复）；点图例=手动显隐；自动刷新不会重置您的选择。</div>
  <div class="charts">
    <div class="card"><h3>前向业务速率</h3><div id="c-m-fwd" class="chart tall"></div></div>
    <div class="card"><h3>返向业务速率</h3><div id="c-m-ret" class="chart tall"></div></div>
  </div>
  <div class="charts">
    <div class="card"><h3>链路 C/N <span class="small muted">dB</span></h3><div id="c-m-cn" class="chart tall"></div></div>
    <div class="card"><h3>链路 MODCOD <span class="small muted">index</span></h3><div id="c-m-att" class="chart tall"></div></div>
  </div>`;
  const PAL = { gw6: "#2E7CF6", st1: "#16A34A", st2: "#9333EA" };
  const entName = { gw6: "GW", st1: "ST-1", st2: "ST-2" };
  monEntExtend(PAL, entName);  // fix 2026-11-11：st3+ 色/名动态补齐（色环与 V2 同源）
  // ---- 统一主时间轴 + 按时间戳对齐（修复旧实现按数组索引对齐导致的时间错位）----
  // 旧缺陷：各系列 data 按索引对到 x 轴类目上；而 MODCOD 探针语义为 0=无事件不生成点（数组只含事件秒），
  // 如返向 sent_modcod 仅测试时段有点，却被从索引 0 排起 → 显示在窗口最左端，而非事件真实时间位置。
  // 修复：四图共用同一主轴（ST phy.total_cn 每秒采样桶最全；GW 单实体视图退回 GW evc），
  // 所有系列按时间戳映射到主轴，缺失秒填 null（connectNulls:false 断开显示，不虚构）。
  let masterRef = null;
  for (const st of stList) { const s = serOf(st, "phy.total_cn"); if (s && s.ts.length) { masterRef = s; break; } }
  if (!masterRef) masterRef = serOf("gw6", "evc_throughput.default");
  const masterTs = masterRef ? masterRef.ts : [];
  // 主轴原始完整时间戳（拖选换算用；serOf.raw）
  mState._masterRaw = masterRef ? (masterRef.raw || masterTs) : [];
  const alignSeries = s => {
    if (!s) return null;
    const m = {};
    for (let i = 0; i < s.ts.length; i++) m[s.ts[i]] = s.v[i];
    return masterTs.map(t => (t in m ? m[t] : null));
  };
  const mk = (ent, short, name, extraOpt) => {
    const s = serOf(ent, short);
    if (!s) return null;
    return Object.assign({ name, type: "line", smooth: true, showSymbol: false, connectNulls: false,
      itemStyle: { color: PAL[ent] }, lineStyle: { color: PAL[ent] },
      data: alignSeries(s), tooltipExtra: null }, extraOpt);
  };
  const mkSeq = (s, ent, name, extraOpt) => {
    if (!s) return null;
    return Object.assign({ name, type: "line", smooth: true, showSymbol: false, connectNulls: false,
      itemStyle: { color: PAL[ent] }, lineStyle: { color: PAL[ent] },
      data: alignSeries(s), tooltipExtra: null }, extraOpt);
  };
  // 前向业务速率（fix 2026-10-21 整改）：各 ST 真实业务交付速率
  //（lan_service_bytes.rx_delivered 累计探针差分，交付边界=TAP write() 成功，BlockLanAdaptation.cpp）。
  // 逐终端独立：非目标终端业务交付为真实 0（载波广播帧已在 GSE 层过滤，不会误入他人业务速率）；
  // 返向任务（ST 只发不收）该 ST 交付≈0，不会把发送流量误判为接收（无差值推算）。
  // 物理层载波速率（l2_from_sat.total）不再作为图上对比系列展示（用户决策 2026-10-21）；
  // 该探针仍在登记表中，可经数据导出（前向吞吐组）获取原始序列。
  const fw = [];
  for (const st of stList) {
    const s = mk(st, "lan_service_bytes.rx_delivered.rate", `${entName[st]} 业务交付`); if (s) fw.push(s);
  }
  const cF = monChart("c-m-fwd", true);
  if (cF) cF.setOption({
    toolbox: monBrushToolbox(), dataZoom: [{ type: "inside" }],
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
      ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(1)} Kbps`).join("<br/>") },
    legend: monLegendOpt("c-m-fwd"),
    grid: { left: 56, right: 20, top: 46, bottom: 34 },
    xAxis: { type: "category", data: masterTs, axisLabel: monXLabel() },
    yAxis: { type: "value", scale: true, name: "Kbps", axisLabel: { formatter: v => v } },
    series: fw.map(s => Object.assign({}, s, { data: s.data.map(v => v) })),
  }, true);
  bindMonLegend(cF, "c-m-fwd"); bindMonBrush(cF);
  // 返向业务速率：ST 发射段 l2_to_sat_after_sched.total（已实测核实：返向测试任务中该列峰值与接收端 iperf 吞吐同量级，
  // 如 1M 目标→ST 发射 max1.12Mbps/接收 0.95Mbps；前向测试(gw→st)时该列≈0 而 l2_from_sat.total=12Mbps——方向性正确）。
  // GW 返向交付 = lan_service_bytes.rx_delivered.rate（真实交付边界差分，fix 2026-10-21 整改）；
  // 弃用旧 evc−注入差值推算（采样错位致前向任务误报 10.3Mbps）。
  const rt = [];
  for (const st of stList) {
    const s = mk(st, "throughputs.l2_to_sat_after_sched.total", `${entName[st]} 调度后发送`); if (s) rt.push(s);
  }
  if (showAll || scope === "gw6") { const s = mkSeq(serOf("gw6", "lan_service_bytes.rx_delivered.rate"), "gw6", "GW 业务交付"); if (s) rt.push(s); } // GW 真实交付边界差分速率（TAP write 成功）；转发帧/过滤帧不计入
  const cR = monChart("c-m-ret", true);
  if (cR) cR.setOption({
    toolbox: monBrushToolbox(), dataZoom: [{ type: "inside" }],
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
      ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(1)} Kbps`).join("<br/>") },
    legend: monLegendOpt("c-m-ret"),
    grid: { left: 56, right: 20, top: 46, bottom: 34 },
    xAxis: { type: "category", data: masterTs, axisLabel: monXLabel() },
    yAxis: { type: "value", scale: true, name: "Kbps" },
    series: rt,
  }, true);
  bindMonLegend(cR, "c-m-ret"); bindMonBrush(cR);
  // ---- 链路 C/N（前向=各 ST 实测 total_cn；返向=ST 上行段 + GW 下行段 clear_sky−衰减 噪声功率合成）----
  // 返向链路（ST→SAT→GW）：上行段 ST.uplink_clear−ST.uplink_att，下行段 GW.downlink_clear−GW.downlink_att
  // 合成 = -10·lg(10^(−上/10)+10^(−下/10))。按 GW 时间轴对齐 ST（缺对齐值置 null，不填充）。
  function linkCnReturn(stEnt) {
    const gDn = serOf("gw6", "phy.downlink_clear_sky_condition");
    const gAtt = serOf("gw6", "phy.downlink_attenuation");
    const sUp = serOf(stEnt, "phy.uplink_clear_sky_condition");
    const sAtt = serOf(stEnt, "phy.uplink_attenuation");
    if (!gDn || !gAtt || !sUp || !sAtt) return null;
    const gmap = {}; gDn.ts.forEach((t, i) => gmap[t] = gDn.v[i] - gAtt.v[i]);
    const smap = {}; sUp.ts.forEach((t, i) => smap[t] = sUp.v[i] - sAtt.v[i]);
    const ts = gDn.ts.map((t, i) => ({ t, g: gmap[t], s: smap[t] }));
    const vs = ts.map(o => {
      if (o.g == null || o.s == null) return null;
      return -10 * Math.log10(Math.pow(10, -o.g / 10) + Math.pow(10, -o.s / 10));
    });
    return { ts: ts.map(o => o.t), v: vs };
  }
  // 前向链路 C/N：ST 接收端实测（mk 内部已对齐主轴）；返向合成线同样按主轴对齐
  const cnLinks = [];
  for (const st of stList) {
    const fw = mk(st, "phy.total_cn", `GW-SAT-${entName[st]} 前向`); if (fw) cnLinks.push(fw);
    const rt = linkCnReturn(st); if (rt) cnLinks.push({ name: `${entName[st]}-SAT-GW 返向`, type: "line", smooth: true, showSymbol: false, connectNulls: false, data: alignSeries(rt), itemStyle: { color: PAL[st] }, lineStyle: { type: "dashed", color: PAL[st] } });
  }
  const cC = monChart("c-m-cn", true);
  if (cC) cC.setOption({
    toolbox: monBrushToolbox(), dataZoom: [{ type: "inside" }],
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
      ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(2) + " dB"}`).join("<br/>") },
    legend: monLegendOpt("c-m-cn", { textStyle: { fontSize: 11 } }),
    grid: { left: 56, right: 20, top: 46, bottom: 34 },
    xAxis: { type: "category", data: masterTs, axisLabel: monXLabel() },
    yAxis: { type: "value", scale: true, name: "dB" },
    series: cnLinks,
  }, true);
  bindMonLegend(cC, "c-m-cn"); bindMonBrush(cC);
  // 链路 MODCOD：前向=ST 所需档(down_forward.required，各终端按自身 C/N 反馈，与 C/N 一一对应)；返向=ST 发送(up_return.sent)。
  // 不用 received：GW 广播帧按全网最低档发送，会拖动各 ST 的 received 同步变化（尤其空闲 ST 也随他人 C/N 变档），required 才反映本终端链路需求。
  // 值经 modcod_table 映射为真实调制名称（如 QPSK 3/4），y 轴用类目轴直接显示名称。
  const mcName = v => v == null || v == 0 ? null : (mState.modcod[String(v)] || mState.modcod[v] || ("#" + v));
  const mkMod = (ent, short, name) => {
    const s = serOf(ent, short);
    if (!s || !s.v.some(v => v)) return null;
    return Object.assign({ name, type: "line", step: "end", showSymbol: true, symbolSize: 5, connectNulls: false,
      rawV: s.v, data: alignSeries(s).map(v => mcName(v)), itemStyle: { color: PAL[ent] } }, {});
  };
  const modSer = [];
  for (const st of stList) {
    const fwd = mkMod(st, "down_forward_modcod.required_modcod", `GW-SAT-${entName[st]} 前向`);
    if (fwd) modSer.push(fwd);
    const back = mkMod(st, "up_return_modcod.sent_modcod", `${entName[st]}-SAT-GW 返向`);
    if (back) modSer.push(back);
  }
  // y 轴类目：窗口内出现过的 modcod 档（0=无事件不算），按 index 排序的名称列表
  const modVals = [...new Set(modSer.flatMap(s => s.rawV.filter(v => v)))].sort((a, b) => a - b);
  const modCats = modVals.map(v => mcName(v));
  modSer.forEach(s => { delete s.rawV; });
  const cM = monChart("c-m-att", true);
  if (cM) cM.setOption({
    toolbox: monBrushToolbox(), dataZoom: [{ type: "inside" }],
    tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
      ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : x.value}`).join("<br/>") },
    legend: monLegendOpt("c-m-att", { textStyle: { fontSize: 10 } }),
    grid: { left: 56, right: 20, top: 46, bottom: 34 },
    xAxis: { type: "category", data: masterTs, axisLabel: monXLabel() },
    yAxis: { type: "category", data: modCats, axisLabel: { fontSize: 10 }, boundaryGap: true, name: "MODCOD", nameTextStyle: { fontSize: 10 } },
    series: modSer,
  }, true);
  bindMonLegend(cM, "c-m-att"); bindMonBrush(cM);

  if (!fw.length && !rt.length && !cnLinks.length && !modSer.length) {
    box.innerHTML = `<div class="note">■ 暂无数据：选定时间范围内没有有效探针样本。
      ${mState.range === "task" ? "该任务快照可能未包含对应实体数据" : "实体可能未运行（见控制台）或 CSV 采集已停滞"}。不生成模拟曲线。</div>`;
  }
  // 各图数据为空时给空态标题
  [["c-m-fwd", fw.length], ["c-m-ret", rt.length], ["c-m-cn", cnLinks.length], ["c-m-att", modSer.length]].forEach(([id, n]) => {
    if (!n) { const c = document.getElementById(id); if (c) c.innerHTML = '<div class="muted small" style="padding:60px 0;text-align:center">暂无数据（该指标窗口内无有效样本，缺失不填充）</div>'; }
  });
}

// ---- 折叠模块 ----
// fix 2026-10-23：DAMA 闭环七图整体迁入主页面「DAMA 资源调度情况」独立区块，高级监控不再保留 dama 模块
const M_MODS = [
  ["recon", "返向 ALOHA 流量对账（真实字节账本：空口发射 / GW 分类 / 重组 / LAN 交付）"],
  ["link", "链路详情（衰减基准 / 时延 / MODCOD 门限）"],
  ["sched", "调度分析（调度前后吞吐 · QoS 分类）"],
  ["queue", "队列与 QoS 详情"],
  ["loss", "丢弃与异常"],
  ["ra", "随机接入（重传 / 丢弃 / 等待 / 冲突）"],
  ["resource", "资源调度（CRA / RBDC / VBDC / 容量）"],
  ["adv", "高级诊断（MODCOD / 帧间隔 / 仿真参考）"],
];

// ---- fix 2026-10-23：DAMA 面板 1-3 独立区块（运行监控四张主图之后，点击展开）----
let _monDamaKey = "", _monDamaLoaded = false;
function renderMonDama() {
  const box = document.getElementById("mon-dama"); if (!box) return;
  const key = `${mState.scope}|${mState.range}|${mState.task || ""}`;
  const det = box.querySelector("details.mon-dama-det");
  if (det) {
    // 同条件刷新：仅同步展开状态（不重建 DOM，保住已渲染图表）
    det.open = !!mState.damaTopOpen;
    if (key !== _monDamaKey) { _monDamaKey = key; _monDamaLoaded = false; det.open = false; }
    return;
  }
  _monDamaKey = key; _monDamaLoaded = false;
  mState.damaTopOpen = false;
  box.innerHTML = `
    <details class="mon-dama-det" ${mState.damaTopOpen ? "open" : ""}>
      <summary class="card" style="padding:14px 16px;cursor:pointer;margin-top:14px">
        <b>DAMA 资源调度情况</b>
        <span class="small muted">申请受理 / 资源分配 / TTP 换算 / 实发接收 / 队列 / 符号容量（点击展开，真实探针数据）</span>
      </summary>
      <div class="card" style="border-top:none;margin-top:-1px"><div id="mon-dama-body" class="small muted" style="padding:18px">点击上方标题展开此模块…</div></div>
    </details>`;
  const d = box.querySelector("details.mon-dama-det");
  d.addEventListener("toggle", () => {
    mState.damaTopOpen = d.open;
    if (d.open && !_monDamaLoaded) { _monDamaLoaded = true; renderDamaBody(); }
  });
}

function renderMonMods(preserve) {
  const box = $("#mon-mods"); if (!box) return;
  // 指纹：同条件自动刷新且结构未变 → 完全不动 DOM。
  // 否则（进入页面/切换实体或时间窗/任务）→ 重建并重置展开状态，展开时重新按需加载。
  // 原因：无条件重建会把已展开模块的图表内容清回占位文本（loaded 标记已置，不会重载），5s 刷新下无法使用。
  const key = `${mState.scope}|${mState.range}|${mState.task || ""}`;
  if (preserve && key === _modsKey && document.getElementById("mon-mods")) {
    M_MODS.forEach(([id]) => {
      const det = document.getElementById("mod-" + id);
      if (det) det.open = !!mState["open_" + id];  // 容器在：仅同步展开状态（无成本）
    });
    return;
  }
  if (key !== _modsKey) {
    M_MODS.forEach(([id]) => { mState["open_" + id] = false; mState["loaded_" + id] = false; });  // 条件变了：旧内容对新条件无效
  }
  _modsKey = key;
  box.innerHTML = `
    <details class="mon-adv" ${mState.advOpen ? "open" : ""}>
      <summary class="card mon-adv-head" onclick="mState.advOpen = !mState.advOpen"><b>高级监控详情</b> <span class="small muted">调度前后 / QoS / 队列 / 资源 / MODCOD / 帧间隔（点击展开）</span></summary>
      <div class="mon-adv-body">${M_MODS.map(([id, title]) => `
        <details class="mt mon-mod" id="mod-${id}" ${mState["open_" + id] ? "open" : ""}>
          <summary class="card" style="padding:12px 14px;cursor:pointer"><b>${title}</b> <span class="small muted">点击展开（按需加载真实数据）</span></summary>
          <div class="card" style="border-top:none;margin-top:-1px"><div id="mod-body-${id}" class="small muted" style="padding:18px">点击上方标题展开此模块…</div></div>
        </details>`).join("")}</div>
    </details>`;
  M_MODS.forEach(([id]) => {
    const det = document.getElementById("mod-" + id);
    if (det) det.addEventListener("toggle", () => {
      mState["open_" + id] = det.open;
      if (det.open) loadMonMod(id);  // 每次展开都加载：收起再展开即手动刷新模块（同条件自动刷新不重绘模块）
    });
  });
}

async function loadMonMod(id) {
  const body = document.getElementById("mod-body-" + id);
  if (!body) return;
  mState["open_" + id] = true;
  body.innerHTML = "加载中…";
  if (id === "recon") { mState.reconScope = null; await renderReconBody(); return; }  // 对账模块走独立 API（真实字节探针版）

  const groups = { link: "link", sched: "fwd,ret", queue: "queue", loss: "loss", resource: "resource", ra: "ra", adv: "modcod,perf,ref" }[id];
  let d = mState.data;
  const need = { link: ["link"], sched: ["fwd", "ret"], queue: ["queue"], loss: ["loss"], resource: ["resource"], ra: ["ra"], adv: ["modcod", "perf", "ref"] }[id];
  const have = d && d.entities && Object.values(d.entities).some(e => Object.values(e.meta || {}).some(m => need.includes(m.group)));
  if (!have) {
    try { d = await getJSON(monQuery(groups)); mState.data = d; mState.modcod = d.modcod_table || {}; }
    catch (e) { body.innerHTML = `<span class="trend-bad">加载失败：${esc(e.message)}</span>`; return; }
  }
  mState["loaded_" + id] = true;
  renderMonModBody(id);
}

function modEmpty(elId) {
  const c = document.getElementById(elId);
  if (c) c.innerHTML = '<div class="muted small" style="padding:40px 0;text-align:center">暂无数据（窗口内无有效样本）</div>';
}

function renderMonModBody(id) {
  if (id === "recon") { renderReconBody(); return; }
  const d = mState.data, scope = mState.scope;
  const showAll = scope === "overview";
  const ents = showAll ? ["gw6", ...monStKeys()] : [scope];
  const entName = { gw6: "GW-6", st1: "ST-1", st2: "ST-2" };
  const PAL = { gw6: "#2E7CF6", st1: "#16A34A", st2: "#9333EA" };
  monEntExtend(PAL, entName);  // fix 2026-11-11：st3+ 动态补齐
  const body = document.getElementById("mod-body-" + id);
  if (!body) return;
  const lineChart = (elId, seriesList, xTs, unit, opt) => {
    const c = monChart(elId);
    if (!c) return;
    if (!seriesList.length) return modEmpty(elId);
    c.setOption(Object.assign({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
        ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(3)} ${unit}`).join("<br/>") },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 42, bottom: 34 },
      xAxis: { type: "category", data: xTs || [], axisLabel: monXLabel() },
      yAxis: { type: "value", scale: true, name: unit },
      series: seriesList,
    }, opt || {}), true);
    if (!seriesList.some(s => (s.data || []).some(v => v != null))) modEmpty(elId);
  };
  const barChart = (elId, seriesList, xTs, unit) => lineChart(elId, seriesList, xTs, unit, { });

  if (id === "link") {
    body.innerHTML = `
      <div class="charts"><div class="card"><h3>上行/下行衰减（dB，周期最大值）</h3><div id="c-mm-att" class="chart"></div></div>
      <div class="card"><h3>晴空条件基准（dB，配置值）<span class="small muted">基准值，非实测 C/N</span></h3><div id="c-mm-cs" class="chart"></div></div></div>
      <div class="charts"><div class="card"><h3>链路仿真时延（ms，单向配置读数）<span class="small muted">非业务端到端 RTT</span></h3><div id="c-mm-delay" class="chart"></div></div>
      <div class="card"><h3>当前 MODCOD 解调所需最低 C/N（dB）<span class="small muted">minimal_condition：当前帧 MODCOD 门限，非链路实测</span></h3><div id="c-mm-mincond" class="chart"></div></div></div>`;
    const mk = (ent, short, name) => { const s = serOf(ent, short); return s ? { name, type: "line", smooth: true, showSymbol: false, connectNulls: false, data: s.v, itemStyle: { color: PAL[ent] } } : null; };
    const att = [], cs = [], dl = [], mc = [];
    for (const ent of ents) {
      const u = mk(ent, "phy.uplink_attenuation", `${entName[ent]} 上行`); if (u) att.push(u);
      const w = mk(ent, "phy.downlink_attenuation", `${entName[ent]} 下行`); if (w) att.push(w);
      const u2 = mk(ent, "phy.uplink_clear_sky_condition", `${entName[ent]} 发射段基准`); if (u2) cs.push(u2);
      const w2 = mk(ent, "phy.downlink_clear_sky_condition", `${entName[ent]} 接收段基准`); if (w2) cs.push(w2);
      const dd = mk(ent, "phy.delay", `${entName[ent]} 时延`); if (dd) dl.push(dd);
      const mm = mk(ent, "phy.minimal_condition", `${entName[ent]} 门限`); if (mm) mc.push(mm);
    }
    const x = t => { const s = serOf(ents[0], t); return s ? s.ts : []; };
    lineChart("c-mm-att", att, x("phy.uplink_attenuation"), "dB");
    lineChart("c-mm-cs", cs, x("phy.uplink_clear_sky_condition"), "dB");
    lineChart("c-mm-delay", dl, x("phy.delay"), "ms");
    lineChart("c-mm-mincond", mc, x("phy.minimal_condition"), "dB");
  } else if (id === "sched") {
    const QC = { be: "BE 尽力而为", af: "AF 保证转发", ef: "EF 加速转发", sig: "SIG 信令", nm: "NM 网管" };
    const show = mState.schedDetail;
    body.innerHTML = `
      <div class="xsmall muted" style="margin-bottom:8px">调度前后对比按实体方向分开（不加总）。原生无 before_sched.total（该列不存在，不虚构）；
        「分类合计」= BE+AF+EF+SIG+NM 求和，仅当同实体同方向同单位，标注为计算值。</div>
      <div style="margin-bottom:8px"><label class="small"><input type="checkbox" ${show ? "checked" : ""} onchange="mState.schedDetail=this.checked;renderMonModBody('sched')"> 显示五类 QoS 分类曲线（默认 total）</label></div>
      <div id="sched-box"></div>`;
    const box2 = document.getElementById("sched-box");
    const rows = [];
    if (showAll || scope === "gw6") rows.push(["gw6", "fwd", "standard.throughputs"]);
    for (const st of (showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []))) rows.push([st, "ret", "throughputs"]);
    box2.innerHTML = rows.map(([ent, dir, pre]) => `
      <div class="card mt"><h3>${entName[ent]} ${dir === "fwd" ? "前向" : "返向"}调度前后 <span class="small muted">Kbit/s</span></h3><div id="c-sched-${ent}" class="chart"></div></div>`).join("");
    for (const [ent, dir, pre] of rows) {
      const list = [];
      const t = serOf(ent, `${pre}.l2_to_sat_after_sched.total`);
      if (t) list.push({ name: "调度后 total（原生）", type: "line", smooth: true, showSymbol: false, data: t.v, itemStyle: { color: "#2E7CF6" } });
      // before_sched 分类合计（计算值）：先取各分类序列再按时间轴求和
      const befores = {};
      for (const q of ["be", "af", "ef", "sig", "nm"]) {
        const s = serOf(ent, `${pre}.l2_to_sat_before_sched.${q}`);
        if (s) befores[q] = s;
      }
      const keys = Object.keys(befores);
      if (keys.length) {
        const tSet = [...new Set(keys.flatMap(q => befores[q].ts))].sort();
        const sum = tSet.map(t => { let s = 0, ok = false; for (const q of keys) { const i = befores[q].ts.indexOf(t); if (i >= 0) { s += befores[q].v[i]; ok = true; } } return ok ? +s.toFixed(3) : null; });
        list.push({ name: "调度前 分类合计（计算）", type: "line", smooth: true, showSymbol: false, connectNulls: false, data: sum, itemStyle: { color: "#D97706" }, lineStyle: { type: "dashed", color: "#D97706" } });
      }
      if (show) {
        const PAL5 = { be: "#94A3B8", af: "#2E7CF6", ef: "#DC2626", sig: "#9333EA", nm: "#0891B2" };
        for (const q of ["be", "af", "ef", "sig", "nm"]) {
          const s = serOf(ent, `${pre}.l2_to_sat_before_sched.${q}`);
          if (s) list.push({ name: "前置 " + QC[q], type: "line", smooth: true, showSymbol: false, connectNulls: false, data: s.v, itemStyle: { color: PAL5[q] }, lineStyle: { width: 1, color: PAL5[q] } });
        }
      }
      lineChart(`c-sched-${ent}`, list, t ? t.ts : [], "Kbit/s");
    }
  } else if (id === "queue") {
    const QC = { be: "BE", af: "AF", ef: "EF", sig: "SIG", nm: "NM" };
    const mode = mState.queueMode;
    body.innerHTML = `
      <div class="xsmall muted" style="margin-bottom:8px">queue_size.capacity = 周期末队列中数据量（kbit，非队列最大容量）；packets = 周期末排队包数。1s 桶取桶末值。</div>
      <div style="margin-bottom:8px">
        <button class="${mode === "capacity" ? "" : "ghost"} op-btn" onclick="mState.queueMode='capacity';renderMonModBody('queue')">数据量（kbit）</button>
        <button class="${mode === "packets" ? "" : "ghost"} op-btn" onclick="mState.queueMode='packets';renderMonModBody('queue')">包数（Packets）</button>
      </div><div id="q-box"></div>`;
    const box2 = document.getElementById("q-box");
    box2.innerHTML = ents.map(ent => `<div class="card mt"><h3>${entName[ent]} 队列（${mode === "capacity" ? "数据量 kbit" : "包数"}）</h3><div id="c-q-${ent}" class="chart"></div></div>`).join("");
    for (const ent of ents) {
      const pre = ent === "gw6" ? "standard.queue_size" : "queue_size";
      const list = [];
      let xTs = [];
      for (const q of ["be", "af", "ef", "sig", "nm"]) {
        const s = serOf(ent, `${pre}.${mode}.${q}`);
        if (s) { list.push({ name: QC[q], type: "line", smooth: true, showSymbol: false, connectNulls: false, data: s.v }); xTs = xTs.length ? xTs : s.ts; }
      }
      lineChart(`c-q-${ent}`, list, xTs, mode === "capacity" ? "kbit" : "Packets");
    }
  } else if (id === "loss") {
    const QC = { be: "BE", af: "AF", ef: "EF", sig: "SIG", nm: "NM" };
    body.innerHTML = `
      <div class="xsmall muted" style="margin-bottom:8px">三类丢弃口径分开统计：① 队列丢弃包数（区间计数，1s 桶求和）；② GW 队列丢弃速率（Kbit/s，1s 行值窗口取原值）
        / ST 周期丢弃数据量（kbit，桶求和；量纲待上游确认）；③ 物理层丢弃帧数（区间计数）。不合并为丢包率（无同窗分子分母）。</div>
      <div id="l-box"></div>`;
    const box2 = document.getElementById("l-box");
    box2.innerHTML = ents.map(ent => {
      const isGw = ent === "gw6";
      return `<div class="card mt"><h3>${entName[ent]} 丢弃统计（物理层帧 / 队列包）</h3><div id="c-l1-${ent}" class="chart"></div>
        <h3 class="mt">${isGw ? "队列丢弃速率（Kbit/s，1s 窗口值）" : "队列丢弃数据量（kbit，1s 桶合计，量纲待确认）"}</h3><div id="c-l2-${ent}" class="chart"></div></div>`;
    }).join("");
    // 重构：l1 = 队列丢弃包数；l1b/l3 = phy.drops；l2 = 速率/数据量 —— 为省 DOM 简化为每实体 3 行
    box2.innerHTML = ents.map(ent => {
      const isGw = ent === "gw6";
      return `<div class="card mt"><h3>${entName[ent]}</h3>
        <b class="small">队列丢弃包数（Packets，区间计数）</b><div id="c-lq-${ent}" class="chart"></div>
        <b class="small mt">物理层丢弃帧数（区间计数）</b><div id="c-lp-${ent}" class="chart"></div>
        <b class="small mt">${isGw ? "队列丢弃速率（Kbit/s，1s 窗口值）" : "队列丢弃数据量（kbit，1s 桶合计）"}</b><div id="c-lr-${ent}" class="chart"></div></div>`;
    }).join("");
    for (const ent of ents) {
      const isGw = ent === "gw6";
      const pre = isGw ? "standard.queue_loss" : "queue_loss";
      const q = [];
      let xTs = [];
      for (const c of ["be", "af", "ef", "sig", "nm"]) {
        const s = serOf(ent, `${pre}.packets.${c}`);
        if (s) { q.push({ name: c.toUpperCase() + " 丢包", type: "bar", stack: "loss", data: s.v }); if (!xTs.length) xTs = s.ts; }
      }
      lineChart(`c-lq-${ent}`, q, xTs, "Packets");
      const p = serOf(ent, "phy.drops");
      lineChart(`c-lp-${ent}`, p ? [{ name: "物理层丢帧", type: "bar", data: p.v }] : [], p ? p.ts : [], "帧");
      const rk = isGw ? "rate" : "capacity";
      const r = [];
      let rx = [];
      for (const c of ["be", "af", "ef", "sig", "nm"]) {
        const s = serOf(ent, `${pre}.${rk}.${c}`);
        if (s) { r.push({ name: c.toUpperCase() + (isGw ? " 速率" : " 量"), type: "bar", stack: isGw ? "x" : "loss", data: s.v }); if (!rx.length) rx = s.ts; }
      }
      lineChart(`c-lr-${ent}`, r, rx, isGw ? "Kbit/s" : "kbit");
    }
  } else if (id === "ra") {
    // 随机接入性能（算法评估）：ST 三项（重传/丢弃/等待）+ GW 冲突 + GW 容量预算丢弃。
    // 口径：重传与丢弃为区间计数（1s 桶求和）、等待为周期末状态值；GW 冲突在 emu 透明转发下
    // 被 CRDSA 副本解析吸收（#19 结构性结论），恒 0 属预期非故障；GW 容量预算丢弃
    // （aloha.capacity_drops，fix bug #10）为超物理符号预算被丢弃的包数，反映容量约束。
    const stList = showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []);
    const showGw = showAll || scope === "gw6";
    body.innerHTML = `
      <div class="xsmall muted" style="margin-bottom:8px">随机接入探针：ST 侧「重传次数 / 丢弃包数」为区间计数（1s 桶求和），「等待队列」为周期末状态；GW 侧「冲突数」为同窗多包冲突计数（Premium 组随机接入载波），「容量丢弃」为接收侧按物理符号预算逐包扣减、超预算不 ACK 直接丢弃的包数（fix bug #10，2026-10-19 引擎修复）。
        <b>emu 环境结构性说明</b>：仿真层卫星为透明包转发，两终端帧到达 GW 前被串行化且冲突被 CRDSA 副本解析吸收——GW 冲突恒 0 属预期（#19 实测定性），非链路故障；容量约束体现在 capacity_drops 探针（当前 Premium 500kHz+QPSK1/3 预算 ≈ 226 Kbps，超出即丢弃）。</div>
      ${stList.length ? stList.map(st => `<div class="card mt"><h3>${entName[st]} 随机接入（重传 / 丢弃 / 等待）</h3><div id="c-ra-${st}" class="chart"></div></div>`).join("") : ""}
      ${showGw ? `<div class="card mt"><h3>GW 随机接入（冲突 / 容量预算丢弃 · Premium 组）<span class="small muted">冲突 emu 下恒 0 为预期；容量丢弃反映引擎容量预算（fix #10）</span></h3><div id="c-ra-coll" class="chart"></div><div id="c-ra-capdrop" class="chart mt" style="height:200px"></div></div>` : ""}`;
    for (const st of stList) {
      const list = [];
      let xTs = [];
      const r1 = serOf(st, "aloha.retransmissions.be"); if (r1) { list.push({ name: "重传次数", type: "bar", data: r1.v, itemStyle: { color: "#DC2626" } }); xTs = xTs.length ? xTs : r1.ts; }
      const r2 = serOf(st, "aloha.drops.be"); if (r2) { list.push({ name: "丢弃包数", type: "bar", data: r2.v, itemStyle: { color: "#F59E0B" } }); xTs = xTs.length ? xTs : r2.ts; }
      const r3 = serOf(st, "aloha.wait.be"); if (r3) { list.push({ name: "等待队列", type: "line", smooth: true, showSymbol: false, connectNulls: false, data: r3.v, itemStyle: { color: "#2E7CF6" }, yAxisIndex: 1 }); xTs = xTs.length ? xTs : r3.ts; }
      lineChart(`c-ra-${st}`, list, xTs, "次", { yAxis: [{ type: "value", name: "重传/丢弃" }, { type: "value", name: "等待队列(包)", scale: true }] });
    }
    if (showGw) {
      const c = serOf("gw6", "aloha.collisions.premium");
      lineChart("c-ra-coll", c ? [{ name: "冲突数", type: "bar", data: c.v, itemStyle: { color: "#DC2626" } }] : [], c ? c.ts : [], "次");
      const d = serOf("gw6", "aloha.capacity_drops.premium");
      lineChart("c-ra-capdrop", d ? [{ name: "容量预算丢弃包数", type: "bar", data: d.v, itemStyle: { color: "#7C3AED" } }] : [], d ? d.ts : [], "Packets");
    }
  } else if (id === "resource") {
    body.innerHTML = `<div class="xsmall muted" style="margin-bottom:8px">
      GW 资源调度（spot 级聚合）：CRA/RBDC 为速率（Kbit/s），VBDC 为数据量与次数（Kbits/次），容量字段为符号数——
      <b>Symbols per frame（返向帧 26.5ms / 前向帧 10ms）与 Symbol number 两个符号数量纲因帧长不同互不换算，不作带宽利用率百分比</b>（未建立符号数→业务速率换算）。返向容量 2026-10-22 量纲修复：原引擎标签 Sym/s 与剩余量扣减口径错误已纠正。请求次数为区间计数。</div><div id="r-box"></div>`;
    const box2 = document.getElementById("r-box");
    const gwOk = (mState.data.entities.gw6 || {}).available;
    const stList = showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []);
    let html = "";
    if (showAll || scope === "gw6") {
      html += `<div class="card mt"><h3>RBDC 请求 / 分配 / 上限（GW，Kbit/s，同时间口径）</h3><div id="c-r-rbdc" class="chart"></div></div>
      <div class="card mt"><h3>VBDC 请求数据量与请求次数（GW）</h3><div id="c-r-vbdc" class="chart"></div><div id="c-r-vbdcn" class="chart mt" style="height:200px"></div></div>
      <div class="card mt"><h3>CRA 已分配速率（GW，Kbit/s）</h3><div id="c-r-cra" class="chart" style="height:220px"></div></div>
      <div class="card mt"><h3>返向容量（每帧符号数，返向帧 26.5ms）</h3><div id="c-r-retcap" class="chart"></div></div>
      <div class="card mt"><h3>前向容量（符号数/每帧 · ACM carrier0）</h3><div class="xsmall muted">Total: Symbols per frame；carrier0 ACM: Symbol number——不同量纲分图</div><div id="c-r-fwcap" class="chart" style="height:220px"></div><div id="c-r-fwacm" class="chart mt" style="height:220px"></div></div>`;
    }
    if (stList.length) html += stList.map(st => `<div class="card mt"><h3>${entName[st]} 请求与分配（Kbit/s · VBDC 为 Kbits）</h3><div id="c-r-${st}" class="chart"></div></div>`).join("");
    box2.innerHTML = html;
    if (showAll || scope === "gw6") {
      const rb = [];
      const r1 = serOf("gw6", "rbdc.rbdc_requested_capacity"); if (r1) rb.push({ name: "请求速率", type: "line", smooth: true, showSymbol: false, data: r1.v, itemStyle: { color: "#DC2626" } });
      const r2 = serOf("gw6", "rbdc.rbdc_allocated"); if (r2) rb.push({ name: "已分配", type: "line", smooth: true, showSymbol: false, data: r2.v, itemStyle: { color: "#16A34A" } });
      const r3 = serOf("gw6", "rbdc.rbdc_max"); if (r3) rb.push({ name: "资源上限", type: "line", showSymbol: false, data: r3.v, itemStyle: { color: "#94A3B8" }, lineStyle: { type: "dashed", color: "#94A3B8" } });
      lineChart("c-r-rbdc", rb, r1 ? r1.ts : (r2 ? r2.ts : []), "Kbit/s");
      const vb = [];
      const v1 = serOf("gw6", "vbdc.vbdc_requested_capacity"); if (v1) vb.push({ name: "请求数据量", type: "line", smooth: true, showSymbol: false, data: v1.v });
      const v2 = serOf("gw6", "vbdc.vbdc_allocated"); if (v2) vb.push({ name: "已分配", type: "line", smooth: true, showSymbol: false, data: v2.v });
      lineChart("c-r-vbdc", vb, v1 ? v1.ts : (v2 ? v2.ts : []), "Kbits");
      const vn = serOf("gw6", "vbdc.vbdc_request_number");
      lineChart("c-r-vbdcn", vn ? [{ name: "VBDC 请求次数", type: "bar", data: vn.v }] : [], vn ? vn.ts : [], "次");
      const vrn = serOf("gw6", "rbdc.rbdc_request_number");
      const cra = serOf("gw6", "global.cra_allocated");
      lineChart("c-r-cra", [
        ...(cra ? [{ name: "CRA 已分配", type: "line", smooth: true, showSymbol: false, data: cra.v }] : []),
        ...(vrn ? [{ name: "RBDC 请求次数", type: "bar", yAxisIndex: 1, data: vrn.v, itemStyle: { color: "#D97706" } }] : []),
      ], cra ? cra.ts : [], "Kbit/s", { yAxis: [{ type: "value", scale: true, name: "Kbit/s" }, { type: "value", name: "次数" }] });
      const rc = [];
      const a1 = serOf("gw6", "up/return_total_capacity.available");
      const a2 = serOf("gw6", "up/return_total_capacity.remaining");
      if (a1) rc.push({ name: "返向总可用", type: "line", smooth: true, showSymbol: false, data: a1.v, itemStyle: { color: "#2E7CF6" } });
      if (a2) rc.push({ name: "返向剩余", type: "line", smooth: true, showSymbol: false, data: a2.v, itemStyle: { color: "#D97706" }, lineStyle: { type: "dashed", color: "#D97706" } });
      lineChart("c-r-retcap", rc, a1 ? a1.ts : [], "Symbols/frame");
      const fc = [];
      const f1 = serOf("gw6", "standard.down/forward_capacity.total.available");
      const f2 = serOf("gw6", "standard.down/forward_capacity.total.remaining");
      if (f1) fc.push({ name: "前向每帧可用", type: "line", smooth: true, showSymbol: false, data: f1.v });
      if (f2) fc.push({ name: "前向每帧剩余", type: "line", smooth: true, showSymbol: false, data: f2.v });
      lineChart("c-r-fwcap", fc, f1 ? f1.ts : [], "Symbols/frame");
      const ac = [];
      const m1 = serOf("gw6", "standard.down/forward_capacity.carrier0.acm.available");
      const m2 = serOf("gw6", "standard.down/forward_capacity.carrier0.acm.remaining");
      if (m1) ac.push({ name: "ACM 可用", type: "line", smooth: true, showSymbol: false, data: m1.v });
      if (m2) ac.push({ name: "ACM 剩余", type: "line", smooth: true, showSymbol: false, data: m2.v });
      lineChart("c-r-fwacm", ac, m1 ? m1.ts : [], "Symbol number");
    }
    for (const st of stList) {
      const list = [];
      const s1 = serOf(st, "request.rbdc"); if (s1) list.push({ name: "RBDC 请求", type: "line", smooth: true, showSymbol: false, data: s1.v });
      const s2 = serOf(st, "allocation.total"); if (s2) list.push({ name: "总分配", type: "line", smooth: true, showSymbol: false, data: s2.v });
      const s3 = serOf(st, "allocation.remaining"); if (s3) list.push({ name: "剩余分配", type: "line", smooth: true, showSymbol: false, data: s3.v });
      lineChart(`c-r-${st}`, list, s1 ? s1.ts : (s2 ? s2.ts : []), "Kbit/s");
    }
  } else if (id === "adv") {
    body.innerHTML = `
      <div class="xsmall muted" style="margin-bottom:8px">MODCOD 为离散状态，用阶梯图（不做均值）；值 0=周期内无事件（空隙）。
        名称映射来自 topology 模板（${Object.keys(mState.modcod).length} 档）。EVC 为 LAN 适配层流统计（非 DVB 吞吐），列于仿真参考。</div>
      <div class="card mt"><h3>发送 MODCOD（阶梯）</h3><div id="c-a-sent" class="chart"></div></div>
      <div class="card mt"><h3>接收 / 所需 / 拒绝 MODCOD（阶梯）</h3><div id="c-a-recv" class="chart"></div></div>
      <div class="charts"><div class="card"><h3>帧间隔测量（ms）</h3><div id="c-a-int" class="chart"></div></div>
      <div class="card"><h3>仿真配置参考（EVC 流统计·最新值）</h3><div id="a-evc" class="xsmall" style="line-height:2;padding:8px 4px">—</div></div></div>`;
    const mcName = v => { const n = mState.modcod[v]; return n ? `#${v} ${n}` : `MODCOD 索引 ${v}`; };
    const mkStep = (ent, short, name) => { const s = serOf(ent, short); return s ? { name, type: "line", step: "end", showSymbol: false, connectNulls: false, data: s.v, itemStyle: { color: PAL[ent] },
      tooltip: { valueFormatter: v => v == null ? "—" : mcName(v) } } : null; };
    const sent = [];
    if (showAll || scope === "gw6") { const s = mkStep("gw6", "up_forward_modcod.sent_modcod", "GW 前向发送"); if (s) sent.push(s); }
    for (const st of (showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []))) { const s = mkStep(st, "up_return_modcod.sent_modcod", `ST ${st.slice(2)} 返向发送`); if (s) sent.push(s); }
    const sx = serOf(showAll || scope === "gw6" ? "gw6" : scope, (showAll || scope === "gw6") ? "up_forward_modcod.sent_modcod" : "up_return_modcod.sent_modcod");
    const cS = monChart("c-a-sent");
    if (cS) { if (!sent.length) modEmpty("c-a-sent"); else cS.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 } }, legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 40, bottom: 34 },
      xAxis: { type: "category", data: sx ? sx.ts : [], axisLabel: monXLabel() },
      yAxis: { type: "value", name: "MODCOD", min: 0, max: 28 },
      series: sent }, true); }
    const recv = [];
    if (showAll || scope === "gw6") {
      const r1 = mkStep("gw6", "down_return_modcod.received_modcod", "GW 返向接收"); if (r1) recv.push(r1);
      const r2 = mkStep("gw6", "down_return_modcod.rejected_modcod", "GW 返向拒绝"); if (r2) recv.push(r2);
    }
    for (const st of (showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []))) {
      const r3 = mkStep(st, "down_forward_modcod.received_modcod", `${st} 前向接收`); if (r3) recv.push(r3);
      const r4 = mkStep(st, "down_forward_modcod.required_modcod", `${st} 所需（反馈）`); if (r4) recv.push(r4);
      const r5 = mkStep(st, "down_forward_modcod.rejected_modcod", `${st} 前向拒绝`); if (r5) recv.push(r5);
    }
    const rx = serOf(ents[0], "phy.total_cn");
    const cR2 = monChart("c-a-recv");
    if (cR2) { if (!recv.length) modEmpty("c-a-recv"); else cR2.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 } }, legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 40, bottom: 34 },
      xAxis: { type: "category", data: rx ? rx.ts : [], axisLabel: monXLabel() },
      yAxis: { type: "value", name: "MODCOD", min: 0, max: 28 },
      series: recv }, true); }
    const intv = [];
    const i1 = serOf("gw6", "perf.frames_interval"); if (i1) intv.push({ name: "GW 前向帧间隔", type: "line", smooth: true, showSymbol: false, data: i1.v, connectNulls: false });
    for (const st of (showAll ? monStKeys() : (scope.startsWith("st") ? [scope] : []))) {
      const s = serOf(st, "perf.sof_interval"); if (s) intv.push({ name: `ST ${st.slice(2)} 超帧间隔`, type: "line", smooth: true, showSymbol: false, data: s.v, connectNulls: false });
    }
    lineChart("c-a-int", intv, i1 && i1.ts.length ? i1.ts : [], "ms");
    // EVC 参考值（最新样本）
    const evc = [];
    for (const ent of ents) {
      for (const k of ["evc_frame_size.default", "evc_throughput.default"]) {
        const s = serOf(ent, k);
        if (s && s.v.length) evc.push(`${entName[ent]} ${k.startsWith("evc_frame") ? "EVC 帧尺寸" : "EVC 吞吐"}：最新 ${Number(s.v[s.v.length - 1]).toFixed(1)} ${s.meta.unit || ""}（周期 ${k.includes("size") ? "SUM" : "AVG"} 统计，非 DVB 吞吐${k.startsWith("evc_frame") ? "" : "，为双向合计含发送方向，勿当作单方向接收"}）`);
      }
    }
    const evcBox = document.getElementById("a-evc");
    if (evcBox) evcBox.innerHTML = evc.length ? evc.map(x => `<div>· ${esc(x)}</div>`).join("") : "暂无数据";
  }
}

// ---------- 路由 ----------
async function route() {
  if (consoleTimer) { clearInterval(consoleTimer); consoleTimer = null; }  // 离开控制台页必须停定时器，否则后台渲染已切走的 DOM 报 null
  charts.forEach(c => { try { c.dispose(); } catch (e) {} }); charts = []; mState._monMain = [];
  document.querySelectorAll("#nav a").forEach(a => a.classList.remove("active"));
  const h = location.hash || "#/console";
  const [view, sub, arg] = h.slice(2).split("/");
  // 旧路由兼容重定向（外链/收藏不失效）
  if (view === "overview") { location.hash = "#/records"; return; }
  if (view === "history") { location.hash = "#/records/history"; return; }
  if (view === "analyze") { location.hash = "#/records/detail/" + (sub || ""); return; }
  document.querySelectorAll("#nav a").forEach(a => { if (a.getAttribute("href") === "#/" + view) a.classList.add("active"); });
  try {
    if (view === "console") await viewConsole();
    else if (view === "monitor") await viewMonitor();
    else if (view === "params") await viewParams();
    else if (view === "testing") await viewTesting();
    else if (view === "records") await viewRecords(sub, arg);
    else if (view === "diagnostics") await viewDiagnostics();
    else location.hash = "#/console";
  } catch (e) {
    main.innerHTML = `<div class="note warn">页面加载失败：${esc(e.message)}。请确认后端运行中（server.py）。</div>`;
  }
}
// ======================================================================
// 返向 ALOHA 流量对账（recon）：独立 API 按需加载，口径元数据全部来自后端
// ======================================================================
const RECON_RATE_SERIES = ["tx_total", "gw_deliver", "cap_drop", "residual"];
const RECON_RATE_STYLE = {
  tx_total:   { color: "#2563EB", dashed: false },
  gw_deliver: { color: "#16A34A", dashed: false },
  cap_drop:   { color: "#D97706", dashed: false },   // 真实字节探针（旧 cap_est 估算口径已废弃）
  residual:   { color: "#64748B", dashed: false },   // 残差：可负（分层账本已量化其构成）
};
// 图B GW 去向分层：堆叠段（同层互斥，柱高合计 ≈ rx 折线）+ 链路折线
const RECON_ALLOC_STACK = ["admitted", "cap_drop", "other_drop"];
const RECON_ALLOC_LINE = ["rx", "pdu_done", "gw_deliver"];
const RECON_ALLOC_STYLE = {
  admitted: { color: "#2E7CF6" }, cap_drop: { color: "#D97706" }, other_drop: { color: "#94A3B8" },
  rx: { color: "#0F766E" }, pdu_done: { color: "#15803D" }, gw_deliver: { color: "#65A30D" },
};
const RECON_CNT_STYLE = {
  cap_pkt: { color: "#7C3AED" }, rx_pkts: { color: "#0F766E" }, retrans: { color: "#DC2626" },
  st_drop: { color: "#F59E0B" }, gw_coll: { color: "#94A3B8" }, st_qloss: { color: "#0891B2" },
};
const RECON_KIND_CN = { exact: "探针精确值", probe: "真实探针（交付边界）", computed: "计算值", derived: "推算值" };
// 各指标「查看原始日志」定位：{实体, 检索关键字, 关键字说明}
const RECON_LOG_HINT = {
  tx_total:  { ent: "st1", kw: "ts picks",          desc: "ST 真实空口发射（tx_first+tx_retx+tx_dup，addPacketInFrames 出口记账）" },
  tx_first:  { ent: "st1", kw: "ts picks",          desc: "新包首次发射（含 19B/片 saloha 头）" },
  tx_retx:   { ent: "st1", kw: "retransmit branch", desc: "重传发射（不过 DvbFifo，旧口径缺失部分）" },
  tx_dup:    { ent: "st1", kw: "ts picks",          desc: "额外副本发射（replicas>1 才有，当前恒 0）" },
  gw_deliver:{ ent: "gw6", kw: "reassembled",       desc: "GW 交付侧（PDU 重组完成 → LAN）" },
  cap_drop:  { ent: "gw6", kw: "ALOHA capacity budget exhausted", desc: "GW 容量预算拒绝事件（引擎 NOTICE）" },
  rx:        { ent: "gw6", kw: "GW pkt raw",        desc: "GW 到达分片（onRcvFrame 逐片记账）" },
  admitted:  { ent: "gw6", kw: "CapBudget",         desc: "预算扣减准入（SA-DBG CapBudget acc）" },
  other_drop:{ ent: "gw6", kw: "CapBudget",         desc: "副本去重+内部仿真+REJECT 合计（正常场景恒 0）" },
  hdr_overhead: { ent: "gw6", kw: "GW pkt raw",     desc: "分片头开销 = 准入分片数 × 19B（实测常量推算）" },
  orphan:    { ent: "gw6", kw: "reassembled",       desc: "孤片滞留（已准入不完整 PDU，重组缓存）" },
  pdu_done:  { ent: "gw6", kw: "reassembled",       desc: "重组完成交付上层净荷" },
  residual:  { ent: "gw6", kw: "CapBudget",         desc: "GW 预算窗口账目（SA-DBG：budget/acc/left/cap_drop）" },
  cap_pkt:   { ent: "gw6", kw: "ALOHA capacity budget exhausted", desc: "容量拒绝分片事件数（字节真值见 cap_drop）" },
  rx_pkts:   { ent: "gw6", kw: "GW pkt raw",        desc: "到达分片事件数（含副本/重传到达）" },
  retrans:   { ent: "st1", kw: "retransmit branch", desc: "ST 重传触发点" },
  st_drop:   { ent: "st1", kw: "packet timeout hit", desc: "ST 超时→(重传或耗尽)事件" },
  gw_coll:   { ent: "gw6", kw: "Collision",         desc: "GW 时隙冲突事件（emu 下预期恒 0）" },
  st_qloss:  { ent: "st1", kw: "",                  desc: "ST MAC 队列（引擎日志无专门关键字，见 CSV 列 queue_loss.packets.be）" },
};

function _reconUrl(api, scope) {
  if (mState.range === "task") return `${api}?scope=${scope}&task=${encodeURIComponent(mState.task || "")}`;
  return `${api}?scope=${scope}&range=${encodeURIComponent(mState.range)}`;
}

const _reconFmtNum = v => v == null ? "—" : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));
// 字节数格式化（分层账本卡片用）：B/KB/MB
const _reconFmtB = v => v == null ? "—" : (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + " MB" : (Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + " KB" : v + " B"));

// 模块内终端筛选：默认跟随主 scope（st1/st2），其余场景总览
function _reconScope() {
  if (mState.reconScope) return mState.reconScope;
  return /^st\d+$/.test(mState.scope) ? mState.scope : "overview";
}

async function renderReconBody() {
  const body = document.getElementById("mod-body-recon");
  if (!body) return;
  mState.open_recon = true;
  const scope = _reconScope();
  mState.reconCharts.forEach(c => { try { c.dispose(); } catch (e) {} });
  mState.reconCharts = [];
  body.innerHTML = `<div class="xsmall muted" style="padding:18px">加载中…（真实字节账本，全部探针精确值/分层推算值）</div>`;
  let d;
  try {
    d = await getJSON(_reconUrl("/api/monitor/aloha-recon", scope));
  } catch (e) {
    body.innerHTML = `<span class="trend-bad">加载失败：${esc(e.message)}</span>`; return;
  }
  if (!d.available) {
    body.innerHTML = `<div class="note">暂无法对账：${esc(d.reason || "窗口内无有效样本")}。
      时间范围、终端与实体 CSV 可用性请见顶部「数据详情」；不生成模拟数据。</div>`; return;
  }
  const meta = d.meta, notes = meta.notes, rs = meta.resid_stats;
  const axis = meta.axis;
  const T = meta.totals || {};
  const fnum = _reconFmtNum, fB = _reconFmtB;
  // 闭合差展示：|差| ≤ 发送量 2% 视为闭合（仅窗口边界在途量级），否则标警
  const eqCls = (v, base) => v == null ? "—" : (base && Math.abs(v) <= Math.abs(base) * 0.02 ? "✓ " + fB(v) : `<span class="trend-bad">✗ ${fB(v)}</span>`);
  // —— 分层账本（A 空口 / B 分类 / B2 重组 / C LAN）——
  const ledger = `
    <table class="small" style="line-height:2">
      <tr><td><b>A · 空口发射</b></td>
          <td>首次 <b>${fB(T.tx_first)}</b> + 重传 <b>${fB(T.tx_retx)}</b> + 副本 <b>${fB(T.tx_dup)}</b></td>
          <td>= <b>空口总发射 ${fB(T.tx_total)}</b>${rs && rs.retrans_share != null ? ` <span class="muted">（重传占比 ${rs.retrans_share}%）</span>` : ""}</td></tr>
      <tr><td><b>B · GW 分类</b><br><span class="muted xsmall">同层互斥</span></td>
          <td>到达 <b>${fB(T.rx)}</b></td>
          <td>= 准入 ${fB(T.admitted)} + 容量拒绝 ${fB(T.cap_drop)} + 其他丢弃 ${fB(T.other_drop)}
              <br><span class="xsmall">互斥校验（rx − 上述三项）：${eqCls(T.eq_class, T.rx)}</span></td></tr>
      <tr><td><b>B2 · 重组</b></td>
          <td>准入 <b>${fB(T.admitted)}</b>（${T.admitted_pkts ?? "—"} 分片）</td>
          <td>= 头开销 ${fB(T.admitted_pkts == null ? null : meta.hdr_bytes * T.admitted_pkts)} + 孤片滞留 ${fB(T.orphan)} + 重组完成 ${fB(T.pdu_done)}</td></tr>
      <tr><td><b>C · LAN 交付</b></td>
          <td>重组完成 <b>${fB(T.pdu_done)}</b></td>
          <td>− LAN 管道在途 ${fB(T.eq_lan)} ≈ <b>最终交付 ${fB(T.gw_deliver)}</b></td></tr>
      <tr><td><b>空口↔到达</b></td>
          <td>发射 ${fB(T.tx_total)} ↔ 到达 ${fB(T.rx)}</td>
          <td>差（窗口边界在途）：${eqCls(T.eq_air, T.tx_total)}</td></tr>
    </table>`;
  // —— 筛选行 + 页面骨架 ——
  body.innerHTML = `
    <div class="xsmall muted" style="line-height:1.9;margin-bottom:8px">
      <b>对账等式</b>：${esc(notes.equation)}。${esc(notes.check_eq)}。<br>
      <b>口径</b>：全部为引擎真实字节探针（含 19B/片 saloha 头；孤片为分层推算值，页面标注）；旧口径（st_send 仅首次发射 + cap_est 估算片长）已废弃。
    </div>
    <div class="filters" style="margin-bottom:8px">
      <label class="small">终端
        <select id="rc-scope" onchange="mState.reconScope=this.value;renderReconBody()">
          ${["overview", ...monStKeys()].map(s => `<option value="${s}" ${s === scope ? "selected" : ""}>${s === "overview" ? "总览（全部终端合计）" : s.toUpperCase()}</option>`).join("")}
        </select></label>
      <button onclick="location.href=_reconUrl('/api/monitor/aloha-recon/export','${scope}')">导出 CSV（时间戳/原始值/性质/来源）</button>
      ${meta.peer_active && scope !== "overview" ? `<span class="trend-bad small">${esc(notes.peer_note)}</span>` : `<span class="small muted">${esc(notes.peer_note)}</span>`}
    </div>
    <div class="card"><h3>分层账本（窗口累计字节）<span class="small muted">A 空口发射 → B GW 分类 → B2 重组 → C LAN 交付，逐级闭合</span></h3>${ledger}</div>
    <div class="card mt"><h3>速率对账 <span class="small muted">Kbps · 同一 1s 桶 · 悬停显示原始值与性质 · 单击曲线查看指标详情与原始日志</span></h3>
      <div id="c-recon-rate" class="chart tall"></div></div>
    <div class="card mt"><h3>GW 去向分层 <span class="small muted">柱（堆叠，同层互斥）= 准入+容量拒绝+其他丢弃 ≈ 到达折线；准入 → 重组完成 → LAN 交付逐级递减</span></h3>
      <div id="c-recon-alloc" class="chart tall"></div></div>
    <div class="card mt"><h3>事件计数（全部为探针精确值）</h3>
      <div id="c-recon-cnt" class="chart tall"></div></div>
    <div class="card mt"><h3>残差统计与构成</h3><div id="rc-resid" class="small" style="line-height:2"></div></div>
    <div class="card mt"><h3>指标口径表 <span class="small muted">点击「日志」查看引擎原始日志摘录（只读，尾部 8MB 窗口）</span></h3>
      <div style="overflow-x:auto"><table class="small" id="rc-table"></table></div></div>`;
  // —— 图A：速率对账（三要素 + 残差，全部真实值）——
  const rateSeries = [];
  for (const key of RECON_RATE_SERIES) {
    const s = d.series[key]; if (!s || !s.v) continue;
    const st = RECON_RATE_STYLE[key];
    rateSeries.push({
      name: s.name + (s.kind === "computed" ? "（计算）" : ""),
      type: "line", smooth: true, showSymbol: false, connectNulls: false, data: s.v,
      itemStyle: { color: st.color }, lineStyle: { color: st.color, type: st.dashed ? "dashed" : "solid", width: key === "residual" ? 1.5 : 2 },
      _reconKey: key,
      markLine: key === "residual" ? { silent: true, symbol: "none", label: { show: false },
        lineStyle: { color: "#94A3B8", type: "dotted", width: 1 }, data: [{ yAxis: 0 }] } : undefined,
    });
  }
  const tipRecon = ps => ps[0].axisValue + "<br/>" + ps.map(x => {
    const s = d.series[x.series._reconKey || ""] || {};
    return `${x.marker}${x.seriesName}<br>&nbsp;&nbsp;${x.value == null ? "—（该秒缺失，不填充）" : fnum(x.value) + " " + s.unit}
      <br>&nbsp;&nbsp;<span style="color:#94A3B8">${RECON_KIND_CN[s.kind] || ""}</span>`;
  }).join("<br/>");
  const cRate = monChart("c-recon-rate");
  if (cRate) {
    mState.reconCharts.push(cRate);
    if (!rateSeries.length) modEmpty("c-recon-rate");
    else cRate.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: tipRecon },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 46, bottom: 34 },
      xAxis: { type: "category", data: axis, axisLabel: monXLabel() },
      yAxis: { type: "value", scale: true, name: "Kbps" },
      series: rateSeries,
    }, true);
    cRate.on("click", p => { if (p.componentType === "series") reconDetail(d, meta, p.series._reconKey, axis); });
  }
  // —— 图B：GW 去向分层（堆叠柱 + 链路折线）——
  const allocSeries = [];
  for (const key of RECON_ALLOC_STACK) {
    const s = d.series[key]; if (!s || !s.v) continue;
    allocSeries.push({ name: s.name, type: "bar", stack: "gw", data: s.v,
      itemStyle: { color: RECON_ALLOC_STYLE[key].color }, barMaxWidth: 10, _reconKey: key });
  }
  for (const key of RECON_ALLOC_LINE) {
    const s = d.series[key]; if (!s || !s.v) continue;
    allocSeries.push({ name: s.name, type: "line", smooth: true, showSymbol: false, data: s.v,
      itemStyle: { color: RECON_ALLOC_STYLE[key].color }, lineStyle: { color: RECON_ALLOC_STYLE[key].color, width: 2 },
      _reconKey: key });
  }
  const cAlloc = monChart("c-recon-alloc");
  if (cAlloc) {
    mState.reconCharts.push(cAlloc);
    if (!allocSeries.length) modEmpty("c-recon-alloc");
    else cAlloc.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: tipRecon },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 46, bottom: 34 },
      xAxis: { type: "category", data: axis, axisLabel: monXLabel() },
      yAxis: { type: "value", scale: true, name: "Kbps" },
      series: allocSeries,
    }, true);
    cAlloc.on("click", p => { if (p.componentType === "series") reconDetail(d, meta, p.series._reconKey, axis); });
  }
  // —— 图C：事件计数 ——
  const cntSeries = [];
  for (const [key, st] of Object.entries(RECON_CNT_STYLE)) {
    const s = d.series[key]; if (!s || !s.v) continue;
    cntSeries.push({ name: s.name, type: "bar", data: s.v, itemStyle: { color: st.color }, _reconKey: key, barMaxWidth: 8 });
  }
  const cCnt = monChart("c-recon-cnt");
  if (cCnt) {
    mState.reconCharts.push(cCnt);
    if (!cntSeries.length) modEmpty("c-recon-cnt");
    else cCnt.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps =>
        ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : x.value}`).join("<br/>") },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 60, right: 20, top: 46, bottom: 34 },
      xAxis: { type: "category", data: axis, axisLabel: monXLabel() },
      yAxis: { type: "value", name: "事件数/s" },
      series: cntSeries,
    }, true);
    cCnt.on("click", p => { if (p.componentType === "series") reconDetail(d, meta, p.series._reconKey, axis); });
  }
  // —— 残差统计与构成 ——
  const residEl = document.getElementById("rc-resid");
  if (residEl) {
    const warn = (rs && rs.mean_abs_ratio != null && rs.mean_abs_ratio > 15)
      ? `<span class="trend-bad">⚠ 窗口 |残差|/空口发送 = ${rs.mean_abs_ratio}%——超出头开销+孤片的常规构成（低负载约 3%），请核对窗口边界在途或检查实体状态。</span>` : "";
    residEl.innerHTML = `
      残差构成（分层账本逐级量化，不再笼统归因）：<br>
      ${notes.resid_components.map(x => `· ${esc(x)}`).join("<br>")}<br>
      本窗口统计：样本 ${rs ? rs.samples : 0} 秒 · 均值 ${rs ? fnum(rs.mean) : "—"} Kbps · 最大 |残差| ${rs ? fnum(rs.max_abs) : "—"} Kbps
      ${rs && rs.retrans_share != null ? ` · 重传占比 ${rs.retrans_share}%` : ""}<br>${warn}
      <span class="muted">${esc(notes.legacy_note)}</span><br>
      <span class="muted">采样缺失/零值/未注册的区分：曲线空档＝该秒缺样本（不填充）；恒 0＝探针在册且窗口内无事件；口径表中标注「未注册/无样本」。</span>`;
  }
  // —— 指标口径表 ——
  const tbl = document.getElementById("rc-table");
  if (tbl) {
    const un = new Set(meta.unregistered || []), nd = new Set(meta.no_data || []);
    const rows = Object.entries(d.series).map(([key, s]) => {
      const vs = (s.v || []).filter(v => v != null);
      const st = RECON_LOG_HINT[key] || {};
      const stat = un.has(key) ? "探针未注册（该实体 CSV 无此列，不补造）"
        : nd.has(key) ? "窗口内无样本（空档）"
        : vs.length ? `样本 ${vs.length}s · 峰 ${fnum(Math.max(...vs))} · 均 ${fnum(vs.reduce((a, b) => a + b, 0) / vs.length)}` : "全窗口空档";
      return `<tr><td><b>${esc(s.name)}</b></td>
        <td>${RECON_KIND_CN[s.kind] || s.kind}${s.kind === "derived" ? `<br><span class="trend-bad small">分层推算</span>` : ""}</td>
        <td class="muted small">${esc(stat)}</td>
        <td class="muted small" style="max-width:460px">${esc(s.src)}</td>
        <td class="muted small" style="max-width:360px">${esc(s.note || "")}</td>
        <td>${st.kw || st.ent ? `<button class="ghost small" onclick="reconShowLog('${st.ent}','${esc(st.kw).replace(/'/g, "&#39;")}')">日志</button>` : ""}</td></tr>`;
    });
    tbl.innerHTML = `<thead><tr><th>指标</th><th>性质</th><th>窗口统计</th><th>数据来源（探针列）</th><th>口径说明</th><th>原始日志</th></tr></thead><tbody>${rows.join("")}</tbody>`;
  }
}

// ======================================================================
// 返向 DAMA 资源调度闭环（fix 2026-10-22）· 独立 API /api/monitor/dama
// 数据源：ST-1/ST-2 队列/request/ttp/allocation/sent 探针 + GW rbdc/vbdc/cra/
// 容量/按终端接收探针；ST-2 为 SALOHA 时单列对照卡，切 DAMA 后并入逐终端主面板。
// 单位口径后端注明，前端不换算不混算。
// ======================================================================
let _damaFilter = { ent: "all", cls: "all", tp: "all", win: "all" };
function _damaUrl() {
  if (mState.range === "task") return `/api/monitor/dama?task=${encodeURIComponent(mState.task || "")}`;
  return `/api/monitor/dama?range=${encodeURIComponent(mState.range)}`;
}
async function renderDamaBody() {
  const body = document.getElementById("mon-dama-body");
  if (!body) return;
  body.innerHTML = `<div class="xsmall muted" style="padding:18px">加载中…（真实探针数据：申请 → 调度 → 分配 → 实发 → GW 接收）</div>`;
  let d, carrier = null;
  try {
    // 载波配置（返向带宽/滚降/终端分组）与 DAMA 数据并行取：用于图七符号预算推算；
    // 载波接口失败不阻塞面板（相关字段显示未采集，不以推测值冒充）
    [d, carrier] = await Promise.all([getJSON(_damaUrl()), getJSON("/api/params/carrier").catch(() => null)]);
  }
  catch (e) { body.innerHTML = `<span class="trend-bad">加载失败：${esc(e.message)}</span>`; return; }
  if (!d.available) {
    body.innerHTML = `<div class="note">暂无数据：${esc(d.reason || "窗口内无有效样本")}。不生成模拟数据。</div>`; return;
  }
  (mState.damaCharts || []).forEach(c => { try { c.dispose(); } catch (e) {} });
  mState.damaCharts = [];
  const cfg = d.config || {}, st = d.status || {}, cl = d.closure || {};
  const S = d.series || {};
  const union = () => {
    const set = new Set();
    for (const g of Object.values(S)) for (const k of Object.values(g)) (k.ts || []).forEach(t => set.add(t));
    return [...set].sort();
  };
  const axis = union();
  const al = s => { if (!s) return null; const m = {}; for (let i = 0; i < s.ts.length; i++) m[s.ts[i]] = s.v[i]; return axis.map(t => (t in m ? m[t] : null)); };
  const st1 = S.st1 || {}, gw = S.gw || {}, st2 = S.st2 || {};
  const st1Cfg = (cfg.sts || {}).st1 || {}, st2Cfg = (cfg.sts || {}).st2 || {};
  // ---- 顶部精简栏（fix 2026-10-23 重构）：终端选择 / 时间范围 / 帧长 / 更新时间 ----
  const rangeSel = document.getElementById("m-range");
  const rangeTxt = rangeSel && rangeSel.selectedOptions && rangeSel.selectedOptions[0]
    ? rangeSel.selectedOptions[0].textContent.trim() : (mState.range || "—");
  const taskSelEl = document.getElementById("m-task");
  const taskTxt = (mState.range === "task") && taskSelEl && taskSelEl.selectedOptions && taskSelEl.selectedOptions[0]
    ? taskSelEl.selectedOptions[0].textContent.trim() : "";
  // ---- 七面板图表（复用已验证探针；统一配色/图例/工具提示/1秒桶时间轴；不同量纲分轴；缺序列显示暂无数据）----
  const F = d.formulas || {};
  // fix 2026-11-11 TerminalLifecycle：st3+ 动态终端补齐——后端已按目录动态发现，新终端调度链在
  // F.sts、载波观测行在 F.carrier.sts（含全部 ST）；此处与 v2-port 同模式逐面板追加，缺序列自动跳过。
  const dynSts = Object.keys(F.sts || {}).filter(k => F.sts[k]).sort((a, b) => +a.slice(2) - +b.slice(2));
  const stAll = Object.keys(S).filter(k => /^st\d+$/.test(k)).sort((a, b) => +a.slice(2) - +b.slice(2));
  const dS = k => S[k] || {};
  const dCfg = k => (cfg.sts || {})[k] || {};
  const dynColor = k => monStColor(k);
  const mkLine = (name, data, color, opt) => Object.assign({ name, type: "line", smooth: true, showSymbol: false, connectNulls: false,
    itemStyle: { color }, lineStyle: { color }, data }, opt || {});
  const mkBar = (name, data, color, opt) => Object.assign({ name, type: "bar", barMaxWidth: 8, opacity: .55,
    itemStyle: { color }, data }, opt || {});
  const tip = ps => ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(1)}`).join("<br/>");
  // 跨面板统一配色：申请蓝 / 受理深蓝虚线 / CRA 青 / RBDC 分配绿 / 总分配深绿 / 获配紫 / TTP 计划橙红 / 实发橙 / 接收青 / 交付紫红 / 积压灰 / 丢弃红
  const CLR = { apply: "#2563EB", accept: "#1D4ED8", cra: "#0F766E", rbdc: "#16A34A", total: "#166534", alloc: "#7C3AED",
    ttp: "#C2410C", sent: "#D97706", rx: "#0E7490", lan: "#A21CAF", queue: "#475569", drop: "#DC2626",
    arrBar: "#2563EB", deqBar: "#D97706", capAv: "#94A3B8", capUsed: "#B45309", capRm: "#7C2D12" };
  const mkChart = (id, sers, yAxes, opt) => {
    const c = monChart(id); if (!c) return; mState.damaCharts.push(c);
    const ok = sers.filter(s => s.data);
    if (!ok.length) { c.setOption({ title: { text: "暂无数据", left: "center", top: "middle", textStyle: { color: "#94A3B8" } } }); return; }
    c.setOption(Object.assign({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: tip },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 62, right: 52, top: 46, bottom: 34 },
      xAxis: { type: "category", data: axis, axisLabel: monXLabel() },
      yAxis: yAxes, series: ok }, opt || {}), true);
  };
  // 面板 1 · 终端申请 → 网关受理（Kbps 单轴；逐终端分开；逐终端受理探针有数据时追加，全终端合计恒在）
  const p1 = () => mkChart("c-dama-p1", [
    mkLine("ST-1 终端申请(Kbps)", al(st1.rbdc_requested_state), CLR.apply),
    ...(st2.rbdc_requested_state ? [mkLine("ST-2 终端申请(Kbps)", al(st2.rbdc_requested_state), "#9333EA")] : []),
    ...(gw.st1_rbdc_req ? [mkLine("GW 受理·ST-1(Kbps)", al(gw.st1_rbdc_req), "#F59E0B", { lineStyle: { color: "#F59E0B", type: "dashed" } })] : []),
    ...(gw.st2_rbdc_req ? [mkLine("GW 受理·ST-2(Kbps)", al(gw.st2_rbdc_req), "#FBBF24", { lineStyle: { color: "#FBBF24", type: "dashed" } })] : []),
    ...dynSts.flatMap(k => { const c = dynColor(k), sk = dS(k); return [
      ...(sk.rbdc_requested_state ? [mkLine(`ST-${k.slice(2)} 终端申请(Kbps)`, al(sk.rbdc_requested_state), c)] : []),
      ...(gw[`${k}_rbdc_req`] ? [mkLine(`GW 受理·ST-${k.slice(2)}(Kbps)`, al(gw[`${k}_rbdc_req`]), c, { lineStyle: { color: c, type: "dashed" } })] : []),
    ]; }),
    mkLine("GW 受理·全部终端合计(Kbps)", al(gw.rbdc_requested), CLR.accept, { lineStyle: { color: CLR.accept, type: "dashed" } }),
  ].filter(s => s.data), [{ type: "value", scale: true, name: "Kbps" }]);
  // 面板 2 · 网关资源分配（Kbps 单轴；逐终端 CRA/RBDC 分开 + GW 两终端合计总览）
  const p2 = () => {
    const sum2 = (s1, s2) => {
      const a = s1 || [], b = s2 || [];
      return (a.length || b.length) ? axis.map((_, i) => (a[i] == null && b[i] == null) ? null : ((a[i] || 0) + (b[i] || 0))) : null;
    };
    const t1 = sum2(al(gw.st1_cra_alloc), al(gw.st1_rbdc_alloc));
    const t2 = sum2(al(gw.st2_cra_alloc), al(gw.st2_rbdc_alloc));
    const tg = sum2(al(gw.cra_allocated), al(gw.rbdc_allocated));
    const dTot = {}; dynSts.forEach(k => { dTot[k] = sum2(al(gw[`${k}_cra_alloc`]), al(gw[`${k}_rbdc_alloc`])); });
    mkChart("c-dama-p2", [
      mkLine("ST-1 CRA 固定分配(Kbps)", al(gw.st1_cra_alloc), CLR.cra, { step: "middle" }),
      mkLine("ST-1 RBDC 实际分配(Kbps)", al(gw.st1_rbdc_alloc), CLR.rbdc),
      mkLine("ST-1 总分配(Kbps)", t1, CLR.total, { lineStyle: { color: CLR.total, type: "dashed", width: 2 } }),
      ...(gw.st2_cra_alloc ? [mkLine("ST-2 CRA 固定分配(Kbps)", al(gw.st2_cra_alloc), "#A855F7", { step: "middle" })] : []),
      ...(gw.st2_rbdc_alloc ? [mkLine("ST-2 RBDC 实际分配(Kbps)", al(gw.st2_rbdc_alloc), "#D946EF")] : []),
      ...(gw.st2_cra_alloc || gw.st2_rbdc_alloc ? [mkLine("ST-2 总分配(Kbps)", t2, "#7E22CE", { lineStyle: { color: "#7E22CE", type: "dashed" } })] : []),
      ...dynSts.flatMap(k => { const c = dynColor(k); return [
        ...(gw[`${k}_cra_alloc`] ? [mkLine(`ST-${k.slice(2)} CRA 固定分配(Kbps)`, al(gw[`${k}_cra_alloc`]), c, { step: "middle" })] : []),
        ...(gw[`${k}_rbdc_alloc`] ? [mkLine(`ST-${k.slice(2)} RBDC 实际分配(Kbps)`, al(gw[`${k}_rbdc_alloc`]), c)] : []),
        ...(dTot[k] ? [mkLine(`ST-${k.slice(2)} 总分配(Kbps)`, dTot[k], c, { lineStyle: { color: c, type: "dashed" } })] : []),
      ]; }),
      mkLine("GW 总分配·全部终端合计(Kbps)", tg, "#334155", { lineStyle: { color: "#334155", type: "dotted" } }),
    ].filter(s => s.data), [{ type: "value", scale: true, name: "Kbps" }]);
  };
  // 面板 3 · 总分配 → TTP → 获配（左轴 Kbps 速率折线；右轴 kbit/帧 阶梯线；逐终端 TTP/获配）
  const chart2 = () => {
    const c = monChart("c-dama-st2"); if (!c) return; mState.damaCharts.push(c);
    const pdu = st2.pdu_done_bytes ? st2.pdu_done_bytes.v.map(v => v == null ? null : +(v * 8 / 1000).toFixed(3)) : null;
    const sers = [
      mkLine("实际空口发送(Kbps)", al(st2.sent_kbps), "#9333EA"),
      mkLine("GW Premium 组重组交付(kbps)", pdu, "#15803D", { note: "aloha.pdu_done_bytes×8/1000（Premium 组唯一终端 ST-2 独占→逐组≡逐终端）" }),
      mkLine("队列积压(kbit)", al(st2.queue_kbits), "#64748B", { yAxisIndex: 1, lineStyle: { color: "#64748B", type: "dashed" } }),
    ].filter(s => s.data);
    c.setOption({
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 }, formatter: ps => ps[0].axisValue + "<br/>" + ps.map(x => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(1)}`).join("<br/>") },
      legend: { top: 2, textStyle: { fontSize: 10 } },
      grid: { left: 56, right: 42, top: 44, bottom: 34 },
      xAxis: { type: "category", data: axis, axisLabel: monXLabel() },
      yAxis: [{ type: "value", scale: true, name: "Kbps" }, { type: "value", scale: true, name: "kbit" }],
      series: sers,
    }, true);
    if (!sers.length) c.setOption({ title: { text: "暂无 ST-2 样本", left: "center", top: "middle", textStyle: { color: "#94A3B8" } } });
  };
  // 面板 4 · 获配 → 实际发送（Kbps 单轴；逐终端标注；ST-2 切 DAMA 后自动追加其曲线）
  const p4 = () => mkChart("c-dama-p4", [
    mkLine("ST-1 终端获配速率(Kbps)", al(st1.alloc_total), CLR.alloc),
    mkLine("ST-1 实际空口发送(Kbps)", al(st1.sent_kbps), CLR.sent),
    ...(st2Cfg.mode === "DAMA" && st2.alloc_total ? [
      mkLine("ST-2 终端获配速率(Kbps)", al(st2.alloc_total), "#A855F7"),
      mkLine("ST-2 实际空口发送(Kbps)", al(st2.sent_kbps), "#C084FC"),
    ] : []),
    ...dynSts.flatMap(k => { const c = dynColor(k), sk = dS(k); return (dCfg(k).mode === "DAMA" && sk.alloc_total) ? [
      mkLine(`ST-${k.slice(2)} 终端获配速率(Kbps)`, al(sk.alloc_total), c),
      mkLine(`ST-${k.slice(2)} 实际空口发送(Kbps)`, al(sk.sent_kbps), c),
    ] : []; }),
  ].filter(s => s.data), [{ type: "value", scale: true, name: "Kbps" }]);
  // 面板 5 · 发送 → 接收 → 交付（Kbps 单轴；接收按源终端标注，LAN 交付为 GW 不分终端合计）
  const p5 = () => mkChart("c-dama-p5", [
    mkLine("ST-1 实际空口发送(Kbps)", al(st1.sent_kbps), CLR.sent),
    mkLine("GW 接收·自 ST-1(Kbps)", al(gw.rx_from_st1_rate), CLR.rx),
    mkLine("GW LAN 交付·合计（不分终端）(Kbps)", al(gw.gw_delivered_rate), CLR.lan),
    ...(st2Cfg.mode === "DAMA" && st2.alloc_total ? [
      mkLine("ST-2 实际空口发送(Kbps)", al(st2.sent_kbps), "#C084FC"),
      mkLine("GW 接收·自 ST-2(Kbps)", al(gw.rx_from_st2_rate), "#0EA5E9"),
    ] : []),
    ...dynSts.flatMap(k => { const c = dynColor(k), sk = dS(k); return [
      ...(sk.sent_kbps ? [mkLine(`ST-${k.slice(2)} 实际空口发送(Kbps)`, al(sk.sent_kbps), c)] : []),
      ...(gw[`rx_from_${k}_rate`] ? [mkLine(`GW 接收·自 ST-${k.slice(2)}(Kbps)`, al(gw[`rx_from_${k}_rate`]), c)] : []),
    ]; }),
  ].filter(s => s.data), [{ type: "value", scale: true, name: "Kbps" }]);
  // 面板 6 · 业务需求 → 队列积压（全轴 kbit 数据量；逐终端标注；ST-2 切 DAMA 后自动追加）
  const p6 = () => mkChart("c-dama-p6", [
    mkBar("ST-1 新增业务数据·1秒桶(kbit)", al(st1.arrival_kbps), CLR.arrBar),
    mkBar("ST-1 实际出队数据·1秒桶(kbit)", al(st1.sent_kbps), CLR.deqBar),
    mkBar("ST-1 队列丢弃量(kbit)", al(st1.queue_drop_kbits), CLR.drop, { opacity: .8 }),
    mkLine("ST-1 队列积压(kbit)", al(st1.queue_kbits), CLR.queue, { lineStyle: { width: 2 } }),
    ...(st2Cfg.mode === "DAMA" && st2.queue_kbits ? [
      mkBar("ST-2 新增业务数据·1秒桶(kbit)", al(st2.arrival_kbps), "#93C5FD"),
      mkBar("ST-2 实际出队数据·1秒桶(kbit)", al(st2.sent_kbps), "#FCD34D"),
      mkBar("ST-2 队列丢弃量(kbit)", al(st2.queue_drop_kbits), "#F87171", { opacity: .8 }),
      mkLine("ST-2 队列积压(kbit)", al(st2.queue_kbits), "#9333EA", { lineStyle: { width: 2 } }),
    ] : []),
    ...dynSts.flatMap(k => { const c = dynColor(k), sk = dS(k); return (dCfg(k).mode === "DAMA" && sk.queue_kbits) ? [
      mkBar(`ST-${k.slice(2)} 新增业务数据·1秒桶(kbit)`, al(sk.arrival_kbps), c, { opacity: .6 }),
      mkBar(`ST-${k.slice(2)} 实际出队数据·1秒桶(kbit)`, al(sk.sent_kbps), c, { opacity: .8 }),
      mkBar(`ST-${k.slice(2)} 队列丢弃量(kbit)`, al(sk.queue_drop_kbits), c, { opacity: .8 }),
      mkLine(`ST-${k.slice(2)} 队列积压(kbit)`, al(sk.queue_kbits), c, { lineStyle: { width: 2 } }),
    ] : []; }),
  ], [{ type: "value", scale: true, name: "kbit（数据量）" }]);
  // 面板 7 · 符号预算 → 剩余容量（Sym/帧 单轴；GW Standard 组载波级——无逐终端探针；组内终端共用同一符号池，分组以拓扑 st_assignment 实测为准）
  const p7 = () => {
    const a = al(gw.cap_std_available) || [], r = al(gw.cap_std_remaining) || [];
    const used = (a.length || r.length) ? axis.map((_, i) => (a[i] == null && r[i] == null) ? null : ((a[i] || 0) - (r[i] || 0))) : null;
    mkChart("c-dama-p7", [
      mkLine("符号预算·可用（GW Standard 组）(Sym/帧)", al(gw.cap_std_available), CLR.capAv, { step: "middle", lineStyle: { color: CLR.capAv, type: "dashed" } }),
      mkBar("分配占用·计算值（GW Standard 组）(Sym/帧)", used, CLR.capUsed, { opacity: .45 }),
      Object.assign(mkLine("剩余符号容量（GW Standard 组）(Sym/帧)", al(gw.cap_std_remaining), CLR.capRm),
        { markLine: { silent: true, symbol: "none", lineStyle: { color: CLR.drop, type: "dashed" }, data: [{ yAxis: 0 }] } }),
    ], [{ type: "value", scale: true, name: "Sym/帧" }]);
  };
  // ---- 视图数据片段（fix 2026-10-23 重构：公式与数值全部绑定当前窗口真实数据，不写死示例）----
  const n0 = v => v == null ? "未采集" : (+v).toFixed(0);
  const n2 = v => v == null ? "未采集" : (+v).toFixed(2);
  const fms = F.frame_ms != null ? F.frame_ms : "—";
  // 逐终端换算链行（fix 2026-10-23：ST-2 切 DAMA 后 GW 合计=Σ各终端，改逐终端对照，合计不与单终端获配直比）
  const chainRow = (tag, C, color) => !C ? "" : `
    <div style="display:flex;align-items:baseline;gap:10px;margin:6px 0 4px">
      <span style="flex:none;font-weight:700;color:${color}">${tag}</span>
      <span class="xsmall muted">峰值秒 ${esc((C.peak_ts || "").slice(11))}${C.has_activity ? "" : "（本窗口无发送活动，取最大分配秒）"}</span>
    </div>
    <div class="dama-flow">
      <div class="node"><div class="lbl">${tag} 总分配（GW 逐终端）</div><b>${n0(C.total_kbps)}</b><div class="u">Kbps（CRA ${n0(C.cra_kbps)}＋RBDC ${n0(C.rbdc_kbps)}）</div></div>
      <div class="arrow">→<div class="op">× 帧长 ${fms} ms ÷ 1000</div></div>
      <div class="node"><div class="lbl">单帧计划容量（计算）</div><b>${n0(C.plan_kbit)}</b><div class="u">kbit/帧（未取整 ${n2(C.plan_kbit_exact)}）</div></div>
      <div class="arrow">→<div class="op">× 1000 ÷ 帧长</div></div>
      <div class="node"><div class="lbl">获配速率（计算）</div><b>${n0(C.alloc_calc_kbps)}</b><div class="u">Kbps</div></div>
      <div class="arrow">→<div class="op">实测对照</div></div>
      <div class="node"><div class="lbl">获配速率（实测）</div><b>${n0(C.alloc_meas_kbps)}</b><div class="u">与计算差 ${n0(C.alloc_calc_minus_meas_kbps)} Kbps</div></div>
    </div>`;
  const cats = F.categories || [];
  const catBadge = c => `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 10px;border-radius:20px;font-size:12px;background:${c.enabled ? "#E8F5E9" : "#F1F5F9"};color:${c.enabled ? "#2E7D32" : "#64748B"};border:1px solid ${c.enabled ? "#A5D6A7" : "#CBD5E1"}" title="${esc(c.note || "")}">${c.key}${c.enabled ? " 已启用" : (c.key === "AVBDC" ? " 未实现" : " 未启用")}${c.cfg != null && c.cfg !== "" ? " · 配置 " + esc(c.cfg) : ""}</span>`;
  const V = F.vbdc || {}, Q = F.queue || {};
  const staleNote = F.stale_note ? `<div style="background:#FFF3E0;border:1px solid #F5CBA7;border-left:4px solid #D97706;border-radius:8px;padding:10px 14px;margin:8px 0;font-size:12px;color:#92400E">存量分配提示：${esc(F.stale_note)}</div>` : "";
  // 符号预算统计（负值保留并提示）
  const SB = F.symbols || {};
  const negN = SB.negative_seconds || 0;
  const negBad = negN > 0 ? (SB.prefix_window
    ? `<div style="background:#FCE4EC;border:1px solid #F5B7C3;border-left:4px solid #DC2626;border-radius:8px;padding:10px 14px;margin:8px 0;font-size:12px;color:#9B1C31"><b>大幅负剩余提示：</b>本窗口 ${negN} 秒出现负剩余，最小 ${n0(SB.negative_min)} Sym/帧 —— 远超时隙粒度，属<b>修复前引擎量纲错误遗留的历史窗口数据</b>（2026-10-22 13:49 安装量纲修复，实体重启后新窗口值域已回归 0~132500）。按原始归档数据如实展示，不作清洗。</div>`
    : `<div style="background:#FCE4EC;border:1px solid #F5B7C3;border-left:4px solid #DC2626;border-radius:8px;padding:10px 14px;margin:8px 0;font-size:12px;color:#9B1C31"><b>负剩余提示：</b>本窗口 ${negN} 秒出现负剩余，最小 ${n0(SB.negative_min)} Sym/帧 —— 满载时一个时隙粒度的取整边界（调度决策链每帧包数量纲不超发），如实展示不作清洗。</div>`) : "";
  // ---- 符号预算推算（fix 2026-10-26：全部绑定实测配置与探针末值，不写死）----
  // 计算链与引擎一致：返向带宽 ÷ (1＋滚降)＝载波符号率（DvbChannel::computeBandplan）
  //   → 符号率 × 返向帧长 ＝ 每帧符号预算（TerminalCategory::updateCarriersGroups 向上取整）
  const _lastV = a => { if (!a) return null; for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };
  const _fmtN = v => v == null ? "未采集" : Number(v).toLocaleString("en-US");
  const _fmtG = v => v == null ? "未采集" : String(Math.round(v * 1000) / 1000);
  const retBands = (carrier && carrier.carriers && carrier.carriers.return) || [];
  const stdBand = retBands.find(b => b.group === "Standard" && b.type === "DAMA") || null;
  const rollOffRaw = carrier && carrier.carriers && carrier.carriers.roll_off ? carrier.carriers.roll_off.return : null;
  const ro = (rollOffRaw != null && rollOffRaw !== "" && isFinite(+rollOffRaw)) ? +rollOffRaw : null;
  const bandMhz = (stdBand && isFinite(+stdBand.bandwidth)) ? (+stdBand.bandwidth) / 1000 : null;
  const symMbaud = (bandMhz != null && ro != null && ro > -1) ? bandMhz / (1 + ro) : null;
  // 浮点噪声防护：与整数差 <1e-6 时按四舍五入（引擎 C++ 侧同样存在二进制浮点表示）
  const _exactSym = (symMbaud != null && F.frame_ms != null) ? symMbaud * F.frame_ms * 1000 : null;
  const calcBudget = _exactSym != null
    ? (Math.abs(_exactSym - Math.round(_exactSym)) < 1e-6 ? Math.round(_exactSym) : Math.ceil(_exactSym)) : null;
  const measBudget = _lastV(al(gw.cap_std_available));
  const measRemain = _lastV(al(gw.cap_std_remaining));
  const budgetCmp = (calcBudget != null && measBudget != null)
    ? (calcBudget === measBudget ? "与推算一致" : `与推算相差 ${_fmtN(Math.abs(measBudget - calcBudget))}（如实展示，不作清洗）`) : "";
  const stdSts = ((carrier && carrier.st_assignments) || []).filter(a => a.group === "Standard").map(a => "ST-" + a.terminal_id);
  // ---- fix 2026-10-26 P2：载波选择决策与资源池归属卡（引擎 v4 观测数据，未装=未采集不推算）----
  const CAR = F.carrier || {};
  const wfMap = {};
  for (const w of (((carrier || {}).waveforms || {}).dvb_rcs2) || [])
    wfMap[+w.id] = { label: `${w.modulation} ${w.coding}`, eff: +w.efficiency, th: +w.threshold };
  const wfTxt = id => (id == null || id === "") ? "未采集" :
    (wfMap[+id] ? `id${id}（${wfMap[+id].label}，效率 ${wfMap[+id].eff} bit/sym）` : `id${id}（波形表无此 id）`);
  const grpTxt = g => g == null ? "未采集" : `波形组 ${g}`;
  const consChip = c => c === true ? '<span style="color:#166534;font-weight:700">✓ 一致</span>'
    : (c === false ? '<span style="color:#B91C1C;font-weight:700">✗ 不一致</span>' : '<span class="muted">未采集</span>');
  const obsRow = (name, o, cfgGroup) => `
    <tr>
      <td><b>${name}</b></td>
      <td>${esc(cfgGroup || "—")}</td>
      <td>${grpTxt(o.group_after)}</td>
      <td>${o.received_carrier != null ? grpTxt(o.received_carrier) : "未采集"}</td>
      <td>${consChip(o.carrier_consistent)}</td>
      <td>${wfTxt(o.served_modcod)}</td>
      <td>${wfTxt(o.required_modcod)}</td>
      <td>${o.reason_text}</td>
      <td>${o.candidate_group != null ? grpTxt(o.candidate_group) : "—"}</td>
      <td>${o.switch_count_window != null ? o.switch_count_window + " 次 / " + o.switch_active_seconds + " 秒" : "未采集"}</td>
      <td>${o.candidates_mask != null ? "0x" + (+o.candidates_mask).toString(16).toUpperCase() : "未采集"}</td>
    </tr>`;
  const st1obs = CAR.sts && CAR.sts.st1 ? CAR.sts.st1 : null;
  const st2obs = CAR.sts && CAR.sts.st2 ? CAR.sts.st2 : null;
  const v4On = !!(st1obs && st1obs.installed);
  const grpCfgName = (g) => {
    const gc = (CAR.groups_cfg || [])[g != null ? +g : -1];
    return gc ? `组 ${gc.group_id}（带宽 ${gc.bandwidth_mhz} MHz）` : (g == null ? null : `组 ${g}（配置无对应频带项）`);
  };
  const obsRows = Object.keys(CAR.sts || {})   // fix 2026-11-11：按 F.carrier.sts 全部动态键渲染（后端含 st1/st2/st3+）
    .filter(k => CAR.sts[k] && /^st\d+$/.test(k))
    .sort((a, b) => +a.slice(2) - +b.slice(2))
    .map(k => obsRow(monStName(k), CAR.sts[k], ((cfg.sts || {})[k] || {}).group)).join("");
  const poolRows = (CAR.groups_cfg || []).map(g => {
    const terms = (g.terminals || []).map(t =>
      `${t.st}（CRA ${n0(t.cra_kbps)}＋RBDC ${n0(t.rbdc_kbps)} Kbps，服务 ${t.served_modcod != null ? "id" + t.served_modcod : "未采集"}${t.basis && t.basis.startsWith("单组") ? "；归属：" + t.basis : ""}）`).join("；");
    return `<tr>
      <td><b>组 ${g.group_id}</b></td>
      <td>${g.bandwidth_mhz != null ? g.bandwidth_mhz + " MHz" : "未采集"}（${_fmtG(g.symbol_rate_mbaud)} Mbaud）</td>
      <td>${g.cap_cfg_sym_per_frame != null ? _fmtN(g.cap_cfg_sym_per_frame) : "未采集"}</td>
      <td>${g.cap_available_sym != null ? _fmtN(g.cap_available_sym) : "未采集"}</td>
      <td>${g.cap_used_sym != null ? _fmtN(g.cap_used_sym) : "未采集"}</td>
      <td>${g.cap_remaining_sym != null ? _fmtN(g.cap_remaining_sym) : "未采集"}</td>
      <td>${terms || "（无归属终端" + ((CAR.groups_cfg || []).length === 1 ? "" : (v4On ? "" : "——引擎 v4 未装，运行时归属未知")) + "）"}</td>
    </tr>`;
  }).join("");
  const carrierHtml = `
    <div class="xsmall muted" style="margin-bottom:6px">每超帧（${fms} ms）载波选择实际决策——引擎 v5：观测探针 + 登录期轮询分配 + 可配置动态选择（确认/驻留；缺省静态模式与 v4 兼容）。
    <b>组 ID＝返向频带项配置序号（GW 容量记账概念，非物理载波 ID）</b>；ST 实际发送走固定仿真传输载波，不随组切换改变物理频率。
    「TTP 实收组」＝ST 从分配计划解析的组（v5 新增，与 GW 决策对照验证分配计划一致性）。</div>
    ${v4On ? "" : `<div class="dama-note" style="background:#FFF7ED;border-color:#FDBA74">引擎观测探针未安装（或窗口无决策样本）——下列运行时字段均为「未采集」，不以推算冒充。安装：sudo bash /home/zpwei/opensand/.temp/install-dama-multit.sh（用户执行）后重启实体生效。</div>`}
    <table class="small" style="width:100%;border-collapse:collapse">
      <thead><tr><th>终端</th><th>配置归属（静态）</th><th>运行时组（探针）</th><th>TTP 实收组</th><th>一致</th><th>服务 MODCOD</th><th>所需 MODCOD</th><th>决策原因</th><th>上调候选</th><th>窗口切换</th><th>候选掩码</th></tr></thead>
      <tbody>${obsRows || '<tr><td colspan="11" class="muted">无 DAMA 终端</td></tr>'}</tbody>
    </table>
    <div class="xsmall muted" style="margin:8px 0 4px">逐组容量池对账（Sym/帧 同量纲并列；组内分配为 Kbps 另一量纲，二者不拼等式——量纲红线）：</div>
    <table class="small" style="width:100%;border-collapse:collapse">
      <thead><tr><th>波形组</th><th>配置带宽（符号率）</th><th>配置容量 Sym/帧</th><th>可用 Sym/帧</th><th>占用 Sym/帧</th><th>剩余 Sym/帧</th><th>组内终端分配（Kbps）</th></tr></thead>
      <tbody>${poolRows || '<tr><td colspan="7" class="muted">无 DAMA 频带配置</td></tr>'}</tbody>
    </table>
    <details class="dama-detail"><summary>详细说明</summary>
      <div>数据源：GW 侧 st{N}_allocation.{Carrier group id / before, Served MODCOD / before, Required MODCOD, Carrier switch count (1s 桶求和), Carrier switch reason, Carrier candidates feasible, Carrier candidate group}（updateWaveForms 决策后 put，SAMPLE_LAST）＋ST 侧 up_return_carrier.received_carrier_id（DamaAgentRcs2 hereIsTTP 解析 emu_tp_t.carrier_id，v5 新增）——「一致」列验证 GW 决策组＝终端实收组（载波标识贯穿调度→TTP→终端）。原因码：1=当前组可服务保持（粘滞，服务格式可低于所需）2=切至可满足所需格式的组 3=回退最近可用组（closest-lower）4=无可行组不分配 5=上调切换（候选连续确认后生效，v5）6=上调待确认（v5）——从实际执行分支提取，非事后推断。候选掩码 bit i=第 i 组对所需格式可行；上调候选列显示待确认组（无候选为 —）。</div>
      <div>v5 动态选择机制：仅当当前组可服务且策略开启（network.carrier_switch_confirm_sf > 0；缺省 0=静态模式与 v4 兼容）时评估全部候选组；服务格式严格更高者成为候选（同格式并列取组容量大者），需连续 confirm_sf 超帧成立且距上次主动切换 ≥ min_dwell_sf 才切换（不可用回退不受驻留限制，保降级即时）；恰好满足所需格式时不切换（避免无谓抖动）。MODCOD 级防抖由既有 0.5 dB 降档裕量承担。参数取值锚定既有配置（acm_refresh/synchro=1000ms≈38 超帧：confirm≈10、dwell≈38），由 R5 门限抖动测试实测标定。登录期轮询初始分配：新终端按类别内已登录数取模入组（多载波分散；可行性由首个超帧回退修正；单组不受影响）。容量约束不因切换被违反：分配仍受组内符号池与公平份额硬约束（computeDama*PerCarrier 未改动）。</div>
      <div>所需 MODCOD 由量化 CNI 推出（updateRequiredFmts：CNI＝当前 MODCOD 门限值而非原始测量，经 0.5 dB 降档滞回——升档立即、降档带裕量）。组容量对账：配置容量＝ceil(符号率×帧长)（引擎同式）；可用/剩余＝standard.up/return_capacity.carrier{id} 探针（每超帧重置满额后扣减，组间池独立不溢出）；占用＝可用−剩余（同量纲差）。组内分配 Kbps 归属按运行时组探针聚合。缺列=未采集；瞬时切换频次以 1 秒桶计数呈现，秒内多次切换合并计数；切换事件另见事件表「波形组切换」条目（v5 新增）。</div>
    </details>`;
  const REL = { eq: ["严格等式", "#E8F5E9", "#2E7D32", "#A5D6A7"], conv: ["含取整换算", "#FFF7ED", "#C2410C", "#FDBA74"], cmp: ["非严格对照", "#F1F5F9", "#475569", "#CBD5E1"], approx: ["近似等式·含残差", "#EFF6FF", "#1D4ED8", "#BFDBFE"] };
  const relTxt = k => REL[k][0];
body.innerHTML = `
  <div class="dama-topbar">
    <select class="in-sel" id="dama-ent-sel" onchange="_damaFilter.ent=this.value;damaEvRender()">
      <option value="all">全部终端</option>${stAll.map(k => `<option value="${monStName(k)}">${monStName(k)}</option>`).join("")}
    </select>
    <span class="chip">时间范围 ${esc(rangeTxt)}${taskTxt ? " · " + esc(taskTxt) : ""}</span>
    <span class="chip">帧长 ${F.frame_ms != null ? F.frame_ms + " ms" : "未采集"}</span>
    <span class="chip">更新 ${esc(st.last_ts || "—")}</span>
  </div>
  ${staleNote}
  <div class="dama-grid">
    <div class="card">
      <h3>申请与受理 <span class="small muted">Kbps</span></h3>
      <div id="c-dama-p1" class="dama-chart"></div>
      <div class="dama-note">终端需求与 GW 受理口径不同，受上限、量化和控制时延影响。</div>
      <details class="dama-detail"><summary>详细说明</summary>
        <div>关系类型：${relTxt("cmp")}。终端申请＝ST request.rbdc（DamaAgentRcs2 buildSAC 实际发送的 CR 值，SAMPLE_LAST 1 秒桶末值——秒内多次 CR 只记最后一次）；GW 受理＝收到 CR 后减各自 CRA、按各自 rbdc_max 截断的存储值——理论上两终端合计受理＝Σ各终端受理，每终端受理＝min(max(该终端申请−该终端 CRA, 0), 该终端 rbdc_max)，非简单相加。注意：受理值须引擎 v3（2026-10-26，CRA 减法防无符号下溢）安装生效后才与上式严格一致——修复前 CR<CRA 场景受理被错误抬至 rbdc_max 满档（实测登录期 CR=1/3 Kb/s 被受理为 12000/10000）。逐终端受理曲线（虚线）仅在窗口含受理事件时显示（逐终端受理探针 st{N}_allocation.rbdc_requested_capacity 于 hereIsSAC 受理时 put，ST 停发 CR 后无新值）。缺数据显示未采集，不以 0 冒充。</div>
      </details>
    </div>
    <div class="card">
      <h3>网关资源分配 <span class="small muted">Kbps</span></h3>
      <div id="c-dama-p2" class="dama-chart"></div>
      <div class="dama-note">当前分配由 CRA 与 RBDC 构成；其他类别按实际启用情况统计。</div>
      <details class="dama-detail"><summary>详细说明</summary>
        <div>关系类型：${relTxt("eq")}（CRA＋RBDC＝总分配）。ST-1/ST-2 逐终端＝st{N}_allocation.cra_allocation / rbdc_allocation（GW DamaCtrlRcs2Legacy 时隙取整后实际分配，SAMPLE_MAX→1 秒桶最大；2026-10-23 起 init 期预注册保证列头在场）；GW 总分配（两终端合计）＝global.cra_allocated ＋ rbdc.rbdc_allocated。ST-1 CRA 配置 ${esc(st1Cfg.cra_kbps ?? "—")} Kbps，实测峰值≈${F.st1 && F.st1.cra_max_kbps != null ? n0(F.st1.cra_max_kbps) : "—"}（时隙向上取整所致）${st2Cfg.mode === "DAMA" ? `；ST-2 CRA 配置 ${esc(st2Cfg.cra_kbps ?? "—")} Kbps，实测峰值≈${F.st2 && F.st2.cra_max_kbps != null ? n0(F.st2.cra_max_kbps) : "—"}` : ""}。ST-2 为 SALOHA 时无逐终端列、不显示曲线。</div>
      </details>
    </div>
  </div>
  <div class="card mt">
    <h3>总分配 → TTP → 终端获配 <span class="small muted">逐终端换算链 · 峰值秒实测</span></h3>
    ${chainRow("ST-1", F.st1, "#1D4ED8")}
    ${chainRow("ST-2", F.st2, "#7E22CE")}
    ${dynSts.map(k => chainRow(`ST-${k.slice(2)}`, (F.sts || {})[k], dynColor(k))).join("")}
    <div class="dama-note">各终端分配速率按帧长换算为单帧容量，再反算获配速率；两级取整会产生微小差异。峰值秒取有发送活动且分配稳定的秒（建链/爬坡瞬间的单秒尖峰不入选，保证终端侧 TTP 已到达）。GW 总分配（全部终端合计）＝Σ各终端总分配（见面板 2 曲线），不与单终端获配直接对照。</div>
    <details class="dama-detail"><summary>详细说明</summary>
      <div>关系类型：${relTxt("conv")}。逐终端链：总分配＝GW 逐终端探针 st{N}_allocation.cra_allocation＋rbdc_allocation 之和（SAMPLE_MAX→1 秒桶最大，2026-10-23 起 init 期预注册保证列头在场）；帧长 ${fms} ms 取自拓扑实测；单帧计划容量与获配速率经两级向上取整（DamaCtrlRcs2Legacy converter），获配可略高于总分配（属换算关系，非相等）；实测＝ST allocation.total（TTP 反算）。TTP 实测单帧容量：ST-1 ${F.st1 && F.st1.ttp_per_frame_meas_kbit != null ? n2(F.st1.ttp_per_frame_meas_kbit) + " kbit/帧" : "未采集"}${F.st2 ? "；ST-2 " + (F.st2.ttp_per_frame_meas_kbit != null ? n2(F.st2.ttp_per_frame_meas_kbit) + " kbit/帧" : "未采集") : ""}${dynSts.map(k => { const c = (F.sts || {})[k]; return c ? "；ST-" + k.slice(2) + " " + (c.ttp_per_frame_meas_kbit != null ? n2(c.ttp_per_frame_meas_kbit) + " kbit/帧" : "未采集") : ""; }).join("")}。按秒计划速率（完整秒桶）：ST-1 ${F.st1 && F.st1.ttp_mean_rate_meas_kbps != null ? n0(F.st1.ttp_mean_rate_meas_kbps) + " Kbps" : "未采集"}${F.st2 ? "；ST-2 " + (F.st2.ttp_mean_rate_meas_kbps != null ? n0(F.st2.ttp_mean_rate_meas_kbps) + " Kbps" : "未采集") : ""}${dynSts.map(k => { const c = (F.sts || {})[k]; return c ? "；ST-" + k.slice(2) + " " + (c.ttp_mean_rate_meas_kbps != null ? n0(c.ttp_mean_rate_meas_kbps) + " Kbps" : "未采集") : ""; }).join("")}。终端侧到达比 GW 分配峰值秒可能晚约 1 秒（星地链路时延），故峰值秒要求与下一秒分配变化 ≤5%（稳定秒）后才作对照。</div>
    </details>
  </div>
  <div class="dama-grid">
    <div class="card">
      <h3>获配与实发 <span class="small muted">Kbps</span></h3>
      <div id="c-dama-p4" class="dama-chart"></div>
      <div class="dama-note">获配代表调度许可，实发受队列、资源计划和发送时机影响。</div>
      <details class="dama-detail"><summary>详细说明</summary>
        <div>关系类型：${relTxt("cmp")}（实发 ≤ 获配，不作相等比较）。获配＝st1 allocation.total（TTP 反算，含全部启用类别）；实发＝throughputs.l2_to_sat_after_sched.total（DVB 层出队）。差值来自分配刷新时点、发送起始排队与封装开销，非资源损失。ST-2 为 SALOHA 时无获配（无 DAMA 分配）、不显示曲线；切换 DAMA 后自动追加 ST-2 获配/实发两条。</div>
      </details>
    </div>
    <div class="card">
      <h3>发送、接收与交付 <span class="small muted">Kbps</span></h3>
      <div id="c-dama-p5" class="dama-chart"></div>
      <div class="dama-note">发送、GW 接收、LAN 交付分属不同处理层级，需统一统计口径后再比较。</div>
      <details class="dama-detail"><summary>详细说明</summary>
        <div>关系类型：${relTxt("cmp")}。ST-1 实发＝ST after_sched.total；GW 接收·自 ST-1＝service_bytes.rx_from_st1 累计字节差分（按源终端，解封装后以太帧，8×ΔB/Δt）；ST-2 实发/GW 接收·自 ST-2 同口径（ST-2 为 DAMA 时显示；rx_from_st2 仅覆盖 DAMA/MF-TDMA 路径，SALOHA 重组 src 置 0 不计）；GW LAN 交付·合计（不分终端）＝lan_service_bytes.rx_delivered 差分（GW 写入地面网的交付总量，单一探针不分源终端）。全部序列统一 1 秒重采样桶（ST 53ms 与 GW 1s 原始节奏差 19 倍已对齐、缺失不填充）；高 RTT 链路管道效应存在秒级窗口错位，不直接相减。</div>
      </details>
    </div>
  </div>
  <div class="dama-grid">
    <div class="card">
      <h3>业务需求与队列 <span class="small muted">kbit 数据量</span></h3>
      <div id="c-dama-p6" class="dama-chart"></div>
      <div class="dama-note">期末积压 ≈ 期初积压 + 新增数据 − 实际出队数据；丢弃量单独统计。</div>
      <div class="dama-kv">本窗口丢弃量：<b>${Q.drop_total_kbit != null ? n2(Q.drop_total_kbit) : "暂无数据"} kbit</b>（红色柱，不重复计入等式）</div>
      <details class="dama-detail"><summary>详细说明</summary>
        <div>关系类型：${relTxt("approx")}（近似等式，1 秒桶求和含采样窗错位残差，如实展示不强行闭合）。积压＝queue_size.capacity.be（kbit，周期末）；新增＝before_sched.be（1 秒桶求和）；出队＝after_sched.total；丢弃＝queue_loss.capacity.be（原始值为比特，÷1000 折算 kbit，2026-10-22 定标登记），丢弃发生在入队判定处、不入等式避免双重计量。本图各终端（含动态新增 st3+）各为自身 BE 队列口径（图例分终端标注；SALOHA 接入终端无 DAMA 队列列、不显示）。</div>
      </details>
    </div>
    <div class="card">
      <h3>符号预算与剩余容量 <span class="small muted">Sym/帧</span></h3>
      <div id="c-dama-p7" class="dama-chart"></div>
      ${negBad}
      <div class="dama-note">剩余符号容量 = 可用预算 − 分配占用；负值保留并提示。${calcBudget != null ? `符号预算＝载波符号率 ${_fmtG(symMbaud)} Mbaud × 帧长 ${fms} ms（符号率＝返向带宽 ${_fmtG(bandMhz)} MHz ÷ (1＋滚降 ${_fmtG(ro)})），推算 ${_fmtN(calcBudget)} Sym/帧，当前实测 ${_fmtN(measBudget)}。` : "符号预算推算待配置数据（带宽/滚降未读取，不作推测）。"}</div>
      ${negN > 0 ? `<div class="dama-kv">本窗口负剩余 <b>${negN} 秒</b>，最小 <b>${n0(SB.negative_min)} Sym/帧</b></div>` : ""}
      <details class="dama-detail"><summary>详细说明</summary>
        <div>符号预算推算（数值均绑定当前配置与实测探针，不写死）：返向帧长 ${fms} ms（拓扑 return_duration）；返向带宽 ${_fmtG(bandMhz)} MHz（Standard 组 DAMA 载波）；滚降 ${_fmtG(ro)} → 载波符号率＝带宽 ÷ (1＋滚降)＝${_fmtG(symMbaud)} Mbaud（引擎 DvbChannel::computeBandplan 同式）→ 每帧符号预算＝符号率 × 帧长＝${_fmtN(calcBudget)}（向上取整，引擎 TerminalCategory::updateCarriersGroups 同式）。当前一个返向帧可用/可分配的符号数量＝实测 ${_fmtN(measBudget)} Sym/帧（standard.up/return_capacity.total.available，窗口末值）${budgetCmp ? "，" + budgetCmp : ""}；本帧尚未被分配占用的剩余＝实测 ${_fmtN(measRemain)} Sym/帧。</div>
        <div>关系类型：${relTxt("eq")}（剩余＝预算−占用；占用为计算值——引擎无独立占用探针）。预算/剩余＝standard.up/return_capacity.total.available / remaining（Symbols per frame，2026-10-22 量纲修复，原 Sym/s 标签系引擎错误）。本图为 GW Standard 组（DAMA 载波组）载波级容量，无逐终端探针；组内终端（拓扑 st_assignment 实测）：${stdSts.length ? stdSts.join("、") : "未采集"}——组内终端的分配共用同一符号池。负值为满载时隙取整边界，如实展示不作清洗；历史窗口大幅负值属修复前量纲错误遗留。Sym/帧与 Kbps 不同量纲，不得互算或相加。</div>
      </details>
    </div>
  </div>
  <div class="card mt">
    <h3>载波选择决策与资源池归属 <span class="small muted">引擎 v4 观测 · 原因码/组归属/对账</span></h3>
    ${carrierHtml}
  </div>
  ${st2Cfg.mode === "DAMA"
    ? `<div class="card mt"><h3>ST-2 · DAMA 模式 <span class="small muted">已并入逐终端主面板</span></h3>
       <div class="dama-note" style="padding:18px 16px">ST-2 已切换为 DAMA 接入（access_type=DAMA_RBDC），其终端申请（图 1）、CRA/RBDC 分配（图 2）、换算链（上图）、获配与实发（图 4）、发送与 GW 接收（图 5）、队列（图 6）曲线已并入上方面板，不再单列 SALOHA 对照卡。${st2Cfg.group === "Standard" ? "图 7 为 GW Standard 组载波级容量，ST-2 与 ST-1 同组（拓扑 st_assignment 实测），分配共用同一符号池。" : "图 7 为 GW Standard 组载波级容量，ST-2 所在载波组不在此图。"}</div></div>`
    : `<div class="card mt"><h3>ST-2 · SALOHA 对照 <span class="small muted">无 DAMA 机制，仅实发与 GW 侧对照</span></h3><div id="c-dama-st2" class="dama-chart"></div></div>`}
  <div class="card mt">
    <h3>调度事件明细 <span class="small muted">由探针区间计数与状态沿差分推导（终端过滤联动顶部选择）</span></h3>
    <div class="filters" style="gap:8px;margin-bottom:8px" id="dama-ev-filter">
      <select class="in-sel" onchange="_damaFilter.cls=this.value;damaEvRender()">
        <option value="all">全部类别</option><option value="RBDC">RBDC</option><option value="VBDC">VBDC</option><option value="分配">分配(TTP)</option><option value="数据">数据收发</option><option value="队列">队列</option><option value="容量">容量</option>
      </select>
      <select class="in-sel" onchange="_damaFilter.tp=this.value;damaEvRender()">
        <option value="all">全部类型</option><option value="申请">申请类</option><option value="分配">分配类</option><option value="数据">数据类</option><option value="容量">容量/异常</option>
      </select>
      <select class="in-sel" onchange="_damaFilter.win=this.value;damaEvRender()">
        <option value="all">${mState.range === "task" ? "自测试开始" : "整个窗口"}</option>
        <option value="1">最近 1 分钟</option><option value="5">最近 5 分钟</option><option value="15">最近 15 分钟</option>
      </select>
      <span class="xsmall muted" id="dama-ev-count"></span>
    </div>
    <div id="dama-ev-body"></div>
    <div class="xsmall muted mt">推导链：GW RBDC 请求参与沿 = rbdc.rbdc_request_number（每帧参与 RBDC 分配的非零请求终端数）1 秒桶和的 0↔非0 状态沿（秒级数值看图；非 CR 到达次数——引擎无逐终端 CR 到达探针，故不分终端）；
      终端申请速率变化 = request.rbdc 状态差分；TTP 接收沿 = ttp.received/assignment_kb 区间计数的状态沿（开始到达/停止/计划容量变化，连续量看图）；
      发送/接收沿 = 速率阈值 0↔非0 跳变；容量触底/队列积压 = 状态沿。点击表中终端名可仅看该终端。</div>
  </div>
  <details class="dama-detail card" style="margin-top:12px">
    <summary><b>类别与实现状态 · 口径规则</b></summary>
    <div style="margin-top:8px">${cats.map(catBadge).join("")}</div>
    <div style="margin-top:6px">VBDC 独立模块（按数据量请求，当前未启用）：NCC 累积待满足请求量（帧末快照）${n2(V.req_pending_last_kbit)} kbit（窗口峰值 ${n2(V.req_pending_max_kbit)} kbit、请求累计 ${n0(V.req_num_sum)} 次）；实际分配 ${n2(V.alloc_last_kbit)} kbit（窗口峰值 ${n2(V.alloc_max_kbit)} kbit）；等效分配速率仅在启用且具备真实分配数据时按实际窗口折算。源码审计：VBDC 为累加式请求（待满足量内部累加、分配后扣减、不足清零）；AVBDC 引擎未实现（枚举存在、处理分支缺失，收到即忽略）；FCA 未启用（fca=0）。</div>
    <div style="margin-top:6px">请求超时清零（引擎 v2，2026-10-26 安装实测生效）：v1 按 rbdc_timeout 定时器归零清除，受引擎既有 credit 补偿分支（RBDC 分配产生 credit→重置定时器）自持影响未生效——存量请求滞留。v2 改按「距上次真实 CR 的超帧数」判定（hereIsSAC 收到真实 CR 标记 last_cr，credit 分支不刷新、不构成自持回路）：实测受理后停发 CR 2~13 秒内自动清零——无业务时 RBDC 分配归零、总分配回落为 CRA、容量随之释放；非零需求时 CR 持续到达不会误清。</div>
    <div style="margin-top:6px">量纲规则：申请/分配为 Kbits/s（速率）或 Kbits（区间量）；容量池为 Symbols per frame（返向帧 26.5ms）；接收字节差分为 Kbps。不同量纲不互换、不叠加；不同统计口径不强行拼成等式；数据缺失显示未采集，不以 0 冒充；不隐藏负剩余等异常数据。</div>
    <div class="xsmall muted" style="margin-top:6px">${esc(cl.note || "")}</div>
  </details>`;
  p1(); p2(); p4(); p5(); p6(); p7(); chart2();
  window.__damaEvents = d.events || [];
  damaEvRender();
  const entSelEl = document.getElementById("dama-ent-sel");
  if (entSelEl && _damaFilter.ent && _damaFilter.ent !== "all") entSelEl.value = _damaFilter.ent;
}
function damaEvRender() {
  const el = document.getElementById("dama-ev-body");
  if (!el) return;
  const evts = (window.__damaEvents || []);
  // 窗口时间过滤
  const now = Date.now();
  let list = evts.filter(e => {
    if (_damaFilter.ent !== "all" && e.ent !== _damaFilter.ent) return false;
    if (_damaFilter.cls !== "all") {
      const clsHit = _damaFilter.cls === "数据" ? ["数据", "队列"].includes(e.cls) : e.cls === _damaFilter.cls;
      if (!clsHit) return false;
    }
    if (_damaFilter.tp !== "all") {
      const tp = e.type.includes("申请") || e.type.includes("CR") || e.type.includes("请求参与") ? "申请"
        : e.type.includes("TTP") ? "分配"
        : (e.type.includes("发送") || e.type.includes("收到") || e.type.includes("队列")) ? "数据" : "容量";
      if (tp !== _damaFilter.tp) return false;
    }
    if (_damaFilter.win !== "all") {
      const ts = new Date(String(e.ts).replace(" ", "T")).getTime();
      if (!isNaN(ts) && (now - ts) > _damaFilter.win * 60000) return false;
    }
    return true;
  });
  const MAX = 300;
  const rows = list.slice(-MAX).reverse().map(e => `
    <tr onclick="_damaFilter.ent='${esc(e.ent)}';const s=document.getElementById('dama-ent-sel');if(s)s.value='${esc(e.ent)}';damaEvRender()" style="cursor:pointer">
      <td class="small">${esc(e.ts)}</td><td><b>${esc(e.ent)}</b></td><td>${esc(e.cls)}</td>
      <td>${esc(e.type)}</td><td>${e.value == null ? "—" : esc(e.value)}</td><td class="muted small">${esc(e.unit || "")}</td>
      <td class="muted small" style="max-width:380px">${esc(e.note || "")}</td></tr>`).join("");
  el.innerHTML = `<table class="small" style="width:100%;border-collapse:collapse">
    <thead><tr><th>时间</th><th>终端</th><th>类别</th><th>事件</th><th>值</th><th>单位</th><th>推导链说明</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="muted" style="padding:16px">窗口内无匹配事件</td></tr>'}</tbody></table>`;
  const cnt = document.getElementById("dama-ev-count");
  if (cnt) cnt.textContent = `${list.length} 条` + (list.length > MAX ? `（仅显示最近 ${MAX} 条）` : "");
}

function reconDetail(d, meta, key, axis) {
  const s = (d.series || {})[key];
  if (!s) return;
  const vs = (s.v || []).filter(v => v != null);
  const st = RECON_LOG_HINT[key] || {};
  const stat = vs.length
    ? `窗口统计：样本 ${vs.length} 秒·峰值 ${_reconFmtNum(Math.max(...vs))} ${s.unit}·均值 ${_reconFmtNum(vs.reduce((a, b) => a + b, 0) / vs.length)} ${s.unit}` : "窗口内无样本";
  $("#modal-title").textContent = `指标详情 · ${s.name}`;
  $("#modal-body").innerHTML = `
    <b>性质：</b>${RECON_KIND_CN[s.kind] || s.kind}${s.kind === "derived" ? `（推算链：见来源探针与口径说明）` : ""}<br>
    <b>单位：</b>${esc(s.unit)} · <b>采样</b>：GW≈1 行/秒、ST≈53ms（1s 桶聚合：速率取均值、计数取求和）<br>
    <b>统计：</b>${esc(stat)}<br>
    <b>来源探针：</b>${esc(s.src)}<br>
    <b>口径：</b>${esc(s.note || "")}<br><br>
    ${st.ent ? `<button class="ghost" onclick="reconShowLog('${st.ent}','${esc(st.kw).replace(/'/g, "&#39;")}')">查看引擎日志摘录（${st.kw ? "关键字：" + esc(st.kw) : "尾部"}）</button>
    <div class="muted xsmall" style="margin-top:6px">${esc(st.desc || "")} · 摘录来自 ${st.ent === "gw6" ? "GW-6" : "ST"} 进程输出日志尾部 8MB，只读</div>` : ""}`;
  $("#modal-mask").classList.remove("hidden");
}

async function reconShowLog(ent, kw) {
  $("#modal-title").textContent = `引擎日志摘录 · ${ent === "gw6" ? "GW-6" : ent.toUpperCase()}${kw ? " · “" + kw + "”" : ""}`;
  $("#modal-body").textContent = "读取中…（只扫尾部 8MB，大文件可能数秒）";
  $("#modal-mask").classList.remove("hidden");
  try {
    const d = await getJSON(`/api/monitor/enginelog?entity=${ent}&limit=60&q=${encodeURIComponent(kw || "")}`);
    $("#modal-body").textContent =
      `文件: ${d.file}\n扫描: 尾部 ${d.tail_bytes / 1024 / 1024}MB / ${d.scanned_lines} 行 · 关键字: "${d.keyword || "(无)"}" · 结果 ${d.lines.length} 行（时间正序，最多 60）\n${d.note}\n` +
      "─".repeat(60) + "\n" + (d.lines.length ? d.lines.join("\n") : "（尾部窗口内无匹配行——不代表全文件无；关键字见口径表各指标）");
  } catch (e) {
    $("#modal-body").textContent = `读取失败：${e.message}\n（进程日志 /tmp/opensand-launch-*.log 由特权代理在实体启动时创建，实体重启前的旧日志已轮转）`;
  }
}


window.toggleSel = toggleSel; window.doCompare = doCompare; window.doExport = doExport;
window.viewHistory = viewHistory; window.viewDiagnostics = viewDiagnostics;
window.loadProbe = loadProbe; window.showRaw = showRaw;
window.doStart = doStart; window.doStop = doStop; window.doStopAll = doStopAll; window.doInitNetns = doInitNetns; window.doRestart = doRestart; window.showEntityLog = showEntityLog; window.gotoTestTask = gotoTestTask; window.setReconMode = setReconMode;
window.renderWarmupCard = renderWarmupCard; window.warmupStart = warmupStart; window.warmupShowLog = warmupShowLog;
window.refreshReadyLight = refreshReadyLight; window.onWarmupStateChange = onWarmupStateChange;
window.viewParams = viewParams; window.viewTesting = viewTesting; window.viewRecords = viewRecords;
window.setTask = setTask; window.setProto = setProto; window.setUdpSize = setUdpSize; window.setTcpSize = setTcpSize; window.startTest = startTest; window.stopTest = stopTest; window.testSelChange = testSelChange; window.swapTestDir = swapTestDir; window.setDur = setDur; window.setDirMode = setDirMode; window.setMTopo = setMTopo; window.toggleMSt = toggleMSt; window.cancelLaunch = cancelLaunch; window.showNote = showNote;
window.viewMonitor = viewMonitor; window.loadMonitorData = loadMonitorData; window.loadMonMod = loadMonMod;
window.renderMonModBody = renderMonModBody; window.renderMonFilters = renderMonFilters; window.setMonitorAuto = setMonitorAuto; window.mState = mState;
window.monApplyTime = monApplyTime; window.monRestoreRange = monRestoreRange; window.monToggleExport = monToggleExport;
window.monExpChk = monExpChk; window.monExpSelAll = monExpSelAll; window.monDoExportCsv = monDoExportCsv; window.monDoExportPng = monDoExportPng;
window.pcToggleEntity = pcToggleEntity; window.pcSetType = pcSetType; window.pcSetDraft = pcSetDraft; window.pcDiscard = pcDiscard;
window.pcToggleAcc = pcToggleAcc; window.pcSetAccMode = pcSetAccMode; window.pcAccRowSwitch = pcAccRowSwitch;
window.pcApply = pcApply; window.pcConfirmWrite = pcConfirmWrite; window.pcSetRaEnum = pcSetRaEnum;
window.pcBackupDiff = pcBackupDiff; window.pcRestoreBackup = pcRestoreBackup; window.pcState = pcState;
window.pcLoadBackupsOf = pcLoadBackupsOf;
window.pcCarrierOpenLink = pcCarrierOpenLink; window.pcCarrierBackToEntry = pcCarrierBackToEntry;
window.pcCarrierToggleSel = pcCarrierToggleSel; window.caSetDraft = caSetDraft;
window.pcCarrierWfToggle = pcCarrierWfToggle; window.pcCarrierWfAll = pcCarrierWfAll;
window.pcCarrierBackupsHtml = pcCarrierBackupsHtml; window.pcLoadCarrierBackups = pcLoadCarrierBackups;
window.pcCarrierBackupDiff = pcCarrierBackupDiff; window.pcCarrierRestore = pcCarrierRestore;
window.resetHistFilters = resetHistFilters; window.pState = pcState;
window.renderReconBody = renderReconBody; window.reconDetail = reconDetail; window.reconShowLog = reconShowLog; window._reconUrl = _reconUrl;
window.renderDamaBody = renderDamaBody; window.damaEvRender = damaEvRender; window._damaFilter = _damaFilter;
window.addEventListener("hashchange", route);
// resize：主图表数组 + 对账模块图表一起自适应（reconCharts 由 renderReconBody 维护）
window.addEventListener("resize", () => {
  charts.forEach(c => c.resize());
  (mState.reconCharts || []).forEach(c => { try { c.resize(); } catch (e) {} });
});
window.addEventListener("DOMContentLoaded", () => {
  document.getElementById("pv-entity") && (document.getElementById("pv-entity").onchange = buildMetricSel);
  refreshLights(); setInterval(refreshLights, 15000); route();
});
