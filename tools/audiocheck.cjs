// Dev tool: render a scripted session through the audio engine offline and print loudness numbers.
//   node tools/audiocheck.cjs ["mood=moody&night=1"]      (needs the dev server and Playwright)
const { chromium } = require('playwright');

(async () => {
  const query = process.argv[2] || '';
  const port = process.env.PORT || '5173';
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://localhost:${port}/tools/audiocheck.html${query ? '?' + query : ''}`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__audio, null, { timeout: 180000 });
  console.log(await page.evaluate(() => document.getElementById('out').textContent));
  for (const e of errs) console.log('[pageerror]', e);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
