import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {setActiveMap} from '../src/game/map';
import {EMPTY_INPUT, type Actor, type PlayerInput} from '../src/game/types';
import {botObjective} from '../src/game/botTactics';
import {PLANT_SECONDS, KIT_DEFUSE_SECONDS} from '../src/game/objectiveInteraction';

// This suite is intentionally asset-independent: it drives the real
// Simulation tick on the built-in desert arena with open coordinates so it
// runs under `npm run test:core` without the BSP map fixtures.
setActiveMap('desert');

const DT = 1 / 60;
const HOLD: PlayerInput = {...EMPTY_INPUT, interact: true};
// Open ground just south of the two mid desert buildings (no hull nearby).
const P = {x: 0, z: 10};
const FRAMES_PLANT = Math.round(PLANT_SECONDS * 60); // 180
const FRAMES_KIT_DEFUSE = Math.round(KIT_DEFUSE_SECONDS * 60); // 300

function fresh(seed = 1): Simulation {
  const sim = new Simulation(seed);
  sim.start('demolition');
  // One open, circular plant site whose centre is the shared fixture point.
  sim.state.sites = [{id: 'A', x: P.x, z: P.z, radius: 2.6}];
  return sim;
}
/** Mark every actor as player-driven so the bot loop stays idle and only
 *  `state.player` receives the scripted input (the same isolation trick used
 *  by the objective-mode suites). */
function passive(sim: Simulation): void {
  for (const a of sim.state.actors) a.player = true;
}
function place(a: Actor, p: {x: number; y?: number; z: number}): void {
  Object.assign(a, {x: p.x, y: p.y ?? 0, z: p.z, groundY: p.y ?? 0, verticalSpeed: 0, climbing: false, moving: false, crouched: false, shotTime: -10});
}
function frames(sim: Simulation, count: number, input: PlayerInput = EMPTY_INPUT): void {
  for (let i = 0; i < count; i++) sim.update(DT, input);
}
function plantWithPlayer(sim: Simulation): Actor {
  const s = sim.state;
  passive(sim);
  const t = s.actors.find(a => a.id === s.bomb.carrierId)!;
  s.player = t;
  place(t, P);
  frames(sim, FRAMES_PLANT, HOLD);
  assert.equal(s.bomb.status, 'planted', 'fixture: plant completes');
  return t;
}

test('A1: holding interact while stationary grows plantProgress monotonically and completes once', () => {
  const sim = fresh(11);
  const s = sim.state;
  passive(sim);
  const t = s.actors.find(a => a.id === s.bomb.carrierId)!;
  s.player = t;
  place(t, P);

  const samples: number[] = [];
  for (let i = 0; i < FRAMES_PLANT - 1; i++) {
    sim.update(DT, HOLD);
    samples.push(s.bomb.plantProgress ?? 0);
  }
  for (let i = 1; i < samples.length; i++) assert.ok(samples[i] >= samples[i - 1] - 1e-12, 'plant progress is monotonic');
  assert.ok(samples.at(-1)! > 0.99, 'three seconds of hold reach full progress');
  assert.equal(s.bomb.status, 'carried');
  assert.equal(sim.events.filter(e => e.type === 'plantStart').length, 1);

  sim.update(DT, HOLD);
  assert.equal(s.bomb.status, 'planted');
  assert.equal(s.bomb.site, 'A');
  assert.equal(s.bomb.timer, 40);
  assert.equal(s.bomb.planterId, null, 'ownership is cleared on completion');
  assert.equal(s.bomb.plantProgress, 0, 'progress field is reset after plant');
  assert.equal(t.hasBomb, false);
  assert.equal(sim.events.filter(e => e.type === 'plantComplete').length, 1);
});

for (const cancel of ['release', 'move', 'jump', 'switch'] as const) {
  test(`A2: plant progress and ownership reset immediately on ${cancel}, then restart from zero`, () => {
    const sim = fresh(20 + cancel.length);
    const s = sim.state;
    passive(sim);
    const t = s.actors.find(a => a.id === s.bomb.carrierId)!;
    s.player = t;
    t.yaw = 0; // moveX=+1 then travels along +x on the open lane
    place(t, P);
    frames(sim, 60, HOLD); // one second of the three-second plant
    const held = s.bomb.plantProgress ?? 0;
    assert.ok(held > 0.3 && held < 0.34, `pre-cancel progress ~1/3 (got ${held})`);
    assert.equal(s.bomb.planterId, t.id);

    const interrupt: PlayerInput =
      cancel === 'release' ? EMPTY_INPUT
      : cancel === 'move' ? {...HOLD, moveX: 1}
      : cancel === 'jump' ? {...HOLD, jump: true}
      : {...HOLD, switchWeapon: 'pistol'};
    sim.update(DT, interrupt);

    assert.equal(s.bomb.status, 'carried', `${cancel} must not plant`);
    assert.equal(s.bomb.planterId, null, `${cancel} clears planter ownership`);
    assert.equal(s.bomb.plantSite, null, `${cancel} clears the bound site`);
    assert.equal(s.bomb.plantProgress ?? 0, 0, `${cancel} zeroes the half progress immediately`);

    // Re-anchor and hold again: the new session must start from zero, not
    // inherit the interrupted third.
    place(t, P);
    frames(sim, 30, HOLD);
    assert.equal(s.bomb.planterId, t.id, 'a fresh hold claims the carrier again');
    assert.ok(Math.abs((s.bomb.plantProgress ?? 0) - 30 / (PLANT_SECONDS * 60)) < 1e-9,
      `restart accrues from zero (got ${s.bomb.plantProgress})`);
    frames(sim, FRAMES_PLANT - 30, HOLD);
    assert.equal(s.bomb.status, 'planted', `continuous re-hold after ${cancel} completes`);
    assert.equal(sim.events.filter(e => e.type === 'plantComplete').length, 1);
  });
}

test('A3: switching the active CT mid-defuse transfers the single claim and restarts progress at zero', () => {
  const sim = fresh(31);
  const s = sim.state;
  plantWithPlayer(sim);

  const ct1 = s.actors.find(a => a.faction === 'ct')!; // id 0, original player slot
  const ct2 = s.actors.filter(a => a.faction === 'ct' && a.id !== ct1.id)[0]!;
  place(ct1, P);
  ct1.defuseKit = false;
  s.player = ct1;
  frames(sim, 300, HOLD); // 5 s of the 10 s unarmed defuse -> ~0.5
  const inherited = s.bomb.progress;
  assert.ok(inherited > 0.45 && inherited < 0.55, `ct1 built half progress (got ${inherited})`);
  assert.equal(s.bomb.defuserId, ct1.id);

  // A different CT now holds E at the bomb (with a kit).
  place(ct2, {x: P.x, z: P.z + 1.2});
  ct2.defuseKit = true;
  s.player = ct2;
  sim.update(DT, HOLD);

  assert.equal(s.bomb.defuserId, ct2.id, 'claim moves to the new holder');
  assert.ok(s.bomb.progress < 0.02, `new holder starts from zero (got ${s.bomb.progress})`);
  const starts = sim.events.filter(e => e.type === 'defuseStart');
  assert.ok(starts.some(e => e.actorId === ct1.id), 'ct1 start was recorded');
  assert.ok(starts.some(e => e.actorId === ct2.id), 'ct2 start was recorded');
  assert.equal(starts.filter(e => e.actorId === ct2.id).length, 1);
  // The prompt-facing progress for the new holder is its own fresh session.
  assert.ok((s.bomb.progress ?? 0) < inherited);

  frames(sim, FRAMES_KIT_DEFUSE, HOLD);
  assert.equal(s.bomb.status, 'defused');
  assert.equal(s.winner, 'blue');
  assert.match(s.roundReason ?? '', /拆除/);
  assert.equal(sim.events.filter(e => e.type === 'defuseComplete').length, 1);
  assert.equal(sim.events.filter(e => e.type === 'defuseComplete')[0].actorId, ct2.id);
});

test('A4-positive: the assigned bot defuser registers the shared hold every frame and completes', () => {
  const sim = fresh(41);
  const s = sim.state;
  const defuser = s.actors[1]; // first CT bot
  for (const a of s.actors) a.health = 0;
  defuser.health = 100;
  defuser.player = false;
  defuser.defuseKit = true;
  place(defuser, P);
  s.player = s.actors[0];
  s.actors[0].health = 0;
  Object.assign(s.bomb, {
    status: 'planted', carrierId: null, x: P.x, y: 0, z: P.z, site: 'A',
    timer: 60, progress: 0, defuserId: null, planterId: null, plantProgress: 0,
  });
  s.phase = 'planted';

  assert.equal(botObjective(defuser, s).role, 'defuse');
  let heldFrames = 0;
  for (let f = 0; f < 420 && s.bomb.status === 'planted'; f++) {
    sim.update(DT, EMPTY_INPUT);
    if ((sim as unknown as {interactionActors: Set<number>}).interactionActors.has(defuser.id)) heldFrames++;
  }
  assert.equal(s.bomb.status, 'defused');
  assert.equal(s.winner, 'blue');
  assert.equal(s.blueScore, 1);
  assert.equal(sim.events.filter(e => e.type === 'defuseComplete' && e.actorId === defuser.id).length, 1);
  assert.ok(heldFrames >= FRAMES_KIT_DEFUSE - 2, `bot kept the hold registered (${heldFrames} frames)`);
});

test('A4-interrupt: killing the bot defuser releases the claim; another CT is selected and starts over', () => {
  const sim = fresh(42);
  const s = sim.state;
  const first = s.actors[1];
  const replacement = s.actors[2];
  for (const a of s.actors) a.health = 0;
  for (const a of [first, replacement]) {
    a.health = 100;
    a.player = false;
    a.defuseKit = true;
  }
  s.player = s.actors[0];
  s.actors[0].health = 0;
  place(first, P);
  place(replacement, {x: 10, z: 16}); // far from the bomb: must walk in
  Object.assign(s.bomb, {
    status: 'planted', carrierId: null, x: P.x, y: 0, z: P.z, site: 'A',
    timer: 120, progress: 0, defuserId: null, planterId: null, plantProgress: 0,
  });
  s.phase = 'planted';

  // First defuser builds about 0.6 of the kit defuse.
  for (let f = 0; f < 180 && s.bomb.status === 'planted'; f++) sim.update(DT, EMPTY_INPUT);
  assert.equal(s.bomb.defuserId, first.id);
  assert.ok(s.bomb.progress > 0.55, `first defuser progress ${s.bomb.progress}`);

  // Interrupt: the claimed defuser dies. Stage the replacement on a far,
  // open lane and drop its stale navigation/turn state.
  first.health = 0;
  const brain = (sim as unknown as {brains: Array<{path: unknown[]; walkTurn: unknown; repath: number; motion: {speed: number}}>}).brains[replacement.id];
  brain.path = [];
  brain.walkTurn = null;
  brain.repath = 0;
  brain.motion.speed = 0;
  place(replacement, {x: 10, z: 16});

  sim.update(DT, EMPTY_INPUT);
  assert.equal(s.bomb.defuserId, null, 'dead defuser releases the unique claim immediately');
  assert.equal(s.bomb.progress, 0, 'half progress of the interrupted defuser is discarded');

  let completed = false;
  for (let f = 0; f < 3000; f++) {
    sim.update(DT, EMPTY_INPUT);
    if (s.bomb.status !== 'planted') {
      completed = s.bomb.status === 'defused';
      break;
    }
  }
  assert.ok(completed, 'the reselected bot walks in and completes a fresh defuse');
  assert.equal(s.winner, 'blue');
  const starts = sim.events.filter(e => e.type === 'defuseStart');
  assert.ok(starts.some(e => e.actorId === first.id), 'first bot defuse start exists');
  assert.ok(starts.some(e => e.actorId === replacement.id), 'replacement bot is selected and starts');
  const completes = sim.events.filter(e => e.type === 'defuseComplete');
  assert.equal(completes.length, 1);
  assert.equal(completes[0].actorId, replacement.id, 'the replacement finishes the restarted defuse');
  assert.match(s.roundReason ?? '', /拆除/);
});

test('A6: a T bot carrying C4 stays at the site and keeps planting instead of following patrol', () => {
  const sim = fresh(51);
  const s = sim.state;
  // Remove the other T bots and make the CT squad passive/invulnerable so the
  // carrier's objective branch is the only behaviour under test.
  for (const a of s.actors.filter(a => a.faction === 't' && a.id !== s.bomb.carrierId)) a.health = 0;
  for (const a of s.actors.filter(a => a.faction === 'ct')) {
    a.player = true;
    a.health = 1_000_000;
  }
  const carrier = s.actors.find(a => a.hasBomb)!;
  assert.equal(carrier.id, s.bomb.carrierId);
  place(carrier, P);
  const start = {x: carrier.x, z: carrier.z};
  let maxDrift = 0;
  let claimFrames = 0;
  for (let f = 0; f < 240 && s.bomb.status === 'carried'; f++) {
    sim.update(DT, EMPTY_INPUT);
    maxDrift = Math.max(maxDrift, Math.hypot(carrier.x - start.x, carrier.z - start.z));
    if (s.bomb.planterId === carrier.id) claimFrames++;
  }
  assert.equal(s.bomb.status, 'planted');
  assert.equal(s.bomb.site, 'A');
  assert.ok(maxDrift < 0.5, `planting bot was pulled away by ${maxDrift.toFixed(2)} m`);
  assert.ok(claimFrames >= FRAMES_PLANT - 2, `carrier held the plant claim for ${claimFrames} frames`);
  assert.equal(sim.events.filter(e => e.type === 'plantComplete' && e.actorId === carrier.id).length, 1);
});

for (const margin of [0, 0.001] as const) {
  test(`A5: same-tick detonation/defuse arbitration (margin=${margin}) yields one stable result`, () => {
    const sim = fresh(60 + Math.round(margin * 1000));
    const s = sim.state;
    plantWithPlayer(sim); // plants at P with the scripted player-T fixture

    const ct = s.actors.find(a => a.faction === 'ct')!;
    s.player = ct;
    ct.defuseKit = true;
    place(ct, P);
    // One kit-defuse slice (0.01 s of remaining work) racing the fuse.
    s.bomb.defuserId = ct.id;
    s.bomb.progress = 0.998;
    s.bomb.timer = 0.01 + margin;
    s.phase = 'planted';
    sim.events = [];

    sim.update(DT, HOLD);
    const expectedStatus = margin > 0 ? 'defused' : 'exploded';
    const expectedWinner = margin > 0 ? 'blue' : 'red';
    assert.equal(s.bomb.status, expectedStatus);
    assert.equal(s.winner, expectedWinner);
    assert.equal(s.phase, 'roundEnd');
    const terminalEvents = sim.events.filter(e => e.type === 'bombExplode' || e.type === 'defuseComplete');
    assert.equal(terminalEvents.length, 1, 'exactly one terminal bomb event');
    const score = s.blueScore + s.redScore;

    // Later ticks must not rewrite winner / phase / score / bomb outcome.
    for (let i = 0; i < 120; i++) sim.update(DT, EMPTY_INPUT);
    assert.equal(s.bomb.status, expectedStatus);
    assert.equal(s.winner, expectedWinner);
    assert.equal(s.phase, 'roundEnd');
    assert.equal(s.blueScore + s.redScore, score);
    assert.equal(sim.events.filter(e => e.type === 'bombExplode').length, margin > 0 ? 0 : 1);
    assert.equal(sim.events.filter(e => e.type === 'defuseComplete').length, margin > 0 ? 1 : 0);
  });
}
