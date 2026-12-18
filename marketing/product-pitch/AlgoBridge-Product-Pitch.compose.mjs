import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { destale } from './AlgoBridge-Product-Pitch.destale.mjs';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const OUT = path.resolve('out-pitch');
const { markers } = JSON.parse(readFileSync(path.join(OUT, 'timeline.json'), 'utf8'));

const run = (args) => {
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
};

const TRIM = markers.find((m) => m.type === 'scene').t - 0.15;
const END = markers.find((m) => m.type === 'end').t + 0.4;
const L = +(END - TRIM).toFixed(3);
const rel = (t) => +(t - TRIM).toFixed(3);

/* ---------- Music bed ---------- */
const CHORDS = [
  [110, 164.81, 220, 261.63],   // Am
  [87.31, 130.81, 174.61, 220], // F
  [130.81, 164.81, 196, 261.63], // C
  [98, 146.83, 196, 246.94],    // G
];
const SEG = 8, STEP = 6;
const count = Math.ceil(L / STEP) + 1;
const musicParts = [];
const musicLabels = [];
for (let i = 0; i < count; i++) {
  const notes = CHORDS[i % CHORDS.length];
  const expr = notes.map((f) => `(0.5*sin(2*PI*${f}*t)+0.14*sin(4*PI*${f}*t)+0.05*sin(6*PI*${f}*t))`).join('+');
  musicParts.push(
    `aevalsrc='0.11*(${expr})*(0.8+0.2*sin(2*PI*0.18*t))':s=48000:d=${SEG},` +
    `afade=t=in:d=2.5,afade=t=out:st=${SEG - 2.5}:d=2.5,adelay=${i * STEP * 1000}|${i * STEP * 1000}[m${i}]`
  );
  musicLabels.push(`[m${i}]`);
}
// Dense-text scenes get a further ~-3 dB with 0.8 s ramps so the bed never jumps.
const scenes = markers.filter((m) => m.type === 'scene');
const DUCK_IDS = ['s4', 's7'];
const duck = scenes
  .map((m, i) => ({ id: m.id, a: rel(m.t), b: rel((scenes[i + 1] ?? markers.find((x) => x.type === 'end')).t) }))
  .filter((w) => DUCK_IDS.includes(w.id))
  .map((w) => `(1-0.3*clip(min((t-${w.a})/0.8\\,(${w.b}-t)/0.8)\\,0\\,1))`)
  .join('*');
const music =
  `${musicLabels.join('')}amix=inputs=${count}:normalize=0,lowpass=f=1600,` +
  `aecho=0.8:0.6:180|360:0.25|0.15,atrim=0:${L},afade=t=in:d=2.5,afade=t=out:st=${L - 3.5}:d=3.5,volume=0.25,` +
  `volume='${duck}':eval=frame,aformat=channel_layouts=stereo[music]`;

/* ---------- SFX (no transition whooshes; soft UI tones at volume=0.2) ---------- */
const sfx = [];
const sfxLabels = [];
const add = (src, t, label) => {
  const ms = Math.max(0, Math.round(rel(t) * 1000));
  sfx.push(`${src},adelay=${ms}|${ms}[${label}]`);
  sfxLabels.push(`[${label}]`);
};
const tones = {
  fail: `aevalsrc='0.36*(sin(2*PI*220*t)+0.6*sin(2*PI*174.61*t))*exp(-16*t)':s=48000:d=0.35,highpass=f=200,afade=t=out:st=0.25:d=0.1`,
  success: `aevalsrc='0.24*sin(2*PI*880*t)*exp(-5*t)+gte(t,0.13)*0.2*sin(2*PI*1318.5*t)*exp(-5*(t-0.13))':s=48000:d=1.3,aecho=0.7:0.5:90:0.3`,
  cta: `aevalsrc='0.22*sin(2*PI*659.25*t)*exp(-4*t)+gte(t,0.14)*0.2*sin(2*PI*880*t)*exp(-4*(t-0.14))+gte(t,0.28)*0.18*sin(2*PI*1318.5*t)*exp(-4*(t-0.28))':s=48000:d=1.8,aecho=0.7:0.5:110:0.3`,
};
// No SFX in the mix: music only. The sfx stem is kept as silence so the stem set stays the same.
void add; void tones;

// Stems stay unprocessed; only the master gets a peak limiter (no loudnorm, so the bed stays low under a voice).
const audioGraph = [
  ...musicParts,
  music,
  ...sfx,
  `anullsrc=r=48000:cl=stereo,atrim=0:${L}[sfx]`,
  `[music]asplit[mus1][mus2]`,
  `[sfx]asplit[sfx1][sfx2]`,
  `[mus2][sfx2]amix=inputs=2:normalize=0,alimiter=limit=0.89,atrim=0:${L}[master]`,
].join(';');
writeFileSync(path.join(OUT, 'audio-graph.txt'), audioGraph);
run([
  '-filter_complex_script', path.join(OUT, 'audio-graph.txt'),
  '-map', '[mus1]', '-ar', '48000', '-ac', '2', path.join(OUT, 'stem-music.wav'),
  '-map', '[sfx1]', '-ar', '48000', '-ac', '2', path.join(OUT, 'stem-sfx.wav'),
  '-map', '[master]', '-ar', '48000', '-ac', '2', path.join(OUT, 'audio.wav'),
]);

/* ---------- Video: drop stale screencast frames, then composite B-roll into the proof frame ---------- */
// Recording starts a little after the script clock; the corner flash gives the exact offset.
function videoLag(video, syncT) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-t', String(syncT + 5), '-i', video,
    '-vf', 'crop=24:24:1894:1054,scale=1:1,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  const i = r.stdout.findIndex((v) => v > 200);
  if (i < 0) throw new Error(`sync flash not found in ${video}`);
  return +(syncT - i / 25).toFixed(3);
}
const BROLL_INFO = JSON.parse(readFileSync(path.join(OUT, 'broll.json'), 'utf8'));
const lagPitch = videoLag(path.join(OUT, 'pitch-raw.webm'), markers.find((m) => m.type === 'sync').t);
const lagBroll = videoLag(path.join(OUT, 'broll-raw.webm'), BROLL_INFO.sync);
const pitchClean = destale(path.join(OUT, 'pitch-raw.webm'), path.join(OUT, 'pitch-clean.mp4'));
const brollClean = destale(path.join(OUT, 'broll-raw.webm'), path.join(OUT, 'broll-clean.mp4'));
console.log(JSON.stringify({ lagPitch, lagBroll, pitchClean, brollClean }));
run(['-ss', String(BROLL_INFO.start - lagBroll), '-t', String(BROLL_INFO.duration), '-i', path.join(OUT, 'broll-clean.mp4'),
  '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', path.join(OUT, 'broll.mp4')]);
const broll = markers.find((m) => m.type === 'broll');
const off = broll.t - lagPitch;
const d = broll.duration;
const videoGraph =
  `[1:v]scale=1296:729:flags=lanczos,format=yuva420p,fade=t=in:st=0:d=0.5:alpha=1,fade=t=out:st=${(d - 0.5).toFixed(2)}:d=0.5:alpha=1,` +
  `setpts=PTS-STARTPTS+${off.toFixed(3)}/TB[b];` +
  `[0:v][b]overlay=312:146:eof_action=pass:enable='between(t,${off.toFixed(3)},${(off + d).toFixed(3)})',` +
  `trim=start=${(TRIM - lagPitch).toFixed(3)}:duration=${L},setpts=PTS-STARTPTS,fps=30,format=yuv420p[v]`;
run([
  '-i', path.join(OUT, 'pitch-clean.mp4'),
  '-i', path.join(OUT, 'broll.mp4'),
  '-i', path.join(OUT, 'audio.wav'),
  '-filter_complex', videoGraph,
  '-map', '[v]', '-map', '2:a',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18',
  '-c:a', 'aac', '-b:a', '192k',
  '-movflags', '+faststart', '-shortest',
  path.join(OUT, 'pitch-v4.mp4'),
]);
run(['-i', path.join(OUT, 'pitch-v4.mp4'), '-map', '0:v', '-c', 'copy', '-movflags', '+faststart', path.join(OUT, 'pitch-v4-noaudio.mp4')]);

/* ---------- SRT for a human voice-over ---------- */
const cues = [];
const events = markers.filter((m) => m.type === 'caption' || m.type === 'caption-clear');
events.forEach((m, i) => {
  if (m.type !== 'caption') return;
  const next = events[i + 1];
  cues.push({ start: rel(m.t) + 0.1, end: next ? rel(next.t) + 0.05 : L, text: m.text });
});
const ts = (s) => {
  const ms = Math.round(s * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
writeFileSync(path.join(OUT, 'pitch-v4.srt'),
  cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`).join('\n'));

console.log(JSON.stringify({ trim: TRIM, duration: L, brollAt: rel(broll.t), cues: cues.length }));
