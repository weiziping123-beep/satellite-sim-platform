/* LoadAwareCarrier E 区浏览器回归（fix 2026-11-08；V2.2.4 可读性重构同步 2026-11-16）
 * 真实页面 DOM 断言 + 只读校验流冒烟 + 四分辨率截图 + 零 JS 错误。
 * 红线：不执行"确认保存"（写入链在 test_params_write.py 沙盒全链验证）；
 *      仅进入校验预览（后端只读）后取消。联合切换链路用 page.route 受控 mock 条件全满足，
 *      验证「条件满足 → 原有二次确认流程」；真实生产条件未满足时的阻断由 V2.2.4 专项套件覆盖。
 * 运行：node tests/loadaware/test_e_zone_browser.js（需后端 8765 已运行）
 */
const { chromium } = require("/home/zpwei/opensand/.temp/node_modules/playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v2.2-loadaware", "frontend-verify");
fs.mkdirSync(OUT, { recursive: true });

const RES = [[1920, 1080], [1366, 768], [1440, 900], [1006, 755]];
let checks = 0, failures = 0;
function check(cond, msg) {
  checks++;
  if (!cond) { failures++; console.log(`  [FAIL] ${msg}`); }
  else console.log(`  [PASS] ${msg}`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));

  console.log("--- E 区渲染（1920×1080） ---");
  // 2026-11-10 部署态加固：三终端运行态下 5s 轮询+慢接口使 networkidle 永不稳定，
  // 改 domcontentloaded + 后续显式等待 E 区表单就绪（15s）
  // V2.2 五标签重构（2026-11-14）：E 区移入「载波选择策略」标签（docs/DAMA_UI/02 迁移
  // 映射）——断言前先切标签；既有断言口径全部不变，仅更新入口路径与新增 V2.2 断言。
  await page.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".dama-tab", { timeout: 15000 });
  await page.evaluate(() => window.__v2DamaTab("strategy"));
  await page.waitForSelector("#dama-strategy .la-form", { timeout: 15000 });
  await page.waitForTimeout(1200);

  check(await page.locator("#dama-strategy-status").count() === 1, "运行方式提示行存在（V2.2.4 通俗状态行）");
  const runHint = await page.locator("#dama-strategy-status").textContent();
  check(runHint.includes("传统链路质量自适应"), "提示行以通俗名称给出当前实际运行策略（探针确认）");
  check(await page.locator(".la-checklist .lc-item").count() === 6, "V2.2 前置条件清单 6 项（多载波开启/phy≥2/唯一映射/引擎安装/真正加载/负载数据）");
  const lcEv1 = await page.locator(".la-checklist .lc-ev").first().textContent();
  check(lcEv1.includes("探针证据原文") && lcEv1.length > 10, `V2.2 清单逐项附证据文本（如实展示）（实际: ${lcEv1.slice(0, 30)}）`);
  const advOpen0 = await page.locator("#la-advanced").evaluate((d) => d.open);
  check(advOpen0 === false, "V2.2 高级参数默认折叠（任务书要求默认收起）");
  const badge = await page.locator("#la-state-badge .badge").textContent();
  check(badge.trim() === "未启用", `状态徽标=未启用（当前生产真实态：配置 legacy；引擎已装且探针已上报，legacy 配置下状态仍为未启用）（实际: ${badge.trim()}）`);
  const techCfg = await page.locator("#la-tech details").first().textContent();
  check(techCfg.includes("carrier_selection_strategy") && techCfg.includes("未配置（引擎缺省）"), "配置策略原始值保留于「技术详情」（carrier_selection_strategy 未配置=引擎缺省）");
  const techState = await page.locator("#la-tech details").nth(2).textContent();
  check(techState.includes("legacy_modcod"), "后端 reason 原文保留（配置为 legacy_modcod 或缺省）");
  const radios = await page.locator('input[name="la-strategy"]').count();
  check(radios === 2, "策略单选 ×2（legacy_modcod / joint_link_load）");
  check(await page.locator('input[name="la-strategy"][value="legacy_modcod"]').isChecked(), "缺省选中 legacy_modcod");
  // V2.2：高级参数在 <details> 折叠区内，展开后读取（断言口径不变）
  await page.locator("#la-advanced summary").click();
  await page.waitForTimeout(200);
  for (const k of ["load_balance_threshold", "load_confirm_sf", "load_min_dwell_sf",
                   "load_smoothing_window", "max_projected_utilization"]) {
    const v = await page.locator(`#la-in-${k}`).inputValue();
    check(v !== "", `参数输入 ${k} 有缺省占位（${v}）`);
  }
  /* V2.2.4：区域5 单载波空态如实（不以 0%/0 时隙/空白图代替缺失数据）；组池原始记账移入技术详情 */
  check(await page.locator("#dama-strategy-load .la-load-empty-title").count() === 1, "区域5 单载波空态标题（当前没有可用的多载波资源计划）");
  const emptyTxt = await page.locator("#dama-strategy-load .la-load-empty").textContent();
  check(emptyTxt.includes("当前没有可用的多载波资源计划"), "空态说明缺失原因与后续动作（非 0% 假图）");
  const techGroups = (await page.locator("#la-tech details").nth(3).textContent()).replace(/,/g, "");
  check(techGroups.includes("波形组 0") && techGroups.includes("44167"), `技术详情保留组池 0 容量 44167（真实探针）（实际: ${techGroups.slice(0, 60)}）`);
  check(techGroups.includes("无 Kbps 折算"), "负载口径注脚：无 Kbps 折算（红线标注）");
  const techEng = await page.locator("#la-tech details").nth(2).textContent();
  check(techEng.includes("策略内部量") && techEng.includes("不可用"), "策略内部量如实标注不可用（内部量无独立探针，引擎仅上报 strategy/joint_mode_status）");
  check(errors.length === 0, `零 JS 错误（errors=${errors.length} ${errors.slice(0, 2).join(" | ")}）`);

  console.log("--- 联合切换启用流程（受控 mock：条件全满足；只读校验，不写入） ---");
  /* V2.2.4：真实生产条件下选择联合感知会被前端阻断；此处仅把 checklist 置为全满足，
     验证「条件满足 → 允许进入原有二次确认流程」的界面链路（validate 只读，绝不点击确认保存）。*/
  const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors2 = [];
  p2.on("console", (m) => { if (m.type() === "error") errors2.push(m.text()); });
  p2.on("pageerror", (e) => errors2.push("pageerror: " + e.message));
  await p2.route("**/api/v2/dama/carrier-strategy*", async (route) => {
    const resp = await route.fetch();
    const body = JSON.parse(await resp.text());
    body.checklist = (body.checklist || []).map((c) => ({ ...c, ok: true, unknown: false, evidence: "受控 mock：仅用于验证界面启用流程，不代表生产条件" }));
    await route.fulfill({ response: resp, json: body });
  });
  await p2.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
  await p2.waitForSelector(".dama-tab", { timeout: 15000 });
  await p2.evaluate(() => window.__v2DamaTab("strategy"));
  await p2.waitForSelector("#dama-strategy .la-form", { timeout: 15000 });
  await p2.waitForTimeout(800);
  await p2.locator('input[name="la-strategy"][value="joint_link_load"]').check();
  await p2.waitForTimeout(300);
  const mainBtn2 = (await p2.locator("#la-main-btn").textContent()).trim();
  check(mainBtn2 === "检查启用条件", `选联合感知后主按钮=检查启用条件（实际: ${mainBtn2}）`);
  await p2.click("#la-main-btn");
  // 条件全满足 → 进入原有只读校验预览（写入仍由二次确认门控，本测试不点击）
  await p2.waitForSelector('#la-apply-area .la-preview:has-text("保存前确认")', { timeout: 15000 });
  await p2.waitForSelector("#la-apply-area .la-preview table", { timeout: 15000 });
  const preview = await p2.locator("#la-apply-area").textContent();
  check(preview.includes("保存前确认"), "预览区出现（V2.2.4 文案：保存前确认）");
  check(preview.includes("carrier_selection_strategy"), "diff 含策略字段");
  check(preview.includes("joint_link_load"), "diff 写入值 = joint_link_load");
  check(preview.includes("切换为联合感知策略"), "联合切换警示横幅呈现");
  check(preview.includes("return_multicarrier_mode ≠ true"), "联合生效预检警告（当前单载波会话如实提示）");
  check(preview.includes("确认保存"), "确认保存按钮存在（本测试不点击——写入红线）");
  await p2.waitForTimeout(5500); // 跨一次 5s 轮询：预览不被清空
  check(await p2.locator("#la-apply-area .la-preview").count() === 1, "轮询不清空预览区（编辑态保护）");
  const jointChecked = await p2.locator('input[name="la-strategy"][value="joint_link_load"]').isChecked();
  check(jointChecked, "轮询不清空表单选择（防清空契约）");
  await p2.locator("#la-apply-area button", { hasText: "取消修改" }).click();
  await p2.waitForTimeout(300);
  check(await p2.locator('input[name="la-strategy"][value="legacy_modcod"]').isChecked(), "取消修改恢复 legacy 选择");
  check(errors2.length === 0, `受控 mock 页零 JS 错误（errors=${errors2.length}）`);
  await p2.close();

  console.log("--- 四分辨率截图 + 布局断言 ---");
  for (const [w, h] of RES) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    const el = page.locator("#dama-strategy");
    const box = await el.boundingBox();
    check(box && box.width <= w - 8 && box.width > 300, `${w}×${h} E 区宽度自适应（${Math.round(box ? box.width : -1)}px）`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 2, `${w}×${h} 无横向溢出（overflow=${overflow}px）`);
    await page.screenshot({ path: path.join(OUT, `e-zone-${w}x${h}.png`), fullPage: false });
  }
  await page.screenshot({ path: path.join(OUT, "e-zone-full.png"), fullPage: true });

  check(errors.length === 0, `全程零 JS 错误（${errors.length}）`);

  await browser.close();
  console.log(`\n== e-zone browser: ${checks} checks, ${failures} failures ==`);
  fs.writeFileSync(path.join(__dirname, "results", "e_zone_browser_result.txt"),
    `checks=${checks} failures=${failures}\nerrors=${JSON.stringify(errors)}\n`, "utf8");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("FATAL:", e); process.exit(2); });
