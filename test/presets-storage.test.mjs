// The params/preset lifecycle: a preset write brings the parameter save up to date first,
// a refused preset write leaves memory as it was, an import is applied whole or not at all,
// and a stopped parameter store no longer writes however the presets are used.
//
// Run with `node test/presets-storage.test.mjs`, like the other suites. A Blob and a File
// are enough of a file for the node-side import path (no FileReader here; the source falls
// back to Blob.text()), so a failed read is modelled with an object that is neither.

import { createParams } from "../src/params.js";
import { createPresetStore } from "../src/presets.js";

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};

// localStorage stand-in. `setItem` can be armed to throw for one key, to model a full or
// blocked storage, and `writes` records every write so "did not write" can be asserted.
const disk = new Map();
const writes = [];
let refuseKey = null;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => (disk.has(key) ? disk.get(key) : null),
    setItem: (key, value) => {
      if (key === refuseKey) throw new Error("QuotaExceededError");
      writes.push(key);
      disk.set(key, String(value));
    },
    removeItem: (key) => disk.delete(key),
  },
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const saved = (key) => (disk.has(key) ? JSON.parse(disk.get(key)) : null);
const fileOf = (text, name = "preset.json") => new File([text], name, { type: "application/json" });

const DEFAULTS = { count: 100, speed: 0.5, name: "a", on: true, range: [0.2, 0.8] };
const PARAMS_KEY = "params";
const PRESETS_KEY = "presets";

const reset = () => {
  disk.clear();
  writes.length = 0;
  refuseKey = null;
};

// --- a preset save writes the parameters first -----------------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });

  // A change is still waiting on the debounce when the preset is saved: without the flush
  // the preset would land first and the older parameter write after it.
  params.count.set(250);
  params.speed.set(1.5);
  check("the parameter write is still pending", params.$pending());
  const orderStart = writes.length;
  const snapshot = store.save("look");

  check("save returns the snapshot it stored", snapshot.count === 250 && snapshot.speed === 1.5);
  check("the parameter save is on disk the moment save() returns",
    saved(PARAMS_KEY)?.count === 250 && saved(PARAMS_KEY)?.speed === 1.5,
    JSON.stringify(saved(PARAMS_KEY)));
  check("…before the preset was written", writes[orderStart] === PARAMS_KEY && writes[orderStart + 1] === PRESETS_KEY,
    writes.slice(orderStart).join(" → "));
  check("the preset holds the same look", saved(PRESETS_KEY).look.count === 250);
  check("no longer pending afterwards", !params.$pending());

  // the debounced timer must not fire again later with the same values
  await wait(40);
  check("nothing stale lands after the save", saved(PARAMS_KEY).count === 250, JSON.stringify(saved(PARAMS_KEY)));

  // remove() also brings the parameters up to date first
  params.count.set(300);
  writes.length = 0;
  check("remove reports success", store.remove("look") === true);
  check("remove flushed the parameters first", writes[0] === PARAMS_KEY && writes[1] === PRESETS_KEY,
    writes.join(" → "));
  check("…and the preset is gone", !saved(PRESETS_KEY).look);

  params.$stop();
}

// --- nothing is written when nothing is waiting ----------------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  const before = saved(PARAMS_KEY);
  store.save("quiet");
  check("a save with no pending parameter write leaves the parameter key alone",
    saved(PARAMS_KEY) === before, JSON.stringify(saved(PARAMS_KEY)));
  check("…while still saving the preset", saved(PRESETS_KEY).quiet.count === 100);
  params.$stop();
}

// --- a preset write that fails leaves memory as it was ---------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  store.save("before");
  params.count.set(7);

  refuseKey = PRESETS_KEY;
  const result = store.save("after");
  refuseKey = null;

  check("a refused save reports null", result === null);
  check("…and does not enter the saved list", !store.userNames().includes("after"),
    store.userNames().join());
  check("…nor change the name in effect", store.current() === "before", store.current());
  check("…nor was it written", saved(PRESETS_KEY) && !("after" in saved(PRESETS_KEY)));
  // the parameters that save() flushed are still on disk — that write did succeed
  check("the parameter save that went through first stands", saved(PARAMS_KEY)?.count === 7,
    JSON.stringify(saved(PARAMS_KEY)));

  // the failed name is still usable once storage recovers, built on what is really there
  const again = store.save("after");
  check("a later save of the same name works", again !== null && store.userNames().includes("after"));
  check("…and the earlier preset is still in the file", saved(PRESETS_KEY).before.count === 100);

  // remove failing changes nothing either
  refuseKey = PRESETS_KEY;
  check("a refused remove reports false", store.remove("before") === false);
  refuseKey = null;
  check("…and the preset stays listed", store.userNames().includes("before"));
  check("…and stays on disk", "before" in saved(PRESETS_KEY));

  params.$stop();
}

// --- imports: applied whole or not at all ----------------------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });

  // a partial object leaves the keys it does not mention alone
  params.name.set("keep me");
  params.on.set(false);
  const applied = await store.importFile(fileOf(JSON.stringify({ count: 5, speed: 2 })));
  check("a partial import applies its keys", params.count() === 5 && params.speed() === 2);
  check("…and leaves the rest untouched", params.name() === "keep me" && params.on() === false);
  check("…and reports the keys it applied", applied.join() === "count,speed", applied.join());
  check("…with nothing rejected", applied.rejected.length === 0);

  // a wrapper carries a name, and current follows it; the snapshot matches
  const wrappedResult = await store.importFile(
    fileOf(JSON.stringify({ name: "imported", params: { count: 9 } }))
  );
  check("a wrapper import reports what it applied", wrappedResult.join() === "count", wrappedResult.join());
  check("…sets current to its name", store.current() === "imported", store.current());
  check("…and the snapshot is the imported state", params.$snapshot().count === 9);
  check("…and the preset is saved under its name", store.userNames().includes("imported"));
  check("…in storage too", saved(PRESETS_KEY).imported?.count === 9);
  check("an import flushes the parameter save first",
    saved(PARAMS_KEY)?.count === 9, JSON.stringify(saved(PARAMS_KEY)));

  params.$stop();
}

// --- a bad import changes nothing -----------------------------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  params.count.set(11);
  params.speed.set(0.9);
  const beforeParams = JSON.stringify(params.$snapshot());
  const beforeDisk = JSON.stringify(saved(PARAMS_KEY));

  // malformed JSON resolves (does not reject), leaves everything alone
  const broken = await store.importFile(fileOf("{ not json"));
  check("malformed JSON resolves rather than throwing", Array.isArray(broken) && broken.length === 0);
  check("…with an error attached", broken.error instanceof Error);
  check("…leaving the parameters alone", JSON.stringify(params.$snapshot()) === beforeParams);

  // one wrong key refuses the whole object: no key is applied, even the good ones
  const refused = await store.importFile(fileOf(JSON.stringify({ count: 42, speed: "fast", extra: 1 })));
  check("a wrong type refuses the import", refused.applied.length === 0);
  check("…naming the keys it rejected", refused.rejected.join() === "speed,extra", refused.rejected.join());
  check("…so even the good key did not apply", params.count() === 11 && params.speed() === 0.9,
    `${params.count()} ${params.speed()}`);
  check("…and the parameter save was not rewritten", JSON.stringify(saved(PARAMS_KEY)) === beforeDisk,
    JSON.stringify(saved(PARAMS_KEY)));

  // a wrapper with a bad value is refused as a whole too, and saves no preset
  const badWrapper = await store.importFile(
    fileOf(JSON.stringify({ name: "nope", params: { count: 1, on: "yes" } }))
  );
  check("a refused wrapper names its bad key", badWrapper.rejected.join() === "on", badWrapper.rejected.join());
  check("…applies nothing", params.count() === 11);
  check("…saves no preset", !store.userNames().includes("nope"));
  check("…nor claims its name", store.current() !== "nope", store.current());

  params.$stop();
}

// --- an import whose preset cannot be saved is rolled back -----------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  store.save("standing");
  params.count.set(2);
  const beforeParams = JSON.stringify(params.$snapshot());

  refuseKey = PRESETS_KEY;
  const refused = await store.importFile(
    fileOf(JSON.stringify({ name: "lost", params: { count: 88, speed: 3 } }))
  );
  refuseKey = null;

  check("a wrapper whose preset cannot be saved reports an error", refused.error instanceof Error);
  check("…and applies nothing", JSON.stringify(params.$snapshot()) === beforeParams,
    JSON.stringify(params.$snapshot()));
  check("…and keeps the previous name", store.current() === "standing", store.current());
  check("…and saves nothing", !store.userNames().includes("lost"));
  params.$stop();
}

// --- a file that cannot be read is reported, not thrown --------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  const unreadable = await store.importFile({});
  check("an unreadable file resolves with an error", unreadable.error instanceof Error &&
    unreadable.applied.length === 0 && unreadable.rejected.length === 0, String(unreadable.error));
  params.$stop();
}

// --- after $stop, presets stop writing parameters -------------------------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  params.count.set(3);
  store.save("one");
  params.$stop();
  const stoppedAt = JSON.stringify(saved(PARAMS_KEY));

  params.count.set(999);
  writes.length = 0;
  store.save("two");
  store.remove("one");
  await store.importFile(fileOf(JSON.stringify({ name: "three", params: { count: 4 } })));

  check("the parameter key is not written after $stop", !writes.includes(PARAMS_KEY),
    writes.join(",") || "(no writes)");
  check("…and its save is left where it was", JSON.stringify(saved(PARAMS_KEY)) === stoppedAt,
    JSON.stringify(saved(PARAMS_KEY)));
  check("the presets still update", store.userNames().includes("two") && store.userNames().includes("three"));
  check("…and are on disk", saved(PRESETS_KEY).two && saved(PRESETS_KEY).three);
}

// --- after $clear, presets do not resurrect a dropped parameter save -------------------
{
  reset();
  const params = createParams(DEFAULTS, { storageKey: PARAMS_KEY, delay: 20 });
  const store = createPresetStore(params, { storageKey: PRESETS_KEY });
  params.count.set(5);
  params.$flush();
  params.count.set(6);
  params.$clear();
  check("$clear drops the save and the waiting write", saved(PARAMS_KEY) === null);

  writes.length = 0;
  store.save("sneaky");
  check("a preset save after $clear does not rewrite the dropped parameters",
    !writes.includes(PARAMS_KEY), writes.join(","));
  check("…though the preset itself is saved", saved(PRESETS_KEY).sneaky.count === 6);
  params.$stop();
}

console.log(failures ? `\n${failures} FAILURES` : "\nall preset storage tests passed");
process.exit(failures ? 1 : 0);
