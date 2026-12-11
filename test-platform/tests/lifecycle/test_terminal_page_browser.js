#!/usr/bin/env node
/* test_terminal_page_browser.js — TerminalLifecycle V2.2 前端浏览器回归
 *
 * 真实打开 V2 页面（后端 8765 运行中），验证：
 *   B1 终端管理页：新增按钮/注册表卡/生命周期表（st1/st2 自动入册）
 *   B2 新增向导三步链（参数→预览→确认门），Premium 禁用态
 *   B3 删除预览入口存在（影响面/GW 残留说明）
 *   B4 拓扑页动态节点（ST 节点由实体发现驱动渲染）
 *   B5 全程零 pageError
 */
const { chromium } = require("playwright");
const path = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";

(async () => {
  const results = [];
  const record = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`  [${ok ? "通过" : "失败"}] ${name}${detail ? " — " + detail : ""}`);
  };
  const pageErrors = [];
  const browser = await chromium.launch({ executablePath: path, args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  // fix 2026-11-10 阶段B：后端 API 辅助（B4 部署态感知断言用）
  const api = async (p) => (await fetch("http://127.0.0.1:8765" + p)).json();

  try {
    // ---- B1 终端管理页 ----
    await page.goto("http://127.0.0.1:8765/v2#/terminals", { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    record("B1a 页面加载且新增按钮存在", await page.locator("#btn-provision").count() === 1);
    await page.waitForTimeout(2000);
    const lcRows = await page.locator("#lifecycle-view table tbody tr").count();
    record("B1b 注册表生命周期表渲染（≥2 行）", lcRows >= 2, `行数=${lcRows}`);
    const lcText = await page.locator("#lifecycle-view").innerText();
    record("B1c st1/st2 已入册展示", lcText.includes("ST-1") && lcText.includes("ST-2"));
    record("B1d 恢复计划/审计区块存在", lcText.includes("重启恢复计划") && lcText.includes("操作"));
    // fix 2026-11-14：审计卡曾因 v2_api 缺 import json 而恒空（NameError 被 except 吞掉，
    // 4 条真实操作记录从不显示）——修复后断言审计表至少 1 行真实记录，防回归
    const auditRows = await page.locator("#lifecycle-view .term-lc-grid table tbody tr").count();
    record("B1d+ 审计表显示真实操作记录（≥1 行）", auditRows >= 1, `行数=${auditRows}`);
    // fix 2026-11-14：清单卡空白带填充——选中终端实时走势区在位（实体未运行时为如实空态）
    const trendOk = await page.evaluate(() => {
      const el = document.querySelector("#term-trend");
      return !!el && el.getBoundingClientRect().height >= 200;
    });
    record("B1e 选中终端走势区在位（≥200px，空态如实）", trendOk);

    // ---- B2 向导 ----
    await page.locator("#btn-provision").click();
    await page.waitForTimeout(400);
    const wizText = await page.locator("#v2-modal-body").innerText();
    record("B2a 向导参数步打开", wizText.includes("终端类别") && wizText.includes("Standard"));
    const premiumDisabled = await page.locator('input[name="wiz-cat"][value="Premium"]').isDisabled();
    record("B2b Premium 禁用且注明原因", premiumDisabled && wizText.includes("无返向 DAMA 载波"));
    await page.locator("#wiz-next").click();
    await page.waitForTimeout(900);
    const planText = await page.locator("#v2-modal-body").innerText();
    record("B2c 预览步：身份分配（部署态感知：下一可用 TAL 的 ST-N 与 MAC 00:…:NN）",
           /ST-4|ST-3/.test(planText), planText.match(/ST-\d/)?.[0] || "无");
    record("B2d 预览步：GW/SAT 重启影响面", planText.includes("SAT-0") && planText.includes("GW-6") && planText.includes("重启"));
    record("B2e 预览步：代理版本门如实显示", planText.includes("特权代理门"));
    const execDisabledByConfirm = await page.locator("#wiz-exec").count() === 1;
    record("B2f 确认门存在（未勾选不可执行）", execDisabledByConfirm && await page.locator("#wiz-confirm").count() === 1);
    // 未勾选直接点执行 → 应被拒（toast），且无 create 请求发生
    await page.locator("#wiz-exec").click();
    await page.waitForTimeout(500);
    record("B2g 未勾选确认时执行被拒（仍处预览步）",
           (await page.locator("#v2-modal-title").innerText()).includes("2/3"));

    // ---- B3 删除入口 ----
    await page.locator("#wiz-back").click();
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.querySelector("#v2-modal-mask") && document.querySelector("#v2-modal-mask").classList.remove("show"));
    await page.waitForTimeout(600);
    const delBtn = page.locator("[data-del]").first();
    const hasDel = await page.locator("[data-del]").count() >= 2;
    record("B3a 注册表行删除入口存在", hasDel);
    if (hasDel) {
      await delBtn.click();
      await page.waitForTimeout(900);
      const delText = await page.locator("#v2-modal-body").innerText();
      record("B3b 删除预览：影响范围与 GW 残留说明", delText.includes("影响范围") && delText.includes("GW 侧"));
      record("B3c 删除预览：历史保留说明", delText.includes("历史数据保留") || delText.includes("保留"));
      const delConfirm = await page.locator("#del-confirm").count() === 1;
      record("B3d 删除确认门存在", delConfirm);
      await page.evaluate(() => document.querySelector("#v2-modal-mask").classList.remove("show"));
    }

    // ---- B4 总览内嵌拓扑动态节点（fix 2026-11-10 阶段B：部署态感知；2026-11-23 独立拓扑页移除，改在总览验证同一画布） ----
    await page.goto("http://127.0.0.1:8765/v2#/overview", { waitUntil: "domcontentloaded" });
    // 数据驱动渲染完成同步（等待 ST 节点出现；最长 12s）
    let b4ok = true;
    try { await page.waitForSelector(".topo-node.st", { timeout: 12000 }); }
    catch (e) { b4ok = false; }
    await page.waitForTimeout(800);
    const stNodes = await page.locator(".topo-node.st").count();
    const cs2 = await api("/api/console/status");
    const expSt = (cs2.entities || []).filter((e) => e.kind === "st").length;
    record(`拓扑 ST 节点动态渲染（=实体发现 ${expSt}）`, stNodes === expSt, `节点数=${stNodes}`);
    const nodeNames = await page.locator(".topo-node.st .node-name").allInnerTexts();
    record("节点名含 ST-1（部署后含 ST-2/ST-3）", nodeNames.includes("ST-1"), JSON.stringify(nodeNames));
    const dynLinks = await page.locator("svg line[data-dyn-link]").count();
    record(`GW→ST 动态连线（${expSt} 条 link + ${expSt} 条 hit）`, dynLinks === expSt * 2, `动态元素=${dynLinks}`);
    const nodeState = await page.locator("#node-st1-state").innerText();
    const st1Running = ((cs2.entities || []).find((e) => e.conf_dir === "st1") || {}).running;
    record("节点状态如实（部署态感知）", st1Running ? /运行|CSV/.test(nodeState) : nodeState.includes("未运行"), nodeState.trim());

    // ---- 首页业务状态卡（动态终端集合） ----
    // fix 2026-11-10 B5 时序加固：overview 快接口批（status/terminals/slots/channels）
    // 在三终端运行态实测需 3.5–5s（CSV 扫描 CPU 密集且 GIL 串行化），偶发超过
    // 原 8s 预算被判死。改为最长 20s 轮询等待数据驱动渲染到位（渲染失败仍如实暴露）。
    await page.goto("http://127.0.0.1:8765/v2#/overview", { waitUntil: "domcontentloaded" });
    let b5wait = 0;
    const b5t0 = Date.now();
    while (b5wait = Date.now() - b5t0, b5wait < 20000) {
      if (await page.locator("#ov-sts .mini-row").count() > 0) break;
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(1200);
    const ovSts = await page.locator("#ov-sts").innerText();
    record("B5 首页终端业务状态卡动态渲染", ovSts.includes("ST-1") && ovSts.includes("ST-2"),
           `渲染等待 ${b5wait}ms`);
  } catch (e) {
    record("异常中断", false, String(e).slice(0, 200));
  }
  await browser.close();
  const pass = results.filter(r => r.ok).length;
  console.log(`\n==== TerminalLifecycle 浏览器回归: ${pass}/${results.length} 通过 ====`);
  console.log(`pageErrors: ${pageErrors.length === 0 ? "无" : JSON.stringify(pageErrors.slice(0, 3))}`);
  process.exit(pass === results.length && pageErrors.length === 0 ? 0 : 1);
})();
