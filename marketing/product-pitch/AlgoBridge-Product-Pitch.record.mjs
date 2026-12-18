import { chromium } from 'playwright-core';
import { renameSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT = path.resolve('out-pitch');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROLL = JSON.parse(readFileSync(path.join(OUT, 'broll.json'), 'utf8'));
const BROLL_AT = 900;
const brollMs = (seg) => BROLL_AT + Math.round(BROLL.segments[seg] * 1000);

// Durations come from reading time, not the other way round.
const SCENE_IN = 550;      // outgoing scene eases out; first moment lands smoothly with the new one
const END_BREATH = 2000;   // pause after the last line of a scene
const readMs = (html) => Math.max(3400, Math.round(html.replace(/<[^>]+>/g, '').length / 15 * 1000) + 700);

// Each scene has 2–3 moments (a `wave` of items entering together); other steps only change the line.
const SCRIPT = {
  s1: [
    { wave: ['1a'], say: 'Operar sobre Algorand no debería obligarte a <b>custodiar llaves privadas</b>.' },
    { wave: ['1b'], say: '<b>AlgoBridge</b> prepara, valida y simula operaciones atómicas por API.' },
    { wave: ['1c'], say: 'La firma y los fondos quedan <b>100 % en manos del cliente</b>.' },
  ],
  s2: [
    { wave: ['2a'], say: 'Integrar Algorand en B2B tiene <b>tres frenos</b>:' },
    { wave: ['2b', '2c', '2d'], say: '1. El riesgo de <b>custodiar llaves</b> en servidor.' },
    { say: '2. La complejidad de <b>grupos atómicos</b>, ABI y Box Storage.' },
    { say: '3. Transacciones que <b>fallan en cadena</b>.' },
  ],
  s3: [
    { wave: ['3a', '3b', '#p1', '#a1', '#p2'], say: 'AlgoBridge actúa como <b>compositor y observador</b>.' },
    { say: 'Compone el grupo con tope de comisión: <b>≤ 5000 µALGO</b>.' },
    { wave: ['#a2', '#p3', '3c'], sfx: 'fail', say: 'Lo simula en <b>dry-run</b> antes de entregar un solo byte.' },
    { say: 'Si va a fallar: <b>400 SIMULATION_FAILED</b>, antes de firmar.' },
    { wave: ['#a3', '#p4.ok-lit', '#a4', '#p5.ok-lit', '3d'], sfx: 'success', say: 'Si pasa: <b>ATG sin firmar</b> para tu Wallet, HSM o KMS.' },
  ],
  s4: [
    { wave: ['4a'], say: 'Cada petición es <b>trazable y auditable</b>.' },
    { wave: ['4b', '4c', '4d'], say: '<b>Idempotencia:</b> misma clave, distinto payload → 409.' },
    { say: '<b>Box Storage</b> y ciclo PREPARED → CONFIRMED.' },
    { say: '<b>Webhooks HMAC-SHA256</b> con ventana de ±300 s.' },
  ],
  s5: [
    { wave: ['5a'], say: 'Tu equipo consume <b>REST estándar</b>; Algorand aporta la finalidad.' },
    { wave: ['5b', '5c', '5d', '5e'], say: 'Pagos, Real Estate, ticketing y vesting — <b>sin custodia</b>.', extra: 2500 },
  ],
  s6: [
    { wave: ['6a'], say: 'Contrato OpenAPI estricto, <b>verificable sin código propietario</b>.' },
    { wave: ['6b'], sfx: 'cta', say: 'Pruébalo: <b>jheyssond.github.io/AlgoBridge.Portfolio</b>', extra: 3000 },
  ],
};
const sceneMs = (steps) => SCENE_IN + steps.reduce((n, s) => n + readMs(s.say) + (s.extra ?? 0), 0) + END_BREATH;

const ORDER = ['s1', 's2', 's3', 's4', 's7', 's5', 's6'];
const PLAN = ORDER.map((id) => ({
  id,
  ms: id === 's7' ? BROLL_AT + Math.round(BROLL.duration * 1000) - 350 : sceneMs(SCRIPT[id]),
}));
const TOTAL = PLAN.reduce((n, s) => n + s.ms, 0);

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } },
  colorScheme: 'dark',
});
const tPage = Date.now();
const page = await context.newPage();
await page.goto(pathToFileURL(path.resolve('pitch.html')).href, { waitUntil: 'load' });
await sleep(500);

const markers = [];
const now = () => (Date.now() - tPage) / 1000;
const mark = (type, extra = {}) => markers.push({ type, t: now(), ...extra });
async function caption(html) {
  mark('caption', { text: html.replace(/<[^>]+>/g, '') });
  await page.evaluate((h) => window.__caption(h), html);
}

// White corner flash before the first scene (trimmed out): compose.mjs maps marker time onto video time with it.
await page.evaluate(() => {
  const s = document.createElement('div');
  s.id = '__sync';
  Object.assign(s.style, { position: 'fixed', right: '0', bottom: '0', width: '32px', height: '32px', background: '#fff', zIndex: '2147483647' });
  document.documentElement.append(s);
});
mark('sync');
await sleep(300);
await page.evaluate(() => document.getElementById('__sync').remove());
await sleep(300);

let sceneIndex = 0;
let sceneStart = 0;
let elapsedPlan = 0;
const at = async (ms) => { const wait = sceneStart + ms - Date.now(); if (wait > 0) await sleep(wait); };
async function scene(id) {
  const plan = PLAN[sceneIndex];
  if (plan.id !== id) throw new Error(`Plan mismatch: ${id}`);
  sceneStart = Date.now();
  elapsedPlan += plan.ms;
  mark('scene', { id, index: sceneIndex });
  await page.evaluate(([i, p, ms]) => { window.__scene(i); window.__setProgress(p, null, ms); },
    [id, (elapsedPlan / TOTAL) * 100, plan.ms]);
  sceneIndex++;
  await at(SCENE_IN);
}
const endScene = () => at(PLAN[sceneIndex - 1].ms);

async function play(id) {
  await scene(id);
  let t = SCENE_IN;
  for (const step of SCRIPT[id]) {
    await at(t);
    if (step.wave) await page.evaluate((items) => window.__wave(items), step.wave);
    if (step.sfx) mark('sfx', { kind: step.sfx });
    await caption(step.say);
    t += readMs(step.say) + (step.extra ?? 0);
  }
  await endScene();
}

await play('s1');
await play('s2');
await play('s3');
await play('s4');

// Live verification: lines follow the B-roll's own focus moments.
await scene('s7');
await page.evaluate(() => window.__reveal('7a'));
await caption('Contrato y firmas <b>comprobables en el navegador</b>.');
await at(BROLL_AT); mark('broll', { duration: BROLL.duration });
await at(brollMs('swap') + 1700);
await caption('Invariantes calculadas <b>desde los bytes sin firmar</b>: PASS.');
await at(brollMs('simulate') + 900);
await caption('Fail-Fast real: <b>400 SIMULATION_FAILED</b>.');
await at(brollMs('valid') - 300);
await caption('Webhook firmado y fresco: <b>válido</b>.');
await at(brollMs('reject') - 300);
await caption('Un byte alterado: <b>firma rechazada</b>.');
await endScene();

await play('s5');
await play('s6');
mark('end');

const videoPath = await page.video().path();
await context.close();
await browser.close();
renameSync(videoPath, path.join(OUT, 'pitch-raw.webm'));
writeFileSync(path.join(OUT, 'timeline.json'), JSON.stringify({ totalPlanMs: TOTAL, plan: PLAN, markers }, null, 2));
console.log(JSON.stringify({ totalPlanMs: TOTAL, plan: PLAN.map((p) => `${p.id}:${(p.ms / 1000).toFixed(1)}`).join(' ') }));
