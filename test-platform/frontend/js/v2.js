/* OpenSAND V2.1 网管前端 — 纯原生 JS + ECharts，数据全部来自后端只读接口
   架构：顶部全局状态栏 + 左侧功能导航（8 项）+ 中央主工作区
   页面：运行总览（含卫星链路拓扑）/ 运行监控 / 终端管理 / 信道管理 / DAMA·MF-TDMA / 测试管理 / 运行诊断
   数据红线：缺失显示"未采集"，不以 0 冒充；不使用任何静态模拟数据 */
(function () {
  "use strict";

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const app = {
    range: 15,
    route: "overview",
    timer: null,
    readyTimer: null,
    clockTimer: null,
    charts: [],
    terminals: [],
    events: [],
    tasks: [],
    slots: null,
    slotChart: null,
    slotSelectedTs: null,
    slotFilter: { tal: "all", phy: "all" },
    termSelected: "st1",
    monData: null,
    /* V2.2 DAMA 五标签状态（docs/DAMA_UI/02 §四）→ V2.2.7：damaResTab 子标签状态随选择器删除 */
    damaTab: "overview",
    damaTermSelected: null,
    damaRowOpen: null,
    damaCharts: {},
    damaData: null,
    damaRaw: null,
    monData: null,
    monChartKeys: {},
  };

  const ROUTES = {
    overview: { label: "运行总览", render: renderOverview },
    monitor: { label: "运行监控", render: renderMonitor },
    terminals: { label: "终端管理", render: renderTerminals },
    channels: { label: "信道管理", render: renderChannels },
    dama: { label: "DAMA · MF-TDMA", render: renderDama },
    testing: { label: "测试管理", render: renderTesting },
    video: { label: "视频链路对比", render: () => window.__v2RenderVideo && window.__v2RenderVideo() },   /* P4-V1 纯新增页（模块 v2-video.js） */
    diag: { label: "运行诊断", render: renderDiag },
  };
  const PALETTE = ["#2563EB", "#0F9D8F", "#D97706", "#7C3AED", "#DC2626", "#64748B"];

  /* ---------------- helpers ---------------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function isNum(v) { return v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v)); }
  function num(v, d) {
    if (!isNum(v)) return "未采集";
    const n = Number(v);
    const digits = d === undefined ? (Math.abs(n) >= 100 ? 0 : 2) : d;
    return n.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  }
  function numHtml(v, d) {
    return isNum(v) ? num(v, d) : '<span class="text-muted">未采集</span>';
  }
  function kbps(v, d) {
    if (!isNum(v)) return "未采集";
    return num(v, d === undefined ? 1 : d) + " kbps";
  }
  function tsShort(ts) {
    if (!ts) return "--:--:--";
    const s = String(ts);
    return s.length >= 19 ? s.slice(11, 19) : s;
  }
  function parseTs(ts) {
    return new Date(String(ts).replace(" ", "T")).getTime();
  }
  function fmtClock(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function ageText(sec) {
    if (!isNum(sec)) return "—";
    const s = Number(sec);
    if (s < 1) return "<1 s";
    if (s < 60) return `${Math.round(s)} s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    return `${(s / 3600).toFixed(1)} h`;
  }
  function levelBadge(level) {
    const l = String(level || "INFO").toUpperCase();
    let cls = "badge-info";
    if (l.indexOf("ERROR") >= 0 || l.indexOf("CRIT") >= 0) cls = "badge-err";
    else if (l.indexOf("WARN") >= 0) cls = "badge-warn";
    else if (l.indexOf("OK") >= 0 || l.indexOf("PASS") >= 0) cls = "badge-ok";
    return `<span class="badge ${cls}">${esc(l)}</span>`;
  }
  function stateBadge(text) {
    let cls = "badge-mute";
    if (text === "已入网" || text === "运行中" || text === "pass") cls = "badge-ok";
    else if (text && text.indexOf("未确认") >= 0) cls = "badge-warn";
    else if (text === "离线" || text === "fail") cls = "badge-err";
    return `<span class="badge ${cls}">${esc(text || "未知")}</span>`;
  }
  async function api(path, opts) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    try {
      const res = await fetch(path, Object.assign({ cache: "no-store", signal: ctl.signal }, opts || {}));
      const data = await res.json().catch(() => ({ error: "响应不是 JSON" }));
      if (!res.ok || (data && data.error)) throw new Error((data && data.error) || `HTTP ${res.status}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  async function postJSON(path, body) {
    return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  }
  function toast(msg, isErr) {
    const el = $("#v2-toast");
    el.textContent = msg;
    el.className = "v2-toast show" + (isErr ? " err" : "");
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = "v2-toast"; }, 3600);
  }
  function setUpdated(txt) {
    $("#v2-updated").textContent = "更新 " + (txt || fmtClock(new Date()));
  }
  function pageHead(title, desc, meta) {
    return `<div class="v2-page-head">
      <div><div class="v2-page-title">${esc(title)}</div><div class="v2-page-desc">${desc}</div></div>
      <div class="v2-page-meta">${meta || ""}</div>
    </div>`;
  }
  function card(title, body, sub, extra) {
    return `<section class="card">
      <div class="card-head"><div class="card-title"><span class="bar"></span>${esc(title)}
        ${sub ? `<span class="card-sub">${sub}</span>` : ""}</div>${extra || ""}</div>
      <div class="card-body">${body}</div>
    </section>`;
  }
  function startPoll(fn, ms) {
    stopPoll();
    fn();
    app.timer = setInterval(() => {
      if (!document.hidden) fn();
    }, ms);
  }
  function stopPoll() {
    if (app.timer) { clearInterval(app.timer); app.timer = null; }
  }
  function disposeCharts() {
    app.charts.forEach((c) => { try { c.dispose(); } catch (e) {} });
    app.charts = [];
    app.slotChart = null;
    app.damaCharts = {};   // V2.2：DAMA 页内图表注册表随路由销毁同步清空
  }
  function disposeSlotChart() {
    const c = app.slotChart;
    if (c) {
      try { c.dispose(); } catch (e) {}
      const i = app.charts.indexOf(c);
      if (i >= 0) app.charts.splice(i, 1);
      app.slotChart = null;
    }
  }
  function mkChart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    const c = echarts.init(el);
    app.charts.push(c);
    return c;
  }
  function baseLineOption(series, opt) {
    const o = opt || {};
    const hasLegend = series.length > 1 || o.legend;
    return {
      animation: false,
      grid: { left: 58, right: 20, top: o.gridTop != null ? o.gridTop : (hasLegend ? 40 : 26), bottom: 34 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: "#9fb3c8" } },
        backgroundColor: "rgba(15,33,52,.92)",
        borderWidth: 0,
        textStyle: { color: "#e8f1fa", fontSize: 11 },
        formatter: (params) => {
          if (!params || !params.length) return "";
          const t = new Date(params[0].value[0]);
          const head = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}`;
          return head + params.map((p) => `<br/>${p.marker}${p.seriesName}: <b>${isNum(p.value[1]) ? num(p.value[1], 2) : "未采集"}</b>${o.unit || ""}`).join("");
        },
      },
      legend: hasLegend ? {
        top: o.legendTop != null ? o.legendTop : 6, right: 8, itemWidth: 13, itemHeight: 8, itemGap: 14,
        data: series.map((s) => s.name),   // 显式声明（随系列动态增删；ECharts 自动派生时 getOption 不可测）
        textStyle: { fontSize: 11.5, color: "#64748b" },
      } : undefined,
      xAxis: {
        type: "time",
        axisLine: { lineStyle: { color: "#dbe4ee" } },
        axisTick: { show: false },
        axisLabel: { color: "#8aa0b8", fontSize: 10.5, hideOverlap: true, formatter: (v) => {
          const d = new Date(v);
          return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        } },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value",
        name: o.unit || "",
        nameTextStyle: { color: "#8aa0b8", fontSize: 10.5, padding: [0, 0, 0, -20] },
        axisLabel: { color: "#8aa0b8", fontSize: 10.5 },
        splitLine: { lineStyle: { color: "#eef2f7" } },
        min: o.min,
        max: o.max,
        scale: o.scale,
      },
      toolbox: o.toolbox ? monBrushToolbox() : undefined,
      dataZoom: o.zoom ? [{ type: "inside", throttle: 60 }] : undefined,
      series: series.map((s, i) => {
        const color = s.color || PALETTE[i % PALETTE.length];
        return {
          name: s.name,
          type: "line",
          showSymbol: false,
          smooth: false,
          connectNulls: false,
          step: s.step ? "end" : false,
          opacity: s.opacity != null ? s.opacity : undefined,
          lineStyle: { width: s.lineWidth != null ? s.lineWidth : 1.9, color, type: s.dashed ? "dashed" : "solid" },
          itemStyle: { color },
          areaStyle: s.area ? {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: hexA(color, 0.20) },
              { offset: 1, color: hexA(color, 0.01) },
            ]),
          } : undefined,
          data: (s.ts || []).map((t, j) => [parseTs(t), s.v ? s.v[j] : null]),
        };
      }),
    };
  }
  function hexA(hex, alpha) {
    const h = hex.replace("#", "");
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  function seriesOf(dama, ent, key) {
    const s = dama && dama.series && dama.series[ent] && dama.series[ent][key];
    return s && s.ts && s.ts.length ? s : null;
  }
  function gwSeries(dama, key) { return seriesOf(dama, "gw", key); }
  function lastVal(s) {
    if (!s || !s.v || !s.v.length) return null;
    for (let i = s.v.length - 1; i >= 0; i--) if (s.v[i] !== null && s.v[i] !== undefined) return s.v[i];
    return null;
  }
  function mergeSum(parts) {
    const map = new Map();
    parts.forEach((p) => {
      if (!p || !p.ts) return;
      p.ts.forEach((t, i) => {
        const cur = map.get(t);
        const val = p.v ? p.v[i] : null;
        if (val === null || val === undefined) return;
        map.set(t, (cur || 0) + Number(val));
      });
    });
    const ts = Array.from(map.keys()).sort();
    return { ts, v: ts.map((t) => map.get(t)) };
  }
  function openModal(title, body, foot) {
    $("#v2-modal-title").textContent = title;
    $("#v2-modal-body").innerHTML = body;
    $("#v2-modal-foot").innerHTML = foot || '<button class="v2-btn" id="modal-ok">关闭</button>';
    $("#v2-modal-mask").classList.add("show");
    const ok = $("#modal-ok");
    if (ok) ok.onclick = closeModal;
  }
  function closeModal() { $("#v2-modal-mask").classList.remove("show"); }
  function confirmModal(title, text, onOk, okLabel) {
    openModal(title, `<div style="font-size:13.5px;line-height:1.8;color:var(--ink-2)">${text}</div>`,
      `<button class="v2-btn" id="modal-cancel">取消</button><button class="v2-btn v2-btn-primary" id="modal-yes">${esc(okLabel || "确认执行")}</button>`);
    $("#modal-cancel").onclick = closeModal;
    $("#modal-yes").onclick = () => { closeModal(); onOk(); };
  }
  function kv(rows) {
    return `<div class="modal-kv">${rows.map((r) => `<div class="k">${esc(r[0])}</div><div class="v">${r[1]}</div>`).join("")}</div>`;
  }

  /* ---------------- global chrome ---------------- */
  function updateClock() {
    const d = new Date();
    $("#v2-clock").textContent = fmtClock(d);
  }
  function entityChipCls(e) {
    if (!e || !e.running) return "bad";
    if (!e.netns_ok) return "warn";
    const age = e.csv ? e.csv.age_s : null;
    return (isNum(age) && age < 60) ? "ok" : "warn";
  }
  async function updateReady() {
    try {
      const cs = await api("/api/console/status");
      const ents = cs.entities || [];
      const running = ents.filter((e) => e.running && e.netns_ok).length;
      const fresh = ents.filter((e) => e.running && e.csv && isNum(e.csv.age_s) && e.csv.age_s < 60).length;
      const el = $("#v2-ready");
      el.classList.remove("ok", "warn", "bad");
      if (running === ents.length && fresh === ents.length) {
        el.classList.add("ok"); $("#v2-ready-text").textContent = "系统就绪";
      } else if (running > 0) {
        el.classList.add("warn"); $("#v2-ready-text").textContent = `${running}/${ents.length} 运行 · ${fresh} 新鲜`;
      } else {
        el.classList.add("bad"); $("#v2-ready-text").textContent = "实体未运行";
      }
      // 顶栏四实体 chips
      const dirMap = {};
      ents.forEach((e) => { dirMap[e.conf_dir] = e; });
      $$(".v2-top-chip").forEach((chip) => {
        const ent = dirMap[chip.dataset.ent];
        chip.classList.remove("ok", "warn", "bad");
        chip.classList.add(entityChipCls(ent));
        chip.title = ent ? `${ent.display} · ${ent.running ? "PID " + ent.pid : "未运行"} · CSV ${ageText(ent.csv && ent.csv.age_s)}前` : "未知";
      });
    } catch (e) {
      $("#v2-ready").classList.add("bad");
      $("#v2-ready-text").textContent = "后端不可达";
    }
  }
  function updateNav() {
    $$("#v2-nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === app.route));
  }
  function navigate() {
    const h = (location.hash || "").replace(/^#\/?/, "");
    app.route = ROUTES[h] ? h : "overview";
    disposeCharts();
    stopPoll();
    if (window.__v2PortDispose) window.__v2PortDispose();  // V2.1 port：释放迁入模块的图表实例
    if (window.__v2VideoDispose) window.__v2VideoDispose();  /* P4-V1：停视频帧拉取/轮询定时器，防旧标签页持续占用线程池 */
    updateNav();
    $("#v2-crumb-current").textContent = ROUTES[app.route].label;
    ROUTES[app.route].render();
  }
  function bindChrome() {
    window.addEventListener("hashchange", navigate);
    $("#v2-modal-close").onclick = closeModal;
    $("#v2-modal-mask").addEventListener("click", (e) => { if (e.target.id === "v2-modal-mask") closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
    $("#v2-refresh").onclick = () => navigate();
    $("#v2-range").onchange = (e) => {
      app.range = Number(e.target.value);
      navigate();
    };
    let rzT = null;
    window.addEventListener("resize", () => {
      clearTimeout(rzT);
      rzT = setTimeout(() => {
        app.charts.forEach((c) => { try { c.resize(); } catch (e) {} });
        if (termTrendChart) { try { termTrendChart.resize(); } catch (e) {} }   // fix 2026-11-14 终端走势图自适应
      }, 120);
    });
  }

  /* ================= 模式显示（v6 修正保留） ================= */
  function modeBadge(m) {
    const f = m && m.freshness, v = m && m.value;
    if (f === "stale") return { text: "状态数据过期", cls: "badge-warn", tone: "stale" };
    if (v === "multicarrier" && f === "fresh") return { text: "多载波模式", cls: "badge-ok", tone: "multicarrier" };
    if (v === "single" && f === "fresh") return { text: "单载波模式", cls: "badge-mute", tone: "single" };
    return { text: "模式未知", cls: "badge-mute", tone: "unknown" };
  }
  function modeNotice(m) {
    const b = modeBadge(m), f = m && m.freshness, v = m && m.value;
    const age = m && m.age_s != null ? num(m.age_s, 1) : "?";
    if (b.tone === "stale") return `当前状态数据过期（GW CSV 更新于 ${age}s 前，阈值 ${m && m.stale_after_s || 2}s）：模式与物理载波显示暂不可信，待数据恢复后自动重判。`;
    if (b.tone === "multicarrier") return `当前会话为多载波返向（GW 会话表头含 rx_from_sat_phy 探针列）。allocated_phy_carrier_id / phy_carrier_switch_count 为引擎 buildTtpMulticarrier 分支真实输出。波形组（carrier_group_id）仍真实存在，不要与物理载波混淆。`;
    if (b.tone === "single") return `当前会话为单载波返向（表头含 ttp 列而无 rx_from_sat_phy 列）。引擎仅在多载波 buildTtpMulticarrier 分支写物理载波探针，单载波下这些探针不产生数据。波形组（carrier_group_id）仍真实存在，不要与物理载波混淆。`;
    return `会话模式未知（表头缺少判别列或 CSV 未生成）：物理载波显示暂不可用。`;
  }
  function modeExhaustInfo(m) {
    const b = modeBadge(m);
    if (b.tone === "stale") return "状态数据过期，容量耗尽计数暂不可信。";
    if (b.tone === "multicarrier") return "容量耗尽计数来自多载波容量截断路径（引擎真实输出）。";
    if (b.tone === "single") return "容量耗尽计数仅在多载波截断路径产生，单载波会话未采集。";
    return "容量耗尽计数口径待会话模式判定。";
  }
  function modeNoteFallback() {
    return "会话模式未判定：物理载波显示暂不可用。";
  }

  /* ================= 拓扑 DOM（总览/拓扑页共用；fix 2026-11-09 TerminalLifecycle：ST 节点动态布局） ================= */
  function topoCanvasHTML() {
    return `<div class="topo-canvas" id="topo-canvas">
      <div class="topo-grid"></div>
      <svg class="topo-svg" id="topo-svg" viewBox="0 0 1000 560" preserveAspectRatio="none">
        <line id="link-sat-gw" class="topo-link" x1="500" y1="100" x2="500" y2="245"/>
        <line class="topo-link-hit" data-link="sat-gw" x1="500" y1="100" x2="500" y2="245"/>
      </svg>
      <div class="topo-node sat" data-node="sat" style="left:50%;top:15%">
        <div class="topo-node-box"><div class="node-icon">SAT</div><div class="node-name">SAT-0</div><div class="node-role">透明转发卫星</div><div class="node-state" id="node-sat-state">检查中</div></div>
      </div>
      <div class="topo-node gw" data-node="gw" style="left:50%;top:45%">
        <div class="topo-node-box"><div class="node-icon">GW</div><div class="node-name">GW-6</div><div class="node-role">网关 · DAMA 主控</div><div class="node-state" id="node-gw-state">检查中</div></div>
      </div>
      <div id="topo-st-zone"></div>
      <div class="topo-label" id="label-sat-gw" style="left:50%;top:31%">馈电链路</div>
      <div class="topo-legend"><span><i style="background:#2ea36b"></i>链路正常</span><span><i style="background:#e2a03c"></i>部分异常</span><span><i style="background:#dc5b5b"></i>不可用</span></div>
    </div>`;
  }
  /* 动态 ST 节点：按实体集合均分布局（TerminalLifecycle doc 06）；与后端实体发现同源 */
  function rebuildTopoStNodes(sts) {
    const zone = document.getElementById("topo-st-zone");
    if (!zone) return;
    const svg = document.getElementById("topo-svg");
    if (!svg) return;
    svg.querySelectorAll("line[data-dyn-link]").forEach((n) => n.remove());
    zone.innerHTML = "";
    const n = sts.length;
    if (!n) return;
    sts.forEach((e, i) => {
      const xp = ((i + 1) / (n + 1)) * 100;          // 百分比横向均分
      const sx = 10 * xp;                             // viewBox 1000 宽换算
      const key = e.conf_dir, disp = e.display || key.toUpperCase();
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("id", `link-gw-${key}`);
      line.setAttribute("class", "topo-link");
      line.setAttribute("data-dyn-link", "1");
      line.setAttribute("x1", "500"); line.setAttribute("y1", "268");
      line.setAttribute("x2", String(sx)); line.setAttribute("y2", "425");
      svg.appendChild(line);
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "line");
      hit.setAttribute("class", "topo-link-hit");
      hit.setAttribute("data-link", `gw-${key}`);
      hit.setAttribute("data-dyn-link", "1");
      hit.setAttribute("x1", "500"); hit.setAttribute("y1", "268");
      hit.setAttribute("x2", String(sx)); hit.setAttribute("y2", "425");
      svg.appendChild(hit);
      const node = document.createElement("div");
      node.className = "topo-node st";
      node.dataset.node = key;
      node.style.left = xp + "%"; node.style.top = "79%";
      node.innerHTML = `<div class="topo-node-box"><div class="node-icon">ST</div><div class="node-name">${esc(disp)}</div><div class="node-role">DVB-RCS2 终端</div><div class="node-state" id="node-${key}-state">检查中</div></div>`;
      zone.appendChild(node);
      const label = document.createElement("div");
      label.className = "topo-label";
      label.id = `label-gw-${key}`;
      label.style.left = (50 + xp) / 2 + "%"; label.style.top = "63%";
      label.textContent = "前向 / 返向";
      zone.appendChild(label);
    });
  }
  /* V2.2.2 修复 4：reg = /api/v2/terminal-registry（既有端点，终端管理页同源）——节点弹层补齐注册表一致的
     MAC 与 IP（dev/emu/tap）；节点/链路/状态本身已按实体目录发现动态（rebuildTopoStNodes），本轮零改动。 */
  function renderTopologyState(cs, term, ch, reg) {
    const emap = {};
    (cs.entities || []).forEach((e) => { emap[e.conf_dir] = e; });
    const tmap = {};
    (term.terminals || []).forEach((t) => { tmap[t.key] = t; });
    const rmap = {};
    ((reg && reg.active) || []).forEach((r) => { rmap[r.terminal_key] = r; });
    const state = (e) => {
      if (!e || !e.running) return { dot: "dot-red", text: "未运行", cls: "bad" };
      if (!e.netns_ok) return { dot: "dot-amber", text: "netns 异常", cls: "warn" };
      // SAT 实体不产出探针样本（sat0_0.csv 仅表头），CSV 新鲜度判据不适用——
      // 与 warmup 判据口径对齐：SAT 只看进程运行 + netns 正常
      if (e.kind === "sat") return { dot: "dot-green", text: "运行", cls: "ok" };
      const age = e.csv ? e.csv.age_s : null;
      if (isNum(age) && age < 60) return { dot: "dot-green", text: `运行 · CSV ${ageText(age)}`, cls: "ok" };
      return { dot: "dot-amber", text: `运行 · CSV ${ageText(age)}`, cls: "warn" };
    };
    const sat = emap["sat"], gw = emap["gw"];
    const sSat = state(sat), sGw = state(gw);
    // fix 2026-11-09 TerminalLifecycle：ST 节点集合来自后端实体发现（动态增删自动反映）
    const stEnts = (cs.entities || []).filter((e) => e.kind === "st");
    rebuildTopoStNodes(stEnts);
    [["sat", sSat], ["gw", sGw]].forEach(([k, s]) => {
      const el = document.getElementById(`node-${k}-state`);
      if (el) el.innerHTML = `<span class="status-dot ${s.dot}" style="display:inline-block;margin-right:5px"></span>${esc(s.text)}`;
    });
    stEnts.forEach((e) => {
      const el = document.getElementById(`node-${e.conf_dir}-state`);
      const s = state(e);
      if (el) el.innerHTML = `<span class="status-dot ${s.dot}" style="display:inline-block;margin-right:5px"></span>${esc(s.text)}`;
      const node = document.querySelector(`.topo-node[data-node=${e.conf_dir}]`);
      if (node) node.classList.toggle("acting", !!(tmap[e.conf_dir] && tmap[e.conf_dir].online === "已入网"));
    });

    const linkState = (a, b, extraOk) => {
      if (a.cls === "bad" || b.cls === "bad") return "bad";
      if (a.cls === "warn" || b.cls === "warn") return "warn";
      if (extraOk === false) return "warn";
      return "ok";
    };
    const l1 = linkState(sSat, sGw);
    const stLinkVals = {};
    stEnts.forEach((e) => {
      stLinkVals[e.conf_dir] = linkState(sGw, state(e), tmap[e.conf_dir] && tmap[e.conf_dir].online === "已入网");
    });
    const linkApply = [["sat-gw", l1]].concat(stEnts.map((e) => ["gw-" + e.conf_dir, stLinkVals[e.conf_dir]]));
    linkApply.forEach(([k, v]) => {
      const el = document.getElementById(`link-${k}`);
      if (el) el.setAttribute("class", "topo-link " + v);
      const lb = document.getElementById(`label-${k}`);
      if (lb) lb.textContent = (k === "sat-gw" ? "馈电链路 · " : "前向 / 返向 · ") + (v === "ok" ? "正常" : v === "warn" ? "部分异常" : "不可用");
    });

    /* 拓扑页「实体状态 / 链路判据」两块侧栏已随独立页移除（总览内嵌画布替代）：
       entHtml/linkRows 死代码清理，l1/stLinkVals 仅供链路颜色与弹层使用。 */

    $$(".topo-node").forEach((node) => {
      node.onclick = () => {
        const k = node.dataset.node;
        const e = emap[k] || emap[k === "sat" ? "sat" : k === "gw" ? "gw" : k];
        const t = tmap[k];
        const r = rmap[k] || {};
        const extra = t ? [
          ["入网状态", t.online], ["终端 MAC", esc(t.mac || r.mac_address || "未采集")],
          ["终端 IP（dev）", esc(r.dev_ip || "未采集")],
          ["emu · tap IP", esc((r.emu_ip || "—") + " · " + (r.tap_ip || "—"))],
          ["工作载波组", esc(t.carrier_group_label || "未采集")],
          ["C/N", isNum(t.cn_db) ? num(t.cn_db, 2) + " dB" : "未采集"],
          ["总分配 / TTP", `${kbps(t.allocated_kbps, 0)} / ${kbps(t.ttp_rate_kbps, 0)}`],
        ] : [["入网状态", "不适用（卫星/网关）"]];
        openModal(`${e ? e.display : k.toUpperCase()} 详情`, kv([
          ["实体", e ? esc(e.display) : "—"],
          ["运行状态", e && e.running ? `运行中（PID ${esc(e.pid)}）` : "未运行"],
          ["网络命名空间", e ? `${esc(e.netns)} ${e.netns_ok ? "正常" : "异常"}` : "—"],
          ["启动时间", e ? esc(e.start_time || "—") : "—"],
          ["探针 CSV", e && e.csv ? `${esc(e.csv.path)}（${ageText(e.csv.age_s)} 前）` : "—"],
        ].concat(extra)) + `<div class="modal-note">节点状态来自后端 /api/console/status 的进程、netns 与 CSV mtime 实测；未运行不显示为在线。</div>`);
      };
    });
    $$("[data-link]").forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.link;
        const cn = (ch.forward && ch.forward.cn_by_st) || {};   // V2.2.2 修复 F9：原拼写 foreward 与 API 实际字段不符，链路弹层 C/N 恒显未采集
        let rows;
        if (k === "sat-gw") {
          rows = [
            ["链路", "SAT-0 ↔ GW-6（馈电）"], ["状态", l1 === "ok" ? "正常" : l1 === "warn" ? "部分异常" : "不可用"],
            ["上行 C/N（GW 发射段）", isNum(ch.gateway_cn_db) ? num(ch.gateway_cn_db, 2) + " dB" : "未采集"],
            ["时延", "125 ms（phy.delay 探针）"],
          ];
        } else {
          // fix 2026-11-09 TerminalLifecycle：动态终端链路弹层（gw-<conf_dir>）
          const stKey = k.startsWith("gw-") ? k.slice(3) : k;
          const ent = emap[stKey] || {};
          const lv = stLinkVals[stKey];
          rows = [
            ["链路", `GW-6 ↔ ${ent.display || stKey.toUpperCase()}`],
            ["状态", lv === "ok" ? "正常" : lv === "warn" ? "部分异常" : "不可用"],
            [`前向 C/N（${ent.display || stKey.toUpperCase()} 接收）`, isNum(cn[stKey]) ? num(cn[stKey], 2) + " dB" : "未采集"],
            ["终端入网", tmap[stKey] ? tmap[stKey].online : "未知"],
          ];
        }
        openModal("链路详情", kv(rows) + `<div class="modal-note">链路颜色判据：两端进程运行、netns 正常、CSV 新鲜（<60 s），终端链路还要求"已入网"。任一条件不满足按真实状态降级。</div>`);
      };
    });
  }

  /* ================= 1. 运行总览 ================= */
  function renderOverview() {
    $("#v2-main").innerHTML = pageHead("运行总览",
      "全网运行态势：核心 KPI、卫星链路拓扑、实时事件与业务资源概览。所有数值来自实时探针 CSV，缺失标注“未采集”。",
      "刷新周期 5 s · 1 秒桶")
      + `<div class="kpi-row" id="ov-kpi4"><div class="empty" style="grid-column:1/-1">加载中…</div></div>
        <div class="ov-mid">
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>卫星链路拓扑<span class="card-sub">前向 / 返向方向 · 点击查看详情</span></div>
              <div class="chart-head-info" id="ov-topo-summ"></div></div>
            <div class="card-body">${topoCanvasHTML()}</div>
          </section>
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>实时事件<span class="card-sub">logon · 载波切换 · MODCOD · 告警</span></div>
              <span class="card-link" onclick="location.hash='#/diag'">运行诊断 ›</span></div>
            <div class="card-body"><div class="event-list" id="ov-events"><div class="empty">加载中…</div></div></div>
          </section>
        </div>
        <div class="ov-bottom">
          <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>前向业务吞吐<span class="card-sub">GW 调度后发送</span></div><div class="chart-head-info" id="ov-fwd-info"></div></div><div class="card-body"><div class="chart" id="ov-fwd-chart"></div></div></section>
          <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>返向业务吞吐<span class="card-sub">GW calcDeliver 接收</span></div><div class="chart-head-info" id="ov-ret-info"></div></div><div class="card-body"><div class="chart" id="ov-ret-chart"></div></div></section>
          <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>终端业务状态<span class="card-sub">实发 / 接收 / 队列</span></div><span class="card-link" onclick="location.hash='#/terminals'">终端管理 ›</span></div><div class="card-body" id="ov-sts"><div class="empty">加载中…</div></div></section>
          <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>DAMA 资源摘要<span class="card-sub">申请 / 受理 / 获配</span></div><span class="card-link" onclick="location.hash='#/dama'">DAMA 详情 ›</span></div><div class="card-body" id="ov-dama"><div class="empty">加载中…</div></div></section>
        </div>`;
    startPoll(loadOverview, 5000);
  }

  async function loadOverview() {
    try {
      const r = app.range;
      // 第一阶段：快速接口（状态/终端/时隙/信道）——KPI、拓扑、终端/事件骨架先上屏
      const [cs, term, slots, ch, reg] = await Promise.all([
        api("/api/console/status"),
        api(`/api/v2/terminals?range=${r}`),
        api("/api/v2/slots"),
        api(`/api/v2/channels?range=${r}`),
        api("/api/v2/terminal-registry").catch(() => null),   // V2.2.2：总览拓扑卡节点弹层 IP 同源注册表
      ]);
      app.terminals = term.terminals || [];
      app.slots = slots;
      let events = app.events;
      api(`/api/v2/events?limit=${r > 15 ? 60 : 40}&minutes=${r}`)
        .then((ev) => {
          if (app.route !== "overview") return;
          app.events = ev.events || [];
          renderOverviewKpi4(cs, term, slots, app.events);
          renderOverviewEvents(app.events);
        }).catch(() => {});
      renderOverviewKpi4(cs, term, slots, events);
      renderTopologyState(cs, term, ch, reg);
      renderOverviewTopoSummary(ch, term);
      renderOverviewSts(term);
      // 第二阶段：慢接口（全窗序列扫描），到位后补图表与 DAMA
      const [dama, gwdata] = await Promise.all([
        api(`/api/monitor/dama?range=${r}`),
        api(`/api/monitor/data?scope=gw6&range=${r}&groups=fwd`),
      ]);
      renderOverviewCharts(gwdata, dama);
      renderOverviewDama(dama, term, slots);
      setUpdated();
    } catch (e) {
      toast("总览加载失败：" + e.message, true);
    }
  }

  function renderOverviewKpi4(cs, term, slots, events) {
    const el = $("#ov-kpi4");
    if (!el) return;
    const ents = cs.entities || [];
    const online = ents.filter((e) => e.running && e.netns_ok).length;
    const ts = term.terminals || [];
    const stOnline = ts.filter((t) => t.online === "已入网").length;
    const mode = slots && slots.mode || {};
    const b = modeBadge(mode);
    const phyCount = mode.phy_count;
    const alarms = (events || []).filter((e) => /ERROR|CRIT/i.test(String(e.level))).length;
    el.innerHTML = `
      <div class="kpi-tile kpi-accent-navy"><div class="kpi-label">网元在线</div><div class="kpi-value">${online}<small>/ ${ents.length} 台</small></div><div class="kpi-foot">${ents.map((e) => esc(e.display)).join(" · ")}（进程 + netns）</div></div>
      <div class="kpi-tile kpi-accent-teal"><div class="kpi-label">终端入网</div><div class="kpi-value">${stOnline}<small>/ ${ts.length} 台</small></div><div class="kpi-foot">以 GW DAMA 上下文（cra_alloc）为准</div></div>
      <div class="kpi-tile kpi-accent-blue"><div class="kpi-label">返向物理载波</div><div class="kpi-value">${isNum(phyCount) ? phyCount : '<span style="font-size:22px">未采集</span>'}<small>${isNum(phyCount) ? "条" : ""}</small><span class="kpi-badge badge ${b.cls}">${b.text}</span></div><div class="kpi-foot" title="${esc(mode.basis || "")}">${esc(mode.basis ? (mode.value === "multicarrier" ? "多载波会话（表头判别）" : "单载波会话（表头判别）") : "模式判定来自 GW 会话表头结构与新鲜度")}</div></div>
      <div class="kpi-tile ${alarms > 0 ? "kpi-accent-red" : "kpi-accent-amber"}"><div class="kpi-label">当前告警</div><div class="kpi-value">${alarms}<small>条</small></div><div class="kpi-foot">窗口内 ERROR / CRITICAL 事件（引擎日志 + DAMA）</div></div>`;
  }

  function renderOverviewTopoSummary(ch, term) {
    const el = $("#ov-topo-summ");
    if (!el) return;
    const cn = (ch.forward && ch.forward.cn_by_st) || {};
    const actualF = ch.forward && ch.forward.actual_ip && ch.forward.actual_ip.kbps;
    const actualR = ch.return && ch.return.actual_ip && ch.return.actual_ip.kbps;
    const ts = term.terminals || [];
    const delay = ts.length && isNum(ts[0].delay) ? ts[0].delay : 125;
    /* V2.2.2 修复 F3：总览拓扑摘要 C/N 逐台枚举（原硬编码 cn.st1/cn.st2 漏 ST-3，cn_by_st 实测含全部终端） */
    const cnKeys = Object.keys(cn).map((k) => { const m = /^st(\d+)$/.exec(k); return m ? { key: k, n: Number(m[1]) } : null; }).filter(Boolean).sort((a, b) => a.n - b.n);
    const cnTxt = cnKeys.length ? cnKeys.map((x) => numHtml(cn[x.key], 1)).join(" / ") + " dB" : "未采集";
    el.innerHTML = [
      `<span title="前向 C/N（逐台 ST 接收 · cn_by_st）">C/N ${cnTxt}</span>`,
      `<span title="链路时延（phy.delay 探针）">时延 ≈ ${num(delay, 0)} ms</span>`,
      `<span title="实际 IP 吞吐">前向 ${kbps(actualF, 0)} · 返向 ${kbps(actualR, 0)}</span>`,
    ].join('<span style="color:#D6DFE8">·</span>');
  }

  function renderOverviewEvents(events) {
    const el = $("#ov-events");
    if (!el) return;
    if (!events.length) { el.innerHTML = '<div class="empty">窗口内无事件</div>'; return; }
    el.innerHTML = events.slice(0, 16).map((e, i) => `<div class="event-item" data-idx="${i}">
      <div class="event-time">${esc(tsShort(e.ts))}</div>
      <div class="event-main">
        <div class="event-line1"><span class="event-ent">${esc(e.entity || "—")}</span>${levelBadge(e.level)}
          <span class="badge badge-mute">${esc(e.category || "日志")}</span></div>
        <div class="event-text" title="${esc(e.text)}">${esc(e.text)}</div>
      </div>
    </div>`).join("");
    $$("#ov-events .event-item").forEach((node) => {
      node.onclick = () => {
        const e = events[Number(node.dataset.idx)];
        openModal("事件详情", kv([
          ["时间", esc(e.ts)], ["实体", esc(e.entity)], ["级别", levelBadge(e.level)],
          ["类别", esc(e.category)], ["来源", esc(e.source)], ["内容", esc(e.text)],
          ["详情", esc(e.detail || "—")],
        ]) + `<div class="modal-note">事件来自 ${e.source === "dama-window" ? "DAMA 1 秒桶状态沿检测（窗口内）" : "引擎日志扫描并入库（SQLite）"}；缺失字段不推断。</div>`);
      };
    });
  }

  function allZero(s) {
    // 序列存在且实测值全为 0（真实空闲链路），用于如实标注；缺测（null 混杂）不算全零
    if (!s || !s.v || !s.v.length) return false;
    const nums = s.v.filter((x) => x !== null && x !== undefined);
    return nums.length > 0 && nums.every((x) => Number(x) === 0);
  }

  function renderOverviewCharts(gwdata, dama) {
    const gw = (gwdata.entities && gwdata.entities.gw6 && gwdata.entities.gw6.series) || {};
    const f1 = gw["standard.throughputs.l2_to_sat_after_sched.total"];
    const f2 = gw["premium.throughputs.l2_to_sat_after_sched.total"];
    const fwd = mergeSum([f1, f2]);
    /* V2.2.2 修复 1（F4）：返向接收按 GW 会话在册终端动态聚合（原硬编码 rx_from_st1/st2 漏 ST-3）。
       分母 = dama.config.sts（会话在册终端）；分子 = 有非空 rx_from_stN_rate 序列者；
       mergeSum 只合并在场序列——缺测不补零、不重复计入；单位与统计窗口不变（docs/V2.2.2/01 §四.1）。 */
    const dmGw = (dama && dama.series && dama.series.gw) || {};
    let aggKeys = Object.keys((dama && dama.config && dama.config.sts) || {})
      .map((k) => { const m = /^st(\d+)$/.exec(k); return m ? { key: k, n: Number(m[1]) } : null; })
      .filter(Boolean).sort((a, b) => a.n - b.n).map((x) => x.key);
    if (!aggKeys.length) aggKeys = Object.keys(dmGw)
      .map((k) => { const m = /^rx_from_(st\d+)_rate$/.exec(k); return m ? { key: m[1], n: Number(m[1].slice(2)) } : null; })
      .filter(Boolean).sort((a, b) => a.n - b.n).map((x) => x.key);
    const retParts = aggKeys.map((k) => dmGw["rx_from_" + k + "_rate"]);
    const ret = mergeSum(retParts);
    const counted = retParts.filter((s) => s && s.ts && s.ts.length).length;
    const missing = aggKeys.filter((k, i) => !(retParts[i] && retParts[i].ts && retParts[i].ts.length));
    const c1 = mkChart("ov-fwd-chart");
    if (c1) c1.setOption(baseLineOption([{ name: "前向发送", ts: fwd.ts, v: fwd.v, color: "#2563EB", area: true }], { unit: "kbps" }));
    const c2 = mkChart("ov-ret-chart");
    if (c2) c2.setOption(baseLineOption([{ name: "返向接收", ts: ret.ts, v: ret.v, color: "#0F9D8F", area: true }], { unit: "kbps" }));
    const fi = $("#ov-fwd-info");
    if (fi) fi.textContent = allZero(fwd) ? "当前 0 kbps（窗口内实测全零 · 无业务流量）" : `当前 ${kbps(lastVal({ ts: fwd.ts, v: fwd.v }))}`;
    const ri = $("#ov-ret-info");
    if (ri) {
      let t = allZero(ret) ? "当前 0 kbps（窗口内实测全零 · 无业务流量）" : `当前 ${kbps(lastVal({ ts: ret.ts, v: ret.v }))}`;
      if (aggKeys.length && counted < aggKeys.length) t += ` · 计入 ${counted}/${aggKeys.length} 台（缺 ${missing.map(monStName).join("、")}）`;
      ri.textContent = t;
    }
  }

  function renderOverviewSts(term) {
    const el = $("#ov-sts");
    if (!el) return;
    const ts = term.terminals || [];
    el.innerHTML = `<div class="mini-list">${ts.map((t) => `
      <div class="mini-row"><span class="k"><b style="color:var(--ink)">${esc(t.id)}</b> ${stateBadge(t.online)}</span><span class="v" style="font-weight:500;font-size:11.5px;color:var(--muted-2)">实发 ${kbps(t.sent_kbps, 0)} · 收 ${kbps(t.received_kbps, 0)}</span></div>
      <div class="mini-row" style="border-bottom:1px dashed var(--line-soft)"><span class="k" style="font-size:11px">C/N ${numHtml(t.cn_db, 2)} dB · 队列 ${numHtml(t.queue_kbits, 0)} kbit · 丢弃 ${numHtml(t.queue_drop_kbits, 2)} kbit</span><span class="v" style="font-size:11px">TTP ${kbps(t.ttp_rate_kbps, 0)}</span></div>
    `).join("") || '<div class="empty">窗口内无终端数据</div>'}</div>
    <div class="kpi-foot">实发 = ST l2_to_sat_after_sched.total 1 s 桶均值；GW 接收 = calcDeliver 口径。</div>`;
  }

  function renderOverviewDama(dama, term, slots) {
    const el = $("#ov-dama");
    if (!el) return;
    const st = (dama && dama.status) || {};
    const ts = term.terminals || [];
    const active = (dama.closure && dama.closure.active_sts) || [];
    const remain = st.cap_total_remaining_sympf, avail = st.cap_total_available_sympf;
    const pct = isNum(remain) && isNum(avail) && Number(avail) > 0 ? (Number(remain) / Number(avail) * 100) : null;
    el.innerHTML = `<div class="mini-list">
      <div class="mini-row"><span class="k">RBDC 申请 → 受理</span><span class="v">${num(st.rbdc_requested_kbps, 0)} → ${num(st.rbdc_allocated_kbps, 0)} kbps</span></div>
      <div class="mini-row"><span class="k">CRA 总分配</span><span class="v">${kbps(st.cra_allocated_kbps, 0)}</span></div>
      <div class="mini-row"><span class="k">返向容量池剩余</span><span class="v">${numHtml(pct, 1)}%（${numHtml(remain, 0)} / ${numHtml(avail, 0)} Sym/帧）</span></div>
      <div class="mini-row"><span class="k">活跃发送终端</span><span class="v">${active.length} 台</span></div>
      ${ts.map((t) => `<div class="mini-row"><span class="k">${esc(t.id)} 申请/受理/获配</span><span class="v">${num(t.requested_kbps, 0)} / ${num(t.allocated_kbps, 0)} / ${num(t.ttp_rate_kbps, 0)}</span></div>`).join("")}
    </div>
    <div class="kpi-foot">${esc((dama.closure && dama.closure.note) || "窗口内无活跃发送")}</div>`;
  }

/* ================= 2. 运行监控 ================= */
  /* P3-U1（2026-11-27）：以 V1 监控页四图为基准增强——
     ① MODCOD 真名类目轴（modcod_table 映射；V1 口径：ST 前向所需 + ST 返向发送）
     ② 返向链路合成 C/N（ST 上行 clear−att 与 GW 下行 clear−att 噪声合成，虚线）
     ③ 图幅 296→340px（v2.css .mon-grid .chart）
     ④ 任务快照 / 自定义窗口 / 单实体范围（页内工具栏，独立于全局 range）
     ⑤ 框选缩放 → 全页联动重查（KPI 条 + 四图 + DAMA），可一键恢复
     数据红线不变：缺测如实标注（未采集/离线名单），不画零线、不虚构。 */
  /* V2.2.1 动态终端辅助：终端清单唯一来源 = data.entities 目录发现（真实 terminal_id 直出，不归并不虚构）；
     配色按 terminal_id 稳定（stN → PALETTE[N-1] 六色循环：刷新/增删其他终端后同终端颜色不变），
     与 DAMA 页 damaTermIdx 回退口径（stN→N-1）一致，全终端并存时两页同色（docs/V2.2.1/01 §六.1） */
  const MON_GW_COLOR = "#334155";   // GW 专属色（非终端调色板）：基础设施与终端色系区分，不与 ST-1 撞色
  function monSts(data) {
    const ents = (data && data.entities) || {};
    return Object.keys(ents)
      .map((k) => { const m = /^st(\d+)$/.exec(k); return m ? { key: k, n: Number(m[1]), available: ents[k] && ents[k].available !== false } : null; })
      .filter(Boolean)
      .sort((a, b) => a.n - b.n);
  }
  function monStColor(key) {
    const m = /^st(\d+)$/i.exec(String(key || ""));
    const idx = m ? Number(m[1]) - 1 : 0;
    return PALETTE[((idx % PALETTE.length) + PALETTE.length) % PALETTE.length];
  }
  function monStName(key) {
    const m = /^st(\d+)$/i.exec(String(key || ""));
    return m ? "ST-" + m[1] : String(key);
  }
  /* 监控图实例复用（同 DOM 单实例，避免重复 init 告警与 app.charts 膨胀） */
  function monGetChart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    let c = echarts.getInstanceByDom(el);
    if (!c) { c = echarts.init(el); app.charts.push(c); }
    return c;
  }
  /* 系列名集合变化时才 notMerge（清理已删/离线终端旧系列，T8）；集合不变走合并更新，保留用户缩放 */
  function monSetOption(id, series, opt) {
    const c = monGetChart(id);
    if (!c) return;
    const key = series.map((s) => s.name).join("\u00a6");
    const notMerge = app.monChartKeys[id] !== undefined && app.monChartKeys[id] !== key;
    app.monChartKeys[id] = key;
    c.setOption(baseLineOption(series, opt), notMerge);
  }
  /* 图卡信息行：曲线数 / 全零（真实零如实显示）/ 未采集（在册但本图无窗口采样，不画零线）/ 离线（available=false） */
  function monInfoLine(g, unit) {
    if (!g.series.length) return "当前窗口无数据";
    const parts = [g.series.every(allZero) ? "窗口内实测全零（无业务流量）" : `${g.series.length} 条曲线（点击图例隐藏）`];
    if (g.miss && g.miss.length) parts.push(`未采集：${g.miss.join("、")}`);
    if (g.offline && g.offline.length) parts.push(`离线：${g.offline.join("、")}`);
    return `单位 ${unit} · ` + parts.join(" · ");
  }

  /* ---- P3-U1：页内查询状态（实时范围 / 任务快照 / 自定义窗口 / 单实体）---- */
  function monResetState() {
    app.mon = {
      scope: "overview", mode: "live", range: app.range || 15,
      task: "", winStart: "", winEnd: "",
      autoSec: 5, preRange: null,
      tasks: [], scopes: [], masterRaw: [], _lastQk: null, _winPrefilled: false,
    };
  }
  function monFmtTs(d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function monInputVal(ts) { return String(ts).replace(" ", "T"); }

  /* 框选工具（toolbox dataZoom）：框选 → 换算时间窗口 → 全页联动重查 */
  function monBrushToolbox() {
    return { right: 8, top: 0, itemSize: 12,
      feature: { dataZoom: { title: { zoom: "框选时间范围（全页联动）", back: "取消选区" } } } };
  }
  function bindMonBrush(chart, isCategory) {
    if (!chart || chart.__monBrushBound) return;
    chart.__monBrushBound = true;
    let timer = null;
    chart.on("datazoom", () => {
      if (chart.__monBrushMute) return;
      const dz = (chart.getOption().dataZoom || [])[0] || {};
      const sPct = dz.start == null ? 0 : dz.start;
      const ePct = dz.end == null ? 100 : dz.end;
      clearTimeout(timer);
      timer = setTimeout(() => monBrushApply(chart, sPct, ePct, isCategory), 400);
    });
  }
  function monBrushApply(chart, sPct, ePct, isCategory) {
    const m = app.mon;
    if (!m) return;
    if (sPct <= 0.01 && ePct >= 99.99) { if (m.mode === "window" && m.preRange) monRestoreRange(); return; }
    let t0 = null, t1 = null;
    if (isCategory) {
      const raw = m.masterRaw || [];
      if (raw.length < 2) return;
      const i0 = Math.min(raw.length - 1, Math.max(0, Math.round((raw.length - 1) * sPct / 100)));
      const i1 = Math.min(raw.length - 1, Math.max(0, Math.round((raw.length - 1) * ePct / 100)));
      if (i1 - i0 < 1) return;
      t0 = String(raw[i0]).slice(0, 19);   // 服务端只接受秒级时间戳（CSV 原始含毫秒）
      t1 = String(raw[i1]).slice(0, 19);
    } else {
      let min = null, max = null;
      try {
        const opt = chart.getOption();
        (opt.series || []).forEach((se) => (se.data || []).forEach((pt) => {
          if (Array.isArray(pt) && pt.length >= 2 && pt[0] != null) {
            if (min == null || pt[0] < min) min = pt[0];
            if (max == null || pt[0] > max) max = pt[0];
          }
        }));
      } catch (e) { return; }
      if (min == null || max == null || max <= min) return;
      t0 = monFmtTs(new Date(min + (max - min) * sPct / 100));
      t1 = monFmtTs(new Date(min + (max - min) * ePct / 100));
    }
    if (!t0 || !t1 || t0 >= t1) return;
    if (m.mode !== "window") m.preRange = { mode: m.mode, range: m.range };
    m.mode = "window";
    m.winStart = t0; m.winEnd = t1;
    m.autoSec = 0;                       // 历史窗口查询，停止自动刷新
    monSyncControls();
    monRestartPoll();
  }
  /* 查询条件变化时复位缩放；自动刷新（条件不变）保留用户缩放 */
  function monResetZoom(c) {
    if (!c) return;
    try {
      c.__monBrushMute = true;
      c.dispatchAction({ type: "dataZoom", start: 0, end: 100 });
    } catch (e) { /* 空图忽略 */ }
    setTimeout(() => { try { c.__monBrushMute = false; } catch (e) {} }, 300);
  }
  function monRestoreRange() {
    const m = app.mon;
    if (!m || !m.preRange) return;
    const p = m.preRange;
    m.preRange = null;
    m.mode = p.mode === "window" ? "live" : p.mode;
    if (p.range) m.range = p.range;
    monSyncControls();
    monRestartPoll();
  }
  function monSyncControls() {
    const m = app.mon;
    if (!m) return;
    const mode = $("#mon-mode"), rg = $("#mon-range"), tk = $("#mon-task"), wb = $("#mon-win-box"), au = $("#mon-auto");
    if (mode) mode.value = m.mode;
    if (rg) { rg.value = String(m.range); rg.style.display = m.mode === "live" ? "" : "none"; }
    if (tk) tk.style.display = m.mode === "task" ? "" : "none";
    if (wb) wb.style.display = m.mode === "window" ? "" : "none";
    if (au) { au.value = String(m.autoSec); au.disabled = m.mode !== "live"; }
    const rs = $("#mon-restore");
    if (rs) rs.style.display = (m.mode === "window" && m.preRange) ? "" : "none";
    const al = $("#mon-auto-label");
    if (al) al.textContent = m.mode === "live" ? (m.autoSec ? m.autoSec + " s" : "手动") : "历史（暂停）";
  }
  function monPrefillWindow() {
    const m = app.mon;
    if (!m || m._winPrefilled) return;
    const now = new Date(), from = new Date(Date.now() - 15 * 60000);
    if (!m.winStart) m.winStart = monFmtTs(from);
    if (!m.winEnd) m.winEnd = monFmtTs(now);
    m._winPrefilled = true;
    const si = $("#mon-win-start"), ei = $("#mon-win-end");
    if (si) si.value = monInputVal(m.winStart);
    if (ei) ei.value = monInputVal(m.winEnd);
  }
  function bindMonToolbar() {
    const m = app.mon;
    const sc = $("#mon-scope");
    if (sc) sc.onchange = (e) => { if (!app.mon) return; app.mon.scope = e.target.value; monRestartPoll(); };
    const md = $("#mon-mode");
    if (md) md.onchange = (e) => {
      if (!app.mon) return;
      const m2 = app.mon;
      m2.mode = e.target.value;
      if (m2.mode !== "window") m2.preRange = null;
      if (m2.mode === "window") monPrefillWindow();
      if (m2.mode === "task") {
        const sel = $("#mon-task");
        if (sel && sel.value) m2.task = sel.value;
        if (!m2.task && m2.tasks.length) m2.task = m2.tasks[0].task_id;
        if (!m2.task) { toast("暂无历史任务，任务快照不可用；已回到实时窗口", true); m2.mode = "live"; }
      }
      monSyncControls();
      monRestartPoll();
    };
    const rg = $("#mon-range");
    if (rg) rg.onchange = (e) => { if (!app.mon) return; app.mon.range = Number(e.target.value); monRestartPoll(); };
    const tk = $("#mon-task");
    if (tk) tk.onchange = (e) => { if (!app.mon) return; app.mon.task = e.target.value; monRestartPoll(); };
    const au = $("#mon-auto");
    if (au) au.onchange = (e) => { if (!app.mon) return; app.mon.autoSec = Number(e.target.value); monRestartPoll(); };
    const rf = $("#mon-refresh");
    if (rf) rf.onclick = () => loadMonitor();
    const ap = $("#mon-win-apply");
    if (ap) ap.onclick = () => {
      const m2 = app.mon;
      if (!m2) return;
      const s = $("#mon-win-start"), e2 = $("#mon-win-end");
      const sv = s ? s.value.replace("T", " ") : "", ev = e2 ? e2.value.replace("T", " ") : "";
      if (!sv || !ev) { toast("请填写起止时间", true); return; }
      if (sv >= ev) { toast("开始时间必须早于结束时间", true); return; }
      m2.winStart = sv; m2.winEnd = ev;
      monRestartPoll();
    };
    const rs = $("#mon-restore");
    if (rs) rs.onclick = monRestoreRange;
  }
  function monRestartPoll() {
    const m = app.mon;
    if (!m) return;
    if (m.mode === "live" && m.autoSec > 0) { startPoll(loadMonitor, m.autoSec * 1000); }
    else { stopPoll(); loadMonitor(); }
  }

  function renderMonitor() {
    monResetState();
    const m = app.mon;
    $("#v2-main").innerHTML = pageHead("运行监控",
      "前向 / 返向业务速率、链路 C/N 与 MODCOD 的时序监控。支持范围 / 任务快照 / 自定义窗口 / 单实体视图；在图上框选时间范围可联动全页重查，未采集与离线如实标注。",
      `窗口 <span id="mon-window-label">最近 ${m.range} 分钟</span> · 刷新 <span id="mon-auto-label">5 s</span>`)
      + `<div class="mon-toolbar" id="mon-toolbar">
        <span class="mon-badge off" id="mon-badge"><span class="dot"></span>检测中</span>
        <select id="mon-scope" class="mon-select" title="实体范围"><option value="overview">平台总览</option></select>
        <select id="mon-mode" class="mon-select" title="查询模式">
          <option value="live">实时窗口</option>
          <option value="task">任务快照</option>
          <option value="window">自定义窗口</option>
        </select>
        <select id="mon-range" class="mon-select" title="实时窗口长度">
          <option value="15">最近 15 分钟</option>
          <option value="60">最近 1 小时</option>
          <option value="360">最近 6 小时</option>
          <option value="1440">最近 24 小时</option>
        </select>
        <select id="mon-task" class="mon-select" title="历史任务" style="display:none"></select>
        <span class="mon-win" id="mon-win-box" style="display:none">
          <input type="datetime-local" step="1" id="mon-win-start">
          <span class="muted">~</span>
          <input type="datetime-local" step="1" id="mon-win-end">
          <button class="v2-btn v2-btn-ghost v2-btn-sm" id="mon-win-apply">应用</button>
        </span>
        <button class="v2-btn v2-btn-ghost v2-btn-sm" id="mon-refresh">刷新</button>
        <select id="mon-auto" class="mon-select" title="自动刷新">
          <option value="0">手动刷新</option>
          <option value="5" selected>自动 5s</option>
          <option value="10">自动 10s</option>
          <option value="30">自动 30s</option>
        </select>
        <button class="v2-btn v2-btn-ghost v2-btn-sm" id="mon-restore" style="display:none">✕ 恢复拖选前范围</button>
        <span class="table-note" id="mon-status"></span>
      </div>
      <div class="mon-strip" id="mon-strip"><div class="empty" style="grid-column:1/-1">加载中…</div></div>
      <div class="mon-grid">
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>前向业务速率<span class="card-sub">GW 发送 · ST 交付</span></div>
          <div class="chart-head-info"><span id="mon-fwd-info"></span></div></div><div class="card-body"><div class="chart" id="mon-fwd-chart"></div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>返向业务速率<span class="card-sub">ST 实发 · GW 接收</span></div>
          <div class="chart-head-info"><span id="mon-ret-info"></span></div></div><div class="card-body"><div class="chart" id="mon-ret-chart"></div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>链路 C/N<span class="card-sub">下行 GW-SAT-ST · 上行 ST-SAT-GW（逐终端端到端）</span></div>
          <div class="chart-head-info"><span>单位 dB · 更新 <span id="mon-cn-gen">—</span></span><span id="mon-cn-info"></span></div></div><div class="card-body"><div class="chart" id="mon-cn-chart"></div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>MODCOD 使用<span class="card-sub">ST 前向所需 · ST 返向发送 · 真名类目轴</span></div>
          <div class="chart-head-info"><span>阶跃状态量 · 表见 /api/diagnostics</span><span id="mon-mod-info"></span></div></div><div class="card-body"><div class="chart" id="mon-mod-chart"></div></div></section>
      </div>
      <div style="display:flex;gap:10px;margin:14px 0 0;flex-wrap:wrap;align-items:center">
        <button class="v2-btn v2-btn-ghost" id="mon-export">导出当前窗口数据（CSV）</button>
        <span class="table-note" style="margin:0" id="mon-window-info"></span>
      </div>
      <section class="card" style="margin-top:14px" id="mon-dama-card"><div class="card-head"><div class="card-title"><span class="bar"></span>DAMA 资源调度情况<span class="card-sub">实时范围加载 · 真实探针数据</span></div>
        <span class="card-link" onclick="location.hash='#/dama'">DAMA 专页 ›</span></div>
        <div class="card-body" style="padding:0 16px 16px"><div id="port-scope"><div id="mon-dama-full"><div class="empty">加载中…</div></div></div></div></section>`;
    const btn = $("#mon-export");
    if (btn) btn.onclick = exportMonitorCsv;
    bindMonToolbar();
    monLoadScopes();
    monLoadTasks();
    monPrefillWindow();
    monRestartPoll();
  }

  async function monLoadScopes() {
    const m = app.mon;
    if (!m) return;
    try {
      const d = await api("/api/monitor/entities");
      if (!app.mon || app.mon !== m) return;
      m.scopes = d.scopes || [{ id: "overview", label: "平台总览" }];
      const sel = $("#mon-scope");
      if (sel) {
        sel.innerHTML = m.scopes.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}${s.running === false ? "（未运行）" : ""}</option>`).join("");
        sel.value = m.scope;
      }
    } catch (e) { /* 保持默认总览 */ }
  }
  async function monLoadTasks() {
    const m = app.mon;
    if (!m) return;
    try {
      const d = await api("/api/tasks?limit=50");
      if (!app.mon || app.mon !== m) return;
      m.tasks = d.tasks || [];
      const sel = $("#mon-task");
      if (sel) {
        sel.innerHTML = m.tasks.length
          ? m.tasks.map((t) => `<option value="${esc(t.task_id)}">${esc(t.task_id)} ${esc(t.test_kind || "")} ${esc(t.src_entity || "")}→${esc(t.dst_entity || "")} ${esc(String(t.t_start || "").slice(5, 19))}</option>`).join("")
          : `<option value="">（无历史任务）</option>`;
        if (m.tasks.length && !m.task) m.task = m.tasks[0].task_id;
        sel.value = m.task || "";
      }
    } catch (e) { /* 无任务仍可用其他模式 */ }
  }

  async function loadMonitor() {
    const m = app.mon;
    if (!m) return;
    if (m.mode === "task" && !m.task) { m.mode = "live"; monSyncControls(); }
    try {
      const qs = new URLSearchParams();
      qs.set("scope", m.scope);
      qs.set("groups", "kpi,fwd,ret,link,modcod");
      let damaP = Promise.resolve(null);
      if (m.mode === "task") {
        qs.set("task", m.task);
        damaP = api(`/api/monitor/dama?task=${encodeURIComponent(m.task)}`);
      } else if (m.mode === "window") {
        qs.set("start", m.winStart);
        qs.set("end", m.winEnd);
      } else {
        qs.set("range", m.range);
        damaP = api(`/api/monitor/dama?range=${m.range}`);
      }
      const [data, dama] = await Promise.all([api(`/api/monitor/data?${qs.toString()}`), damaP]);
      if (!app.mon || app.mon !== m) return;   // 页面已切换：丢弃过期响应
      app.monData = { data, dama, mode: m.mode };
      renderMonitorStrip(data, dama);
      renderMonitorCharts(data, dama);
      monUpdateStatus(data);
      const dc = $("#mon-dama-card");
      if (dc) {
        if (m.mode === "live" && window.__v2RenderDamaFull) {
          dc.style.display = "";
          window.__v2RenderDamaFull(m.range);
        } else {
          dc.style.display = "none";   // 任务/窗口模式：DAMA 板块仅实时范围加载（历史快照请用 DAMA 专页）
        }
      }
      setUpdated(data.generated);
    } catch (e) {
      toast("运行监控加载失败：" + e.message, true);
    }
  }

  function monUpdateStatus(data) {
    const m = app.mon;
    if (!m) return;
    const badge = $("#mon-badge");
    if (badge) {
      const ents = data.entities || {};
      const fresh = Object.values(ents).some((e) => e && e.available && e.last_ts && (Date.now() - parseTs(e.last_ts)) < 30000);
      let cls = "off", txt = "离线";
      if (m.mode === "task") { txt = "历史查询"; }
      else if (m.mode === "window") { txt = "历史窗口"; }
      else if (fresh) { cls = "on"; txt = "LIVE"; }
      badge.className = "mon-badge " + cls;
      badge.innerHTML = `<span class="dot"></span>${txt}`;
    }
    const q = data.query || {};
    const st = $("#mon-status");
    if (st) {
      const rangeTxt = m.mode === "task" ? `任务 ${m.task}`
        : m.mode === "window" ? `${m.winStart} ~ ${m.winEnd}`
        : `最近 ${m.range} 分钟`;
      st.textContent = `范围：${rangeTxt} · ${isNum(q.samples) ? num(q.samples, 0) : "—"} 原始行 · 更新 ${data.generated || "—"}${q.no_data ? " · 窗口内无采样（如实显示）" : ""}`;
    }
    const wl = $("#mon-window-label");
    if (wl) wl.textContent = m.mode === "task" ? `任务 ${m.task}` : m.mode === "window" ? `${m.winStart} ~ ${m.winEnd}` : `最近 ${m.range} 分钟`;
    const rs = $("#mon-restore");
    if (rs) rs.style.display = (m.mode === "window" && m.preRange) ? "" : "none";
  }

  function renderMonitorStrip(data, dama) {
    const el = $("#mon-strip");
    if (!el) return;
    const kpi = data.kpi || {};
    const ents = data.entities || {};
    const gws = (ents.gw6 || {}).series || {};
    const fwdTotal = mergeSum([gws["standard.throughputs.l2_to_sat_after_sched.total"], gws["premium.throughputs.l2_to_sat_after_sched.total"]]);
    const sts = monSts(data);
    const fr = kpi.fwd_recv || {}, rs = kpi.ret_send || {};
    /* V2.2.1：逐终端部分求和——只加可用末值，缺测终端列名单不虚构为 0（与 DAMA 页 damaAgg 同口径） */
    const stAgg = (map) => {
      let sum = 0, counted = 0;
      const missing = [];
      sts.forEach((t) => {
        const v = map[t.key] && map[t.key].v;
        if (isNum(v)) { sum += Number(v); counted++; } else missing.push(monStName(t.key));
      });
      return { value: counted ? sum : null, counted, total: sts.length, missing };
    };
    const rateTxt = (v) => (isNum(v) ? num(v, 1) + " kbps" : "未采集");
    const dF = stAgg(fr), dS = stAgg(rs);
    const aggVal = (a) => {
      if (a.value == null) return "未采集";
      let h = kbps(a.value, 0);
      if (a.counted < a.total) h += `<span class="agg-part" title="缺测终端（不虚构为 0）：${esc(a.missing.join("、"))}">计入 ${a.counted}/${a.total}</span>`;
      return h;
    };
    const perNote = (map) => `逐台末值：${sts.map((t) => `${monStName(t.key)} ${rateTxt(map[t.key] && map[t.key].v)}`).join(" · ")}`;
    const gwRecv = isNum(kpi.ret_recv) ? kpi.ret_recv : null;
    const items = [
      ["终端在线", isNum(kpi.st_number) ? kpi.st_number : "未采集", "台", `探针 global.st_number · 平台运行态 ${num(kpi.st_online, 0)}`],
      ["GW 前向发送", kbps(lastVal({ ts: fwdTotal.ts, v: fwdTotal.v }), 0), "", "standard + premium 调度后发送"],
      ["终端前向交付", aggVal(dF), "", perNote(fr)],
      ["终端返向发送", aggVal(dS), "", perNote(rs)],
      ["GW 返向接收", isNum(gwRecv) ? kbps(gwRecv, 0) : "未采集", "", "calcDeliver 口径"],
    ];
    el.innerHTML = items.map(([k, v, u, note]) => `<div class="strip-item"><div class="strip-label">${esc(k)}</div><div class="strip-value">${v}<small>${esc(u)}</small></div><div class="strip-note" title="${esc(note)}">${esc(note)}</div></div>`).join("");
    const wi = $("#mon-window-info");
    const q = data.query || {};
    if (wi) wi.textContent = q.start ? `窗口 ${q.start} ~ ${q.end} · 采样 ${num(q.samples, 0)} 行${q.no_data ? " · 无数据（实体未运行或窗口无采样）" : ""}` : "";
  }

  /* 返向链路合成 C/N（V1 口径）：ST 上行 clear−att 与 GW 下行 clear−att 的噪声功率合成 */
  function linkCnReturn(ents, stKey) {
    const gw = (ents.gw6 || {}).series || {};
    const st = (ents[stKey] || {}).series || {};
    const gDn = gw["phy.downlink_clear_sky_condition"];
    const gAtt = gw["phy.downlink_attenuation"];
    const sUp = st["phy.uplink_clear_sky_condition"];
    const sAtt = st["phy.uplink_attenuation"];
    if (!gDn || !gAtt || !sUp || !sAtt) return null;
    const gmap = {}; gDn.ts.forEach((t, i) => { gmap[t] = gDn.v[i] - gAtt.v[i]; });
    const smap = {}; sUp.ts.forEach((t, i) => { smap[t] = sUp.v[i] - sAtt.v[i]; });
    const ts = [], v = [];
    gDn.ts.forEach((t) => {
      const g = gmap[t], s = smap[t];
      if (g == null || s == null) return;
      ts.push(t);
      v.push(Math.round(-10 * Math.log10(Math.pow(10, -g / 10) + Math.pow(10, -s / 10)) * 1000) / 1000);
    });
    return ts.length ? { ts, v } : null;
  }

  /* MODCOD（P3-U1 迁入 V1 真名类目轴）：主轴按时间戳对齐，类别 = 窗口内出现的调制名，0=无事件不生成点 */
  function monBuildModcod(data) {
    const ents = data.entities || {};
    const gw = (ents.gw6 || {}).series || {};
    const sts = monSts(data);
    let master = [];
    for (const t of sts) {
      const s = ((ents[t.key] || {}).series || {})["phy.total_cn"];
      if (s && s.ts && s.ts.length) { master = s.ts; break; }
    }
    if (!master.length && gw["phy.total_cn"] && gw["phy.total_cn"].ts) master = gw["phy.total_cn"].ts;
    if (!master.length) {
      const set = new Set();
      Object.values(ents).forEach((e) => Object.values((e || {}).series || {}).forEach((s) => (s.ts || []).forEach((t) => set.add(t))));
      master = [...set].sort();
    }
    app.mon.masterRaw = master;
    const table = data.modcod_table || {};
    const nameOf = (v) => (v == null || v === 0 ? null : (table[String(v)] || ("#" + v)));
    const align = (s) => { const mp = {}; s.ts.forEach((t, i) => { mp[t] = s.v[i]; }); return master.map((t) => (t in mp ? mp[t] : null)); };
    const series = [], vals = new Set(), miss = [], offline = [];
    const add = (name, s, color, dashed) => {
      if (!s || !s.ts || !s.ts.length) return false;
      const a = align(s);
      a.forEach((v) => { if (v) vals.add(v); });
      series.push({ name, color, dashed, data: a.map(nameOf) });
      return true;
    };
    sts.forEach((t) => {
      const ser = (ents[t.key] || {}).series || {};
      const name = monStName(t.key), color = monStColor(t.key);
      const a = add(`前向所需 ${name}`, ser["down_forward_modcod.required_modcod"], color, true);
      const b = add(`返向发送 ${name}`, ser["up_return_modcod.sent_modcod"], color, false);
      if (!a && !b) (t.available ? miss : offline).push(name);
    });
    const cats = [...vals].sort((a, b) => a - b).map(nameOf);
    return { master, series, cats, miss, offline };
  }
  function monRenderModChart(mod) {
    const c = monGetChart("mon-mod-chart");
    if (!c) return;
    if (!mod.series.length) {
      c.setOption({
        animation: false,
        title: { text: "当前视图无 MODCOD 数据", left: "center", top: "middle", textStyle: { color: "#94a3b8", fontSize: 13 } },
        xAxis: { show: false }, yAxis: { show: false }, series: [],
      }, true);
      return;
    }
    const legendTop = mod.series.length <= 4 ? 40 : mod.series.length <= 8 ? 62 : 84;
    const p2 = (n) => String(n).padStart(2, "0");
    const lab = (t) => { const d = new Date(parseTs(t)); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
    c.setOption({
      animation: false,
      grid: { left: 64, right: 20, top: legendTop + 18, bottom: 34 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "line", lineStyle: { color: "#9fb3c8" } },
        backgroundColor: "rgba(15,33,52,.92)", borderWidth: 0, textStyle: { color: "#e8f1fa", fontSize: 11 },
        formatter: (ps) => {
          if (!ps || !ps.length) return "";
          return ps[0].axisValue + ps.map((x) => `<br/>${x.marker}${x.seriesName}: <b>${x.value == null ? "—" : x.value}</b>`).join("");
        },
      },
      legend: { top: 24, right: 8, itemWidth: 13, itemHeight: 8, itemGap: 14, data: mod.series.map((s) => s.name), textStyle: { fontSize: 10.5, color: "#64748b" } },
      toolbox: monBrushToolbox(),
      dataZoom: [{ type: "inside", throttle: 60 }],
      xAxis: { type: "category", data: mod.master.map(lab), axisLine: { lineStyle: { color: "#dbe4ee" } }, axisTick: { show: false }, axisLabel: { color: "#8aa0b8", fontSize: 10.5, hideOverlap: true } },
      yAxis: { type: "category", data: mod.cats, boundaryGap: true, name: "MODCOD", nameTextStyle: { color: "#8aa0b8", fontSize: 10.5 }, axisLine: { lineStyle: { color: "#dbe4ee" } }, axisTick: { show: false }, axisLabel: { color: "#8aa0b8", fontSize: 10.5 } },
      series: mod.series.map((s) => ({
        name: s.name, type: "line", step: "end", showSymbol: true, symbolSize: 5, connectNulls: false,
        lineStyle: { width: 1.9, color: s.color, type: s.dashed ? "dashed" : "solid" },
        itemStyle: { color: s.color },
        data: s.data,
      })),
    }, true);
  }

  function renderMonitorCharts(data, dama) {
    const m = app.mon;
    const ents = data.entities || {};
    const gw = (ents.gw6 || {}).series || {};
    const sts = monSts(data);
    const dmGw = (dama && dama.series && dama.series.gw) || {};
    /* 1 前向：GW 发送（standard+premium 合计）+ 各 ST 交付；在册无窗口采样的终端进"未采集/离线"名单，不画零线 */
    const fwdTotal = mergeSum([gw["standard.throughputs.l2_to_sat_after_sched.total"], gw["premium.throughputs.l2_to_sat_after_sched.total"]]);
    const fwd = { series: [], miss: [], offline: [] };
    if (fwdTotal.ts && fwdTotal.ts.length) fwd.series.push({ name: "GW 发送合计", ts: fwdTotal.ts, v: fwdTotal.v, color: MON_GW_COLOR, area: true });
    sts.forEach((t) => {
      const s = ((ents[t.key] || {}).series || {})["lan_service_bytes.rx_delivered.rate"];
      if (s && s.ts && s.ts.length) fwd.series.push({ name: `${monStName(t.key)} 交付`, ts: s.ts, v: s.v, color: monStColor(t.key) });
      else (t.available ? fwd.miss : fwd.offline).push(monStName(t.key));
    });
    /* 2 返向：逐终端双视角同色线型区分——"ST-N 实发"实线（发送侧）vs "GW 收 ST-N"虚线（接收侧），数据来源不混用 */
    const ret = { series: [], miss: [], offline: [] };
    sts.forEach((t) => {
      const name = monStName(t.key), color = monStColor(t.key);
      const sent = ((ents[t.key] || {}).series || {})["throughputs.l2_to_sat_after_sched.total"];
      const rx = dmGw[`rx_from_${t.key}_rate`];
      let any = false;
      if (sent && sent.ts && sent.ts.length) { ret.series.push({ name: `${name} 实发`, ts: sent.ts, v: sent.v, color }); any = true; }
      if (rx && rx.ts && rx.ts.length) { ret.series.push({ name: `GW 收 ${name}`, ts: rx.ts, v: rx.v, color, dashed: true, opacity: 0.8 }); any = true; }
      if (!any) (t.available ? ret.miss : ret.offline).push(name);
    });
    /* 3 C/N：逐终端端到端两条线（P3-U4 用户决策 2026-11-30，替代原三视角）：
       "下行 GW-SAT-ST-N"（实线，ST 接收方向实测 total_cn → 决定 ST 前向/下行 MODCOD）
       "上行 ST-N-SAT-GW"（同色虚线，ST 发射段⊕GW 接收段合成 → 返向/上行 MODCOD 的依据）。
       移除原"GW 上行"（GW 馈电双段合成读数）——用户判定对运维无增量信息（上行合成线中已含
       GW 接收段），数据源与红线零变化，仅不再入图（CSV 导出仍保留 cn_gw6_db 原始列）。 */
    const cn = { series: [], miss: [], offline: [] };
    sts.forEach((t) => {
      const name = monStName(t.key), color = monStColor(t.key);
      const s = ((ents[t.key] || {}).series || {})["phy.total_cn"];
      const hasFw = !!(s && s.ts && s.ts.length);
      if (hasFw) cn.series.push({ name: `下行 GW-SAT-${name}`, ts: s.ts, v: s.v, color });
      const rt = linkCnReturn(ents, t.key);
      if (rt) cn.series.push({ name: `上行 ${name}-SAT-GW`, ts: rt.ts, v: rt.v, color, dashed: true, opacity: 0.85 });
      if (!hasFw) (t.available ? cn.miss : cn.offline).push(name);
    });
    [fwd, ret, cn].forEach((g) => { g.series = g.series.filter((x) => x.ts && x.ts.length); });
    /* 图例行数随系列数自适应（终端多时图例换行占位） */
    const gt = (n) => (n <= 4 ? 40 : n <= 8 ? 62 : 84);
    monSetOption("mon-fwd-chart", fwd.series, { unit: "kbps", legend: true, zoom: true, toolbox: true, legendTop: 24, gridTop: gt(fwd.series.length) + 18 });
    monSetOption("mon-ret-chart", ret.series, { unit: "kbps", legend: true, zoom: true, toolbox: true, legendTop: 24, gridTop: gt(ret.series.length) + 18 });
    monSetOption("mon-cn-chart", cn.series, { unit: "dB", legend: true, zoom: true, toolbox: true, legendTop: 24, gridTop: gt(cn.series.length) + 18 });
    /* 4 MODCOD：真名类目轴（前向所需 + 返向发送，V1 口径） */
    const mod = monBuildModcod(data);
    monRenderModChart(mod);
    /* 框选联动绑定；查询条件变化时复位缩放（自动刷新条件不变则保留用户缩放） */
    const qk = [m.scope, m.mode, m.range, m.task, m.winStart, m.winEnd].join("|");
    const resetZoom = m._lastQk !== qk;
    m._lastQk = qk;
    ["mon-fwd-chart", "mon-ret-chart", "mon-cn-chart"].forEach((id) => {
      const c = monGetChart(id);
      bindMonBrush(c, false);
      if (resetZoom) monResetZoom(c);
    });
    const mc = monGetChart("mon-mod-chart");
    bindMonBrush(mc, true);
    if (resetZoom) monResetZoom(mc);
    const setInfo = (id, g, unit) => { const e = $("#" + id); if (e) e.textContent = monInfoLine(g, unit); };
    setInfo("mon-fwd-info", fwd, "kbps");
    setInfo("mon-ret-info", ret, "kbps");
    setInfo("mon-cn-info", cn, "dB");
    setInfo("mon-mod-info", mod, "MODCOD");
    const cg = $("#mon-cn-gen");
    if (cg) cg.textContent = String(data.generated || "").slice(11, 19);
  }

  function exportMonitorCsv() {
    const pack = app.monData;
    if (!pack) { toast("尚无窗口数据可导出", true); return; }
    const d = pack.data;
    const m = app.mon || { scope: "overview", mode: "live", range: app.range };
    const rows = [["series", "timestamp", "value", "unit"]];
    const pushSeries = (name, s, unit) => {
      if (!s || !s.ts) return;
      s.ts.forEach((t, i) => rows.push([name, t, s.v && s.v[i] !== null && s.v[i] !== undefined ? s.v[i] : "", unit]));
    };
    const ents = d.entities || {};
    const gw = (ents.gw6 || {}).series || {};
    const dmGw = (pack.dama && pack.dama.series && pack.dama.series.gw) || {};
    const sts = monSts(d);
    const fwdTotal = mergeSum([gw["standard.throughputs.l2_to_sat_after_sched.total"], gw["premium.throughputs.l2_to_sat_after_sched.total"]]);
    pushSeries("fwd_gw_standard_kbps", gw["standard.throughputs.l2_to_sat_after_sched.total"], "kbps");
    pushSeries("fwd_gw_premium_kbps", gw["premium.throughputs.l2_to_sat_after_sched.total"], "kbps");
    pushSeries("fwd_gw_total_kbps", fwdTotal, "kbps");
    pushSeries("cn_gw6_db", gw["phy.total_cn"], "dB");
    sts.forEach((t) => {
      const s = (ents[t.key] || {}).series || {};
      pushSeries(`fwd_${t.key}_delivered_kbps`, s["lan_service_bytes.rx_delivered.rate"], "kbps");
      pushSeries(`ret_gw_rx_${t.key}_kbps`, dmGw[`rx_from_${t.key}_rate`], "kbps");
      pushSeries(`ret_${t.key}_sent_kbps`, s["throughputs.l2_to_sat_after_sched.total"], "kbps");
      pushSeries(`cn_${t.key}_db`, s["phy.total_cn"], "dB");
      const rt = linkCnReturn(ents, t.key);
      if (rt) pushSeries(`cn_${t.key}_return_synthetic_db`, rt, "dB");
      pushSeries(`modcod_${t.key}_required`, s["down_forward_modcod.required_modcod"], "id");
      pushSeries(`modcod_${t.key}_sent`, s["up_return_modcod.sent_modcod"], "id");
    });
    const csv = rows.map((r) => r.map((c) => {
      const s2c = String(c);
      return /[",;\n]/.test(s2c) ? '"' + s2c.replace(/"/g, '""') + '"' : s2c;
    }).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `monitor-${m.scope}-${m.mode}-${String(d.generated || "").replace(/[: ]/g, "-")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`已导出 ${rows.length - 1} 行窗口原始序列（在册终端 ${sts.length} 台 · 真实采样，缺测留空不补零）`);
  }

  /* ================= 3. 终端管理 ================= */
  let termTrendChart = null;   // fix 2026-11-14：选中终端走势图实例（页面重建时回收）

  function fmtTrendTs(t) { return (t || "").length >= 19 ? t.slice(11, 19) : t; }   // ISO → HH:MM:SS

  async function loadTermTrend(key) {
    /* fix 2026-11-14 空白带填充：清单卡下方渲染选中终端实时走势。
     数据源 /api/monitor/data scope=stN（真实探针 1s 桶；kpi 组强制纳入三条核心序列）。
     红线：窗口无样本 → 如实空态，不虚构曲线。 */
    const el = $("#term-trend");
    const meta = $("#term-trend-meta");
    if (!el) return;
    if (!key) {
      if (termTrendChart) { try { termTrendChart.dispose(); } catch (e) {} termTrendChart = null; }
      el.innerHTML = '<div class="empty">点击左侧终端行查看走势</div>';
      if (meta) meta.textContent = "";
      return;
    }
    let d;
    try { d = await api(`/api/monitor/data?scope=${key}&groups=kpi,fwd,link&range=${app.range}`); }
    catch (e) {
      el.innerHTML = `<div class="empty">走势加载失败：${esc(e.message)}</div>`;
      return;
    }
    const ent = (d.entities || {})[key] || {};
    const pick = (short) => { const s = (ent.series || {})[short];
      return (s && s.ts && s.ts.length) ? { ts: s.ts, v: s.v } : null; };
    const fwd = pick("lan_service_bytes.rx_delivered.rate");        // 前向接收交付（TAP 真实边界）
    const ret = pick("throughputs.l2_to_sat_after_sched.total");   // 返向调度后发送
    const cn  = pick("phy.total_cn");                               // 链路 C/N（接收视角）
    if (!fwd && !ret && !cn) {
      if (termTrendChart) { try { termTrendChart.dispose(); } catch (e) {} termTrendChart = null; }
      el.innerHTML = `<div class="empty">窗口内无该终端探针采样${ent.available === false ? "（实体未运行或窗口无样本）" : ""}——不虚构曲线</div>`;
      if (meta) meta.textContent = "";
      return;
    }
    // 主时间轴取采样最全的序列，其余按时间戳对齐（缺失秒置 null 断开，不平摊不虚构）
    const master = [fwd, ret, cn].filter(Boolean).sort((a, b) => b.ts.length - a.ts.length)[0];
    const align = (s) => {
      if (!s) return [];
      const m = new Map();
      s.ts.forEach((t, i) => m.set(t, s.v[i]));
      return master.ts.map((t) => (m.has(t) ? m.get(t) : null));
    };
    if (!termTrendChart) termTrendChart = echarts.init(el);
    termTrendChart.setOption({
      animation: false,
      color: ["#2E7CF6", "#16A34A", "#EA580C"],
      legend: { top: 0, left: "center", itemWidth: 14, textStyle: { fontSize: 11 } },
      grid: { left: 52, right: 52, top: 30, bottom: 42 },
      tooltip: { trigger: "axis", textStyle: { fontSize: 11 },
        formatter: (ps) => ps[0].axisValue + "<br/>" +
          ps.map((x) => `${x.marker}${x.seriesName}: ${x.value == null ? "—" : Number(x.value).toFixed(1)}` +
            (x.seriesId === "cn" ? " dB" : " Kbps")).join("<br/>") },
      xAxis: { type: "category", data: master.ts.map(fmtTrendTs),
        axisLabel: { fontSize: 10, interval: Math.max(0, Math.floor(master.ts.length / 6) - 1) } },
      yAxis: [
        { type: "value", name: "Kbps", nameTextStyle: { fontSize: 10 }, axisLabel: { fontSize: 10 }, splitLine: { lineStyle: { color: "#EEF2F7" } } },
        { type: "value", name: "dB", nameTextStyle: { fontSize: 10 }, axisLabel: { fontSize: 10 }, splitLine: { show: false } },
      ],
      series: [
        { id: "fwd", name: "前向接收交付", type: "line", showSymbol: false, connectNulls: false,
          data: align(fwd), lineStyle: { width: 1.5 } },
        { id: "ret", name: "返向调度后发送", type: "line", showSymbol: false, connectNulls: false,
          data: align(ret), lineStyle: { width: 1.5 } },
        { id: "cn", name: "链路 C/N", type: "line", yAxisIndex: 1, showSymbol: false, connectNulls: false,
          data: align(cn), lineStyle: { width: 1.5, type: "dashed" } },
      ].filter((s) => s.data.length),
    }, true);
    if (meta) meta.textContent = `窗口 ${app.range} min · 样本 ${master.ts.length} · 末点 ${master.ts.length ? fmtTrendTs(master.ts[master.ts.length - 1]) : "—"}`;
  }

  function renderTerminals() {
    if (termTrendChart) { try { termTrendChart.dispose(); } catch (e) {} termTrendChart = null; }   // 页面重建时回收旧实例
    $("#v2-main").innerHTML = pageHead("终端管理",
      "逐终端展示入网、工作载波组、链路质量、MODCOD、申请/受理/获配与实发/接收。点击表格行在右侧查看探针级明细与公式。V2.2 支持终端动态新增与完整删除（注册表管理）。",
      `窗口 ${app.range} min · 刷新 5 s`)
      + `<div class="kpi-row" id="term-kpis" style="margin-bottom:14px"><div class="empty" style="grid-column:1/-1">加载中…</div></div>
        <div style="display:flex;gap:10px;margin-bottom:12px;align-items:center">
          <button class="v2-btn v2-btn-primary" id="btn-provision">＋ 新增终端</button>
          <span style="font-size:12px;color:var(--muted-2)">配置生成 + GW/SAT 关联编辑 + 注册表（阶段 A，零生产影响）；重启与上线在批准窗口执行</span>
        </div>
        <div class="term-layout">
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>终端清单<span class="card-sub">点击选择查看详情与走势</span></div><span class="badge badge-info">真实探针</span></div>
            <div class="card-body tight"><div class="table-wrap" id="term-table"><div class="empty">加载中…</div></div>
              <div class="table-note" style="padding:0 6px 6px">实发 = ST l2_to_sat_after_sched.total 1 s 桶均值；GW 接收 = calcDeliver 口径；工作载波 phy 为会话级状态量（多载波由引擎写入，单载波不写）。</div>
              <div class="term-trend-head"><b>选中终端 · 实时走势</b><span class="card-sub" id="term-trend-meta"></span></div>
              <div id="term-trend" class="term-trend"><div class="empty">点击左侧终端行查看走势</div></div></div>
          </section>
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>终端详情<span class="card-sub">探针级明细</span></div><span class="badge badge-mute" id="term-detail-badge">未选择</span></div>
            <div class="card-body"><div id="term-detail" class="term-detail"><div class="empty">点击左侧终端行查看</div></div></div>
          </section>
        </div>
        <section class="card" style="margin-top:14px">
          <div class="card-head"><div class="card-title"><span class="bar"></span>终端生命周期注册表<span class="card-sub">V2.2 · tombstone / 恢复计划 / 操作审计</span></div><span class="badge badge-info" id="lifecycle-badge">注册表</span></div>
          <div class="card-body"><div id="lifecycle-view"><div class="empty">加载中…</div></div></div>
        </section>`;
    const btn = $("#btn-provision");
    if (btn) btn.onclick = openProvisionWizard;
    startPoll(loadTerminals, 5000);
  }

  async function loadTerminals() {
    try {
      const term = await api(`/api/v2/terminals?range=${app.range}`);
      app.terminals = term.terminals || [];
      if (!app.terminals.some((t) => t.key === app.termSelected)) app.termSelected = (app.terminals[0] || {}).key || "";
      renderTerminalKpis(term);
      renderTerminalTable(term);
      renderTerminalDetail();
      setUpdated(term.generated);
    } catch (e) { toast("终端数据加载失败：" + e.message, true); }
    // fix 2026-11-09 TerminalLifecycle：注册表视图（失败不影响主表）
    renderLifecycle();
  }

  /* ================= TerminalLifecycle V2.2（注册表 / 向导 / 删除） ================= */
  async function renderLifecycle() {
    const el = $("#lifecycle-view");
    if (!el) return;
    let reg = null;
    try { reg = await api("/api/v2/terminal-registry"); } catch (e) { reg = null; }
    if (!reg) { el.innerHTML = '<div class="empty">注册表接口不可用</div>'; return; }
    const badge = $("#lifecycle-badge");
    if (badge) badge.textContent = `活动 ${reg.active.length} · tombstone ${reg.tombstones.length}`;
    const actRows = reg.active.map((r) => `<tr>
        <td class="strong">${esc(r.display)}</td><td class="muted">${esc(r.terminal_key)}</td>
        <td class="muted">${esc(r.mac_address || "—")}</td><td>${esc(r.category || "—")}</td>
        <td><span class="badge ${r.status === "在线" ? "badge-ok" : r.status && r.status.startsWith("已配置") ? "badge-info" : "badge-warn"}">${esc(r.status)}</span></td>
        <td class="muted">${esc(r.tap_ip || "—")}</td>
        <td><button class="v2-btn" style="padding:3px 10px;font-size:12px" data-del="${esc(r.terminal_key)}">删除…</button></td></tr>`).join("");
    const tomRows = (reg.tombstones || []).map((r) => `<tr style="opacity:.72">
        <td class="strong">${esc(r.display)}</td><td class="muted">${esc(r.terminal_key)}</td>
        <td class="muted">${esc(r.mac_address || "—")}</td><td>${esc(r.category || "—")}</td>
        <td><span class="badge badge-mute">已删除（tombstone）</span></td>
        <td class="muted">${esc(r.deleted_at || "")}</td><td class="muted">${esc(r.history_ref || "")}</td>
        <td><button class="v2-btn v2-btn-danger" style="padding:2px 9px;font-size:11.5px" data-delnetns="${esc(r.terminal_key)}">清理网络</button></td></tr>`).join("");
    const rec = reg.recovery || {};
    const missing = (rec.missing_netns || []);
    const ops = (reg.recent_ops || []).slice(0, 8).map((o) => `<tr><td class="muted">${esc(o.ts)}</td><td>${esc(o.op)}</td><td>${esc(o.terminal_key)}</td><td>${o.outcome === "ok" ? '<span class="badge badge-ok">ok</span>' : o.outcome === "rolled_back" ? '<span class="badge badge-warn">已回滚</span>' : '<span class="badge badge-err">failed</span>'}</td></tr>`).join("");
    el.innerHTML = `
      <div class="table-wrap"><table class="v2-table compact">
        <thead><tr><th>终端</th><th>键</th><th>MAC</th><th>类别</th><th>生命周期状态</th><th>TAP IP</th><th>操作</th></tr></thead>
        <tbody>${actRows || '<tr><td colspan="7"><div class="empty">无注册终端</div></td></tr>'}</tbody></table></div>
      ${(reg.tombstones || []).length ? `<div style="margin-top:10px" class="table-wrap"><table class="v2-table compact">
        <thead><tr><th>已删除终端</th><th>键</th><th>MAC</th><th>类别</th><th>状态</th><th>删除时间</th><th>归档</th><th>操作</th></tr></thead>
        <tbody>${tomRows}</tbody></table></div>` : ""}
      <div class="term-lc-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px">
        <div class="mini-card"><div class="mini-title">重启恢复计划</div>
          <div class="mini-list">${(rec.registered || []).map((r) => `<div class="entity-line mini-row"><span class="k">ST-${esc(r.key.slice(2))} · ${esc(r.status)}</span><span class="v" style="font-size:11.5px;color:${r.netns_ok ? "var(--ok)" : "var(--warn)"}">${r.netns_ok ? "netns 就绪" : "netns 缺失"}</span>${r.netns_ok ? "" : `<button class="v2-btn v2-btn-primary" style="padding:2px 9px;font-size:11.5px" data-addnetns="${esc(r.key)}">补建网络</button>`}</div>`).join("") || '<div class="empty">无</div>'}</div>
          ${(rec.deleted_kept_off || []).length ? `<div class="table-note">已删除（不复活）：${rec.deleted_kept_off.map((d) => esc(d.key)).join("、")}</div>` : ""}
          ${missing.length ? `<div class="table-note" style="color:var(--warn)">缺失 netns：${missing.map(esc).join("、")} → ${(rec.next_steps || []).map(esc).join(" → ")}</div>` : ""}
        </div>
        <div class="mini-card"><div class="mini-title">最近生命周期操作（审计）</div>
          <div class="table-wrap"><table class="v2-table compact"><thead><tr><th>时间</th><th>操作</th><th>终端</th><th>结果</th></tr></thead><tbody>${ops || '<tr><td colspan="4"><div class="empty">暂无操作</div></td></tr>'}</tbody></table></div></div>
      </div>
      <div class="table-note">tombstone 行的 ID/MAC 不可被新终端复用；历史 CSV/日志/任务记录全部保留，可在运行诊断与测试管理查看。</div>`;
    el.querySelectorAll("[data-del]").forEach((b) => { b.onclick = () => openDeleteDialog(b.dataset.del); });
    // fix 2026-11-13：页面化单实体 netns 动作（不再需用户终端手敲 sudo agent 命令）
    el.querySelectorAll("[data-addnetns]").forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.addnetns;
        const tal = parseInt(key.slice(2), 10);
        confirmModal("补建网络资源", `将为 <b>ST-${tal}</b> 创建 netns / veth×2 / tap / 管理路由（特权代理执行，幂等：已存在则跳过）。确认执行？`, async () => {
          let d = null, err = null;
          try { d = await postJSON("/api/console/add-st-netns", { tal, confirm: true }); } catch (e) { err = e.message; }
          const r = (d && d.results && d.results[0]) || {};
          openModal("补建网络 · " + (err ? "失败" : r.status || "完成"),
            `<div style="font-size:13px;line-height:1.8">${err ? `<div style="color:var(--err)">${esc(err)}</div>` :
              `<div class="mini-card"><b>ST-${tal}</b> · 状态：${esc(r.status || "?")}${r.reason ? " — " + esc(r.reason) : ""}
               <div class="table-note">netns 实测：${r.verified && r.verified.netns_present ? "已存在 ✓" : "不存在 ✗"}</div></div>
               <div class="table-note">下一步：控制台「逆序停止全部」→「按序启动全部」使 GW/SAT 配置生效，再启动新终端。</div>`}</div>`);
          renderLifecycle();
        });
      };
    });
    el.querySelectorAll("[data-delnetns]").forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.delnetns;
        const tal = parseInt(key.slice(2), 10);
        confirmModal("清理网络资源", `将删除 <b>ST-${tal}</b>（tombstone）的 netns / veth×2 / tap。特权代理执行；netns 已不存在则自动跳过。确认执行？`, async () => {
          let d = null, err = null;
          try { d = await postJSON("/api/console/del-st-netns", { tal, confirm: true }); } catch (e) { err = e.message; }
          const r = (d && d.results && d.results[0]) || {};
          openModal("清理网络 · " + (err ? "失败" : r.status || "完成"),
            `<div style="font-size:13px;line-height:1.8">${err ? `<div style="color:var(--err)">${esc(err)}</div>` :
              `<div class="mini-card"><b>ST-${tal}</b> · 状态：${esc(r.status || "?")}${r.reason ? " — " + esc(r.reason) : ""}
               <div class="table-note">netns 实测：${r.verified && r.verified.netns_present ? "仍存在 ✗" : "已移除 ✓"}</div></div>
               <div class="table-note">建议：控制台「逆序停止全部」→「按序启动全部」重启 SAT/GW，释放 GW 侧 DAMA/CRA 残留。</div>`}</div>`);
          renderLifecycle();
        }, "确认清理");
      };
    });
  }

  function openProvisionWizard() {
    openModal("新增终端 · 向导（1/3 参数）",
      `<div style="font-size:13.5px;line-height:1.9;color:var(--ink-2)">
        <div style="margin-bottom:8px">终端类别（决定前/返向载波组与 DAMA 归属）：</div>
        <label style="display:block;margin:6px 0"><input type="radio" name="wiz-cat" value="Standard" checked>
          <b>Standard</b> — 返向 DAMA 载波 2 MHz（wf 3-4）+ 5 MHz（wf 5-12），前向 ACM 6 MHz；现行推荐配置</label>
        <label style="display:block;margin:6px 0;color:var(--muted-2)"><input type="radio" name="wiz-cat" value="Premium" disabled>
          <b>Premium</b> — <span class="warn">无返向 DAMA 载波，不可用</span>（返向频带 DAMA 载波均属 Standard；ST-2 历史启动失败同因，预检会拒绝）</label>
        <div class="table-note" style="margin-top:10px">模板基线：ST-2（Standard + Ideal 衰减，不继承 ST-1 专用雨衰）。身份（ID/MAC/IP/netns）由注册表自动分配并四方查重。</div>
      </div>`,
      `<button class="v2-btn" id="wiz-cancel">取消</button><button class="v2-btn v2-btn-primary" id="wiz-next">下一步：生成预览</button>`);
    $("#wiz-cancel").onclick = closeModal;
    $("#wiz-next").onclick = async () => {
      const cat = (document.querySelector('input[name="wiz-cat"]:checked') || {}).value || "Standard";
      openModal("新增终端 · 向导（预览生成中…）", '<div class="empty">正在计算身份分配与影响面…</div>');
      let plan;
      try { plan = await api("/api/v2/terminal-provision/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category: cat }) }); }
      catch (e) { openModal("新增终端 · 预览失败", `<div style="color:var(--err)">${esc(e.message)}</div>`); return; }
      if (!plan.ok) {
        openModal("新增终端 · 预检不通过（已拒绝）",
          `<div style="font-size:13px;line-height:1.8"><b>以下原因导致无法生成：</b><ul>${(plan.errors || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
           <div class="table-note">预检在启动前拒绝非法配置，不跳过、不屏蔽错误。</div></div>`);
        return;
      }
      const id = plan.identity || {};
      const gate = plan.agent_gate;
      const gateHtml = gate
        ? `<div class="mini-card" style="border-color:var(--warn)"><b>特权代理门：</b>${esc(gate.reason || gate.status || "")}</div>`
        : `<div class="mini-card"><b>特权代理门：</b>通过（v1.4.0 已安装）</div>`;
      openModal(`新增终端 · 向导（2/3 预览）`,
        `<div style="font-size:13px;line-height:1.75">
          <div class="mini-card"><b>将创建 ${esc(id.display)}（TAL ${id.tal_id}）</b>
            <div class="modal-kv" style="margin-top:6px">${[
              ["MAC（tap）", esc(id.mac_address)], ["emu IP", esc(id.emu_ip)], ["dev IP", esc(id.dev_ip)], ["tap IP", esc(id.tap_ip)],
              ["netns", esc(id.netns)], ["类别", esc(plan.category)]].map((r) => `<div class="k">${esc(r[0])}</div><div class="v">${r[1]}</div>`).join("")}</div></div>
          <div class="mini-card"><b>网络资源</b>（执行后在本页「补建网络」按钮完成，幂等）：${esc((plan.network || {}).netns || "—")} 的 veth×2 / tap / 管理路由</div>
          <div class="mini-card"><b>配置文件</b>（阶段 A 生成）：<div style="font-size:11.5px;color:var(--muted-2)">${(plan.config_files || []).map(esc).join("<br>")}</div></div>
          <div class="mini-card"><b>GW/SAT 关联编辑</b>（先归档，重启生效）：<div style="font-size:11.5px;color:var(--muted-2)">${(plan.assoc_edits || []).map(esc).join("<br>")}</div></div>
          <div class="mini-card" style="border-color:var(--warn)"><b>需重启实体（批准窗口，顺序固定）：</b>
            ${(plan.restart_required || []).map((r) => `<div>${r.order}. ${esc(r.entity)} — ${esc(r.reason || "")}</div>`).join("")}</div>
          ${gateHtml}
          <div class="table-note">阶段 A 全部步骤零生产影响（新目录 + 归档后的关联编辑 + 注册表）；重启/网络/上线列入批准窗口。</div>
          <label style="display:flex;gap:7px;align-items:center;margin-top:10px"><input type="checkbox" id="wiz-confirm">我已确认以上影响面（含 GW/SAT 重启清单）</label>
        </div>`,
        `<button class="v2-btn" id="wiz-back">上一步</button><button class="v2-btn v2-btn-primary" id="wiz-exec">执行新增（阶段 A）</button>`);
      $("#wiz-back").onclick = openProvisionWizard;
      $("#wiz-exec").onclick = async () => {
        if (!$("#wiz-confirm").checked) { toast("请先勾选确认影响面", true); return; }
        openModal("新增终端 · 执行中…", '<div class="empty">生成配置 → 关联编辑 → 校验 → 注册表…</div>');
        let res;
        try {
          res = await api("/api/v2/terminal-provision/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category: cat, confirm: true }) });
        } catch (e) { openModal("新增终端 · 失败", `<div style="color:var(--err)">${esc(e.message)}</div>`); return; }
        const steps = (res.steps || []).map((s) => `<li>${esc(s.step)} — <span style="color:${s.status === "ok" ? "var(--ok)" : s.status === "exists" ? "var(--muted)" : "var(--err)"}">${esc(s.status)}</span>${s.detail ? `<div style="font-size:11.5px;color:var(--muted-2)">${esc(JSON.stringify(s.detail).slice(0, 220))}</div>` : ""}</li>`).join("");
        const pending = (res.pending_production_ops || []).map((x) => `<li>${esc(x)}</li>`).join("");
        const ok = res.status === "ok";
        const rolled = res.rolled_back;
        openModal(`新增终端 · ${ok ? "完成（阶段 A）" : rolled ? "失败（已自动回滚）" : "失败"}`,
          `<div style="font-size:13px;line-height:1.8">
            ${ok ? "" : `<div class="mini-card" style="border-color:var(--err)"><b>失败原因：</b>${esc((res.errors || (res.steps || []).filter((s) => s.status === "failed").map((s) => s.step + ": " + JSON.stringify(s.detail || "")) || ["未知"]).join("；"))}</div>`}
            <div class="mini-card"><b>步骤结果</b><ul style="margin-left:16px">${steps || "<li>无</li>"}</ul>
            ${res.archive_dir ? `<div class="table-note">变更前归档：${esc(res.archive_dir)}</div>` : ""}</div>
            ${ok ? `<div class="mini-card" style="border-color:var(--warn)"><b>阶段 B 批准清单（停止待批）：</b><ol style="margin-left:16px">${pending}</ol>
              <div class="table-note">其中 sudo install 与重启需您批准执行；页面后续将如实体显示新终端（配置就绪态）。</div></div>` : ""}
          </div>`);
        if (ok) renderLifecycle();
      };
    };
  }

  async function openDeleteDialog(key) {
    openModal(`删除终端 ${key} · 预览生成中…`, '<div class="empty">正在计算影响面…</div>');
    let p;
    try { p = await api("/api/v2/terminal-delete/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) }); }
    catch (e) { openModal("删除预览失败", `<div style="color:var(--err)">${esc(e.message)}</div>`); return; }
    if (p.error) { openModal("删除预览失败", `<div style="color:var(--err)">${esc(p.error)}</div>`); return; }
    const gate = p.agent_gate;
    openModal(`删除终端 ${esc(key)} · 预览`,
      `<div style="font-size:13px;line-height:1.8">
        <div class="mini-card"><b>影响范围</b><ul style="margin-left:16px">${(p.impact || []).map(esc).map((x) => `<li>${x}</li>`).join("")}</ul></div>
        <div class="mini-card" style="border-color:var(--warn)"><b>GW 侧残留（如实告知）：</b>${esc(p.gw_side_note || "")}</div>
        <div class="mini-card"><b>需重启（批准窗口）：</b>${(p.restart_required || []).map((r) => `${r.order}. ${esc(r.entity)}`).join(" → ")}</div>
        <div class="mini-card"><b>历史数据保留</b>：<div style="font-size:11.5px;color:var(--muted-2)">${(p.history_kept || []).map(esc).join("<br>")}</div></div>
        ${gate ? `<div class="mini-card" style="border-color:var(--warn)"><b>特权代理门：</b>${esc(gate.reason || "")}</div>` : ""}
        <label style="display:flex;gap:7px;align-items:center;margin-top:10px"><input type="checkbox" id="del-confirm">我已理解影响面与 GW 残留说明，确认删除</label>
      </div>`,
      `<button class="v2-btn" id="del-cancel">取消</button><button class="v2-btn v2-btn-primary" id="del-exec">执行删除</button>`);
    $("#del-cancel").onclick = closeModal;
    $("#del-exec").onclick = async () => {
      if (!$("#del-confirm").checked) { toast("请先勾选确认", true); return; }
      openModal("删除执行中…", '<div class="empty">停进程 → 归档 → 撤销关联 → tombstone…</div>');
      let res;
      try {
        res = await api("/api/v2/terminal-delete/execute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, confirm: true }) });
      } catch (e) { openModal("删除失败", `<div style="color:var(--err)">${esc(e.message)}</div>`); return; }
      const steps = (res.steps || []).map((s) => `<li>${esc(s.step)} — <span style="color:${s.status === "ok" || s.status === "skipped" || s.status === "absent" ? "var(--ok)" : s.status === "blocked" ? "var(--warn)" : "var(--err)"}">${esc(s.status)}</span>${s.detail ? `<div style="font-size:11.5px;color:var(--muted-2)">${esc(JSON.stringify(s.detail).slice(0, 200))}</div>` : ""}</li>`).join("");
      const ok = res.status === "ok";
      openModal(`删除 ${esc(key)} · ${ok ? "完成（阶段 A）" : res.rolled_back ? "失败（已回滚）" : "失败"}`,
        `<div style="font-size:13px;line-height:1.8"><div class="mini-card"><b>步骤结果</b><ul style="margin-left:16px">${steps || "<li>无</li>"}</ul></div>
         ${ok ? `<div class="mini-card" style="border-color:var(--warn)"><b>批准清单（停止待批）：</b><ol style="margin-left:16px">${(res.pending_production_ops || []).map(esc).map((x) => `<li>${x}</li>`).join("")}</ol>
           <div class="table-note">${esc(res.gw_side_note || "")}</div></div>` : ""}</div>`);
      if (ok) renderLifecycle();
    };
  }

  function renderTerminalKpis(term) {
    const el = $("#term-kpis");
    if (!el) return;
    const ts = term.terminals || [];
    const online = ts.filter((t) => t.online === "已入网").length;
    const cnVals = ts.map((t) => t.cn_db).filter(isNum);
    const avgCn = cnVals.length ? cnVals.reduce((a, b) => a + Number(b), 0) / cnVals.length : null;
    const totalAlloc = ts.reduce((a, t) => a + (isNum(t.allocated_kbps) ? Number(t.allocated_kbps) : 0), 0);
    const totalTtp = ts.reduce((a, t) => a + (isNum(t.ttp_rate_kbps) ? Number(t.ttp_rate_kbps) : 0), 0);
    el.innerHTML = `
      <div class="kpi-tile"><div class="kpi-label">终端总数 / 已入网</div><div class="kpi-value">${ts.length}<small>/ ${online}</small></div><div class="kpi-foot">入网以 GW 逐终端上下文为准</div></div>
      <div class="kpi-tile kpi-accent-blue"><div class="kpi-label">平均 C/N</div><div class="kpi-value">${numHtml(avgCn, 2)}<small>dB</small></div><div class="kpi-foot">ST 接收端 phy.total_cn 末值</div></div>
      <div class="kpi-tile kpi-accent-amber"><div class="kpi-label">总分配之和</div><div class="kpi-value">${numHtml(totalAlloc, 0)}<small>kbps</small></div><div class="kpi-foot">CRA + RBDC（时隙取整后）</div></div>
      <div class="kpi-tile kpi-accent-teal"><div class="kpi-label">TTP 获配之和</div><div class="kpi-value">${numHtml(totalTtp, 0)}<small>kbps</small></div><div class="kpi-foot">TTP 反算，可能略高于总分配</div></div>`;
  }

  function renderTerminalTable(term) {
    const box = $("#term-table");
    if (!box) return;
    const ts = term.terminals || [];
    if (!ts.length) { box.innerHTML = '<div class="empty">窗口内无终端数据</div>'; return; }
    box.innerHTML = `<table class="v2-table compact">
      <thead><tr><th>终端</th><th>MAC</th><th>入网状态</th><th>模式 / 组</th><th>工作载波</th><th class="num">C/N dB</th><th>前向 MODCOD</th><th>返向 MODCOD</th><th class="num">申请 kbps</th><th class="num">总分配 kbps</th><th class="num">TTP kbps</th><th class="num">实发 kbps</th></tr></thead>
      <tbody>${ts.map((t, i) => `<tr class="clickable ${t.key === app.termSelected ? "sel-active" : ""}" data-idx="${i}">
        <td class="strong">${esc(t.id)}</td><td class="muted">${esc((t.mac || "未采集").slice(0, 17))}</td>
        <td>${stateBadge(t.online)}</td><td>${esc(t.mode || "—")} / ${esc(t.group || "—")}</td>
        <td>${esc(t.carrier_group_label || "未采集")}${t.phy_carrier && t.phy_carrier.available ? ` · phy ${esc(t.phy_carrier.gw_allocated)}` : ' <span class="text-muted">· phy 未采集</span>'}</td>
        <td class="num">${numHtml(t.cn_db, 2)}</td>
        <td>${esc((t.forward_modcod && t.forward_modcod.label) || "未采集")}</td>
        <td>${esc((t.return_modcod_st && t.return_modcod_st.label) || "未采集")}</td>
        <td class="num">${numHtml(t.requested_kbps, 0)}</td>
        <td class="num">${numHtml(t.allocated_kbps, 1)}</td>
        <td class="num">${numHtml(t.ttp_rate_kbps, 1)}</td>
        <td class="num">${numHtml(t.sent_kbps, 1)}</td>
      </tr>`).join("")}</tbody></table>`;
    $$("#term-table tbody tr").forEach((tr) => {
      tr.onclick = () => {
        const t = ts[Number(tr.dataset.idx)];
        app.termSelected = t.key;
        $$("#term-table tbody tr").forEach((x) => x.classList.remove("sel-active"));
        tr.classList.add("sel-active");
        renderTerminalDetail(t);
      };
    });
  }

  function renderTerminalDetail(prefer) {
    const el = $("#term-detail");
    if (!el) return;
    const t = prefer || app.terminals.find((x) => x.key === app.termSelected);
    if (!t) { el.innerHTML = '<div class="empty">点击左侧终端行查看</div>'; return; }
    const badge = $("#term-detail-badge");
    if (badge) { badge.textContent = t.id; badge.className = "badge " + (t.online === "已入网" ? "badge-ok" : "badge-warn"); }
    const phy = t.phy_carrier || {};
    const f = (k, v, cls) => `<div class="td-field"><div class="k">${esc(k)}</div><div class="v ${cls || ""}">${v}</div></div>`;
    el.innerHTML = `
      <div class="td-head"><span class="td-name">${esc(t.id)}</span>${stateBadge(t.online)}
        <span style="font-size:11.5px;color:var(--muted-2);margin-left:auto">TAL ${esc(t.tal_id)} · ${esc(t.type)}</span></div>
      <div class="td-fields">
        ${f("MAC", esc(t.mac || "未采集"))}
        ${f("进程", t.running ? `运行（PID ${esc(t.pid)}）` : "未运行", t.running ? "ok" : "warn")}
        ${f("netns", t.netns_ok ? "正常" : "异常", t.netns_ok ? "ok" : "warn")}
        ${f("CSV 新鲜度", ageText(t.csv_age_s))}
        ${f("模式 / 组", `${esc(t.mode || "—")} / ${esc(t.group || "—")}`)}
        ${f("CRA 配置 / RBDC 上限", `${numHtml(t.cra_kbps, 0)} / ${numHtml(t.rbdc_max_kbps, 0)} kbps`)}
        ${f("工作载波组", esc(t.carrier_group_label || "未采集"))}
        ${f("物理载波（GW）", phy.available ? esc(phy.gw_allocated) : "未采集")}
        ${f("物理载波（ST）", isNum(phy.st_received) ? esc(phy.st_received) : "未采集")}
        ${f("C/N", isNum(t.cn_db) ? num(t.cn_db, 2) + " dB" : "未采集", "ok")}
        ${f("前向 MODCOD", esc((t.forward_modcod && t.forward_modcod.label) || "未采集"))}
        ${f("返向 MODCOD（GW 决策）", esc((t.return_modcod_gw && t.return_modcod_gw.label) || "未采集"))}
        ${f("返向 MODCOD（ST 发送）", esc((t.return_modcod_st && t.return_modcod_st.label) || "未采集"))}
        ${f("RBDC 申请", `${numHtml(t.requested_kbps, 1)} kbps`)}
        ${f("CRA / RBDC 分配", `${numHtml(t.cra_alloc_kbps, 1)} / ${numHtml(t.rbdc_alloc_kbps, 1)} kbps`)}
        ${f("总分配", `${numHtml(t.allocated_kbps, 1)} kbps`, "ok")}
        ${f("TTP 帧数 / 容量", `${numHtml(t.ttp_frames, 0)} 帧 / ${numHtml(t.ttp_kb, 1)} kbit`)}
        ${f("TTP 获配速率", `${numHtml(t.ttp_rate_kbps, 1)} kbps`, "ok")}
        ${f("实发 / GW 接收", `${numHtml(t.sent_kbps, 1)} / ${numHtml(t.received_kbps, 1)} kbps`)}
        ${f("队列 / 丢弃", `${numHtml(t.queue_kbits, 1)} / ${numHtml(t.queue_drop_kbits, 2)} kbit`, isNum(t.queue_drop_kbits) && Number(t.queue_drop_kbits) > 0 ? "warn" : "")}
        ${f("波形组切换次数", numHtml(t.switch_count, 0))}
        ${f("物理载波切换", numHtml(phy.switch_count, 0))}
        ${f("容量耗尽次数", numHtml(phy.capacity_exhausted, 0))}
      </div>
      <div class="table-note">${esc(phy.note || modeNoteFallback())}<br>TTP 获配速率 = ttp_kb ÷ ttp_frames ÷ 26.5 ms × 1000；两级向上取整可能使获配略高于总分配，属换算关系，不是数据错误。</div>`;
    loadTermTrend(t.key);   // fix 2026-11-14：走势随选中终端联动（与详情同节奏刷新）
  }

  /* ================= 4. 信道管理 ================= */
  function renderChannels() {
    /* V2.1 port：V1「参数配置」页整页迁入，替换原三种口径信道卡；
       去掉折叠（四组同屏）并默认展开 01 组第一个实体；配置页无轮询，操作后自动刷新。 */
    $("#v2-main").innerHTML = pageHead("信道与参数配置",
      "原 V1 参数配置页整体迁入：01 信道环境 / 02 终端接入策略 / 03 前向与返向载波 / 04 网络拓扑。配置写入走 草稿 → 校验 → 差异确认 → 写入 → 回读验证；修改后需按 SAT→GW→ST 顺序重启全部实体生效（平台不自动重启）。",
      `窗口 ${app.range} min · 配置页无轮询 · 操作后自动刷新`)
      + `<div id="port-scope"><div id="pc-body"><div class="loading">正在读取实体配置…</div></div></div>`;
    if (window.__v2RenderParams) window.__v2RenderParams();
    else $("#pc-body").innerHTML = `<div class="note">v2-port.js 未加载：参数配置模块不可用（请检查前端静态资源）</div>`;
  }

  /* ================= 5. DAMA · MF-TDMA（四区重构 2026-11-07） ================= */
  /* 数据审计见 docs/DAMA_UI_DATA_AUDIT.md；重构设计见 docs/DAMA_UI_REDESIGN.md。
     分区：顶部全局概览（信息行 + 9 KPI）· A 调度闭环（逐终端表 + 两时序图）
     · B 波形组与物理载波（单/多载波分支）· C 容量池（同口径并列）· D 时频图（仅真实 TTP）。
     修复 P1-P8：GW 总分配≠TTP 获配（两级 ceil 取整分列）、受理比例不适用语义、
     组池按运行时组、折算符号标注、已入网终端 KPI、"物理载波 0"命名、波形组≠物理载波、
     单载波时隙空态表述。数据红线：缺失显示"未采集"，真实 0 显示"0"，不反推虚构。 */

  /* V2.2 五标签重构（2026-11-14，docs/DAMA_UI/02 迁移映射表）→
     V2.2.6 标签结构调整（2026-11-17，用户授权）：原「标签三 载波与资源」（三子标签：波形组与物理载波/
     容量池/MF-TDMA 时频资源）整体并入「终端资源」标签页尾部，「载波与资源」顶级标签删除（5→4）。
     子标签结构/渲染函数/数据口径零改动；旧 A-E 五区功能等价保留，动态终端零硬编码。 */
  const DAMA_TABS = [
    ["overview", "调度总览"],
    ["terminals", "终端资源"],
    ["strategy", "载波选择策略"],
    ["expert", "专家诊断"],
  ];

  /* 动态终端调色板（02 文档 §八：v2 PALETTE 顺序，页内一致，循环扩展） */
  function stColor(idx) { return PALETTE[((idx % PALETTE.length) + PALETTE.length) % PALETTE.length]; }
  function damaTerms() { return (app.damaData && app.damaData.term && app.damaData.term.terminals) || []; }
  function damaTermIdx(key) {
    const ts = damaTerms();
    for (let i = 0; i < ts.length; i++) if (ts[i].key === key) return i;
    const m = /^st(\d+)$/i.exec(String(key || ""));   // 无数据回退（纯函数测试/早期渲染）：stN → N-1
    return m ? Number(m[1]) - 1 : 0;
  }
  function damaTermName(tal) {
    const t = damaTerms().find((x) => x.key === tal);
    if (t) return t.id;
    const m = /^st(\d+)$/i.exec(String(tal || ""));   // 无数据回退：stN → ST-N
    return m ? "ST-" + m[1] : String(tal);
  }

  /* 聚合规则（03 文档 §三）：Σ 只加可用值，缺测终端列出名单不虚构为 0；全部缺测 → null */
  function damaAgg(fn) {
    const ts = damaTerms();
    const vals = ts.map(fn);
    const okIdx = [];
    const missing = [];
    ts.forEach((t, i) => { if (isNum(vals[i])) okIdx.push(i); else missing.push(t.id); });
    if (!okIdx.length) return { value: null, counted: 0, total: ts.length, missing };
    return { value: okIdx.reduce((a, i) => a + Number(vals[i]), 0), counted: okIdx.length, total: ts.length, missing };
  }
  function aggHtml(a, unit) {
    if (!a || a.value == null) return '<span class="text-muted">未采集</span>';
    let h = num(a.value, 0) + "<small>" + (unit || "kbps") + "</small>";
    if (a.counted < a.total) h += `<span class="agg-part" title="缺测终端（不虚构为 0）：${esc(a.missing.join("、"))}">部分</span>`;
    return h;
  }

  function renderDama() {
    $("#v2-main").innerHTML = pageHead("DAMA · MF-TDMA",
      "DAMA 调度闭环、终端资源、波形组与物理载波、容量池与 MF-TDMA 时频资源。全部指标来自真实探针与配置读取；时频图仅使用真实 TTP 计划，无计划不绘制。",
      `窗口 ${app.range} min · 刷新 5 s`)
      + `<div id="dama-info"><div class="empty">加载中…</div></div>
         <div class="dama-tabs" id="dama-tabs">${DAMA_TABS.map(([k, label]) =>
           `<button class="dama-tab" data-dama-tab="${k}">${esc(label)}</button>`).join("")}</div>
         <div id="dama-tab-body"><div class="empty" style="margin:18px 0">加载中…</div></div>`;
    $$("#dama-tabs .dama-tab").forEach((b) => { b.onclick = () => switchDamaTab(b.getAttribute("data-dama-tab")); });
    renderDamaTabBody(true);
    startPoll(loadDama, 5000);
  }

  function switchDamaTab(tab) {
    app.damaTab = DAMA_TABS.some(([k]) => k === tab) ? tab : "overview";
    const tabs = $$("#dama-tabs .dama-tab");
    if (!tabs.length) return;   // 非本页时忽略（测试钩子防护）
    tabs.forEach((b) => { b.classList.toggle("on", b.getAttribute("data-dama-tab") === app.damaTab); });
    if (app.damaTab === "overview") app.damaEventsForce = true;   // 切回总览：下轮轮询立即补事件
    renderDamaTabBody(true);
  }
  window.__v2DamaTab = switchDamaTab;   // 测试钩子：标签切换

  /* 标签体骨架重建（force=true：切标签/进页面）；轮询走 force=false 只更新数据区（图表无闪烁） */
  function renderDamaTabBody(force) {
    const el = $("#dama-tab-body");
    if (!el) return;
    if (force) {
      disposeDamaCharts();
      if (app.damaTab === "overview") el.innerHTML = renderDamaOverviewSkeleton();
      else if (app.damaTab === "terminals") el.innerHTML = renderDamaTerminalsSkeleton();
      else if (app.damaTab === "strategy") el.innerHTML = renderDamaStrategySkeleton();
      else el.innerHTML = renderDamaExpertSkeleton();
    }
    renderDamaTabContent();
  }

  function disposeDamaCharts() {
    Object.keys(app.damaCharts || {}).forEach((id) => {
      const c = app.damaCharts[id];
      try { c.dispose(); } catch (e) {}
    });
    app.damaCharts = {};
    app.slotChart = null;
    for (let k = app.charts.length - 1; k >= 0; k--) {
      try { if (app.charts[k] && app.charts[k].isDisposed && app.charts[k].isDisposed()) app.charts.splice(k, 1); } catch (e) {}
    }
  }

  function damaMkChart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    let c = app.damaCharts[id];
    if (!c || (c.isDisposed && c.isDisposed())) {
      c = echarts.init(el);
      app.damaCharts[id] = c;
      if (app.charts.indexOf(c) < 0) app.charts.push(c);
    }
    return c;
  }

  function renderDamaTabContent() {
    const d = app.damaData;
    if (!d) return;
    renderDamaInfo(d);
    if (app.damaTab === "overview") renderDamaOverview(d);
    else if (app.damaTab === "terminals") renderDamaTerminalsTab(d);
    else if (app.damaTab === "strategy") renderDamaStrategyTab(d);
    else {
      const rawOld = app.damaRaw;
      ensureDamaRaw().then(() => { if (app.damaRaw && app.damaRaw !== rawOld && app.damaTab === "expert") renderDamaExpertTab(app.damaData); });
      renderDamaExpertTab(d);
    }
  }

  async function loadDama() {
    if (app.damaLoading) return;   // 在途防重叠：上一轮未完成时跳过本轮（防请求雪崩）
    app.damaLoading = true;
    try {
      const r = app.range;
      /* 事件仅为总览底部卡片数据源：仅在总览标签拉取且隔轮一次（≈10s，对齐运行诊断页事件节奏）；
         其余标签不拉，降低单轮 CPU 总量（后端 dama_panel 3s 桶缓存配套，见 monitor.py） */
      app.damaPollCount = (app.damaPollCount || 0) + 1;
      const needEvents = app.damaTab === "overview" && (app.damaEventsForce || app.damaPollCount % 2 === 1);
      app.damaEventsForce = false;
      const reqs = [
        api(`/api/monitor/dama?range=${r}`),
        api("/api/v2/slots"),
        api(`/api/v2/terminals?range=${r}`),
        api(`/api/v2/channels?range=${r}`),
        api(`/api/v2/dama/carrier-strategy?minutes=${r}`),
      ];
      if (needEvents) reqs.push(api("/api/v2/events?limit=40&minutes=15"));
      const [dama, slots, term, ch, la, ev] = await Promise.all(reqs);
      app.damaData = { dama, slots, term, ch, la, events: (ev && ev.events) || ((app.damaData && app.damaData.events) || []) };
      app.slots = slots;
      app.terminals = term.terminals || [];
      renderDamaTabContent();
      setUpdated(dama.generated);
    } catch (e) { toast("DAMA 数据加载失败：" + e.message, true); }
    finally { app.damaLoading = false; }
  }

  /* 统一数据状态（03 文档 §1.3：采集服务运行中 / 数据新鲜 / 部分指标过期 / 数据不可用） */
  function damaDataState(d) {
    const terms = damaTerms();
    if (!terms.length) return { text: "实体未运行 · 数据不可用", cls: "badge-err", detail: "窗口内无任何终端数据（实体未运行或未 logon）；页面显示最后已知数据" };
    const gwStale = terms.some((t) => t.gw_data_stale);
    const gwRunning = !(d.slots && d.slots.gw_running === false);
    const slotsStale = !!(d.slots && d.slots.stale);
    const parts = [];
    if (gwStale) parts.push(`GW CSV ${ageText(terms[0].gw_csv_age_s)}前（GW 侧指标为末值）`);
    if (slotsStale) parts.push(`时隙计划 ${ageText(d.slots.age_s)}前`);
    terms.forEach((t) => { if (isNum(t.csv_age_s) && Number(t.csv_age_s) > 2) parts.push(`${t.id} CSV ${ageText(t.csv_age_s)}前`); });
    const anyRunning = terms.some((t) => t.running) || gwRunning;
    if (!anyRunning) return { text: "实体未运行 · 数据不可用", cls: "badge-err", detail: "全部实体进程未运行；页面显示最后已知数据" };
    if (parts.length) return { text: "部分指标过期", cls: "badge-warn", detail: "采集服务运行中 · 过期项：" + parts.join("；") + "（stale 阈值 2s）" };
    return { text: "数据更新正常 · 监控服务运行中", cls: "badge-ok", detail: "后端 5s 轮询；GW/ST 探针 CSV 更新 < 2s（页面级口径；全局顶栏「系统就绪」为实体级 60s 口径，两者语义不同）" };
  }

  /* 顶部信息行（V2.2.3 通俗化：算法/运行模式/返向信道配置/统计范围/自动更新/数据状态；技术口径入 tooltip） */
  function renderDamaInfo(d) {
    const el = $("#dama-info");
    if (!el) return;
    const dama = d.dama || {};
    const st = dama.status || {};
    const mode = (d.slots && d.slots.mode) || (d.term && d.term.session_mode) || {};
    const b = modeBadge(mode);
    const ret = (d.ch && d.ch.return) || {};
    const algoTxt = { Legacy: "传统 MODCOD 自适应" }[String(st.algorithm || "").trim()] || st.algorithm || "—";
    /* 配置频带数量 ≠ 实际工作的物理载波数量：单/多载波运行模式独立判别，不混用（V2.2.3 §一） */
    const bandCount = ret.carriers && ret.carriers.length ? ret.carriers.length : null;
    const cfgSrc = ret.carriers && ret.carriers.length
      ? `已配置 ${ret.carriers.length} 条返向频带` : "配置未读取";
    const cfgTech = ret.carriers && ret.carriers.length
      ? `返向 ${ret.carriers.map((c) => `${num(c.bandwidth_kbps, 0)}kHz·${esc(c.type)}`).join(" + ")}（来源：topology/carrier XML）` : "";
    const modeTxt = b.tone === "single" ? "单载波" : b.tone === "multicarrier" ? "多载波" : b.text;
    const ds = damaDataState(d);
    const modeNote = b.tone === "single"
      ? `当前运行在单载波模式。拓扑配置中虽然定义了${bandCount ? ` ${bandCount} 条` : ""}返向频带，但不代表${bandCount ? "多条" : ""}物理载波正在同时工作。`
      : b.tone === "multicarrier" ? "当前运行在多载波模式，正在工作的物理载波以实测为准。"
        : "会话模式待数据更新后自动判别。";
    el.innerHTML = `<div class="dama-info-line">
      <span><b>算法</b> ${esc(algoTxt)}</span>
      <span><b>当前运行模式</b> <span class="badge ${b.cls}" title="${esc(mode.basis || "")}">${esc(modeTxt)}</span></span>
      <span><b>当前返向信道配置</b> ${esc(cfgSrc)}${cfgTech ? `<span class="muted" title="${esc(cfgTech)}">ⓘ</span>` : ""}</span>
      <span><b>统计范围</b> 最近 ${app.range} 分钟；当前显示最新采样值</span>
      <span><b>自动更新</b> 每 5 秒一次</span>
      <span><b>最后更新</b> ${esc(String(dama.generated || st.last_ts || "—").slice(11, 19) || "—")}</span>
      <span class="dama-state-badge"><span class="badge ${ds.cls}" id="dama-data-state" title="${esc(ds.detail)}">${esc(ds.text)}</span></span>
    </div>
    <div class="dama-info-note">${esc(modeNote)}</div>`;
  }

  /* ---------------- 标签一 · 调度总览（02 文档 §三；原 10 项 KPI 值全部保留于新版布局） ---------------- */

  function renderDamaOverviewSkeleton() {
    return `
      <div class="dama-strip" id="dama-ov-kpi"></div>
      <div class="v2-page-head" style="margin:14px 0 10px"><div class="v2-page-title" style="font-size:16px">DAMA 调度闭环</div>
        <div class="v2-page-meta">终端申请 → 网关受理 → 资源安排 → 时隙计划下发 → 实际发送 → 网关接收 · 点击阶段卡可查看说明与技术口径</div></div>
      <section class="card"><div class="card-body" id="dama-ov-loop"><div class="empty">加载中…</div></div></section>
      <div class="v2-page-head" style="margin:14px 0 10px"><div class="v2-page-title" style="font-size:16px">终端调度简表</div>
        <div class="v2-page-meta">9 列速览 · 点击行展开关键字段 · 网关分配 = 固定保障（CRA）+ 已批准动态申请（RBDC）之和</div></div>
      <section class="card"><div class="card-body tight" id="dama-ov-table"><div class="empty">加载中…</div></div></section>
      <div class="ov-bottom" style="margin-top:14px">
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>关键异常与调度事件<span class="card-sub">终端调度与链路相关事件</span></div></div>
          <div class="card-body tight" id="dama-ov-events"><div class="empty">加载中…</div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>业务状态</div></div>
          <div class="card-body" id="dama-ov-biz"><div class="empty">加载中…</div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>数据更新时间</div></div>
          <div class="card-body" id="dama-ov-fresh"><div class="empty">加载中…</div></div></section>
      </div>`;
  }

  /* 闭环 6 阶段定义（V2.2.3 通俗化：name/desc 面向网管人员中文描述；probe 技术口径仅入点击详情，数据含义不变） */
  function damaStages() {
    const ts = damaTerms();
    const gw = (t) => (isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps)) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
    return [
      { key: "req", name: "终端申请资源", unit: "kbps",
        desc: "终端根据待发送的数据，向网关申请额外通信资源。",
        probe: "专业字段：RBDC 请求。ST request.rbdc（实发 CR 值）· 聚合对照 rbdc.rbdc_requested_capacity",
        agg: damaAgg((t) => t.requested_kbps), per: ts.map((t) => [t.id, t.requested_kbps, null]) },
      { key: "accept", name: "网关受理申请", unit: "kbps",
        desc: "网关根据当前可用资源和调度规则，决定满足多少动态资源需求。",
        probe: "专业字段：RBDC 受理。GW st{N}_allocation.rbdc_allocation · 聚合对照 rbdc.rbdc_allocated",
        agg: damaAgg((t) => t.rbdc_alloc_kbps), per: ts.map((t) => [t.id, t.rbdc_alloc_kbps, t.cra_alloc_kbps]) },
      { key: "alloc", name: "网关安排通信资源", unit: "kbps",
        desc: "网关将终端的固定保障资源和已批准的动态资源纳入分配计划。",
        probe: "GW st{N}_allocation.cra_allocation + .rbdc_allocation（SAMPLE_MAX 1s 桶）",
        agg: damaAgg(gw), per: ts.map((t) => [t.id, gw(t), null]) },
      { key: "ttp", name: "下发时隙计划", unit: "kbps",
        desc: "网关将资源转换为具体的返向时隙计划，通过 TTP 通知终端。",
        probe: "专业字段：TTP 计划。ST allocation.total（两级 ceil 反算；换算关系非相等，差额不互算）",
        agg: damaAgg((t) => t.allocated_kbps), per: ts.map((t) => [t.id, t.allocated_kbps, t.allocated_remaining_kbps]) },
      { key: "sent", name: "终端实际发送", unit: "kbps",
        desc: "终端按照收到的时隙计划，在指定资源位置发送业务数据。",
        probe: "ST throughputs.l2_to_sat_after_sched.total（区别于调度前业务到达）",
        agg: damaAgg((t) => t.sent_kbps), per: ts.map((t) => [t.id, t.sent_kbps, t.queue_kbits]) },
      { key: "recv", name: "网关接收数据", unit: "kbps",
        desc: "网关接收终端发来的数据，并统计实际接收速率。",
        probe: "GW service_bytes.rx_from_st{N}（差分 ×8/Δt；区别于 LAN 口径交付）",
        agg: damaAgg((t) => t.received_kbps), per: ts.map((t) => [t.id, t.received_kbps, null]) },
    ];
  }

  function renderDamaOverview(d) {
    const terms = damaTerms();
    const st = (d.dama && d.dama.status) || {};
    const online = terms.filter((t) => t.online === "已入网").length;
    const stages = damaStages();
    const remain = st.cap_total_remaining_sympf, avail = st.cap_total_available_sympf;
    const pct = isNum(remain) && isNum(avail) && Number(avail) > 0 ? Number(remain) / Number(avail) * 100 : null;
    const ds = damaDataState(d);
    /* 六 KPI 卡（数据状态为第 7 格）——V2.2.3 通俗化：名称/说明面向网管人员；技术口径移入点击详情与 tooltip，数值计算零变化 */
    const kpis = [
      ["在线终端", `${online}<small>/${terms.length || "—"} 台</small>`, "已启动并正常接入网关的终端数量",
        "严格判定：ST 进程及网络环境正常，并且网关侧存在对应终端的 DAMA 监控数据（进程+netns 运行且 GW 逐终端 DAMA 探针在场）"],
      ["固定保障速率（CRA）", kbps(st.cra_allocated_kbps, 0), "网关按照终端配置预留的固定通信资源总和",
        "数据来源：global.cra_allocated 末值（聚合；固定保障不经申请）"],
      ["网关资源分配", aggHtml(stages[2].agg), "网关根据终端固定保障资源和已批准的动态申请，为终端实际安排的资源总量",
        "技术口径：Σ逐终端 (cra_alloc+rbdc_alloc)，GW 侧时隙取整后实际分配"],
      ["终端获配资源（TTP）", aggHtml(stages[3].agg), "网关将分配结果转换为具体的返向时隙计划，并通过 TTP 下发给终端",
        "技术口径：Σ终端 allocation.total（两级向上取整，可略高于 GW 分配；换算关系非相等，差额不互算）"],
      ["终端实际发送", aggHtml(stages[4].agg), "终端按照获配资源，实际发送的业务数据速率",
        "技术口径：Σ ST l2_to_sat_after_sched.total 末值"],
      ["网关实际接收", aggHtml(stages[5].agg), "网关实际收到的终端业务数据速率",
        "技术口径：Σ rx_from_st{N} 字节差分（DAMA 路径，非 LAN 口径）"],
    ];
    const kpiEl = $("#dama-ov-kpi");
    if (kpiEl) kpiEl.innerHTML = kpis.map(([k, v, note, tech]) =>
      `<div class="strip-item dama-kpi-tile" data-kpi="${esc(k)}" title="点击查看说明与技术口径" style="cursor:pointer"><div class="strip-label">${k}</div><div class="strip-value">${v}</div>
        <div class="strip-note" title="${esc(tech)}">${esc(note)}</div></div>`).join("")
      + `<div class="strip-item"><div class="strip-label">数据状态</div>
        <div class="strip-value" style="font-size:13px"><span class="badge ${ds.cls}">${esc(ds.text)}</span></div>
        <div class="strip-note" title="${esc(ds.detail)}">${esc(ds.detail.slice(0, 60))}${ds.detail.length > 60 ? "…" : ""}</div></div>`;
    /* KPI 点击详情：通俗说明 + 技术口径（V2.2.3 §二/§八——实现细节不再上屏，点击可查） */
    $$("#dama-ov-kpi .dama-kpi-tile").forEach((tile) => {
      tile.onclick = () => {
        const it = kpis.find((x) => x[0] === tile.getAttribute("data-kpi"));
        if (!it) return;
        openModal(`${it[0]} · 指标说明`, `<div style="line-height:1.9">
          <b>通俗说明</b>：${esc(it[2])}<br/>
          <b>技术口径</b>：${esc(it[3])}<br/>
          <b>当前值</b>：${it[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}</div>
          <div class="table-note" style="margin-top:8px">技术口径与探针名称亦可在「专家诊断」标签查阅完整原始数据。</div>`);
      };
    });
    /* 闭环流程卡 */
    const loopEl = $("#dama-ov-loop");
    if (loopEl) {
      const flowHtml = stages.map((s, i) => {
        const v = s.agg.value == null ? '<span class="text-muted">未采集</span>'
          : num(s.agg.value, 0) + "<small>" + s.unit + "</small>"
            + (s.agg.counted < s.agg.total ? `<span class="agg-part" title="缺测（不虚构为 0）：${esc(s.agg.missing.join("、"))}">部分</span>` : "");
        const chip = s.key === "alloc" && pct != null
          ? `<span class="ds-cap" id="dama-ov-cap-chip" title="全局返向容量池剩余 ${numHtml(remain, 0)}/${numHtml(avail, 0)} Sym/帧，点击查看容量池">资源池剩余 ${numHtml(pct, 1)}%</span>` : "";
        const card = `<div class="dama-stage" data-stage="${s.key}" title="点击查看说明、技术口径与逐终端数值">
          <div class="ds-name">${esc(s.name)}${chip}</div><div class="ds-val">${v}</div>
          <div class="ds-desc">${esc(s.desc)}</div></div>`;
        return i < stages.length - 1 ? card + `<div class="dama-stage-arrow">→</div>` : card;
      }).join("");
      loopEl.innerHTML = `<div class="dama-flow">${flowHtml}</div>
        <div class="table-note">CRA 是预先配置的固定保障资源，不是逐次申请；RBDC 是终端提出的动态速率需求；TTP 是网关下发给终端的资源计划。
          点击任意阶段卡可查看定义、技术口径与逐终端数值。申请为真实 0 时如实显示 0（不计算受理比例）；
          「网关安排通信资源」卡角标为全局返向容量池剩余比例（点击跳转容量池）。</div>`;
      $$("#dama-ov-loop .dama-stage").forEach((el2) => {
        el2.onclick = () => {
          const s = stages.find((x) => x.key === el2.getAttribute("data-stage"));
          if (!s) return;
          const rows = s.per.filter((r) => r[1] != null).map((r) =>
            `<tr><td class="strong">${esc(r[0])}</td><td class="num">${numHtml(r[1], 0)}</td><td class="num muted">${r[2] == null ? "—" : numHtml(r[2], 0)}</td></tr>`).join("");
          openModal(s.name + " · 说明与明细",
            `<div style="line-height:1.9"><b>通俗说明</b>：${esc(s.desc)}<br/>
             <b>口径与探针</b>：${esc(s.probe)}<br/><b>聚合值</b>（末秒）：${s.agg.value == null ? "未采集" : num(s.agg.value, 0) + " " + s.unit}
             ${s.agg.counted < s.agg.total ? `（计入 ${s.agg.counted}/${s.agg.total} 台，缺测不虚构为 0：${esc(s.agg.missing.join("、"))}）` : ""}</div>
             <div class="table-wrap" style="margin-top:10px"><table class="v2-table compact">
             <thead><tr><th>终端</th><th class="num">值 ${esc(s.unit)}</th><th class="num">辅助量</th></tr></thead>
             <tbody>${rows || '<tr><td colspan="3" class="muted">窗口内无终端数据</td></tr>'}</tbody></table></div>`);
        };
      });
      const capChip = $("#dama-ov-cap-chip");
      if (capChip) capChip.onclick = () => { switchDamaTab("terminals"); setTimeout(() => { const cap = $("#dama-capacity"); if (cap) cap.scrollIntoView({ behavior: "smooth", block: "start" }); }, 80); };
    }
    /* 终端调度简表（9 列 + 行展开） */
    const tblEl = $("#dama-ov-table");
    if (tblEl) {
      const rows = terms.map((t) => {
        const gw = (isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps)) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
        /* V2.2.3 §四：物理载波——单载波会话下不将默认 ID 0 解释为真实物理载波，如实标「不适用」；多载波仍用真实 ID */
        const singleSession = t.session_mode && t.session_mode.value === "single";
        const phyRaw = t.phy_carrier && (t.phy_carrier.gw_allocated != null ? t.phy_carrier.gw_allocated : t.phy_carrier.st_received);
        const phyCell = singleSession
          ? '<span class="muted" title="单载波模式下引擎不产生物理载波探针，本列不适用（技术口径见专家诊断）">不适用（当前为单载波模式）</span>'
          : (phyRaw != null ? esc(String(phyRaw)) : '<span class="text-muted">未采集</span>');
        const open = !!(app.damaRowOpen && app.damaRowOpen[t.key]);
        const staleBadge = t.gw_data_stale ? ' <span class="badge badge-warn" title="GW 数据过期，以下为最后已知值">数据过期</span>' : "";
        return `<tr class="clickable dama-row" data-term="${esc(t.key)}">
          <td class="strong">${esc(t.id)}${staleBadge}</td>
          <td>${stateBadge(t.online)}</td>
          <td>${esc(t.carrier_group_label || "未采集")}</td>
          <td>${phyCell}</td>
          <td class="num">${numHtml(t.cn_db, 2)}</td>
          <td class="num">${numHtml(t.requested_kbps, 0)}</td>
          <td class="num"><b>${numHtml(gw, 0)}</b></td>
          <td class="num" title="网关将分配结果转换为时隙计划并经 TTP 下发（技术口径：两级向上取整后）">${numHtml(t.allocated_kbps, 0)}</td>
          <td class="num">${numHtml(t.sent_kbps, 0)}</td></tr>
        ${open ? damaRowExpandHtml(t) : ""}`;
      }).join("");
      tblEl.innerHTML = `<div class="table-wrap"><table class="v2-table compact">
        <thead><tr><th>终端</th><th>接入状态</th><th>当前波形组</th><th>当前物理载波</th><th class="num">链路质量（C/N）</th><th class="num">动态资源申请</th><th class="num">网关分配</th><th class="num">时隙计划获配</th><th class="num">实际发送速率</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="9" class="muted">窗口内无终端数据</td></tr>'}</tbody></table></div>
        <div class="table-note">网关分配 = 固定保障（CRA）+ 已批准动态申请（RBDC）之和；物理载波：单载波模式下不适用，多载波模式显示真实物理载波 ID；
          GW 数据过期时终端名旁挂过期徽标（过期数据不作为当前运行状态判断依据）。</div>`;
      $$("#dama-ov-table tr.dama-row").forEach((tr) => {
        tr.onclick = () => {
          const key = tr.getAttribute("data-term");
          app.damaRowOpen = app.damaRowOpen || {};
          app.damaRowOpen[key] = !app.damaRowOpen[key];
          renderDamaOverview(app.damaData);
        };
      });
      $$("#dama-ov-table .dama-go-term").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          app.damaTermSelected = btn.getAttribute("data-term");
          switchDamaTab("terminals");
        };
      });
    }
    renderDamaOverviewBottom(d);
  }

  function damaRowExpandHtml(t) {
    const eff = t.served_modcod && t.served_modcod.efficiency;
    const frames = isNum(t.ttp_frames) && Number(t.ttp_frames) > 0 ? Number(t.ttp_frames) : null;
    const symFrame = frames && isNum(t.ttp_kb) && isNum(eff) && Number(eff) > 0 ? (Number(t.ttp_kb) / frames) * 1000 / Number(eff) : null;
    const candTxt = isNum(t.candidate_group) && Number(t.candidate_group) === -1
      ? '当前无待切换波形组' : numHtml(t.candidate_group, 0);   /* V2.2.3 §五：-1 语义化，非 -1 时显示真实组号 */
    return `<tr class="dama-row-detail"><td colspan="9"><div class="dama-expand">
      <div class="de-grid">
        <span><b>待发送数据量</b> ${numHtml(t.queue_kbits, 1)} kbit</span>
        <span><b>发送队列丢弃量</b> ${numHtml(t.queue_drop_kbits, 2)} kbit</span>
        <span><b>当前调制与编码方式</b> ${esc((t.served_modcod && t.served_modcod.label) || "未采集")}</span>
        <span><b>网关实际接收速率</b> ${numHtml(t.received_kbps, 0)} kbps</span>
        <span title="TTP 折算近似口径，与引擎记账（容量池）不互算不相减"><b>计划分配的符号数量*</b> ${numHtml(symFrame, 0)} Sym/帧</span>
        <span title="技术口径：TTP 计划 kbit÷帧数；近似折算，非引擎记账量"><b>当前时隙计划承载量及覆盖帧数</b> ${numHtml(t.ttp_kb, 0)} kbit / ${numHtml(t.ttp_frames, 0)} 帧</span>
        <span><b>固定保障速率上限</b> ${numHtml(t.cra_kbps, 0)} · <b>动态资源申请上限</b> ${t.rbdc_enabled ? numHtml(t.rbdc_max_kbps, 0) : "未启用"} kbps</span>
        <span><b>候选波形组</b> ${candTxt} · <b>波形组切换次数</b> ${numHtml(t.switch_count, 0)} 次</span>
      </div>
      <button class="v2-btn v2-btn-sm dama-go-term" data-term="${esc(t.key)}">终端资源页查看完整明细 →</button>
    </div></td></tr>`;
  }

  function renderDamaOverviewBottom(d) {
    /* 关键异常与调度事件（V2.2.3 §六：内容文字通俗化映射，类别/实体/时间/级别保留原始字段） */
    const evEl = $("#dama-ov-events");
    if (evEl) {
      const evText = (t) => {
        const s = String(t || "");
        if (s.indexOf("波形组切换") >= 0) return "终端通信波形组发生切换";
        if (s.indexOf("申请速率变化") >= 0) return "终端申请的动态资源发生变化";
        return s;   /* 其余事件按原文显示，不做臆测翻译 */
      };
      const evCat = (c) => String(c || "") === "载波" ? "载波与波形调整" : String(c || "");
      const evs = (d.events || []).filter((e) => e.source === "dama-window" ||
        /载波|MODCOD|RBDC|DAMA/i.test(String(e.category || "") + String(e.text || ""))).slice(0, 10);
      evEl.innerHTML = evs.length ? `<div class="event-table-wrap"><table class="v2-table compact"><thead><tr><th>时间</th><th>实体</th><th>级别</th><th>类别</th><th>内容</th></tr></thead>
        <tbody>${evs.map((e) => `<tr><td class="muted">${esc(String(e.ts || "").slice(5, 19))}</td><td>${esc(e.entity)}</td>
          <td>${levelBadge(e.level)}</td><td>${esc(evCat(e.category))}</td><td title="原始记录：${esc(e.text || "")}">${esc(evText(e.text))}</td></tr>`).join("")}</tbody></table></div>`
        : '<div class="empty">窗口内无关键异常与调度事件</div>';
    }
    /* 业务状态（V2.2.3 §六通俗化；数值与判定逻辑不变） */
    const bizEl = $("#dama-ov-biz");
    if (bizEl) {
      const st = (d.dama && d.dama.status) || {};
      const cats = (d.dama.formulas && d.dama.formulas.categories) || [];
      const CAT_DESC = {
        CRA: "固定保障资源，预先为终端配置",
        RBDC: "动态速率申请，根据业务需求申请额外资源",
        VBDC: "动态数据量申请，当前未启用",
        AVBDC: "绝对积压量申请，目前尚未实现",
        FCA: "固定分配方式，目前未启用",
      };
      const catNote = cats.map((c) => `${c.key}${c.enabled ? "（已启用）" : ""}：${CAT_DESC[c.key] || c.note || "—"}`).join("；");
      const act = (d.dama.closure && d.dama.closure.active_sts) || [];
      const sentAgg = damaAgg((t) => t.sent_kbps);
      const hasTraffic = sentAgg.value != null && sentAgg.value > 0;
      bizEl.innerHTML = `<div class="dama-kvlist">
        <div><b>业务状态</b> ${hasTraffic ? '<span class="badge badge-ok">有业务流量</span>' : '<span class="badge badge-mute">空闲（实测发送速率为 0）</span>'}</div>
        <div><b>最近 ${app.range} 分钟内有业务发送的终端</b> ${act.length} 台 <span class="muted" title="技术口径：窗口内 sent_kbps 存在 >1 kbps 样本的终端（发送活动判定，非入网数）">按发送活动判定，非入网数</span></div>
        <div><b>终端动态资源申请总量</b> ${numHtml(st.rbdc_requested_kbps, 0)} kbps · <b>网关批准的动态资源总量</b> ${numHtml(st.rbdc_allocated_kbps, 0)} kbps</div>
        <div><b>当前启用的资源分配方式</b> ${esc(catNote || "未采集")}</div>
        <div class="muted" style="font-size:13px">以上为系统支持的全部资源分配方式，不存在其他生效分配类别。</div>
      </div>`;
    }
    /* 数据更新时间（V2.2.3 §七：表格化；stale 判定阈值 2s 不变） */
    const frEl = $("#dama-ov-fresh");
    if (frEl) {
      const terms = damaTerms();
      frEl.innerHTML = `<div class="dama-kvlist">
        <div class="table-wrap"><table class="v2-table compact">
          <thead><tr><th>终端</th><th>最近数据更新时间</th><th>数据状态</th></tr></thead>
          <tbody>${terms.map((t) => `<tr><td class="strong">${esc(t.id)}</td>
            <td title="技术口径：终端探针 CSV ${ageText(t.csv_age_s)}前更新；GW 侧探针 ${ageText(t.gw_csv_age_s)}前（stale 阈值 2s，探针级）">${ageText(t.csv_age_s)}前</td>
            <td>${t.gw_data_stale ? '<span class="badge badge-warn">可能过期</span>' : '<span class="badge badge-ok">更新正常</span>'}</td></tr>`).join("")
        || '<tr><td colspan="3" class="muted">窗口内无终端数据</td></tr>'}</tbody></table></div>
        <div class="muted" style="margin-top:6px;font-size:13px">系统每 5 秒刷新一次页面数据。终端及网关监控数据超过 2 秒未更新时，将提示数据可能过期。过期数据不作为当前运行状态的判断依据。</div>
      </div>`;
    }
  }

  /* A1 逐终端 16 列表（P1 修复：GW 总分配与 TTP 获配分列，不再混淆） */
  function renderDamaLoopTable(term, dama) {
    const el = $("#dama-loop-table");
    if (!el) return;
    const ts = term.terminals || [];
    const cats = (dama.formulas && dama.formulas.categories) || [];
    const catNote = cats.map((c) => `${c.key}${c.enabled ? "✓" : (c.key === "AVBDC" ? "（未实现）" : "（未启用）")}`).join(" · ");
    const enabledCats = cats.filter((c) => c.enabled).map((c) => c.key).join("+") || "—";
    const rows = ts.map((t) => {
      const eff = t.served_modcod && t.served_modcod.efficiency;
      const frames = isNum(t.ttp_frames) && Number(t.ttp_frames) > 0 ? Number(t.ttp_frames) : null;
      const symFrame = frames && isNum(t.ttp_kb) && isNum(eff) && Number(eff) > 0 ? (Number(t.ttp_kb) / frames) * 1000 / Number(eff) : null;
      const gwAlloc = isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
      return `<tr>
        <td class="strong">${esc(t.id)}</td>
        <td>${stateBadge(t.online)}</td>
        <td title="配置组 ${esc(t.group || "—")}">${esc(t.carrier_group_label || "未采集")}</td>
        <td class="num">${numHtml(t.cn_db, 2)}</td>
        <td class="num">${numHtml(t.cra_alloc_kbps, 0)}</td>
        <td class="num">${numHtml(t.requested_kbps, 0)}</td>
        <td class="num">${numHtml(t.rbdc_alloc_kbps, 0)}</td>
        <td class="num muted" title="配置生效类别（未启用/未实现项见下行注记）">${esc(enabledCats)}</td>
        <td class="num"><b>${numHtml(gwAlloc, 0)}</b></td>
        <td class="num" title="两级向上取整后">${numHtml(t.allocated_kbps, 0)}</td>
        <td class="num" title="TTP 折算=(ttp_kb÷frames)×1000÷效率，近似口径">${numHtml(symFrame, 0)}</td>
        <td class="num">${numHtml(t.sent_kbps, 0)}</td>
        <td class="num">${numHtml(t.received_kbps, 0)}</td>
        <td class="num">${numHtml(t.queue_kbits, 1)}</td>
        <td class="num">${numHtml(t.queue_drop_kbits, 2)}</td>
        <td>${esc((t.served_modcod && t.served_modcod.label) || "未采集")}</td>
      </tr>`;
    }).join("");
    el.innerHTML = `<div class="table-wrap"><table class="v2-table compact">
      <thead><tr><th>终端</th><th>入网状态</th><th>波形组</th><th class="num">C/N dB</th><th class="num">CRA</th><th class="num">RBDC 申请</th><th class="num">RBDC 受理</th><th>生效类别</th><th class="num">GW 总分配</th><th class="num">TTP 获配</th><th class="num">分配符号*</th><th class="num">实际发送</th><th class="num">GW 接收</th><th class="num">队列 kbit</th><th class="num">丢弃 kbit</th><th>MODCOD</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="16" class="muted">窗口内无终端数据</td></tr>'}</tbody></table></div>
      <div class="table-note">速率单位 kbps（末秒）；GW 总分配 = CRA+RBDC（GW 侧时隙取整后实际分配）；TTP 获配 = allocation.total（两级向上取整，可略高于 GW 总分配，属换算关系非相等）；*分配符号为 TTP 折算近似口径（效率来自波形表），与引擎组池记账（C 区）不互算。全类别状态：${esc(catNote || "未采集")}——不存在其他生效分配类别。RBDC 申请/受理为真实 0 时显示 0（受理比例不适用，不计算百分比）。</div>`;
  }

  /* gw 侧逐终端 cra+rbdc 逐秒合并（同秒相加，缺侧按 0——两条探针同源同时写入） */
  function _gwAllocSeries(dama, key) {
    const gw = (dama.series && dama.series.gw) || {};
    const a = gw[`${key}_cra_alloc`] || {};
    const b = gw[`${key}_rbdc_alloc`] || {};
    if (!a.ts || !a.ts.length) return null;
    const mb = {};
    (b.ts || []).forEach((t, i) => { mb[t] = (b.v || [])[i]; });
    const ts = [], v = [];
    a.ts.forEach((t, i) => {
      const av = (a.v || [])[i];
      const bv = t in mb ? mb[t] : 0;
      ts.push(t); v.push((av == null ? 0 : av) + (bv == null ? 0 : bv));
    });
    return { ts, v };
  }

  /* A2 两张时序图（02 文档 §四：全终端动态系列——修复 01 审计 §5-1/5-2 硬编码）；
     统一 time 轴由 baseLineOption 的 type=time 保证；颜色按终端调色板、线型按阶段。
     V2.3.0 图例层级：选中终端为主显示系列（正常不透明），其余终端弱化为辅助对比
     （低透明度细线），图例仍全部可点击切换——数据、统计口径与刷新逻辑零改动。 */
  function renderDamaTimeline(dama) {
    const s = dama.series || {};
    const terms = damaTerms();
    const mk = (base, key, baseOpacity) => {
      const o = Object.assign({ key }, base);
      if (key === app.damaTermSelected) o.opacity = baseOpacity == null ? 1 : baseOpacity;   /* 选中：主显示系列 */
      else { o.opacity = Math.min(baseOpacity == null ? 0.22 : baseOpacity * 0.4, 0.25); o.lineWidth = 1.1; }   /* 其余：辅助对比 */
      return o;
    };
    const cfg = [
      { id: "dama-tl1", mk: (st, gw, key, color, name) => {
        const merged = _gwAllocSeries(dama, key) || {};
        return [
          mk({ name: `${name} RBDC申请`, ts: (st.rbdc_requested_state || {}).ts, v: (st.rbdc_requested_state || {}).v, color, step: true }, key),
          mk({ name: `${name} GW分配`, ts: merged.ts, v: merged.v, color }, key, 0.75),
          mk({ name: `${name} TTP获配`, ts: (st.alloc_total || {}).ts, v: (st.alloc_total || {}).v, color, dashed: true }, key),
        ];
      } },
      { id: "dama-tl2", mk: (st, gw, key, color, name) => [
        mk({ name: `${name} TTP获配`, ts: (st.alloc_total || {}).ts, v: (st.alloc_total || {}).v, color, dashed: true }, key),
        mk({ name: `${name} 实发`, ts: (st.sent_kbps || {}).ts, v: (st.sent_kbps || {}).v, color }, key),
        mk({ name: `${name} GW接收`, ts: (gw[`rx_from_${key}_rate`] || {}).ts, v: (gw[`rx_from_${key}_rate`] || {}).v, color }, key),
      ] },
    ];
    cfg.forEach(({ id, mk: mkSeries }) => {
      const series = [];
      terms.forEach((t, i) => {
        const st = s[t.key] || {};
        mkSeries(st, s.gw || {}, t.key, stColor(i), t.id).forEach((x) => { if (x.ts && x.ts.length) series.push(x); });
      });
      const c = damaMkChart(id);
      if (c) c.setOption(baseLineOption(series, { unit: "kbps", legend: true, zoom: true }), true);
    });
    /* 无申请徽标：按全部终端判定（原只查 st1/st2，审计 §5-2） */
    const noReq = terms.every((t) => !(s[t.key] && s[t.key].rbdc_requested_state && (s[t.key].rbdc_requested_state.v || []).some((v) => v > 0)));
    const el1 = $("#dama-tl1");
    const head1 = el1 && el1.closest(".card") ? el1.closest(".card").querySelector(".card-head") : null;
    if (head1) {
      const old = head1.querySelector(".dama-noreq-badge");
      if (old) old.remove();
      if (noReq && terms.length) head1.insertAdjacentHTML("beforeend",
        '<span class="dama-noreq-badge badge badge-mute" style="margin-left:auto" title="RBDC 申请为真实 0（无业务请求），受理比例不适用，不计算百分比">当前无 RBDC 申请 · 受理比例不适用</span>');
    }
  }


  /* ---------------- 标签二 · 终端资源（V2.3.0 重构 2026-11-24：全宽列表 + 概况条 + 五阶段闭环
     + 更多信息折叠 + 历史曲线；原 02 文档 §四 A 区字段与口径零删减，仅调整展示层级） ---------------- */

  function renderDamaTerminalsSkeleton() {
    return `
      <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>终端列表<span class="card-sub">点击选中 · 色点为历史曲线系列色</span></div>
        <span class="card-sub" id="dama-term-detail-sub"></span></div>
        <div class="card-body tight" id="dama-term-list"><div class="empty">加载中…</div></div></section>
      <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>选中终端概况<span class="card-sub">核心状态与物理载波 · 会话级判定</span></div></div>
        <div class="card-body" id="dama-term-profile"><div class="empty">加载中…</div></div></section>
      <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>DAMA 资源调度闭环<span class="card-sub">资源配置 → 终端申请 → GW 分配 → TTP 授权 → 实际执行</span></div>
        <span class="badge badge-mute">各值独立口径 · 不混合计算</span></div>
        <div class="card-body" id="dama-loop-stages"><div class="empty">加载中…</div></div></section>
      <details class="dama-details" id="dama-term-more-wrap">
        <summary>更多终端信息（身份 / 状态 / 链路 / MODCOD / 队列 / 物理载波详情）——点击展开全量字段</summary>
        <section class="card"><div class="card-body" id="dama-term-detail"><div class="empty">加载中…</div></div></section>
      </details>
      <div class="v2-page-head" style="margin:14px 0 10px"><div class="v2-page-title" style="font-size:16px">终端资源历史曲线</div>
        <div class="v2-page-meta">全终端动态系列 · 选中终端高亮 · 申请/分配/获配 + 获配/实发/接收</div></div>
      <div class="ov-bottom">
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>申请 / 分配 / 获配<span class="card-sub">RBDC 申请 · GW 分配 · TTP 获配</span></div></div>
          <div class="card-body"><div class="chart" id="dama-tl1"></div></div></section>
        <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>获配 / 实发 / 接收<span class="card-sub">TTP 获配 · 实际发送 · GW 接收</span></div></div>
          <div class="card-body"><div class="chart" id="dama-tl2"></div></div></section>
      </div>
      <details class="dama-details" style="margin-top:14px">
        <summary>逐终端调度明细总表（16 列 · 末秒口径）——展开并排查看全部终端</summary>
        <section class="card"><div class="card-body tight" id="dama-loop-table"><div class="empty">加载中…</div></div></section>
      </details>
      <div class="v2-page-head" style="margin:16px 0 10px"><div class="v2-page-title" style="font-size:16px">载波与资源</div>
        <div class="v2-page-meta">波形组配置 · 容量池 · MF-TDMA 时频资源图（直接展示，无需切换）</div>
        <span class="badge badge-mute" id="dama-mode-badge" style="margin-left:auto">模式未知</span></div>
      ${renderDamaResourcesContent()}`;
  }

  /* V2.3.0 · 02 选中终端概况：一行紧凑信息，物理载波独立高亮块（不把波形组当物理载波） */
  function damaTermProfileHtml(t) {
    const pc = t.phy_carrier || {};
    const mode = t.session_mode || {};
    const mb = modeBadge(mode);
    const pv = (x) => (x !== null && x !== undefined ? `<b>${esc(String(x))}</b>` : '<span class="text-muted">未采集</span>');
    const idx = damaTerms().findIndex((x) => x.key === t.key);
    return `<div class="dama-profile">
      <div class="dp-id"><i class="dama-dot lg" style="background:${stColor(idx < 0 ? 0 : idx)}"></i>
        <div><div class="dp-name">${esc(t.id)}</div><div class="dp-line">${stateBadge(t.online)}</div></div></div>
      <div class="dp-kv"><div class="k">会话模式</div><div class="v"><span class="badge ${mb.cls}" title="${esc(mode.basis || "")}">${esc(mb.text)}</span></div></div>
      <div class="dp-kv"><div class="k">C/N</div><div class="v">${numHtml(t.cn_db, 2)}<small>dB</small></div></div>
      <div class="dp-kv"><div class="k">当前波形组</div><div class="v">${esc(t.carrier_group_label || "未采集")}<small class="muted">频带记账概念</small></div></div>
      <div class="dp-kv phy" title="${esc(pc.note || "")}"><div class="k">GW 分配物理载波${pc.note ? " ⓘ" : ""}</div>
        <div class="v">${pv(pc.gw_allocated)}<small>引擎 allocated_phy_carrier_id</small></div></div>
      <div class="dp-kv phy" title="${esc(pc.note || "")}"><div class="k">ST 实收物理载波${pc.note ? " ⓘ" : ""}</div>
        <div class="v">${pv(pc.st_received)}<small>TTP 解析 emu_tp_t.phy_id</small></div></div>
    </div>
    <div class="table-note" style="margin-top:8px">物理载波 ID 仅多载波会话产生（单载波会话引擎不写该列，如实显示未采集）；波形组为频带配置记账概念，与物理载波 ID 是两个口径，不互相替代。</div>`;
  }

  /* V2.3.0 · 03 DAMA 资源调度闭环：五环节横向布局；四个核心值放大；
     各环节独立口径并列展示，不做跨口径相减/混合计算。 */
  function damaLoopStagesHtml(t, dama) {
    const gwTotal = (isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps)) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
    const cats = (dama && dama.formulas && dama.formulas.categories) || [];
    const vbdcCat = cats.find((c) => c.key === "VBDC");
    const vbdcTxt = vbdcCat ? (vbdcCat.enabled ? "启用（聚合口径见明细）" : "未启用") : "未采集";
    const kvS = (k, v, hero, title) => `<div class="dsk ${hero ? "hero" : ""}"><div class="k">${k}${title ? ` <i title="${esc(title)}">?</i>` : ""}</div><div class="v">${v}</div></div>`;
    const stages = [
      { no: "①", name: "资源配置", kvs: [
        kvS("配置 CRA", numHtml(t.cra_kbps, 0) + "<small>kbps</small>", false, "终端侧配置的固定分配基线"),
        kvS("RBDC 开关", t.rbdc_enabled ? '<span class="badge badge-ok">启用</span>' : '<span class="badge badge-mute">未启用</span>'),
        kvS("RBDC 上限", numHtml(t.rbdc_max_kbps, 0) + "<small>kbps</small>"),
      ] },
      { no: "②", name: "终端申请", kvs: [
        kvS("RBDC 申请", numHtml(t.requested_kbps, 0) + "<small>kbps</small>", false, "request.rbdc 末秒（真实 0 如实显示）"),
        kvS("VBDC 申请", `<span class="text-muted" title="无逐终端 VBDC 探针；生效状态见此">${esc(vbdcTxt)}</span>`),
      ] },
      { no: "③", name: "GW 分配", kvs: [
        kvS("CRA 分配", numHtml(t.cra_alloc_kbps, 0) + "<small>kbps</small>", false, "GW 侧时隙取整后"),
        kvS("RBDC 受理", numHtml(t.rbdc_alloc_kbps, 0) + "<small>kbps</small>"),
        kvS("GW 总分配", "<b>" + numHtml(gwTotal, 0) + "</b><small>kbps</small>", true, "CRA+RBDC（GW 侧时隙取整后实际分配）"),
      ] },
      { no: "④", name: "TTP 授权", kvs: [
        kvS("TTP 获配", "<b>" + numHtml(t.allocated_kbps, 0) + "</b><small>kbps</small>", true, "allocation.total（两级向上取整，可略高于 GW 总分配，换算关系非相等）"),
        kvS("TTP 速率", numHtml(t.ttp_rate_kbps, 1) + "<small>kbps</small>", false, "(ttp_kb÷frames)×1000÷26.5ms"),
        kvS("TTP 计划", numHtml(t.ttp_kb, 0) + "<small>kbit</small> / " + numHtml(t.ttp_frames, 0) + "<small>帧</small>"),
      ] },
      { no: "⑤", name: "实际执行", kvs: [
        kvS("实际发送", "<b>" + numHtml(t.sent_kbps, 0) + "</b><small>kbps</small>", true, "ST l2_to_sat_after_sched.total 1s 桶均值"),
        kvS("GW 接收", "<b>" + numHtml(t.received_kbps, 0) + "</b><small>kbps</small>", true, "service_bytes.rx_from_stN 差分口径（解封装后以太帧）"),
      ] },
    ];
    return `<div class="dama-loop-stages">${stages.map((s, i) => `
      <div class="dloop-stage${i === 4 ? " last" : ""}">
        <div class="dloop-stage-head"><span class="stage-no">${s.no}</span>${esc(s.name)}<i class="stage-arrow" aria-hidden="true">›</i></div>
        ${s.kvs.join("")}
      </div>`).join("")}</div>
    <div class="table-note" style="margin-top:8px">五环节各值独立口径并列：GW 总分配 ≠ TTP 获配（两级向上取整）；实际发送 / GW 接收与 TTP 获配层级不同，不相减不推导丢包。TTP 已授权而实发、接收为真实 0 时如实显示，不判定为调度失败（可能无业务流量）。</div>`;
  }

  function damaTermDetailHtml(t) {
    const gw = (isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps)) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
    const eff = t.served_modcod && t.served_modcod.efficiency;
    const frames = isNum(t.ttp_frames) && Number(t.ttp_frames) > 0 ? Number(t.ttp_frames) : null;
    const symFrame = frames && isNum(t.ttp_kb) && isNum(eff) && Number(eff) > 0 ? (Number(t.ttp_kb) / frames) * 1000 / Number(eff) : null;
    const kv2 = (k, v, title) => `<div class="ckv"><div class="k">${k}${title ? ` <i title="${esc(title)}">?</i>` : ""}</div><div class="v">${v}</div></div>`;
    const pc = t.phy_carrier || {};
    return `<div class="dama-detail-sec"><div class="dds-title">身份</div><div class="carrier-kv">
      ${kv2("终端 ID", esc(t.id))}${kv2("TAL", numHtml(t.tal_id, 0))}${kv2("MAC", esc(t.mac || "—"))}${kv2("类型", esc(t.type || "—"))}
      ${kv2("配置组", esc(t.group || "—"))}${kv2("运行时组", esc(t.carrier_group_label || "未采集"), "st{N}_allocation.carrier_group_id（频带项序号，记账概念）")}
      ${kv2("候选组", numHtml(t.candidate_group, 0))}</div></div>
    <div class="dama-detail-sec"><div class="dds-title">状态</div><div class="carrier-kv">
      ${kv2("入网状态", stateBadge(t.online), t.online_basis || "")}
      ${kv2("PID", t.pid ? esc(String(t.pid)) : "—")}${kv2("CSV 龄期", ageText(t.csv_age_s))}
      ${kv2("GW 数据", t.gw_data_stale ? '<span class="badge badge-warn">过期</span>' : '<span class="badge badge-ok">新鲜</span>', "GW 探针 CSV 龄期 " + ageText(t.gw_csv_age_s))}
      ${kv2("会话模式", esc((t.session_mode && t.session_mode.value) || "未知"), (t.session_mode && t.session_mode.basis) || "")}</div></div>
    <div class="dama-detail-sec"><div class="dds-title">链路</div><div class="carrier-kv">
      ${kv2("C/N", numHtml(t.cn_db, 2) + " dB", "phy.total_cn（派生量 clear_sky − 衰减）")}
      ${kv2("前向 MODCOD", esc((t.forward_modcod && t.forward_modcod.label) || "未采集"))}
      ${kv2("返向 GW MODCOD", esc((t.return_modcod_gw && t.return_modcod_gw.label) || "未采集"))}
      ${kv2("返向 ST MODCOD", esc((t.return_modcod_st && t.return_modcod_st.label) || "未采集"))}
      ${kv2("所需 MODCOD", esc((t.required_modcod && t.required_modcod.label) || "未采集"))}</div></div>
    <div class="dama-detail-sec"><div class="dds-title">资源（末秒）</div><div class="carrier-kv">
      ${kv2("配置 CRA", numHtml(t.cra_kbps, 0) + " kbps")}
      ${kv2("RBDC 开关/上限", (t.rbdc_enabled ? "启用" : "未启用") + " · " + numHtml(t.rbdc_max_kbps, 0) + " kbps")}
      ${kv2("GW CRA 分配", numHtml(t.cra_alloc_kbps, 0) + " kbps")}
      ${kv2("GW RBDC 受理", numHtml(t.rbdc_alloc_kbps, 0) + " kbps")}
      ${kv2("GW 总分配", "<b>" + numHtml(gw, 0) + "</b> kbps", "CRA+RBDC（GW 侧时隙取整后实际分配）")}
      ${kv2("RBDC 申请", numHtml(t.requested_kbps, 0) + " kbps")}
      ${kv2("TTP 获配", numHtml(t.allocated_kbps, 0) + " kbps", "两级向上取整，可略高于 GW 总分配（换算关系非相等）")}
      ${kv2("TTP 分配剩余", numHtml(t.allocated_remaining_kbps, 0) + " kbps")}
      ${kv2("TTP 计划", numHtml(t.ttp_kb, 0) + " kbit / " + numHtml(t.ttp_frames, 0) + " 帧")}
      ${kv2("TTP 速率", numHtml(t.ttp_rate_kbps, 1) + " kbps", "(ttp_kb÷frames)×1000÷26.5ms")}
      ${kv2("分配符号*", numHtml(symFrame, 0) + " Sym/帧", "TTP 折算近似口径，与引擎组池记账不互算不相减")}
      ${kv2("实际发送", numHtml(t.sent_kbps, 0) + " kbps")}
      ${kv2("GW 接收", numHtml(t.received_kbps, 0) + " kbps")}
      ${kv2("队列", numHtml(t.queue_kbits, 1) + " kbit")}
      ${kv2("丢弃", numHtml(t.queue_drop_kbits, 2) + " kbit", "原始比特÷1000 定标（列头标注错误已修正）")}</div></div>
    <div class="dama-detail-sec"><div class="dds-title">物理载波（多载波会话才有值）</div><div class="carrier-kv">
      ${kv2("GW 分配 phy", pc.gw_allocated != null ? esc(String(pc.gw_allocated)) : '<span class="text-muted">未采集</span>', "allocated_phy_carrier_id（引擎多载波分支输出）")}
      ${kv2("ST 实收 phy", pc.st_received != null ? esc(String(pc.st_received)) : '<span class="text-muted">未采集</span>')}
      ${kv2("phy 切换", numHtml(pc.switch_count, 0) + " 次")}
      ${kv2("容量耗尽计数", numHtml(pc.capacity_exhausted, 0))}
      <div class="ckv" style="grid-column:1/-1"><div class="k">注记</div><div class="v" style="font-size:11.5px">${esc(pc.note || "—")}</div></div></div></div>`;
  }

  function renderDamaTerminalsTab(d) {
    const terms = damaTerms();
    const listEl = $("#dama-term-list");
    const detEl = $("#dama-term-detail");
    if (!listEl || !detEl) return;
    if (!terms.length) {
      listEl.innerHTML = '<div class="empty">窗口内无终端数据</div>';
      detEl.innerHTML = '<div class="empty">无选中终端</div>';
      const pf = $("#dama-term-profile"), lp = $("#dama-loop-stages");
      if (pf) pf.innerHTML = '<div class="empty">无选中终端</div>';
      if (lp) lp.innerHTML = '<div class="empty">无选中终端</div>';
      renderDamaResourcesTab(d);   /* V2.2.7：无终端数据时资源三区照常渲染 */
      return;
    }
    if (!app.damaTermSelected || !terms.some((t) => t.key === app.damaTermSelected)) app.damaTermSelected = terms[0].key;
    const sel = terms.find((t) => t.key === app.damaTermSelected);
    listEl.innerHTML = `<div class="table-wrap"><table class="v2-table compact">
      <thead><tr><th>终端</th><th>状态</th><th>波形组</th><th class="num">C/N dB</th><th class="num">GW 总分配</th><th class="num">TTP 获配</th></tr></thead>
      <tbody>${terms.map((t) => {
        const gw = (isNum(t.cra_alloc_kbps) && isNum(t.rbdc_alloc_kbps)) ? Number(t.cra_alloc_kbps) + Number(t.rbdc_alloc_kbps) : null;
        return `<tr class="clickable dama-term-sel ${t.key === app.damaTermSelected ? "sel" : ""}" data-term="${esc(t.key)}">
          <td class="strong"><i class="dama-dot" style="background:${stColor(terms.indexOf(t))}"></i>${esc(t.id)}</td>
          <td>${stateBadge(t.online)}</td>
          <td>${esc(t.carrier_group_label || "未采集")}</td>
          <td class="num">${numHtml(t.cn_db, 2)}</td>
          <td class="num">${numHtml(gw, 0)}</td>
          <td class="num">${numHtml(t.allocated_kbps, 0)}</td></tr>`;
      }).join("")}</tbody></table></div>
      <div class="table-note">点击行选中查看概况与调度闭环；色点为该终端在历史曲线中的系列颜色。</div>`;
    $$("#dama-term-list tr.dama-term-sel").forEach((tr) => {
      tr.onclick = () => { app.damaTermSelected = tr.getAttribute("data-term"); renderDamaTerminalsTab(app.damaData); };
    });
    const sub = $("#dama-term-detail-sub");
    if (sub) sub.textContent = `当前选中 ${sel.id} · 末秒口径`;
    const pfEl = $("#dama-term-profile");
    if (pfEl) pfEl.innerHTML = damaTermProfileHtml(sel);
    const lpEl = $("#dama-loop-stages");
    if (lpEl) lpEl.innerHTML = damaLoopStagesHtml(sel, d.dama);
    detEl.innerHTML = damaTermDetailHtml(sel);
    renderDamaTimeline(d.dama);
    renderDamaLoopTable(d.term, d.dama);
    renderDamaResourcesTab(d);   /* V2.2.6：载波与资源内容随终端资源页一并刷新 */
  }

  /* ---------------- 载波与资源（V2.2.6 并入终端资源页 → V2.2.7 三区平铺：子标签选择器删除，
     波形组配置/容量池/时频资源图从上到下直接展示；物理载波真实状态区删除） ---------------- */

  /* 三区平铺结构（全部直接可见，无 display 切换；渲染函数与数据口径零改动） */
  function renderDamaResourcesContent() {
    return `
      <div class="v2-page-head" style="margin:6px 0 10px"><div class="v2-page-title" style="font-size:15px">返向波形组配置</div>
        <div class="v2-page-meta" id="dama-mode-meta">频带配置项 · 非物理载波</div></div>
      <section class="card"><div class="card-body" id="dama-groups"><div class="empty">加载中…</div></div></section>
      <div class="v2-page-head" style="margin:14px 0 10px"><div class="v2-page-title" style="font-size:15px">容量池</div>
        <div class="v2-page-meta">探针末秒 · 同口径并列，不混合计算</div></div>
      <section class="card"><div class="card-body" id="dama-capacity"><div class="empty">加载中…</div></div></section>
      <div class="v2-page-head" style="margin:14px 0 10px"><div class="v2-page-title" style="font-size:15px">MF-TDMA 时频资源图</div>
        <div class="v2-page-meta">仅真实 TTP 计划 · 半开区间 [start, end)</div></div>
      <section class="card"><div class="card-head"><div class="card-title"><span class="bar"></span>时频图<span class="card-sub">横轴超帧时隙 · 纵轴物理载波 · 色分终端</span></div>
        <span class="badge badge-mute" id="dama-slot-badge">未采集</span></div>
        <div class="card-body" id="dama-slots"><div class="empty">加载中…</div></div></section>`;
  }

  function renderDamaResourcesTab(d) {
    renderDamaGroups(d.ch, d.dama, d.term, d.slots);
    renderDamaCapacity(d.dama, d.term);
    renderDamaSlots(d.slots, d.dama);
    /* 会话模式徽标（单/多载波，非配置推断）：随每轮轮询更新 */
    const m = (d.slots && d.slots.mode) || (d.term && d.term.session_mode) || null;
    const badge = $("#dama-mode-badge");
    if (badge) { const b = modeBadge(m); badge.textContent = b.text; badge.className = "badge " + b.cls; badge.title = (m && m.basis) || ""; }
  }

  /* B1 返向波形组配置（P7 修复：频带项归位为"波形组"，明示非物理载波；P3 修复：组池按组号并列 + 运行中标记） */
  function renderDamaGroups(ch, dama, term, slots) {
    const el = $("#dama-groups");
    if (!el) return;
    const ret = (ch && ch.return) || {};
    const carriers = ret.carriers || [];
    const gw = (dama.series && dama.series.gw) || {};
    const ts = (term && term.terminals) || [];
    const lastV = (key) => { const s = gw[key] || {}; const v = s.v || []; return v.length ? v[v.length - 1] : null; };
    if (!carriers.length) { el.innerHTML = '<div class="empty">返向频带配置未读取（topology/carrier XML）</div>'; return; }
    el.innerHTML = `<div class="carrier-cards">${carriers.map((c, i) => {
      const av = lastV(`cap_c${i}_available`), rm = lastV(`cap_c${i}_remaining`);
      const used = isNum(av) && isNum(rm) ? Number(av) - Number(rm) : null;
      const util = isNum(used) && isNum(av) && Number(av) > 0 ? Number(used) / Number(av) * 100 : null;
      const activeN = ts.filter((t) => isNum(t.carrier_group) && Number(t.carrier_group) === i).length;
      return `<div class="carrier-card">
        <div class="carrier-head"><span class="cid">波形组 ${i}</span>
          ${activeN > 0 ? `<span class="badge badge-ok" title="窗口内终端运行时组 ID=${i}（频带项序号，记账概念）">工作中 · ${activeN} 终端</span>` : '<span class="badge badge-mute">无终端归属</span>'}
          <span style="margin-left:auto;font-size:11px;color:var(--muted-2)">${num(c.bandwidth_kbps, 0)} kHz · ${esc(c.type)}</span></div>
        <div class="carrier-kv">
          <div class="ckv hero"><div class="k">配置带宽</div><div class="v">${num(c.bandwidth_kbps, 0)}<small>kHz</small></div></div>
          <div class="ckv"><div class="k">接入类型</div><div class="v">${esc(c.type)}</div></div>
          <div class="ckv"><div class="k">波形 ID</div><div class="v">${esc(c.wave_form || "—")}</div></div>
          <div class="ckv"><div class="k">组名（TerminalCategory）</div><div class="v">${esc(c.category || c.group || "—")}</div></div>
          <div class="ckv hero" style="grid-column:span 2"><div class="k">支持 MODCOD${c.modcod_source ? ` <i title="${esc(c.modcod_source)}">?</i>` : ""}</div>
            <div class="v" style="font-size:12.5px" title="${esc((c.modcods || []).map((m) => m.id + " " + m.label).join("\n")) || "未解析"}">${
              c.modcods && c.modcods.length
                ? esc(c.modcods.map((m) => m.id).join("、")) + `<span class="muted">（${c.modcods.length} 项，悬停看详情）</span>`
                : esc(String(c.wave_form || "—"))
            }</div></div>
          <div class="ckv hero"><div class="k">组符号池</div><div class="v">${numHtml(av, 0)}<small>Sym/帧</small></div></div>
          <div class="ckv"><div class="k">已用 / 剩余</div><div class="v">${numHtml(used, 0)} / ${numHtml(rm, 0)}</div></div>
          <div class="ckv hero"><div class="k">组池占用率</div><div class="v">${numHtml(util, 1)}<small>%</small></div></div>
        </div>
      </div>`;
    }).join("")}</div>
    <details class="dama-details" style="margin-top:10px">
      <summary>波形组技术口径与公式说明——默认折叠</summary>
      <div class="table-note" style="margin:8px 14px 10px">波形组 = 返向频带配置项（频带序号即 carrier_group_id，GW 容量记账概念），<b>不是物理载波</b>；ST 实际发送走固定仿真传输载波，不随组切换改变物理频率。组符号池来自 standard.up/return_capacity.carrier{i} 探针末秒；符号池容量 = ceil(带宽÷(1+滚降)×帧长)（引擎同式）。</div>
    </details>`;
  }

  /* C 容量池（02 文档 §五-2：C1 全局池 + C2 组池表 + C3 TTP 折算参考默认折叠；
     同一统计口径并列，禁止混合计算利用率；新增采样时间戳与探针三态状态行，修 01 审计 §4-4） */
  function renderDamaCapacity(dama, term) {
    const el = $("#dama-capacity");
    if (!el) return;
    const st = dama.status || {};
    const gw = (dama.series && dama.series.gw) || {};
    const lastV = (key) => { const s = gw[key] || {}; const v = s.v || []; return v.length ? v[v.length - 1] : null; };
    const lastTs = (key) => { const s = gw[key] || {}; const t = s.ts || []; return t.length ? t[t.length - 1] : null; };
    const ret = ((app.slots && app.slots.mode) || {}).value;
    const ts = (term && term.terminals) || [];
    const av = st.cap_total_available_sympf, rm = st.cap_total_remaining_sympf;
    const sampleTs = lastTs("cap_total_available") || st.last_ts;
    /* 状态三态（03 文档 §1.3）：探针未注册（无序列）/ 无数据（列在无值）/ 数据过期（CSV 超阈） */
    const termsAll = damaTerms();
    const gwStale = termsAll.length ? termsAll[0].gw_data_stale : !!(app.slots && app.slots.stale);
    const anyGroupSeries = ["cap_c0_available", "cap_c1_available", "cap_c0_remaining", "cap_c1_remaining"].some((k) => lastV(k) != null);
    const stateBadgeCap = !anyGroupSeries && av == null
      ? '<span class="badge badge-mute" title="容量探针列不在或窗口内无值——区分：列不在=未注册（引擎未安装容量探针）；列在无值=无数据">容量探针未注册/无数据</span>'
      : gwStale
        ? '<span class="badge badge-warn" title="GW 探针 CSV 数据过期（阈值 2s）——以下为最后已知值">数据过期</span>'
        : '<span class="badge badge-ok" title="GW 容量探针序列窗口内有值且 CSV 新鲜">数据新鲜</span>';
    const used = isNum(av) && isNum(rm) ? Number(av) - Number(rm) : null;
    const util = isNum(used) && isNum(av) && Number(av) > 0 ? Number(used) / Number(av) * 100 : null;
    const groups = [];
    for (let i = 0; i < 4; i++) {
      const gav = lastV(`cap_c${i}_available`), grm = lastV(`cap_c${i}_remaining`);
      if (gav == null && grm == null) continue;
      const gusd = isNum(gav) && isNum(grm) ? Number(gav) - Number(grm) : null;
      const gut = isNum(gusd) && isNum(gav) && Number(gav) > 0 ? Number(gusd) / Number(gav) * 100 : null;
      const activeN = ts.filter((t) => isNum(t.carrier_group) && Number(t.carrier_group) === i).length;
      groups.push(`<tr><td class="strong">波形组 ${i}</td><td class="num">${numHtml(gav, 0)}</td><td class="num">${numHtml(gusd, 0)}</td><td class="num">${numHtml(grm, 0)}</td><td class="num">${numHtml(gut, 1)}%</td><td>${activeN > 0 ? `<span class="badge badge-ok">工作中（${activeN} 终端）</span>` : '<span class="badge badge-mute">无归属</span>'}</td></tr>`);
    }
    const refRows = ts.map((t) => {
      const eff = t.served_modcod && t.served_modcod.efficiency;
      const frames = isNum(t.ttp_frames) && Number(t.ttp_frames) > 0 ? Number(t.ttp_frames) : null;
      const symFrame = frames && isNum(t.ttp_kb) && isNum(eff) && Number(eff) > 0 ? (Number(t.ttp_kb) / frames) * 1000 / Number(eff) : null;
      return `<tr><td class="strong">${esc(t.id)}</td><td class="num">${numHtml(t.allocated_kbps, 0)}</td><td class="num">${numHtml(t.ttp_rate_kbps, 1)}</td><td class="num">${numHtml(symFrame, 0)}</td></tr>`;
    }).join("");
    el.innerHTML = `
      <div class="dama-cap-head">
        <div class="dc-main">
          <div class="dc-k">全局返向总池<span class="dc-scope">up/return_total_capacity 探针末秒 · = 各波形组池之和</span></div>
          <div class="dc-v">${numHtml(av, 0)}<small>Sym/帧</small></div>
          <div class="dc-sub">已用 <b>${numHtml(used, 0)}</b> · 剩余 <b>${numHtml(rm, 0)}</b> · 利用率 <b>${numHtml(util, 1)}%</b> · 采样 <b>${esc(String(sampleTs || "—").slice(11, 19) || "—")}</b></div>
          <div class="util-bar lg"><i class="${util > 85 ? "warn" : ""}" style="width:${Math.min(100, util || 0)}%"></i></div>
        </div>
        <div class="dc-side"><table class="v2-table compact">
          <thead><tr><th>组池</th><th class="num">总容量</th><th class="num">已用</th><th class="num">剩余</th><th class="num">占用率</th><th>归属</th></tr></thead>
          <tbody>${groups.join("") || '<tr><td colspan="6" class="muted">组池探针未采集（未注册/无数据区分见状态徽标）</td></tr>'}</tbody></table></div>
      </div>
      <div class="dama-cap-state" style="margin-top:8px">${stateBadgeCap}
        <span class="muted" style="font-size:11.5px">高负载下组级剩余可为负（引擎记账行为，开放问题 P3）——如实显示不改数。</span></div>
      <details class="dama-details" style="margin-top:10px">
        <summary>终端 TTP 折算参考（非引擎资源池记账口径 · 默认折叠）</summary>
        <div class="table-wrap" style="margin-top:8px"><table class="v2-table compact">
        <thead><tr><th>终端（TTP 折算参考）</th><th class="num">GW 总分配 kbps</th><th class="num">TTP 获配 kbps</th><th class="num">折算符号 Sym/帧</th></tr></thead>
        <tbody>${refRows || '<tr><td colspan="4" class="muted">无终端数据</td></tr>'}</tbody></table></div>
        <div class="table-note">四不原则：与引擎记账值不相加、不相减、不推导剩余、不互相替代（换算基准不同，实测差 2,390 Sym/帧属口径差异非数据错误）。</div>
      </details>
      <details class="dama-details" style="margin-top:8px">
        <summary>容量池技术口径与公式说明——默认折叠</summary>
        <div class="table-note" style="margin:8px 14px 10px">全局池/组池"已用"为探针差分（同一秒、同一记账口径，可与剩余互验）；终端"折算符号"由 TTP 计划按服务 MODCOD 效率折算（近似口径），与引擎组池记账的换算基准不同，<b>两者不互算、不相减</b>；引擎侧占用符号的精确公式待引擎源码专项核验（审计待核验项 §5.1）。${esc(ret === "multicarrier" ? "多载波会话：组池序号=频带项序号，物理载波容量另见波形组与物理载波子标签。" : ret === "single" ? "单载波会话：组池序号=频带项序号（carrier_group_id 记账概念），非物理载波 ID。" : "会话模式未判定：组池序号=频带项序号（记账概念），与物理载波 ID 是两个概念。")}</div>
      </details>`;
  }


  /* D 时频图（part3，2026-11-07 重构）：仅真实 TTP 计划绘制；终端/物理载波双维筛选 chips；
     P8 空态表述——单载波会话协议层仍有时隙分配（A 区 TTP 获配可证），仅引擎多载波分支写逐时隙计划；
     空态紧凑（slim），不占大面积。 */

  function buildSlotChartOption(data, selectedTs, filter) {
    const flt = filter || { tal: "all", phy: "all" };
    const sfs = (data && data.superframes) || [];
    if (!sfs.length) return null;
    let entry = sfs[sfs.length - 1];
    const found = selectedTs && sfs.find((s) => s.ts === selectedTs);
    if (found) entry = found;
    let plans = entry.plans || [];
    if (flt.tal !== "all") plans = plans.filter((p) => p.tal === flt.tal);
    if (flt.phy !== "all") plans = plans.filter((p) => String(p.phy_carrier_id) === String(flt.phy));
    if (!plans.length) return null;
    const phys = Array.from(new Set(plans.map((p) => String(p.phy_carrier_id))))
      .sort((a, b) => Number(a) - Number(b));
    const maxEnd = Math.max(1, ...plans.map((p) => Number(p.slot_start) + Number(p.slot_count)));
    /* fix 2026-11-14 DAMA_UI V2.2（01 审计 §5-4/5-5）：系列/颜色/名称按计划实际终端动态生成，
       不再硬编码 st1/st2；颜色与 A2 曲线同调色板（stColor(damaTermIdx)），任意终端数可扩展。 */
    const tals = Array.from(new Set(plans.map((p) => p.tal))).sort();
    const series = tals.map((tal) => {
      const color = stColor(damaTermIdx(tal));
      const name = damaTermName(tal);
      const items = plans.filter((p) => p.tal === tal).map((p) => [
        Number(p.slot_start), Number(p.slot_start) + Number(p.slot_count),
        phys.indexOf(String(p.phy_carrier_id)), p,
      ]);
      return {
        name,
        type: "custom",
        itemStyle: { color },
        data: items,
        renderItem: (params, api) => {
          const x0 = api.coord([api.value(0), api.value(2)]);
          const x1 = api.coord([api.value(1), api.value(2)]);
          const h = api.size([0, 1])[1] * 0.6;
          const rect = echarts.graphic.clipRectByRect(
            { x: x0[0], y: x0[1] - h / 2, width: Math.max(2, x1[0] - x0[0]), height: h },
            { x: params.coordSys.x, y: params.coordSys.y, width: params.coordSys.width, height: params.coordSys.height }
          );
          if (!rect) return;
          return { type: "rect", shape: rect, style: { fill: color, opacity: 0.85, stroke: "#fff", lineWidth: 1 } };
        },
      };
    });
    return {
      animation: false,
      grid: { left: 66, right: 22, top: 40, bottom: 38 },
      legend: { top: 6, right: 10, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 11, color: "#64748b" } },
      tooltip: {
        trigger: "item",
        backgroundColor: "rgba(15,33,52,.92)",
        borderWidth: 0,
        textStyle: { color: "#e8f1fa", fontSize: 11 },
        formatter: (p) => {
          const plan = p.value && p.value[3];
          if (!plan) return "";
          return `${esc(damaTermName(plan.tal))} · 物理载波 ${plan.phy_carrier_id}<br/>时隙 [${plan.slot_start}, ${plan.slot_start + plan.slot_count})<br/>`
            + `符号 [${plan.sym_start}, ${plan.sym_start + plan.sym_count})<br/>计划容量 ${plan.plan_kbit} kbit/帧<br/>SF#${plan.sf} · frame ${plan.frame_id}`;
        },
      },
      xAxis: {
        type: "value", min: 0, max: maxEnd,
        name: "超帧内时隙序号", nameLocation: "middle", nameGap: 24,
        nameTextStyle: { color: "#8aa0b8", fontSize: 10 },
        axisLabel: { color: "#8aa0b8", fontSize: 10 },
        axisLine: { lineStyle: { color: "#dbe4ee" } },
        splitLine: { lineStyle: { color: "#eef2f7" } },
      },
      yAxis: {
        type: "category",
        data: phys.map((x) => `载波 ${x}`),
        axisLabel: { color: "#64748b", fontSize: 11 },
        axisLine: { lineStyle: { color: "#dbe4ee" } },
        splitLine: { show: true, lineStyle: { color: "#eef2f7" } },
      },
      series,
    };
  }

  function renderDamaSlots(slots, dama) {
    const el = $("#dama-slots");
    if (!el) return;
    const badge = $("#dama-slot-badge");
    /* fix 2026-11-14 DAMA_UI V2.2（01 审计 §4-3）：状态优先级
       数据过期 > 离线 > 未注册 > 已注册无计划 > 有计划（03 文档 §1.2）——
       过期时不再与"已注册无计划"并存显示，明确"无法判断当前计划"。 */
    const state = slots && slots.state ? slots.state : (slots && slots.available ? 3 : 1);
    const eff = slots && slots.state_effective;
    const gwOff = slots && slots.gw_running === false;
    let badgeText, badgeCls;
    if (eff === "stale" || (slots && slots.stale && state >= 2)) { badgeText = "数据过期 · 无法判断当前计划"; badgeCls = "badge-warn"; }
    else if (gwOff && state === 1) { badgeText = "GW 离线 · 探针状态不可判定"; badgeCls = "badge-err"; }
    else if (eff === "unregistered" || state === 1) { badgeText = "未注册"; badgeCls = "badge-mute"; }
    else if (eff === "registered_no_data" || state === 2) { badgeText = "已注册 · 无计划"; badgeCls = "badge-warn"; }
    else { badgeText = slots && slots.stale ? "过期" : "已采集"; badgeCls = slots && slots.stale ? "badge-warn" : "badge-ok"; }
    if (badge) { badge.textContent = badgeText; badge.className = "badge " + badgeCls; }
    disposeSlotChart();
    const sym = dama && dama.status && dama.status.cap_total_available_sympf;
    const staleLine = slots && slots.stale
      ? `<p style="margin-top:5px">${esc(slots.stale_reason || ("状态数据过期：GW 探针 CSV 最近更新 " + (slots.age_s != null ? num(slots.age_s, 1) + " 秒前" : "未知") + "（阈值 " + ((slots.fidelity && slots.fidelity.stale_after_s) || 2) + "s）"))}${slots.stale_reason ? "" : "，以下判断基于最后已知数据。"}</p>` : "";

    if (state === 1) {
      el.innerHTML = `<div class="slot-empty slim">
          <div class="icon">∅</div>
          <div><h4>MF-TDMA 时隙图暂不可用：${gwOff ? "GW 实体未运行" : "时隙探针未注册"}</h4>
            <p>${esc((slots && slots.reason) || "接口未返回原因")}</p>
            ${staleLine}
            <p style="margin-top:5px">当前返向容量池可用 <b>${numHtml(sym, 0)}</b> Sym/帧（探针末值）。资源分配状态另见调度总览与容量池子标签。</p>
            <div class="probe-req">${((slots && slots.required_probes) || []).map((p) => `<span>${esc(p)}</span>`).join("")}</div>
          </div>
        </div>
        <div class="table-note" style="margin-top:8px">${esc((slots && slots.note) || "")}</div>`;
      return;
    }

    if (state === 2) {
      const m = (slots && slots.mode) || {};
      const singleHint = m.value === "single"
        ? "当前为单载波会话（表头证据）：协议层仍按 CRA/RBDC 产生时隙分配（调度总览「TTP 获配」可证），引擎仅多载波 buildTtpMulticarrier 分支把逐时隙计划写入探针 CSV，故此处无明细可绘。"
        : "";
      const staleHead = slots && slots.stale
        ? "时隙探针已注册 · <b>数据过期，当前是否有计划无法判断</b>"
        : "时隙探针已注册 · 无逐时隙计划";
      el.innerHTML = `<div class="slot-empty slim">
          <div class="icon">∅</div>
          <div><h4>${staleHead}</h4>
            <p>${esc((slots && slots.reason) || "")}</p>
            ${singleHint ? `<p style="margin-top:5px">${esc(singleHint)}</p>` : ""}
            ${staleLine}
            <p style="margin-top:5px">当前容量池可用 <b>${numHtml(sym, 0)}</b> Sym/帧。列存在 = 引擎 v6 已安装；无值 ≠ 未注册。</p>
          </div>
        </div>
        <div class="table-note" style="margin-top:8px">${esc((slots && slots.note) || "")}</div>`;
      return;
    }

    const sfs = slots.superframes || [];
    if (!sfs.length) {
      el.innerHTML = '<div class="slot-empty slim"><div class="icon">∅</div><div>时隙接口返回可用但无代表超帧，请刷新重试。</div></div>';
      return;
    }
    const latest = sfs[sfs.length - 1];
    let selected = app.slotSelectedTs;
    if (!selected || !sfs.some((s) => s.ts === selected)) selected = latest.ts;
    app.slotSelectedTs = selected;
    const entry = sfs.find((s) => s.ts === selected) || latest;
    const allPlans = sfs.reduce((a, s) => a.concat(s.plans || []), []);
    const tals = Array.from(new Set(allPlans.map((p) => p.tal))).sort();
    const phys = Array.from(new Set(allPlans.map((p) => String(p.phy_carrier_id)))).sort((a, b) => Number(a) - Number(b));
    const chip = (kind, val, label) => `<button class="slot-chip ${app.slotFilter[kind] === val ? "on" : ""}" data-${kind}="${esc(val)}">${esc(label)}</button>`;
    const filterRow = `<span class="slot-filter">终端：${chip("tal", "all", "全部")}${tals.map((t) => chip("tal", t, damaTermName(t))).join("")}</span>
      <span class="slot-filter">物理载波：${chip("phy", "all", "全部")}${phys.map((p) => chip("phy", p, "载波 " + p)).join("")}</span>`;
    const staleBanner = slots.stale
      ? `<div class="slot-stale">数据过期：GW 探针 CSV 最近更新 ${slots.age_s != null ? num(slots.age_s, 1) + " 秒前" : "未知"}（阈值 ${slots.fidelity.stale_after_s}s）。下图仅为最后已知计划，不代表当前实时状态。</div>`
      : "";
    const options = sfs.slice().reverse().map((s) => `<option value="${esc(s.ts)}" ${s.ts === selected ? "selected" : ""}>${esc(String(s.ts || "").slice(11, 23))} · SF#${esc(s.sf)}</option>`).join("");
    const entryPlans = entry.plans || [];
    let plans = entryPlans;
    if (app.slotFilter.tal !== "all") plans = plans.filter((p) => p.tal === app.slotFilter.tal);
    if (app.slotFilter.phy !== "all") plans = plans.filter((p) => String(p.phy_carrier_id) === String(app.slotFilter.phy));
    const planRows = plans.map((p) => `<tr>
      <td class="strong"><i class="dama-dot" style="background:${stColor(damaTermIdx(p.tal))}"></i>${esc(damaTermName(p.tal))}</td>
      <td class="num">${esc(p.phy_carrier_id)}</td>
      <td class="num">[${esc(p.slot_start)}, ${esc(p.slot_start + p.slot_count)})</td>
      <td class="num">[${esc(p.sym_start)}, ${esc(p.sym_start + p.sym_count)})</td>
      <td class="num">${numHtml(p.plan_kbit, 1)}</td>
      <td class="num">${esc(p.frame_id)}</td></tr>`).join("");
    const noPlanText = entryPlans.length ? "当前筛选在该代表超帧无计划行，请调整筛选" : "该代表超帧无计划";
    const legendTals = Array.from(new Set((entry.plans || []).map((p) => p.tal))).sort();
    el.innerHTML = `${staleBanner}
      <div class="slot-toolbar">
        <label>代表超帧 <select id="slot-sf-select">${options}</select></label>
        ${filterRow}
        <span class="slot-meta">SF#${esc(entry.sf)} · ${esc(entry.ts)} · ${sfs.length} 个代表超帧${slots.window && slots.window.sampled ? "（均匀抽样）" : ""}${slots.stale ? " · 数据过期" : ""}</span>
      </div>
      ${plans.length
        ? `<div class="slot-chart" id="slot-chart"></div>
           <div class="slot-legend">${legendTals.map((tal) => `<span><i style="background:${stColor(damaTermIdx(tal))}"></i>${esc(damaTermName(tal))}</span>`).join("")}
             <span class="slot-fidelity">${esc(slots.fidelity.representative)}；${esc(slots.fidelity.limitation)}</span></div>`
        : `<div class="slot-empty slim" style="margin:4px 0 8px"><div class="icon">∅</div><div>${esc(noPlanText)}。</div></div>`}
      <div class="table-wrap" style="margin-top:10px"><table class="v2-table compact">
        <thead><tr><th>终端</th><th class="num">物理载波</th><th class="num">时隙区间 [start,end)</th><th class="num">符号区间 [start,end)</th><th class="num">计划容量 kbit</th><th class="num">帧号</th></tr></thead>
        <tbody>${planRows || `<tr><td colspan="6" class="muted">${esc(noPlanText)}</td></tr>`}</tbody></table></div>
      <div class="table-note">${esc(slots.note || "")} 窗口 ${esc(slots.window.start)} ~ ${esc(slots.window.end)}，扫描 ${slots.window.rows_scanned} 行。</div>`;
    if (plans.length) {
      const c = damaMkChart("slot-chart");
      if (c) {
        c.setOption(buildSlotChartOption(slots, selected, app.slotFilter), true);
        app.slotChart = c;
      }
    }
    const sel = $("#slot-sf-select");
    if (sel) sel.onchange = (e) => {
      app.slotSelectedTs = e.target.value;
      renderDamaSlots(slots, dama);
    };
    $$(".slot-chip[data-tal]", el).forEach((b) => { b.onclick = () => { app.slotFilter.tal = b.getAttribute("data-tal"); renderDamaSlots(slots, dama); }; });
    $$(".slot-chip[data-phy]", el).forEach((b) => { b.onclick = () => { app.slotFilter.phy = b.getAttribute("data-phy"); renderDamaSlots(slots, dama); }; });
  }

  /* ================= 6. 测试管理（运行控制 + 测试） ================= */
  function renderTesting() {
    /* V2.1 port：V1 业务测试工作台（/#/testing）整页迁入，替换原「发起测试」+「最近任务」两卡；
       运行控制卡（实体启停/预热）保留。原发起卡的下拉框传 conf_dir（如 gw）而后端
       tester.validate 只认 netns 名（gw6）导致必败——V1 工作台正确传参，随迁移一并修复。 */
    $("#v2-main").innerHTML = pageHead("测试管理",
      "运行控制（实体启停 / 预热）与真实流量测试工作台（V1 整体迁入：五任务 · 多终端并发与双向同时 · 结果自动归档）。所有有影响操作均需显式确认；页面打开不自动执行任何操作。",
      "真实执行 · 结果自动归档")
      + `<div class="stack">
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>运行控制<span class="card-sub">实体启动 / 停止 / 网络初始化 / 一键预热</span></div>
              <span class="badge badge-warn" id="runctl-auth">检查授权…</span></div>
            <div class="card-body">
              <div class="runctl-ents" id="runctl-ents"><div class="empty" style="grid-column:1/-1">加载中…</div></div>
              <div class="runctl-actions">
                <button class="v2-btn v2-btn-navy" id="rc-start-all">按序启动全部（SAT→GW→ST）</button>
                <button class="v2-btn v2-btn-danger" id="rc-stop-all">逆序停止全部（确认）</button>
                <button class="v2-btn v2-btn-ghost" id="rc-init-netns" title="仅当命名空间缺失时使用">初始化网络命名空间</button>
                <button class="v2-btn v2-btn-primary" id="rc-warmup">一键预热（启动 + ping 冒烟）</button>
              </div>
              <div class="runctl-result" id="runctl-result">尚未执行操作。</div>
              <div class="table-note">启停经白名单特权代理执行（先查依赖/未运行才动手，不做宽泛 kill）；「预热」会尝试启动全部实体并跑一次 ping 冒烟测试。未授权时如实提示，不伪报成功。</div>
            </div>
          </section>
          <div id="port-scope"><div id="tb-wrap"><div class="loading">正在加载测试工作台…</div></div></div>
        </div>`;
    bindRunCtl();
    loadRunCtl();
    if (window.__v2RenderTesting) window.__v2RenderTesting();
    else $("#tb-wrap").innerHTML = `<div class="note">v2-port.js 未加载：测试工作台不可用（请检查前端静态资源）</div>`;
  }

  function renderRunCtlEnts(cs) {
    const el = $("#runctl-ents");
    if (!el) return;
    el.innerHTML = (cs.entities || []).map((e) => {
      const cls = entityChipCls(e);
      return `<div class="runctl-ent">
        <div class="runctl-ent-name"><span class="status-dot ${cls === "ok" ? "dot-green" : cls === "warn" ? "dot-amber" : "dot-red"}"></span>${esc(e.display)}</div>
        <div class="runctl-ent-meta">${e.running ? `PID ${esc(e.pid)} · netns ${e.netns_ok ? "正常" : "异常"}` : "未运行"} · CSV ${ageText(e.csv && e.csv.age_s)}前</div>
      </div>`;
    }).join("") || '<div class="empty">无实体</div>';
  }

  function showRunResult(d, prefix) {
    const el = $("#runctl-result");
    if (!el) return;
    let txt = prefix ? prefix + "\n" : "";
    if (d && Array.isArray(d.results)) {
      txt += d.results.map((r) => `${r.entity || r.action || "?"}: ${r.status}${r.reason ? " — " + r.reason : ""}${r.pid ? " (PID " + r.pid + ")" : ""}`).join("\n");
    } else {
      txt += JSON.stringify(d, null, 1).slice(0, 1400);
    }
    el.textContent = txt;
  }

  let runctlAuthorized = null;

  async function loadRunCtl() {
    try {
      const [cs, ast] = await Promise.all([
        api("/api/console/status"),
        api("/api/console/agents-status"),
      ]);
      renderRunCtlEnts(cs);
      const authOk = !!(ast.agent && ast.agent.agent_authorized);
      runctlAuthorized = authOk;
      const b = $("#runctl-auth");
      if (b) {
        b.textContent = authOk ? "代理已授权" : "代理未授权";
        b.className = "badge " + (authOk ? "badge-ok" : "badge-err");
        b.title = authOk ? "白名单特权代理可用" : (ast.agent && ast.agent.reason) || "如需实体控制请先授权代理";
      }
    } catch (e) {
      const b = $("#runctl-auth");
      if (b) { b.textContent = "状态不可用"; b.className = "badge badge-err"; }
      runctlAuthorized = false;
    }
  }

  async function runCtlAction(kind) {
    if (runctlAuthorized === false) {
      showRunResult({ results: [] }, "⛔ 未授权，暂不可执行（白名单代理未授权）");
      toast("代理未授权，操作未执行", true);
      return;
    }
    try {
      let d;
      if (kind === "start-all") {
        d = await postJSON("/api/console/start", { entity: "all" });
      } else if (kind === "stop-all") {
        d = await postJSON("/api/console/stop", { entity: "all", confirm: true });
      } else if (kind === "init-netns") {
        d = await postJSON("/api/console/init-netns", {});
        if (d && d.status === "plan_required") {
          showRunResult(d, "检测到需网络变更，计划如下（确认后执行）");
          confirmModal("确认网络初始化", "将创建缺失的网络命名空间（计划见结果框）。确认执行？", () => runCtlDirect("/api/console/init-netns", { confirm: true }, "执行网络初始化…"));
          return;
        }
      } else if (kind === "warmup") {
        d = await postJSON("/api/warmup/start", { confirm: true });
      }
      showRunResult(d, kind === "warmup" ? "预热已触发（编排：启动实体 → ping 冒烟）" : kind === "start-all" ? "按序启动已执行" : kind === "stop-all" ? "逆序停止已执行" : "操作完成");
      toast("运行控制操作完成，详见结果区");
    } catch (e) {
      showRunResult({ error: e.message }, "执行失败");
      toast("运行控制失败：" + e.message, true);
    }
    await loadRunCtl();
  }

  async function runCtlDirect(path, body, prefix) {
    try {
      const d = await postJSON(path, body);
      showRunResult(d, prefix);
    } catch (e) {
      showRunResult({ error: e.message }, "执行失败");
    }
    await loadRunCtl();
  }

  function bindRunCtl() {
    $("#rc-start-all").onclick = () =>
      confirmModal("确认启动全部实体", "将按 <b>SAT → GW → ST</b> 顺序启动未运行的实体（已在运行的自动跳过；依赖不满足会被阻止）。确认执行？", () => runCtlAction("start-all"));
    $("#rc-stop-all").onclick = () =>
      confirmModal("确认停止全部实体", "⚠ 受控操作：将按 <b>ST → GW → SAT</b> 逆序逐个停止实体（仅 TERM 本项目进程，未运行的自动跳过）。停止后业务与监控将中断。确认执行？", () => runCtlAction("stop-all"), "确认停止");
    $("#rc-init-netns").onclick = () =>
      confirmModal("初始化网络命名空间", "仅当 netns 缺失时使用。将按实体目录发现，为全部在册实体（SAT / GW / 各 ST）创建命名空间并配置路由（已存在的不动）。确认执行？", () => runCtlAction("init-netns"));
    $("#rc-warmup").onclick = () =>
      confirmModal("确认一键预热", "将通过白名单代理尝试启动全部实体，并执行一次 ping 冒烟测试（真实流量）。确认执行？", () => runCtlAction("warmup"));
  }

  /* loadTesting / bindTesting / renderTaskTable / startTest / pollTestStatus：V2.1 port 改造时移除——
     发起测试已由 V1 业务测试工作台（v2-port.js）整页替换；原发起卡下拉传 conf_dir
     （如 gw）而后端 tester.validate 只认 netns 名（gw6），导致发起必败——V1 工作台
     正确传参，随迁移一并修复。 */

  /* ================= 7. 运行诊断 ================= */
  function renderDiag() {
    $("#v2-main").innerHTML = pageHead("运行诊断",
      "引擎事件（logon / 载波切换 / MODCOD / 告警）与引擎日志的只读诊断。事件以真实日志扫描与 DAMA 窗口状态沿检测为准。",
      "事件刷新 10 s · 日志按需读取")
      + `<div class="diag-grid">
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>事件日志<span class="card-sub">引擎 + DAMA 窗口</span></div>
              <div class="log-toolbar" style="margin:0"><select id="event-level"><option value="">全部级别</option><option value="ERROR">ERROR/CRITICAL</option><option value="WARN">WARNING</option><option value="INFO">INFO</option></select><select id="event-source"><option value="">全部来源</option><option value="engine-log">引擎日志</option><option value="dama-window">DAMA 窗口</option></select></div></div>
            <div class="card-body tight"><div class="event-table-wrap" id="event-table"><div class="empty">加载中…</div></div></div>
          </section>
          <section class="card">
            <div class="card-head"><div class="card-title"><span class="bar"></span>引擎日志<span class="card-sub">只读尾部</span></div></div>
            <div class="card-body">
              <div class="log-toolbar"><select id="log-entity"><option value="gw6">GW-6</option><option value="sat0">SAT-0</option></select><input id="log-keyword" placeholder="关键词（可选）"><select id="log-lines"><option value="100">100 行</option><option value="200" selected>200 行</option><option value="500">500 行</option></select><button class="v2-btn v2-btn-sm" id="log-load">读取日志</button></div>
              <div class="log-box" id="log-box">点击“读取日志”查看尾部内容；页面不会自动扫描大文件。</div>
            </div>
          </section>
        </div>
        <section class="card" style="margin-top:14px">
          <div class="card-head"><div class="card-title"><span class="bar"></span>平台自检信息<span class="card-sub">静态口径声明</span></div></div>
          <div class="card-body" id="diag-info"><div class="empty">加载中…</div></div>
        </section>`;
    $("#event-level").onchange = () => renderEventTable(app.events);
    $("#event-source").onchange = () => renderEventTable(app.events);
    $("#log-load").onclick = loadEngineLog;
    buildLogEntityOptions();   // V2.2.2 修复 3：日志实体下拉按注册表动态生成（在册/已删除·历史/固定基础设施/全部）
    startPoll(loadTestingEvents, 10000);
    loadDiagInfo();
  }

  /* V2.2.2 修复 3（F8）：日志实体下拉注册表动态生成。
     选项 = 全部实体(all) + 固定基础设施 gw6/sat0 + 在册终端 + 已删除终端（历史日志；
     生命周期删除时 opensandLogs 按设计保留，docs/V2.2.2/01 §二.B1）。后端白名单已同步动态化。 */
  async function buildLogEntityOptions() {
    const sel = $("#log-entity");
    if (!sel) return;
    let reg = null;
    try { reg = await api("/api/v2/terminal-registry"); } catch (e) { reg = null; }
    const num = (k) => { const m = /^st(\d+)$/.exec(String(k || "")); return m ? Number(m[1]) : 0; };
    const act = ((reg && reg.active) || []).slice().sort((a, b) => num(a.terminal_key) - num(b.terminal_key));
    const tom = ((reg && reg.tombstones) || []).slice().sort((a, b) => num(a.terminal_key) - num(b.terminal_key));
    const opts = ['<option value="all">全部实体（逐实体前缀）</option>',
      '<option value="gw6">GW-6</option>', '<option value="sat0">SAT-0</option>'];
    act.forEach((r) => opts.push(`<option value="${esc(r.terminal_key)}">${esc(r.display || r.terminal_key)}（在册）</option>`));
    tom.forEach((r) => opts.push(`<option value="${esc(r.terminal_key)}">${esc(r.display || r.terminal_key)}（已删除 · 历史日志）</option>`));
    if (!reg) opts.push('<option value="" disabled>注册表不可用（仅固定实体）</option>');
    sel.innerHTML = opts.join("");
  }

  async function loadTestingEvents() {
    try {
      const ev = await api("/api/v2/events?limit=80&minutes=30");
      app.events = ev.events || [];
      if (app.route === "diag") renderEventTable(app.events);
    } catch (e) { /* 静默，避免每 10s 弹错 */ }
  }

  function renderEventTable(events) {
    const box = $("#event-table");
    if (!box) return;
    const lv = ($("#event-level") || {}).value || "";
    const src = ($("#event-source") || {}).value || "";
    let rows = events || [];
    if (lv === "ERROR") rows = rows.filter((e) => /ERROR|CRIT/.test(String(e.level).toUpperCase()));
    else if (lv === "WARN") rows = rows.filter((e) => /WARN/.test(String(e.level).toUpperCase()));
    else if (lv === "INFO") rows = rows.filter((e) => !/ERROR|CRIT|WARN/.test(String(e.level).toUpperCase()));
    if (src) rows = rows.filter((e) => e.source === src);
    if (!rows.length) { box.innerHTML = '<div class="empty">当前筛选无事件</div>'; return; }
    box.innerHTML = `<table class="v2-table compact"><thead><tr><th>时间</th><th>实体</th><th>级别</th><th>来源</th><th>类别</th><th>内容</th></tr></thead>
      <tbody>${rows.map((e, i) => `<tr class="clickable" data-idx="${i}"><td class="muted">${esc((e.ts || "").slice(5, 19))}</td><td>${esc(e.entity)}</td><td>${levelBadge(e.level)}</td><td class="muted">${e.source === "dama-window" ? "DAMA" : "引擎"}</td><td>${esc(e.category)}</td><td title="${esc(e.detail)}">${esc(e.text)}</td></tr>`).join("")}</tbody></table>`;
    $$("#event-table tbody tr").forEach((tr) => {
      tr.onclick = () => {
        const e = rows[Number(tr.dataset.idx)];
        openModal("事件详情", kv([
          ["时间", esc(e.ts)], ["实体", esc(e.entity)], ["级别", levelBadge(e.level)],
          ["来源", esc(e.source)], ["类别", esc(e.category)], ["内容", esc(e.text)],
          ["数值", isNum(e.value) ? `${num(e.value, 2)} ${esc(e.unit || "")}` : "—"],
          ["详情", esc(e.detail || "—")],
        ]));
      };
    });
  }

  async function loadEngineLog() {
    const ent = $("#log-entity").value;
    const kw = $("#log-keyword").value.trim();
    const lines = $("#log-lines").value;
    const box = $("#log-box");
    box.textContent = "读取中…";
    try {
      const r = await api(`/api/monitor/enginelog?entity=${encodeURIComponent(ent)}&lines=${encodeURIComponent(lines)}&keyword=${encodeURIComponent(kw)}`);
      box.innerHTML = (r.lines || []).map((ln, i) => `<span class="ln">${String(i + 1).padStart(4, " ")}</span>  ${esc(ln)}`).join("\n") || "尾部窗口内无匹配行。";
    } catch (e) {
      box.textContent = "读取失败：" + e.message;
    }
  }

  async function loadDiagInfo() {
    const el = $("#diag-info");
    if (!el) return;
    try {
      const [ast, mi] = await Promise.all([
        api("/api/console/agents-status"),
        api("/api/monitor/entities"),
      ]);
      el.innerHTML = `<div class="carrier-kv" style="padding:0">
        <div class="ckv"><div class="k">特权代理</div><div class="v" style="color:${ast.agent && ast.agent.agent_authorized ? "var(--ok)" : "var(--err)"}">${ast.agent && ast.agent.agent_authorized ? "已授权" : "未授权"}</div></div>
        <div class="ckv"><div class="k">监控数据源</div><div class="v" style="font-size:12px">探针 CSV 实时读取（${esc(String(mi.live))}${mi.live ? " 可用" : " 不可用"}）</div></div>
        <div class="ckv"><div class="k">事件来源</div><div class="v" style="font-size:12px">引擎日志扫描入库 + DAMA 1 秒桶状态沿</div></div>
        <div class="ckv"><div class="k">日志文件</div><div class="v" style="font-size:12px">opensandLogs/{gw,st,sat}/ 实体本机日志</div></div>
      </div>
      <div class="table-note">诊断视图全部只读：不自动启停实体、不发测试流量、不扫描超量日志。历史任务与对比请使用「测试管理」页与 /api/tasks；参数配置请使用 V1（/）。</div>`;
    } catch (e) {
      el.innerHTML = `<div class="empty">自检信息不可用：${esc(e.message)}</div>`;
    }
  }

  /* ---------------- E · 载波选择策略（LoadAwareCarrier，2026-11-08） ----------------
     数据：GET /api/v2/dama/carrier-strategy（配置/会话/引擎三层分离）
     写入：复用 /api/params/validate → /api/params/write（entity=gw，confirm 门控+自动备份）
     红线：编辑/预览期间轮询不重建表单（防清空输入）；状态徽标实时更新；写入后显示"待重启生效" */

  const laState = { data: null, editing: false, stage: null, vr: null, wr: null, depRef: null, depActive: false, stepperOn: false, engCache: null };

  const LA_DEFAULTS = {
    carrier_selection_strategy: "legacy_modcod",
  };

  /* ---------------- 标签四 · 载波选择策略（P3-U2 美化版：三区块 + 桌面双栏工作区） ----------------
     ① 序号连续：01 运行状态与策略配置（左=状态卡+单/多载波切换，右=一键部署+策略调整）
       → 02 策略原理（默认收起抽屉，状态卡右上角「查看策略原理」直达）
       → 03 物理载波资源使用情况（单载波=紧凑虚线占位卡）。
     ② 修复 V2.2.5 序号 02 跳 04（原 03 启用条件已并入保存时内部校验，不占区块）。
     ③ P3-U3：.la-page 取消 1440 居中限宽——与调度总览/专家诊断分页 100% 同宽对齐；
       自动备份 + 重启生效）与所有事件绑定（部署/还原/配置预览/调整策略配置）零改动。 */

  function renderDamaStrategySkeleton() {
    return `
    <div class="la-page">
      <div class="v2-page-head" style="margin:16px 0 10px"><div class="v2-page-title" style="font-size:16px">01 · 运行状态与策略配置</div>
        <div class="v2-page-meta">左：当前运行状态与单 / 多载波切换 · 右：一键部署与策略调整</div></div>
      <div class="la-two-col">
        <div class="la-col">
          <section class="card la-run-card"><div class="card-body" id="la-run"><div class="empty">加载中…</div></div></section>
          <section class="card"><div class="card-body" id="dama-strategy"><div class="empty">加载中…</div></div></section>
        </div>
        <div class="la-col">
          <section class="card la-deploy-card"><div class="card-body" id="la-deploy-area"><div class="empty">加载中…</div></div></section>
          <section class="card"><div class="card-body" id="dama-strategy-b"><div class="empty">加载中…</div></div></section>
        </div>
      </div>
      <div class="v2-page-head" style="margin:18px 0 10px"><div class="v2-page-title" style="font-size:16px">02 · 策略原理</div>
        <div class="v2-page-meta">默认收起 · 点状态卡「查看策略原理」或此处展开</div></div>
      <details class="dama-details la-plans-drawer" id="la-plans-drawer">
        <summary>两种载波选择方式（传统链路质量自适应 · 链路质量与载波负载联合感知）</summary>
        <div class="la-plans-body" id="la-plans"><div class="empty">加载中…</div></div>
      </details>
      <div class="v2-page-head" style="margin:18px 0 10px"><div class="v2-page-title" style="font-size:16px">03 · 物理载波资源使用情况</div>
        <div class="v2-page-meta">来自真实时隙计划与引擎探针 · 无数据时如实说明</div></div>
      <section class="card"><div class="card-body" id="dama-strategy-load"><div class="empty">加载中…</div></div></section>
    </div>`;
  }

  function renderDamaStrategyTab(d) {
    const la = d.la;
    if (!la) return;
    renderDamaStrategy(la);
    renderDamaStrategyLoad(la.load);
  }

  /* ===== 区域1 当前运行情况（V2.2.4）：实际运行状态只由引擎探针判定，探针不可靠时如实显示「暂时无法确认」，禁止由配置推断 =====
     P3-U3（2026-11-28）末行采样抖动兜底（纯前端，后端零改动）：后端 _detect_la_probes 只读 GW
     探针 CSV 末行，而 carrier_selection 探针列为事件驱动写入（多数行无值）——末行恰好无值时
     engine.available 间歇为 false（生产抓包实测：5s 轮询序列 true/true/false/false/true…，
     reason=「探针列存在但近期无值」），但同一响应 gw_csv_age_s≈0.0x（CSV 秒级续写，引擎实际在
     运行）。此场景取 60s 内最近一次有效 strategy 判定，消除 01 状态卡与 B 区「暂时无法确认」闪断；
     不命中兜底的场景（CSV 停更>5s / 缓存过期 / 探针列缺失 / 文件缺失 / 首次无样本）仍如实显示。 ===== */
  function laEngRecover(la) {
    const c = laState.engCache;
    if (!c || c.strategy == null) return null;                          // 无历史有效样本：不虚构
    if (Date.now() - c.ts > 60000) return null;                          // 缓存过期：不拿旧值冒充现状
    const age = la.gw_csv_age_s;
    if (isNum(age) && Number(age) > 5) return null;                      // CSV 停更：引擎大概率已停，不兜底
    return c;
  }
  function laRunInfo(la) {
    const eng = la.engine || {};
    const sm = la.session_mode || {};
    const csvAge = la.gw_csv_age_s;
    const stale = sm.freshness === "stale" || (isNum(csvAge) && Number(csvAge) > 2);
    if (!eng.available) {
      if (String(eng.reason || "").includes("探针列存在但近期无值")) {
        const c = laEngRecover(la);
        if (c && Number(c.strategy) === 0) return { kind: "legacy", text: "正常运行", why: "由引擎运行探针确认（最近有效样本），当前执行的是传统链路质量自适应策略。" };
        if (c && Number(c.strategy) === 1) return { kind: "joint", text: "正常运行", why: "由引擎运行探针确认（最近有效样本），联合感知策略正在运行。" };
      }
      return { kind: "unknown", text: "暂时无法确认", why: "引擎探针未上报实际运行数据，不能仅凭配置推断当前使用的策略。" };
    }
    if (eng.strategy != null && (Number(eng.strategy) === 0 || Number(eng.strategy) === 1)) {
      laState.engCache = { ts: Date.now(), strategy: Number(eng.strategy) };   // 有效样本入缓存（供末行抖动兜底）
    }
    if (stale) return { kind: "stale", text: "暂时无法确认", why: `监控数据更新于 ${ageText(csvAge)}前，当前运行状态待数据恢复后自动重判。` };
    const s = eng.strategy;
    if (Number(s) === 0) return { kind: "legacy", text: "正常运行", why: "由引擎运行探针确认，当前执行的是传统链路质量自适应策略。" };
    if (Number(s) === 1) return { kind: "joint", text: "正常运行", why: "由引擎运行探针确认，联合感知策略正在运行。" };
    return { kind: "unknown", text: "暂时无法确认", why: "运行策略探针值无效，未做推断。" };
  }
  function laEnvInfo(la) {
    const sm = la.session_mode || {};
    if (sm.freshness === "stale") return { unknown: true, text: "暂时无法确认" };
    if (sm.value === "single") return { unknown: false, single: true, text: "单载波" };
    if (sm.value === "multicarrier") return { unknown: false, single: false, text: "多载波" };
    return { unknown: true, text: "暂时无法确认" };
  }
  const LA_RUN_LABEL = { legacy: "传统链路质量自适应", joint: "链路质量与载波负载联合感知" };

  /* ===== 01 当前运行状态（V2.2.8）：状态卡 —— 策略名称 · 运行状态 · 运行模式 · 实际运行载波 · 已配置返向频带。
     探针驱动，禁止由配置推断；配置已变更但引擎未重启时显示「配置待生效」。 ===== */
  /* 实际运行物理载波数：仅数据新鲜时可得（单载波会话=1，多载波=表头探针列数）；过期/未知→— */
  function laPhyRunCount(la) {
    const sm = la.session_mode || {};
    if (sm.freshness !== "fresh") return null;
    if (isNum(sm.phy_count)) return Number(sm.phy_count);
    if (sm.value === "single") return 1;
    return null;
  }
  /* 配置待生效判定：期望策略（profile）≠ 运行策略（探针），或期望模式（topology 多载波开关）≠ 实际模式（探针） */
  function laPendingInfo(la) {
    const run = laRunInfo(la);
    const env = laEnvInfo(la);
    const out = { strategyPending: false, modePending: false };
    if (run.kind === "legacy" || run.kind === "joint") {
      const want = laBase("carrier_selection_strategy");
      if ((run.kind === "joint") !== (want === "joint_link_load")) out.strategyPending = true;
    }
    const sm = la.session_mode || {};
    if (!env.unknown && sm.freshness === "fresh") {
      const mcCfg = String((la.session || {}).return_multicarrier_mode == null ? "" : (la.session || {}).return_multicarrier_mode).toLowerCase() === "true";
      if (mcCfg !== (sm.value === "multicarrier")) out.modePending = true;
    }
    return out;
  }
  function laRunNote(run, env) {
    if (run.kind === "stale") return "以上为最近一次有效监控结果，数据恢复后将自动更新。";
    if (run.kind === "unknown") return "暂时无法确认当前运行状态，请稍后刷新或联系系统管理员。";
    if (run.kind === "legacy") return env.unknown
      ? "系统当前以传统方式运行，根据通信质量自动调整传输波形。"
      : env.single
        ? "系统当前以传统方式在单条物理载波上运行，根据通信质量自动调整传输波形。"
        : "系统当前以传统方式运行，终端可在多条物理载波之间工作。";
    if (run.kind === "joint") return "联合感知策略运行中：在保障通信质量的前提下，按传输效率与各载波负载为终端分配物理载波。";
    return "";
  }

  function renderLaRun(la) {
    const el = $("#la-run");
    if (!el) return;
    const run = laRunInfo(la);
    const env = laEnvInfo(la);
    const sess = la.session || {};
    const bands = sess.dama_carriers;
    const name = run.kind === "legacy" ? LA_RUN_LABEL.legacy
      : run.kind === "joint" ? LA_RUN_LABEL.joint
      : run.text;
    const badge = run.kind === "legacy" || run.kind === "joint"
      ? '<span class="badge badge-ok">正常运行</span>'
      : run.kind === "stale" ? '<span class="badge badge-warn">数据待更新</span>'
      : '<span class="badge badge-mute">暂时无法确认</span>';
    const modeTxt = env.unknown ? "暂时无法确认" : env.text;
    const bandsTxt = isNum(bands) ? `${bands} 条` : "—";
    const phyN = laPhyRunCount(la);
    const phyTxt = phyN != null ? `${phyN} 条` : "—";
    const pend = laPendingInfo(la);
    el.innerHTML = `
      <div class="la-run-top">
        <div class="la-run-main">
          <div class="la-run-label-row">
            <div class="strip-label">当前运行状态</div>
            <button class="la-principle-link" type="button" onclick="window.__v2LaOpenPrinciple()">查看策略原理 ↗</button>
          </div>
          <div class="la-run-name">${esc(name)} ${badge}</div>
        </div>
        <div class="la-metrics">
          <div class="la-metric"><div class="la-metric-label">运行模式</div><div class="la-metric-value">${esc(modeTxt)}</div></div>
          <div class="la-metric"><div class="la-metric-label">实际运行载波</div><div class="la-metric-value">${esc(phyTxt)}</div></div>
          <div class="la-metric"><div class="la-metric-label">已配置返向频带</div><div class="la-metric-value">${esc(bandsTxt)}</div></div>
        </div>
      </div>
      ${pend.strategyPending || pend.modePending ? '<div class="la-pending-strip">配置待生效，当前仍运行原模式。（新配置需完成部署或重启网关后生效，以运行态探针确认为准）</div>' : ""}
      <div class="la-run-note">${esc(laRunNote(run, env))}</div>`;
  }

  /* ===== 02 策略原理（V2.2.5）：两张对比卡 · 一句话介绍 · 核心原则条；
     不展示算法阈值、确认窗口、驻留时间等开发参数 ===== */
  function renderLaPlans(la) {
    const el = $("#la-plans");
    if (!el) return;
    const run = laRunInfo(la);
    const on = run.kind === "legacy" ? "legacy" : run.kind === "joint" ? "joint" : null;
    el.innerHTML = `<div class="la-plans">
      <div class="la-plan ${on === "legacy" ? "on" : ""}">
        <div class="la-plan-head">
          <div class="la-plan-name">传统链路质量自适应<span class="la-plan-tag ${on === "legacy" ? "tag-on" : ""}">${on === "legacy" ? "当前使用" : ""}</span></div>
        </div>
        <div class="la-plan-intro">根据通信质量自动调整传输波形，保障链路稳定。不主动根据不同物理载波的资源占用进行负载均衡。</div>
      </div>
      <div class="la-plan ${on === "joint" ? "on" : ""}">
        <div class="la-plan-head">
          <div class="la-plan-name">链路质量与载波负载联合感知<span class="la-plan-tag ${on === "joint" ? "tag-on" : "opt"}">${on === "joint" ? "当前使用" : "可选增强功能"}</span></div>
        </div>
        <div class="la-plan-intro">在满足通信质量要求的前提下，优先选择传输效率较高的候选载波；传输效率相当时，优先考虑资源占用较低的载波，实现多载波资源均衡。</div>
        <div class="la-plan-scope">适用于多条物理载波同时运行的环境</div>
        <div class="la-plan-scope">由网关统一进行载波调度，终端根据 TTP 授权执行物理载波迁移，不是终端自主或随机切换。</div>
      </div>
    </div>
    <div class="la-principle"><b>核心原则</b><span>通信质量优先 · 传输效率优先 · 同等效率下兼顾资源均衡</span></div>`;
  }

  /* ===== 启用条件内部校验（V2.2.5）：原六项清单按任务书从主页面移除，校验逻辑保留 ——
     联合感知保存前仍逐项内部检查；不具备启用条件时以简洁业务语言反馈，不展示清单与内部错误码 ===== */
  const LA_COND_BIZ = {
    "多载波会话开启": ["多载波运行环境", "当前系统处于单载波运行环境，该功能需要在多条物理载波同时运行时使用"],
    "物理载波数 ≥2": ["物理载波数量", "当前实际运行的物理载波不足两条"],
    "组↔物理载波唯一映射": ["载波对应关系", "物理载波与波形的对应关系有待系统确认"],
    "LoadAwareCarrier 引擎已安装": ["功能组件", "该功能所需的系统组件尚未就绪"],
    "引擎真正加载生效": ["运行状态", "该功能的运行状态有待系统确认"],
    "负载数据可用": ["负载监测", "载波负载监测数据暂不可用"],
  };
  function laCheckGate() {
    const items = ((laState.data || {}).checklist) || [];
    const no = [], unk = [];
    items.forEach((c) => {
      const meta = LA_COND_BIZ[c.item] || [c.item, ""];
      if (c.unknown) unk.push(meta[0]);
      else if (!c.ok) no.push(meta[0]);
    });
    return { pass: !no.length && !unk.length, no, unk };
  }

  /* 联合感知暂不具备启用条件：业务语言提示（简洁易懂，不列检查清单、不出现内部错误码） */
  function laGateBizLines(gate) {
    const items = ((laState.data || {}).checklist) || [];
    const seen = {};
    const lines = [];
    items.forEach((c) => {
      const meta = LA_COND_BIZ[c.item];
      if (!meta) return;
      if (!c.ok || c.unknown) {
        const name = meta[0];
        if (seen[name]) return;
        seen[name] = true;
        lines.push(meta[1] + (c.unknown ? "（有待系统确认）" : ""));
      }
    });
    return lines;
  }

  function renderLaGateResult(gate, clicked) {
    const el = $("#la-gate-area");
    if (!el) return;
    if (!gate) { el.innerHTML = ""; return; }
    if (gate.short) {
      /* 单载波运行 + 选联合感知：任务书指定的简短原因 */
      el.innerHTML = `<div class="la-preview la-gate-biz">
        <h4>暂时无法启用「链路质量与载波负载联合感知」</h4>
        <div class="la-gate-reason">${esc(gate.short)} 当前系统仍以现有方式正常运行。</div>
      </div>`;
    } else {
      const lines = laGateBizLines(gate);
      el.innerHTML = `<div class="la-preview la-gate-biz">
        <h4>暂时无法启用「链路质量与载波负载联合感知」</h4>
        <div class="la-gate-reason">${lines.length ? esc(lines.join("；")) + "。" : "当前暂不具备启用条件。"}
          系统仍会以现有方式正常运行；如有需要，请联系系统管理员。</div>
      </div>`;
    }
    if (clicked) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function laCfg() { return ((laState.data || {}).configured || {}).params || {}; }
  function laBase(k) { const v = laCfg()[k]; return v != null ? String(v) : LA_DEFAULTS[k]; }

  function laCollectChanges() {
    const changes = {};
    const sel = document.querySelector('input[name="la-strategy"]:checked');
    if (sel && sel.value !== laBase("carrier_selection_strategy"))
      changes.carrier_selection_strategy = sel.value;
    return changes;
  }

  /* ===== 01 运行状态与策略配置（P3-U2 重构：桌面双栏，左=状态+模式切换，右=一键部署+策略调整） =====
     A 物理载波运行模式（期望配置=topology 多载波开关【只读】；生效模式=运行态探针；不作在线假开关）
     B 载波选择策略（写入链完整可用：validate→confirm write+自动备份，重启 GW 生效）。
     策略选择与运行模式联动：单载波仅传统方式；联合感知需多载波运行环境。 */
  const LA_CFG_LABEL = { legacy_modcod: "传统链路质量自适应", joint_link_load: "链路质量与载波负载联合感知" };
  function laCfgLabel(v) { return LA_CFG_LABEL[v] || "传统链路质量自适应"; }

  function renderDamaStrategy(r) {
    if (!r) return;
    laState.data = r;
    /* 状态卡与策略原理抽屉内容随轮询刷新保持实时（details 开合状态不受影响） */
    renderLaRun(r);
    renderLaPlans(r);
    // 调整/预览/写入期间不重建界面（5s 轮询防丢失选择）
    if (laState.editing || laState.stage) { renderLaApplyArea(); renderLaDeployArea(); return; }
    renderLaModeArea(r);
    renderLaStrategyArea(r);
    renderLaDeployArea();
  }

  /* 左列下块：A · 物理载波运行模式（生效/期望/部署状态 + 单多载波切换卡） */
  function renderLaModeArea(r) {
    const el = $("#dama-strategy");
    if (!el) return;
    const env = laEnvInfo(r);
    const sess = r.session || {};
    const mcCfg = String(sess.return_multicarrier_mode == null ? "" : sess.return_multicarrier_mode).toLowerCase() === "true";
    const modeLive = env.unknown ? "暂时无法确认" : env.text;
    const modeWant = mcCfg ? "多载波" : "单载波";
    const mismatch = !env.unknown && modeLive !== modeWant;
    const deployBadge = mismatch
      ? '<span class="badge badge-warn">多载波配置待部署</span>'
      : '<span class="badge badge-ok">配置与运行一致</span>';
    el.innerHTML = `
      <div class="la-cfg-block">
        <div class="la-cfg-block-title">A · 物理载波运行模式</div>
        <div class="la-cfg-kvrow">
          <div class="la-cfg-kv"><span>当前生效模式</span><b>${esc(modeLive)}</b><i>运行态判定</i></div>
          <div class="la-cfg-kv"><span>当前期望配置</span><b>${esc(modeWant)}</b><i>拓扑配置（${mcCfg ? "多载波开关已开启" : "多载波开关未开启"}）</i></div>
          <div class="la-cfg-kv"><span>部署状态</span>${deployBadge}${mismatch ? '<i>需完成部署与实体重启</i>' : ""}</div>
        </div>
        <div class="la-mode-opts">
          <div class="la-mode-opt ${!env.unknown && env.single ? "on" : ""}">
            <b>单载波模式</b><span>由一条物理载波承载返向业务。</span>
            ${!env.unknown && env.single ? '<em class="la-run-now">当前生效</em>' : ""}
          </div>
          <div class="la-mode-opt ${!env.unknown && !env.single ? "on" : ""}">
            <b>多载波模式</b><span>建立多条独立物理载波，同时承载返向业务，为多载波资源调度和负载均衡提供运行基础。</span>
            ${!env.unknown && !env.single ? '<em class="la-run-now">当前生效</em>' : ""}
          </div>
        </div>
      </div>`;
  }

  /* 右列下块：B · 载波选择策略（现状 + 调整入口） */
  function renderLaStrategyArea(r) {
    const el = $("#dama-strategy-b");
    if (!el) return;
    const cfgKey = laBase("carrier_selection_strategy");
    const run = laRunInfo(r);
    const pend = laPendingInfo(r);
    el.innerHTML = `
      <div class="la-cfg-block">
        <div class="la-cfg-block-title">B · 载波选择策略</div>
        <div class="la-cfg-kvrow">
          <div class="la-cfg-kv"><span>当前配置策略</span><b>${esc(laCfgLabel(cfgKey))}</b><i>已保存配置</i></div>
          <div class="la-cfg-kv"><span>当前运行策略</span><b>${run.kind === "legacy" || run.kind === "joint" ? esc(LA_RUN_LABEL[run.kind]) : "暂时无法确认"}</b><i>运行态判定</i></div>
        </div>
        ${pend.strategyPending ? '<div class="la-pending-strip">配置待生效，当前仍运行原模式。（重启网关后生效）</div>' : ""}
        <div class="la-cfg-strategy-foot">
          <div class="la-hint">单载波下仅可使用传统方式；联合感知需多载波运行环境。调整后需重启网关生效。</div>
          <button class="v2-btn la-adjust-btn" id="la-adjust-btn" onclick="window.__v2LaAdjust()">调整策略配置</button>
        </div>
      </div>`;
  }

  /* 右列上块：一键部署操作区（P3-U2：主/次按钮 + 横向 5 步步骤条，执行中分步高亮；
     调整配置期间禁用；部署/还原运行期间不重建，保留进度展示） */
  const LA_STEPPER_DEF = [
    { label: "载波同集合", title: "两返向载波均配 3-12 波形集合（含 fmt3/4 深谷兜底）" },
    { label: "拓扑开关", title: "开启多载波会话与动态载波选择" },
    { label: "策略切换", title: "网关切换为联合感知策略（写入前自动备份）" },
    { label: "按序重启", title: "SAT → GW → 部署前在运行的终端（动态清单）按序重启，业务短暂中断" },
    { label: "探针确认", title: "运行态探针确认多载波会话与联合感知生效" },
  ];
  function laStepperSync(active, failIdx, doneAll) {
    const wrap = $("#la-stepper");
    if (!wrap) return;
    const chips = $$(".la-step", wrap);
    const doneUpto = failIdx != null ? failIdx : (active == null ? chips.length : active);
    chips.forEach((c, i) => {
      c.classList.remove("ok", "run", "fail");
      if (failIdx != null && i === failIdx) c.classList.add("fail");
      else if (i < doneUpto) c.classList.add("ok");
      else if (failIdx == null && active != null && i === active) c.classList.add("run");
    });
  }
  function laStepperReset() {
    const wrap = $("#la-stepper");
    if (!wrap) return;
    $$(".la-step", wrap).forEach((c) => c.classList.remove("ok", "run", "fail"));
  }
  function renderLaDeployArea() {
    const el = $("#la-deploy-area");
    if (!el) return;
    const card = el.closest ? el.closest(".la-deploy-card") : null;
    if (card) card.classList.toggle("is-disabled", !!(laState.editing || laState.stage));
    /* 部署/还原进行中或失败信息待处置：不重建操作区（防 5s 轮询清掉步骤条与进度） */
    const prog = $("#la-deploy-progress");
    if (laState.depActive && prog && prog.childElementCount > 0) return;
    const chips = LA_STEPPER_DEF.map((s, i) =>
      `<div class="la-step" title="${esc(s.title)}"><span class="la-step-no">${i + 1}</span><span class="la-step-name">${esc(s.label)}</span></div>`).join("");
    el.innerHTML = `
      <div class="la-deploy-head"><span class="la-deploy-title">一键部署操作区</span><span class="la-deploy-sub">多载波 + 联合感知 · 5 步自动编排</span></div>
      <div class="la-stepper" id="la-stepper">${chips}</div>
      <div class="la-deploy-row">
        <button class="v2-btn v2-btn-primary" onclick="window.__v2LaDeployJoint()">一键部署多载波并启用联合感知</button>
        <button class="v2-btn v2-btn-ghost" onclick="window.__v2LaRestoreLegacy()">一键还原单载波 + 传统</button>
      </div>
      <div class="la-hint">执行前弹窗确认影响面（含实体按序重启与业务短暂中断）；执行中按上方步骤条分步高亮进度；任一步失败即停，可一键还原到部署前基线（整批自动备份，逐字节一致）。</div>
      <div id="la-deploy-progress"></div>
      <details class="dama-details" id="la-mode-deploy">
        <summary>多载波模式部署要求（配置预览）</summary>
        <ol class="la-deploy-steps">
          <li>各实体拓扑配置开启多载波会话开关（返向多载波与动态载波选择）。</li>
          <li>两条返向频带配置相同的波形集合（需覆盖最低可用波形，避免深衰落时全部不可服务）。</li>
          <li>同步更新各实体部署产物（实体实际读取部署产物文件，仅改模板不会生效）。</li>
          <li>在授权操作窗口按序重启卫星 → 网关 → 终端（期间业务将中断）。</li>
          <li>重启后由运行态探针确认会话生效（确认后页面自动显示多载波模式）。</li>
        </ol>
      </details>`;
  }

  /* 调整策略：进入选择与确认流程（运行模式为部署级配置不作在线切换；策略选择 + 下一步/取消） */
  function laAdjust() {
    laState.editing = true;
    const el = $("#dama-strategy-b");   /* P3-U2：调整表单落右列 B 卡（A 区保留实时状态） */
    if (!el) return;
    const cfgKey = laBase("carrier_selection_strategy");
    const run = laRunInfo(laState.data || {});
    const env = laEnvInfo(laState.data || {});
    const runIsLegacy = run.kind === "legacy";
    const runIsJoint = run.kind === "joint";
    const modeLive = env.unknown ? "暂时无法确认" : env.text;
    el.innerHTML = `
      <div class="la-form-hint">物理载波运行模式为部署级配置，需按部署流程变更（见 A 区部署要求），此处不作在线切换。
        请选择要使用的载波选择策略：保存前将进行二次确认并自动备份；调整后需要重新启动网关才会生效。</div>
      <div class="la-form">
        <div class="la-mode-now">当前生效模式：${esc(modeLive)}</div>
        <div class="la-strat-row">
          <label class="la-radio"><input type="radio" name="la-strategy" value="legacy_modcod" ${cfgKey === "joint_link_load" ? "" : "checked"} onchange="window.__v2LaTouch()">
            <span><b>Legacy · 传统链路质量自适应</b>${runIsLegacy ? '<span class="la-run-now">正在运行</span>' : ""}
            <span class="la-hint">根据链路质量选择适合的波形</span></span></label>
          <label class="la-radio"><input type="radio" name="la-strategy" value="joint_link_load" ${cfgKey === "joint_link_load" ? "checked" : ""} onchange="window.__v2LaTouch()">
            <span><b>Joint · 链路质量与载波负载联合感知</b>${runIsJoint ? '<span class="la-run-now">正在运行</span>' : ""}
            <span class="la-hint">在多载波运行环境下，根据链路质量、传输效率和资源负载进行联合载波选择</span>
            ${!env.unknown && env.single ? '<span class="la-hint">当前仅运行一条物理载波，暂不具备跨载波负载均衡条件</span>' : ""}</span></label>
        </div>
        <div class="la-btns">
          <button class="v2-btn" id="la-main-btn" onclick="window.__v2LaMain()">下一步</button>
          <button class="v2-btn v2-btn-ghost" onclick="window.__v2LaDiscard()">取消</button>
        </div>
      </div>
      <div id="la-gate-area"></div>
      <div id="la-apply-area"></div>`;
    renderLaDeployArea();
  }

  /* 主操作（V2.2.8）：策略选择与运行模式联动 ——
     单载波 + 联合感知：禁止启用，显示任务书简短原因；
     多载波 + 联合感知：经内部映射与条件校验，未通过时以业务语言说明并阻断；通过走原有二次确认流程 */
  async function laMain() {
    const changes = laCollectChanges();
    const sel = document.querySelector('input[name="la-strategy"]:checked');
    const jointSelected = !!(sel && sel.value === "joint_link_load") || changes.carrier_selection_strategy === "joint_link_load";
    const env = laEnvInfo(laState.data || {});
    renderLaGateResult(null);
    if (jointSelected) {
      if (!env.unknown && env.single) {
        renderLaGateResult({ short: "当前仅运行一条物理载波，暂不具备跨载波负载均衡条件。" }, true);
        return;   // 单载波：禁止启用联合感知
      }
      const gate = laCheckGate();
      renderLaGateResult(gate, !gate.pass);
      if (!gate.pass) return;   // 多载波但映射/条件未通过：业务语言说明，不进入保存流程
    }
    if (!Object.keys(changes).length) { toast("所选方式与当前配置一致，无需调整"); return; }
    await laValidate();
  }

  async function laValidate() {
    const changes = laCollectChanges();
    if (!Object.keys(changes).length) { toast("无实际变更（所有值与当前配置一致）"); return; }
    laState.stage = "validating"; renderLaApplyArea();
    try {
      const vr = await postJSON("/api/params/validate", { entity: "gw", changes });
      laState.vr = vr; laState.stage = "preview";
    } catch (e) {
      laState.vr = { ok: false, errors: [e.message], warnings: [], applied: {} };
      laState.stage = "preview";
    }
    renderLaApplyArea();
  }

  function renderLaApplyArea() {
    const el = $("#la-apply-area");
    if (!el) return;
    if (!laState.stage) { el.innerHTML = ""; return; }
    if (laState.stage === "validating" || laState.stage === "writing") {
      el.innerHTML = `<div class="la-preview"><div class="empty">${laState.stage === "validating" ? "校验中…" : "写入中…"}</div></div>`;
      return;
    }
    if (laState.stage === "preview" && laState.vr) {
      const vr = laState.vr;
      const changed = Object.entries(vr.applied || {}).filter(([, v]) => v.old !== v.new);
      const rows = changed.map(([k, v]) => `<tr>
        <td>${esc(k === "carrier_selection_strategy" ? "载波选择策略" : k)}</td>
        <td class="muted">${esc(v.old == null ? "未配置" : (k === "carrier_selection_strategy" ? laCfgLabel(v.old) : v.old))}</td>
        <td><b>${esc(k === "carrier_selection_strategy" ? laCfgLabel(v.new) : v.new)}</b></td></tr>`).join("");
      const errs = (vr.errors || []).map(e => `<li class="la-err">${esc(e)}</li>`).join("");
      const warns = (vr.warnings || []).map(w => `<li class="la-warn">${esc(w)}</li>`).join("");
      const toJoint = changed.some(([k, v]) => k === "carrier_selection_strategy" && v.new === "joint_link_load");
      el.innerHTML = `<div class="la-preview">
        <h4>保存前确认 <span class="la-hint">保存后自动备份，可恢复原状 · 校验${vr.ok ? "通过" : "未通过"}</span></h4>
        ${toJoint ? `<div class="la-confirm-hint">⚠ 切换为联合感知将改变网关的载波调度方式。保存成功后仍需重新启动网关才会生效；系统启动时会自动核验功能条件，异常时自动回退到传统方式并给出提示。</div>` : `<div class="la-confirm-hint">⚠ 新策略需重新启动网关后才会实际生效；保存成功不代表已运行。</div>`}
        ${changed.length ? `<table class="v2-table compact"><thead><tr><th>调整项</th><th>当前值</th><th>保存后</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">所有值与当前配置一致（无实际变更）</div>`}
        ${errs ? `<ul class="la-list">${errs}</ul>` : ""}
        ${warns ? `<ul class="la-list">${warns}</ul>` : ""}
        <div class="la-btns">
          <button class="v2-btn v2-btn-ghost" onclick="window.__v2LaDiscard()">取消</button>
          ${vr.ok && changed.length ? `<button class="v2-btn" onclick="window.__v2LaConfirmWrite()">确认保存</button>` : ""}
        </div>
      </div>`;
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    if (laState.stage === "error" && laState.wr) {
      el.innerHTML = `<div class="la-preview"><h4>保存失败</h4>
        <ul class="la-list">${(laState.wr.errors || [laState.wr.error]).map(e => `<li class="la-err">${esc(String(e))}</li>`).join("")}</ul>
        <div class="la-hint">原配置未受影响（已自动备份，可恢复原状）</div>
        <div class="la-btns"><button class="v2-btn v2-btn-ghost" onclick="window.__v2LaDiscard()">关闭</button></div></div>`;
    }
  }

  async function laConfirmWrite() {
    laState.stage = "writing"; renderLaApplyArea();
    try {
      const changes = laCollectChanges();
      const wr = await postJSON("/api/params/write", { entity: "gw", changes, confirm: true });
      if (!wr.ok) { laState.wr = wr; laState.stage = "error"; renderLaApplyArea(); return; }
      toast("配置已保存，等待部署/重启生效（已自动备份，可恢复原状；重启网关后生效）");
      laState.editing = false; laState.stage = null; laState.vr = null; laState.wr = null;
      const la = await api(`/api/v2/dama/carrier-strategy?minutes=${app.range}`);
      renderDamaStrategy(la);
      renderDamaStrategyLoad(la.load);
    } catch (e) {
      laState.wr = { errors: [e.message] }; laState.stage = "error"; renderLaApplyArea();
    }
  }

  function laDiscard() {
    laState.editing = false; laState.stage = null; laState.vr = null; laState.wr = null;
    if (laState.data) renderDamaStrategy(laState.data);
  }

  function laTouch() {
    laState.editing = true;
    const g = $("#la-gate-area");
    if (g) g.innerHTML = "";   // 切换选择后清空旧提示（防残留）
  }

  window.__v2LaValidate = laValidate;
  window.__v2LaConfirmWrite = laConfirmWrite;
  window.__v2LaDiscard = laDiscard;
  window.__v2LaTouch = laTouch;
  window.__v2LaMain = laMain;   // 主操作（联合感知先过内部启用校验）
  window.__v2LaAdjust = laAdjust;   // 调整策略入口（V2.2.5）
  window.__v2LaDismissProgress = function () {   // P3-U2：手动关闭完成/失败进度粘滞，恢复操作区默认形态
    laState.depActive = false;
    laStepperReset();
    renderLaDeployArea();
  };
  window.__v2LaOpenPrinciple = function () {   // P3-U2：状态卡右上角直达「策略原理」抽屉
    const d = document.getElementById("la-plans-drawer");
    if (!d) return;
    d.open = true;
    setTimeout(() => { try { d.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) {} }, 40);
  };

  /* ===== 04b 一键部署编排（V2.2.9）：载波同集合 → 拓扑双开关 → 网关策略 → 按序重启 → 探针确认。
     每步走真实后端接口（validate→confirm write → console 启停 → carrier-strategy 探针）；
     任一步失败即停并显示失败步骤，提供一键还原。生产执行在授权窗口（期间实体重启、业务中断）。 ===== */
  /* 11-16 实机验证最终成功变体：两组返向载波 wave_form 均配 3-12（含 fmt 3/4 深谷兜底）。
     5-12 变体曾在雨衰深谷两次触发引擎 N1 崩溃（updateWaveForms L1062 未捕获 range_error）——禁止使用。 */
  const LA_RET_JOINT_3_12 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  function laDepRenderStep(steps, active, failIdx, failName, failDetail, doneAll, doneDetail) {
    const el = $("#la-deploy-progress");
    if (!el) return;
    const doneUpto = failIdx != null ? failIdx : (active == null ? steps.length : active);
    const rows = steps.map((s, i) => {
      let cls = "la-dep-step", mark = "○";
      if (failIdx != null && i === failIdx) { cls += " la-dep-fail"; mark = "✗"; }
      else if (i < doneUpto) { cls += " la-dep-ok"; mark = "✓"; }
      else if (active != null && i === active) { cls += " la-dep-run"; mark = "…"; }
      return `<div class="${cls}"><span class="la-dep-mark">${mark}</span><span>${esc(s.name)}</span></div>`;
    }).join("");
    const fail = failIdx != null
      ? `<div class="la-dep-failmsg">失败于「${esc(failName || "")}」：${esc(failDetail || "")}</div>
         <div class="la-btns"><button class="v2-btn v2-btn-ghost" onclick="window.__v2LaRestoreLegacy()">一键还原</button>
           <button class="v2-btn v2-btn-ghost" onclick="window.__v2LaDismissProgress()">知道了</button></div>`
      : (doneAll ? `<div class="la-dep-done">全部完成，已通过运行态探针确认。${doneDetail ? `<div class="la-dep-detail">${esc(doneDetail)}</div>` : ""}<button class="v2-btn v2-btn-ghost v2-btn-sm la-dep-dismiss" onclick="window.__v2LaDismissProgress()">知道了</button></div>` : "");
    el.innerHTML = `<div class="la-dep-card"><div class="la-dep-title">${esc(doneAll ? "部署完成" : failIdx != null ? "部署未完成" : "部署进行中")}</div>${rows}${fail}</div>`;
    if (laState.stepperOn && steps.length === LA_STEPPER_DEF.length) laStepperSync(active, failIdx, doneAll);
  }
  async function laDepRunSteps(steps) {
    /* P3-U2：运行期间置 depActive——防止 5s 轮询重建操作区清掉步骤条/进度；
       全部完成即复位；中途失败保留现场（失败步骤与一键还原入口不清除） */
    laState.depActive = true;
    const details = [];
    for (let i = 0; i < steps.length; i++) {
      laDepRenderStep(steps, i, null, null, null, false);
      let r;
      try { r = await steps[i].fn(); } catch (e) { r = { ok: false, detail: e.message }; }
      if (!r.ok) { laDepRenderStep(steps, null, i, steps[i].name, r.detail || "", false); return false; }
      details.push(r.detail || "");
    }
    laDepRenderStep(steps, null, null, null, null, true, details[details.length - 1]);
    return true;   /* P3-U2：完成态保持展示（防轮询清屏），由「知道了」按钮或下次操作复位 */
  }
  function laDepConfirm({ title, list, onOk }) {
    openModal(title,
      `<div style="font-size:13.5px;line-height:1.8;color:var(--ink-2)">
        <p>将自动执行以下步骤（期间实体按序重启，业务会短暂中断）：</p>
        <ol>${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>
        <label style="display:flex;gap:7px;align-items:center;margin-top:10px"><input type="checkbox" id="la-dep-confirm">我已理解影响面（含实体重启与业务中断），并确认在当前窗口执行</label>
      </div>`,
      `<button class="v2-btn" id="modal-cancel">取消</button><button class="v2-btn v2-btn-primary" id="la-dep-yes" disabled>我确认，执行</button>`);
    $("#modal-cancel").onclick = closeModal;
    const cb = $("#la-dep-confirm");
    const go = $("#la-dep-yes");
    cb.onchange = () => { go.disabled = !cb.checked; };
    go.onclick = () => { closeModal(); onOk(); };
  }
  /* P3-U5（2026-11-30）动态重启清单：停机前查询运行态快照 → 按序恢复 SAT/GW + 当时在运行的全部 ST。
     背景：原两处编排写死 ["sat","gw","st1","st2"]（V2.2.9 时代只有 ST-1/2 参与业务、ST-3 约定离线）；
     多终端联合调度场景下（实测 2026-11-30）部署会把在册的 ST-3/ST-4 停掉不拉起，测试页随之下刷
     "无法选择 ST-3/ST-4"。改为：stop 前先取 /api/console/status 快照参与重启集合——部署前谁在跑、
     部署后就恢复谁（后端 console/start 对"已在运行"前置跳过，幂等安全）；stop 仍为 all（编排一致性），
     但启动序列由快照驱动。 */
  async function laRestartPlan() {
    const plan = ["sat", "gw"];
    try {
      const cs = await api("/api/console/status");
      const runningSts = ((cs.entities || [])).filter((e) => e.conf_dir && e.conf_dir.startsWith("st") && e.running)
        .map((e) => e.conf_dir)
        .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
      plan.push(...runningSts);
    } catch (e) { /* 状态查询失败：退回保守默认（与旧行为一致，不阻断部署） */ plan.push("st1", "st2"); }
    return plan;
  }
  async function laRestartEntities(detailExtra) {
    /* P3-U5 修正：重启计划必须在 stop 之前快照——stop 后再查运行态已全为停止，
       将永远只恢复 sat/gw（沙盒首测暴露的设计缺陷，非实现笔误） */
    const plan = await laRestartPlan();
    const st = await postJSON("/api/console/stop", { entity: "all", confirm: true });
    const badStop = (st.results || []).find((r) => r.status === "error" || r.status === "blocked");
    if (badStop) return { ok: false, detail: `停止失败: ${badStop.entity} ${badStop.reason || ""}` };
    for (const ent of plan) {
      const r = await postJSON("/api/console/start", { entity: ent });
      const bad = (r.results || []).find((x) => x.status === "error" || x.status === "blocked");
      if (bad) return { ok: false, detail: `启动失败: ${bad.entity} ${bad.reason || ""}` };
    }
    return { ok: true, detail: `已按序重启 ${plan.length} 实体（${plan.join(" → ")}）${detailExtra ? "；" + detailExtra : ""}` };
  }
  /* 停机前快照（供确认弹窗步骤列表动态显示要恢复哪些实体；P3-U5 修正：
     原写死「ST-1、ST-2」前缀仅在预览含 ST-3/4 时追加——在 ST-1/2 离线或全部离线的真实态下
     会误报运行名单（生产真实验收 2026-12-01 暴露）。改为全文案由预览函数驱动，单一数据源） */
  async function laRestartNamesPreview() {
    try {
      const cs = await api("/api/console/status");
      const sts = ((cs.entities || [])).filter((e) => e.conf_dir && e.conf_dir.startsWith("st") && e.running)
        .map((e) => e.conf_dir.replace("st", "ST-")).join("、");
      return sts || "无（仅重启 SAT/GW）";
    } catch (e) { return "ST-1、ST-2"; }   /* 与 laRestartPlan 保守回退一致 */
  }

  function laJointSteps() {
    return [
      { name: "载波同 MODCOD 集合（两返向载波均配 3-12，含 fmt3/4 深谷兜底）", fn: async () => {
          const ch = { "ret.0.wave_ids": LA_RET_JOINT_3_12, "ret.1.wave_ids": LA_RET_JOINT_3_12 };
          const cv = await postJSON("/api/params/carrier/validate", { changes: ch });
          if (!cv.ok) return { ok: false, detail: (cv.errors || []).join("；") };
          const cw = await postJSON("/api/params/carrier/write", { changes: ch, confirm: true });
          if (!cw.ok) return { ok: false, detail: (cw.errors || [cw.error]).join("；") };
          laState.depRef = laState.depRef || {};
          laState.depRef.carrierBatch = cw.batch;   // 部署前整批基线（还原引用）
          return { ok: true, detail: (cw.written_files && cw.written_files.length ? `写入 ${cw.written_files.length} 文件` : "") };
      } },
      { name: "开启多载波会话与动态载波选择（拓扑开关）", fn: async () => {
          const ch = { "nt.mode.return_multicarrier": "true", "nt.mode.dynamic_carrier_selection": "true" };
          const nv = await postJSON("/api/params/nettopo/validate", { changes: ch });
          if (!nv.ok) return { ok: false, detail: (nv.errors || []).join("；") };
          const nw = await postJSON("/api/params/nettopo/write", { changes: ch, confirm: true });
          if (!nw.ok) return { ok: false, detail: (nw.errors || [nw.error]).join("；") };
          return { ok: true, detail: "已同步 8 文件并回读验证" };
      } },
      { name: "网关切换为联合感知策略", fn: async () => {
          const vr = await postJSON("/api/params/validate", { entity: "gw", changes: { carrier_selection_strategy: "joint_link_load" } });
          if (!vr.ok) return { ok: false, detail: (vr.errors || []).join("；") };
          const wr = await postJSON("/api/params/write", { entity: "gw", changes: { carrier_selection_strategy: "joint_link_load" }, confirm: true });
          if (!wr.ok) return { ok: false, detail: (wr.errors || [wr.error]).join("；") };
          laState.depRef = laState.depRef || {};
          laState.depRef.profileBackup = wr.backup;   // 写入前自动备份（还原引用）
          return { ok: true, detail: "已保存并自动备份" };
      } },
      { name: "按序重启实体（SAT → GW → 部署前在运行的 ST，见确认弹窗）", fn: async () => laRestartEntities("部署前在运行的终端全部恢复"), },
      { name: "运行态探针确认（多载波会话 + Joint）", fn: async () => {
          const deadline = Date.now() + 60000;
          while (Date.now() < deadline) {
            const d = await api(`/api/v2/dama/carrier-strategy?minutes=${app.range}`);
            const sm = d.session_mode || {};
            const jointLive = Number((d.engine || {}).strategy) === 1;
            if (sm.freshness === "fresh" && sm.value === "multicarrier" && jointLive)
              return { ok: true, detail: "多载波会话 + 联合感知运行中（strategy=1 · 多载波）" };
            await new Promise((r) => setTimeout(r, 5000));
          }
          return { ok: false, detail: "探针确认超时（60s）——已写入并重启但运行态未确认，请核对日志或一键还原" };
      } },
    ];
  }
  async function laDeployJoint() {
    const env = laEnvInfo(laState.data || {});
    if (env.unknown) { toast("请先确认运行态模式，暂不可一键部署", true); return; }
    if (!env.single) { toast("当前已运行多载波会话：可直接在 B 区启用联合感知，无需部署", true); return; }
    laDepConfirm({
      title: "一键部署多载波并启用联合感知",
      list: ["两条返向载波波形均配 3-12（同 MODCOD 集合，含 fmt3/4 深谷兜底——与 11-16 实机成功配置一致）", "开启多载波会话与动态载波选择拓扑开关", "网关切换为联合感知策略（自动备份）", `按序重启卫星 → 网关 → 终端（当前在运行: ${await laRestartNamesPreview()}，业务中断）`, "运行态探针确认会话与策略生效"],
      onOk: () => { laState.depRef = null; laState.stepperOn = true; laStepperReset(); laDepRunSteps(laJointSteps()); },
    });
  }
  function laRestoreSteps() {
    return [
      { name: "网关策略还原（部署前自动备份；未变更则跳过）", fn: async () => {
          const file = laState.depRef && laState.depRef.profileBackup;
          if (!file) {
            // 部署中途失败时策略可能尚未写入：核验当前配置未变更则跳过，不虚构恢复动作
            if (laBase("carrier_selection_strategy") !== "joint_link_load")
              return { ok: true, detail: "策略未被修改（部署未到该步），无需恢复" };
            return { ok: false, detail: "策略已变更但缺少自动备份引用（页面可能已刷新），请改用「01 信道环境」的备份恢复面板" };
          }
          const r = await postJSON("/api/params/restore", { entity: "gw", file, confirm: true });
          if (!r.ok) return { ok: false, detail: (r.errors || [r.error || r.reason]).join("；") };
          return { ok: true, detail: "profile 已还原到部署前原状" };
      } },
      { name: "拓扑与载波从部署前整批基线还原（开关节点移除、波形回 3-4/5-12）", fn: async () => {
          const batch = laState.depRef && laState.depRef.carrierBatch;
          if (!batch) return { ok: false, detail: "缺少部署前整批基线批次引用，请从备份面板整批恢复" };
          const r = await postJSON("/api/params/carrier/restore", { batch, confirm: true });
          if (!r.ok) return { ok: false, detail: (r.errors || [r.error]).join("；") };
          return { ok: true, detail: `已整批还原批次 ${batch}` };
      } },
      { name: "按序重启实体（SAT → GW → 还原前在运行的 ST）", fn: async () => laRestartEntities(null), },
      { name: "探针确认还原为单载波 + 传统", fn: async () => {
          const deadline = Date.now() + 60000;
          while (Date.now() < deadline) {
            const d = await api(`/api/v2/dama/carrier-strategy?minutes=${app.range}`);
            const sm = d.session_mode || {};
            if (sm.freshness === "fresh" && sm.value === "single" && Number((d.engine || {}).strategy) === 0) {
              laState.depRef = null;   // 还原完成，清理部署引用
              return { ok: true, detail: "单载波会话 + 传统方式已确认（rx_from_sat_phy 列消失口径见运行态）" };
            }
            await new Promise((r) => setTimeout(r, 5000));
          }
          return { ok: false, detail: "探针确认超时（60s）——已还原并重启但未确认单载波+传统，请核对日志" };
      } },
    ];
  }
  async function laRestoreLegacy() {
    if (!laState.depRef || !laState.depRef.carrierBatch) {
      toast("未找到本次会话的部署基线批次引用（页面刷新后会丢失），请改用「01 信道环境」备份恢复面板操作", true);
      return;
    }
    laDepConfirm({
      title: "一键还原单载波 + 传统方式",
      list: ["网关策略还原（部署前自动备份；未变更则跳过）", "拓扑与载波整批还原到部署前基线（开关节点移除、波形回 3-4/5-12）", "按序重启实体（业务中断）", "探针确认单载波 + 传统"],
      onOk: () => { laState.stepperOn = false; laStepperReset(); laDepRunSteps(laRestoreSteps()); },
    });
  }
  window.__v2LaDeployJoint = laDeployJoint;
  window.__v2LaRestoreLegacy = laRestoreLegacy;
  /* V2.2.9：页面刷新后恢复部署引用（批次/备份文件名可从备份目录复核），供一键还原继续使用 */
  window.__v2LaSetDepRef = (ref) => { laState.depRef = ref && typeof ref === "object" ? { carrierBatch: ref.carrierBatch || null, profileBackup: ref.profileBackup || null } : null; };

  /* ===== 05 物理载波资源使用情况（V2.2.5）：真实探针与真实 TTP 数据三态展示 =====
     单载波：简洁展示当前载波资源状态 + 说明暂不具备多载波对比条件；
     多载波：每条物理载波一张资源卡（利用率/已分配符号/服务终端）；
     联合感知：突出各载波资源利用率与负载均衡动作。
     红线：无真实数据时如实说明，不画估算图表、不展示 0% 假负载。 */
  function laPhyUtilHtml(util) {
    if (util == null) return `<div class="la-phy-util la-phy-undata">待采集</div><div class="la-phy-bar la-phy-bar-none"></div>`;
    const pct = Math.max(0, Math.min(100, Math.round(util * 100)));
    const cls = pct >= 90 ? "fill-err" : pct >= 70 ? "fill-warn" : "fill-ok";
    return `<div class="la-phy-util">${pct}%</div>
      <div class="la-phy-bar"><div class="la-phy-bar-fill ${cls}" style="width:${pct}%"></div></div>`;
  }

  function renderDamaStrategyLoad(load) {
    const el = $("#dama-strategy-load");
    if (!el) return;
    const la = laState.data || {};
    const run = laRunInfo(la);
    const sess = la.session || {};
    const sm = la.session_mode || {};
    if (!load) { el.innerHTML = `<div class="empty">暂无数据</div>`; return; }
    const phys = (load.per_phy || []);
    if (!phys.length) {
      /* 单载波（或逐时隙资源计划未上报）：如实说明，不画 0% 假图 */
      const bands = sess.dama_carriers;
      const bandsTxt = isNum(bands) ? `${bands} 条` : "—";
      /* 数据过期时不宣称当前参与运行的载波数（避免用可能过期的判定冒充现状） */
      const phyTxt = (!sm.freshness || sm.freshness === "fresh") && isNum(sm.phy_count) ? `${sm.phy_count} 条` : "";
      el.innerHTML = `<div class="la-single-state">
        <div class="la-single-bands" aria-hidden="true">
          <div class="la-sband on"><span class="la-sdot"></span><span class="la-sbar"><i></i></span><span class="la-sname">返向频带 1</span><span class="la-stag run">运行中</span></div>
          <div class="la-sband"><span class="la-sdot"></span><span class="la-sbar"></span><span class="la-sname">返向频带 2</span><span class="la-stag">待激活</span></div>
        </div>
        <div class="la-single-right">
          <p>当前为单载波模式：已配置返向频带 ${esc(bandsTxt)}${phyTxt ? `，实际运行物理载波 ${esc(phyTxt)}` : ""}。</p>
          <p>部署多载波后，此处将展示各物理载波的实时资源情况。</p>
        </div>
      </div>`;
      return;
    }
    /* 多载波 / 联合感知：物理载波资源卡 */
    const groups = load.groups || [];
    const grpById = {};
    groups.forEach((g) => { grpById[g.group_id] = g; });
    const jointRun = run.kind === "joint";
    const cards = phys.map((p) => {
      const g = grpById[p.phy_id];
      const util = g ? g.utilization : null;
      const cap = g ? g.capacity_sym : null;
      return `<div class="la-phy-card${jointRun ? " joint" : ""}">
        <div class="la-phy-head">
          <div class="la-phy-name">物理载波 ${esc(String(p.phy_id))}</div>
          ${jointRun ? '<span class="badge badge-ok">联合感知运行中</span>' : ""}
        </div>
        ${laPhyUtilHtml(util)}
        <div class="la-phy-meta">
          <div><span>已分配符号</span><b>${num(p.allocated_sym, 0)}</b></div>
          <div><span>可用容量</span><b>${cap != null ? num(cap, 0) : "待采集"}</b></div>
          <div><span>参与终端</span><b>${(p.terminals || []).join("、") || "无"}</b></div>
        </div>
      </div>`;
    }).join("");
    /* 近期载波迁移记录：仅联合感知策略下的迁移动作（Legacy 的载波变化为链路质量驱动，不称负载均衡） */
    const sws = load.recent_switches || [];
    const swRows = sws.map((s) => `
      <tr><td>${esc(String(s.ts || "").slice(11, 19))}</td><td>${esc(s.terminal)}</td>
      <td>${jointRun ? `物理载波 ${s.from_group} → ${s.to_group}` : `载波组 ${s.from_group} → ${s.to_group}`}</td>
      <td>${esc(s.reason || "—")}</td></tr>`).join("");
    const swBlock = jointRun
      ? `<div class="la-sw-block">
          <div class="la-sw-title">近期载波迁移记录</div>
          ${sws.length
            ? `<table class="v2-table compact"><thead><tr><th>时间</th><th>终端</th><th>载波调整</th><th>说明</th></tr></thead><tbody>${swRows}</tbody></table>`
            : '<div class="la-hint" style="padding:2px 0">联合感知正常运行，当前暂无载波迁移动作。</div>'}
        </div>`
      : sws.length
        ? `<div class="la-sw-block"><div class="la-sw-title">近期载波切换记录</div>
            <table class="v2-table compact"><thead><tr><th>时间</th><th>终端</th><th>载波调整</th><th>说明</th></tr></thead><tbody>${swRows}</tbody></table></div>`
        : "";
    el.innerHTML = `
      <div class="la-phy-grid">${cards}</div>
      ${swBlock}
      <div class="la-load-foot">数据来自网关真实时隙计划与引擎探针 · 最后更新：${esc(String(load.generated || "")).slice(11, 19) || "—"}</div>`;
  }

  /* ---------------- 标签五 · 专家诊断（02 文档 §七：底层细节集中保留，只读） ---------------- */

  function renderDamaExpertSkeleton() {
    return `
      <div class="v2-page-head" style="margin:6px 0 10px"><div class="v2-page-title" style="font-size:16px">专家诊断</div>
        <div class="v2-page-meta">采样语义 · 判定规则 · 口径公式 · 原始数据视图 · 开放问题 —— 全部只读，分节折叠</div></div>
      <section class="card"><div class="card-body" id="dama-expert"><div class="empty">加载中…</div></div></section>`;
  }

  function damaExpertSection(title, bodyHtml, open) {
    return `<details class="diag-sec dama-details"${open ? " open" : ""}><summary>${esc(title)}</summary><div class="diag-sec-body">${bodyHtml}</div></details>`;
  }

  async function ensureDamaRaw(force) {
    const age = app.damaRaw ? (Date.now() - app.damaRaw._fetchedAt) / 1000 : null;
    if (!force && app.damaRaw && age != null && age < 30) return app.damaRaw;
    try {
      const raw = await api("/api/v2/dama/raw");
      raw._fetchedAt = Date.now();
      app.damaRaw = raw;
    } catch (e) { /* 保留旧值 */ }
    return app.damaRaw;
  }

  function damaConceptPairs() {
    return [
      ["CRA 保障 vs RBDC/VBDC 动态申请", "CRA 固定带宽保障，按配置周期分配不经申请；RBDC 按终端实时速率请求受理；VBDC 当前未启用；AVBDC 引擎未实现。生效类别以 formulas.categories 实测为准（当前仅 CRA+RBDC）。"],
      ["GW 总分配 vs TTP 获配", "GW 总分配 = Σ(cra_alloc+rbdc_alloc)（时隙取整后实际值）；TTP 获配 = ST 侧 allocation.total（两级向上取整反算）。换算关系非相等：获配可略高于分配（案例 +81 kbps/3 终端），差额不互算。"],
      ["业务到达 vs 实际发送", "到达 = l2_to_sat_before_sched（调度前）；实发 = l2_to_sat_after_sched（调度后出队）。超载时到达>实发，差值积压队列。"],
      ["GW 接收 vs 交付", "GW 接收 = service_bytes.rx_from_st{N} 差分（逐源终端，DAMA 路径）；交付 = lan_service_bytes.rx_delivered（LAN 口径）。DAMA 页 KPI 采用接收口径并注明区别。"],
      ["波形组 vs 物理载波", "波形组（carrier_group_id）= 返向频带配置项序号，容量记账概念；物理载波（phy_carrier_id）= 多载波会话引擎实际指配的载波 ID（仅多载波分支写探针）。单载波会话两者无关联。"],
      ["已用符号 vs TTP 折算符号", "已用符号 = 组池 available−remaining 差分（引擎记账，权威）；折算符号 = (ttp_kb÷frames)×1000÷效率（近似）。四不：不相加/不相减/不互推剩余/不互相替代。"],
      ["理论容量 / PHY 净有效 / IP 吞吐", "理论符号容量（Sym/帧）；净有效 = Σ(符号×效率)÷帧长（含编码率，未扣帧头导频封装开销，非 IP 承诺值）；实际 IP 吞吐 = 应用层探针。三口径并列不互相替代。"],
      ["调制效率 vs 总效率", "调制效率 = 波形表 efficiency（比特/符号，含编码率）；总效率需另计封装/帧头开销（页面不虚构总效率值）。"],
      ["资源池剩余 vs 时隙可用", "资源池剩余 = 容量探针 remaining（符号/帧，组级记账）；时隙可用 = 时频图未占用时隙（仅多载波有明细）。粒度与口径不同，不从对方推导。"],
    ];
  }

  function renderDamaExpertTab(d) {
    const el = $("#dama-expert");
    if (!el) return;
    const raw = app.damaRaw;
    const coi = (raw && raw.columns_of_interest) || {};
    const la = (raw && raw.la_probes) || {};
    const mode = (raw && raw.mode) || {};
    /* API 原始返回（截断展示，注明字节数） */
    const apiDump = (name, obj) => {
      let txt = "";
      try { txt = JSON.stringify(obj, null, 1); } catch (e) { txt = String(obj); }
      const cut = 30000;
      return `<details class="dama-details api-dump"><summary>${esc(name)} 原始 JSON（${txt.length} 字符${txt.length > cut ? "，截断显示" : ""}）</summary>
        <pre class="diag-pre">${esc(txt.slice(0, cut))}${txt.length > cut ? "\n…（已截断，完整数据经接口实时获取）" : ""}</pre></details>`;
    };
    const evs = (d.events || []).filter((e) => e.source === "dama-window").slice(0, 20);
    el.innerHTML = `
      ${damaExpertSection("1 · 采样与数据链语义", `
        <table class="v2-table compact"><tbody>
        <tr><td class="strong" style="width:170px">GW 采样节奏</td><td>≈1 行/秒（输出周期）</td></tr>
        <tr><td class="strong">ST 采样节奏</td><td>≈53ms（后端统一 1 秒重采样桶：速率取均值 / 计数取求和 / 状态取末值或最大值）</td></tr>
        <tr><td class="strong">SAMPLE_LAST / MAX</td><td>引擎探针列注册语义：LAST=窗口末值；MAX=1s 桶内最大（时隙取整后分配类）</td></tr>
        <tr><td class="strong">代表超帧保真度</td><td>CSV 每行 = GW 输出周期末的代表超帧（实测 ≈106ms/行）；周期内中间超帧不落盘，不支持逐超帧全保真回放</td></tr>
        </tbody></table>`, true)}
      ${damaExpertSection("2 · 会话模式判定规则（表头证据，不看探针值）", `
        <div style="line-height:1.9">GW CSV 表头含 <code>rx_from_sat_phy</code> → <b>多载波</b>；含 <code>ttp_slot_start</code> 无前者 → <b>单载波</b>；
        皆无 → <b>unknown</b>（v5.1 或更早引擎）；CSV mtime 超阈 → <b>stale</b>。<br/>
        当前判定：<span class="badge badge-mute">${esc(mode.value || "未知")}</span> <span class="muted">${esc(mode.basis || "")}</span></div>`)}
      ${damaExpertSection("3 · 新鲜度与 stale 阈值（两套口径）", `
        <div style="line-height:1.9">探针级阈值 <b>2s</b>（SLOT_STALE_S，本页状态判定）；全局顶栏「系统就绪」为实体级 <b>60s</b> 口径。
        两者语义不同并存属设计：页面徽标为本页数据级权威（03 文档 §1.3），全局顶栏仅表达实体进程与 CSV 大致活性。
        数据过期时不用历史数据判断当前在线/归属/计划，只显示"最后已知值 + 过期标注"。</div>`)}
      ${damaExpertSection("4 · 容量与折算公式", `
        <div style="line-height:1.9">组池容量 = ceil(带宽 kHz ÷ (1+滚降 0.2) × 帧长 26.5ms)（引擎 TerminalCategory 同式；实测 2000→44,167、5000→110,417 ✓）<br/>
        TTP 折算 = (ttp.assignment_kb ÷ ttp.received) × 1000 ÷ 服务 MODCOD 效率（<b>近似口径，标注 *</b>）<br/>
        两级 ceil 换算链：CRA 516 kbps → 13.674 kbit/帧 → ceil 14 → 反算 528.3 → 实测 529（+13）；122 → 3.233 → ceil 4 → 150.9 → 151（+29）；三终端合计 +81<br/>
        四不原则：TTP 折算与引擎记账不相加/不相减/不推导剩余/不互相替代（实测差 2,390 Sym/帧属口径差异非数据错误）</div>`)}
      ${damaExpertSection("5 · 概念区别速查（9 组）", `
        <div class="dama-concepts">${damaConceptPairs().map(([k, v]) =>
          `<div class="dc-item"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join("")}</div>`)}
      ${damaExpertSection("6 · GW 探针 CSV 原始表头（live）", raw && raw.exists ? `
        <div style="line-height:1.9">文件：<code>${esc(raw.csv)}</code><br/>
        列总数 <b>${raw.column_count}</b> · 文件 ${num(raw.size_bytes / 1048576, 1)} MB · 尾部龄期 ${ageText(raw.age_s)}前 ${raw.stale ? '<span class="badge badge-warn">过期</span>' : '<span class="badge badge-ok">新鲜</span>'}<br/>
        时隙计划列（${(coi.ttp_slot || []).length}）：<span class="muted">${esc((coi.ttp_slot || []).join("、").slice(0, 900))}</span><br/>
        载波选择列（${(coi.carrier_selection || []).length}）：<span class="muted">${esc((coi.carrier_selection || []).join("、"))}</span><br/>
        容量池列（${(coi.capacity_pools || []).length}）：<span class="muted">${esc((coi.capacity_pools || []).join("、").slice(0, 600))}</span><br/>
        会话判别列（rx_from_sat_phy）：${(coi.session_evidence || []).length ? esc((coi.session_evidence || []).join("、")) : "无（单载波会话）"}</div>` :
        '<div class="empty">GW 探针 CSV 不存在（实体未运行或未生成）</div>')}
      ${damaExpertSection("7 · 探针注册状态", `
        <table class="v2-table compact"><tbody>
        <tr><td class="strong" style="width:170px">时隙探针要求</td><td class="muted" style="font-size:11.5px">${esc(((raw && raw.slot_required_probes) || ["st{N}_allocation.ttp_slot_start (slot index)", "st{N}_allocation.ttp_slot_count (slot count)", "st{N}_allocation.ttp_sym_start (symbol index)", "st{N}_allocation.ttp_sym_count (symbol count)", "st{N}_allocation.ttp_plan_kbit (kbit)", "st{N}_allocation.allocated_phy_carrier_id (phy carrier id)"]).join("、"))}</td></tr>
        <tr><td class="strong">LoadAware 探针</td><td>${la.available ? '<span class="badge badge-ok">已安装上报</span>' : '<span class="badge badge-mute">未上报</span>'} ${esc(la.reason || "")} ${la.strategy != null ? `（strategy=${la.strategy} · joint_status=${la.joint_status}）` : ""}</td></tr>
        </tbody></table>
        <div class="table-note">列在场 = 探针已注册；列在场值恒空 ≠ 未注册（已注册无数据）；列不在场 = 引擎版本未含该探针（如实显示不猜测）。</div>`)}
      ${damaExpertSection("8 · API 原始返回（最近一轮轮询缓存）", `
        ${apiDump("/api/monitor/dama", d.dama)}
        ${apiDump("/api/v2/slots", d.slots)}
        ${apiDump("/api/v2/terminals", d.term)}
        ${apiDump("/api/v2/channels", d.ch)}
        ${apiDump("/api/v2/dama/carrier-strategy", d.la)}`)}
      ${damaExpertSection("9 · DAMA 诊断事件（dama-window 来源 · 最近 20 条）", evs.length ? `
        <div class="event-table-wrap"><table class="v2-table compact"><thead><tr><th>时间</th><th>实体</th><th>级别</th><th>类别</th><th>内容</th></tr></thead>
        <tbody>${evs.map((e) => `<tr><td class="muted">${esc(String(e.ts || "").slice(5, 19))}</td><td>${esc(e.entity)}</td><td>${levelBadge(e.level)}</td><td>${esc(e.category)}</td><td title="${esc(e.detail || "")}">${esc(e.text)}</td></tr>`).join("")}</tbody></table></div>` :
        '<div class="empty">窗口内无 dama-window 事件</div>')}
      ${damaExpertSection("10 · 开放问题与红线（如实显示，不包装为已解决）", `
        <div style="line-height:1.9">P2 容量换算口径：TTP 折算与引擎记账两套口径并存，UI 并列展示"不互算不相减"，保持。<br/>
        P3 高负载组级 remaining 可为负：引擎记账行为，如实显示不改数。<br/>
        引擎组池占用符号精确公式（computeDama*PerCarrier）待源码专项核验，UI 以探针差分为权威。<br/>
        frame_id 恒 0：既有 FIXME 语义，时隙图如实显示。<br/>
        单载波 carrier0 池满额（未扣减）：探针事实，UI 按事实展示不解释成因。<br/>
        GW CSV 自 2026-11-14 12:26 起新计（当日晨事故后重建，190 列）；ST 三份历史完好。<br/>
        <b>红线</b>：无静态示意图、无反推数据、真实 0 显示 0、缺测显示"未采集"、不以 0 冒充。</div>`)}
      <div class="dama-expert-refresh" style="margin-top:10px"><button class="v2-btn v2-btn-sm" id="dama-raw-refresh">刷新原始数据视图</button>
        <span class="muted" style="font-size:11.5px">原始表头视图 30s 自动刷新（仅在本标签激活时）；全页数据 5s 轮询。</span></div>`;
    const btn = $("#dama-raw-refresh");
    if (btn) btn.onclick = async () => { await ensureDamaRaw(true); renderDamaExpertTab(app.damaData); };
  }

  /* ---------------- boot ---------------- */
  // 测试钩子：纯函数，无副作用（供 tests/v6 的浏览器单元测试调用）
  window.__v2SlotChart = buildSlotChartOption;
  window.__v2ModeBadge = modeBadge;
  window.__v2ModeNotice = modeNotice;
  window.__v2ModeExhaust = modeExhaustInfo;

  function boot() {
    if (window.__V2_NO_BOOT__) return; // 测试钩子：允许在空页面加载本脚本做纯函数单测
    bindChrome();
    updateClock();
    app.clockTimer = setInterval(updateClock, 1000);
    updateReady();
    app.readyTimer = setInterval(updateReady, 15000);
    $("#v2-range").value = String(app.range);
    navigate();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
