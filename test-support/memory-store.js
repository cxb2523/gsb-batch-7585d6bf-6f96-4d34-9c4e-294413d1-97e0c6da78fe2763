// Shared in-memory store so the mocked Storage wrapper and the mocked
// storage index (getSettings/saveSettings) see the same data.
const store = new Map();

module.exports = {
  store,
  createStorage() {
    return {
      getString(key) {
        return store.has(key) ? store.get(key) : undefined;
      },
      getNumber(key) {
        const raw = store.get(key);
        if (raw === undefined) return undefined;
        const n = Number(raw);
        return Number.isNaN(n) ? undefined : n;
      },
      getBoolean(key) {
        return store.get(key) === 'true';
      },
      contains(key) {
        return store.has(key);
      },
      set(key, value) {
        store.set(key, String(value));
      },
      delete(key) {
        store.delete(key);
      },
      getAllKeys() {
        return Array.from(store.keys());
      },
      clear() {
        store.clear();
      },
    };
  },
};
