/* v6 前端时频图单元测试（真实 ECharts + 纯函数）
 * 1) 通过 __V2_NO_BOOT__ 在空页面加载生产 v2.js
 * 2) 调用 window.__v2SlotChart(fixture) 断言 option 结构（半开区间/物理载波分组/终端配色）
 * 3) 用真实 ECharts 渲染 canvas，断言无异常
 */
const { chromium } = require("playwright");

const BASE = "http://127.0.0.1:8765";
const FIXTURE = {
  state: 3,
  available: true,
  stale: false,
  superframes: [
    {
      ts: "2026-11-05 15:30:00.106", sf: 4001,
      plans: [
        { tal: "st1", phy_carrier_id: 0, slot_start: 0, slot_count: 10, sym_start: 0, sym_count: 10000, plan_kbit: 500, frame_id: 0, sf: 4001 },
        { tal: "st2", phy_carrier_id: 1, slot_start: 10, slot_count: 15, sym_start: 10000, sym_count: 15000, plan_kbit: 300, frame_id: 0, sf: 4001 },
      ],
    },
    {
      ts: "2026-11-05 15:30:00.212", sf: 4002,
      plans: [
        { tal: "st1", phy_carrier_id: 0, slot_start: 4, slot_count: 8, sym_start: 4000, sym_count: 8000, plan_kbit: 410, frame_id: 0, sf: 4002 },
        { tal: "st2", phy_carrier_id: 1, slot_start: 12, slot_count: 9, sym_start: 12000, sym_count: 9000, plan_kbit: 190, frame_id: 0, sf: 4002 },
      ],
    },
  ],
};

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: "/home/zpwei/.cache/TeleAgent/ms-playwright/chromium-1254/chrome-linux64/chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  await page.setContent("<!DOCTYPE html><html><head><meta charset='utf-8'></head><body><div id='chart' style='width:900px;height:300px'></div></body></html>");
  await page.addScriptTag({ url: `${BASE}/echarts.min.js` });
  await page.evaluate(() => { window.__V2_NO_BOOT__ = true; });
  await page.addScriptTag({ url: `${BASE}/v2.js` });

  const result = await page.evaluate((fixture) => {
    const out = { ok: true, errors: [] };
    const build = window.__v2SlotChart;
    if (typeof build !== "function") { out.ok = false; out.errors.push("__v2SlotChart 未暴露"); return out; }
    const opt = build(fixture, fixture.superframes[1].ts);
    if (!opt) { out.ok = false; out.errors.push("option 为空"); return out; }
    // 轴范围 = 最大 end (12+9=21)，且不得用 count 当 end
    if (opt.xAxis.max !== 21) out.errors.push("xAxis.max 应为 21，实际 " + opt.xAxis.max);
    // 物理载波分组
    if (JSON.stringify(opt.yAxis.data) !== JSON.stringify(["载波 0", "载波 1"])) out.errors.push("y 轴分组错误: " + JSON.stringify(opt.yAxis.data));
    // 两个终端两个系列，颜色不同
    if (opt.series.length !== 2) out.errors.push("series 数量应为 2");
    const s1 = opt.series.find((s) => s.name === "ST-1");
    const s2 = opt.series.find((s) => s.name === "ST-2");
    if (!s1 || !s2) out.errors.push("缺少 ST-1/ST-2 系列");
    if (s1.itemStyle.color === s2.itemStyle.color) out.errors.push("终端颜色未区分");
    // 半开区间数据 [start, start+count)
    const d1 = s1.data[0];
    if (d1[0] !== 4 || d1[1] !== 12) out.errors.push("ST-1 区间应为 [4,12)，实际 [" + d1[0] + "," + d1[1] + ")");
    if (d1[2] !== 0) out.errors.push("ST-1 物理载波索引应为 0");
    const d2 = s2.data[0];
    if (d2[2] !== 1) out.errors.push("ST-2 物理载波索引应为 1");
    // tooltip 文案含半开区间与容量
    const tip = opt.tooltip.formatter({ value: d1 });
    if (!tip.includes("[4, 12)") || !tip.includes("410")) out.errors.push("tooltip 内容不完整: " + tip);
    // 真实渲染
    try {
      const chart = echarts.init(document.getElementById("chart"));
      chart.setOption(opt);
      out.rendered = true;
    } catch (e) {
      out.errors.push("ECharts 渲染异常: " + e.message);
    }
    out.ok = out.errors.length === 0;
    return out;
  }, FIXTURE);

  // 截一张图作为证据
  await page.screenshot({ path: "/home/zpwei/opensand/test-platform/.temp/v6-artifacts/slot-chart-unit.png" });
  console.log(JSON.stringify({ result, pageErrors: errors }, null, 2));
  await browser.close();
  process.exit(result.ok && errors.length === 0 ? 0 : 1);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });