/* V2.2.1 运行监控页动态终端专项回归（2026-11-14，docs/V2.2.1/01 §七）
 * 覆盖 T1-T10（任务书测试清单）：
 *   T1 单终端（mock 仅 st1）      T2 双终端（mock st1+st2，与改前等价）
 *   T3 三终端（生产真实不 mock）  T4 四终端+（mock 增 st4，免改码扩展）
 *   T5 单终端离线                 T6 部分指标缺失（未采集 + KPI 计入 X/Y + CSV 缺测留空）
 *   T7 数据过期/无窗口采样（不画零线）  T8 增删终端自动更新（notMerge 清旧系列）
 *   T9 CSV 导出（含全部在册终端、与页面同源、BOM/文件名）
 *   T10 V1 兼容回归（tests/lifecycle/test_monitor_page_browser.js，另行单独执行）
 * 附：四分辨率截图 + 横向溢出断言 + 零 JS 错误。
 * mock 纪律：以生产真实响应为模板做删改（不虚构生产接口语义之外的值）；本机 Playwright
 *   route.fetch().json() 返回空对象，必须 JSON.parse(await resp.text())（V2.2 已踩坑记录）。
 * 运行：NODE_PATH=/home/zpwei/opensand/.temp/node_modules node tests/v2_monitor_ui/test_v2_monitor_dynamic_browser.js
 *       （需后端 8765 在线；T3/T9 用生产真实数据，其余场景受控 mock，不重启实体）
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2.1-monitor", "screenshots");
fs.mkdirSync(OUT, { recursive: true });
const RES = [[1920, 1080], [1440, 900], [1366, 768], [1006, 755]];
const PALETTE = ["#2563EB", "#0F9D8F", "#D97706", "#7C3AED", "#DC2626", "#64748B"];  // 与 v2.js PALETTE 同源
const MON_GW_COLOR = "#334155";
const clone = (o) => JSON.parse(JSON.stringify(o));
let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}

/* 打开监控页并等首帧 */
async function openMonitor(page) {
  await page.goto(`${BASE}/v2#/monitor`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll("#mon-strip .strip-item").length >= 5 && document.querySelector("#mon-fwd-chart canvas"), { timeout: 30000 });
  await page.waitForTimeout(1200);
}
/* 抓某图实例的系列（名称/颜色/线型）与图例数据 */
async function chartInfo(page, id) {
  return await page.evaluate((cid) => {
    const el = document.getElementById(cid);
    const inst = el && window.echarts ? window.echarts.getInstanceByDom(el) : null;
    if (!inst) return { series: [], legend: [], gridTop: null };
    const opt = inst.getOption();
    return {
      series: opt.series.map((s) => ({ name: s.name, color: s.lineStyle.color, dashed: s.lineStyle.type === "dashed" })),
      legend: (opt.legend && opt.legend[0] && opt.legend[0].data) || [],
      gridTop: opt.grid && opt.grid[0] ? opt.grid[0].top : null,
    };
  }, id);
}
const namesOf = (ci) => ci.series.map((s) => s.name);

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });

  /* 生产真实响应做 mock 模板（删改，不虚构接口语义之外的值） */
  const monTpl = JSON.parse(await (await page.request.get(`${BASE}/api/monitor/data?scope=overview&range=15&groups=kpi,fwd,ret,link,modcod`)).text());
  const damaTpl = JSON.parse(await (await page.request.get(`${BASE}/api/monitor/dama?range=15`)).text());

  /* ============ T3 生产真实三终端（不 mock）+ T9 CSV 导出（真实数据） ============ */
  console.log("--- T3 生产真实三终端 ---");
  await openMonitor(page);
  const fwd3 = await chartInfo(page, "mon-fwd-chart");
  const ret3 = await chartInfo(page, "mon-ret-chart");
  const cn3 = await chartInfo(page, "mon-cn-chart");
  const mod3 = await chartInfo(page, "mon-mod-chart");
  check(namesOf(fwd3).includes("GW 发送合计") && namesOf(fwd3).includes("ST-1 交付") && namesOf(fwd3).includes("ST-2 交付") && namesOf(fwd3).includes("ST-3 交付"), `T3 前向图四系列（GW 合计 + ST-1/2/3 交付）（实际: ${namesOf(fwd3).join(",")}）`);
  check(namesOf(ret3).includes("ST-3 实发") && namesOf(ret3).includes("GW 收 ST-3") && namesOf(ret3).includes("ST-1 实发") && namesOf(ret3).includes("GW 收 ST-1"), `T3 返向图含 ST-1/ST-3 双视角（实发 + GW 收，数据来源区分）（实际: ${namesOf(ret3).join(",")}）`);
  check(namesOf(cn3).includes("GW 上行") && namesOf(cn3).includes("ST-1 接收") && namesOf(cn3).includes("ST-2 接收") && namesOf(cn3).includes("ST-3 接收"), `T3 C/N 图含 GW 上行 + ST-1/2/3 接收`);
  check(namesOf(mod3).includes("返向决策 ST-3") && namesOf(mod3).includes("前向所需 ST-3") && namesOf(mod3).includes("返向决策 ST-1") && namesOf(mod3).includes("前向所需 ST-1"), `T3 MODCOD 图含 ST-1/ST-3 返向决策 + 前向所需`);
  /* 图例动态：legend data 含 ST-3 系列（ECharts 图例画在 canvas，经 option 断言） */
  check(fwd3.legend.includes("ST-3 交付") && cn3.legend.includes("ST-3 接收"), "T3 图例 legend.data 含 ST-3（动态生成，非硬编码）");
  /* 配色 id 稳定：stN → PALETTE[N-1]，GW 板岩色不撞终端色 */
  const c3fwd = fwd3.series.find((s) => s.name === "ST-3 交付");
  check(c3fwd && c3fwd.color === PALETTE[2], `T3 ST-3 颜色 = ${PALETTE[2]}（terminal_id 稳定，与 DAMA 页同序）（实际: ${c3fwd && c3fwd.color}）`);
  const c1fwd = fwd3.series.find((s) => s.name === "ST-1 交付");
  check(c1fwd && c1fwd.color === PALETTE[0] && fwd3.series[0].color === MON_GW_COLOR, `T3 ST-1 颜色 = ${PALETTE[0]}，GW 合计 = ${MON_GW_COLOR}（基础设施/终端分色不撞色）`);
  /* 双视角线型：同终端同色，GW 收虚线、实发实线 */
  const r3a = ret3.series.find((s) => s.name === "ST-3 实发"), r3b = ret3.series.find((s) => s.name === "GW 收 ST-3");
  check(r3a && r3b && r3a.color === r3b.color && r3b.dashed && !r3a.dashed, "T3 返向图同终端双系列同色、GW 收虚线 / 实发实线（来源区分）");
  const m3a = mod3.series.find((s) => s.name === "返向决策 ST-3"), m3b = mod3.series.find((s) => s.name === "前向所需 ST-3");
  check(m3a && m3b && m3b.dashed && !m3a.dashed, "T3 MODCOD 图返向决策实线 / 前向所需虚线");
  /* KPI：逐台末值 + 3/3 无角标 + 在线双口径 */
  const stripTxt = await page.locator("#mon-strip").textContent();
  check(/逐台末值：ST-1 .* · ST-2 .* · ST-3 .*/.test(stripTxt.replace(/\s+/g, " ")), "T3 KPI note 逐台末值含 ST-1/2/3（各终端业务速率可见）");
  check(!stripTxt.includes("计入"), "T3 KPI 无「计入」角标（3/3 全有数据，不误标部分）");
  check(stripTxt.includes("平台运行态 3"), "T3 终端在线注释并列平台运行态（st_number 探针 + st_online 双口径）");
  /* 信息行：真实零如实显示 / 曲线计数 */
  const info3 = await page.evaluate(() => ({
    fwd: document.getElementById("mon-fwd-info").textContent,
    ret: document.getElementById("mon-ret-info").textContent,
    cn: document.getElementById("mon-cn-info").textContent,
    mod: document.getElementById("mon-mod-info").textContent,
  }));
  check(/全零（无业务流量）|条曲线/.test(info3.fwd), `T3 前向信息行动态（真实零如实显示）（实际: ${info3.fwd}）`);
  check(info3.cn.includes("4 条曲线") && info3.mod.includes("6 条曲线"), `T3 C/N 4 条 / MODCOD 6 条计数（实际: ${info3.cn} | ${info3.mod}）`);
  check(!info3.cn.includes("未采集") && !info3.mod.includes("未采集") && !info3.cn.includes("离线"), "T3 三终端全有数据：信息行无未采集/离线误标");
  /* tooltip 动态：悬停 C/N 图，axis tooltip 含 ST-3 接收（ECharts tooltip 为 DOM） */
  await page.hover("#mon-cn-chart", { position: { x: 300, y: 120 } });
  await page.waitForTimeout(600);
  const tipTxt = await page.evaluate(() => Array.from(document.querySelectorAll("#mon-cn-chart div")).map((d) => d.textContent).join(" "));
  check(tipTxt.includes("ST-3 接收"), "T3 tooltip 含 ST-3 接收（动态系列名）");
  /* T9 CSV 导出（生产真实数据，与页面同源 app.monData） */
  console.log("--- T9 CSV 导出（生产真实） ---");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#mon-export")]);
  const csvPath = await download.path();
  const csvName = download.suggestedFilename();
  const csvRaw = fs.readFileSync(csvPath, "utf8");
  check(/^monitor-15min-.*\.csv$/.test(csvName), `T9 文件名含窗口与生成时间（实际: ${csvName}）`);
  check(csvRaw.charCodeAt(0) === 0xFEFF, "T9 CSV 含 UTF-8 BOM（Excel 中文兼容）");
  check(csvRaw.includes("series,timestamp,value,unit"), "T9 表头四列（series,timestamp,value,unit）");
  for (const s of ["fwd_gw_standard_kbps", "fwd_gw_premium_kbps", "fwd_gw_total_kbps", "cn_gw6_db",
    "fwd_st1_delivered_kbps", "fwd_st2_delivered_kbps", "fwd_st3_delivered_kbps",
    "ret_gw_rx_st1_kbps", "ret_gw_rx_st2_kbps", "ret_gw_rx_st3_kbps",
    "ret_st1_sent_kbps", "ret_st2_sent_kbps", "ret_st3_sent_kbps",
    "cn_st1_db", "cn_st2_db", "cn_st3_db", "modcod_st1_served", "modcod_st2_served", "modcod_st3_served", "modcod_st3_required"]) {
    check(csvRaw.includes(s + ","), `T9 导出含 ${s}`);
  }
  check(csvRaw.includes("modcod_st1_required") && csvRaw.includes("modcod_st2_required"), "T9 导出含 modcod_stN_required（V2.2.1 补齐=页面「前向所需」）");
  const toast9 = await page.evaluate(() => document.body.textContent.includes("已导出"));
  check(toast9, "T9 导出后 toast 提示（在册终端数 + 缺测留空不补零）");
  await page.screenshot({ path: path.join(OUT, "after-monitor-1440x900.png"), fullPage: true });

  /* ============ mock 场景通用：以生产响应为模板 ============ */
  async function withMock(mutMon, mutDama, fn, shot) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    await p.route("**/api/monitor/data*", async (route) => {
      const body = clone(monTpl); if (mutMon) mutMon(body);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await p.route("**/api/monitor/dama*", async (route) => {
      const body = clone(damaTpl); if (mutDama) mutDama(body);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await openMonitor(p);
    await fn(p, errs);
    if (shot) await p.screenshot({ path: path.join(OUT, shot), fullPage: true });
    await p.close();
  }
  const delSt = (body, keys) => { keys.forEach((k) => { delete body.entities[k]; delete body.kpi.fwd_recv[k]; delete body.kpi.ret_send[k]; }); };

  /* ============ T1 单终端 ============ */
  console.log("--- T1 单终端（仅 st1） ---");
  await withMock((m) => {
    delSt(m, ["st2", "st3"]);
    m.kpi.st_number = 1; m.kpi.st_online = 1;
    m.kpi.fwd_recv.st1.v = 123.4; m.kpi.ret_send.st1.v = 56.7;
  }, (d) => { ["st2", "st3"].forEach((k) => { delete d.series[k]; Object.keys(d.series.gw).forEach((g) => { if (g.includes(k)) delete d.series.gw[g]; }); }); },
    async (p, errs) => {
      const f = await chartInfo(p, "mon-fwd-chart"), r = await chartInfo(p, "mon-ret-chart"), c = await chartInfo(p, "mon-cn-chart"), md = await chartInfo(p, "mon-mod-chart");
      check(JSON.stringify(namesOf(f)) === JSON.stringify(["GW 发送合计", "ST-1 交付"]), `T1 前向图恰两系列，无 ST-2 残留（实际: ${namesOf(f).join(",")}）`);
      check(namesOf(r).join(",") === "ST-1 实发,GW 收 ST-1", `T1 返向图恰两系列（实际: ${namesOf(r).join(",")}）`);
      check(namesOf(c).join(",") === "GW 上行,ST-1 接收", `T1 C/N 图恰两系列（实际: ${namesOf(c).join(",")}）`);
      check(namesOf(md).sort().join(",") === "前向所需 ST-1,返向决策 ST-1", `T1 MODCOD 图恰两系列（实际: ${namesOf(md).join(",")}）`);
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("123.4 kbps") && st.includes("56.7 kbps"), "T1 KPI 求和 = 单终端真实值（123.4/56.7，非硬编码两台）");
      check(!st.includes("ST-2") && !st.includes("ST-3"), "T1 KPI note 无 ST-2/ST-3");
      check(/终端在线\s*1\s*台/.test(st.replace(/\s+/g, " ")), "T1 终端在线 = 1 台（mock st_number）");
      const info = await p.evaluate(() => document.getElementById("mon-fwd-info").textContent + " | " + document.getElementById("mon-cn-info").textContent);
      check(!info.includes("未采集") && !info.includes("离线"), "T1 无未采集/离线误标");
      check(errs.length === 0, `T1 零 JS 错误（${errs.length}）`);
    }, "scenario-t1-single-1440x900.png");

  /* ============ T2 双终端（与改前行为等价） ============ */
  console.log("--- T2 双终端（st1+st2，与改前等价） ---");
  await withMock((m) => { delSt(m, ["st3"]); m.kpi.st_number = 2; m.kpi.st_online = 2; },
    (d) => { delete d.series.st3; Object.keys(d.series.gw).forEach((g) => { if (g.includes("st3")) delete d.series.gw[g]; }); },
    async (p, errs) => {
      const f = await chartInfo(p, "mon-fwd-chart");
      check(namesOf(f).join(",") === "GW 发送合计,ST-1 交付,ST-2 交付", `T2 前向图系列名与改前逐字一致（实际: ${namesOf(f).join(",")}）`);
      const r = await chartInfo(p, "mon-ret-chart");
      check(namesOf(r).includes("ST-1 实发") && namesOf(r).includes("GW 收 ST-1") && namesOf(r).includes("ST-2 实发") && namesOf(r).includes("GW 收 ST-2") && !namesOf(r).some((n) => n.includes("ST-3")), "T2 返向图双终端双视角，无 ST-3");
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("ST-1") && st.includes("ST-2") && !st.includes("ST-3"), "T2 KPI 逐台末值恰两台");
      check(errs.length === 0, `T2 零 JS 错误（${errs.length}）`);
    }, "scenario-t2-dual-1440x900.png");

  /* ============ T4 四终端+（mock 增 st4，免改码） ============ */
  console.log("--- T4 四终端（增 st4） ---");
  await withMock((m) => {
    m.entities.st4 = clone(m.entities.st3);
    Object.values(m.entities.st4.series).forEach((s) => { if (s.v) s.v = s.v.map((x) => (x == null ? x : x + 3.3)); });
    m.kpi.fwd_recv.st4 = clone(m.kpi.fwd_recv.st3); m.kpi.fwd_recv.st4.v = 44.4;
    m.kpi.ret_send.st4 = clone(m.kpi.ret_send.st3); m.kpi.ret_send.st4.v = 55.5;
    m.kpi.st_number = 4; m.kpi.st_online = 4;
  }, (d) => {
    d.series.st4 = clone(d.series.st3);
    Object.keys(d.series.gw).forEach((g) => { if (/^st3_/.test(g)) d.series.gw[g.replace(/^st3_/, "st4_")] = clone(d.series.gw[g]); });
    d.series.gw.rx_from_st4_rate = clone(d.series.gw.rx_from_st3_rate);
    if (d.series.gw.rx_from_st4_rate.v) d.series.gw.rx_from_st4_rate.v = d.series.gw.rx_from_st4_rate.v.map((x) => (x == null ? x : x + 4.4));
  },
    async (p, errs) => {
      const f = await chartInfo(p, "mon-fwd-chart"), r = await chartInfo(p, "mon-ret-chart"), c = await chartInfo(p, "mon-cn-chart"), md = await chartInfo(p, "mon-mod-chart");
      const labels = { f: "前向", r: "返向", c: "C/N", md: "MODCOD" };
      for (const [ci, lb] of [[f, labels.f], [r, labels.r], [c, labels.c], [md, labels.md]]) {
        const all4 = ["ST-1", "ST-2", "ST-3", "ST-4"].every((n) => ci.series.some((s) => s.name.includes(n)));
        check(all4, `T4 ${lb}图含全部四终端（免改码扩展）（实际: ${namesOf(ci).join(",")}）`);
      }
      const c4 = f.series.find((s) => s.name === "ST-4 交付");
      const c3v = f.series.find((s) => s.name === "ST-3 交付");
      check(c4 && c4.color === PALETTE[3], `T4 ST-4 颜色 = ${PALETTE[3]}（id 稳定扩展：st4→PALETTE[3]）（实际: ${c4 && c4.color}）`);
      check(c3v && c3v.color === PALETTE[2], `T4 ST-3 颜色不因 ST-4 加入而漂移（仍 ${PALETTE[2]}）`);
      check(r.gridTop === 62 && f.gridTop === 62, `T4 系列数 >4 时图例区自适应抬高（gridTop=62，实际 fwd=${f.gridTop} ret=${r.gridTop}）`);
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("ST-4") && st.includes("44.4 kbps") && st.includes("55.5 kbps"), "T4 KPI 含 ST-4 逐台末值（44.4/55.5 真实 mock 值）");
      check(/终端在线\s*4\s*台/.test(st.replace(/\s+/g, " ")), "T4 终端在线 = 4 台");
      check(errs.length === 0, `T4 零 JS 错误（${errs.length}）`);
    }, "scenario-t4-four-1440x900.png");

  /* ============ T5 单终端离线 ============ */
  console.log("--- T5 单终端离线（st2 available=false） ---");
  await withMock((m) => {
    m.entities.st2.available = false; m.entities.st2.reason = "mock：实体未运行（受控测试数据）";
    m.entities.st2.series = {};
    m.kpi.fwd_recv.st2.v = null; m.kpi.ret_send.st2.v = null;
    m.kpi.st_online = 1;
  }, (d) => { Object.keys(d.series.gw).forEach((g) => { if (g.includes("st2")) delete d.series.gw[g]; }); },
    async (p, errs) => {
      const f = await chartInfo(p, "mon-fwd-chart");
      check(!namesOf(f).some((n) => n.includes("ST-2")), "T5 离线终端不画零线（无 ST-2 系列）");
      const info = await p.evaluate(() => ({
        fwd: document.getElementById("mon-fwd-info").textContent,
        cn: document.getElementById("mon-cn-info").textContent,
      }));
      check(info.fwd.includes("离线：ST-2"), `T5 前向信息行含「离线：ST-2」（实际: ${info.fwd}）`);
      check(info.cn.includes("离线：ST-2"), `T5 C/N 信息行含「离线：ST-2」（实际: ${info.cn}）`);
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("计入 2/3"), "T5 KPI「终端前向交付/返向发送」显示「计入 2/3」（ST-2 离线缺测排除；ST-1/ST-3 真实 0 值如实计入，不虚构为缺）");
      check(st.includes("ST-2 未采集"), "T5 KPI 逐台末值列出 ST-2 未采集");
      const chip = await p.locator(".strip-item .agg-part").first().getAttribute("title");
      check(chip && chip.includes("ST-2"), `T5 角标 tooltip 列缺测终端名单（实际: ${chip}）`);
      check(errs.length === 0, `T5 零 JS 错误（${errs.length}）`);
    }, "scenario-t5-offline-1440x900.png");

  /* ============ T6 部分指标缺失（未采集 + CSV 缺测留空） ============ */
  console.log("--- T6 部分指标缺失（st1 无 C/N 采样 + kpi 部分缺） ---");
  await withMock((m) => {
    delete m.entities.st1.series["phy.total_cn"];   // st1 在线但 C/N 无窗口采样
    m.kpi.ret_send.st2.v = null;                     // KPI 部分缺测
    const sr = m.entities.st1.series["lan_service_bytes.rx_delivered.rate"];
    if (sr && sr.v && sr.v.length > 5) sr.v[5] = null;  // 序列中段缺测
  }, null,
    async (p, errs) => {
      const c = await chartInfo(p, "mon-cn-chart");
      check(!namesOf(c).some((n) => n === "ST-1 接收"), "T6 未采集终端不画零线（ST-1 接收缺采样）");
      const info = await p.evaluate(() => document.getElementById("mon-cn-info").textContent);
      check(info.includes("未采集：ST-1"), `T6 C/N 信息行「未采集：ST-1」（在线但本图无窗口采样）（实际: ${info}）`);
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("计入 2/3"), "T6 KPI 返向发送「计入 2/3」（st2 缺测排除）");
      /* CSV：中段 null → 空值不补零 */
      const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#mon-export")]);
      const csv = fs.readFileSync(await dl.path(), "utf8");
      const rows = csv.split("\n").filter((l) => l.startsWith("fwd_st1_delivered_kbps,"));
      const emptyRow = rows.find((l) => l.split(",")[2] === "");
      check(!!emptyRow, `T6 CSV 中段缺测留空（不补零）（样本行: ${emptyRow || "（未找到空值行）"}）`);
      check(!csv.includes("cn_st1_db,"), "T6 整序列缺失（st1 C/N）不出现在导出（不造行）");
      check(errs.length === 0, `T6 零 JS 错误（${errs.length}）`);
    }, "scenario-t6-partial-missing-1440x900.png");

  /* ============ T7 数据过期/无窗口采样（不显示为当前零值） ============ */
  console.log("--- T7 无窗口采样（不显示为当前零） ---");
  await withMock((m) => {
    Object.keys(m.entities.st3.series).forEach((k) => { m.entities.st3.series[k] = { ts: [], v: [] }; });  // 实体在册、窗口零采样
    m.kpi.fwd_recv.st3.v = null; m.kpi.ret_send.st3.v = null;
    m.entities.st3.last_ts = null; m.entities.st3.rows = 0;
  }, (d) => { Object.keys(d.series.gw).forEach((g) => { if (g.includes("st3")) d.series.gw[g] = { ts: [], v: [] }; }); },
    async (p, errs) => {
      const f = await chartInfo(p, "mon-fwd-chart"), r = await chartInfo(p, "mon-ret-chart");
      check(!namesOf(f).some((n) => n.includes("ST-3")), "T7 无采样终端不画零线（不把过期显示为当前零）");
      check(!namesOf(r).some((n) => n.includes("ST-3")), "T7 返向图同样无 ST-3 零线");
      const info = await p.evaluate(() => document.getElementById("mon-fwd-info").textContent + " | " + document.getElementById("mon-mod-info").textContent);
      check(info.includes("未采集：ST-3"), `T7 信息行「未采集：ST-3」（实际: ${info}）`);
      const st = await p.locator("#mon-strip").textContent();
      check(st.includes("计入 2/3"), "T7 KPI 计入 2/3（st3 无采样排除）");
      check(errs.length === 0, `T7 零 JS 错误（${errs.length}）`);
    }, "scenario-t7-nosample-1440x900.png");

  /* ============ T8 增删终端自动更新（notMerge 清旧系列） ============ */
  console.log("--- T8 增删终端自动更新 ---");
  {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    let phase = 0;   // 0=两台；1=三台（st3 上线）；2=st3 下线（回到两台）
    await p.route("**/api/monitor/data*", async (route) => {
      const body = clone(monTpl);
      if (phase === 1) { body.kpi.st_number = 3; body.kpi.st_online = 3; }
      else { delSt(body, ["st3"]); body.kpi.st_number = 2; body.kpi.st_online = 2; }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await p.route("**/api/monitor/dama*", async (route) => {
      const body = clone(damaTpl);
      if (phase !== 1) { Object.keys(body.series.gw).forEach((g) => { if (g.includes("st3")) delete body.series.gw[g]; }); delete body.series.st3; }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    });
    await openMonitor(p);
    let f = await chartInfo(p, "mon-fwd-chart");
    check(!namesOf(f).some((n) => n.includes("ST-3")), "T8 初始两台（无 ST-3）");
    phase = 1;
    await p.evaluate(() => window.__v2MonReload());
    await p.waitForTimeout(1500);
    f = await chartInfo(p, "mon-fwd-chart");
    check(namesOf(f).some((n) => n === "ST-3 交付"), `T8 ST-3 上线后自动纳入（下一轮轮询/手动重载）（实际: ${namesOf(f).join(",")}）`);
    check(f.legend.includes("ST-3 交付"), "T8 图例同步更新");
    phase = 2;
    await p.evaluate(() => window.__v2MonReload());
    await p.waitForTimeout(1500);
    f = await chartInfo(p, "mon-fwd-chart");
    const c8 = await chartInfo(p, "mon-cn-chart");
    check(!namesOf(f).some((n) => n.includes("ST-3")) && !namesOf(c8).some((n) => n.includes("ST-3")), `T8 ST-3 下线后旧系列被清理（notMerge，不残留）（fwd: ${namesOf(f).join(",")}）`);
    check(!f.legend.includes("ST-3 交付"), "T8 图例清理无残留");
    const info = await p.evaluate(() => document.getElementById("mon-fwd-info").textContent);
    check(!info.includes("ST-3"), `T8 信息行无 ST-3 残留（实际: ${info}）`);
    check(errs.length === 0, `T8 零 JS 错误（${errs.length}）`);
    await p.screenshot({ path: path.join(OUT, "scenario-t8-remove-1440x900.png"), fullPage: true });
    await p.close();
  }

  /* ============ 四分辨率截图 + 溢出断言（改后） ============ */
  console.log("--- 四分辨率（改后） ---");
  for (const [w, h] of RES) {
    const p = await browser.newPage({ viewport: { width: w, height: h } });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    await openMonitor(p);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 2, `${w}×${h} 监控页无横向溢出（overflow=${overflow}px）`);
    await p.screenshot({ path: path.join(OUT, `after-monitor-${w}x${h}.png`), fullPage: true });
    check(errs.length === 0, `${w}×${h} 零 JS 错误（${errs.length}）`);
    await p.close();
  }

  check(errors.length === 0, `主流程（T3/T9 生产真实）零 JS 错误（${errors.length} ${errors.slice(0, 2).join(" | ")}）`);
  await browser.close();
  console.log(`\n== V2.2.1 monitor dynamic browser: ${checks} checks, ${failures} failures ==`);
  fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "results", "v2_monitor_dynamic_browser_result.txt"),
    `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\n`, "utf8");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e && e.message ? e.message : e); process.exit(2); });
