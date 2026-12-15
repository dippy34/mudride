// Dev tool: drive the game in headless Chromium and take screenshots along the way.
//   node tools/play.cjs "<query string>" [--size 1280x720] step...
// Steps:
//   wait:state=menu     wait until window.__info.<key> equals the value
//   wait:t>12           wait until window.__info.<key> is greater than the number
//   sleep:800           wait in milliseconds
//   shot:/path/out.png  save a screenshot
//   key:Space           press a key      down:KeyW / up:KeyW   hold / release
//   click:Ride          click the first button whose text contains the string
//   eval:<js>           run JavaScript in the page and print the result
//   info                print window.__info
const { chromium } = require('playwright');

(async () => {
  const args = process.argv.slice(2);
  const query = args.shift() || '';
  let width = 1280;
  let height = 720;
  let touch = false;
  if (args[0] === '--size') {
    args.shift();
    const [w, h] = args.shift().split('x').map(Number);
    width = w;
    height = h;
  }
  if (args[0] === '--touch') {
    args.shift();
    touch = true;
  }
  const port = process.env.PORT || '5173';
  const base = process.env.BASE || `http://localhost:${port}/`;
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch });
  const logs = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ''}`));
  const t0 = Date.now();
  await page.goto(`${base}${query ? '?' + query : ''}`, { waitUntil: 'load', timeout: 120000 });
  for (const step of args) {
    const i = step.indexOf(':');
    const cmd = i < 0 ? step : step.slice(0, i);
    const arg = i < 0 ? '' : step.slice(i + 1);
    try {
      if (cmd === 'wait') {
        const m = /^(\w+)(=|>|<)(.*)$/.exec(arg);
        await page.waitForFunction(
          ([k, op, v]) => {
            const info = window.__info;
            if (!info) return false;
            const x = info[k];
            if (op === '=') return String(x) === v;
            if (op === '>') return Number(x) > Number(v);
            return Number(x) < Number(v);
          },
          [m[1], m[2], m[3]],
          { timeout: 240000, polling: 200 },
        );
      } else if (cmd === 'sleep') {
        await page.waitForTimeout(parseInt(arg, 10));
      } else if (cmd === 'shot') {
        await page.screenshot({ path: arg });
        console.log(`shot ${arg} at ${Date.now() - t0} ms ${await page.evaluate(() => JSON.stringify(window.__info))}`);
      } else if (cmd === 'key') {
        await page.keyboard.press(arg);
      } else if (cmd === 'down') {
        await page.keyboard.down(arg);
      } else if (cmd === 'up') {
        await page.keyboard.up(arg);
      } else if (cmd === 'click') {
        await page.locator('button', { hasText: arg }).first().click({ timeout: 20000 });
      } else if (cmd === 'tap') {
        const [x, y] = arg.split(',').map(Number);
        await page.touchscreen.tap(x, y);
      } else if (cmd === 'eval') {
        console.log('eval:', await page.evaluate(arg));
      } else if (cmd === 'info') {
        console.log('info:', await page.evaluate(() => JSON.stringify(window.__info)));
      }
    } catch (e) {
      console.log(`[step failed] ${step}: ${String(e.message).split('\n')[0]}`);
      console.log('info:', await page.evaluate(() => JSON.stringify(window.__info)).catch(() => 'n/a'));
    }
  }
  for (const l of logs.slice(0, 30)) console.log(l);
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
