/* v2-video.js — P4-V1 视频链路传输对比页（独立新增模块，零侵入现有页面逻辑）
 *
 * 功能：上传/选择本地 mp4 → ST-1 经卫星链路发往 ST-2/GW-6 → 同屏左右对比
 *   左=「ST-1 原始发出」（本地预览帧），右=「ST-2 卫星实收」（对端容错解码实收帧）。
 *
 * 并发红线（与 backend/video.py 对应）：
 *   - 帧拉取为短请求 GET /api/v2/video/frame?side=tx|rx，后端毫秒级返回；
 *     前端单飞守卫 15fps：严格顺序 await（上帧未返回不发下帧），永不并发堆积；
 *   - 无 MJPEG 长连接，绝不长期占用 BoundedThreadingHTTPServer 工作线程；
 *   - 离开页面 / 停止传输立即中止拉取（AbortController）并清理定时器与 blob URL；
 *   - 标签页不可见时暂停拉取（防旧标签页常驻占用）。
 */
(function () {
  "use strict";
  /* 本模块完全自包含（与 v2-port.js 同样的 IIFE 隔离约定）：v2.js 的 $/esc/api 等
     均为模块内私有，不可跨文件引用——此处按同语义本地实现。 */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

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
  const postJSON = async (path, body) => api(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
  });
  function toast(msg, isErr) {
    const el = $("#v2-toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "v2-toast show" + (isErr ? " err" : "");
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = "v2-toast"; }, 3600);
  }
  function pageHead(title, desc, meta) {
    return `<div class="v2-page-head">
      <div><div class="v2-page-title">${esc(title)}</div><div class="v2-page-desc">${desc}</div></div>
      <div class="v2-page-meta">${meta || ""}</div>
    </div>`;
  }

  let _alive = false;                       // 页面激活（navigate 切走后置 false）
  let _statusTimer = null;                  // 1s 状态轮询
  let _sumTimer = null;                     // 5s 链路摘要轮询
  let _frameOn = { tx: false, rx: false };  // 帧循环开关
  let _blobUrl = { tx: null, rx: null };    // 帧图 blob URL（每帧换发，旧帧 revoke 防泄漏）
  let _lib = null;                          // library 缓存（视频列表/链路/码率/实体态）
  let _uploading = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const el = (id) => document.getElementById(id);

  /* ---------------- 帧拉取（单飞守卫 15fps） ---------------- */
  async function _frameLoop(side) {
    while (_frameOn[side] && _alive) {
      if (document.hidden) { await sleep(500); continue; }   // 不可见标签页暂停拉取
      const t0 = performance.now();
      try {
        const r = await fetch(`/api/v2/video/frame?side=${side}`, { cache: "no-store" });
        if (r.status === 200 && _frameOn[side]) {
          const b = await r.blob();
          if (_blobUrl[side]) URL.revokeObjectURL(_blobUrl[side]);
          _blobUrl[side] = URL.createObjectURL(b);
          const img = el(`vid-${side}-img`);
          if (img) { img.src = _blobUrl[side]; }
          _empty(side, false);
        }
        /* 204=会话运行中尚无帧（保持占位）；404=无帧（已停止/无会话） */
      } catch (e) { /* 中止/瞬断：静默，下轮重试 */ }
      const dt = performance.now() - t0;
      await sleep(Math.max(20, 66 - dt));    // 15fps 上限（66ms 周期）
    }
  }

  function _startFrames() {
    ["tx", "rx"].forEach((s) => {
      if (!_frameOn[s]) { _frameOn[s] = true; _frameLoop(s); }
    });
  }

  function _stopFrames(keepFrame) {
    _frameOn.tx = _frameOn.rx = false;
    if (!keepFrame) {
      ["tx", "rx"].forEach((s) => {
        if (_blobUrl[s]) { URL.revokeObjectURL(_blobUrl[s]); _blobUrl[s] = null; }
      });
    }
  }

  function _empty(side, show, text) {
    const ov = el(`vid-${side}-empty`);
    if (!ov) return;
    ov.style.display = show ? "flex" : "none";
    if (show && text) ov.textContent = text;
  }

  /* ---------------- 状态与摘要 ---------------- */
  async function _pollStatus() {
    if (!_alive) return;
    if (!_lib) { _loadLib(true); }   /* 自愈：库未加载成功时轮询内重试（防首次瞬时失败致按钮永久禁用） */
    let d = null;
    try { d = await api("/api/v2/video/status"); } catch (e) { return; }
    if (!d || !_alive) return;
    const running = !!d.running;
    const badge = el("vid-badge");
    if (badge) {
      badge.textContent = running ? "● 传输中" : (d.last ? "已停止" : "未开始");
      badge.className = "chip vid-badge " + (running ? "ok" : "muted");
    }
    const startBtn = el("vid-start"), stopBtn = el("vid-stop");
    const gateOk = _gateOk();
    if (startBtn) {
      startBtn.disabled = running || !gateOk || !(el("vid-file") || {}).value;
      startBtn.title = !gateOk ? "链路两端实体未运行（先在仿真控制台预热并启动）"
        : (el("vid-file") || {}).value ? "" : "请先选择或上传视频";
    }
    if (stopBtn) stopBtn.disabled = !running;
    if (running) _startFrames();

    /* 面板指标 */
    const tx = d.tx || {}, rx = d.rx || {};
    const set = (id, v) => { const n = el(id); if (n) n.textContent = v; };
    set("vid-tx-fps", tx.fps ? `${tx.fps} fps` : "—");
    set("vid-tx-seq", tx.seq ? `帧 ${tx.seq}` : "—");
    set("vid-rx-fps", rx.fps ? `${rx.fps} fps` : "—");
    set("vid-rx-kbps", rx.kbps ? `${rx.kbps} kbps` : "—");
    set("vid-rx-seq", rx.seq ? `帧 ${rx.seq}` : "—");
    set("vid-rx-age", rx.last_frame_age_ms != null ? `帧龄 ${rx.last_frame_age_ms} ms` : "—");
    set("vid-tx-age", tx.last_frame_age_ms != null ? `帧龄 ${tx.last_frame_age_ms} ms` : "—");
    const alarm = el("vid-rx-alarm");
    if (alarm) {
      const on = running && (d.alarms && (d.alarms.rx_stall || d.alarms.rx_no_frame));
      alarm.style.display = on ? "" : "none";
      alarm.textContent = d.alarms && d.alarms.rx_no_frame ? "⚠ 尚未收到帧" : "⚠ 断帧告警";
    }
    if (running) {
      if (_SIDEBAR && d.session) {
        const s = d.session;
        const modeLabel = ((_lib.modes || []).find((m) => m.value === s.mode) || {}).label || s.mode;
        set("vid-sess-info", `${s.src_label || s.src} → ${s.dst_label || s.dst} · ${esc(modeLabel)} · 压缩比 ${_compressRatio(s.mode)} · ${s.loop ? "循环" : "单次"} · ${s.video}`);
      }
      if ((d.tx || {}).seq === 0 && (d.rx || {}).seq === 0) {
        _empty("tx", true, "等待发送端首帧…"); _empty("rx", true, "等待接收端首帧…");
      }
    } else {
      if (_SIDEBAR) set("vid-sess-info", d.last ? `最近会话：${(d.last.reason) || ""} · ${d.last.stopped_at ? new Date(d.last.stopped_at * 1000).toTimeString().slice(0, 8) : ""}` : "—");
      if (!_hasFrame("tx")) _empty("tx", true, "未开始传输");
      if (!_hasFrame("rx")) _empty("rx", true, "未开始传输");
    }
  }

  let _SIDEBAR = false;   // 是否已渲染（避免 set() 空查）

  function _hasFrame(side) {
    try { return (el(`vid-${side}-img`) || {}).src && _blobUrl[side]; } catch (e) { return false; }
  }

  async function _pollSummary() {
    if (!_alive) return;
    let d = null;
    try { d = await api("/api/v2/terminals?range=5"); } catch (e) { return; }
    const row = ((d || {}).terminals || []).find((t) => t.key === "st1");
    const box = el("vid-sum-body");
    if (!box) return;
    if (!row) { box.innerHTML = `<span class="text-muted">链路摘要：终端数据未采集（实体未运行或探针无数据）</span>`; return; }
    const sm = row.session_mode || {};
    const mode = sm.value === "multicarrier" ? "多载波" : sm.value === "single" ? "单载波" : "未知";
    const fresh = sm.freshness === "fresh" ? "" : "（数据过期）";
    const fm = row.forward_modcod || {};
    const q = row.cn_db != null ? `C/N ${row.cn_db} dB`
      : (fm.label ? `${fm.label}` : "未采集");
    const ttp = row.ttp_rate_kbps != null ? `${row.ttp_rate_kbps} kbps`
      : (row.ttp_kb != null ? `${row.ttp_kb} kbit` : "未采集");
    const sent = row.sent_kbps != null ? `${row.sent_kbps} kbps` : "未采集";
    box.innerHTML =
      `<span class="chip ${sm.value === "multicarrier" ? "ok" : ""}">运行模式 ${mode}${esc(fresh)}</span>` +
      `<span class="vid-sum-item">ST-1 实发 <b>${esc(sent)}</b></span>` +
      `<span class="vid-sum-item">TTP 获配 <b>${esc(ttp)}</b></span>` +
      `<span class="vid-sum-item">链路质量 <b>${esc(q)}</b></span>` +
      `<span class="vid-sum-note">演示提示：切换 S2 多载波或注入拥塞后，观察右侧实收画面的帧率/码率/断帧变化。</span>`;
  }

  /* 压缩比 = 原始未压缩码率 ÷ 压缩后码率；原始 640×360@15fps YUV420 ≈ 41472 kbps */
  const _RAW_KBPS = 41472;
  function _compressRatio(mode) {
    if (mode === "crf-lossless") return "≈28~138:1（浮动）";
    const m = String(mode || "").match(/-(300|500|800|1500)$/);
    if (!m) return "—";
    return `≈${Math.round(_RAW_KBPS / Number(m[1]))}:1`;
  }

  /* ---------------- 库与操作 ---------------- */
  function _gateOk() {
    if (!_lib) return false;
    const ents = {}; (_lib.entities || []).forEach((e) => { ents[e.netns] = e; });
    const src = (el("vid-src") || {}).value || "st1";
    const dst = (el("vid-dst") || {}).value || "st2";
    return src !== dst && (ents[src] || {}).running && (ents[dst] || {}).running;
  }
  function _entDisplay(netns) {
    const e = ((_lib || {}).entities || []).find((x) => x.netns === netns);
    return (e && (e.display || e.netns)) || netns;
  }

  async function _loadLib(keepSel) {
    let d = null;
    try { d = await api("/api/v2/video/library"); } catch (e) {
      const sel = el("vid-file"); if (sel) sel.innerHTML = `<option>加载失败</option>`;
      return;
    }
    _lib = d || {};
    const sel = el("vid-file");
    if (sel) {
      const prev = keepSel ? sel.value : "";
      const vids = _lib.videos || [];
      sel.innerHTML = vids.length
        ? vids.map((v) => `<option value="${esc(v.name)}">${esc(v.name)}（${(v.size / 1048576).toFixed(1)} MB）</option>`).join("")
        : `<option value="">（无视频，请上传 .mp4）</option>`;
      if (prev && vids.some((v) => v.name === prev)) sel.value = prev;
      else if (vids.length && !prev) sel.value = vids[0].name;
    }
    const ents = (_lib.entities || []).filter((e) => e.running)
      .sort((a, b) => a.netns.localeCompare(b.netns));
    const srcSel = el("vid-src"), dstSel = el("vid-dst");
    if (srcSel) {
      const prev = keepSel ? srcSel.value : "";
      srcSel.innerHTML = ents.map((e) =>
        `<option value="${esc(e.netns)}">${esc(e.display || e.netns)}</option>`).join("");
      if (prev && ents.some((e) => e.netns === prev)) srcSel.value = prev;
      else if (ents.length) srcSel.value = ents.find((e) => e.netns === "st1") ? "st1" : ents[0].netns;
    }
    if (dstSel) {
      const prev = keepSel ? dstSel.value : "";
      const src = (srcSel && srcSel.value) || "st1";
      const cands = ents.filter((e) => e.netns !== src);
      dstSel.innerHTML = cands.map((e) =>
        `<option value="${esc(e.netns)}">${esc(e.display || e.netns)}</option>`).join("")
        || `<option value="">（无可用接收端）</option>`;
      if (prev && cands.some((e) => e.netns === prev)) dstSel.value = prev;
      else if (cands.length) dstSel.value = (cands.find((e) => e.netns === "st2") || cands[0]).netns;
    }
    const modeSel = el("vid-mode");
    if (modeSel && !modeSel.options.length) {
      modeSel.innerHTML = (_lib.modes || []).map((m) =>
        `<option value="${esc(m.value)}"${m.value === "h264-800" ? " selected" : ""}>${esc(m.label)}</option>`).join("");
    }
    const hint = el("vid-gate-hint");
    if (hint) hint.style.display = _gateOk() ? "none" : "";
    if (d && d.session) {
      const sel2 = el("vid-file");
      if (sel2 && d.session.video) sel2.value = d.session.video;
      const s2 = el("vid-src"); if (s2 && d.session.src) s2.value = d.session.src;
      const d2 = el("vid-dst"); if (d2 && d.session.dst) d2.value = d.session.dst;
      const m2 = el("vid-mode"); if (m2 && d.session.mode) m2.value = d.session.mode;
      const lp = el("vid-loop"); if (lp) lp.checked = !!d.session.loop;
    }
  }

  async function _start() {
    const body = {
      video: (el("vid-file") || {}).value || "",
      src: (el("vid-src") || {}).value || "st1",
      dst: (el("vid-dst") || {}).value || "st2",
      mode: (el("vid-mode") || {}).value || "h264-800",
      loop: !!(el("vid-loop") || {}).checked,
    };
    if (!body.video) { toast("请先选择或上传视频", true); return; }
    let r = null;
    try { r = await postJSON("/api/v2/video/start", body); } catch (e) { r = { error: String(e) }; }
    if (r && r.status === "ok") {
      toast("传输已开始（真实卫星链路）");
      _loadLib(true); _pollStatus();
    } else {
      toast((r && (r.error || r.reason)) || "启动失败", true);
      if (r && r.hint) console.warn("[video]", r.hint);
    }
  }

  async function _stop() {
    let r = null;
    try { r = await postJSON("/api/v2/video/stop", {}); } catch (e) { r = { error: String(e) }; }
    _stopFrames(true);      // 保留最后一帧画面
    toast(r && r.status === "ok" ? "已停止并清理 FFmpeg 进程" : "停止指令未成功（详见状态）", !(r && r.status === "ok"));
    _loadLib(true); _pollStatus();
  }

  async function _upload(file) {
    if (!file) return;
    if (!/\.mp4$/i.test(file.name)) { toast("仅支持 .mp4 文件", true); return; }
    if (file.size > 100 * 1024 * 1024) { toast("文件超过 100MB 上限", true); return; }
    _uploading = true;
    const btn = el("vid-up-btn");
    if (btn) { btn.disabled = true; btn.textContent = "上传中…"; }
    try {
      const r = await fetch(`/api/v2/video/upload?name=${encodeURIComponent(file.name)}`,
        { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream" } });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.status === "ok") {
        toast(`已上传 ${d.name}（${(d.size / 1048576).toFixed(1)} MB）`);
        await _loadLib(false);
        const sel = el("vid-file"); if (sel) sel.value = d.name;
        _pollStatus();
      } else {
        toast(d.error || `上传失败（HTTP ${r.status}）`, true);
      }
    } catch (e) {
      toast("上传异常: " + e, true);
    } finally {
      _uploading = false;
      if (btn) { btn.disabled = false; btn.textContent = "上传 mp4"; }
    }
  }

  /* ---------------- 页面渲染 ---------------- */
  window.__v2RenderVideo = async function () {
    _alive = true;
    _SIDEBAR = true;
    $("#v2-main").innerHTML =
      pageHead("视频链路传输对比",
        "对比不同压缩策略（H.264 三档 / H.265 两档 / 视觉无损）经真实卫星链路的影响：本地视频叠加毫秒水印后编码为 MPEG-TS over UDP 发往对端，容错解码实收，左右同屏对比。链路速率由 DAMA 载波 MODCOD 控制（见 DAMA 页）；指标全部为实测：帧率=帧解析计数，实收码率=接收端字节增量，断帧告警=实收帧超时。",
        "帧拉取 15 fps 单飞 · 后端短请求毫秒级 · 停止即清理 FFmpeg")
      + `
      <section class="card vid-ops">
        <div class="vid-ops-bar">
          <label class="vid-lbl">视频源</label>
          <select class="in-sel vid-file-sel" id="vid-file"></select>
          <button class="v2-btn v2-btn-sm" id="vid-up-btn">上传 mp4</button>
          <input type="file" id="vid-up-input" accept=".mp4" hidden>
          <label class="vid-lbl">发送端</label>
          <select class="in-sel vid-src-sel" id="vid-src"></select>
          <label class="vid-lbl">接收端</label>
          <select class="in-sel vid-dst-sel" id="vid-dst"></select>
          <label class="vid-lbl">压缩策略</label>
          <select class="in-sel vid-mode-sel" id="vid-mode"></select>
          <span class="chip vid-compress-badge" id="vid-compress" title="压缩比 = 原始未压缩码率 ÷ 压缩后码率；原始 640×360@15fps ≈ 41472 kbps">压缩比 —</span>
          <span class="vid-linkrate-hint" title="链路容量由 DAMA 载波配置（MODCOD）决定，见「DAMA · MF-TDMA」页调整；本页只决定视频的压缩方法">链路速率由 DAMA/MODCOD 控制 ›</span>
          <label class="vid-loop"><input type="checkbox" id="vid-loop" checked>循环播放</label>
          <button class="v2-btn v2-btn-primary" id="vid-start">开始传输</button>
          <button class="v2-btn" id="vid-stop" disabled>停止</button>
          <span class="chip vid-badge muted" id="vid-badge">未开始</span>
        </div>
        <div class="vid-ops-sub" id="vid-sess-info">—</div>
        <div class="vid-ops-warn" id="vid-gate-hint" style="display:none">链路两端实体未运行：请先在仿真控制台执行一键预热并启动实体（本页不为演示启停实体）。</div>
      </section>
      <section class="vid-split">
        <div class="vid-panel">
          <div class="vid-panel-head">
            <span class="vid-panel-title">ST-1 原始发出</span>
            <span class="chip ok" id="vid-tx-fps">—</span>
            <span class="chip" id="vid-tx-seq">—</span>
            <span class="chip muted" id="vid-tx-age">—</span>
          </div>
          <div class="vid-frame">
            <img id="vid-tx-img" alt="ST-1 原始发出预览">
            <div class="vid-frame-empty" id="vid-tx-empty">未开始传输</div>
          </div>
          <div class="vid-panel-foot">本地预览帧（发送前叠加墙钟·毫秒·帧号水印；编码流与预览同源同水印）</div>
        </div>
        <div class="vid-panel">
          <div class="vid-panel-head">
            <span class="vid-panel-title" id="vid-rx-title">ST-2 卫星实收</span>
            <span class="chip ok" id="vid-rx-fps">—</span>
            <span class="chip" id="vid-rx-kbps">—</span>
            <span class="chip" id="vid-rx-seq">—</span>
            <span class="chip muted" id="vid-rx-age">—</span>
            <span class="chip bad vid-alarm" id="vid-rx-alarm" style="display:none">⚠ 断帧告警</span>
          </div>
          <div class="vid-frame">
            <img id="vid-rx-img" alt="对端卫星实收画面">
            <div class="vid-frame-empty" id="vid-rx-empty">未开始传输</div>
          </div>
          <div class="vid-panel-foot">对端 UDP 实收 · 容错解码（保留真实丢包花屏/卡顿）· 帧龄含卫星传播时延</div>
        </div>
      </section>
      <section class="card vid-sum">
        <div class="card-head"><div class="card-title"><span class="bar"></span>实时链路摘要</div>
          <span class="card-sub">演示时切换多载波/注入拥塞，右侧画面随之变化</span></div>
        <div class="card-body vid-sum-body" id="vid-sum-body"><div class="empty">加载中…</div></div>
      </section>`;

    el("vid-start").onclick = () => _start();
    el("vid-stop").onclick = () => _stop();
    el("vid-up-btn").onclick = () => el("vid-up-input").click();
    el("vid-up-input").onchange = (e) => _upload(e.target.files[0]);
    el("vid-file").onchange = () => _pollStatus();
    el("vid-mode").onchange = () => {
      const badge = el("vid-compress");
      if (badge) badge.textContent = `压缩比 ${_compressRatio((el("vid-mode") || {}).value)}`;
      _pollStatus();
    };
    const _onEntChange = () => {
      const hint = el("vid-gate-hint");
      if (hint) hint.style.display = _gateOk() ? "none" : "";
      const t = el("vid-rx-title");
      if (t) t.textContent = `${(_entDisplay((el("vid-dst") || {}).value) || "接收端")} 卫星实收`;
      _pollStatus();
    };
    el("vid-src").onchange = _onEntChange;
    el("vid-dst").onchange = _onEntChange;

    _onEntChange();            // 初始刷新门控提示（标题随 _loadLib 后刷新）
    await _loadLib(false);
    _onEntChange();            // 库就绪后刷新接收端标题（ST-2 卫星实收）
    { const b = el("vid-compress"); if (b) b.textContent = `压缩比 ${_compressRatio((el("vid-mode") || {}).value)}`; }
    await _pollStatus();
    _pollSummary();
    _statusTimer = setInterval(_pollStatus, 1000);
    _sumTimer = setInterval(_pollSummary, 5000);
  };

  window.__v2VideoDispose = function () {
    _alive = false;
    _SIDEBAR = false;
    _stopFrames(false);           // 中止帧拉取并释放 blob
    if (_statusTimer) { clearInterval(_statusTimer); _statusTimer = null; }
    if (_sumTimer) { clearInterval(_sumTimer); _sumTimer = null; }
  };

  /* 测试钩子（沙盒验收用；生产无副作用） */
  window.__v2VideoTestHooks = {
    gateOk: () => _gateOk(),
    state: () => ({ frameOn: { tx: _frameOn.tx, rx: _frameOn.rx }, alive: _alive }),
  };
})();
