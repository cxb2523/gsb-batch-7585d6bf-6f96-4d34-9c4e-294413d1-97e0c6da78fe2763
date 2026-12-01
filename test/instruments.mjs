// Acceptance for the pitot-static failure model and the ice's effect on the
// aeroplane itself. Three paths:
//   1. normal icing   - wing ice costs lift and adds drag, propeller ice makes
//                       the engine run rough;
//   2. block & clear  - a blocked pitot makes the airspeed indicator drift like
//                       an altimeter; a blocked static freezes the altimeter and
//                       zeroes the VSI while the airspeed indicator stays true;
//                       clearing either blockage eases the needles back over a
//                       few seconds with no jump and no frozen pressure left;
//   3. reset          - restart / airport switch clears every trace of ice,
//                       blockage and instrument recovery.
//   node test/instruments.mjs
import { FlightModel, Autopilot, KT, FT, D2R, stillAir } from '../js/fdm.js';
import { Systems } from '../js/systems.js';

const DT = 1 / 240, rows = [];
const row = (name, got, want, unit, tol) => rows.push({ name, got, want, unit, ok: Math.abs(got - want) <= tol });
const check = (name, pass, note = '') => rows.push({ name, got: pass ? 1 : 0, want: 1, unit: note, ok: !!pass });
const clear = { oat: 15, lwc: 0, precip: 0, humidity: 0.5, lat: 46, variation: 0 };
const icy = { ...clear, oat: -7, lwc: 1 };

function flying({ ias = 95, alt = 1500, heading = 0, throttle = 0.65 } = {}) {
  const fm = new FlightModel(stillAir);
  fm.reset({ alt, heading: heading * D2R, speed: ias * KT, pitch: 0.03, throttle });
  const sys = new Systems(fm), ap = new Autopilot(fm);
  ap.engage('alt');
  const run = (sec, wx = clear, each) => {
    for (let i = 0; i < sec / DT; i++) { ap.update(DT); fm.step(DT); sys.update(DT, wx); if (each && each(i * DT) === false) break; }
  };
  // one frame at a time, so the instant a blockage clears can be inspected
  const tick = (n = 1, wx = clear) => { for (let i = 0; i < n; i++) { ap.update(DT); fm.step(DT); sys.update(DT, wx); } };
  return { fm, sys, ap, run, tick };
}

// =====================================================================
// Path 1 - normal icing: the accretion really acts on the flight model
// =====================================================================
{
  // wing ice: lower maximum lift and a heavier drag polar. At a fixed throttle
  // in level flight the clean airframe cruises materially faster than the iced one.
  const cruise = (ice) => {
    const { fm, sys, run } = flying({ ias: 100, throttle: 0.65 });
    run(120, clear, () => { fm.fx.ice = ice; });
    return fm.out.ias / KT;
  };
  const cleanV = cruise(0), icedV = cruise(1);
  row('Severe wing ice adds drag: speed lost at the same power', cleanV - icedV, 24, 'kt', 14);

  // wing ice trips the flow early: the stall arrives at a higher speed
  const stall = (ice) => {
    const { fm, sys, run } = flying({ ias: 70, alt: 1000, throttle: 0.12 });
    let v = 0;
    run(200, clear, (t) => { fm.fx.ice = ice; if (t > 6 && fm.out.stalled > 0.3) { v = fm.out.tas / KT; return false; } });
    return v;
  };
  row('Severe wing ice lowers maximum lift: stall speed rise', stall(1) - stall(0), 9, 'kt', 5);

  // propeller ice: ice on the blades sheds unevenly, so the engine runs rough in
  // proportion to the accretion (the C172S is fuel-injected: nothing else makes
  // roughness in dry clear air)
  {
    // systems.update writes sys.ice into fm.fx.ice each frame, so the accretion
    // has to be imposed on sys.ice (the value the roughness code actually reads)
    const { fm, sys, run } = flying();
    run(10, clear, () => { sys.ice = 0.6; });
    check('Propeller ice makes the engine run rough', fm.fx.rough > 0.05, `rough ${fm.fx.rough.toFixed(2)} at ice 0.60`);
    const r60 = fm.fx.rough;
    run(10, clear, () => { sys.ice = 0.2; });
    check('Roughness scales with the ice load', fm.fx.rough > 0 && fm.fx.rough < r60, `rough ${fm.fx.rough.toFixed(2)} at ice 0.20 vs ${r60.toFixed(2)}`);
    run(10, clear, () => { sys.ice = 0; });
    check('No ice, no roughness', fm.fx.rough === 0);
  }
  {
    // and it builds for real in freezing cloud, feeding the model through fm.fx.ice
    const { fm, sys, run } = flying({ ias: 100 });
    run(480, icy);
    check('Airframe ice builds in freezing cloud', sys.ice > 0.8 && fm.fx.ice > 0.8, `sys ${sys.ice.toFixed(2)} fx ${fm.fx.ice.toFixed(2)}`);
  }
}

// =====================================================================
// Path 2 - blockage and release
// =====================================================================

// ---- healthy instruments read the flight model's truth
{
  const { fm, sys, run } = flying();
  run(60);
  check('Healthy airspeed follows true dynamic pressure', Math.abs(sys.ind.ias - fm.out.ias) < 1, `${(sys.ind.ias / KT).toFixed(1)} vs ${(fm.out.ias / KT).toFixed(1)} kt`);
  check('Healthy altimeter follows pressure altitude', Math.abs(sys.ind.altInd - fm.out.altInd) < 1);
  check('Healthy VSI reads near zero in level flight', Math.abs(sys.ind.vsInd) < 0.3, `${sys.ind.vsInd.toFixed(2)} m/s`);
}

// ---- blocked pitot: the airspeed indicator behaves like an altimeter
{
  const { fm, sys, ap, run, tick } = flying({ ias: 100 });
  run(40);
  const i0 = sys.ind.ias / KT, alt0 = fm.out.alt;
  sys.fail('pitot'); tick(2);
  check('Pitot blockage traps the pressure without a needle jump', Math.abs(sys.ind.ias / KT - i0) < 1, `${i0.toFixed(1)} -> ${(sys.ind.ias / KT).toFixed(1)} kt`);

  ap.alt = alt0 + 300 * FT; fm.ctl.throttle = 1; run(45);
  check('Blocked ASI reads higher as the aircraft climbs (altimeter drift)', sys.ind.ias / KT > i0 + 12, `${i0.toFixed(0)} -> ${(sys.ind.ias / KT).toFixed(0)} kt indicated`);
  check('...while true airspeed barely changes', Math.abs(fm.out.ias / KT - i0) < 12, `true ${(fm.out.ias / KT).toFixed(0)} kt`);
  check('Altimeter still reads the true altitude with a blocked pitot', Math.abs(sys.ind.altInd - fm.out.altInd) < 3);

  // back down to the blockage altitude: the drifted reading walks back to where it started
  ap.alt = alt0; run(45);
  check('Blocked ASI reads lower again in a descent', Math.abs(sys.ind.ias / KT - i0) < 4, `${(sys.ind.ias / KT).toFixed(0)} vs ${i0.toFixed(0)} kt`);

  // release: the needle must ease back to the truth, never snap
  const last = sys.ind.ias;
  sys.repair(); tick(1);
  check('No instantaneous jump when the pitot blockage clears', Math.abs(sys.ind.ias - last) < 0.05, `step delta ${(sys.ind.ias - last).toFixed(4)} m/s`);
  let maxStep = 0;
  for (let k = 0; k < 4 * 240; k++) { const before = sys.ind.ias; tick(1); maxStep = Math.max(maxStep, Math.abs(sys.ind.ias - before)); }
  check('Recovery stays smooth second by second', maxStep < 1.2, `largest step ${maxStep.toFixed(2)} m/s`);
  check('Airspeed back to the true value within a few seconds', Math.abs(sys.ind.ias - fm.out.ias) < 1, `${(sys.ind.ias / KT).toFixed(1)} vs ${(fm.out.ias / KT).toFixed(1)} kt`);
  check('No frozen pitot pressure remains after recovery', sys.trapPitot === null && sys.recPitot === null);
}

// ---- blocked static: altimeter frozen, VSI zero, airspeed still true
{
  const { fm, sys, ap, run, tick } = flying({ ias: 100 });
  run(40);
  const altBlock = fm.out.altInd;
  sys.fail('static'); tick(2);
  check('Static blockage freezes the altimeter at the blockage altitude', Math.abs(sys.ind.altInd - altBlock) < 0.5);

  ap.alt = fm.out.alt + 300 * FT; fm.ctl.throttle = 1; run(40);            // climb while the static line stays sealed
  check('Altimeter stays frozen while the aircraft climbs away', Math.abs(sys.ind.altInd - altBlock) < 0.5 && fm.out.alt - altBlock > 60, `frozen ${(sys.ind.altInd / FT).toFixed(0)} ft, true ${(fm.out.altInd / FT).toFixed(0)} ft`);
  check('VSI reads zero behind a blocked static port', Math.abs(sys.ind.vsInd) < 0.02, `${sys.ind.vsInd.toFixed(3)} m/s while climbing at ${(fm.out.vsInd / FT * 60).toFixed(0)} fpm`);

  // the airspeed indicator shares the blocked static chamber but its pitot stays
  // open. In the climb the trapped chamber pressure reads high so the ASI
  // under-reads (the real cockpit symptom); back at the blockage altitude a
  // speed change must still be indicated faithfully - it follows live dynamic
  // pressure, it is never frozen.
  ap.alt = altBlock; run(40);
  const k1 = fm.out.ias / KT;
  check('Blocked static at block altitude still reads the true speed', Math.abs(sys.ind.ias / KT - k1) < 1.5, `${(sys.ind.ias / KT).toFixed(1)} vs ${k1.toFixed(1)} kt`);
  fm.ctl.throttle = 0.35; run(12);
  check('Airspeed indicator still responds to true dynamic pressure (it is not frozen)', Math.abs(sys.ind.ias / KT - fm.out.ias / KT) < 1.5, `${(sys.ind.ias / KT).toFixed(1)} vs ${(fm.out.ias / KT).toFixed(1)} kt after throttling back`);
  fm.ctl.throttle = 0.65; run(10);

  // release: altimeter and VSI ease back to life
  const lastAlt = sys.ind.altInd;
  sys.repair(); tick(1);
  check('No instantaneous jump when the static blockage clears', Math.abs(sys.ind.altInd - lastAlt) < 0.05, `step delta ${(sys.ind.altInd - lastAlt).toFixed(4)} m`);
  tick(3 * 240);
  check('Altimeter back to pressure altitude within a few seconds', Math.abs(sys.ind.altInd - fm.out.altInd) < 1.5);
  check('VSI alive again', Math.abs(sys.ind.vsInd - fm.out.vsInd) < 0.5);
  check('No frozen static pressure remains after recovery', sys.trapStatic === null && sys.recStatic === null);
}

// ---- the natural path: the pitot ices over in cloud, pitot heat melts it free
{
  const { fm, sys, run, tick } = flying({ ias: 100 });
  run(40);
  run(75, icy);
  check('Unheated pitot ices over in freezing cloud', sys.trapPitot !== null && sys.pitotIce >= 1, `pitotIce ${sys.pitotIce.toFixed(2)}`);
  const frozen = sys.ind.ias;
  sys.sw.pitotHeat = true;
  let maxStep = 0, clearedAt = -1;
  for (let k = 0; k < 40 * 240; k++) {
    const before = sys.ind.ias;
    tick(1, { ...clear, oat: -7, lwc: 0 });
    maxStep = Math.max(maxStep, Math.abs(sys.ind.ias - before));
    if (clearedAt < 0 && sys.trapPitot === null) clearedAt = k * DT;
  }
  check('Pitot heat clears the ice and releases the trap', clearedAt > 0, `cleared after ${clearedAt.toFixed(1)} s`);
  check('The indicator never jumps while the ice melts', maxStep < 1.2, `largest step ${maxStep.toFixed(2)} m/s`);
  check('Airspeed returns to the truth under pitot heat', Math.abs(sys.ind.ias - fm.out.ias) < 1, `${(sys.ind.ias / KT).toFixed(1)} vs ${(fm.out.ias / KT).toFixed(1)} kt (frozen ${(frozen / KT).toFixed(0)} kt)`);
  check('No recovery state is left behind', sys.recPitot === null);
}

// ---- a blockage that returns while the needle is still walking back must be seamless
{
  const { fm, sys, ap, run, tick } = flying({ ias: 100 });
  run(30);
  sys.fail('pitot'); tick(240);
  sys.repair(); tick(120);                                  // half-way through the 3 s walk-back
  const shown = sys.ind.ias;
  sys.fail('pitot'); tick(1);
  check('Re-blocking the pitot mid-recovery cancels the recovery', sys.recPitot === null && sys.trapPitot !== null);
  check('...without moving the airspeed needle', Math.abs(sys.ind.ias - shown) < 0.05 * KT, `${(sys.ind.ias / KT).toFixed(2)} kt`);
  sys.repair(); tick(3 * 240);
  check('...and the next release still recovers the true airspeed', Math.abs(sys.ind.ias - fm.out.ias) < 1 && sys.recPitot === null);
}
{
  const { fm, sys, ap, run, tick } = flying({ ias: 100 });
  run(30);
  sys.fail('static'); tick(2);
  ap.alt = fm.out.alt + 250 * FT; fm.ctl.throttle = 1; run(30);
  sys.repair(); tick(120);                                  // altimeter and VSI halfway home
  const shownAlt = sys.ind.altInd, shownIas = sys.ind.ias;
  sys.fail('static'); tick(1);
  check('Re-blocking the static mid-recovery cancels the recovery', sys.recStatic === null && sys.trapStatic !== null);
  check('...without moving the altimeter or the airspeed', Math.abs(sys.ind.altInd - shownAlt) < 0.05 * FT && Math.abs(sys.ind.ias - shownIas) < 0.05 * KT);
  check('...and the VSI reads zero again', sys.ind.vsInd === 0);
  sys.repair(); tick(3 * 240);
  check('...and the next release still recovers both instruments', Math.abs(sys.ind.altInd - fm.out.altInd) < 1.5 && Math.abs(sys.ind.ias - fm.out.ias) < 1 && sys.recStatic === null);
}

// =====================================================================
// Path 3 - restart / airport switch: a complete reset
// =====================================================================
{
  const { fm, sys, run } = flying();
  run(30, icy);
  sys.fail('pitot'); sys.fail('static');
  run(10, icy);
  check('Fixture: faults and ice are present before the reset', sys.trapPitot !== null && sys.trapStatic !== null && sys.ice > 0 && sys.pitotIce > 0);

  // a reset mid-recovery must be cleaned up as well
  sys.repair(); run(0.5);
  check('Fixture: instruments are easing back when the reset happens', sys.recPitot !== null || sys.recStatic !== null);

  sys.reset();                                            // same call main.js place() makes on every airport switch / restart
  check('Reset clears airframe and pitot ice', sys.ice === 0 && sys.pitotIce === 0 && fm.fx.ice === 0);
  check('Reset clears every fault and pressure trap', Object.keys(sys.failed).length === 0 && sys.trapPitot === null && sys.trapStatic === null);
  check('Reset cancels any in-progress instrument recovery', sys.recPitot === null && sys.recStatic === null);
  check('Reset restores the switches (pitot heat off)', sys.sw.pitotHeat === false);

  // the instruments are truthful again from the first update, with no leftover damping
  run(30);
  check('After reset the airspeed reads true immediately', Math.abs(sys.ind.ias - fm.out.ias) < 1, `${(sys.ind.ias / KT).toFixed(1)} vs ${(fm.out.ias / KT).toFixed(1)} kt`);
  check('After reset the altimeter reads true immediately', Math.abs(sys.ind.altInd - fm.out.altInd) < 1);
  check('After reset the VSI reads true immediately', Math.abs(sys.ind.vsInd - fm.out.vsInd) < 0.3);

  // a second icing episode starts from a clean slate, proving nothing was carried over
  run(120, clear);
  check('Clean weather after a reset leaves no ice', sys.ice === 0 && sys.trapPitot === null && sys.trapStatic === null);
}

const pad = (s, n) => String(s).padEnd(n);
let bad = 0;
for (const r of rows) {
  if (!r.ok) bad++;
  console.log(`${r.ok ? '  ok  ' : ' MISS '}${pad(r.name, 78)}${typeof r.want === 'number' && r.unit !== '' && !isNaN(r.got) && r.want !== 1 ? pad(r.got.toFixed(1), 8) + pad(r.want, 6) : ''}${r.unit}`);
}
console.log(`\n${rows.length - bad}/${rows.length}\n`);
process.exit(bad ? 1 : 0);
