// The original, in Chromium: node orig.cjs OUT.png "?dev&opening=0" [WxH] [step ...]
// Every run starts with a garden of 2 sections, 5 subjects and 60 made-up days, unless a step is "new" (a first launch: onboarding).
// SCALE=2 in the environment draws it as a screen of that scale does.
// A step: "js:<expression>" | "click:<css or text=..>" | "hover:<..>" | "fill:<css>=<text>" | "press:<Key>" | "mouse:X,Y" (a click) | "move:X,Y" | "drag:X,Y,DX,DY" | "wheel:DY" | "wait:<ms>" | "html:<css>" (prints outerHTML) | "text:<css>"
const { chromium } = require('playwright');
(async () => {
  const [out, query, size = '1100x720', ...steps] = process.argv.slice(2);
  const [w, h] = size.split('x').map(Number);
  // Playwright's own scale only stretches the page: a canvas is told of it when the browser itself runs at that scale.
  const scale = Number(process.env.SCALE || 1);
  const b = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`] });
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await p.goto('http://localhost:1420/' + query, { waitUntil: 'load' });
  await p.waitForTimeout(1500);
  if (!steps.includes('new')) {
    await p.evaluate(async () => {
      const t = window.__tilth, s = t.store;
      const a = await s.createSection('IB'), b = await s.createSection('SAT');
      const made = []; for (const [n, c] of [['Economics', a], ['Math AA', a], ['Chinese B', a], ['Reading', b], ['Math', b]]) made.push(await s.createSubject(n, c.id));
      await s.setSetting('onboarded', '1'); await s.setSetting('tour.done', '1');
      (t.demoStats ? t.demoStats.bind(t) : t.devStore.demoStats.bind(t.devStore))(60, 1);
      await s.updateSubject(made[0].id, { name: 'Economics' });
    });
    await p.reload({ waitUntil: 'load' }); await p.waitForTimeout(1800);
  }
  for (const s of steps) {
    if (s === 'new') continue;
    const i = s.indexOf(':'); const [k, a] = [s.slice(0, i), s.slice(i + 1)];
    try {
      if (k === 'js') { const r = await p.evaluate(a); if (r !== undefined) console.log(JSON.stringify(r)); }
      else if (k === 'click') await p.click(a, { timeout: 4000 });
      else if (k === 'hover') await p.hover(a, { timeout: 4000 });
      else if (k === 'fill') { const j = a.lastIndexOf('='); await p.fill(a.slice(0, j), a.slice(j + 1), { timeout: 4000 }); }
      else if (k === 'press') await p.keyboard.press(a);
      else if (k === 'wait') await p.waitForTimeout(Number(a));
      else if (k === 'mouse') { const [x, y] = a.split(',').map(Number); await p.mouse.click(x, y); }
      else if (k === 'move') { const [x, y] = a.split(',').map(Number); await p.mouse.move(x, y); }
      else if (k === 'drag') { const [x, y, dx, dy] = a.split(',').map(Number); await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx, y + dy); await p.mouse.up(); }
      else if (k === 'wheel') await p.mouse.wheel(0, Number(a));
      else if (k === 'html') console.log((await p.locator(a).first().evaluate((e) => e.outerHTML)).slice(0, 6000));
      else if (k === 'text') console.log((await p.locator(a).first().innerText()).slice(0, 3000));
    } catch (e) { console.log('step failed', s, String(e).split('\n')[0]); }
    await p.waitForTimeout(250);
  }
  await p.screenshot({ path: out });
  await b.close();
})();
