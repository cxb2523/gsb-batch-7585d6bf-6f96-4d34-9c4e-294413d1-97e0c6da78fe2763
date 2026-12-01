/**
 * Browser verification for the reference-pitch slider retune chain.
 *
 * The unit tests cover the physics; this covers the wiring that only exists in
 * the page: a slider drag must retune the voices already ringing, rebuild the
 * mode list and comb at the new frequencies without losing the selected mode or
 * the last strike's excitation profile, invalidate the loudness reference, and
 * the ring-out slider must change the decay of the *next* strike immediately.
 *
 * Usage: node tools/serve.mjs &  then  node tools/verify-pitch.mjs
 */

import puppeteer from 'puppeteer';

const BASE = process.env.BASE || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) problems.push(label);
};

// Everything the page-side probes need, evaluated in the browser where the DOM
// and Web Audio graph live. Defined as one function so it can be re-evaluated
// after navigation without carrying node-scope references.
const PAGE_HELPERS = () => {
  window.__setSlider = (id, value) => {
    const input = document.getElementById(id);
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  window.__modeHz = () =>
    [...document.querySelectorAll('#spectrum .mode-hz')].map((n) => Number(n.textContent));
  // Peak frequencies present in the last rendered strike, by FFT. This measures
  // the actual sounding spectrum at full precision, unlike the 0.1 Hz-rounded hz
  // column, so overtone-ratio invariance can be checked tightly.
  window.__soundingPeaks = (sampleRate, count) => {
    const d = window.__lastBuffer;
    if (!d) return [];
    const n = 1 << Math.floor(Math.log2(Math.min(d.length, 131072)));
    const re = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = d[i];
    const im = new Float64Array(n);
    // In-place iterative radix-2 FFT.
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang);
      const wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cwr = 1;
        let cwi = 0;
        for (let k = 0; k < len / 2; k++) {
          const ur = re[i + k];
          const ui = im[i + k];
          const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
          const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr;
          im[i + k + len / 2] = ui - vi;
          const nwr = cwr * wr - cwi * wi;
          cwi = cwr * wi + cwi * wr;
          cwr = nwr;
        }
      }
    }
    const mag = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
    const binHz = sampleRate / n;
    // Local maxima above a noise floor, returned strongest first. Each peak is
    // refined by parabolic interpolation on its three bins so its frequency is
    // not quantised to the FFT grid (a 131072-point FFT at 48 kHz has 3.7 Hz
    // bins, far too coarse for a sub-percent ratio check).
    const peaks = [];
    const floor = Math.max(...mag) * 0.02;
    for (let i = 2; i < mag.length - 1; i++) {
      if (mag[i] > floor && mag[i] > mag[i - 1] && mag[i] >= mag[i + 1]) {
        const denom = mag[i - 1] - 2 * mag[i] + mag[i + 1];
        const shift = denom !== 0 ? 0.5 * (mag[i - 1] - mag[i + 1]) / denom : 0;
        peaks.push({ f: (i + shift) * binHz, m: mag[i] });
      }
    }
    return peaks.sort((a, b) => b.m - a.m).slice(0, count).map((p) => p.f).sort((a, b) => a - b);
  };
  window.__driveBars = () =>
    [...document.querySelectorAll('#spectrum .mode-drive')].map((b) => {
      const m = /scaleX\(([-\d.eE+]+)\)/.exec(b.style.transform || '');
      return m ? Number(m[1]) : 0;
    });
  window.__combTicks = () =>
    [...document.querySelectorAll('#comb-axis .comb-tick:not(.is-partner)')].map((t) => ({
      left: parseFloat(t.style.left),
      height: parseFloat(t.style.height || '0'),
    }));
};

async function main() {
  const browser = await puppeteer.launch({
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--no-sandbox',
      '--use-gl=swiftshader',
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 950, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
      problems.push(`console.error: ${m.text()}`);
    }
  });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#facts')?.children.length > 0, { timeout: 30000 });
  await sleep(300);
  await page.evaluate(PAGE_HELPERS);

  const strikeAtCenter = async () => {
    const box = await page.$eval('#board', (c) => {
      const r = c.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    await page.mouse.click(box.x + box.w * 0.5, box.y + box.h * 0.5);
  };

  // Instrument every AudioBufferSourceNode: its initial playbackRate and every
  // scheduled ramp target, plus the peak of whatever buffer it was given.
  await page.evaluate(() => {
    window.__rates = [];
    window.__bufferPeaks = [];
    const origStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const rec = { source: this, initial: this.playbackRate.value, events: [] };
      window.__rates.push(rec);
      const origTarget = this.playbackRate.setTargetAtTime.bind(this.playbackRate);
      this.playbackRate.setTargetAtTime = (target, when, tc) => {
        rec.events.push({ target, when, tc });
        return origTarget(target, when, tc);
      };
      return origStart.apply(this, args);
    };
    const origCopy = AudioBuffer.prototype.copyToChannel;
    AudioBuffer.prototype.copyToChannel = function (data, ...rest) {
      let peak = 0;
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
      window.__bufferPeaks.push(peak);
      window.__lastBuffer = Float32Array.from(data);
      return origCopy.call(this, data, ...rest);
    };
  });

  // ------------------------------------------------------------- 1. baseline
  const rowsBefore = await page.evaluate(() => window.__modeHz());
  const f0Before = rowsBefore[0];
  const OLD_REF = 130;
  console.log(`\nbaseline reference ${OLD_REF} hz, drum f0 = ${f0Before.toFixed(1)} hz`);

  // Strike so there is a ringing voice, then drag the pitch with rapid events.
  await strikeAtCenter();
  await sleep(120);
  const trackedAtStart = await page.evaluate(() => window.__rates.length);
  check(trackedAtStart >= 1, 'a tracked voice exists after the strike', `${trackedAtStart} voice(s)`);

  // ------------------------------------------------- 2. drag the pitch slider
  const NEW_REF = 208;
  await page.evaluate((v) => {
    for (const value of v) window.__setSlider('ctl-pitch', value);
  }, [140, 155, 172, 188, 198, NEW_REF]);
  // Let the coalesced rAF flush and its ramps land.
  await sleep(150);

  // 2a. Every voice already ringing was glided to the new frequency ratio.
  const expectedFactor = NEW_REF / OLD_REF;
  const ramps = await page.evaluate(() =>
    window.__rates
      .filter((r) => r.events.length > 0)
      .map((r) => r.events[r.events.length - 1].target),
  );
  check(
    ramps.length >= 1 && ramps.every((f) => Math.abs(f - expectedFactor) / expectedFactor < 1e-6),
    'every ringing voice glides to the new frequency ratio',
    ramps.length ? `target ${ramps[0].toFixed(4)} vs expected ${expectedFactor}` : 'no ramps scheduled',
  );

  // 2b. The mode list rebuilt at the new frequencies, ratios untouched. The UI
  // rounds Hz to one decimal, so the displayed f0 carries up to 0.05 Hz of
  // rounding; compare against the rounded target rather than the exact float.
  const rowsAfter = await page.evaluate(() => window.__modeHz());
  const f0After = rowsAfter[0];
  const expectedF0Rounded = Math.round(f0Before * expectedFactor * 10) / 10;
  check(
    Math.abs(f0After - expectedF0Rounded) < 0.11,
    'the mode list shows the new frequencies',
    `f0 ${f0Before.toFixed(1)} -> ${f0After.toFixed(1)}, expected ~${expectedF0Rounded.toFixed(1)}`,
  );
  const ratioDrift = Math.max(
    ...rowsAfter.map((f, k) => Math.abs(f / rowsAfter[0] - rowsBefore[k] / rowsBefore[0])),
  );
  // Ratios from the rounded display are coarse; the tight check uses FFT peaks
  // measured from a freshly rendered strike at each pitch (see below), so here we
  // only assert the displayed ratios did not move beyond display rounding.
  check(ratioDrift < 5e-3, 'displayed overtone ratios are unchanged by the retune', `worst drift ${ratioDrift.toExponential(1)}`);

  // Tight ratio invariance on the actual sounding spectrum: render one strike at
  // the old pitch, capture its peaks, move back, render again, and compare the
  // normalised frequency sets after undoing the scale.
  const peaksAt = async (ref) => {
    await page.evaluate((v) => window.__setSlider('ctl-pitch', v), ref);
    await sleep(140); // allow the coalesced flush
    await page.evaluate(() => {
      window.__lastBuffer = null;
    });
    await strikeAtCenter();
    await sleep(60);
    return page.evaluate(() => window.__soundingPeaks(48000, 8));
  };
  const lowPeaks = await peaksAt(100);
  const highPeaks = await peaksAt(200);
  const lowRatios = lowPeaks.map((f) => f / lowPeaks[0]);
  const highRatios = highPeaks.map((f) => f / highPeaks[0]);
  const n = Math.min(lowRatios.length, highRatios.length);
  const fftDrift = Math.max(
    ...Array.from({ length: n }, (_, k) => Math.abs(lowRatios[k] - highRatios[k])),
  );
  // FFT peak estimation, even interpolated, carries residual error of a few
  // tenths of a percent; the app's own ratio invariant is pinned to 1e-12 in the
  // unit tests on the exact frequency tables.
  check(n >= 3 && fftDrift < 0.005, 'sounding overtone ratios are pitch-invariant (FFT)', `${n} peaks, worst drift ${fftDrift.toExponential(1)}`);
  // And the fundamental itself doubled with the reference.
  check(
    Math.abs(highPeaks[0] / lowPeaks[0] - 2) < 0.02,
    'the sounding fundamental scales with the reference pitch',
    `${lowPeaks[0].toFixed(1)} -> ${highPeaks[0].toFixed(1)} hz`,
  );
  // Return the slider to the drag target the rest of the script expects.
  await page.evaluate((v) => window.__setSlider('ctl-pitch', v), NEW_REF);
  await sleep(140);

  // 2c. Excitation bars survive the rebuild (not reset to zero stubs).
  const driveAfter = await page.evaluate(() => window.__driveBars());
  const nonzeroBars = driveAfter.filter((v) => v > 0.05).length;
  check(nonzeroBars >= 2, 'the strike excitation bars survive the rebuild', `${nonzeroBars} non-zero bars`);
  check(driveAfter.some((v) => v > 0.999), 'the loudest excited mode still reads full scale');

  // 2d. The comb rebuilt at the new positions and stays an amplitude spectrum.
  const ticks = await page.evaluate(() => window.__combTicks());
  check(ticks.length === rowsAfter.length, 'the comb rebuilt its ticks', `${ticks.length} ticks`);
  const combLo = await page.$eval('#comb-lo', (n) => n.textContent);
  check(combLo && !/^0 hz/.test(combLo), 'the comb axis labels the new range', combLo);
  const heights = ticks.map((t) => t.height);
  const heightSpread = Math.max(...heights) - Math.min(...heights);
  check(heightSpread > 0.1, 'the comb stays an amplitude spectrum while ringing', `spread ${heightSpread.toFixed(2)} rem`);

  // 2e. The prose readout follows the new pitch.
  const readout = await page.$eval('#readout', (n) => n.textContent);
  check(new RegExp(f0After.toFixed(1)).test(readout), 'the readout names the new frequency', readout.slice(0, 48));

  // ----------------------------- 3. rapid drag + strikes stay under the limiter
  const peaksBefore = (await page.evaluate(() => window.__bufferPeaks.length));
  for (let i = 0; i < 8; i++) {
    await page.evaluate((v) => window.__setSlider('ctl-pitch', v), 120 + i * 18);
    await strikeAtCenter();
  }
  await sleep(250);
  const newPeaks = await page.evaluate((before) =>
    window.__bufferPeaks.slice(before), peaksBefore);
  const maxPeak = Math.max(...newPeaks);
  check(newPeaks.length >= 8, 'every rapid strike rendered a buffer', `${newPeaks.length} buffers`);
  check(
    maxPeak <= 1.0 && maxPeak > 0.05,
    'no strike crosses the limiter ceiling after rapid retunes',
    `worst per-voice peak ${maxPeak.toFixed(3)}`,
  );
  // The invalidated headroom keeps each voice near the 0.72 target rather than
  // letting the gain run away across the drag.
  check(
    newPeaks.every((p) => p < 0.95),
    'per-voice peaks stay in the soft-knee range, not on the hard ceiling',
    `max ${maxPeak.toFixed(3)}`,
  );

  // ---------------------------------------- 4. ring-out slider changes next strike
  // Decay times are derived per strike, so the next strike must use the new
  // brightness. The Rayleigh mass term pins the fundamental's tau almost
  // regardless of brightness; the stiffness term - which the slider reweights -
  // shows up in the higher modes. Compare band-limited energy (above the third
  // mode) at two fixed times: a short thud sheds that band much faster.
  const SR = 48000;
  const measureUpperTail = async (brightnessValue) => {
    await page.evaluate((v) => window.__setSlider('ctl-bright', v), brightnessValue);
    await page.evaluate(() => {
      window.__lastBuffer = null;
    });
    await strikeAtCenter();
    await sleep(60);
    return page.evaluate((sampleRate) => {
      const d = window.__lastBuffer;
      if (!d) return null;
      // FFT just the late window and compare its upper-band energy to the same
      // band in the early window, both 120 ms wide at fixed times.
      const bandEnergy = (startSec) => {
        const from = Math.floor(startSec * sampleRate);
        const len = Math.floor(0.12 * sampleRate);
        const n = 1 << Math.floor(Math.log2(len));
        const re = new Float64Array(n);
        const im = new Float64Array(n);
        for (let i = 0; i < n && from + i < d.length; i++) re[i] = d[from + i];
        for (let i = 1, j = 0; i < n; i++) {
          let bit = n >> 1;
          for (; j & bit; bit >>= 1) j ^= bit;
          j ^= bit;
          if (i < j) {
            [re[i], re[j]] = [re[j], re[i]];
            [im[i], im[j]] = [im[j], im[i]];
          }
        }
        for (let len2 = 2; len2 <= n; len2 <<= 1) {
          const ang = (-2 * Math.PI) / len2;
          const wr = Math.cos(ang);
          const wi = Math.sin(ang);
          for (let i = 0; i < n; i += len2) {
            let cwr = 1;
            let cwi = 0;
            for (let k = 0; k < len2 / 2; k++) {
              const ur = re[i + k];
              const ui = im[i + k];
              const vr = re[i + k + len2 / 2] * cwr - im[i + k + len2 / 2] * cwi;
              const vi = re[i + k + len2 / 2] * cwi + im[i + k + len2 / 2] * cwr;
              re[i + k] = ur + vr;
              im[i + k] = ui + vi;
              re[i + k + len2 / 2] = ur - vr;
              im[i + k + len2 / 2] = ui - vi;
              const nwr = cwr * wr - cwi * wi;
              cwi = cwr * wi + cwi * wr;
              cwr = nwr;
            }
          }
        }
        // Upper band: bins above the first three spectral peaks, i.e. ~1 kHz up.
        const binHz = sampleRate / n;
        let e = 0;
        for (let i = Math.floor(1000 / binHz); i < n / 2; i++) e += re[i] * re[i] + im[i] * im[i];
        return e;
      };
      return bandEnergy(0.45) / Math.max(1e-12, bandEnergy(0.03));
    }, SR);
  };
  const thud = await measureUpperTail(0);
  const shimmer = await measureUpperTail(100);
  check(
    thud != null && shimmer != null && thud < shimmer * 0.5,
    'the next strike uses the new decay time immediately',
    `upper-band late/early: thud ${thud?.toExponential(1)} vs shimmer ${shimmer?.toExponential(1)}`,
  );

  // --------------------------- 5. coalescing: a strike flushes the final pitch
  await page.evaluate(() => {
    for (const v of [150, 170, 190, 210, 230]) window.__setSlider('ctl-pitch', v);
  });
  await strikeAtCenter();
  await sleep(120);
  const finalRows = await page.evaluate(() => window.__modeHz());
  const expectedF0 = f0Before * (230 / OLD_REF);
  check(
    Math.abs(finalRows[0] - Math.round(expectedF0 * 10) / 10) < 0.11,
    'a strike between frames flushes the final pitch before sounding',
    `f0 ${finalRows[0].toFixed(1)} vs expected ~${expectedF0.toFixed(1)}`,
  );
  // The newest voice was created by the strike after the flush, so its INITIAL
  // playbackRate is already the absolute retune factor measured from the drum's
  // base pitch (130 hz at solve time). Older voices show the same factor as a
  // scheduled ramp target.
  const expectedFinalFactor = 230 / OLD_REF;
  const finalRate = await page.evaluate(() => {
    const r = window.__rates[window.__rates.length - 1];
    if (!r) return null;
    return r.events.length ? r.events[r.events.length - 1].target : r.initial;
  });
  // AudioParam values are stored as 32-bit floats, so the readback carries
  // ~1e-7 of quantisation rather than the exact JS number that was scheduled.
  check(
    finalRate != null && Math.abs(finalRate - expectedFinalFactor) / expectedFinalFactor < 1e-6,
    'the coalesced retune reaches the final ratio',
    `rate ${finalRate} vs ${expectedFinalFactor}`,
  );

  await browser.close();

  console.log('\n----------------------------------------');
  if (problems.length) {
    console.log(`FAILED with ${problems.length} problem(s):`);
    for (const p of problems) console.log('  - ' + p);
    process.exitCode = 1;
  } else {
    console.log('All pitch-retune browser checks passed.');
  }
}

main().catch((err) => {
  console.error('verification crashed:', err);
  process.exitCode = 1;
});
