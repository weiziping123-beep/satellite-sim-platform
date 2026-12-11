/* V2.2.2 全平台动态终端一致性专项回归（2026-11-14，docs/V2.2.2/01 §五）
 * 任务书阶段 3 十项验证 × 终端数 1/2/3（生产真实）/4+（受控 mock）：
 *   1 首页在线终端数量   2 首页返向接收聚合（含计入 X/Y 缺测呈现）
 *   3 首页 KPI 注脚      4 拓扑节点数量及状态（含注册表 IP/MAC 弹层）
 *   5 终端管理动态列表   6 运行监控四图（V2.2.1 成果不回归）
 *   7 运行诊断日志筛选（在册/已删除·历史/全部实体/指定）  8 DAMA 动态终端
 *   9 CSV 导出          10 删除终端后的历史数据（机制 + 受控 mock）
 * 生产数据与 mock 严格区分：三台验证零 mock 全真实；1/2/4 台与部分缺测、已删除终端为
 * 受控 mock（以生产响应为模板删改，不虚构接口语义之外的值）。
 * 运行：NODE_PATH=/home/zpwei/opensand/.temp/node_modules node tests/v2_platform_ui/test_v222_consistency_browser.js
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2.2-consistency", "screenshots");
fs.mkdirSync(OUT, { recursive: true });
const RES = [[1920, 1080], [1440, 900], [1366, 768], [1006, 755]];
const clone = (o) => JSON.parse(JSON.stringify(o));
let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}

async function openPage(page, hash, waitSel) {
  await page.goto(`${BASE}/v2#${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction((sel) => document.querySelector(sel), waitSel, { timeout: 30000 });
  await page.waitForTimeout(1500);
}
const stNum = (k) => { const m = /^st(\d+)$/.exec(String(k || "")); return m ? Number(m[1]) : 0; };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });

  const T = {};
  T.cs = JSON.parse(await (await page.request.get(`${BASE}/api/console/status`)).text());
  T.term = JSON.parse(await (await page.request.get(`${BASE}/api/v2/terminals?range=15`)).text());
  T.reg = JSON.parse(await (await page.request.get(`${BASE}/api/v2/terminal-registry`)).text());
  T.slots = JSON.parse(await (await page.request.get(`${BASE}/api/v2/slots`)).text());
  T.ch = JSON.parse(await (await page.request.get(`${BASE}/api/v2/channels?range=15`)).text());
  T.dama = JSON.parse(await (await page.request.get(`${BASE}/api/monitor/dama?range=15`)).text());
  T.ev = JSON.parse(await (await page.request.get(`${BASE}/api/v2/events?limit=40&minutes=15`)).text());
  T.gwdata = JSON.parse(await (await page.request.get(`${BASE}/api/monitor/data?scope=gw6&range=15&groups=fwd`)).text());
  const prodStCount = T.term.terminals.length;

  console.log("--- 生产真实三终端 ---");

  await openPage(page, "overview", "#ov-kpi4 .kpi-tile");
  const kpi4 = await page.evaluate(() => ({
    online: document.querySelector("#ov-kpi4 .kpi-tile .kpi-value").textContent,
    foot: document.querySelector("#ov-kpi4 .kpi-tile .kpi-foot").textContent,
    stOnline: document.querySelectorAll("#ov-kpi4 .kpi-tile")[1].querySelector(".kpi-value").textContent,
  }));
  check(/5\s*\/\s*5/.test(kpi4.online), `项1 网元在线 = 5/5 台（真实进程+netns）（实际: ${kpi4.online}）`);
  check(new RegExp(`3\\s*/\\s*${prodStCount}`).test(kpi4.stOnline), `项1 终端入网 = 3/${prodStCount} 台（真实注册表）`);
  check(kpi4.foot.includes("ST-3") && kpi4.foot.includes("ST-1") && kpi4.foot.includes("GW-6"), `项3 网元在线注脚动态含全部实体（实际: ${kpi4.foot}）`);
  const summ = await page.evaluate(() => document.getElementById("ov-topo-summ").textContent);
  check(summ.includes("C/N") && (summ.match(/\//g) || []).length >= 2, `项3 拓扑摘要 C/N 逐台 ${prodStCount} 值（实际: ${summ}）`);

  const retInfo = await page.evaluate(() => document.getElementById("ov-ret-info").textContent);
  check(/当前 .*kbps/.test(retInfo), `项2 返向接收聚合信息行（真实口径）（实际: ${retInfo}）`);
  check(!retInfo.includes("计入"), `项2 三台数据齐全无误标「计入」（3/3，真实零如实显示）（实际: ${retInfo}）`);
  const retSeries = await page.evaluate(() => {
    const inst = window.echarts ? window.echarts.getInstanceByDom(document.getElementById("ov-ret-chart")) : null;
    return inst ? inst.getOption().series[0].data.length : 0;
  });
  check(retSeries > 0, `项2 返向接收曲线有真实采样点（${retSeries} 点）`);
  await page.screenshot({ path: path.join(OUT, "prod-overview-1440x900.png"), fullPage: true });

  // 2026-11-23 拓扑页移除：断言改在总览内嵌画布上验证（同一 topoCanvasHTML/renderTopologyState）
  await openPage(page, "overview", ".topo-node.st");
  const topo = await page.evaluate(() => ({
    st: Array.from(document.querySelectorAll(".topo-node.st .node-name")).map((x) => x.textContent),
    acting: Array.from(document.querySelectorAll(".topo-node.st.acting .node-name")).map((x) => x.textContent),
    sat: !!document.querySelector('.topo-node[data-node="sat"]'),
    gw: !!document.querySelector('.topo-node[data-node="gw"]'),
    desc: document.querySelector("#v2-main").textContent.includes("卫星链路拓扑"),
  }));
  check(topo.st.length === prodStCount && topo.st.includes("ST-3"), `项4 拓扑终端节点 = ${prodStCount} 个（含 ST-3）`);
  check(topo.sat && topo.gw, "项4 SAT/GW 固定节点齐全");
  check(topo.acting.length === prodStCount, `项4 已入网终端节点高亮 = ${prodStCount} 个（真实状态）（实际: ${topo.acting.join(",")}）`);
  check(topo.desc, "项4 总览内嵌拓扑卡在场（独立拓扑页已移除）");
  await page.click('.topo-node[data-node="st3"]');
  await page.waitForTimeout(400);
  const nodeModal = await page.locator("#v2-modal-body").textContent();
  check(nodeModal.includes("192.168.100.4"), `项4 节点弹层含注册表 dev IP（与注册表一致）`);
  check(nodeModal.includes("00:00:00:00:00:04"), "项4 节点弹层 MAC 与注册表一致");
  check(nodeModal.includes("emu") && nodeModal.includes("tap"), "项4 节点弹层含 emu · tap IP");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await page.click('.topo-link-hit[data-link="gw-st3"]');
  await page.waitForTimeout(400);
  const linkModal = await page.locator("#v2-modal-body").textContent();
  check(linkModal.includes("dB") && !/C\/N[\s\S]*未采集/.test(linkModal), `项4 ST-3 链路弹层 C/N 真实值（foreward 修复）（实际: ${linkModal.replace(/\s+/g, " ").slice(0, 90)}）`);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: path.join(OUT, "prod-overview-topo-1440x900.png"), fullPage: true });

  await openPage(page, "terminals", "#term-table tbody tr");
  const termRows = await page.locator("#term-table tbody tr").count();
  check(termRows === prodStCount, `项5 终端管理清单 = ${prodStCount} 行（注册表驱动）`);

  await openPage(page, "monitor", "#mon-fwd-chart canvas");
  const monNames = await page.evaluate(() => {
    const out = [];
    for (const id of ["mon-fwd-chart", "mon-ret-chart", "mon-cn-chart", "mon-mod-chart"]) {
      const inst = window.echarts ? window.echarts.getInstanceByDom(document.getElementById(id)) : null;
      out.push(inst ? inst.getOption().series.map((s) => s.name).join(",") : "(none)");
    }
    return out;
  });
  check(monNames.every((n) => n.includes("ST-3")), "项6 监控四图均含 ST-3（V2.2.1 零回归）");

  await openPage(page, "dama", "#dama-ov-table tr.dama-row");
  const damaRows = await page.locator("#dama-ov-table tr.dama-row").count();
  check(damaRows === prodStCount, `项8 DAMA 简表 = ${prodStCount} 行（V2.2 零回归）`);

  await openPage(page, "monitor", "#mon-fwd-chart canvas");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#mon-export")]);
  const csv = fs.readFileSync(await dl.path(), "utf8");
  for (const s of ["fwd_st3_delivered_kbps", "ret_gw_rx_st3_kbps", "ret_st3_sent_kbps", "cn_st3_db", "modcod_st3_served", "modcod_st3_required", "fwd_gw_total_kbps"]) {
    check(csv.includes(s + ","), `项9 CSV 导出含 ${s}`);
  }

  await openPage(page, "diag", "#log-entity");
  const opts = await page.evaluate(() => Array.from(document.querySelectorAll("#log-entity option")).map((o) => o.value + "=" + o.textContent));
  check(opts.some((o) => o === "all=全部实体（逐实体前缀）"), `项7 下拉含「全部实体」（实际: ${opts.join(" | ")}）`);
  check(opts.includes("gw6=GW-6") && opts.includes("sat0=SAT-0"), "项7 固定基础设施实体 GW-6 / SAT-0");
  for (let i = 1; i <= prodStCount; i++) check(opts.includes(`st${i}=ST-${i}（在册）`), `项7 在册终端 ST-${i} 选项（注册表驱动）`);
  await page.selectOption("#log-entity", "st3");
  await page.click("#log-load");
  await page.waitForTimeout(1000);
  const st3Log = await page.locator("#log-box").textContent();
  check(st3Log.length > 30 && !st3Log.includes("失败"), `项7 ST-3 日志可读（改前 400 拒绝）（首行: ${st3Log.slice(0, 60).replace(/\n/g, " ")}）`);
  await page.selectOption("#log-entity", "all");
  await page.click("#log-load");
  await page.waitForTimeout(1200);
  const allLog = await page.locator("#log-box").textContent();
  check(allLog.includes("[GW-6]") && allLog.includes("[ST-3]"), "项7「全部实体」聚合含逐实体前缀（文件存在性发现）");
  await page.fill("#log-keyword", "Ethernet");
  await page.selectOption("#log-entity", "st1");
  await page.click("#log-load");
  await page.waitForTimeout(1000);
  const kwLog = await page.locator("#log-box").textContent();
  check(kwLog.includes("Ethernet") && !kwLog.includes("读取失败"), "项7 关键词过滤生效（参数名双兼容修复）");
  await page.fill("#log-keyword", "");
  await page.screenshot({ path: path.join(OUT, "prod-diag-1440x900.png"), fullPage: true });
  check(errors.length === 0, `生产段零 JS 错误（${errors.length}）`);

  console.log("--- 受控 mock 场景 ---");
  async function withMock(muts, fn, shot, label) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    const route = (pat, tpl, mut) => p.route(pat, async (r) => {
      const body = clone(tpl);
      try { if (mut) mut(body); }
      catch (e) {   // mock 构造失败（如模板缺实时数据）：请求层如实返 500，不让路由回调异常崩掉进程
        await r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: String(e && e.message ? e.message : e) }) });
        return;
      }
      await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    route("**/api/console/status", T.cs, muts.cs);
    route("**/api/v2/terminals*", T.term, muts.term);
    route("**/api/v2/terminal-registry", T.reg, muts.reg);
    route("**/api/v2/slots", T.slots, muts.slots);
    route("**/api/v2/channels*", T.ch, muts.ch);
    route("**/api/v2/events*", T.ev, muts.ev);
    route("**/api/monitor/dama*", T.dama, muts.dama);
    route("**/api/monitor/data*", T.gwdata, muts.gwdata);
    try { await fn(p, errs); }
    catch (e) { check(false, `${label || "mock 场景"} 执行失败：${e && e.message ? e.message : e}`); }
    finally {
      if (shot) await p.screenshot({ path: path.join(OUT, shot), fullPage: true });
      await p.close();
    }
  }

  function keepSts(keys) {
    const has = (k) => keys.indexOf(k) >= 0;
    const cloneSt = (src, n) => {
      const e = clone(src); e.conf_dir = `st${n}`; e.display = `ST-${n}`; e.id = String(n); e.netns = `st${n}`;
      e.pid = null; e.running = false; e.netns_ok = false; e.csv = null; e.can_start = false;
      return e;
    };
    return {
      cs: (b) => {
        const st3 = b.entities.find((e) => e.conf_dir === "st3");
        b.entities = b.entities.filter((e) => e.kind !== "st" || has(e.conf_dir));
        keys.forEach((k) => { if (stNum(k) > 3 && !b.entities.some((e) => e.conf_dir === k)) b.entities.push(cloneSt(st3, stNum(k))); });
      },
      term: (b) => {
        const st3 = clone(b.terminals.find((t) => t.key === "st3"));
        b.terminals = b.terminals.filter((t) => has(t.key));
        keys.filter((k) => stNum(k) > 3).forEach((k) => {
          const t = clone(st3); t.key = k; t.id = `ST-${stNum(k)}`; t.tal_id = stNum(k);
          b.terminals.push(t);
        });
      },
      reg: (b) => {
        const st3 = clone(b.active.find((r) => r.terminal_key === "st3"));
        b.active = b.active.filter((r) => has(r.terminal_key));
        keys.filter((k) => stNum(k) > 3).forEach((k) => {
          const r = clone(st3); r.terminal_key = k; r.display = `ST-${stNum(k)}`; r.tal_id = stNum(k);
          b.active.push(r);
        });
      },
      ch: (b) => {
        for (const dir of ["forward", "return"]) {
          const by = b[dir] && b[dir].cn_by_st; if (!by) continue;
          Object.keys(by).forEach((k) => { if (!has(k)) delete by[k]; });
          keys.filter((k) => stNum(k) > 3).forEach((k) => { by[k] = 7.2; });
        }
      },
      dama: (b) => {
        const gwT = clone(T.dama).series.gw;
        // 2026-11-23 健壮性修复（不放宽断言）：实体未运行时 /api/monitor/dama 窗口无样本、
        // series.gw 缺失，mock 模板不可构造。原行为：Object.keys(undefined) 崩溃、整个测试
        // 中断且四分辨率一并丢失。现按「环境缺实时数据」如实报错跳过该 mock 场景，标准不降。
        if (!gwT) throw new Error("mock 前置失败：/api/monitor/dama 模板无 series.gw（实体未运行，窗口无样本）");
        b.series.gw = {};
        keys.forEach((k) => Object.keys(gwT).forEach((g) => { if (g === k || g.startsWith(k + "_") || g.startsWith("rx_from_" + k)) b.series.gw[g] = gwT[g]; }));
        Object.keys(b.series).forEach((k) => { if (/^st\d+$/.test(k) && !has(k)) delete b.series[k]; });
        const st3s = clone(T.dama).series.st3;
        keys.filter((k) => stNum(k) > 3).forEach((k) => {
          b.series[k] = clone(st3s);
          Object.keys(gwT).forEach((g) => { if (/^st3(_|$)/.test(g)) b.series.gw[g.replace(/^st3/, k)] = gwT[g]; });
        });
        const cfgT = clone(T.dama).config.sts;
        b.config.sts = {}; keys.forEach((k) => { if (cfgT[k]) b.config.sts[k] = cfgT[k]; });
      },
    };
  }

  async function assertScenario(p, keys, label, extra) {
    await openPage(p, "overview", "#ov-kpi4 .kpi-tile");
    const foot = await p.evaluate(() => document.querySelector("#ov-kpi4 .kpi-tile .kpi-foot").textContent);
    const want = keys.map((k) => `ST-${stNum(k)}`);
    check(want.every((w) => foot.includes(w)) && !foot.includes(`ST-${stNum(keys[keys.length - 1]) + 1}`), `${label} 注脚恰含 ${want.join("/")}（实际: ${foot}）`);
    const summ = await p.evaluate(() => document.getElementById("ov-topo-summ").textContent);
    check((summ.match(/\//g) || []).length === keys.length, `${label} 拓扑摘要 C/N ${keys.length} 值逐台（实际: ${summ}）`);
    const retInfo = await p.evaluate(() => document.getElementById("ov-ret-info").textContent);
    if (extra && extra.retExpect) check(extra.retExpect(retInfo), `${label} 返向聚合 ${retInfo}`);
    else check(!retInfo.includes("计入"), `${label} 返向聚合无计入角标（数据齐全）（实际: ${retInfo}）`);
    // 2026-11-23 拓扑页移除：总览内嵌画布验证节点集合（同一渲染函数）
    const nodes = await p.evaluate(() => Array.from(document.querySelectorAll(".topo-node.st .node-name")).map((x) => x.textContent));
    check(nodes.length === keys.length && want.every((w) => nodes.includes(w)), `${label} 拓扑节点 ${keys.length} 个（实际: ${nodes.join(",")}）`);
    if (extra && extra.nodeClick) await extra.nodeClick(p, label);
    await openPage(p, "diag", "#log-entity");
    const opts = await p.evaluate(() => Array.from(document.querySelectorAll("#log-entity option")).map((o) => o.textContent));
    want.forEach((w) => check(opts.some((o) => o.startsWith(w) && o.includes("在册")), `${label} 日志下拉含 ${w}（在册）`));
    if (extra && extra.diagExpect) await extra.diagExpect(p, label);
  }

  console.log("--- M1 单终端（mock 仅 st1） ---");
  await withMock(keepSts(["st1"]), async (p, errs) => {
    await assertScenario(p, ["st1"], "M1");
    check(errs.length === 0, `M1 零 JS 错误（${errs.length}）`);
  }, "mock-m1-single-1440x900.png", "M1");

  console.log("--- M2 双终端（mock st1+st2） ---");
  await withMock(keepSts(["st1", "st2"]), async (p, errs) => {
    await assertScenario(p, ["st1", "st2"], "M2");
    check(errs.length === 0, `M2 零 JS 错误（${errs.length}）`);
  }, "mock-m2-dual-1440x900.png", "M2");

  console.log("--- M4 四终端（mock st1-st4） ---");
  await withMock(keepSts(["st1", "st2", "st3", "st4"]), async (p, errs) => {
    await assertScenario(p, ["st1", "st2", "st3", "st4"], "M4", {
      nodeClick: async (p2, label) => {
        await p2.click('.topo-node[data-node="st4"]');
        await p2.waitForTimeout(400);
        const m = await p2.locator("#v2-modal-body").textContent();
        check(m.includes("ST-4"), `${label} ST-4 节点弹层可打开（未运行/未采集如实显示，不虚构在线）`);
        await p2.keyboard.press("Escape");
      },
    });
    check(errs.length === 0, `M4 零 JS 错误（${errs.length}）`);
  }, "mock-m4-four-1440x900.png", "M4");

  console.log("--- M5 部分缺测（ST-3 无 rx_from 序列 → 计入 2/3） ---");
  const m5 = keepSts(["st1", "st2", "st3"]);
  const baseDama = m5.dama;
  m5.dama = (b) => { baseDama(b); delete b.series.gw["rx_from_st3_rate"]; delete b.series.gw.rx_from_st3; };
  await withMock(m5, async (p, errs) => {
    await assertScenario(p, ["st1", "st2", "st3"], "M5", {
      retExpect: (t) => t.includes("计入 2/3 台（缺 ST-3）"),
    });
    check(errs.length === 0, `M5 零 JS 错误（${errs.length}）`);
  }, "mock-m5-partial-missing-1440x900.png", "M5");

  console.log("--- M6 已删除终端历史（mock tombstone st9） ---");
  const m6 = keepSts(["st1", "st2", "st3"]);
  const baseReg = m6.reg;
  m6.reg = (b) => {
    baseReg(b);
    const st3 = clone(b.active.find((r) => r.terminal_key === "st3"));
    st3.terminal_key = "st9"; st3.display = "ST-9"; st3.tal_id = 9;
    st3.status = "delete"; st3.deleted_at = "2026-11-13 18:00:00";
    b.tombstones = [st3];
  };
  await withMock(m6, async (p, errs) => {
    await openPage(p, "diag", "#log-entity");
    const opts = await p.evaluate(() => Array.from(document.querySelectorAll("#log-entity option")).map((o) => o.value + "=" + o.textContent));
    check(opts.some((o) => o === "st9=ST-9（已删除 · 历史日志）"), `M6 下拉含已删除终端历史选项（实际: ${opts.join(" | ")}）`);
    await p.selectOption("#log-entity", "st9");
    await p.click("#log-load");
    await p.waitForTimeout(900);
    const st9Log = await p.locator("#log-box").textContent();
    check(st9Log.includes("无匹配行"), `M6 已删除终端查询如实返回（日志文件不存在不虚构；存在即按 history_kept 机制返回历史）（实际: ${st9Log.slice(0, 40)}）`);
    check(errs.length === 0, `M6 零 JS 错误（${errs.length}）`);
  }, "mock-m6-deleted-history-1440x900.png", "M6");

  console.log("--- 四分辨率（总览/监控/诊断） ---");
  for (const [w, h] of RES) {
    const p = await browser.newPage({ viewport: { width: w, height: h } });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    for (const [hash, sel] of [["overview", "#ov-kpi4 .kpi-tile"], ["monitor", "#mon-fwd-chart canvas"], ["diag", "#log-entity"]]) {
      await openPage(p, hash, sel);
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 2, `${w}×${h} ${hash} 无横向溢出（overflow=${overflow}px）`);
      await p.screenshot({ path: path.join(OUT, `prod-${hash}-${w}x${h}.png`), fullPage: true });
    }
    check(errs.length === 0, `${w}×${h} 三页零 JS 错误（${errs.length}）`);
    await p.close();
  }

  check(errors.length === 0, `主流程（生产真实段）零 JS 错误（${errors.length} ${errors.slice(0, 2).join(" | ")}）`);
  await browser.close();
  console.log(`\n== V2.2.2 consistency browser: ${checks} checks, ${failures} failures ==`);
  fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "results", "v222_consistency_browser_result.txt"),
    `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\n`, "utf8");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e && e.message ? e.message : e); process.exit(2); });
