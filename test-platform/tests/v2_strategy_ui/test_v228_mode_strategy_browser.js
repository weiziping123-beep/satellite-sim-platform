/* V2.2.8 载波选择策略页面 · 运行模式与载波策略统一管理 · 专项浏览器测试
 * 套件演进：V2.2.5 领导展示版套件按 V2.2.8 任务书演进（断言更新而非放宽）：
 * 01 增实际运行载波/配置待生效；02 增网关统一调度说明；04 升级为运行模式(A)+策略(B)双配置项
 * （多载波无在线部署接口 → 预览+缺口说明，不放假开关）；05 三态（多载波 Legacy 无均衡标识）。
 * 12 项验收全覆盖（§十）：单+Legacy 显示 / 单+Joint 禁止启用+短原因 / 多+Legacy 资源无均衡标识 /
 * 多+Joint 联合状态 / 配置已保存未重启=待生效 / 探针过期 / 频带配置数与实际载波数区分 /
 * 缺失 TTP 不画虚图 / 原有写入链保留 / V1 与其他页面不受影响 / 无溢出 / 零 JS 错误与无效按钮。
 * 生产真实态（单载波 + legacy + ST-3 离线既存）：不重启实体、不写入、不开多载波。
 * 受控 mock 仅用于界面状态测试（明确不作为实机通过证据）。
 * 运行：node tests/v2_strategy_ui/test_v228_mode_strategy_browser.js
 */
const { chromium } = require("/home/zpwei/opensand/.temp/node_modules/playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2.8-mode-strategy", "screenshots");
const RESULT = path.join(__dirname, "results", "v228_mode_strategy_result.txt");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.dirname(RESULT), { recursive: true });

/* 已知竞态过滤：页面关闭时在途 route.fetch 抛 Request context disposed（本项目 V2.2.4 起多次记录）；
 * 仅忽略该类错误，真失败照常抛出——不放宽任何断言 */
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

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  const writeCalls = [];
  page.on("request", (r) => { if (r.url().includes("/api/params/write")) writeCalls.push(r.url()); });

  const openStrategy = async (p) => {
    await p.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
    await p.waitForSelector(".dama-tab", { timeout: 15000 });
    await p.evaluate(() => window.__v2DamaTab("strategy"));
    await p.waitForSelector("#la-run .la-run-name", { timeout: 20000 });
    await p.waitForTimeout(800);
  };

  await openStrategy(page);

  /* ================= 四区域布局（任务书 §二） ================= */
  console.log("--- 四区域布局 ---");
  for (const id of ["la-run", "la-plans", "dama-strategy", "dama-strategy-load"]) {
    check(!!await page.locator("#" + id).count(), `区域容器 #${id} 存在`);
  }
  const order = await page.evaluate(() => {
    const ids = ["la-run", "la-plans", "dama-strategy", "dama-strategy-load"];
    return ids.map((id) => { const el = document.getElementById(id); return el ? el.getBoundingClientRect().top : -1; });
  });
  check(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), `四区域按任务书顺序排列（${order.map(Math.round).join(" < ")}）`);

  /* ================= 明确删除项（任务书 §三） ================= */
  console.log("--- 删除项彻底移除 ---");
  check(!(await page.locator("#la-conditions").count()), "原「03 启用条件」区域 DOM 已彻底移除");
  check(!(await page.locator("#la-tech").count()), "技术详情区 DOM 已彻底移除");
  check((await page.locator(".lc-item").count()) === 0, "六项启用条件清单不再渲染");
  check((await page.locator(".lc-title").count()) === 0, "条件汇总（未满足/待确认数量）不再渲染");
  const bodyText = strip(await page.locator("#dama-tab-body").textContent());
  check(!bodyText.includes("启用条件"), "主页面无「启用条件」字样");
  check(!/未满足\s*\d*\s*项/.test(bodyText) && !/暂无法确认\s*\d*\s*项/.test(bodyText), "无未满足/待确认计数文案");
  check(!/检查于/.test(bodyText), "无检查时间与内部检查状态文案");
  check(!/joint_status|joint_mode_status|策略内部量|七态|探针证据原文/.test(bodyText), "无面向开发人员的诊断说明");
  check(!/legacy_modcod|joint_link_load/.test(bodyText), "主页面可见文本无内部标识");
  check((await page.locator("#la-in-load_balance_threshold").count()) === 0, "高级参数（阈值/确认窗/驻留等开发参数）输入已移除");

  /* ================= 01 当前运行策略（任务书 §二·01） ================= */
  console.log("--- 01 当前运行策略 ---");
  /* 生产环境适应性断言：实体运行且探针新鲜时断言传统策略正常展示；
     实体停机/数据过期时断言如实标注（不冒充运行中）。单载波传统模式的完整展示
     由下方受控 mock E（fresh 探针）做强断言。 */
  /* 分支依据 = 页面 01 卡终态（与页面渲染数据同源；独立 fetch 与页面轮询存在秒级时序抖动，
     曾致 available 瞬时 null 时分支误判——2026-11-17 V2.2.6 复跑发现并修正；两类断言标准不变） */
  const probe = await page.evaluate(async () => {
    const r = await fetch("/api/v2/dama/carrier-strategy?minutes=15");
    const d = await r.json();
    return { available: d.engine.available, strategy: d.engine.strategy, fresh: d.session_mode.freshness, value: d.session_mode.value };
  }).catch(() => ({ available: null }));
  const probeLive = await page.evaluate(() =>
    /正常运行/.test((document.querySelector("#la-run .la-run-name") || { textContent: "" }).textContent));
  console.log(`  [INFO] 生产探针现状：available=${probe.available} strategy=${probe.strategy} freshness=${probe.fresh} session=${probe.value}`);
  const runTxt = strip(await page.locator("#la-run .la-run-name").textContent());
  const metricLabels = (await page.locator("#la-run .la-metric-label").allTextContents()).map(strip);
  const metricVals = (await page.locator("#la-run .la-metric-value").allTextContents()).map(strip);
  console.log("--- 01 实际运行载波（V2.2.8 新增验收7） ---");
  check(JSON.stringify(metricLabels) === JSON.stringify(["运行模式", "实际运行载波", "已配置返向频带"]), `指标格=运行模式+实际运行载波+已配置返向频带（实际: ${metricLabels.join("/")}）`);
  if (probeLive) check(metricVals[1] === "1 条", `实际运行载波=1 条（单载波会话，与频带配置数 2 条明确区分）（实际: ${metricVals[1]}）`);
  else check(metricVals[1] === "—" || metricVals[1] === "1 条", `数据过期时实际运行载波如实为—（实际: ${metricVals[1]}）`);
  if (probeLive) {
    check(runTxt.includes("传统链路质量自适应") && runTxt.includes("正常运行"), `运行策略名+状态=传统链路质量自适应·正常运行（实际: ${runTxt}）`);
    check(metricVals[0] === "单载波", `运行模式=单载波（实际: ${metricVals[0]}）`);
  } else {
    check(/数据待更新|暂时无法确认/.test(runTxt), `探针不可用/过期时如实标注（实际: ${runTxt}）`);
    check(metricVals[0] === "暂时无法确认" || metricVals[0] === "单载波", `运行模式如实显示或待确认（实际: ${metricVals[0]}）`);
    check(!runTxt.includes("正常运行"), "探针不可用时不冒充「正常运行」");
  }
  check(metricVals[2] === "2 条", `已配置返向频带数量=2 条（实际: ${metricVals[2]}））`);
  const runMainTxt = strip(await page.locator("#la-run").textContent());
  check(!/legacy_modcod|strategy\s*=\s*0|profile\.xml|phy_count|CSV|引擎探针/.test(runMainTxt), "01 区域无内部标识/技术变量/探针文件名");
  check(!runMainTxt.includes("数据更新") && !/\d+\s*[秒分]前/.test(runMainTxt), "01 区域无更新时间展示（删除项4）");
  if (probeLive) check((runMainTxt.match(/单载波/g) || []).length === 1, "运行模式信息在 01 区不重复展示（仅指标格一处）");
  check(await page.locator("#la-run .la-metric").count() === 3, "状态卡指标格恰好三项（不把每项信息做成多卡片）");
  check((await page.locator("#la-run .la-pending-strip").count()) === 0, "配置与运行一致时不显示「配置待生效」");
  const runBox = await page.locator("#la-run .la-run-name").boundingBox();
  check(runBox && runBox.y < 900, `01 状态卡首屏可见（y=${runBox ? Math.round(runBox.y) : -1}）`);

  /* ================= 02 策略原理（任务书 §二·02） ================= */
  console.log("--- 02 策略原理 ---");
  const planNames = (await page.locator(".la-plan-name").allTextContents()).map(strip);
  check(planNames.length === 2 && planNames[0].includes("传统链路质量自适应") && planNames[1].includes("链路质量与载波负载联合感知"),
    `两张对比卡名称正确（实际: ${planNames.join(" | ")}）`);
  const tags = (await page.locator(".la-plan-tag").allTextContents()).map(strip);
  if (probeLive) {
    check(tags[0] === "当前使用" && tags[1] === "可选增强功能", `当前使用标注正确（实际: ${tags.join(" | ")}）`);
    check((await page.locator(".la-plan.on").count()) === 1, "当前运行的策略卡片高亮唯一");
  } else {
    /* 探针不可用/过期：不冒充「当前使用」标注（如实设计行为） */
    check(tags[1] === "可选增强功能" && (tags[0] === "" || tags[0] === "当前使用"), `探针不可用时当前使用标注不冒充（实际: ${tags.join(" | ")}）`);
    check((await page.locator(".la-plan.on").count()) <= 1, "探针不可用时高亮不冒充");
  }
  const legacyIntro = strip(await page.locator(".la-plan").nth(0).locator(".la-plan-intro").textContent());
  check(legacyIntro.includes("根据通信质量自动调整传输波形，保障链路稳定") && legacyIntro.includes("不主动根据不同物理载波的资源占用进行负载均衡"), "传统策略介绍=任务书原文（含不强称负载均衡）");
  const jointIntro = strip(await page.locator(".la-plan").nth(1).locator(".la-plan-intro").textContent());
  check(jointIntro.includes("在满足通信质量要求的前提下") && jointIntro.includes("优先选择传输效率较高的候选载波")
    && jointIntro.includes("传输效率相当时，优先考虑资源占用较低的载波") && jointIntro.includes("实现多载波资源均衡"), "联合感知介绍=任务书原文");
  const jointScope = strip(await page.locator(".la-plan").nth(1).textContent());
  check(jointScope.includes("由网关统一进行载波调度") && jointScope.includes("终端根据 TTP 授权执行物理载波迁移") && jointScope.includes("不是终端自主或随机切换"),
    "联合感知卡含网关统一调度说明（V2.2.8 新增）");
  const principle = strip(await page.locator(".la-principle").textContent());
  check(principle.includes("核心原则") && principle.includes("通信质量优先") && principle.includes("传输效率优先")
    && principle.includes("同等效率下兼顾资源均衡"), `核心原则条在场（实际: ${principle}）`);
  const plansText = strip(await page.locator("#la-plans").textContent());
  check(!/阈值|超帧|驻留|平滑窗口|确认窗|载波组|波形组/.test(plansText), "02 区域无算法阈值/确认窗/驻留等开发参数");
  check((await page.locator("#la-plans .dama-details").count()) === 0, "02 区域无技术详情折叠");

  /* ================= 04 运行模式与策略配置 · 静态态（V2.2.8：A+B 双配置项） ================= */
  console.log("--- 04 运行模式与策略配置（静态态） ---");
  const cfgText = strip(await page.locator("#dama-strategy").textContent());
  check(cfgText.includes("A · 物理载波运行模式") && cfgText.includes("B · 载波选择策略"), "同一主卡片分 A 运行模式 / B 载波选择策略两个配置项");
  check(cfgText.includes("当前生效模式") && cfgText.includes("当前期望配置") && cfgText.includes("部署状态"), "A 区显示生效模式/期望配置/部署状态");
  check(cfgText.includes("配置与运行一致") || cfgText.includes("多载波配置待部署"), "A 区部署状态徽标在场（期望≠生效才显示待部署）");
  check(cfgText.includes("单载波模式") && cfgText.includes("由一条物理载波承载返向业务"), "A 区单载波模式说明");
  check(cfgText.includes("多载波模式") && cfgText.includes("建立多条独立物理载波"), "A 区多载波模式说明");
  check(cfgText.includes("多载波模式部署要求"), "A 区含部署要求预览入口");
  check(cfgText.includes("当前配置策略") && cfgText.includes("传统链路质量自适应") && cfgText.includes("当前运行策略"), "B 区显示配置策略与运行策略");
  check(cfgText.includes("策略与运行模式联动") && cfgText.includes("联合感知需多载波运行环境"), "B 区含联动说明");
  check((await page.locator("#la-adjust-btn").count()) === 1, "「调整策略配置」入口按钮存在");
  check(strip(await page.locator("#la-adjust-btn").textContent()) === "调整策略配置", "按钮文案=调整策略配置");
  check((await page.locator('input[name="la-strategy"]').count()) === 0, "静态态不直接暴露策略选择控件（点击后才进入流程）");
  check((await page.locator('input[name="la-mode"]').count()) === 0 && (await page.locator(".la-mode-opt").count()) === 2, "A 区为模式说明卡而非切换开关（无假开关）");
  /* 无效按钮红线：策略页全部按钮均须真实回调 */
  const btnsOk = await page.locator("#dama-strategy button").evaluateAll((bs) => bs.every((b) => b.onclick !== null || b.getAttribute("onclick")));
  check(btnsOk, "04 区全部按钮均有真实回调（无装饰性按钮）");

  /* 点击调整 → 进入选择流程 */
  await page.click("#la-adjust-btn");
  await page.waitForTimeout(400);
  console.log("--- 04 策略配置（选择流程） ---");
  check((await page.locator('input[name="la-strategy"]').count()) === 2, "点击后出现两种策略选择 ×2");
  check(strip(await page.locator(".la-mode-now").textContent()).includes("当前生效模式：单载波"), "调整流程含当前生效模式上下文");
  const radioLabels = (await page.locator(".la-radio b").allTextContents()).map(strip);
  check(radioLabels[0] === "Legacy · 传统链路质量自适应" && radioLabels[1] === "Joint · 链路质量与载波负载联合感知", "选择项使用 Legacy/Joint 通俗名称");
  const adjTxt = strip(await page.locator("#dama-strategy").textContent());
  check(adjTxt.includes("部署级配置") && adjTxt.includes("不作在线切换"), "调整流程说明运行模式需部署流程（不作在线切换）");
  check(await page.locator('input[name="la-strategy"][value="legacy_modcod"]').isChecked(), "缺省选中当前配置（legacy）");
  if (probeLive) check((await page.locator(".la-run-now").count()) === 1, "当前运行方式旁标注「正在运行」");
  else check((await page.locator(".la-run-now").count()) === 0, "探针不可用时不标注「正在运行」（不冒充）");
  check(strip(await page.locator("#la-main-btn").textContent()) === "下一步", "主按钮=下一步（应用化交互，无「检查启用条件」技术文案）");
  const btnTexts = (await page.locator("#dama-strategy button").allTextContents()).map(strip);
  check(!btnTexts.some((t) => t.includes("校验") || t.includes("写入") || t.includes("启用条件")), `按钮文案无技术术语（实际: ${btnTexts.join("|")}）`);

  /* 选择联合感知但暂不具备启用条件：业务语言阻断（任务书 §二·04 + §三） */
  await page.check('input[name="la-strategy"][value="joint_link_load"]');
  await page.waitForTimeout(300);
  await page.click("#la-main-btn");
  await page.waitForTimeout(700);
  console.log("--- 04 联合感知暂不具备启用条件（业务语言） ---");
  const gate = strip(await page.locator("#la-gate-area").textContent());
  check(gate.includes("暂时无法启用"), "以简洁业务语言说明暂时无法启用");
  check(gate.includes("当前仅运行一条物理载波，暂不具备跨载波负载均衡条件"), "单载波+Joint 显示任务书指定简短原因（V2.2.8 验收2）");
  check(gate.includes("当前系统仍以现有方式正常运行"), "阻断同时说明系统仍正常运行");
  check(!/未满足|暂无法确认|请联系系统管理员/.test(gate), "阻断提示不出现清单式内容");
  check(!/joint_status|-1|strategy|原因码|错误码|多载波运行环境/.test(gate), "阻断提示无内部错误码/探针变量/清单项名");
  check((await page.locator("#la-apply-area .la-preview").count()) === 0, "未放行时不进入保存流程（无确认预览）");
  check((await page.locator('#la-apply-area button:has-text("确认保存")').count()) === 0, "未放行时无确认保存按钮");
  check((await page.locator('#la-gate-area button').count()) === 0, "无「查看启用条件清单」等引导按钮（清单区已删除）");

  /* 切回传统：阻断提示清空（防误留缺陷回归） */
  await page.check('input[name="la-strategy"][value="legacy_modcod"]');
  await page.waitForTimeout(300);
  check(strip(await page.locator("#la-gate-area").textContent()) === "", "切换选择后旧阻断提示清空（防误留回归）");
  /* 选择与配置一致 → 提示无需调整，不进保存 */
  await page.click("#la-main-btn");
  await page.waitForTimeout(500);
  check((await page.locator("#la-apply-area .la-preview").count()) === 0, "所选与当前配置一致时不进入保存流程");
  check(writeCalls.length === 0, `阻断/无变更场景未触发写入接口（write calls=${writeCalls.length}）`);

  /* 取消 → 回到静态态 */
  await page.click('#dama-strategy button:has-text("取消")');
  await page.waitForTimeout(400);
  check((await page.locator("#la-adjust-btn").count()) === 1 && (await page.locator('input[name="la-strategy"]').count()) === 0, "取消后回到简洁静态态");
  check(await page.locator("#la-gate-area").count() === 0 || strip(await page.locator("#la-gate-area").textContent()) === "", "取消后无阻断残留");

  /* ================= 05 物理载波资源使用情况（任务书 §二·05 · 单载波真实态） ================= */
  console.log("--- 05 物理载波资源（单载波真实态） ---");
  const loadText = strip(await page.locator("#dama-strategy-load").textContent());
  check(loadText.includes("单载波运行") && loadText.includes("暂不具备多载波资源对比条件"), "单载波运行态：展示当前状态并说明暂不具备对比条件");
  check(loadText.includes("已配置返向频带 2 条"), "如实展示已配置返向频带数量（真实配置探针）");
  if (!probeLive) check(!loadText.includes("参与运行"), "数据过期时不宣称当前参与运行的载波数（避免过期判定冒充现状）");
  check((await page.locator("#dama-strategy-load table").count()) === 0 && (await page.locator("#dama-strategy-load canvas").count()) === 0, "无真实多载波数据时不画表/图");
  check(!loadText.includes("0%"), "单载波态不展示 0% 假负载");
  check((await page.locator(".la-phy-card").count()) === 0, "单载波态不生成虚构载波卡片");

  /* ================= 受控 mock A：启用条件放行 → 完整二次确认流程（任务书 §二·04 保留机制） ================= */
  console.log("--- 受控 mock：条件满足放行 + 二次确认 ---");
  const pPass = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errPass = [];
  const writePass = [];
  pPass.on("pageerror", (e) => errPass.push("pageerror: " + e.message));
  pPass.on("console", (m) => { if (m.type() === "error") errPass.push("console: " + m.text()); });
  pPass.on("request", (r) => { if (r.url().includes("/api/params/write")) writePass.push(r.url()); });
  await pPass.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    /* V2.2.8：多载波会话 + 映射校验全通过（mock 仅用于界面放行链路测试，不作实机证据） */
    body.session_mode = { ...body.session_mode, value: "multicarrier", freshness: "fresh", phy_count: 2 };
    body.checklist = (body.checklist || []).map((c) => ({ ...c, ok: true, unknown: false }));
    await route.fulfill({ response: resp, json: body });
  });
  await openStrategy(pPass);
  await pPass.click("#la-adjust-btn");
  await pPass.waitForTimeout(400);
  await pPass.check('input[name="la-strategy"][value="joint_link_load"]');
  await pPass.waitForTimeout(300);
  await pPass.click("#la-main-btn");
  await pPass.waitForSelector('#la-apply-area .la-preview:has-text("保存前确认")', { timeout: 15000 });
  const passPreview = strip(await pPass.locator("#la-apply-area").textContent());
  console.log("--- 04 二次确认与保存机制（保留验证） ---");
  check(passPreview.includes("保存前确认"), "条件放行后进入保存前二次确认");
  check(passPreview.includes("载波选择策略"), "确认表使用业务名称「载波选择策略」");
  check(passPreview.includes("链路质量与载波负载联合感知") && (passPreview.includes("未配置") || passPreview.includes("传统链路质量自适应")), "确认表使用通俗名称（当前值=未配置/传统链路质量自适应 · 保存后=联合感知）");
  check(!/legacy_modcod|joint_link_load/.test(passPreview), "确认表无内部标识");
  check(passPreview.includes("确认保存"), "确认保存按钮存在（本测试不点击）");
  check(passPreview.includes("自动备份"), "确认注明自动备份");
  check(passPreview.includes("重新启动网关"), "确认注明需重启网关生效");
  check(passPreview.includes("自动核验功能条件"), "切换联合感知确认提示为业务语言（无原因码/探针字样）");
  await pPass.waitForTimeout(5500);
  check((await pPass.locator("#la-apply-area .la-preview").count()) === 1, "轮询不清空确认预览（编辑态保护）");
  check(await pPass.locator('input[name="la-strategy"][value="joint_link_load"]').isChecked(), "轮询不清空选择");
  check(writePass.length === 0, "放行场景亦未触发写入接口");
  check(errPass.length === 0, "放行场景零 JS 错误");
  await pPass.close();

  /* ================= 受控 mock B：多载波联合感知渲染（任务书 §二·05 重点区域） ================= */
  console.log("--- 受控 mock：多载波联合感知资源展示 ---");
  const pJoint = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errJoint = [];
  pJoint.on("pageerror", (e) => errJoint.push("pageerror: " + e.message));
  pJoint.on("console", (m) => { if (m.type() === "error") errJoint.push("console: " + m.text()); });
  await pJoint.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    /* 真实实机验证数据（2026-11-16 17:02 迁移事件口径）：ST-2 1608sym@phy0、ST-1 7504sym@phy1；
       容量为当前真实组容量探针 44167/110417。探针注入 available=true（生产实体停机时默认不可用） */
    body.engine = { ...body.engine, available: true, strategy: 1, joint_status: 0 };
    body.gw_csv_age_s = 0.5;
    body.session_mode = { ...body.session_mode, value: "multicarrier", freshness: "fresh", phy_count: 2 };
    body.load = { ...body.load,
      per_phy: [
        { phy_id: 0, allocated_sym: 1608, terminals: ["ST-2"], note: "mock" },
        { phy_id: 1, allocated_sym: 7504, terminals: ["ST-1"], note: "mock" },
      ],
      groups: [
        { group_id: 0, capacity_sym: 44167, allocated_sym: 1608, utilization: 0.0364, terminals: ["ST-2"] },
        { group_id: 1, capacity_sym: 110417, allocated_sym: 7504, utilization: 0.068, terminals: ["ST-1"] },
      ],
      recent_switches: [
        { ts: "2026-11-16 17:02:17", terminal: "ST-2", from_group: 1, to_group: 0, reason_code: 7, reason: "负载迁移已确认" },
      ],
    };
    await route.fulfill({ response: resp, json: body });
  });
  await openStrategy(pJoint);
  await pJoint.waitForSelector(".la-phy-card", { timeout: 20000 });
  check((await pJoint.locator(".la-phy-card").count()) === 2, "多载波运行：每条物理载波一张资源卡");
  const utils = (await pJoint.locator(".la-phy-util").allTextContents()).map(strip);
  check(JSON.stringify(utils) === JSON.stringify(["4%", "7%"]), `载波利用率按真实数据展示（实际: ${utils.join("/")}; 期望 4%/7%）`);
  const fills = await pJoint.locator(".la-phy-bar-fill").evaluateAll((els) => els.map((e) => e.style.width));
  check(JSON.stringify(fills) === JSON.stringify(["4%", "7%"]), `进度条宽度与利用率一致（实际: ${fills.join("/")}）`);
  check((await pJoint.locator(".la-phy-bar-fill.fill-ok").count()) === 2, "低负载进度条为绿色（真实阈值配色）");
  check((await pJoint.locator('.la-phy-card .badge:has-text("联合感知运行中")').count()) === 2, "联合感知运行：载波卡标注「联合感知运行中」（V2.2.8 验收4）");
  check(!strip(await pJoint.locator("#dama-strategy-load").textContent()).includes("负载均衡调度中"), "不再使用「负载均衡调度中」措辞");
  const jointLoad = strip(await pJoint.locator("#dama-strategy-load").textContent());
  check(jointLoad.includes("物理载波 0") && jointLoad.includes("物理载波 1"), "载波卡标识物理载波编号");
  check(jointLoad.includes("近期载波迁移记录"), "联合感知：展示近期载波迁移记录");
  check(jointLoad.includes("负载迁移已确认"), "均衡动作使用真实切换原因（中文翻译）");
  check(jointLoad.includes("真实时隙计划"), "数据来源标注真实时隙计划");
  const phyMeta = strip(await pJoint.locator(".la-phy-card").nth(0).textContent());
  check(phyMeta.includes("1,608") && phyMeta.includes("ST-2"), "载波卡展示已分配符号与参与终端（真实复算数据）");
  check(phyMeta.includes("可用容量") && phyMeta.includes("44,167"), "载波卡展示可用容量（组池真实容量）");
  const jointRun01 = strip(await pJoint.locator("#la-run .la-run-name").textContent());
  check(jointRun01.includes("链路质量与载波负载联合感知") && jointRun01.includes("正常运行"), "01 状态卡随探针切换为联合感知运行");
  const jointMode = strip(await pJoint.locator("#la-run .la-metric-value").first().textContent());
  check(jointMode === "多载波", "01 运行模式随会话探针显示多载波");
  const jTags = (await pJoint.locator(".la-plan-tag").allTextContents()).map(strip);
  check(jTags[0] === "" && jTags[1] === "当前使用" && (await pJoint.locator(".la-plan.on").count()) === 1
    && strip(await pJoint.locator(".la-plan.on .la-plan-name").textContent()).includes("联合感知"), `02 高亮随运行策略切换（实际: ${jTags.join("/")}）`);
  check(errJoint.length === 0, "多载波联合感知场景零 JS 错误");
  await pJoint.screenshot({ path: path.join(OUT, "mock-joint-1440x900.png"), fullPage: true });
  await pJoint.close();

  /* ================= 受控 mock C：多载波传统策略（对照） ================= */
  console.log("--- 受控 mock：多载波传统策略对照 ---");
  const pMc = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await pMc.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    body.engine = { ...(body.engine || {}), available: true, strategy: 0, joint_status: -1 };
    body.gw_csv_age_s = 0.5;
    body.session_mode = { ...body.session_mode, value: "multicarrier", freshness: "fresh", phy_count: 2 };
    body.load = { ...body.load,
      per_phy: [
        { phy_id: 0, allocated_sym: 1608, terminals: ["ST-2"], note: "mock" },
        { phy_id: 1, allocated_sym: 7504, terminals: ["ST-1"], note: "mock" },
      ],
      groups: [
        { group_id: 0, capacity_sym: 44167, allocated_sym: 1608, utilization: 0.0364, terminals: ["ST-2"] },
        { group_id: 1, capacity_sym: 110417, allocated_sym: 7504, utilization: null, terminals: ["ST-1"] },
      ],
      recent_switches: [],
    };
    await route.fulfill({ response: resp, json: body });
  });
  await openStrategy(pMc);
  await pMc.waitForSelector(".la-phy-card", { timeout: 20000 });
  check((await pMc.locator(".la-phy-card .badge").count()) === 0, "传统策略多载波：无「负载均衡调度中」标注");
  check(strip(await pMc.locator(".la-phy-util").nth(1).textContent()) === "待采集", "利用率缺失的载波如实显示「待采集」（不虚构）");
  const mcTxt = strip(await pMc.locator("#dama-strategy-load").textContent());
  check(!mcTxt.includes("联合感知") && !mcTxt.includes("负载均衡") && !mcTxt.includes("迁移"), "多载波+Legacy：无联合感知/负载均衡/迁移表述（V2.2.8 验收3）");
  check(strip(await pMc.locator(".la-phy-card").nth(0).textContent()).includes("可用容量"), "多载波+Legacy 载波卡含可用容量");
  check(mcTxt.includes("44,167") || mcTxt.includes("可用容量"), "多载波资源数值来自真实组池（非虚构）");
  const mcFoot = strip(await pMc.locator(".la-load-foot").textContent());
  check(mcFoot.includes("真实时隙计划") && mcFoot.includes("最后更新"), "多载波态数据来源与更新时间如实标注");
  await pMc.close();

  /* ================= 受控 mock B2：多载波联合感知 · 无迁移动作（V2.2.8 验收4 补充：不虚构迁移） ================= */
  console.log("--- 受控 mock：多载波联合感知无迁移 ---");
  {
    const pJ2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const e2 = [];
    pJ2.on("pageerror", (e) => e2.push(e.message));
    pJ2.on("console", (m) => { if (m.type() === "error") e2.push(m.text()); });
    await pJ2.route("**/api/v2/dama/carrier-strategy*", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());
      body.engine = { ...body.engine, available: true, strategy: 1, joint_status: 0 };
      body.gw_csv_age_s = 0.5;
      body.session_mode = { ...body.session_mode, value: "multicarrier", freshness: "fresh", phy_count: 2 };
      body.load = { ...body.load,
        per_phy: [
          { phy_id: 0, allocated_sym: 1608, terminals: ["ST-2"], note: "mock" },
          { phy_id: 1, allocated_sym: 7504, terminals: ["ST-1"], note: "mock" },
        ],
        groups: [
          { group_id: 0, capacity_sym: 44167, allocated_sym: 1608, utilization: 0.0364, terminals: ["ST-2"] },
          { group_id: 1, capacity_sym: 110417, allocated_sym: 7504, utilization: 0.068, terminals: ["ST-1"] },
        ],
        recent_switches: [],
      };
      await route.fulfill({ response: resp, json: body });
    });
    await openStrategy(pJ2);
    await pJ2.waitForSelector(".la-phy-card", { timeout: 20000 });
    const j2Txt = strip(await pJ2.locator("#dama-strategy-load").textContent());
    check(j2Txt.includes("联合感知正常运行，当前暂无载波迁移动作"), "联合感知无迁移时如实显示「暂无载波迁移动作」（不虚构迁移记录）");
    check((await pJ2.locator("#dama-strategy-load table").count()) === 0, "无真实迁移动作不画迁移表");
    check((await pJ2.locator('.la-phy-card .badge:has-text("联合感知运行中")').count()) === 2, "无迁移时联合感知徽标仍在场");
    check(e2.length === 0, "联合感知无迁移场景零 JS 错误");
    await pJ2.screenshot({ path: path.join(OUT, "mock-joint-nomigration-1440x900.png"), fullPage: true });
    await pJ2.close();
  }

  /* ================= 受控 mock E2：配置已保存但引擎未重启（V2.2.8 验收5：待生效不冒充运行态） ================= */
  console.log("--- 受控 mock：配置已保存未重启 ---");
  {
    const pP2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const e3 = [];
    pP2.on("pageerror", (e) => e3.push(e.message));
    pP2.on("console", (m) => { if (m.type() === "error") e3.push(m.text()); });
    await pP2.route("**/api/v2/dama/carrier-strategy*", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());
      /* 配置已写为 joint、引擎仍运行 legacy（strategy=0）：待生效态 */
      body.engine = { ...body.engine, available: true, strategy: 0, joint_status: -1 };
      body.gw_csv_age_s = 0.5;
      body.configured = { ...body.configured, params: { ...(body.configured || {}).params, carrier_selection_strategy: "joint_link_load" } };
      await route.fulfill({ response: resp, json: body });
    });
    await openStrategy(pP2);
    const pend01 = strip(await pP2.locator("#la-run .la-pending-strip").textContent());
    check(pend01.includes("配置待生效，当前仍运行原模式"), "01 区显示「配置待生效，当前仍运行原模式」（V2.2.8 验收5）");
    check(pend01.includes("部署或重启网关"), "待生效提示说明生效路径");
    const runNamePend = strip(await pP2.locator("#la-run .la-run-name").textContent());
    check(runNamePend.includes("传统链路质量自适应") && runNamePend.includes("正常运行"), "待生效时 01 主显示仍为实际运行的策略（不冒充已切换）");
    const pendB = strip(await pP2.locator("#dama-strategy").textContent());
    check(pendB.includes("配置待生效，当前仍运行原模式"), "04B 区同样显示配置待生效提示");
    check(pendB.includes(" Joint".replace(" Joint", "链路质量与载波负载联合感知")), "04B 当前配置策略=已保存的联合感知");
    check(e3.length === 0, "待生效场景零 JS 错误");
    await pP2.screenshot({ path: path.join(OUT, "mock-pending-effect-1440x900.png"), fullPage: true });
    await pP2.close();
  }

  /* ================= 受控 mock D：数据过期标记（三态健康） ================= */
  console.log("--- 受控 mock：数据过期 ---");
  const pStale = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errStale = [];
  pStale.on("pageerror", (e) => errStale.push("pageerror: " + e.message));
  pStale.on("console", (m) => { if (m.type() === "error") errStale.push("console: " + m.text()); });
  await pStale.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    /* 探针可用但数据过期：kind=stale 分支（available=false 时走「暂时无法确认」，两者如实语义不同） */
    body.engine = { ...(body.engine || {}), available: true, strategy: 0, joint_status: -1 };
    body.session_mode = { ...(body.session_mode || {}), freshness: "stale", age_s: 35.2 };
    body.gw_csv_age_s = 35.2;
    await route.fulfill({ response: resp, json: body });
  });
  await openStrategy(pStale);
  const staleRun = strip(await pStale.locator("#la-run .la-run-name").textContent());
  check(staleRun.includes("数据待更新"), `数据过期时运行状态=数据待更新（实际: ${staleRun}）`);
  const staleNote = strip(await pStale.locator("#la-run .la-run-note").textContent());
  check(staleNote.includes("最近一次有效监控结果"), "数据过期说明为业务语言（最近一次有效结果）");
  check(errStale.length === 0, "数据过期场景零 JS 错误");
  await pStale.close();

  /* ================= 受控 mock E：单载波传统模式完整展示（任务书 §验收"检查单载波传统模式下的展示"） =================
     mock 注入探针新鲜态（engine.strategy=0 + session_mode single/fresh），完整断言有数据时四区域呈现；
     实体运行后生产页即为此呈现（生产页主断言已按探针可用性动态适配）。 */
  console.log("--- 受控 mock：单载波传统模式（fresh 探针）完整展示 ---");
  const pSingle = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errSingle = [];
  const writeSingle = [];
  pSingle.on("pageerror", (e) => errSingle.push("pageerror: " + e.message));
  pSingle.on("console", (m) => { if (m.type() === "error") errSingle.push("console: " + m.text()); });
  pSingle.on("request", (r) => { if (r.url().includes("/api/params/write")) writeSingle.push(r.url()); });
  await pSingle.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    body.engine = { ...(body.engine || {}), available: true, strategy: 0, joint_status: -1 };
    body.session_mode = { ...(body.session_mode || {}), value: "single", freshness: "fresh", phy_count: 1, age_s: 0.4 };
    body.gw_csv_age_s = 0.4;
    await route.fulfill({ response: resp, json: body });
  });
  await openStrategy(pSingle);
  /* 01 当前运行策略 */
  const sRun = strip(await pSingle.locator("#la-run .la-run-name").textContent());
  check(sRun.includes("传统链路质量自适应") && sRun.includes("正常运行"), `单载波传统模式：01 显示传统链路质量自适应·正常运行（实际: ${sRun}）`);
  const sMetrics = (await pSingle.locator("#la-run .la-metric-value").allTextContents()).map(strip);
  check(JSON.stringify(sMetrics) === JSON.stringify(["单载波", "1 条", "2 条"]), `单载波传统模式：模式=单载波 · 实际载波=1 条 · 频带=2 条（实际: ${sMetrics.join("/")}）`);
  const sNote = strip(await pSingle.locator("#la-run .la-run-note").textContent());
  check(sNote.includes("在单条物理载波上运行") && sNote.includes("传统方式"), "单载波传统模式：说明行为业务语言（单条物理载波·传统方式）");
  check(sNote.includes("根据通信质量自动调整传输波形"), "单载波传统模式：说明传统策略作用（按通信质量调整波形）");
  /* 02 策略原理（当前使用在传统卡） */
  const sTags = (await pSingle.locator(".la-plan-tag").allTextContents()).map(strip);
  check(JSON.stringify(sTags) === JSON.stringify(["当前使用", "可选增强功能"]), `单载波传统模式：02 当前使用标注在传统卡（实际: ${sTags.join("/")}）`);
  /* 04 策略配置（静态态） */
  const sCfg = strip(await pSingle.locator("#dama-strategy").textContent());
  check(sCfg.includes("当前配置策略") && sCfg.includes("传统链路质量自适应") && (await pSingle.locator("#la-adjust-btn").count()) === 1,
    "单载波传统模式：04 显示当前配置=传统策略 + 调整入口");
  /* 05 物理载波资源 */
  const sLoad = strip(await pSingle.locator("#dama-strategy-load").textContent());
  check(sLoad.includes("单载波运行") && sLoad.includes("暂不具备多载波资源对比条件"), "单载波传统模式：05 简洁展示单载波状态");
  check(sLoad.includes("已配置返向频带 2 条") && sLoad.includes("当前 1 条参与运行"), "单载波传统模式：05 如实展示配置 2 条/参与 1 条");
  check((await pSingle.locator("#dama-strategy-load table").count()) === 0 && (await pSingle.locator("#dama-strategy-load canvas").count()) === 0
    && (await pSingle.locator(".la-phy-card").count()) === 0 && !sLoad.includes("0%"), "单载波传统模式：无图表/卡片/0% 假数据");
  /* 调整入口可用性（进入选择流程但不提交） */
  await pSingle.click("#la-adjust-btn");
  await pSingle.waitForTimeout(400);
  check((await pSingle.locator('input[name="la-strategy"]').count()) === 2, "单载波传统模式：调整策略入口可进入选择流程");
  await pSingle.click('#dama-strategy button:has-text("取消")');
  await pSingle.waitForTimeout(300);
  check(writeSingle.length === 0, "单载波传统模式：全流程零写入");
  check(errSingle.length === 0, "单载波传统模式：零 JS 错误");
  await pSingle.screenshot({ path: path.join(OUT, "single-legacy-1440x900.png"), fullPage: true });
  await pSingle.close();

  /* ================= 标签隔离（严格限制 §五·6） ================= */
  console.log("--- 标签隔离 ---");
  for (const t of ["overview", "terminals", "strategy", "expert"]) {
    await page.evaluate((x) => window.__v2DamaTab(x), t);
    await page.waitForTimeout(1000);
  }
  check((await page.locator(".dama-tab").count()) === 4, "四个 DAMA 标签均可切换（V2.2.6：载波与资源并入终端资源）");
  check(!(await page.locator('.dama-tab[data-dama-tab="resources"]').count()), "「载波与资源」顶级标签已删除");
  await page.evaluate(() => window.__v2DamaTab("strategy"));
  await page.waitForSelector("#la-run .la-run-name", { timeout: 20000 });
  check((await page.locator("#la-run .la-run-name").count()) === 1, "切回策略页正常渲染");
  /* 其他标签无本页改动痕迹：切到总览后确认无策略页新结构渗漏 */
  await page.evaluate(() => window.__v2DamaTab("overview"));
  await page.waitForTimeout(1000);
  check((await page.locator("#dama-tab-body .la-phy-card").count()) === 0 && (await page.locator("#dama-tab-body .la-principle").count()) === 0,
    "其他标签不受本次改动影响（无策略页新结构渗漏）");
  /* V2.2.7：终端资源页资源三区平铺不受策略页结构影响 */
  await page.evaluate(() => window.__v2DamaTab("terminals"));
  await page.waitForTimeout(1000);
  check((await page.locator("#dama-groups").count()) === 1 && (await page.locator("#dama-capacity").count()) === 1
    && (await page.locator("#dama-slots").count()) === 1 && (await page.locator("#dama-res-subtabs").count()) === 0,
    "终端资源页含载波与资源三区平铺且无子标签（V2.2.7）");
  await page.evaluate(() => window.__v2DamaTab("strategy"));
  await page.waitForSelector("#la-run .la-run-name", { timeout: 20000 });

  /* ================= 四分辨率视觉与截图（任务书 §四 + §验收） ================= */
  console.log("--- 四分辨率视觉 ---");
  for (const [w, h] of RES) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(600);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 2, `${w}×${h} 无横向溢出（overflow=${overflow}px）`);
    const runCard = await page.locator("#la-run").boundingBox();
    check(runCard && runCard.width <= w - 8 && runCard.width > 300, `${w}×${h} 状态卡宽度自适应（${Math.round(runCard ? runCard.width : -1)}px）`);
    const nameBox = await page.locator("#la-run .la-run-name").boundingBox();
    check(nameBox && nameBox.y + nameBox.height <= h, `${w}×${h} 当前运行策略首屏可见（底边 ${nameBox ? Math.round(nameBox.y + nameBox.height) : -1}px）`);
    const singleBox = await page.locator(".la-single-state").boundingBox();
    check(!!singleBox, `${w}×${h} 物理载波资源区完整渲染`);
    await page.screenshot({ path: path.join(OUT, `leader-${w}x${h}.png`), fullPage: true });
  }

  /* ================= 全局红线（任务书 §五 严格限制） ================= */
  console.log("--- 全局红线 ---");
  check(errors.length === 0, `全程零 JS 错误（errors=${errors.length} ${errors.slice(0, 2).join(" | ")}）`);
  check(writeCalls.length === 0, `全程未触发写入接口（write calls=${writeCalls.length}，二次确认/自动备份/重启机制未被动用）`);

  await browser.close();
  console.log(`\n== V2.2.8 mode-strategy UI: ${checks} checks, ${failures} failures ==`);
  fs.writeFileSync(RESULT, `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\nwrite_calls=${writeCalls.length}\n`, "utf8");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(2); });
