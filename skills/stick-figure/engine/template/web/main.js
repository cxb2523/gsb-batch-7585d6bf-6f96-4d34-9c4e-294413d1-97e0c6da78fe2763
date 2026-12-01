// ---------- compositor: shots, transitions, captions, grade ----------
const canvas = document.getElementById('c'); canvas.width = W; canvas.height = H;
const out = canvas.getContext('2d');
const buf = document.createElement('canvas'); buf.width = W; buf.height = H; const bctx = buf.getContext('2d');
const WARP = window.WARP || null;
// warp anchors are [old_seconds, new_seconds]; 0 = old (the take shots.js was timed to), 1 = new (this take)
function warpMap(x, from, to) { if (!WARP) return x; const A = WARP.anchors; if (x <= A[0][from]) return x - A[0][from] + A[0][to]; for (let i = 0; i < A.length - 1; i++) if (x <= A[i + 1][from]) { const k = (x - A[i][from]) / (A[i + 1][from] - A[i][from]); return A[i][to] + k * (A[i + 1][to] - A[i][to]); } const L = A[A.length - 1]; return x - L[from] + L[to]; }
const toOld = t => warpMap(t, 1, 0), toNew = t => warpMap(t, 0, 1);
const LAST_END = SHOTS[SHOTS.length - 1].end;
// picture length: the end of the new take when there is a warp (audio decides), else the last shot
const DUR = WARP ? WARP.new_end : LAST_END;
const clampT = x => Math.min(Math.max(x, 0), DUR);
// one warp for shot bounds, whip windows and render.js: everything below reads these
const SHOT_SPANS = SHOTS.map((s, i) => [clampT(toNew(s.start)), i === SHOTS.length - 1 ? DUR : clampT(toNew(s.end))]);
window.SHOT_SPANS = SHOT_SPANS;
// unrounded frame bounds, so a still at time t and a segment render agree to the frame
function frameOf(tNew) { return Math.round(tNew * FPS); }
const TOTAL_FRAMES = frameOf(DUR);

// grain tiles
const grains = [];
for (let k = 0; k < 4; k++) { const g = document.createElement('canvas'); g.width = g.height = 256; const gc = g.getContext('2d'); const id = gc.createImageData(256, 256); const R = rng(k + 11); for (let i = 0; i < id.data.length; i += 4) { const v = 128 + (R() - .5) * 120; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255; } gc.putImageData(id, 0, 0); grains.push(g); }

// captions: 1-2 word chunks, built and held on the NEW timeline (WORDS already carry new-take times)
const CHUNKS = (() => {
  const ch = []; let cur = null;
  WORDS.forEach((w, i) => {
    const prev = WORDS[i - 1];
    const brk = !cur || cur.words.length >= 2 || (cur.text + ' ' + w.w).length > 13 || /[.,?!]$/.test(prev ? prev.w : '') || (prev && prev.line !== w.line);
    if (brk) { cur = { words: [w], text: w.w, s: w.s, e: w.e }; ch.push(cur); } else { cur.words.push(w); cur.text += ' ' + w.w; cur.e = w.e; }
  });
  for (let i = 0; i < ch.length; i++) {
    const c = ch[i], n = ch[i + 1];
    const end = n && n.s - c.e < .5 ? n.s : c.e + .25;
    c.e = Math.min(end, DUR);
    if (i === ch.length - 1) c.e = Math.min(c.e + .3, DUR);   // let the last caption reach the final frame
    c.s = Math.max(0, Math.min(c.s, c.e - .05));
  }
  return ch;
})();
// caption style: all lowercase, no punctuation (hyphens become spaces; letters, digits and % stay)
const capText = s => s.toLowerCase().replace(/[-\u2013\u2014]/g, ' ').replace(/[^\p{L}\p{N}% ]/gu, '').replace(/\s+/g, ' ').trim();
function drawCaption(ctx, t) {
  const c = CHUNKS.find(c => t >= c.s && t < c.e); if (!c) return;
  const k = clamp((t - c.s) / .1); const sc = .82 + .18 * backOut(k);
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.translate(540, 1345); ctx.scale(sc, sc);
  ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 5;
  text(ctx, capText(c.text), 0, 0, 70, '#fff', '#111', 13, 'Poppins', 700);
  ctx.shadowColor = 'transparent'; text(ctx, capText(c.text), 0, 0, 70, '#fff', '#111', 0, 'Poppins', 700);
  ctx.restore();
}
function renderShot(ctx, i, t) {
  const s = SHOTS[i];
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.filter = 'none';
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.save(); s.draw(ctx, t - s.start, t); ctx.restore();
}
function blit(src, dx, blur) {
  // horizontal motion blur by averaging shifted copies
  const n = blur > 2 ? 9 : 1;
  out.save(); out.setTransform(1, 0, 0, 1, 0, 0);
  for (let k = 0; k < n; k++) { const off = n > 1 ? (k / (n - 1) - .5) * blur : 0; out.globalAlpha = 1 / (k + 1); const x = dx + off; out.drawImage(src, x, 0); if (x > 0) out.drawImage(src, x - W, 0); if (x < 0) out.drawImage(src, x + W, 0); }
  out.restore();
}
function shotAt(tOld) {
  const last = SHOTS.length - 1;
  for (let i = 0; i < SHOTS.length; i++) {
    const start = SHOT_SPANS[i][0];
    // last shot owns everything to the end of the picture, so a short slot can never leave a hole
    if (tOld >= start && (i === last || tOld < SHOT_SPANS[i][1])) return i;
  }
  return last;
}
function renderFrame(f) {
  const tNew = clampT(f / FPS);
  const t = WARP ? clampT(toOld(tNew)) : tNew;   // the old-timeline time the shots were drawn for
  const i = shotAt(t);
  const s = SHOTS[i];
  const WT = .2; // whip half-length (6 frames), measured on the new timeline like the shot bounds
  out.setTransform(1, 0, 0, 1, 0, 0); out.fillStyle = '#000'; out.fillRect(0, 0, W, H);
  let dx = 0, blur = 0;
  // outgoing whip: the tail of THIS shot (new-time), ending exactly on the last frame before the next shot
  if (s.tr === 'whip' && i < SHOTS.length - 1 && tNew > SHOT_SPANS[i][1] - WT) { const p = easeIn(clamp((tNew - (SHOT_SPANS[i][1] - WT)) / WT)); dx = -p * 420; blur = p * 260; }
  const prev = SHOTS[i - 1];
  if (prev && prev.tr === 'whip' && tNew < SHOT_SPANS[i][0] + WT) { const p = 1 - easeOut(clamp((tNew - SHOT_SPANS[i][0]) / WT)); dx = p * 420; blur = p * 260; }
  renderShot(bctx, i, t);
  blit(buf, dx, blur);
  // grade: vignette + grain
  out.save(); out.setTransform(1, 0, 0, 1, 0, 0);
  const g = out.createRadialGradient(540, 900, 500, 540, 960, 1250); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(10,5,20,.32)'); out.fillStyle = g; out.fillRect(0, 0, W, H);
  out.globalCompositeOperation = 'overlay'; out.globalAlpha = .07; const gr = grains[f % 4]; const pat = out.createPattern(gr, 'repeat'); out.fillStyle = pat; out.translate((f * 37) % 256, (f * 91) % 256); out.fillRect(-256, -256, W + 512, H + 512);
  out.restore();
  drawCaption(out, tNew);
}
window.renderFrame = renderFrame; window.TOTAL_FRAMES = TOTAL_FRAMES; window.DUR = DUR;
window.grab = (q = .93) => canvas.toDataURL('image/jpeg', q);
