/* ============================================================
   极简 IndexedDB 封装：用来保存本地导入的 ROM 和即时存档
   （静态站没有后端，所有数据都存在用户自己的浏览器里）
   ============================================================ */
(function () {
  const DB_NAME = "gba-web";
  const DB_VERSION = 1;
  const STORES = ["roms", "states", "meta"];
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("浏览器不支持 IndexedDB"));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        STORES.forEach((s) => {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  window.Store = {
    put: (store, key, val) => tx(store, "readwrite", (s) => s.put(val, key)),
    get: (store, key) => tx(store, "readonly", (s) => s.get(key)),
    del: (store, key) => tx(store, "readwrite", (s) => s.delete(key)),
    all: (store) => tx(store, "readonly", (s) => s.getAll()),
    keys: (store) => tx(store, "readonly", (s) => s.getAllKeys()),
    clear: (store) => tx(store, "readwrite", (s) => s.clear()),
    supported: () => !!window.indexedDB
  };
})();
