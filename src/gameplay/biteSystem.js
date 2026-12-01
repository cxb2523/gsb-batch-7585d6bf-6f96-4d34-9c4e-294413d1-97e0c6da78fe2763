// Wait-for-bite phase: dt-driven timers, teaser nibbles, the real bite, and the
// short hook reaction window. The fish is rolled at bite time so the time of
// day at that moment matters.
//
// Pause is an explicit boundary: while paused, update() is a no-op so the bite
// wait, the nibble schedule and the hook window all freeze exactly where they
// were. Resuming continues from those frozen values; elapsed pause time is
// never replayed. A reset (travel / menu / retrieve) clears every timer and the
// rolled fish so a new cast can never inherit the previous spot's state.

import { CONFIG } from "../data/config.js";
import { events } from "../state/gameState.js";
import { rollFish, rollBiteWait } from "../fish/spawning.js";
import { chance, randRange } from "../utils/utils.js";

export class BiteSystem {
  /**
   * @param {Function} getEnv returns { location, hours, weather, bait }
   * @param {Bobber} bobber
   */
  constructor(getEnv, bobber) {
    this.getEnv = getEnv;
    this.bobber = bobber;
    this.state = "idle"; // idle | waiting | window
    this.zone = "shallow";
    this.t = 0;
    this.wait = 0;
    this.windowT = 0;
    this.fish = null;
    this.nibbles = [];
    this.nibbleEnd = 0;
    this.frozen = false;
  }

  begin(zone) {
    const env = this.getEnv();
    this.zone = zone;
    this.wait = rollBiteWait({ ...env, zone });
    this.t = 0;
    this.windowT = 0;
    this.fish = null;
    this.state = "waiting";
    this.nibbles = [];
    this.nibbleEnd = 0;
    if (chance(CONFIG.bite.nibbleChance)) this.nibbles.push(this.wait * randRange(0.4, 0.55));
    if (chance(0.35)) this.nibbles.push(this.wait * randRange(0.7, 0.85));
  }

  /**
   * Full reset — cancels a wait or an active hook window and forgets the rolled
   * fish. Used on travel, menu, retrieve and any other hard boundary so a new
   * cast starts from a clean slate (no inherited zone/waits/fish).
   */
  reset() {
    this.state = "idle";
    this.zone = "shallow";
    this.t = 0;
    this.wait = 0;
    this.windowT = 0;
    this.fish = null;
    this.nibbles = [];
    this.nibbleEnd = 0;
    this.bobber.setDip(0);
  }

  /** Freezes/unfreezes every timer and the hook window (pause boundary). */
  setFrozen(frozen) {
    this.frozen = !!frozen;
  }

  /** Player pressed during the window. Returns the hooked fish or null. */
  hookAttempt() {
    if (this.state !== "window") return null;
    const fish = this.fish;
    this.state = "idle";
    this.fish = null;
    events.emit("bite:hooked", { fish });
    return fish;
  }

  update(dt) {
    // A paused bite system neither advances timers nor emits any bite events.
    if (this.frozen) return;
    if (this.state === "waiting") {
      this.t += dt;

      if (this.nibbleEnd > 0 && this.t >= this.nibbleEnd) {
        this.bobber.setDip(0);
        this.nibbleEnd = 0;
      }
      if (this.nibbles.length && this.t >= this.nibbles[0]) {
        this.nibbles.shift();
        this.bobber.setDip(0.13);
        this.nibbleEnd = this.t + 0.35;
        events.emit("bite:nibble");
      }

      if (this.t >= this.wait) {
        const env = this.getEnv();
        this.fish = rollFish({ ...env, zone: this.zone });
        this.windowT = this.fish.hookWindow;
        this.state = "window";
        this.bobber.setDip(0.42);
        events.emit("bite:start", { fish: this.fish });
      }
    } else if (this.state === "window") {
      this.windowT -= dt;
      if (this.windowT <= 0) {
        const fish = this.fish;
        this.fish = null;
        this.bobber.setDip(0);
        // fish swims off, the wait restarts automatically
        this.begin(this.zone);
        events.emit("bite:missed", { fish });
      }
    }
  }
}
