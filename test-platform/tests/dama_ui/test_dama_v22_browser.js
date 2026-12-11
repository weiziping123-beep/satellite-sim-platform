/* DAMA V2.2 五标签页专项回归（2026-11-14，docs/DAMA_UI/06）
 * 覆盖：标签路由与默认态 / 调度总览（六 KPI+闭环+简表+行展开+阶段 modal+底部三卡）
 *      / 终端资源（简表+详情+两图动态系列+16 列折叠表）
 *      / 载波与资源三区平铺（V2.2.6 并入终端资源页 → V2.2.7 删除子标签选择器与物理载波真实状态区：B1 MODCOD 集合 / 容量池 C1+C2+C3 / D 空态）
 *      / 载波选择策略（七态徽标+前置清单+折叠参数+E2）
 *      / 专家诊断（10 分节+190 列 live 表头）
 * 状态机场景（受控 mock，不重启实体、不改 XML、不 mock 生产接口语义之外的值）：
 *      S1 数据过期优先级（slots stale=true + state_effective=stale：徽标"数据过期·
 *         无法判断当前计划"，不得与"已注册·无计划"并存）
 *      S2 GW 离线（slots state=1 + gw_running=false：徽标"GW 离线 · 探针状态不可判定"）
 *      S3 多载波三终端计划（mock superframes：ST-3 系列颜色独立、图例含 ST-3、
 *         计划行终端名正确——动态终端不硬编码）
 *      S4 顶部数据状态徽标（terminals gw_data_stale=true → "部分指标过期"）
 * 四分辨率：1006×755 / 1366×768 / 1440×900 / 1920×1080（每标签截图 + 溢出断言）
 * 运行：NODE_PATH=/home/zpwei/opensand/.temp/node_modules node tests/dama_ui/test_dama_v22_browser.js
 *       （需后端 8765 在线且三终端运行中；数据驱动断言——实体集合来自 API，不写死数量）
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2-dama", "screenshots");
fs.mkdirSync(OUT, { recursive: true });

const RES = [[1920, 1080], [1366, 768], [1440, 900], [1006, 755]];
const PALETTE = ["#2563EB", "#0F9D8F", "#D97706", "#7C3AED", "#DC2626", "#64748B"];  // 与 v2.js PALETTE 同源
let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}

async function openDama(page, tab) {
  await page.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".dama-tab", { timeout: 15000 });
  await page.evaluate((t) => window.__v2DamaTab(t), tab || "overview");
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });

  /* 实体集合数据驱动（不写死 3 台） */
  const termCount = JSON.parse(await (await page.request.get(`${BASE}/api/v2/terminals?range=5`)).text()).terminals.length;

  /* ================= 1) 标签路由与默认态 ================= */
  console.log("--- 标签路由 ---");
  await openDama(page, null);
  check(await page.locator(".dama-tab").count() === 4, "四个一级标签（调度总览/终端资源/载波选择策略/专家诊断；V2.2.6 载波与资源并入终端资源）");
  check(!(await page.locator('.dama-tab[data-dama-tab="resources"]').count()), "「载波与资源」顶级标签已删除（V2.2.6）");
  check(await page.locator('.dama-tab[data-dama-tab="overview"]').evaluate((b) => b.classList.contains("on")), "默认打开「调度总览」（任务书要求）");
  await page.waitForFunction(() => document.querySelectorAll("#dama-ov-kpi .strip-item").length >= 6, { timeout: 30000 });

  /* ================= 2) 调度总览 ================= */
  console.log("--- 调度总览 ---");
  check(await page.locator("#dama-ov-kpi .strip-item").count() >= 6, `六 KPI 卡 + 数据状态（${await page.locator("#dama-ov-kpi .strip-item").count()} 格）`);
  const kpiOnline = await page.locator("#dama-ov-kpi .strip-item").first().textContent();
  check(new RegExp(`${termCount}/${termCount}`).test(kpiOnline.replace(/\s+/g, "")), `在线终端 = ${termCount}/${termCount}（真实 API 数据驱动）`);
  const dataState = await page.locator("#dama-data-state").textContent();
  check(dataState.includes("数据更新正常") || dataState.includes("过期") || dataState.includes("不可用"), `顶部统一数据状态徽标存在（V2.2.3 文案：正常态=「数据更新正常 · 监控服务运行中」）（实际: ${dataState.trim()}）`);
  check(await page.locator("#dama-ov-loop .dama-stage").count() === 6, "闭环六阶段卡（申请→受理→分配→获配→实发→接收）");
  const stageNames = (await page.locator("#dama-ov-loop .dama-stage .ds-name").allTextContents()).join(",");
  check(stageNames.includes("下发时隙计划"), "闭环含「下发时隙计划」阶段（V2.2.3 通俗化阶段名，每阶段可点击）");
  const gwAllocKpi = await page.locator("#dama-ov-kpi .strip-item").nth(2).textContent();
  check(gwAllocKpi.includes("网关资源分配"), "KPI「网关资源分配」分列（P1 口径保留：≠TTP 获配；V2.2.3 通俗化名称）");
  const tblRows = await page.locator("#dama-ov-table tr.dama-row").count();
  check(tblRows === termCount, `终端简表 ${termCount} 行`);
  check(await page.locator("#dama-ov-table thead th").count() === 9, "简表 9 列（终端/接入状态/当前波形组/当前物理载波/链路质量（C/N）/动态资源申请/网关分配/时隙计划获配/实际发送速率）");
  const gwCol = await page.locator("#dama-ov-table thead th").nth(6).textContent();
  check(gwCol.includes("网关分配"), `列名「网关分配」而非「网关受理」（P1 语义不回退；V2.2.3 通俗化列名）（实际: ${gwCol}）`);
  await page.locator("#dama-ov-table tr.dama-row").first().click();
  await page.waitForTimeout(300);
  check(await page.locator("#dama-ov-table .dama-row-detail").count() === 1, "行点击内联展开（队列/丢弃/MODCOD/GW 接收/分配符号*/TTP 计划/配置上限/候选组）");
  check(await page.locator(".dama-row-detail .dama-go-term").count() === 1, "展开行含「终端资源页查看完整明细」跳转按钮");
  await page.locator('#dama-ov-loop .dama-stage[data-stage="alloc"]').click();
  await page.waitForTimeout(300);
  const modalTitle = await page.locator("#v2-modal-title").textContent();
  check(modalTitle.includes("网关安排通信资源"), "阶段卡点击弹明细 modal（V2.2.3 通俗化阶段名；说明/技术口径/逐终端表）");
  check(await page.locator("#v2-modal-body tbody tr").count() === termCount, "modal 逐终端表行数 = 终端数");
  await page.keyboard.press("Escape");
  check(await page.locator("#dama-ov-events").count() === 1, "底部「关键异常与调度事件」卡（events API 真实数据）");
  check(await page.locator("#dama-ov-biz .dama-kvlist").count() === 1, "底部「业务状态」卡（RBDC 总申请/受理+生效类别+窗口内发送终端——原 KPI 值并入）");
  check(await page.locator("#dama-ov-fresh .dama-kvlist").count() === 1, "底部「数据新鲜度」卡（每实体 CSV 龄期）");
  await page.screenshot({ path: path.join(OUT, "tab1-overview-1440x900.png"), fullPage: true });

  /* ================= 3) 终端资源 ================= */
  console.log("--- 终端资源 ---");
  await page.evaluate(() => window.__v2DamaTab("terminals"));
  await page.waitForFunction(() => document.querySelectorAll("#dama-term-list tr.dama-term-sel").length >= 1, { timeout: 20000 });
  await page.waitForTimeout(800);
  check(await page.locator("#dama-term-list tr.dama-term-sel").count() === termCount, `终端列表 ${termCount} 行（全宽展示，点击选中）`);
  /* ---- V2.3.0（2026-11-24）UI 重构断言：全宽列表 + 概况条 + 五阶段闭环 + 折叠详情 ---- */
  const listFullWidth = await page.evaluate(() => {
    const el = document.querySelector("#dama-term-list").closest("section.card");
    const main = document.getElementById("v2-main-wrap") || document.getElementById("v2-main");
    return el && main ? el.getBoundingClientRect().width / main.getBoundingClientRect().width : 0;
  });
  check(listFullWidth > 0.9, `V2.3.0 终端列表全宽（占主区 ${(listFullWidth * 100).toFixed(0)}% > 90%，原左右双栏约 50%）`);
  check(await page.locator("#dama-term-profile .dama-profile").count() === 1, "V2.3.0 选中终端概况条在场（一行紧凑信息）");
  const profileTxt = await page.locator("#dama-term-profile").textContent();
  check(profileTxt.includes("会话模式") && profileTxt.includes("当前波形组") && profileTxt.includes("C/N"), "概况条含 会话模式 / C/N / 当前波形组");
  check(await page.locator("#dama-term-profile .dp-kv.phy").count() === 2, "概况条物理载波两块高亮（GW 分配 / ST 实收——独立于波形组口径）");
  check(await page.locator("#dama-loop-stages .dloop-stage").count() === 5, "V2.3.0 五阶段闭环卡（资源配置→终端申请→GW 分配→TTP 授权→实际执行）");
  const stageOrder = (await page.locator("#dama-loop-stages .dloop-stage-head").allTextContents()).join("→");
  check(/资源配置.*终端申请.*GW ?分配.*TTP ?授权.*实际执行/.test(stageOrder), `闭环阶段顺序正确（实际: ${stageOrder}）`);
  check(await page.locator("#dama-loop-stages .dsk.hero").count() >= 4, "闭环四个核心值大字突出（GW 总分配 / TTP 获配 / 实发 / GW 接收）");
  const loopNote = await page.evaluate(() => (document.querySelector("#dama-loop-stages").closest("section.card") || {}).textContent || "");
  check(loopNote.includes("不相减"), "闭环注记：跨口径不相减/不推导（数据红线随行）");
  const moreWrap = page.locator("#dama-term-more-wrap");
  check(await moreWrap.count() === 1, "「更多终端信息」折叠区在场");
  check(!(await moreWrap.evaluate((d) => d.open)), "折叠区默认收起（仅改展示层级，不删数据）");
  check((await page.locator("#dama-term-detail").textContent()).includes("TAL"), "折叠区内保留全量字段（TAL/MAC/PID 等——展开可查）");
  check(!(await page.locator("#dama-term-list").textContent()).includes("/*"), "V2.2.7 裸露代码注释已删除（不再渲染到页面）");
  /* 选中联动 + 历史曲线高亮一致性（V2.3.0：选中终端为主显示系列） */
  const selRow = await page.locator("#dama-term-list tr.dama-term-sel.sel .strong").textContent();
  const tlSeries = await page.evaluate(() => {
    const c = document.querySelector("#dama-tl1");
    const inst = c && window.echarts ? window.echarts.getInstanceByDom(c) : null;
    return inst ? inst.getOption().series.map((s) => ({ name: s.name, opacity: s.opacity, lw: s.lineStyle && s.lineStyle.width })) : [];
  });
  const selPrefix = selRow.trim();
  const selOp = tlSeries.filter((x) => x.name.startsWith(selPrefix)).map((x) => x.opacity);
  const otherOp = tlSeries.filter((x) => !x.name.startsWith(selPrefix) && x.name.startsWith("ST")).map((x) => x.opacity);
  check(selOp.length > 0 && selOp.every((o) => o == null || o >= 0.7), `选中终端 ${selPrefix} 曲线为主显示系列（opacity≥0.7）`);
  if (termCount > 1) check(otherOp.length > 0 && otherOp.every((o) => o != null && o <= 0.3), `其余终端弱化为辅助对比（opacity≤0.3，实际 ${otherOp.join(",")}）`);
  /* 行点击切换详情联动（任务书测试 §1：三台选择与详情切换正常） */
  const rowKeys = await page.locator("#dama-term-list tr.dama-term-sel").evaluateAll((trs) => trs.map((tr) => tr.getAttribute("data-term")));
  for (const k of rowKeys) {
    await page.click(`#dama-term-list tr.dama-term-sel[data-term="${k}"]`);
    await page.waitForTimeout(250);
    const cur = await page.locator(`#dama-term-list tr.dama-term-sel.sel`).getAttribute("data-term");
    check(cur === k, `点击 ${k} 行后选中态与概况/闭环联动（当前选中=${cur}）`);
    const pTxt = await page.locator("#dama-term-profile .dp-name").textContent();
    check(pTxt.trim().length > 0, `${k} 概况条名称联动更新（${pTxt.trim()}）`);
    const loopSel = await page.locator("#dama-loop-stages").textContent();
    check(loopSel.includes("GW 总分配") && loopSel.includes("TTP 获配"), `${k} 闭环五阶段随选择刷新`);
  }
  check(await page.locator(".dama-detail-sec").count() === 5, "详情折叠区五段（身份/状态/链路/资源/物理载波——原 16 列字段全覆盖）");
  const detailHtml = await page.locator("#dama-term-detail").innerHTML();
  check(detailHtml.includes("两级向上取整"), "详情「TTP 获配」含两级取整口径注记（tooltip，03 文档文案）");
  check(detailHtml.includes("不互算"), "详情「分配符号*」含四不原则注记（tooltip）");
  check(await page.locator("#dama-tl1 canvas").count() === 1 && await page.locator("#dama-tl2 canvas").count() === 1, "两张终端资源历史曲线（全终端动态系列）");
  /* 动态终端核心断言：A2 图表 legend/系列含全部终端（ST-3 不再被硬编码丢弃，01 审计 §5-1 修复） */
  const chartSeriesNames = await page.evaluate(() => {
    const c = document.querySelector("#dama-tl1");
    const inst = c && window.echarts ? window.echarts.getInstanceByDom(c) : null;
    return inst ? inst.getOption().series.map((s) => s.name) : [];
  });
  for (let i = 1; i <= termCount; i++) {
    const has = chartSeriesNames.some((n) => n.includes(`ST-${i} `) || n.includes(`ST-${i}·`) || n === `ST-${i}` || n.startsWith(`ST-${i}`));
    check(has, `A2 曲线图含 ST-${i} 系列${i > 2 ? "（动态终端修复：新增终端自动纳入）" : ""}`);
  }
  check(await page.locator("#dama-loop-table").count() === 1, "16 列完整明细总表保留（<details> 折叠，功能不减少）");
  check(await page.locator("#dama-loop-table thead th").count() === 16, "16 列数不变（逐终端调度明细总表）");
  check((await page.locator("#dama-groups").count()) === 1 && (await page.locator("#dama-capacity").count()) === 1 && (await page.locator("#dama-slots").count()) === 1, "V2.2.7：载波与资源三区随终端资源页同页展示");
  const resOrder = await page.evaluate(() => {
    const loop = document.getElementById("dama-loop-table");
    const res = document.getElementById("dama-groups");
    if (!loop || !res) return null;
    const loopTop = loop.closest("details") ? loop.closest("details").getBoundingClientRect().top : -1;
    return { loopTop, resTop: res.getBoundingClientRect().top };
  });
  check(!!resOrder && resOrder.resTop > resOrder.loopTop, "资源区位于终端明细总表之后（终端主线优先，资源全景在尾部）");
  await page.screenshot({ path: path.join(OUT, "tab2-terminals-1440x900.png"), fullPage: true });

  /* ================= 4) 载波与资源（V2.2.7 三区平铺：子标签选择器删除 + 物理载波真实状态区删除） ================= */
  console.log("--- 载波与资源（终端资源页内平铺） ---");
  check(!(await page.locator("#dama-res-subtabs").count()), "子标签选择器已删除（三区直接展示无需切换）");
  check(!(await page.locator("#dama-carriers").count()) && !(await page.locator("#dama-phy-meta").count()), "物理载波真实状态区已删除");
  const flatOrder = await page.evaluate(() => {
    const ids = ["dama-groups", "dama-capacity", "dama-slots"];
    return ids.map((id) => { const el = document.getElementById(id); return el ? Math.round(el.getBoundingClientRect().top) : -1; });
  });
  check(flatOrder.every((t) => t > 0), `三区同时直接渲染（tops=${flatOrder.join("/")}）`);
  check(flatOrder[0] < flatOrder[1] && flatOrder[1] < flatOrder[2], "顺序从上到下：波形组配置 → 容量池 → MF-TDMA 时频资源图");
  const b1Cards = await page.locator("#dama-groups .carrier-card").count();
  check(b1Cards >= 1, `B1 波形组配置卡（≥1 组）（实际 ${b1Cards}）`);
  const b1Txt = await page.locator("#dama-groups").textContent();
  check(b1Txt.includes("支持 MODCOD"), "B1 卡含「支持 MODCOD 集合」字段（V2.2 数据适配：topology 波形表区间解析）");
  const b1Html = await page.locator("#dama-groups").innerHTML();
  check(b1Html.includes("QPSK"), "MODCOD 集合含真实波形标签（QPSK…来自 dvb_rcs2 波形表，悬停 tooltip）");
  check(b1Txt.includes("不是物理载波"), "B1 保留「波形组≠物理载波」警示（P7 口径）");
  const modeBadge = await page.locator("#dama-mode-badge").textContent();
  check(modeBadge.includes("单载波") || modeBadge.includes("多载波") || modeBadge.includes("过期") || modeBadge.includes("未知"), `会话模式徽标随区头在场（实际: ${modeBadge.trim()}）`);
  /* 容量池（直接可见，无需点击） */
  const capTxt = await page.locator("#dama-capacity").textContent();
  check(capTxt.includes("全局返向总池"), "C1 全局返向总池（总容量/已用/剩余/利用率）");
  check(/\d{2}:\d{2}:\d{2}/.test(capTxt), "C1 含最新采样时间戳（V2.2 新增）");
  check(capTxt.includes("波形组 0") && capTxt.includes("波形组 1"), "C2 组池表（真实探针：c0/c1）");
  const c3 = page.locator("#dama-capacity details.dama-details").first();
  check(await c3.evaluate((d) => !d.open), "C3 TTP 折算参考默认折叠（标注非引擎记账口径）");
  const c3txt = await c3.textContent();
  check(c3txt.includes("不相加") && c3txt.includes("不相减"), "C3 四不原则注记在场");
  check(capTxt.includes("未注册") || capTxt.includes("数据新鲜") || capTxt.includes("数据过期"), "C 区状态行（探针未注册/无数据/过期三态区分——01 审计 §4-4 修复）");
  /* 时频图（直接可见；当前真实单载波 → state 2 空态） */
  const slotBadge = await page.locator("#dama-slot-badge").textContent();
  check(slotBadge.includes("已注册 · 无计划") || slotBadge.includes("未注册") || slotBadge.includes("已采集") || slotBadge.includes("数据过期"),
    `D 状态徽标（实际: ${slotBadge.trim()}）`);
  const slotBody = await page.locator("#dama-slots").textContent();
  check(slotBody.includes("列存在 = 引擎 v6 已安装"), "D 空态如实区分「已注册无数据≠未注册」（P8 口径）");
  await page.screenshot({ path: path.join(OUT, "tab3-slots-empty-1440x900.png"), fullPage: true });

  /* ================= 5) 载波选择策略（V2.2.5 领导展示版四区域 · 断言随界面形态同步） ================= */
  console.log("--- 载波选择策略 ---");
  await page.evaluate(() => window.__v2DamaTab("strategy"));
  await page.waitForSelector("#la-run .la-run-name", { timeout: 15000 });
  await page.waitForTimeout(600);
  const strategyTxt = (await page.locator("#la-run .la-run-name").textContent()).replace(/\s+/g, " ").trim();
  check(strategyTxt.includes("传统链路质量自适应") || strategyTxt.includes("暂"), `01 状态卡：运行策略名在场（实际: ${strategyTxt}）`);
  check(!(await page.locator("#la-conditions").count()) && !(await page.locator(".la-checklist").count()), "V2.2.5：启用条件清单已从主页面移除");
  check(!(await page.locator(".lc-item").count()), "V2.2.5：六项条件清单/计数不再渲染");
  check(await page.locator("#la-adjust-btn").count() === 1, "V2.2.5：04 策略配置应用化入口（调整策略按钮）在场");
  check(await page.locator("#dama-strategy-load .la-single-state").count() === 1, "V2.2.5：05 物理载波单载波空态如实（不以 0%/0 时隙/空图代替缺失数据）");
  await page.screenshot({ path: path.join(OUT, "tab4-strategy-1440x900.png"), fullPage: true });

  /* ================= 6) 专家诊断 ================= */
  console.log("--- 专家诊断 ---");
  await page.evaluate(() => window.__v2DamaTab("expert"));
  await page.waitForTimeout(1800);
  const secs = await page.locator("#dama-expert .diag-sec").count();
  check(secs === 10, `专家诊断 10 分节（采样语义/判定规则/阈值/公式/概念/CSV 表头/探针注册/API 原始/事件/开放问题）（实际 ${secs}）`);
  const expertTxt = await page.locator("#dama-expert").textContent();
  check(/列总数\s*\d+/.test(expertTxt), "GW 探针 CSV 原始表头 live（列总数来自真实文件）");
  check(expertTxt.includes("frame_id"), "开放问题分节含 frame_id 恒 0（如实标注）");
  check(await page.locator("#dama-expert .api-dump").count() >= 5, "5 个 API 原始 JSON 视图（截断标注）");
  await page.screenshot({ path: path.join(OUT, "tab5-expert-1440x900.png"), fullPage: true });

  /* ================= 7) 状态机受控场景（page.route mock，不重启实体） ================= */
  console.log("--- 状态机场景（受控 mock） ---");

  /* S1 数据过期优先级 */
  {
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p2.route("**/api/v2/slots", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());   // 本机 Playwright route.fetch().json() 返回空对象，改 text+parse
      body.state = 2;
      body.state_effective = "stale";
      body.stale = true;
      body.age_s = 35.2;
      body.stale_reason = "数据过期（CSV 更新于 35.2 秒前，阈值 2s），无法判断当前是否有计划；以下为最后已知状态";
      await route.fulfill({ response: resp, json: body });
    });
    await openDama(p2, "terminals");   /* V2.2.7：时频图随三区平铺直接可见，无需点击 */
    await p2.waitForTimeout(7000);
    const badgeTxt = (await p2.locator("#dama-slot-badge").textContent()).trim();
    check(badgeTxt.includes("数据过期") && badgeTxt.includes("无法判断"), `S1 过期优先级徽标=「${badgeTxt}」（不再与「已注册·无计划」并存）`);
    const bodyTxt = await p2.locator("#dama-slots").textContent();
    check(bodyTxt.includes("当前是否有计划无法判断"), `S1 空态标题改为「数据过期，当前是否有计划无法判断」（优先级：过期>已注册无计划）`);
    check(!badgeTxt.includes("已注册"), `S1 徽标不含「已注册·无计划」结论（01 审计 §4-3 修复）`);
    await p2.screenshot({ path: path.join(OUT, "scenario-s1-stale-priority-1440x900.png") });
    await p2.close();
  }

  /* S2 GW 离线优先级 */
  {
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p2.route("**/api/v2/slots", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());   // 本机 Playwright route.fetch().json() 返回空对象，改 text+parse
      body.state = 1;
      body.state_effective = "unregistered";
      body.gw_running = false;
      body.available = false;
      body.superframes = [];
      body.reason = "GW 探针 CSV 不存在：实体未运行或尚未生成探针文件。";
      await route.fulfill({ response: resp, json: body });
    });
    await openDama(p2, "terminals");   /* V2.2.7：时频图随三区平铺直接可见，无需点击 */
    await p2.waitForTimeout(7000);
    const badgeTxt = (await p2.locator("#dama-slot-badge").textContent()).trim();
    check(badgeTxt.includes("GW 离线") && badgeTxt.includes("不可判定"), `S2 离线优先级徽标=「${badgeTxt}」（离线>未注册）`);
    await p2.close();
  }

  /* S3 多载波三终端计划（动态终端） */
  {
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs2 = [];
    p2.on("pageerror", (e) => errs2.push(e.message));
    await p2.route("**/api/v2/slots", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());   // 本机 Playwright route.fetch().json() 返回空对象，改 text+parse
      body.available = true; body.state = 3; body.state_effective = "has_plans";
      body.stale = false;
      body.mode = { value: "multicarrier", freshness: "fresh", age_s: 0.1, phy_count: 2, basis: "mock 多载波会话（受控测试数据）" };
      body.superframes = [{
        ts: "2026-11-14 12:00:00.000", sf: 4001,
        plans: [
          { tal: "st1", phy_carrier_id: 0, slot_start: 0, slot_count: 10, sym_start: 0, sym_count: 10000, plan_kbit: 500, frame_id: 0, sf: 4001 },
          { tal: "st2", phy_carrier_id: 0, slot_start: 12, slot_count: 8, sym_start: 10000, sym_count: 8000, plan_kbit: 300, frame_id: 0, sf: 4001 },
          { tal: "st3", phy_carrier_id: 1, slot_start: 4, slot_count: 9, sym_start: 4000, sym_count: 9000, plan_kbit: 190, frame_id: 0, sf: 4001 },
        ],
      }];
      await route.fulfill({ response: resp, json: body });
    });
    await openDama(p2, "terminals");   /* V2.2.7：时频图随三区平铺直接可见，无需点击 */
    await p2.waitForTimeout(7000);
    const legend = await p2.locator(".slot-legend > span").allTextContents();
    check(legend.some((x) => x.includes("ST-3")), `S3 图例含 ST-3（动态调色板）（实际: ${legend.join(",")}）`);
    const planRows = await p2.locator("#dama-slots tbody tr").allTextContents();
    check(planRows.some((r) => r.includes("ST-3")), "S3 计划表含 ST-3 行（tal→id 映射正确）");
    const chips = await p2.locator(".slot-filter .slot-chip").allTextContents();
    check(chips.some((c) => c === "ST-3"), `S3 筛选 chips 含 ST-3（实际: ${chips.join(",")}）`);
    const s3colors = await p2.evaluate(() => {
      const c = document.querySelector("#slot-chart");
      const inst = c && window.echarts ? window.echarts.getInstanceByDom(c) : null;
      return inst ? inst.getOption().series.map((s) => ({ name: s.name, color: s.itemStyle.color })) : [];
    });
    const c3 = s3colors.find((s) => s.name === "ST-3");
    check(c3 && c3.color === PALETTE[2], `S3 ST-3 颜色 = ${PALETTE[2]}（与 ST-1/ST-2 可区分）（实际: ${JSON.stringify(s3colors)}）`);
    check(await p2.locator("#slot-chart canvas").count() >= 1, "S3 时频图渲染（多载波分支）");
    await p2.screenshot({ path: path.join(OUT, "scenario-s3-multicarrier-3terms-1440x900.png"), fullPage: true });
    check(errs2.length === 0, `S3 零 JS 错误（${errs2.length}）`);
    await p2.close();
  }

  /* S4 顶部数据状态徽标 + 终端行过期标注 */
  {
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p2.route("**/api/v2/terminals?*", async (route) => {
      const resp = await route.fetch();
      const body = JSON.parse(await resp.text());   // 本机 Playwright route.fetch().json() 返回空对象，改 text+parse
      body.terminals.forEach((t) => { t.gw_data_stale = true; t.gw_csv_age_s = 38.4; });
      await route.fulfill({ response: resp, json: body });
    });
    await openDama(p2, "overview");
    await p2.waitForFunction(() => document.querySelectorAll("#dama-ov-kpi .strip-item").length >= 6, { timeout: 20000 });
    await p2.waitForTimeout(6500);
    const ds = (await p2.locator("#dama-data-state").textContent()).trim();
    check(ds.includes("部分指标过期"), `S4 顶部徽标=「${ds}」（gw_data_stale → 部分指标过期）`);
    const ovRow = await p2.locator("#dama-ov-table tr.dama-row").first().textContent();
    check(ovRow.includes("数据过期"), "S4 终端行挂过期徽标（GW 数据过期标注，01 审计 §4-2 修复）");
    await p2.screenshot({ path: path.join(OUT, "scenario-s4-stale-badge-1440x900.png") });
    await p2.close();
  }

  /* ================= 8) 四分辨率全页截图 + 溢出断言 ================= */
  console.log("--- 四分辨率 ---");
  for (const [w, h] of RES) {
    const p2 = await browser.newPage({ viewport: { width: w, height: h } });
    const errs2 = [];
    p2.on("pageerror", (e) => errs2.push(e.message));
    for (const tab of ["overview", "terminals", "strategy", "expert"]) {
      await openDama(p2, tab);
      if (tab === "overview") await p2.waitForFunction(() => document.querySelectorAll("#dama-ov-kpi .strip-item").length >= 6, { timeout: 25000 });
      else await p2.waitForTimeout(1600);
      const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 2, `${w}×${h} ${tab} 无横向溢出（overflow=${overflow}px）`);
      await p2.screenshot({ path: path.join(OUT, `${tab}-${w}x${h}.png`), fullPage: true });
    }
    check(errs2.length === 0, `${w}×${h} 四标签遍历零 JS 错误（${errs2.length}）`);
    await p2.close();
  }

  check(errors.length === 0, `主流程零 JS 错误（${errors.length} ${errors.slice(0, 2).join(" | ")}）`);
  await browser.close();
  console.log(`\n== DAMA V2.2 browser: ${checks} checks, ${failures} failures ==`);
  fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "results", "dama_v22_browser_result.txt"),
    `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\n`, "utf8");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e && e.message ? e.message : e); process.exit(2); });
