/**
 * Minimal video.js stub for the Node verification bundle.
 *
 * The integration harness drives the REAL chapters.ts and the REAL
 * chapterMarkerProgressBar.ts module (which calls videojs.getComponent /
 * registerComponent at module-eval time), but replaces the full video.js
 * runtime with this stub: the mock player's addChild/getChild do not
 * instantiate the real ChapterMarkersProgressBarControl. The production
 * tsup build resolves `video.js` to the real package.
 */

class StubComponent {
  constructor(_player?: unknown, _options?: unknown) {
    /* no-op base for the component class extension */
  }
}

const videojs = {
  getComponent(_name: string): typeof StubComponent {
    return StubComponent;
  },
  registerComponent(_name: string, _component: unknown): void {
    /* registration is a no-op in the harness */
  },
};

export default videojs;
