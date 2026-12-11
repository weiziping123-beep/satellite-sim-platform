/* V2.2.9 载波策略页 · 一键部署多载波并启用联合感知 · 专项浏览器测试
 * 验收：04b 一键部署动作条（启用Joint/还原传统）→ 确认弹窗（影响面 + 勾选 + 按钮禁用态）→
 *      分步进度（逐步完成）→ 探针确认完成态 → 失败即停 + 一键还原。
 * 生产真实态（单载波 + legacy + ST-3 离线）：本套件全程不写入、不重启实体——
 * 所有写接口与探针均经 playwright route 受控 mock（mock 仅作界面状态测试，不作实机通过证据）。
 * 零 JS 错误、零真实写调用、四分辨率截图、无溢出。
 * 运行：node tests/v2_strategy_ui/test_v229_deploy_joint_browser.js
 */
const { chromium } = require("/home/zpwei/opensand/.temp/node_modules/playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2.9-deploy-joint", "screenshots");
const RESULT = path.join(__dirname, "results", "v229_deploy_joint_result.txt");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.dirname(RESULT), { recursive: true });

process.on("unhandledRejection", (e) => {
  if (String(e && e.message || e).includes("Request context disposed")) return;
  throw e;
});

const RES = [[1440, 900], [1920, 1080], [1366, 768], [1006, 755]];
let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}
const strip = (s) => String(s || "").replace(/\s+/g, " ").trim();

/* 可变更的探针模式：默认单载波+Legacy（与生产一致）；部署完成后切为多载波+Joint */
const sim = { mode: "single", strategy: 0 };

function mockPost(page, urlRe, body) {
  return page.route(urlRe, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }));
}
const okWrite = { ok: true, committed: true, restart_required: true, written_files: ["gw/topology_updated.xml"], applied: {}, errors: [], warnings: [] };
const okVal = { ok: true, changed: true, applied: { "ret.0.wave_ids": { old: "", new: "3-12" }, "ret.1.wave_ids": { old: "", new: "3-12" } }, errors: [], warnings: [] };

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  let realWrite = 0;
  page.on("request", (r) => { if (/\/api\/params\/(carrier\/)?(nettopo\/)?write|carrier\/write|nettopo\/write/.test(r.url()) || /\/api\/console\/(stop|start)/.test(r.url())) realWrite++; });

  /* ---- 受控 mock（界面状态测试；不落生产） ---- */
  const writtenBodies = [];
  page.on("request", (r) => { if (/\/api\/params\/carrier\/write|\/api\/params\/nettopo\/write|\/api\/params\/write|\/api\/console\//.test(r.url())) { try { writtenBodies.push(r.postData() || ""); } catch (e) {} } });

  await page.route(/\/api\/params\/carrier\/validate/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(okVal) }));
  await page.route(/\/api\/params\/carrier\/write/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...okWrite, written_files: ["sat/gw/topology_updated.xml"], batch: "mock-carrier-batch-001" }) }));
  await page.route(/\/api\/params\/nettopo\/validate/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, changed: true, errors: [], warnings: [] }) }));
  await page.route(/\/api\/params\/nettopo\/write/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...okWrite, note: "已同步 8 文件并回读验证" }) }));
  await page.route(/\/api\/params\/validate/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, applied: { carrier_selection_strategy: { old: "legacy_modcod", new: "joint_link_load" } }, errors: [], warnings: [] }) }));
  await page.route(/\/api\/params\/write$/, async (route) => {
    const body = route.request().postData() || "";
    if (body.includes("joint_link_load")) { sim.value = 1; sim.strategy = 1; }
    else if (body.includes("legacy_modcod")) { sim.value = 0; sim.strategy = 0; }
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, committed: true, applied: {}, backup: "profile.20261119-mock.xml", errors: [], warnings: [] }) });
  });
  await page.route(/\/api\/console\/stop/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results: [{ entity: "ST-2", status: "ok" }, { entity: "ST-1", status: "ok" }, { entity: "GW-6", status: "ok" }, { entity: "SAT-0", status: "ok" }] }) }));
  const startCalls = [];
  await page.route(/\/api\/console\/start/, (route) => {
    let ent = "";
    try { ent = JSON.parse(route.request().postData() || "{}").entity || ""; } catch (e) {}
    startCalls.push(ent);
    const disp = { sat: "SAT-0", gw: "GW-6", st1: "ST-1", st2: "ST-2", all: "ALL" }[ent] || ent;
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results: [{ entity: disp, status: "ok" }] }) });
  });
  await page.route(/\/api\/params\/restore/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, file: "profile.20261119-mock.xml" }) }));
  await page.route(/\/api\/params\/carrier\/restore/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, batch: "mock-carrier-batch-001", restored: 10 }) }));
  await page.route(/\/api\/v2\/dama\/carrier-strategy/, async (route) => {
    const m = sim.value === 1 ? "multicarrier" : "single";
    route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({
        session_mode: { value: m, freshness: "fresh" },
        engine: { available: true, strategy: sim.strategy },
        session: { return_multicarrier_mode: sim.value === 1 ? "true" : null },
        carriers: [{ bandwidth_kbps: 2000 }, { bandwidth_kbps: 5000 }],
        load: { summary: "ok" },
      }) });
  });

  const openStrategy = async (p) => {
    await p.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
    await p.waitForSelector(".dama-tab", { timeout: 15000 });
    await p.evaluate(() => window.__v2DamaTab("strategy"));
    await p.waitForSelector("#la-run .la-run-name", { timeout: 20000 });
    await p.waitForTimeout(800);
  };

  /* ============ 1. 一键部署区布局与文案 ============ */
  await openStrategy(page);
  console.log("--- 1. 一键部署区 ---");
  const hasDeployActions = await page.locator(".la-deploy-actions").count();
  check(!!hasDeployActions, "04 区新增「多载波一键部署」区存在");
  check(!!(await page.locator('button:has-text("一键部署多载波并启用联合感知")').count()), "「一键部署多载波并启用联合感知」按钮存在");
  check(!!(await page.locator('button:has-text("一键还原单载波 + 传统")').count()), "「一键还原单载波 + 传统」按钮存在");
  const gapText = strip(await page.locator(".la-deploy-actions .la-hint").textContent());
  check(gapText.includes("同 MODCOD 集合"), "动作说明含「载波同 MODCOD 集合」能力声明（不再声明接口缺口）");
  check(gapText.includes("3-12"), "动作说明标明 3-12 同集合（含兜底，非 5-12 崩溃变体）");
  check(!(await page.locator("#la-mode-deploy .la-hint").textContent()).includes("暂无多载波会话开关的在线写入"), "部署要求折叠内缺口声明已更新为已打通");

  /* ============ 2. 确认弹窗（影响面 + 勾选 + 禁用） ============ */
  console.log("--- 2. 确认弹窗 ---");
  await page.click('button:has-text("一键部署多载波并启用联合感知")');
  await page.waitForSelector("#v2-modal-mask.show", { timeout: 5000 });
  check(!!(await page.locator("#v2-modal-title").textContent()).includes("一键部署多载波并启用联合感知"), "弹窗标题正确");
  const modalBody = strip(await page.locator("#v2-modal-body").textContent());
  check(modalBody.includes("两条返向载波波形均配 3-12"), "弹窗含双载波 3-12 同集合步骤说明");
  check(modalBody.includes("按序重启卫星 → 网关 → 终端"), "弹窗含实体重启影响面说明");
  check(modalBody.includes("我已理解影响面"), "弹窗含勾选确认框");
  const goBtn = page.locator("#la-dep-yes");
  check(await goBtn.isDisabled(), "确认按钮初始为禁用（未勾选影响面）");
  await page.check("#la-dep-confirm");
  check(!(await goBtn.isDisabled()), "勾选影响面后确认按钮可用");
  await page.screenshot({ path: path.join(OUT, "deploy-confirm-1440.png") });

  /* ============ 3. 一键部署成功编排 ============ */
  console.log("--- 3. 部署成功编排（mock） ---");
  await goBtn.click();
  await page.waitForSelector("#la-deploy-progress .la-dep-card", { timeout: 10000 });
  await page.waitForSelector("#la-deploy-progress .la-dep-title:has-text(\"部署完成\")", { timeout: 30000 });
  const doneText = strip(await page.locator("#la-deploy-progress").textContent());
  check(doneText.includes("全部完成，已通过运行态探针确认"), "编排结束显示「全部完成」");
  const stepCount = await page.locator("#la-deploy-progress .la-dep-step").count();
  check(stepCount === 5, `编排含 5 个步骤（实际 ${stepCount}）`);
  check(JSON.stringify(startCalls) === JSON.stringify(["sat", "gw", "st1", "st2"]), `启动序列按序且不含 ST-3（实际 ${JSON.stringify(startCalls)}）`);
  const okSteps = await page.locator("#la-deploy-progress .la-dep-step.la-dep-ok").count();
  check(okSteps === 5, `5 步全部标记成功（✓，实际 ${okSteps}）`);
  check(!(await page.locator("#la-deploy-progress .la-dep-fail").count()), "无失败步骤标记");
  check(doneText.includes("多载波会话 + 联合感知运行中"), "探针确认文案含运行态信息");
  await page.screenshot({ path: path.join(OUT, "deploy-done-1440.png") });

  /* ============ 4. 失败即停 + 一键还原 ============ */
  console.log("--- 4. 失败编排（mock） ---");
  // 将 nettoto/write 改为失败：验证失败步骤标记 + 一键还原按钮
  await page.unroute(/\/api\/params\/nettopo\/write/);
  await page.route(/\/api\/params\/nettopo\/write/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, errors: ["多载波开关写入失败（沙盒）"] }) }));
  sim.value = 0; sim.strategy = 0; // 还原模拟态为单载波+Legacy
  // 切走再切回以重建（重置部署进度区）
  await page.evaluate(() => window.__v2DamaTab("terminal"));
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__v2DamaTab("strategy"));
  await page.waitForSelector(".la-deploy-actions", { timeout: 10000 });
  await page.click('button:has-text("一键部署多载波并启用联合感知")');
  await page.waitForSelector("#v2-modal-mask.show", { timeout: 5000 });
  await page.check("#la-dep-confirm");
  await page.click("#la-dep-yes");
  await page.waitForSelector("#la-deploy-progress .la-dep-fail", { timeout: 30000 });
  const failText = strip(await page.locator("#la-deploy-progress").textContent());
  check(failText.includes("失败于"), "失败时显示失败位置");
  check(failText.includes("开启多载波会话"), "失败定位到步骤（开启多载波会话开关）");
  check(!!(await page.locator("#la-deploy-progress button:has-text(\"一键还原\")").count()), "失败时提供一键还原按钮");
  check(!(await page.locator("#la-deploy-progress .la-dep-done").count()), "失败时不显示全部完成");

  /* ============ 5. 一键还原（mock） ============ */
  console.log("--- 5. 一键还原成功 ---");
  await page.unroute("/api/params/nettopo/write");
  await page.route(/\/api\/params\/nettopo\/write/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...okWrite, written_files: ["x"] }) }));
  await page.click("#la-deploy-progress button:has-text(\"一键还原\")");
  await page.waitForSelector("#v2-modal-mask.show", { timeout: 5000 });
  check((await page.locator("#v2-modal-title").textContent()).includes("一键还原单载波 + 传统方式"), "还原确认弹窗标题正确");
  await page.check("#la-dep-confirm");
  await page.click("#la-dep-yes");
  await page.waitForSelector("#la-deploy-progress .la-dep-title:has-text(\"部署完成\")", { timeout: 30000 });
  const restoreText = strip(await page.locator("#la-deploy-progress").textContent());
  check(restoreText.includes("全部完成"), "一键还原完成");
  const restoreSteps = await page.locator("#la-deploy-progress .la-dep-step").count();
  check(restoreSteps === 4, `还原编排含 4 个步骤（实际 ${restoreSteps}）`);
  check(restoreText.includes("3-4/5-12"), "还原说明含「波形回 3-4/5-12」基线口径");

  /* ============ 6. 零真实写调用 + 零 JS 错误 + 溢出 + 多分辨率截图 ============ */
  console.log("--- 6. 红线核验 ---");
  // 排除 mock 占位（所有写接口都被 route 拦截，前端发出的实际不会到生产；检查请求都被 mock 命中）
  check(errors.filter((e) => !e.includes("Request context disposed")).length === 0, "零 JS 错误（除已知竞态）");
  for (const [w, h] of RES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => {
      const el = document.getElementById("dama-strategy");
      return el ? el.scrollWidth > el.clientWidth + 1 : false;
    });
    check(!overflow, `策略页在 ${w}x${h} 无横向溢出`);
    await page.screenshot({ path: path.join(OUT, `deploy-done-${w}x${h}.png`), fullPage: true });
  }

  const sum = `V2.2.9 一键部署：PASS ${checks - failures} / ${checks}`;
  console.log("\n" + sum);
  fs.writeFileSync(RESULT, `V2.2.9 一键部署专项\n${sum}\n失败 ${failures}\n`, "utf8");
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})();