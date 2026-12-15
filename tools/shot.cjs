// Dev tool: load the game in headless Chromium and save a screenshot.
//   node tools/shot.cjs "<query string>" out.png [width height] [waitMs]
const { chromium } = require('playwright');

(async () => {
  const query = process.argv[2] || '';
  const out = process.argv[3] || 'shot.png';
  const width = parseInt(process.argv[4] || '1280', 10);
  const height = parseInt(process.argv[5] || '720', 10);
  const wait = parseInt(process.argv[6] || '1500', 10);
  const port = process.env.PORT || '5173';
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ''}`));
  await page.goto(`http://localhost:${port}/?${query}`, { waitUntil: 'load', timeout: 120000 });
  const t0 = Date.now();
  try {
    await page.waitForFunction(() => (window.__frames || 0) >= 3, null, { timeout: 180000 });
  } catch (e) {
    logs.push('[shot] timed out waiting for frames');
  }
  await page.waitForTimeout(wait);
  const info = await page.evaluate(() => JSON.stringify({ frames: window.__frames, info: window.__info }));
  await page.screenshot({ path: out });
  console.log(`saved ${out} after ${Date.now() - t0} ms ${info}`);
  for (const l of logs.slice(0, 40)) console.log(l);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
