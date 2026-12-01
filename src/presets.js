// Presets: named snapshots of a parameter store. Built-in presets are partial — a preset
// says only what it changes, and everything it doesn't mention stays put. User presets are
// full snapshots kept in localStorage, and the same shape goes in and out of a JSON file.

import { signal } from "./reactive.js";
import { readStorage, writeStorage } from "./params.js";

const CUSTOM = "custom";

// The result of an import: a list of keys — the ones applied, or the ones refused — with
// what happened attached, so a caller can branch on `.rejected`/`.error` without having to
// tell an array's meaning from its shape.
function settle(applied, rejected, error = null) {
  const result = applied.length ? applied : rejected;
  Object.defineProperties(result, {
    applied: { value: applied, enumerable: false },
    rejected: { value: rejected, enumerable: false },
    error: { value: error, enumerable: false },
  });
  return result;
}

// Reads a file (or any Blob) to text. FileReader in the browser, the Blob's own text() where
// there is none — node, where the presets suite runs without a DOM.
function readFile(file) {
  if (typeof FileReader === "function") {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => resolve({ text: "", error: reader.error || new Error("could not read the file") });
      reader.onload = () => resolve({ text: reader.result, error: null });
      reader.readAsText(file);
    });
  }
  if (file && typeof file.text === "function") {
    return file.text().then(
      (text) => ({ text, error: null }),
      (error) => ({ text: "", error })
    );
  }
  return Promise.resolve({ text: "", error: new Error("could not read the file") });
}

function download(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// `params` is a store from createParams. Options:
//   builtin     { name: partialParams } — curated looks, applied over the current state
//   storageKey  where user presets live; without one they last as long as the page
//   exclude     keys left out of snapshots
//   customName  the name shown once values drift from any named preset
export function createPresetStore(params, options = {}) {
  const {
    builtin = {},
    storageKey = null,
    exclude = [],
    customName = CUSTOM,
    onApply = null,
  } = options;

  const subset = params.$persisted.filter((k) => !exclude.includes(k));
  // No prototype, so a preset may be called anything, "constructor" included.
  const user = Object.assign(Object.create(null), storageKey ? readStorage(storageKey) : {});
  const own = (bag, name) => Object.prototype.hasOwnProperty.call(bag, name);

  // The name of the preset in effect. Every applied preset sets it; any other edit is the
  // app's business, but calling markCustom() from a change handler keeps it honest.
  const current = signal(customName);

  const use = (name, values, reported = name) => {
    const applied = params.$apply(values);
    current.set(name);
    if (onApply) onApply(reported, applied);
    return applied;
  };

  // A copy of the saved presets, so a write can be attempted without touching what the store
  // is showing. `user` itself is only replaced once localStorage has taken the change.
  const copyOfUser = () => Object.assign(Object.create(null), user);

  // Persist a candidate bag, then adopt it. A failed write leaves memory exactly as it was:
  // the next save then builds on what is actually on disk, not on a look that never landed.
  // With no storage key there is nothing to fail, so the bag is adopted at once.
  const commit = (next) => {
    if (storageKey && !writeStorage(storageKey, next)) return false;
    for (const name of Object.keys(user)) delete user[name];
    Object.assign(user, next);
    return true;
  };

  // Every preset write goes through here: the parameter save is brought up to date first, so
  // a debounced write still holding older values cannot land after the preset and overwrite
  // it (or record a stale look). $sync() is a no-op once the parameter store has been stopped.
  const write = (next) => {
    params.$sync();
    return commit(next);
  };

  const store = {
    current,

    builtinNames: () => [customName, ...Object.keys(builtin)],
    userNames: () => Object.keys(user),

    snapshot: () => params.$snapshot(subset),

    // Takes a built-in or saved preset's name, or an object of values. A built-in wins a shared name.
    apply(nameOrValues) {
      if (nameOrValues === customName) return [];
      const named = typeof nameOrValues === "string";
      if (named && own(builtin, nameOrValues)) return use(nameOrValues, builtin[nameOrValues]);
      if (named) return store.load(nameOrValues);
      if (!nameOrValues) return [];
      return use(customName, nameOrValues, nameOrValues);
    },

    // A saved preset by name, whatever it is called.
    load(name) {
      return own(user, name) ? use(name, user[name]) : [];
    },

    markCustom() {
      current.set(customName);
    },

    save(name) {
      const values = store.snapshot();
      const next = copyOfUser();
      next[name] = values;
      // A write that failed changes nothing — not the saved list, not the name in effect.
      if (!write(next)) return null;
      current.set(name);
      return values;
    },

    remove(name) {
      const next = copyOfUser();
      delete next[name];
      return write(next);
    },

    // Without `values` it is the saved preset of that name, or the current state.
    exportFile(name = "preset", values = own(user, name) ? user[name] : store.snapshot()) {
      download(`${name}.json`, JSON.stringify(values, null, 2));
    },

    // Accepts both a bare snapshot and a wrapper like { name, params }, since that's what
    // hand-written preset files tend to look like. Resolves — never rejects — to a list of
    // keys: the ones applied when the file was taken, or the ones refused when it was not.
    // A file with any value that does not fit the schema is refused whole (the parameters
    // are left exactly as they were), so `rejected` names every key that did not fit. An
    // unreadable or unparseable file resolves to an empty list, with `error` explaining why.
    // `applied`, `rejected` and `error` are attached to the list, so a caller can tell the
    // two apart and check for failure without comparing shapes.
    importFile(file) {
      return readFile(file).then(({ text, error }) => {
        if (error) return settle([], [], error);
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (e) {
          return settle([], [], e);
        }
        // A wrapper only when `params` is itself an object of values: a store is free
        // to have parameters called `name` or `params`.
        const inner = parsed && parsed.params;
        const wrapped = !!inner && typeof inner === "object" && !Array.isArray(inner);
        const values = wrapped ? inner : parsed;
        const { rejected } = params.$validate(values);
        // One bad key refuses the file: applying the rest would be the partial state the
        // schema checks exist to prevent.
        if (rejected.length) return settle([], rejected);
        // Every key, so a rollback after a failed preset write restores even the ones this
        // store does not snapshot.
        const before = params.$snapshot(params.$keys);
        const previousName = current.peek();
        const applied = store.apply(values);
        if (wrapped && typeof parsed.name === "string" && parsed.name) {
          const next = copyOfUser();
          next[parsed.name] = values;
          // The values are applied tentatively: if the preset cannot be saved, they are put
          // back and nothing has changed. A refused write must not leave the panel showing a
          // file that memory says was never imported.
          if (!write(next)) {
            params.$apply(before);
            current.set(previousName);
            return settle([], [], new Error("could not save the preset"));
          }
          current.set(parsed.name);
        }
        return settle(applied, []);
      });
    },

    // The full state as JSON — paste into a bug report, or back in through import.
    toJSON: () => JSON.stringify(store.snapshot(), null, 2),
  };

  return store;
}

// Clipboard write with a fallback for pages that aren't in a secure context, where the
// async Clipboard API simply isn't there.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    ta.remove();
    return ok;
  }
}
