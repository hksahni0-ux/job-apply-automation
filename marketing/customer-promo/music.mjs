// Copied from the CompanyLens UK video (companyhouse/sales/video/source). OUT=<path> sets the output.
// Composes an original background track for the video (no samples, no
// licensing): calm ambient-tech bed — soft pads, held bass, sparse electric-piano
// arpeggio and a very light kick/shaker at 88 BPM,
// arranged around the video's sections. Writes public/music.wav.
// Usage: node music.mjs <durationSeconds> <beatInAt> <outroAt>
import fs from 'node:fs';

const [DUR = 160, BEAT_IN = 16.3, OUTRO_AT = 137.8] = process.argv.slice(2).map(Number);
const SR = 44100, N = Math.ceil(DUR * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const BPM = 88, BEAT = 60 / BPM, BAR = BEAT * 4;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Band-limited saw wavetable (pads), sine table.
const TBL = 4096;
const saw = new Float32Array(TBL);
for (let i = 0; i < TBL; i++) { let v = 0; for (let k = 1; k <= 12; k++) v += Math.sin((2 * Math.PI * k * i) / TBL) / k; saw[i] = v * 0.55; }
const look = (tbl, ph) => tbl[(ph * TBL) & (TBL - 1)];

// Cmaj7 – Am7 – Fmaj7 – G6: warm, settled, quietly optimistic.
const CHORDS = [
  { pad: [52, 55, 59, 64], bass: 36, arp: [64, 67, 71, 72] },
  { pad: [52, 55, 60, 64], bass: 33, arp: [64, 67, 69, 72] },
  { pad: [53, 57, 60, 64], bass: 29, arp: [65, 69, 72, 76] },
  { pad: [52, 55, 59, 62], bass: 31, arp: [62, 67, 71, 74] },
];
const chordAt = (t) => CHORDS[((Math.floor(t / BAR) % 4) + 4) % 4];

// Section intensities (0..1) by time, smoothed so layers fade rather than cut.
const smooth = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));
const layers = (t) => {
  const end = DUR - 6; // last bars: everything resolves out
  const beat = smooth(t, BEAT_IN - 1, BEAT_IN + 1) * (1 - smooth(t, OUTRO_AT - 1.5, OUTRO_AT + 0.5));
  const arp = smooth(t, 7, 9) * (1 - smooth(t, end, DUR - 1));
  const bass = smooth(t, 7, 10) * (1 - smooth(t, end - 2, DUR - 2));
  const pad = smooth(t, 0, 2.5) * (1 - smooth(t, DUR - 3.5, DUR - 0.2));
  return { beat, arp, bass, pad };
};

// ---- pads: two alternating banks (even/odd bars) of 4 notes × 3 detuned
// voices, each with a soft attack and a release that overlaps the next chord.
{
  const det = [-0.07, 0, 0.07];
  const phases = [0, 1].map(() => new Float64Array(12).map(() => Math.random()));
  let lpL = 0, lpR = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR, barIdx = Math.floor(t / BAR), bt = t - barIdx * BAR;
    let l = 0, r = 0;
    for (let bank = 0; bank < 2; bank++) {
      // This bank's chord started on the most recent bar with matching parity.
      const own = barIdx % 2 === bank ? barIdx : barIdx - 1;
      if (own < 0) continue;
      const since = t - own * BAR;
      const env = since < BAR ? Math.min(1, since / 0.9) : Math.max(0, 1 - (since - BAR) / 1.3);
      if (env <= 0) continue;
      const chord = CHORDS[own % 4];
      for (let n = 0; n < 4; n++) {
        const f = mtof(chord.pad[n]);
        for (let v = 0; v < 3; v++) {
          const idx = n * 3 + v;
          phases[bank][idx] = (phases[bank][idx] + (f * Math.pow(2, det[v] / 12)) / SR) % 1;
          const smp = look(saw, phases[bank][idx]) * env;
          if (v === 0) l += smp; else if (v === 2) r += smp; else { l += smp * 0.7; r += smp * 0.7; }
        }
      }
    }
    const lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * t / (BAR * 2));
    const cutoff = 0.022 + 0.014 * lfo; // dark, gentle filter movement
    lpL += cutoff * (l - lpL); lpR += cutoff * (r - lpR);
    const g = layers(t).pad * 0.12;
    L[i] += lpL * g; R[i] += lpR * g;
  }
}

// ---- bass: held root per bar, soft attack and slow decay (no pulsing)
{
  let ph = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR, f = mtof(chordAt(t).bass + 12);
    ph = (ph + f / SR) % 1;
    const bt = t % BAR;
    const env = Math.min(1, bt / 0.08) * (0.55 + 0.45 * Math.exp(-bt * 1.2)) * Math.min(1, (BAR - bt) / 0.12);
    const s = Math.sin(2 * Math.PI * ph) + 0.12 * Math.sin(4 * Math.PI * ph);
    const g = layers(t).bass * 0.13 * env;
    L[i] += s * g; R[i] += s * g;
  }
}

// ---- arpeggio: sparse electric-piano eighths with rests, soft echo
{
  const step = BEAT / 2;
  const pattern = [0, -1, 2, 1, -1, 3, 2, -1]; // -1 = rest
  const dry = new Float32Array(N);
  for (let k = 0; k * step < DUR; k++) {
    const t0 = k * step, g = layers(t0).arp, slot = pattern[k % 8];
    if (g <= 0.001 || slot < 0) continue;
    const f = mtof(chordAt(t0).arp[slot]);
    const len = Math.floor(1.4 * SR), s0 = Math.floor(t0 * SR);
    for (let j = 0; j < len && s0 + j < N; j++) {
      const tt = j / SR, env = Math.exp(-tt * 3.2) * Math.min(1, tt * 250);
      const x = 2 * Math.PI * f * tt;
      // sine + soft bell partial, with a slow tremolo — a Rhodes-like tone
      const tone = Math.sin(x) + 0.22 * Math.sin(2 * x) * Math.exp(-tt * 6) + 0.05 * Math.sin(4.01 * x) * Math.exp(-tt * 12);
      dry[s0 + j] += tone * env * 0.045 * g * (1 + 0.08 * Math.sin(2 * Math.PI * 4.5 * tt));
    }
  }
  const d = Math.floor(BEAT * 0.75 * SR);
  for (let i = 0; i < N; i++) {
    const eL = i >= d ? dry[i - d] * 0.3 : 0, eR = i >= 2 * d ? dry[i - 2 * d] * 0.2 : 0;
    L[i] += dry[i] * 0.85 + eL; R[i] += dry[i] * 0.85 + eR;
  }
}

// ---- drums: very soft kick on beats 1 and 3, gentle shaker on the eighths
{
  let seed = 7; const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
  for (let h = 0; h * (BEAT / 2) < DUR; h++) {
    const t0 = h * (BEAT / 2), g = layers(t0).beat;
    if (g <= 0.001) continue;
    const s0 = Math.floor(t0 * SR);
    if (h % 4 === 0) {
      let ph = 0;
      for (let j = 0; j < 0.35 * SR && s0 + j < N; j++) {
        const tt = j / SR, f = 46 + 50 * Math.exp(-tt * 25);
        ph += f / SR;
        const smp = Math.sin(2 * Math.PI * ph) * Math.exp(-tt * 8) * 0.2 * g;
        L[s0 + j] += smp; R[s0 + j] += smp;
      }
    }
    let hp = 0, prevN = 0;
    const acc = h % 2 === 1 ? 1 : 0.55;
    for (let j = 0; j < 0.09 * SR && s0 + j < N; j++) {
      const nz = noise(); hp = 0.85 * (hp + nz - prevN); prevN = nz;
      const tt = j / SR, env = Math.min(1, tt * 120) * Math.exp(-tt * 45);
      const smp = hp * env * 0.022 * g * acc;
      L[s0 + j] += smp * 0.7; R[s0 + j] += smp;
    }
  }
}

// ---- master: gentle saturation, normalise to -3 dBFS, 16-bit WAV
let peak = 0;
for (let i = 0; i < N; i++) { L[i] = Math.tanh(L[i] * 1.2); R[i] = Math.tanh(R[i] * 1.2); peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
const norm = 0.707 / peak;
const buf = Buffer.alloc(44 + N * 4);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), 44 + i * 4);
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), 46 + i * 4);
}
fs.writeFileSync(process.env.OUT || 'public/music.wav', buf);
console.log(`music.wav: ${DUR}s, peak normalised from ${peak.toFixed(2)}`);
