// Placeholder module for browser-only packages imported transitively by the
// model/service classes under test. Only type-only references and a default
// icon component reach runtime here, so an empty object plus a callable Proxy
// is sufficient.
const handler = {
  get() {
    // Any named import (e.g. an icon component) becomes a no-op function.
    return () => null;
  },
};

const stub = new Proxy(function Stub() {}, handler);

export default stub;
export const __esModule = true;
