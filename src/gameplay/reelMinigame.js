// The reel-in fight: tension vs catch-progress with telegraphed surges, fish
// fatigue, gear modifiers, a wandering fight point on the water, leaping fish
// during surges, and the final landing arc into the boat/dock.

import * as THREE from "three";
import { CONFIG } from "../data/config.js";
import { events } from "../state/gameState.js";
import { FISH_BY_ID } from "../data/fishData.js";
import { createFishMesh } from "../fish/fishFactory.js";
import { clamp, lerp, randRange } from "../utils/utils.js";

const WATER_Y = CONFIG.water.level;

export class ReelFight {
  constructor(scene, effects, audio) {
    this.scene = scene;
    this.effects = effects;
    this.audio = audio;
    this.active = false;
    this.phase = "idle"; // idle | fight | landing
    this.fishPoint = new THREE.Vector3();
    this.playerSpot = new THREE.Vector3();
    this.fishMesh = null;
    this.frozen = false;
  }

  /**
   * @param {object} fish   rolled fish instance
   * @param {Vector3} startPos bobber position when hooked
   * @param {Vector3} playerSpot
   * @param {object} stats { reelSpeed, lineStrength, control }
   */
  start(fish, startPos, playerSpot, stats) {
    this.fish = fish;
    this.stats = stats;
    this.playerSpot.copy(playerSpot);
    this.active = true;
    this.phase = "fight";
    this.t = 0;
    this.reeling = false;
    this.tension = CONFIG.reel.startTension;
    this.progress = CONFIG.reel.startProgress;

    const dx = startPos.x - playerSpot.x;
    const dz = startPos.z - playerSpot.z;
    this.startDist = Math.max(4, Math.sqrt(dx * dx + dz * dz));
    this.angle = Math.atan2(dx, dz); // angle around player, z-forward convention
    this.angleDrift = randRange(0.2, 0.5) * (Math.random() < 0.5 ? -1 : 1);
    this.fishPoint.copy(startPos);
    this.fishPoint.y = WATER_Y;

    this.surgeState = "calm"; // calm | telegraph | active
    this.surgeTimer = randRange(...fish.fight.surgeEvery) * 0.7; // first surge comes a bit early
    this.surgeT = 0;
    this.splashTimer = 0;

    // a real mesh of the actual rolled fish, revealed during jumps + landing
    this.fishMesh = createFishMesh(FISH_BY_ID[fish.speciesId], fish.sizeCm);
    this.fishMesh.visible = false;
    this.scene.add(this.fishMesh);
    this.jump = null;
    this.landing = null;
  }

  setReeling(on) {
    if (this.phase === "fight") this.reeling = on;
  }

  end() {
    this.active = false;
    this.phase = "idle";
    this.reeling = false;
    this.frozen = false;
    this.fish = null;
    this.landing = null;
    this.jump = null;
    if (this.fishMesh) {
      this.scene.remove(this.fishMesh);
      this.fishMesh = null;
    }
  }

  /** Freezes the fight timers/tension/progress while paused. */
  setFrozen(frozen) {
    this.frozen = !!frozen;
  }

  get tired() {
    return this.t > this.fish.fight.stamina;
  }

  // ---------- surge cycle ----------

  updateSurge(dt) {
    const f = this.fish.fight;
    if (this.surgeState === "calm") {
      this.surgeTimer -= dt;
      if (this.surgeTimer <= 0) {
        this.surgeState = "telegraph";
        this.surgeT = CONFIG.reel.telegraphTime;
        this.audio.play("surgeWarn");
        this.tryJump();
      }
    } else if (this.surgeState === "telegraph") {
      this.surgeT -= dt;
      if (this.surgeT <= 0) {
        this.surgeState = "active";
        this.surgeT = randRange(...CONFIG.reel.surgeDuration);
      }
    } else if (this.surgeState === "active") {
      this.surgeT -= dt;
      if (this.surgeT <= 0) {
        this.surgeState = "calm";
        const spacing = this.tired ? CONFIG.reel.tiredSurgeSpacing : 1;
        this.surgeTimer = randRange(...f.surgeEvery) * spacing;
      }
    }
  }

  tryJump() {
    if (this.fish.sizeCm < 30 || Math.random() > 0.75) {
      this.effects.splash(this.fishPoint, 0.9);
      return;
    }
    this.jump = { t: 0, dur: 0.85, from: this.fishPoint.clone() };
    this.effects.splash(this.fishPoint, 1.2);
    this.audio.play("splash", { strength: 0.8 });
  }

  updateJump(dt) {
    if (!this.jump) return;
    this.jump.t += dt;
    const k = this.jump.t / this.jump.dur;
    if (k >= 1) {
      this.effects.splash(this.fishPoint, 1.1);
      this.effects.ripple(this.fishPoint, 2.4, 1);
      this.fishMesh.visible = false;
      this.jump = null;
      return;
    }
    const h = clamp(this.fish.sizeCm / 110, 0.5, 2.2);
    const arc = Math.sin(k * Math.PI) * h;
    this.fishMesh.visible = true;
    this.fishMesh.position.set(this.fishPoint.x, WATER_Y + arc, this.fishPoint.z);
    this.fishMesh.rotation.z = lerp(0.9, -1.2, k);
    this.fishMesh.rotation.y = this.angle + Math.PI / 2;
  }

  // ---------- main update ----------

  update(dt) {
    if (!this.active || this.frozen) return;

    if (this.phase === "landing") {
      this.updateLanding(dt);
      return;
    }

    const R = CONFIG.reel;
    const f = this.fish.fight;
    this.t += dt;

    const strength = f.strength * (this.tired ? R.tiredStrengthMult : 1);
    const { reelSpeed, lineStrength, control } = this.stats;

    this.updateSurge(dt);
    this.updateJump(dt);
    const surging = this.surgeState === "active";

    if (this.reeling) {
      // rod control tames how vicious a surge is allowed to get
      const surgeMult = surging ? 1 + (R.surgeReelMult - 1) / control : 1;
      this.tension += dt * R.tensionGain * strength * surgeMult / lineStrength;
      this.progress += dt * (R.reelRate * reelSpeed / f.heft) * (surging ? 0.55 : 1);
    } else {
      this.tension -= dt * R.tensionRecover * (surging ? 0.45 : 1);
      if (surging) this.tension += dt * R.surgeRestGain * strength / lineStrength;
      this.progress -= dt * R.escapeRate * strength * (surging ? 1.5 : 0.9);
    }

    // fail states checked on raw values before clamping for display
    if (this.tension >= 100) {
      const fish = this.fish;
      this.end();
      events.emit("fight:snap", { fish });
      return;
    }
    if (this.progress <= 0 && this.t > R.escapeGraceTime) {
      const fish = this.fish;
      this.end();
      events.emit("fight:escape", { fish, reason: "It slipped the hook and swam off..." });
      return;
    }
    if (this.t > R.maxFightTime) {
      const fish = this.fish;
      this.end();
      events.emit("fight:escape", { fish, reason: "It outlasted you and shook free..." });
      return;
    }

    this.tension = clamp(this.tension, 0, 100);

    if (this.progress >= 100) {
      this.beginLanding();
      return;
    }

    // fight point wanders around the player and closes in with progress
    const dist = lerp(this.startDist, R.minFishDist, this.progress / 100);
    this.angle += Math.sin(this.t * 0.7) * this.angleDrift * dt;
    if (surging) this.angle += Math.sin(this.t * 6) * 1.1 * dt;
    this.fishPoint.set(
      this.playerSpot.x + Math.sin(this.angle) * dist,
      WATER_Y,
      this.playerSpot.z + Math.cos(this.angle) * dist
    );

    this.splashTimer -= dt;
    if (this.splashTimer <= 0 && !this.jump) {
      this.effects.ripple(this.fishPoint, surging ? 2.2 : 1.4, 0.8);
      if (surging || Math.random() < 0.4) this.effects.splash(this.fishPoint, surging ? 0.8 : 0.4);
      this.splashTimer = surging ? 0.13 : 0.26;
    }

    events.emit("fight:update", {
      tension: this.tension,
      progress: clamp(this.progress, 0, 100),
      surge: this.surgeState,
      time: this.t,
    });
  }

  // ---------- landing ----------

  beginLanding() {
    this.phase = "landing";
    this.reeling = false;
    this.effects.splash(this.fishPoint, 1.6);
    this.effects.ripple(this.fishPoint, 3.4, 1.4);
    this.audio.play("splash", { strength: 1.3 });
    const from = this.fishPoint.clone();
    from.y = WATER_Y;
    const to = this.playerSpot.clone();
    to.y += 1.1;
    const mid = from.clone().lerp(to, 0.5);
    mid.y += 3.4;
    this.landing = { t: 0, dur: 0.9, from, mid, to };
    events.emit("fight:update", { tension: 0, progress: 100, surge: "calm", landing: true });
  }

  updateLanding(dt) {
    const L = this.landing;
    L.t += dt;
    const k = clamp(L.t / L.dur, 0, 1);
    // quadratic bezier through the high midpoint
    const a = L.from.clone().lerp(L.mid, k);
    const b = L.mid.clone().lerp(L.to, k);
    const p = a.lerp(b, k);
    this.fishMesh.visible = true;
    this.fishMesh.position.copy(p);
    this.fishMesh.rotation.y += dt * 4;
    this.fishMesh.rotation.z = lerp(0.8, -0.4, k);
    if (k >= 1) {
      const fish = this.fish;
      this.end();
      events.emit("fight:landed", { fish });
    }
  }
}
