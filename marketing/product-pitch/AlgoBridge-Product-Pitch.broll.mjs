import { chromium } from 'playwright-core';
import { renameSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('out-pitch');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const overlay = () => {
  const install = () => {
    if (document.getElementById('__rec-style')) return;
    document.body.style.zoom = '1.5';
    const style = document.createElement('style');
    style.id = '__rec-style';
    style.textContent = `
      #__cursor{position:fixed;left:0;top:0;width:34px;height:34px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px)}
      #__cursor svg{width:34px;height:34px;filter:drop-shadow(0 3px 6px rgba(0,0,0,.6))}
      .__ripple{position:fixed;width:56px;height:56px;margin:-28px 0 0 -28px;border-radius:50%;border:3px solid #00E5FF;
        z-index:2147483646;pointer-events:none;animation:__rip .55s ease-out forwards}
      @keyframes __rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}
      .__focus{outline:3px solid #00E5FF !important;outline-offset:6px;border-radius:10px;
        box-shadow:0 0 0 9999px rgba(14,17,24,.35),0 0 32px rgba(0,229,255,.35) !important;
        transition:outline-color .3s,box-shadow .4s;position:relative;z-index:5}`;
    document.head.append(style);
    const cursor = document.createElement('div');
    cursor.id = '__cursor';
    cursor.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 2l15 11.5-6.6.9 3.9 7.4-2.9 1.4-3.8-7.5L4 20z" fill="#fff" stroke="#0E1118" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    document.documentElement.append(cursor);
    addEventListener('mousemove', (e) => { cursor.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`; }, true);
    addEventListener('mousedown', (e) => {
      const r = document.createElement('div');
      r.className = '__ripple';
      r.style.left = e.clientX + 'px';
      r.style.top = e.clientY + 'px';
      document.documentElement.append(r);
      setTimeout(() => r.remove(), 600);
    }, true);
    window.__scrollTo = (y, ms) => new Promise((resolve) => {
      const start = scrollY;
      const end = Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, y));
      const t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / ms);
        const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        scrollTo(0, start + (end - start) * k);
        t < 1 ? requestAnimationFrame(step) : resolve();
      };
      requestAnimationFrame(step);
    });
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', install) : install();
};

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  bypassCSP: true,
  recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } },
  colorScheme: 'dark',
});
await context.addInitScript(overlay);
const tPage = Date.now();
const page = await context.newPage();
await page.goto('http://localhost:4173/demo.html', { waitUntil: 'networkidle' });
await page.waitForSelector('#evidence tr');
// White corner flash: compose.mjs finds it in the video to map script time onto video time.
await page.evaluate(() => {
  const s = document.createElement('div');
  s.id = '__sync';
  Object.assign(s.style, { position: 'fixed', right: '0', bottom: '0', width: '32px', height: '32px', background: '#fff', zIndex: '2147483647' });
  document.documentElement.append(s);
});
const sync = (Date.now() - tPage) / 1000;
await sleep(300);
await page.evaluate(() => document.getElementById('__sync').remove());
await page.evaluate(() => window.__scrollTo(document.querySelector('#a-title').getBoundingClientRect().top + scrollY - 144, 1));
await page.mouse.move(1300, 620);
await sleep(400);
const start = (Date.now() - tPage) / 1000;
const segments = { swap: 0 };

let mouse = { x: 1300, y: 620 };
async function moveTo(x, y, ms = 480) {
  const from = { ...mouse };
  const t0 = Date.now();
  for (;;) {
    const t = Math.min(1, (Date.now() - t0) / ms);
    const k = ease(t);
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    if (t === 1) break;
    await sleep(14);
  }
  mouse = { x, y };
}
const center = async (sel) => {
  const b = await page.locator(sel).first().boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
async function click(sel) {
  const [x, y] = await center(sel);
  await moveTo(x, y);
  await sleep(200);
  await page.mouse.down();
  await sleep(80);
  await page.mouse.up();
}
const hover = async (sel, ms) => { const [x, y] = await center(sel); await moveTo(x, y, ms); };
const scrollToEl = async (sel, off = 96, ms = 800) => {
  const y = await page.evaluate(([s, o]) => document.querySelector(s).getBoundingClientRect().top + scrollY - o * 1.5, [sel, off]);
  await page.evaluate(([y, ms]) => window.__scrollTo(y, ms), [y, ms]);
};

const focus = (sel) => page.evaluate((s) => document.querySelector(s).classList.add('__focus'), sel);
const unfocus = () => page.evaluate(() => document.querySelectorAll('.__focus').forEach((e) => e.classList.remove('__focus')));

// 1. Atomic swap: one focus — the invariants computed from the unsigned bytes
await sleep(600);
await scrollToEl('#b-title', 96, 900);
await sleep(300);
await focus('#invariants');
await hover('#invariants li:nth-child(8)', 500);
await sleep(3600);
await unfocus();

// 2. Fail-Fast: one focus — the 400 response body
segments.simulate = (Date.now() - tPage) / 1000 - start;
await scrollToEl('#a-title', 96, 800);
await click('#tab-simulate');
await sleep(500);
await focus('#res-body');
await hover('#res-status', 450);
await sleep(3400);
await unfocus();

// 3. Webhook: payload and verdict share one fixed frame (no scroll between match and mismatch)
segments.webhook = (Date.now() - tPage) / 1000 - start;
await click('#tab-webhook');
await page.waitForFunction(() => {
  const y = scrollY;
  return new Promise((r) => setTimeout(() => r(scrollY === y), 120));
}, null, { polling: 150 });
await scrollToEl('#wh-payload', 70, 500);
await sleep(300);
await click('#wh-resign');
await page.waitForSelector('#wh-result:not([hidden])');
segments.valid = (Date.now() - tPage) / 1000 - start;
await focus('#wh-verdict');
await sleep(2600);
await unfocus();
const range = await page.evaluate(() => {
  const v = document.getElementById('wh-payload').value;
  const i = v.indexOf('"confirmedRound":"16"') + '"confirmedRound":"'.length;
  return [i, i + 2];
});
await click('#wh-payload');
await page.evaluate(([a, b]) => { const ta = document.getElementById('wh-payload'); ta.focus(); ta.setSelectionRange(a, b); }, range);
await page.keyboard.type('17', { delay: 160 });
await sleep(250);
await click('#wh-verify');
await page.waitForSelector('#wh-result:not([hidden])');
segments.reject = (Date.now() - tPage) / 1000 - start;
await focus('#wh-verdict');
await hover('#wh-verdict', 400);
await sleep(3000);

const end = (Date.now() - tPage) / 1000;
const videoPath = await page.video().path();
await context.close();
await browser.close();
renameSync(videoPath, path.join(OUT, 'broll-raw.webm'));
const info = { sync, start, duration: +(end - start).toFixed(2), segments };
writeFileSync(path.join(OUT, 'broll.json'), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info));
