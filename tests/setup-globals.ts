// Browser globals referenced by the application code under test but absent in
// plain Node. Imported first by every verification entry point.
if (typeof (globalThis as Record<string, unknown>).HTMLElement === 'undefined') {
  class HTMLElementStub {}
  (globalThis as Record<string, unknown>).HTMLElement = HTMLElementStub;
}

if (typeof (globalThis as Record<string, unknown>).Path2D === 'undefined') {
  class Path2DStub {
    moveTo() {}
    lineTo() {}
    closePath() {}
  }
  (globalThis as Record<string, unknown>).Path2D = Path2DStub;
}

export {};
