import './setup-globals';
import ExportService from '@/services/export.service';
import { Theme, CanvasThemeColor } from '@/enums/Theme';
import { StrokeColor } from '@/enums/Colors';
import { assert, assertEqual, createFakeCanvasContext, summary } from './helpers';

// --- Minimal browser globals needed by ExportService ------------------
class FakeImage {
  width = 4;
  height = 2;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private sourceValue = '';

  get src() {
    return this.sourceValue;
  }
  // Assigning src triggers an asynchronous decode, mirroring the real
  // HTMLImageElement contract used by ExportService.
  set src(value: string) {
    this.sourceValue = value;
    queueMicrotask(() => this.onload?.());
  }
}

const createdCanvases: Array<{
  width: number;
  height: number;
  ctx: ReturnType<typeof createFakeCanvasContext>;
  data: string;
}> = [];

function installDom() {
  (globalThis as Record<string, unknown>).Image = FakeImage;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        const ctx = createFakeCanvasContext();
        const canvas = {
          width: 0,
          height: 0,
          ctx,
          getContext: () => ctx,
          toDataURL: () => canvas.data,
          toBlob: (cb: (blob: Blob | null) => void) =>
            cb(new Blob(['x'], { type: 'image/png' })),
          data: 'data:image/png;base64,COMPOSITED',
        };
        createdCanvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };
}

installDom();

async function testBackgroundColor() {
  console.log('Export background color follows the theme:');
  assertEqual(
    ExportService.getCanvasBackgroundColor(Theme.Light),
    CanvasThemeColor.Light,
    'light theme maps to the light canvas color'
  );
  assertEqual(
    ExportService.getCanvasBackgroundColor(Theme.Dark),
    CanvasThemeColor.Dark,
    'dark theme maps to the dark canvas color'
  );
}

async function testExportWithBackground() {
  console.log('\ntoDataURL export composites the themed background first:');

  const darkUrl = await ExportService.exportWithBackground('data:image/png;base64,RAW', Theme.Dark);
  const darkCanvas = createdCanvases[createdCanvases.length - 1];
  assertEqual(darkUrl, 'data:image/png;base64,COMPOSITED', 'dark export returns a data URL');
  assertEqual(darkCanvas.ctx.fills[0], CanvasThemeColor.Dark, 'dark background painted first');
  assertEqual(
    darkCanvas.ctx.calls[0].method,
    'fillRect',
    'background fill happens before drawing shapes'
  );
  assertEqual(
    darkCanvas.ctx.calls[1].method,
    'drawImage',
    'themed canvas (with shape colors) is drawn on top'
  );

  const lightUrl = await ExportService.exportWithBackground('data:image/png;base64,RAW', Theme.Light);
  const lightCanvas = createdCanvases[createdCanvases.length - 1];
  assertEqual(lightUrl, 'data:image/png;base64,COMPOSITED', 'light export returns a data URL');
  assertEqual(
    lightCanvas.ctx.fills[0],
    CanvasThemeColor.Light,
    'light background painted first'
  );
}

async function testRawCanvasData() {
  console.log('\nRaw canvas data passes through unchanged:');
  const fakeCanvas = { toDataURL: () => 'data:image/png;base64,RAW' } as unknown as HTMLCanvasElement;
  assertEqual(
    ExportService.getCanvasData(fakeCanvas),
    'data:image/png;base64,RAW',
    'getCanvasData delegates to canvas.toDataURL()'
  );
  assertEqual(ExportService.getCanvasData(null), undefined, 'null canvas yields undefined');
  const empty = await ExportService.exportWithBackground(undefined, Theme.Dark);
  assertEqual(empty, undefined, 'missing canvas data resolves to undefined');
}

async function testBlobExport() {
  console.log('\nBlob export (clipboard) uses the themed background:');
  const blob = await ExportService.exportBlobWithBackground('data:image/png;base64,RAW', Theme.Dark);
  assert(blob instanceof Blob, 'a PNG Blob is produced');
  assertEqual(blob!.type, 'image/png', 'blob has the image/png mime type');
  const last = createdCanvases[createdCanvases.length - 1];
  assertEqual(last.ctx.fills[0], CanvasThemeColor.Dark, 'blob export paints the dark background');
}

// Shape colors on the source canvas come from the themed Store; assert the
// enum values the drawing layer relies on so an export can never silently use
// an old-theme palette.
function testPaletteContract() {
  console.log('\nTheme palette contract used while drawing shapes:');
  assertEqual(StrokeColor.Black, 'rgba(45,51,59,1)', 'light theme default stroke is black');
  assertEqual(StrokeColor.White, 'rgba(255,255,255,1)', 'dark theme default stroke is white');
  assertEqual(CanvasThemeColor.Light, '#f9fafb', 'light canvas background constant');
  assertEqual(CanvasThemeColor.Dark, '#21242c', 'dark canvas background constant');
}

await testBackgroundColor();
await testExportWithBackground();
await testRawCanvasData();
await testBlobExport();
testPaletteContract();
summary();
