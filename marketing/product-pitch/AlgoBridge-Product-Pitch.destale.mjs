// Chrome's screencast occasionally re-emits an older compositor frame after a newer one under load
// (visible as text that changes, reverts for a few frames, then changes again). This drops those
// frames and lets fps= hold the previous good frame, keeping every timestamp intact.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const W = 96, H = 54, N = W * H;
const PIXEL = 14;   // per-pixel delta that counts as a change
const SAME = 3;     // <= changed pixels: same picture
const DIFF = 12;    // >= changed pixels: clearly different picture
const LOOKBACK = 50;
const MAX_RUN = 20;

function signatures(input) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input,
    '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
  { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error('signature extraction failed');
  const frames = [];
  for (let i = 0; i + N <= r.stdout.length; i += N) frames.push(r.stdout.subarray(i, i + N));
  return frames;
}

const changed = (a, b) => { let c = 0; for (let i = 0; i < N; i++) if (Math.abs(a[i] - b[i]) > PIXEL) c++; return c; };

export function findStale(input) {
  const f = signatures(input);
  const good = [0];
  const stale = [];
  let run = [];
  const flush = (accept) => { if (accept) good.push(...run); else stale.push(...run); run = []; };
  for (let i = 1; i < f.length; i++) {
    const g = good.at(-1);
    let isStale = false;
    if (changed(f[i], f[g]) > SAME) {
      for (let k = good.length - 2; k >= 0 && good[k] >= i - LOOKBACK; k--) {
        const j = good[k];
        if (changed(f[i], f[j]) <= SAME && changed(f[j], f[g]) >= DIFF) { isStale = true; break; }
      }
    }
    if (isStale) {
      run.push(i);
      if (run.length > MAX_RUN) flush(true);
    } else {
      flush(false);
      good.push(i);
    }
  }
  flush(false);
  return { total: f.length, stale };
}

export function destale(input, output, fps = 25) {
  const { total, stale } = findStale(input);
  const ranges = [];
  for (const n of stale) {
    const last = ranges.at(-1);
    if (last && n === last[1] + 1) last[1] = n; else ranges.push([n, n]);
  }
  const select = ranges.length ? `select='not(${ranges.map(([a, b]) => `between(n,${a},${b})`).join('+')})',` : '';
  const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', input,
    '-vf', `${select}fps=${fps},format=yuv420p`, '-c:v', 'libx264', '-preset', 'fast', '-crf', '12', output],
  { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('destale encode failed');
  return { total, dropped: stale.length, ranges: ranges.map(([a, b]) => [+(a / fps).toFixed(2), +((b + 1) / fps).toFixed(2)]) };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const [input, output] = process.argv.slice(2);
  console.log(JSON.stringify(destale(input, output)));
}
