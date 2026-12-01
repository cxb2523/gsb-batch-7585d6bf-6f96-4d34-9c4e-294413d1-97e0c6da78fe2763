// Mock for src/storage/Storage.ts: a synchronous in-memory Storage instance
// with the same API surface PlayerScreen uses.
const { createStorage } = require('./memory-store');

const storage = createStorage();

module.exports = {
  Storage: class {
    constructor() {
      return storage;
    }
  },
  storage,
};
