/* v2-port.js — V1「参数配置」页 +「DAMA 资源调度情况」板块整体迁入 V2.1 外壳
   来源：frontend/js/app.js 原样提取（params 段 1493-3037 + DAMA 段 4340-4762），业务逻辑零改动。
   适配层（仅显示派生层，不动任何数据采集/校验/写入逻辑）：
   - $ / $$ / esc / getJSON：port 内私有实现（与 v2.js IIFE 内同名函数互不可见，无冲突）
   - postJSON：V1 签名（返回 {status, data}，不抛错），随 params 段一并提取
   - monChart / monXLabel / charts：port 自管图表数组，dispose 由 __v2PortDispose 统一处理
   - mState：port 精简版，DAMA 板块实际引用字段（range / task / damaCharts）；range 与 V2 顶栏窗口一致
   - modal：params 段 2 处备份对比弹窗，注入与 index.html 同构的 #modal-mask 结构（挂 #port-scope 尾部）
   - renderDamaBody 顶部「时间范围」文本：V1 读 #m-range 选项文本；V2 无该元素，改为窗口值中文映射（纯显示）
   数据红线：缺失显示「未采集」，不以 0 冒充；写入链路 草稿 → 校验 → 差异确认 → 写入 → 回读验证 全保留。 */
(function () {
  "use strict";
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const getJSON = async url => { const r = await fetch(url, { cache: "no-store" }); if (!r.ok) throw new Error(r.status); return r.json(); };
  let charts = [];
  const monXLabel = () => window.innerWidth < 1000
    ? { fontSize: 10, rotate: 12, hideOverlap: true }
    : { fontSize: 10, rotate: 40, hideOverlap: true };
  function monChart(divId, main) {
    const el = document.getElementById(divId);
    if (!el) return null;
    const c = echarts.init(el); charts.push(c);
    return c;
  }
  /* port 版 mState：DAMA 段实际引用的字段。range 取值与 V2 顶栏窗口一致（"5"/"15"/"30"/"60"），
     由 __v2RenderDamaFull 写入；V2 无任务窗口模式，task 恒 null。 */
  let mState = { range: "15", task: null, damaCharts: [] };
  const _PORT_RANGE_CN = { "5": "5 分钟", "15": "15 分钟", "30": "30 分钟", "60": "60 分钟" };
  const _portRangeLabel = v => _PORT_RANGE_CN[String(v)] || String(v || "—");
  /* V1 modal 结构（与 index.html 同构）；params 段两处备份对比弹窗使用 */
  function _portModalHtml() {
    return `<div id="modal-mask" class="hidden"><div id="modal"><div class="modal-head"><span id="modal-title"></span><button id="modal-close">✕</button></div><pre id="modal-body"></pre></div></div>`;
  }
  function _portBindModal() {
    const el = document.getElementById("modal-close");
    if (!el || el.__portBound) return;
    el.__portBound = true;
    el.onclick = () => $("#modal-mask").classList.add("hidden");
    $("#modal-mask").onclick = e => { if (e.target.id === "modal-mask") $("#modal-mask").classList.add("hidden"); };
  }
  window.addEventListener("resize", () => { charts.forEach(c => { try { c.resize(); } catch (e) {} }); });

  /* DAMA 面板窗口选择（V1 工具栏档位能力保留）：
     V1 的 DAMA 板块跟随 V1 monitor 工具栏（含 6h/24h/自定义）；V2.1 顶部全局窗口仅 5-60 分钟，
     空闲链路下小窗口会如实空态——面板内补一个独立窗口选择（默认跟随顶部，可选至 24h）。
     全部档位调用同一后端接口，数据均为真实探针采样，不生成模拟数据。 */
  const _PORT_RANGE_OPTS = [["5", "最近 5 分钟"], ["15", "最近 15 分钟"], ["30", "最近 30 分钟"], ["60", "最近 1 小时"], ["360", "最近 6 小时"], ["1440", "最近 24 小时"]];
  let _damaPanelRange = null;   // null=跟随顶部全局窗口；"5"/"15"/...=面板独立窗口
  let _lastTopRange = "15";     // 最近一次 v2.js 传入的顶部窗口
  let _damaLoadedKey = null;    // 最近已加载的生效窗口（同窗口不重建）
  let _damaRenderSeq = 0;       // 并发渲染防护：仅最新一次 renderDamaBody 可写 DOM
  const _portEffectiveRange = () => _damaPanelRange || _lastTopRange;
  function _portTopbarHtml(F, st, stKeys) {
    F = F || {}; st = st || {};
    // fix 2026-11-09 TerminalLifecycle：事件过滤下拉动态化（dama 页实体集合由面板数据推导）
    const sts = (stKeys && stKeys.length ? stKeys : ["st1", "st2"]);
    const entOpts = sts.map(k => `<option value="ST-${k.slice(2)}"${_damaFilter.ent === `ST-${k.slice(2)}` ? " selected" : ""}>ST-${k.slice(2)}</option>`).join("");
    return `
  <div class="dama-topbar">
    <select class="in-sel" id="dama-ent-sel" style="width:auto;min-width:96px" onchange="_damaFilter.ent=this.value;damaEvRender()">
      <option value="all"${_damaFilter.ent === "all" ? " selected" : ""}>全部终端</option>${entOpts}
    </select>
    <select class="in-sel" id="dama-range-sel" style="width:auto;min-width:120px" onchange="window.__v2DamaSetRange(this.value)"
      title="DAMA 面板时间窗口：默认跟随顶部全局窗口；链路空闲或窗口过小时可切换更大窗口查看历史真实采样（不生成模拟数据）">
      ${_PORT_RANGE_OPTS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}
    </select>
    <span class="chip">时间范围 ${esc(_portRangeLabel(mState.range))}</span>
    <span class="chip">帧长 ${F.frame_ms != null ? F.frame_ms + " ms" : "未采集"}</span>
    <span class="chip">更新 ${esc(st.last_ts || "—")}</span>
  </div>`;
  }
  function _portSyncRangeSel() {
    const el = document.getElementById("dama-range-sel");
    if (el) el.value = String(mState.range);
  }

  /* ===================== 以下为 app.js 原样提取（勿改业务逻辑） ===================== */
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
const P_PROBE_ENT = { gw: "gw6" };   // gw→gw6；ST 键恒等（动态实体直接用键，|| sel 兜底已覆盖）
// fix 2026-11-09 TerminalLifecycle：动态 ST 键集（信道页实体列表实时构建）
function _pcStKeys() {
  try {
    const ents = (pcState.inv && pcState.inv.entities) || {};
    return Object.keys(ents).filter(d => ents[d] && ents[d].kind === "st").sort();
  } catch (e) { return ["st1", "st2"]; }
}
// 附加终端配色环（ST-1/ST-2 历史面板保留原色；st3+ 循环取色）
const _EXTRA_ST_COLORS = ["#0891B2", "#C026D3", "#65A30D", "#EA580C", "#7C3AED", "#DB2777", "#0D9488"];
function _extraStColor(i) { return _EXTRA_ST_COLORS[i % _EXTRA_ST_COLORS.length]; }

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

/* viewParams（V1 页面入口）已由下方对外接口 __v2RenderParams 取代：
   V1 版写 main.innerHTML + document.title，port 版由 v2.js 先建 #pc-body 容器再注入，逻辑等价（含默认展开增强）。 */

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
  const stAll = _pcStKeys();
  if (sel === "gw") { stAll.forEach(k => want.add(k)); }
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
    const g = pcState.probes["gw6"];
    const stAll = _pcStKeys();
    const fxv = v => v == null ? "—" : Number(v).toFixed(2);
    let fwdCn, retCn;
    if (kind === "gw") {
      fwdCn = stAll.map(k => {
        const s = pcState.probes[k];
        return `ST-${k.slice(2)} ${s && s.total_cn_db != null ? fxv(s.total_cn_db) : "—"}`;
      }).join(" / ") + " dB";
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
// ======================================================================
let _damaFilter = { ent: "all", cls: "all", tp: "all", win: "all" };
function _damaUrl() {
  if (mState.range === "task") return `/api/monitor/dama?task=${encodeURIComponent(mState.task || "")}`;
  return `/api/monitor/dama?range=${encodeURIComponent(mState.range)}`;
}
async function renderDamaBody() {
  const _seq = ++_damaRenderSeq;   // port 防护：并发渲染仅最新一次可写 DOM（旧响应作废）
  const body = document.getElementById("mon-dama-body");
  if (!body) return;
  body.innerHTML = `<div class="xsmall muted" style="padding:18px">加载中…（真实探针数据：申请 → 调度 → 分配 → 实发 → GW 接收）</div>`;
  let d, carrier = null;
  try {
    // 载波配置（返向带宽/滚降/终端分组）与 DAMA 数据并行取：用于图七符号预算推算；
    // 载波接口失败不阻塞面板（相关字段显示未采集，不以推测值冒充）
    [d, carrier] = await Promise.all([getJSON(_damaUrl()), getJSON("/api/params/carrier").catch(() => null)]);
  }
  catch (e) { if (_seq !== _damaRenderSeq) return; body.innerHTML = `${_portTopbarHtml(null, null)}<span class="trend-bad">加载失败：${esc(e.message)}</span>`; _portSyncRangeSel(); return; }
  if (_seq !== _damaRenderSeq) return;   // 已有更新一次渲染，本次结果作废
  if (!d.available) {
    // port：空态也渲染工具栏（含窗口选择——链路空闲/窗口过小时可直接切大窗口看历史真实采样）
    body.innerHTML = `${_portTopbarHtml(d.formulas, d.status)}<div class="note">暂无数据：${esc(d.reason || "窗口内无任何有效样本")}。不生成模拟数据；若链路空闲或窗口过小，可在上方选择更大时间窗口（历史真实采样）。</div>`;
    _portSyncRangeSel(); return;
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
  // fix 2026-11-09 TerminalLifecycle：动态终端集合（面板数据键推导；st1/st2 历史面板保留原序列，st3+ 追加）
  const stKeysAll = Object.keys(S).filter(k => k !== "gw").sort();
  const dynSts = stKeysAll.filter(k => !/^st[12]$/.test(k));
  // ---- 七面板图表（复用已验证探针；统一配色/图例/工具提示/1秒桶时间轴；不同量纲分轴；缺序列显示暂无数据）----
  const F = d.formulas || {};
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
  // 面板 1 · 终端申请 → 网关受理（Kbps 单轴；逐终端分开；st3+ 动态追加，合计恒在）
  const p1 = () => mkChart("c-dama-p1", [
    mkLine("ST-1 终端申请(Kbps)", al(st1.rbdc_requested_state), CLR.apply),
    ...(st2.rbdc_requested_state ? [mkLine("ST-2 终端申请(Kbps)", al(st2.rbdc_requested_state), "#9333EA")] : []),
    ...(gw.st1_rbdc_req ? [mkLine("GW 受理·ST-1(Kbps)", al(gw.st1_rbdc_req), "#F59E0B", { lineStyle: { color: "#F59E0B", type: "dashed" } })] : []),
    ...(gw.st2_rbdc_req ? [mkLine("GW 受理·ST-2(Kbps)", al(gw.st2_rbdc_req), "#FBBF24", { lineStyle: { color: "#FBBF24", type: "dashed" } })] : []),
    ...dynSts.flatMap((k, i) => {
      const sk = S[k] || {}, c = _extraStColor(i);
      return [
        ...(sk.rbdc_requested_state ? [mkLine(`ST-${k.slice(2)} 终端申请(Kbps)`, al(sk.rbdc_requested_state), c)] : []),
        ...(gw[`${k}_rbdc_req`] ? [mkLine(`GW 受理·ST-${k.slice(2)}(Kbps)`, al(gw[`${k}_rbdc_req`]), c, { lineStyle: { color: c, type: "dashed" } })] : []),
      ];
    }),
    mkLine(`GW 受理·${stKeysAll.length} 终端合计(Kbps)`, al(gw.rbdc_requested), CLR.accept, { lineStyle: { color: CLR.accept, type: "dashed" } }),
  ].filter(s => s.data), [{ type: "value", scale: true, name: "Kbps" }]);
  // 面板 2 · 网关资源分配（Kbps 单轴；逐终端 CRA/RBDC 分开 + GW 全终端合计总览；st3+ 动态追加）
  const p2 = () => {
    const sumAll = seqs => {
      const arrs = seqs.filter(Boolean);
      if (!arrs.length) return null;
      return axis.map((_, i) => {
        const vs = arrs.map(a => a[i]);
        if (vs.every(v => v == null)) return null;
        return vs.reduce((a, v) => a + (v || 0), 0);
      });
    };
    const sum2 = (s1, s2) => {
      const a = s1 || [], b = s2 || [];
      return (a.length || b.length) ? axis.map((_, i) => (a[i] == null && b[i] == null) ? null : ((a[i] || 0) + (b[i] || 0))) : null;
    };
    const t1 = sum2(al(gw.st1_cra_alloc), al(gw.st1_rbdc_alloc));
    const t2 = sum2(al(gw.st2_cra_alloc), al(gw.st2_rbdc_alloc));
    const tg = sum2(al(gw.cra_allocated), al(gw.rbdc_allocated));
    mkChart("c-dama-p2", [
      mkLine("ST-1 CRA 固定分配(Kbps)", al(gw.st1_cra_alloc), CLR.cra, { step: "middle" }),
      mkLine("ST-1 RBDC 实际分配(Kbps)", al(gw.st1_rbdc_alloc), CLR.rbdc),
      mkLine("ST-1 总分配(Kbps)", t1, CLR.total, { lineStyle: { color: CLR.total, type: "dashed", width: 2 } }),
      ...(gw.st2_cra_alloc ? [mkLine("ST-2 CRA 固定分配(Kbps)", al(gw.st2_cra_alloc), "#A855F7", { step: "middle" })] : []),
      ...(gw.st2_rbdc_alloc ? [mkLine("ST-2 RBDC 实际分配(Kbps)", al(gw.st2_rbdc_alloc), "#D946EF")] : []),
      ...(gw.st2_cra_alloc || gw.st2_rbdc_alloc ? [mkLine("ST-2 总分配(Kbps)", t2, "#7E22CE", { lineStyle: { color: "#7E22CE", type: "dashed" } })] : []),
      ...dynSts.flatMap((k, i) => {
        const c1 = _extraStColor(i), c2 = _extraStColor(i + 3);
        const cr = al(gw[`${k}_cra_alloc`]), rb = al(gw[`${k}_rbdc_alloc`]);
        const tt = sumAll([cr, rb]);
        return [
          ...(cr ? [mkLine(`ST-${k.slice(2)} CRA 固定分配(Kbps)`, cr, c1, { step: "middle" })] : []),
          ...(rb ? [mkLine(`ST-${k.slice(2)} RBDC 实际分配(Kbps)`, rb, c2)] : []),
          ...(tt ? [mkLine(`ST-${k.slice(2)} 总分配(Kbps)`, tt, c1, { lineStyle: { color: c1, type: "dashed" } })] : []),
        ];
      }),
      mkLine(`GW 总分配·${stKeysAll.length} 终端合计(Kbps)`, tg, "#334155", { lineStyle: { color: "#334155", type: "dotted" } }),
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
  const obsRows = [st1obs && obsRow("ST-1", st1obs, st1Cfg.group), st2obs && obsRow("ST-2", st2obs, st2Cfg.group)]
    .filter(Boolean).join("");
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
  ${_portTopbarHtml(F, st, stKeysAll)}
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
    ${(F.sts || {}).hasOwnProperty && Object.keys(F.sts || {}).map((k, i) => chainRow(`ST-${k.slice(2)}`, (F.sts || {})[k], _extraStColor(i))).join("")}
    <div class="dama-note">各终端分配速率按帧长换算为单帧容量，再反算获配速率；两级取整会产生微小差异。峰值秒取有发送活动且分配稳定的秒（建链/爬坡瞬间的单秒尖峰不入选，保证终端侧 TTP 已到达）。GW 总分配（两终端合计）＝Σ各终端总分配（见面板 2 曲线），不与单终端获配直接对照。</div>
    <details class="dama-detail"><summary>详细说明</summary>
      <div>关系类型：${relTxt("conv")}。逐终端链：总分配＝GW 逐终端探针 st{N}_allocation.cra_allocation＋rbdc_allocation 之和（SAMPLE_MAX→1 秒桶最大，2026-10-23 起 init 期预注册保证列头在场）；帧长 ${fms} ms 取自拓扑实测；单帧计划容量与获配速率经两级向上取整（DamaCtrlRcs2Legacy converter），获配可略高于总分配（属换算关系，非相等）；实测＝ST allocation.total（TTP 反算）。TTP 实测单帧容量：ST-1 ${F.st1 && F.st1.ttp_per_frame_meas_kbit != null ? n2(F.st1.ttp_per_frame_meas_kbit) + " kbit/帧" : "未采集"}${F.st2 ? "；ST-2 " + (F.st2.ttp_per_frame_meas_kbit != null ? n2(F.st2.ttp_per_frame_meas_kbit) + " kbit/帧" : "未采集") : ""}。按秒计划速率（完整秒桶）：ST-1 ${F.st1 && F.st1.ttp_mean_rate_meas_kbps != null ? n0(F.st1.ttp_mean_rate_meas_kbps) + " Kbps" : "未采集"}${F.st2 ? "；ST-2 " + (F.st2.ttp_mean_rate_meas_kbps != null ? n0(F.st2.ttp_mean_rate_meas_kbps) + " Kbps" : "未采集") : ""}。终端侧到达比 GW 分配峰值秒可能晚约 1 秒（星地链路时延），故峰值秒要求与下一秒分配变化 ≤5%（稳定秒）后才作对照。</div>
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
        <div>关系类型：${relTxt("approx")}（近似等式，1 秒桶求和含采样窗错位残差，如实展示不强行闭合）。积压＝queue_size.capacity.be（kbit，周期末）；新增＝before_sched.be（1 秒桶求和）；出队＝after_sched.total；丢弃＝queue_loss.capacity.be（原始值为比特，÷1000 折算 kbit，2026-10-22 定标登记），丢弃发生在入队判定处、不入等式避免双重计量。本图 ST-1/ST-2 各为自身 BE 队列口径（图例分终端标注；ST-2 为 SALOHA 时仅 ST-1）。</div>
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
  _portSyncRangeSel();   // port：窗口选择同步显示当前生效窗口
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


  /* ===================== 以下为 app.js testing 段原样提取（1016-1490，勿改业务逻辑） ===================== */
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

/* viewTesting（V1 页面入口）已由对外接口 __v2RenderTesting 取代（见 footer）：
   V1 版写 main.innerHTML + document.title + 页内 h2 标题；port 版由 v2.js 先建 #tb-wrap
   容器再注入，页面标题由 V2.1 页头承担，步骤条/任务卡/配置卡/执行区结构与流程原样。 */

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
  /* P3-U5：离线实体以下拉灰项展示（不可选）——部署/停止后用户能"看见"实体还在册只是未运行，
     而不是误以为终端丢失；running 实体照常可选 */
  const all = _State.entities || [];
  const runOpt = all.filter(e => e.running)
    .map(e => `<option value="${esc(e.netns)}" ${e.netns === cur ? "selected" : ""}>${esc(e.display)}（${esc(e.netns)}${e.ip ? " · " + esc(e.ip) : " · 无IP"}）</option>`).join("");
  const offOpt = all.filter(e => !e.running)
    .map(e => `<option value="" disabled>⟳ ${esc(e.display)} 未运行（启动后可选）</option>`).join("");
  return runOpt + (offOpt ? `</optgroup>${offOpt}` : "");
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
    const m = document.getElementById("tb-wrap") || document.getElementById("port-scope");   // port 适配：通知条挂在 port 容器顶部
    if (m) m.insertBefore(box, m.firstChild);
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

let _entSyncAt = 0;   // P3-U5：实体状态同步节流（首次 ~900ms 后即同步，其后 ≥5s 一次）
let _entSyncBusy = false;
let _entPageTimer = null;   // P3-U5：testing 页级 5s 兜底定时器（__v2RenderTesting 进页注册、离开页面清理）
async function syncEntityStates() {
  /* P3-U5（2026-11-30）：实体运行态实时同步——原实现仅进页时 loadTestEntities 一次，
     部署/启停后下拉与终端 chips 停留在旧名单（实测：联合部署停掉 ST-3/ST-4 后按钮依旧可点，
     或重启后新终端不出现）。此处按节流拉取 /api/test/entities 并合并 running/netns_ok/ip：
     实体集合或运行态变化 → 静默更新 _State.entities 并重渲染配置区（保留用户已选参数：
     _State 保留下拉/chips 选择值，renderConfig 以 _State 为准重建）；正在执行确认弹窗期间不重渲。 */
  if (_entSyncBusy) return;
  if (Date.now() - _entSyncAt < 5000) return;
  _entSyncBusy = true;
  _entSyncAt = Date.now();   /* P3-U5 修正：节流计时在同步「开始」时置位（原在 finally 完成后置位，
     与 5s 定时器同周期混叠 → 实际同步周期退化为 ~10s，生产验收 12s 窗仅 +1 次暴露） */
  try {
    const d = await getJSON("/api/test/entities");
    const fresh = d.entities || [];
    const old = _State.entities || [];
    const sigOld = old.map((e) => `${e.netns}:${e.running ? 1 : 0}:${e.ip || ""}`).join("|");
    const sigNew = fresh.map((e) => `${e.netns}:${e.running ? 1 : 0}:${e.ip || ""}`).join("|");
    if (sigNew !== sigOld && fresh.length) {
      _State.entities = fresh;
      // 用户当前选择若因实体离线失效 → 清空该选择（保持表单一贯语义）
      const okNs = new Set(fresh.filter((e) => e.running).map((e) => e.netns));
      if (_State.src && !okNs.has(_State.src)) _State.src = null;
      if (_State.dst && !okNs.has(_State.dst)) _State.dst = null;
      _State.msts = _State.msts.filter((n) => okNs.has(n));
      if (_State.task === "multi" && !_State.msts.length) _State.msts = [ ...(okNs.has("st1") ? ["st1"] : (fresh.filter((e) => e.kind === "st" && e.running)[0] ? [fresh.filter((e) => e.kind === "st" && e.running)[0].netns] : [])) ];
      if (!_State.pendingSig) renderConfig();
    }
  } catch (e) { /* 拉取失败保持旧态 */ }
  finally { _entSyncBusy = false; }
}

async function pollTasks() {
  syncEntityStates();   // P3-U5：任务轮询顺带同步实体运行态（节流内部控制）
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
  /* ===================== 对外接口与全局挂载（v2.js 调用；HTML onclick 字符串引用的函数须挂 window） ===================== */
  /* channels 页（/#/channels）：V1 参数配置整页迁入，无折叠同屏呈现四组；打开即默认展开 01 组第一个实体 */
  window.__v2RenderParams = async function () {
    const root = document.getElementById("pc-body");
    if (!root) return;
    root.innerHTML = `<div class="loading">正在读取实体配置…</div>`;
    try {
      pcState.inv = await getJSON("/api/params/inventory");
      pcState.topo = await getJSON("/api/params/topology");
      pcState.carrierInv = await getJSON("/api/params/carrier");
      pcState.nettopoInv = await getJSON("/api/params/nettopo");
    } catch (e) {
      root.innerHTML = `<div class="note">配置读取失败：${esc(e.message)}（本页数据全部来自实测配置文件读取，不用模拟数据）</div>`;
      return;
    }
    if (pcState.chEnt && !(pcState.chEnt in pcState.inv.entities)) pcState.chEnt = null;
    if (pcState.raEnt && !(pcState.raEnt in pcState.inv.entities)) pcState.raEnt = null;
    /* modal 结构随页注入（V1 靠 index.html 静态结构，V2 无；两处备份对比弹窗使用） */
    const scope = document.getElementById("port-scope");
    if (scope && !document.getElementById("modal-mask")) { scope.insertAdjacentHTML("beforeend", _portModalHtml()); _portBindModal(); }
    pcRender();
    /* 「打开就是」：首次进入默认展开 01 信道环境组第一个实体并加载实测 C/N；
       pcState 页面级持久——用户手动收起后不再强制展开 */
    if (!pcState.chEnt && !pcState.raEnt && !pcState.accEnt) {
      const first = Object.keys(pcState.inv.entities)[0];
      if (first) { pcState.chEnt = first; pcRender(); }
    }
    if (pcState.chEnt) pcLoadProbes();
    pcLoadBackups();
  };
  /* monitor 页（/#/monitor）：DAMA 资源调度情况——无折叠，打开即渲染；
     生效窗口=面板独立窗口（若有）否则顶部全局窗口；同生效窗口轮询不重建（V1 语义），
     窗口变化/点刷新时容器已重建自然重载；_damaRenderSeq 防旧响应覆盖新窗口渲染 */
  window.__v2DamaSetRange = function (v) {
    _damaPanelRange = v ? String(v) : null;
    _damaLoadedKey = null;   // 强制重渲
    window.__v2RenderDamaFull(_lastTopRange);
  };
  window.__v2RenderDamaFull = function (range) {
    const box = document.getElementById("mon-dama-full");
    if (!box) return;
    if (range != null) _lastTopRange = String(range);
    const eff = _portEffectiveRange();
    if (eff === _damaLoadedKey && document.getElementById("mon-dama-body")) return;
    _damaLoadedKey = eff;
    mState.range = eff;
    box.innerHTML = `<div id="mon-dama-body"></div>`;
    renderDamaBody();
  };
  /* 页面切换时由 v2.js navigate() 调用：释放 port 图表实例并复位加载指纹
     （_damaPanelRange 保留——与 V1 mState.range 跨刷新持久语义一致） */
  window.__v2PortDispose = function () {
    if (_entPageTimer) { clearInterval(_entPageTimer); _entPageTimer = null; }   // P3-U5：页面级兜底定时器清理
    charts.forEach(c => { try { c.dispose(); } catch (e) {} });
    charts = [];
    mState.damaCharts = [];
    _damaLoadedKey = null;
    _damaRenderSeq++;
  };

  /* testing 页（/#/testing）：V1 业务测试工作台整页迁入（步骤条 + 五任务卡 + 配置流 + 执行任务卡 + 并发组汇总）；
     v2.js 保留运行控制卡，发起区替换为本工作台 */
  window.__v2RenderTesting = async function () {
    const root = document.getElementById("tb-wrap");
    if (!root) return;
    root.innerHTML = `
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
    /* P3-U5：进页即重置同步节流并拉一轮（实体集合进页最新）；随后由 5s 兜底定时器维持
       （有任务运行时 pollTasks 900ms 亦携带同步）；离开页面 __v2PortDispose 清理 */
    _entSyncAt = 0;
    syncEntityStates();
    if (_entPageTimer) { clearInterval(_entPageTimer); _entPageTimer = null; }
    _entPageTimer = setInterval(() => {
      const box = document.getElementById("tb-wrap");
      if (box && box.isConnected) syncEntityStates();
      else { clearInterval(_entPageTimer); _entPageTimer = null; }   // 页面已离开：自清理
    }, 5000);
    // 恢复运行中的任务卡（切页返回/刷新后任务轮询接续）
    Object.entries(_State.tasks).forEach(([tid, t]) => { if (t.open) addTaskCard(tid, t.dir); else delete _State.tasks[tid]; });
    if (Object.values(_State.tasks).some(t => t.open)) _startPoll();
  };

  /* —— testing 段 window 挂载（V1 靠顶层声明全局可见，onclick/onchange 字符串按全局名解析） —— */
  window.setTask = setTask; window.setProto = setProto;
  window.setUdpSize = setUdpSize; window.setTcpSize = setTcpSize;
  window.testSelChange = testSelChange; window.swapTestDir = swapTestDir;
  window.setDirMode = setDirMode; window.setDur = setDur;
  window.setMTopo = setMTopo; window.toggleMSt = toggleMSt;
  window.startTest = startTest; window.cancelLaunch = cancelLaunch;
  window.stopTest = stopTest; window.showNote = showNote;
  window.renderConfig = renderConfig; window._State = _State;

  /* —— window 挂载（与 V1 app.js 4810-4822 对应 + 补齐 V1 靠全局作用域可见的函数） —— */
  window.pcToggleEntity = pcToggleEntity; window.pcSetType = pcSetType; window.pcSetDraft = pcSetDraft; window.pcDiscard = pcDiscard;
  window.pcToggleAcc = pcToggleAcc; window.pcSetAccMode = pcSetAccMode; window.pcAccRowSwitch = pcAccRowSwitch;
  window.pcSetAccAssign = pcSetAccAssign; window.pcNettopoToggle = pcNettopoToggle; window.ntSetDraft = ntSetDraft;
  window.pcApply = pcApply; window.pcConfirmWrite = pcConfirmWrite; window.pcSetRaEnum = pcSetRaEnum;
  window.pcBackupDiff = pcBackupDiff; window.pcRestoreBackup = pcRestoreBackup; window.pcState = pcState; window.pState = pcState;
  window.pcLoadBackupsOf = pcLoadBackupsOf;
  window.pcCarrierOpenLink = pcCarrierOpenLink; window.pcCarrierBackToEntry = pcCarrierBackToEntry;
  window.pcCarrierToggleSel = pcCarrierToggleSel; window.caSetDraft = caSetDraft;
  window.pcCarrierWfToggle = pcCarrierWfToggle; window.pcCarrierWfAll = pcCarrierWfAll;
  window.pcLoadCarrierBackups = pcLoadCarrierBackups;
  window.pcCarrierBackupDiff = pcCarrierBackupDiff; window.pcCarrierRestore = pcCarrierRestore;
  window.renderDamaBody = renderDamaBody; window.damaEvRender = damaEvRender;
  window._damaFilter = _damaFilter; window.mState = mState;
})();
