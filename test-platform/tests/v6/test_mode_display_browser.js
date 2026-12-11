/* 模式显示口径浏览器回归测试（fix 2026-11-06）
 * 四态覆盖：单载波 / 多载波 / 模式未知 / 状态数据过期
 * 1) 纯函数断言：__V2_NO_BOOT__ 空页加载生产 v2.js，调 __v2ModeBadge/__v2ModeNotice/__v2ModeExhaust
 * 2) 真实页面（生产环境当前真实单载波会话）：DOM 断言徽标/notice/tc-note + 截图
 * 3) page.route mock 多载波/未知/过期三态（不改产品代码、不重启实体、不改 XML）：
 *    仅改写 /api/v2/slots 响应中的 mode 块——前端必须由真实模式数据派生显示。
 * 运行：node tests/v6/test_mode_display_browser.js（需后端 8765 已运行）
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = "http://127.0.0.1:8765";
const CHROME = "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome";
const OUT = path.join(__dirname, "..", "..", "releases", "v6-mc-window", "frontend-verify");

const STUBS = {
  multicarrier: { value: "multicarrier", freshness: "fresh", age_s: 0.1, basis: "多载波会话（mock 派生）" },
  unknown: { value: "unknown", freshness: "unknown", age_s: null, basis: "表头缺少判别列（mock）" },
  stale: { value: "single", freshness: "stale", age_s: 35.2, basis: "模式判定正确但数据过期（mock）" },
};

function assertEq(ok, errors, msg, actual, expected) {
  if (actual !== expected) errors.push(`${msg}: 期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const failures = [];
  const shots = [];

  // ---------- 1) 纯函数四态（空页面 + 生产 v2.js） ----------
  {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
    await page.setContent("<!DOCTYPE html><html><head><meta charset='utf-8'></head><body></body></html>");
    await page.evaluate(() => { window.__V2_NO_BOOT__ = true; });
    await page.addScriptTag({ url: `${BASE}/v2.js` });
    const r = await page.evaluate((stubNone) => {
      const out = { ok: true, errors: [] };
      const B = window.__v2ModeBadge, N = window.__v2ModeNotice, E = window.__v2ModeExhaust;
      if (typeof B !== "function") { out.errors.push("__v2ModeBadge 未暴露"); out.ok = false; return out; }
      if (typeof N !== "function") { out.errors.push("__v2ModeNotice 未暴露"); out.ok = false; }
      if (typeof E !== "function") { out.errors.push("__v2ModeExhaust 未暴露"); out.ok = false; }
      const cases = [
        [null, "模式未知", "badge-mute"],
        [undefined, "模式未知", "badge-mute"],
        [{ value: "unknown", freshness: "unknown" }, "模式未知", "badge-mute"],
        [stubNone.unknown, "模式未知", "badge-mute"],
        [stubNone.multicarrier, "多载波模式", "badge-ok"],
        [stubNone.stale, "状态数据过期", "badge-warn"],
        [{ value: "single", freshness: "fresh", age_s: 0.06 }, "单载波模式", "badge-mute"],
        [{ value: "multicarrier", freshness: "stale" }, "状态数据过期", "badge-warn"],
      ];
      for (const [m, text, cls] of cases) {
        const b = B(m);
        if (!b || b.text !== text) out.errors.push(`__v2ModeBadge(${JSON.stringify(m)}) 文本应为 ${text}，实得 ${b && b.text}`);
        if (!b || b.cls !== cls) out.errors.push(`__v2ModeBadge(${JSON.stringify(m)}) 类应为 ${cls}，实得 ${b && b.cls}`);
      }
      const notices = [
        [stubNone.multicarrier, "多载波返向"],
        [stubNone.stale, "状态数据过期"],
        [stubNone.unknown, "会话模式未知"],
        [{ value: "single", freshness: "fresh" }, "单载波返向"],
      ];
      for (const [m, key] of notices) {
        const t = String(N(m));
        if (!t.includes(key)) out.errors.push(`__v2ModeNotice 应含「${key}」，实得 ${t.slice(0, 60)}…`);
      }
      const exhausts = [
        [stubNone.multicarrier, "多载波容量截断路径"],
        [stubNone.stale, "暂不可信"],
        [stubNone.unknown, "待会话模式判定"],
      ];
      for (const [m, key] of exhausts) {
        const t = String(E(m));
        if (!t.includes(key)) out.errors.push(`__v2ModeExhaust 应含「${key}」，实得 ${t}`);
      }
      if (out.errors.length) out.ok = false;
      return out;
    }, STUBS);
    if (errors.length) r.errors.push(...errors);
    if (!r.ok) { failures.push(...r.errors); console.log("[纯函数] FAIL\n  " + r.errors.join("\n  ")); }
    else console.log("[纯函数] OK：" + "四态徽标/notice/exhaust 映射正确");
    await page.close();
  }

  // ---------- 2) 真实页面（当前生产真实单载波会话） ----------
  async function realPage(modeStub, label, file, expect) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1850 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
    if (modeStub) {
      await page.route("**/api/v2/slots", async (route) => {
        const resp = await route.fetch();
        const body = resp.json();
        body.mode = modeStub;
        if (modeStub.freshness === "stale") {
          // 与 slots.stale 布尔同源的展示路径（前端 state3 才有 stale 横幅）；
          // 此处只测模式徽标，由 mode.freshness 派生。
        }
        await route.fulfill({ response: resp, json: body });
      });
    }
    await page.goto(`${BASE}/v2#/dama`, { waitUntil: "domcontentloaded" });
    // V2.2 五标签重构（2026-11-14）→ V2.2.6（2026-11-17）→ V2.2.7（2026-11-17）：
    // 「载波与资源」并入「终端资源」页且三区平铺；模式徽标迁至资源区头（id 不变）。
    // 物理载波真实状态区已删除——notice/耗尽文本的 DOM 断言随之移除，其口径由第 1) 部分纯函数断言完整覆盖。
    await page.waitForSelector(".dama-tab", { timeout: 15000 });
    await page.evaluate(() => window.__v2DamaTab("terminals"));
    // loadDama 并行请求 + 5s 轮询；自适应等待徽标达到期望终态
    //（2026-11-10 部署态加固：首屏数据渲染实测 ~2s，route.fetch 转发再叠加，
    //  预算 20s；断言失败仍如实暴露），避免固定等待与轮询窗口竞态
    const target = Array.isArray(expect.badges) ? expect.badges : [expect.badge];
    try {
      await page.waitForFunction((t) => {
        const el = document.getElementById("dama-mode-badge");
        // 徽标达到期望终态，且资源区已完成数据渲染（波形组卡在场，
        // 区别于路由渲染后的初始占位——unknown 态徽标文本与初值相同，须靠容器判定）
        const area = document.getElementById("dama-groups");
        const rendered = area && area.querySelector(".carrier-card");
        return el && t.includes(el.textContent.trim()) && !!rendered;
      }, target, { timeout: 20000 });
    } catch (e) { /* 超时则按实际值断言失败，给出真实差异 */ }
    await page.waitForTimeout(600);
    const badgeText = await page.evaluate(() => {
      const el = document.getElementById("dama-mode-badge");
      return el ? el.textContent.trim() : "(不存在)";
    });
    const badgeCls = await page.evaluate(() => {
      const el = document.getElementById("dama-mode-badge");
      return el ? el.className : "(不存在)";
    });
    if (errors.length === 0) { /* 无页面错误 */ }
    else errors.forEach((e) => failures.push(`[${label}] ` + e));
    assertEq(badgeText, errors, `[${label}] 徽标文本`, badgeText, expect.badge);    if (!badgeCls.includes(expect.cls)) errors.push(`[${label}] 徽标类应为含 ${expect.cls}，实得 ${badgeCls}`);
    const file_path = path.join(OUT, file);
    await page.screenshot({ path: file_path, fullPage: false });
    shots.push(file_path);
    if (errors.length) { failures.push(...errors); console.log(`[${label}] FAIL\n  ` + errors.join("\n  ")); }
    else console.log(`[${label}] OK：徽标=${badgeText}（${expect.cls}，V2.2.7 迁移至资源区头）`);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }

  // 真实单载波（未 mock，生产真实会话）
  await realPage(null, "真实单载波", "v2-dama-mode-single-real.png", {
    badge: "单载波模式", cls: "badge-mute",
  });
  // mock 多载波（V2.2.7：物理载波真实状态区已删，DOM 断言仅锚定模式徽标；
  // notice/耗尽文本口径由第 1) 部分纯函数断言覆盖，mock 语义不变）
  await realPage(STUBS.multicarrier, "mock 多载波", "v2-dama-mode-multicarrier.png", {
    badge: "多载波模式", cls: "badge-ok",
  });
  // mock 模式未知
  await realPage(STUBS.unknown, "mock 模式未知", "v2-dama-mode-unknown.png", {
    badge: "模式未知", cls: "badge-mute",
  });
  // mock 状态过期
  await realPage(STUBS.stale, "mock 状态过期", "v2-dama-mode-stale.png", {
    badge: "状态数据过期", cls: "badge-warn",
  });

  await browser.close();
  console.log("截图：\n  " + shots.join("\n  "));
  if (failures.length) {
    console.error(`模式显示回归失败（${failures.length} 项）：\n  ` + failures.join("\n  "));
    process.exit(1);
  }
  console.log("模式显示回归全部通过：单载波(真实) / 多载波 / 模式未知 / 状态数据过期 四态 OK");
})();
