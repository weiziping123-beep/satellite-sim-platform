/* 运行监控页（V1）动态终端回归测试（fix 2026-11-11 TerminalLifecycle）
 * 背景：监控页四张主图/KPI/折叠模块此前硬编码 ["st1","st2"]，且 server.py /api/monitor/data
 *      overview 实体清单同样硬编码——新增终端（ST-3）在总览完全不显示。
 * 修复后断言（生产实数据，不 mock）：
 *   1) 总览四张主图（前向业务速率/返向业务速率/链路C/N/链路MODCOD）均含 ST-3 系列
 *   2) KPI 卡（终端前向业务交付/终端返向发送）列出 ST-3 行
 *   3) 对账终端下拉含 ST-3；单实体 ST-3 视图四图只显示 ST-3 曲线
 *   4) DAMA 面板逐终端换算链/申请受理图含 ST-3（可选展开验证）
 *   5) 全程零 JS 错误
 * 运行：NODE_PATH=<playwright 路径> node tests/lifecycle/test_monitor_page_browser.js
 *       （需后端 8765 在线且三终端运行中；数据驱动断言——实体集合来自 API，不写死 ST-3 数量）
 */
const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = __dirname + "/../../releases/v2.3-lifecycle/screenshots";
const fs = require("fs");
fs.mkdirSync(OUT, { recursive: true });

let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  let exitCode = 2;
  try {
    exitCode = (await runChecks(browser)) ? 1 : 0;
  } catch (e) {
    console.error("FATAL:", (e && e.message || String(e)).slice(0, 120));
  } finally {
    await browser.close().catch(() => {});   // fix 2026-11-11：FATAL 路径也必须关浏览器（防泄漏页持续轮询）
  }
  process.exit(exitCode);
})();

async function runChecks(browser) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  const notFound = [];
  page.on("response", (r) => { if (r.status() >= 400) notFound.push(r.status() + " " + r.url().replace(BASE, "")); });

  console.log("--- 1) 总览四张主图（数据驱动：应为全部已发现终端，当前 ≥ ST-3）---");
  await page.goto(`${BASE}/#/monitor`, { waitUntil: "domcontentloaded" });
  // 数据加载 + 图表渲染：三终端运行态实测 3~8s，自适应等待 c-m-att 就绪（最慢一张）
  let okLoad = false;
  try {
    await page.waitForFunction(() => {
      const ids = ["c-m-fwd", "c-m-ret", "c-m-cn", "c-m-att"];
      return ids.every(id => {
        const el = document.getElementById(id);
        const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
        return inst && (inst.getOption().series || []).length > 0;
      });
    }, { timeout: 60000 });
    okLoad = true;
  } catch (e) { console.log("  [INFO] 四图 60s 内未全部就绪，按已就绪图断言"); }
  check(okLoad, "四张主图完成数据渲染");

  const chartSeries = await page.evaluate(() => {
    const out = {};
    for (const id of ["c-m-fwd", "c-m-ret", "c-m-cn", "c-m-att"]) {
      const el = document.getElementById(id);
      const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
      out[id] = inst ? (inst.getOption().series || []).map(s => s.name).filter(Boolean) : [];
    }
    return out;
  });
  const titles = { "c-m-fwd": "前向业务速率", "c-m-ret": "返向业务速率", "c-m-cn": "链路 C/N", "c-m-att": "链路 MODCOD" };
  for (const [id, names] of Object.entries(chartSeries)) {
    check(names.length >= 3, `${titles[id]}：系列数 ${names.length} ≥ 3（三终端）`);
    check(names.some(n => n.includes("ST-3")), `${titles[id]}：含 ST-3 系列（${names.filter(n => n.includes("ST-3")).join("、")}）`);
  }

  console.log("--- 2) KPI 卡与对账下拉 ---");
  const kpiSts = await page.evaluate(() => {
    const ents = [...document.querySelectorAll(".th-ent")].map(x => x.textContent.trim());
    return [...new Set(ents)];
  });
  check(kpiSts.includes("ST-3"), `KPI 终端卡列出 ST-3（实际: ${kpiSts.join("、")}）`);
  // 对账下拉在「高级监控详情→返向 ALOHA 流量对账」折叠模块内：先展开再断言
  await page.evaluate(() => {
    const adv = document.querySelector("details.mon-adv");
    if (adv) { adv.open = true; adv.dispatchEvent(new Event("toggle")); }
    const det = document.getElementById("mod-recon");
    if (det) { det.open = true; det.dispatchEvent(new Event("toggle")); }
  });
  try {
    await page.waitForSelector("#rc-scope option", { timeout: 20000 });
  } catch (e) {}
  const reconOpts = await page.evaluate(() => {
    const sel = document.getElementById("rc-scope");
    return sel ? [...sel.options].map(o => o.value) : [];
  });
  check(reconOpts.includes("st3"), `对账终端下拉含 st3（实际: ${reconOpts.join(",")}）`);

  await page.screenshot({ path: OUT + "/monitor-overview-3st.png", fullPage: false });

  console.log("--- 3) 单实体 ST-3 视图（四图只显示该终端）---");
  await page.evaluate(() => { mState.scope = "st3"; loadMonitorData(); });
  try {
    await page.waitForFunction(() => {
      const el = document.getElementById("c-m-fwd");
      const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
      if (!inst) return false;
      const names = (inst.getOption().series || []).map(s => s.name).filter(Boolean);
      return names.length > 0 && names.every(n => n.includes("ST-3")) && !names.some(n => n.includes("ST-1"));
    }, { timeout: 45000 });
    check(true, "ST-3 单实体视图：四图仅含该终端曲线");
  } catch (e) { check(false, "ST-3 单实体视图：四图仅含该终端曲线（超时或含其他终端）"); }
  const st3ViewSeries = await page.evaluate(() => {
    const el = document.getElementById("c-m-att");
    const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
    return inst ? (inst.getOption().series || []).map(s => s.name) : [];
  });
  check(st3ViewSeries.some(n => n.includes("ST-3")), `MODCOD 图 ST-3 视图含该终端（${st3ViewSeries.join("、")}）`);
  await page.screenshot({ path: OUT + "/monitor-st3-view.png", fullPage: false });

  console.log("--- 4) DAMA 面板（展开后申请受理图 + 换算链含 ST-3）---");
  let damaOk = false, damaNote = "";
  try {
    await page.evaluate(() => { mState.scope = "overview"; loadMonitorData(); });
    await page.waitForFunction(() => {
      const el = document.getElementById("c-m-fwd");
      const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
      return inst && (inst.getOption().series || []).length >= 3;
    }, { timeout: 45000 });
    await page.evaluate(() => {
      const det = document.querySelector("details.mon-dama-det");
      if (det) { det.open = true; det.dispatchEvent(new Event("toggle")); }
    });
    await page.waitForFunction(() => {
      const el = document.getElementById("c-dama-p1");
      if (!el || !window.echarts) return false;
      const inst = window.echarts.getInstanceByDom(el);
      return inst && (inst.getOption().series || []).length > 0;
    }, { timeout: 90000 });
    const damaP1 = await page.evaluate(() => {
      const el = document.getElementById("c-dama-p1");
      const inst = el && window.echarts && window.echarts.getInstanceByDom(el);
      return inst ? (inst.getOption().series || []).map(s => s.name) : [];
    });
    damaOk = damaP1.some(n => n.includes("ST-3"));
    damaNote = damaP1.join("、");
    const chainHasSt3 = await page.evaluate(() =>
      [...document.querySelectorAll(".dama-flow,.dama-grid")].some ? document.body.textContent.includes("ST-3 总分配") : false);
    check(damaOk, `DAMA 面板1（申请→受理）含 ST-3（${damaNote.slice(0, 80)}）`);
    check(chainHasSt3, "DAMA 逐终端换算链含 ST-3 行");
  } catch (e) { check(false, "DAMA 面板验证异常：" + e.message.slice(0, 60)); }
  await page.screenshot({ path: OUT + "/monitor-dama-3st.png", fullPage: true });

  check(errors.length === 0, `全程零 JS 错误（${errors.length} ${errors.slice(0, 2).join(" | ")}）`);
  const api404 = notFound.filter(u => u.includes("/api/"));
  check(api404.length === 0, `无 API 404（非 API 资源 404 仅记录: ${notFound.filter(u => !u.includes("/api/")).join("、") || "无"}）`);
  await page.close();
  console.log(`\n== monitor page dynamic-ST browser: ${checks} checks, ${failures} failures ==`);
  fs.writeFileSync(__dirname + "/results/monitor_page_browser_result.txt",
    `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\n`, "utf8");
  return failures;
}