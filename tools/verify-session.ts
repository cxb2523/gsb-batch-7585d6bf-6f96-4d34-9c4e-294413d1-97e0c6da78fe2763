/**
 * Headless session-consistency verification.
 *
 *   npm run verify:session
 *
 * race-sim.ts proves the race is completable; this tool proves the LIFECYCLE
 * invariants the pause / restart / quit-to-menu flows rely on:
 *
 *   A1  pausing freezes both the race clock (director.clock) and the fixed-step
 *       physics accumulator (director internal acc); resuming continues from
 *       the frozen remainder and a paused interval never stretches lap times.
 *   A2  restarting removes the previous field's car roots together with their
 *       shield bubbles and name tags before the new grid is built - no
 *       residual objects and no stacking across repeated cycles.
 *   A3  quitting to the menu (which builds the attract pack) and starting a
 *       new race cleans every previous scene resource, including dropped
 *       bananas / rockets / explosion rings, and the new HUD data starts at
 *       lap 1 / back-of-grid.
 *   A4  every startRace resets lap, order/position, best lap, carried item and
 *       boost reservoir (plus all per-car bookkeeping) to clean initial values.
 *
 * It drives the REAL RaceDirector / Track / Terrain / CarSim / ItemField with a
 * real THREE.Scene and a car factory whose object ownership mirrors src/main.ts
 * (car root added to the scene; shield and name tag parented to the root).
 * Nothing here needs a browser or WebGL.
 */

import * as THREE from 'three';
import { Track } from '../src/sim/track';
import { Terrain } from '../src/sim/terrain';
import { RaceDirector, CAR_COUNT } from '../src/sim/race';
import type { CarFactory } from '../src/sim/race';
import { CarSim } from '../src/sim/car';
import { RaceAudio } from '../src/audio/raceAudio';
import { Dust } from '../src/render/dust';
import { makeShieldMesh } from '../src/sim/items';
import type { SimEnv } from '../src/sim/types';

const DT = 1 / 60;

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label.padEnd(42)} ${detail}`);
}

// ---- world ---------------------------------------------------------------
const track = new Track().build(2).buildHash().markLaunchRamp();
const terrain = new Terrain();
terrain.buildNatural(track);
track.setHeightsFromTerrain(terrain);
terrain.carve(track);

function makeEnv(scene: THREE.Scene): SimEnv {
  return {
    scene,
    camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 90000),
    terrain,
    track,
    audio: new RaceAudio(),
    dust: new Dust(scene),
    autopilot: true, // the player is driven by its AI, exactly like race-sim
    menu: null,
  };
}

/**
 * Browser-mirroring factory. The real factory in src/main.ts adds the car
 * Group to the scene and parents the shield mesh (and the rivals' name tag
 * sprites) to that group. We reproduce the same ownership graph with real
 * THREE objects so cleanup can be audited through the scene graph.
 */
function makeSessionFactory(scene: THREE.Scene, registry: THREE.Object3D[]): CarFactory {
  return (livery, isPlayer, name) => {
    const root = new THREE.Group();
    root.name = isPlayer ? 'playerCar' : `car-${livery.name}`;
    root.userData.carRoot = true;
    root.userData.generation = registry.length;
    scene.add(root);
    registry.push(root);

    const sim = new CarSim(root, { name: name ?? livery.name, color: livery.color, isPlayer });

    const shield = makeShieldMesh();
    shield.userData.kind = 'shield';
    root.add(shield);
    sim.shieldMesh = shield;

    if (!isPlayer) {
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, opacity: 0.92 }));
      tag.userData.kind = 'tag';
      tag.scale.set(5.2, 1.3, 1);
      tag.position.y = 2.1;
      root.add(tag);
      sim.tag = tag;
    }
    return sim;
  };
}

function accOf(d: RaceDirector): number {
  return (d as unknown as { acc: number }).acc;
}

interface ItemInternals {
  peels: { mesh: THREE.Object3D }[];
  rockets: { mesh: THREE.Object3D }[];
  fx: { mesh: THREE.Mesh; life: number; visible: boolean }[];
  boxes: { active: boolean; grp: THREE.Group; respawn: number }[];
  giveRandomItem: (car: CarSim, pos: number) => boolean;
}
function itemsOf(d: RaceDirector): ItemInternals {
  return d.items as unknown as ItemInternals;
}

function countMarked(scene: THREE.Scene, key: string, value: unknown): number {
  let n = 0;
  scene.traverse((o) => {
    if (o.userData[key] === value) n++;
  });
  return n;
}

function isInScene(obj: THREE.Object3D | null | undefined, scene: THREE.Scene): boolean {
  let o: THREE.Object3D | null = obj ?? null;
  while (o) {
    if (o === scene) return true;
    o = o.parent;
  }
  return false;
}

function runFrames(d: RaceDirector, frames: number, dt = DT): void {
  for (let i = 0; i < frames; i++) d.update(dt);
}

/** Disable random item rolls so paired timing runs are bit-identical. */
function neutraliseItems(d: RaceDirector): void {
  const internals = itemsOf(d);
  internals.giveRandomItem = () => false;
}

console.log('\n=== NOCTIS GP - session consistency (pause / restart / quit) ===\n');

// ---- A1: pause freezes clock and accumulator -----------------------------
{
  const scene = new THREE.Scene();
  const d = new RaceDirector(makeEnv(scene), {}, makeSessionFactory(scene, []));
  d.startRace();
  runFrames(d, 400); // burn through most of the countdown
  check('countdown reached race', d.state === 'race', `state=${d.state}`);
  runFrames(d, 300); // 5 s of racing

  const clockBefore = d.clock;
  const accBefore = accOf(d);
  const px = d.player.pos.x;
  const pz = d.player.pos.z;
  d.pause();
  check('pause enters paused state', d.state === 'paused');

  // A long real-world pause: huge dt bursts and many frames must all be ignored.
  for (let i = 0; i < 20; i++) d.update(30);
  runFrames(d, 1200);

  check('clock frozen during pause', d.clock === clockBefore,
    `${clockBefore.toFixed(6)} -> ${d.clock.toFixed(6)}`);
  check('physics accumulator frozen during pause', accOf(d) === accBefore,
    `acc ${accBefore.toFixed(6)} -> ${accOf(d).toFixed(6)}`);
  d.update(DT);
  check('cars do not move while paused', d.player.pos.x === px && d.player.pos.z === pz,
    `delta ${Math.hypot(d.player.pos.x - px, d.player.pos.z - pz).toExponential(2)}`);

  d.resume();
  check('resume returns to race', d.state === 'race', `state=${d.state}`);
  const clockAtResume = d.clock;
  runFrames(d, 60);
  const advanced = d.clock - clockAtResume;
  check('clock continues from the frozen point', Math.abs(advanced - 1) < 1e-9,
    `advanced ${advanced.toFixed(6)} s over 60 frames`);
  check('accumulator keeps stepping after resume', accOf(d) >= 0 && accOf(d) < 1 / 120 + 1e-9,
    `acc=${accOf(d).toFixed(6)}`);

  // Pausing during the countdown must freeze the countdown too and resume cleanly.
  const scene2 = new THREE.Scene();
  const d2 = new RaceDirector(makeEnv(scene2), {}, makeSessionFactory(scene2, []));
  d2.startRace();
  runFrames(d2, 60);
  const cdBefore = (d2 as unknown as { countdownT: number }).countdownT;
  d2.pause();
  runFrames(d2, 3000);
  const cdAfter = (d2 as unknown as { countdownT: number }).countdownT;
  check('countdown clock frozen while paused', cdAfter === cdBefore,
    `countdownT ${cdBefore.toFixed(3)} -> ${cdAfter.toFixed(3)}`);
  d2.resume();
  runFrames(d2, 600);
  check('countdown resumes into race', d2.state === 'race', `state=${d2.state}`);
}

// ---- A1b: a paused interval is excluded from lap times (paired runs) -----
{
  const runToFirstLap = (insertPause: boolean): number | null => {
    const scene = new THREE.Scene();
    const d = new RaceDirector(makeEnv(scene), {}, makeSessionFactory(scene, []));
    d.catchUp = false;
    d.startRace();
    neutraliseItems(d);
    let raceFrame = 0;
    let inserted = false;
    for (let i = 0; i < 60 * 420; i++) {
      if (insertPause && d.state === 'race' && raceFrame === 600 && !inserted) {
        d.pause();
        runFrames(d, 3600); // 60 s of "wall clock" paused
        d.resume();
        inserted = true;
      }
      d.update(DT);
      if (d.state === 'race') raceFrame++;
      if (d.player.lapTimes.length >= 1) return d.player.lapTimes[0];
    }
    return null;
  };

  const control = runToFirstLap(false);
  const paused = runToFirstLap(true);
  check('control run records a first lap', control !== null, control === null ? 'no lap' : `${control.toFixed(2)} s`);
  check('paused run records a first lap', paused !== null, paused === null ? 'no lap' : `${paused.toFixed(2)} s`);
  if (control !== null && paused !== null) {
    check('pause time does not stretch lap times', paused === control,
      `control ${control.toFixed(6)} vs paused ${paused.toFixed(6)} (diff ${(paused - control).toExponential(2)})`);
    check('first lap stays plausible', paused > 60 && paused < 260, `${paused.toFixed(1)} s`);
  }
}

// ---- A2/A3: cleanup across restart / quit / re-enter cycles --------------
{
  const scene = new THREE.Scene();
  const registry: THREE.Object3D[] = [];
  const d = new RaceDirector(makeEnv(scene), {}, makeSessionFactory(scene, registry));
  d.startRace();
  runFrames(d, 300);

  const expectGrid = (label: string, tags: number): void => {
    check(`${label}: exactly ${CAR_COUNT} car roots`, countMarked(scene, 'carRoot', true) === CAR_COUNT,
      `roots=${countMarked(scene, 'carRoot', true)}`);
    check(`${label}: exactly ${CAR_COUNT} shields`, countMarked(scene, 'kind', 'shield') === CAR_COUNT,
      `shields=${countMarked(scene, 'kind', 'shield')}`);
    check(`${label}: exactly ${tags} name tags`, countMarked(scene, 'kind', 'tag') === tags,
      `tags=${countMarked(scene, 'kind', 'tag')}`);
    check(`${label}: scene graph has no extra children`, scene.children.length === 20,
      `scene.children=${scene.children.length} (12 shared field/pool/dust + 8 cars)`);
    for (const c of d.cars) {
      if (c.mesh && !isInScene(c.mesh, scene)) check(`${label}: car ${c.name} root attached`, false);
      if (c.shieldMesh && !isInScene(c.shieldMesh, scene)) check(`${label}: ${c.name} shield attached`, false);
      if (c.tag && !isInScene(c.tag, scene)) check(`${label}: ${c.name} tag attached`, false);
    }
  };

  expectGrid('initial grid', CAR_COUNT - 1); // player has no name tag

  // Drop hazards that the old field could leave behind.
  d.player.item = 'banana';
  d.items.useItem(d.player, d.cars);
  const rival = d.cars[1] as CarSim;
  rival.item = 'rocket';
  d.items.useItem(rival, d.cars);
  runFrames(d, 30);
  check('hazards exist before cleanup', itemsOf(d).peels.length + itemsOf(d).rockets.length > 0,
    `peels=${itemsOf(d).peels.length} rockets=${itemsOf(d).rockets.length}`);

  // A2: restart straight from racing (the pause-menu RESTART path pauses first
  // in the browser; startRace is the same call either way).
  d.startRace();
  expectGrid('after restart', CAR_COUNT - 1);
  const it1 = itemsOf(d);
  check('restart clears dropped hazards', it1.peels.length === 0 && it1.rockets.length === 0,
    `peels=${it1.peels.length} rockets=${it1.rockets.length}`);
  check('restart hides FX rings', it1.fx.every((f) => f.life <= 0 && !f.mesh.visible), 'fx pool idle');

  // Restart FROM the paused state exactly as the pause menu does.
  d.pause();
  check('paused before menu restart', d.state === 'paused');
  d.startRace();
  expectGrid('restart from pause', CAR_COUNT - 1);
  check('restart leaves state at countdown', d.state === 'countdown', `state=${d.state}`);
  runFrames(d, 240);

  // A3: quit to menu -> attract pack (all eight cars are non-player, all tagged).
  d.player.item = 'shield';
  d.items.useItem(d.player, d.cars); // arms shieldT, no mesh hazard
  (d.cars[2] as CarSim).item = 'banana';
  d.items.useItem(d.cars[2] as CarSim, d.cars);
  (d.cars[3] as CarSim).item = 'rocket';
  d.items.useItem(d.cars[3] as CarSim, d.cars);
  d.quitToMenu();
  check('quit switches to attract', d.state === 'attract', `state=${d.state}`);
  expectGrid('after quit to menu', CAR_COUNT); // attract pack tags all 8
  const it2 = itemsOf(d);
  check('quit clears previous race hazards', it2.peels.length === 0 && it2.rockets.length === 0,
    `peels=${it2.peels.length} rockets=${it2.rockets.length}`);
  check('quit removes hazard meshes from the scene',
    it2.peels.every((p) => !isInScene(p.mesh, scene)) && it2.rockets.every((r) => !isInScene(r.mesh, scene)),
    'orphan hazard meshes detached');
  check('quit hides FX rings', it2.fx.every((f) => f.life <= 0 && !f.mesh.visible), 'fx pool idle');
  runFrames(d, 300); // attract pack drives
  check('attract pack still drives after cleanup', d.cars.every((c) => Number.isFinite(c.pos.x)), 'finite positions');

  // Re-enter from the main menu.
  d.startRace();
  expectGrid('re-enter from main menu', CAR_COUNT - 1);
  check('fresh HUD lap is 1 for every row', d.hudStandings().every((r) => r.lap === 1),
    d.hudStandings().map((r) => `L${r.lap}`).join(' '));
  check('fresh player is last on the grid', d.playerPosition === CAR_COUNT, `P${d.playerPosition}`);

  // Repeated cycles must not grow the scene or retain old generations.
  const rootsAtStart = countMarked(scene, 'carRoot', true);
  for (let cyc = 0; cyc < 6; cyc++) {
    runFrames(d, 120);
    const c = d.cars[cyc % CAR_COUNT] as CarSim;
    c.item = cyc % 2 === 0 ? 'banana' : 'rocket';
    d.items.useItem(c, d.cars);
    if (cyc % 2 === 0) {
      d.quitToMenu();
      runFrames(d, 60);
      d.startRace();
    } else {
      d.pause();
      d.startRace();
    }
    const roots = countMarked(scene, 'carRoot', true);
    const shields = countMarked(scene, 'kind', 'shield');
    const tags = countMarked(scene, 'kind', 'tag');
    const expectedTags = d.state === 'attract' ? CAR_COUNT : CAR_COUNT - 1;
    check(`cycle ${cyc + 1}: no stacking`, roots === CAR_COUNT && shields === CAR_COUNT && tags === expectedTags,
      `roots=${roots} shields=${shields} tags=${tags} (expect ${expectedTags}) sceneChildren=${scene.children.length}`);
  }
  check('car root count stable across cycles', countMarked(scene, 'carRoot', true) === rootsAtStart,
    `${rootsAtStart} -> ${countMarked(scene, 'carRoot', true)}`);

  // Every factory root from earlier generations must be detached after replacement.
  const currentRoots = new Set(d.cars.map((c) => c.mesh));
  const orphaned = registry.filter((r) => r !== d.player.mesh && !currentRoots.has(r) && r.parent !== null);
  check('all retired car roots are detached', orphaned.length === 0,
    `${registry.length} roots created, ${orphaned.length} still attached`);
}

// ---- A4: clean initial race data -----------------------------------------
{
  const scene = new THREE.Scene();
  const d = new RaceDirector(makeEnv(scene), {}, makeSessionFactory(scene, []));
  d.startRace();
  runFrames(d, 900); // a chunk of countdown/race
  // Dirty every piece of per-race state as a finished/used race would leave it.
  d.clock = 9999;
  d.bestLap = 123.45;
  (d as unknown as { standingsT: number }).standingsT = 0.01;
  (d as unknown as { wasBoosting: boolean }).wasBoosting = true;
  d.order = d.cars.slice().reverse();
  for (const c of d.cars) {
    c.lap = 2;
    c.lapTimes = [101.1, 102.2];
    c.cpIndex = 11;
    c.finished = true;
    c.finishTime = 500;
    c.item = 'rocket';
    c.shieldT = 4;
    c.turboT = 3;
    c.stunT = 2;
    c.stunSpin = 4;
    c.boost = 0.05;
    c.lapStart = 40;
    c.wrongWayT = 5;
    c.offRoadT = 5;
    c.stuckTimer = 5;
    c.padCooldown = 123;
  }
  d.startRace();

  check('new race is in countdown', d.state === 'countdown', `state=${d.state}`);
  check('clock reset to 0', d.clock === 0, `clock=${d.clock}`);
  check('accumulator reset to 0', accOf(d) === 0, `acc=${accOf(d)}`);
  check('best lap cleared', d.bestLap === null, `bestLap=${String(d.bestLap)}`);
  check('order recomputed with player at the back', d.playerPosition === CAR_COUNT, `P${d.playerPosition}`);
  check('HUD lap resets to 1/3', d.hudStandings().every((r) => r.lap === 1),
    d.hudStandings().map((r) => `${r.name}:L${r.lap}${r.me ? '(me)' : ''}`).join(' '));
  check('grid snapshot laps are zero', d.grid().every((g) => g.lap === 0 && !g.finished), 'grid clean');

  let carClean = true;
  const details: string[] = [];
  for (const c of d.cars) {
    const ok =
      c.lap === 0 &&
      c.lapTimes.length === 0 &&
      c.cpIndex === 0 &&
      !c.finished &&
      c.finishTime === 0 &&
      c.item === null &&
      c.shieldT === 0 &&
      c.turboT === 0 &&
      c.stunT === 0 &&
      c.boost === 0.62 &&
      c.lapStart === 0 &&
      c.wrongWayT === 0 &&
      c.offRoadT === 0 &&
      c.stuckTimer === 0 &&
      c.disabled === true &&
      c.idling === true;
    if (!ok) {
      carClean = false;
      details.push(`${c.name}[lap=${c.lap} item=${c.item} boost=${c.boost} shield=${c.shieldT} fin=${c.finished}]`);
    }
  }
  check('all eight cars reset to clean grid values', carClean, details.join(' ') || '8/8 clean');

  const it = itemsOf(d);
  check('item boxes all rearmed', it.boxes.every((b) => b.active && b.respawn === 0 && b.grp.visible),
    `${it.boxes.filter((b) => b.active).length}/${it.boxes.length} active`);
  check('no carried items survive', d.cars.every((c) => c.item === null), 'items cleared');
  check('boost slots at initial 0.62', d.cars.every((c) => Math.abs(c.boost - 0.62) < 1e-12), 'boost reset');
}

console.log(`\n${failures === 0 ? 'ALL SESSION CHECKS PASSED' : `${failures} SESSION CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
