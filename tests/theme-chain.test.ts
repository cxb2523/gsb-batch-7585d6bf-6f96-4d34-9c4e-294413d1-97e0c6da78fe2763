import './setup-globals';
import Store from '@/store/Store';
import UndoRedoService, { UndoRedoEventType } from '@/services/undo.redo.service';
import ThemeService from '@/services/theme.service';
import LineModel from '@/models/line.model';
import TextModel from '@/models/text.model';
import PenModel from '@/models/pen.model';
import EllipseModel from '@/models/ellipse.model';
import { StrokeColor, FillColor } from '@/enums/Colors';
import { StrokeVariant } from '@/enums/StrokeVariant';
import { Theme } from '@/enums/Theme';
import { Tools } from '@/enums/Tools';
import { deepCopy } from '@/utils/Utils';
import { assert, assertEqual, createFakeParentDiv, summary } from './helpers';

const WHITE = StrokeColor.White; // rgba(255,255,255,1)
const BLACK = StrokeColor.Black; // rgba(45,51,59,1)

function setup() {
  Store.reset();
  UndoRedoService.reset();
}

// A line with a translucent black stroke so we can also verify the alpha
// (shade) is preserved when the base color flips between black and white.
const translucentBlack = BLACK.replace('1)', '0.5)') as StrokeColor;
const translucentWhite = WHITE.replace('1)', '0.5)') as StrokeColor;

/* ------------------------------------------------------------------ */
/* 1. Store + undo/redo stacks are recolored by a single theme switch */
/* ------------------------------------------------------------------ */
function testStoreAndHistoryStacks() {
  console.log('Store and history stacks follow the theme:');
  setup();

  const line = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);
  line.setIsSelected(true);
  Store.allShapes.push(line);

  // CREATE event: `to` is the very same object instance held by the Store.
  UndoRedoService.push({
    type: UndoRedoEventType.CREATE,
    index: 0,
    shape: { from: null, to: line },
  });

  // MOVE event with independent from/to copies. Note: pushing a second event
  // makes UndoRedoService decouple the previous event with a deep copy, so the
  // Store is the authoritative place to read the live shape's color from.
  const movedFrom = deepCopy(line);
  const movedTo = deepCopy(line);
  UndoRedoService.push({
    type: UndoRedoEventType.MOVE,
    index: 0,
    shape: { from: movedFrom, to: movedTo },
  });

  // Put one event into the redo stack through a real undo.
  UndoRedoService.undo(Tools.Select);
  assertEqual(UndoRedoService.getRedoStackSize(), 1, 'undo moves an event to the redo stack');

  const parentDiv = createFakeParentDiv(BLACK);
  Store.changeTheme(Theme.Dark, parentDiv);

  // The live shape held by the Store is recolored, alpha preserved.
  const storeLine = Store.allShapes[0] as LineModel;
  assertEqual(storeLine.strokeColor, WHITE, 'Store line is white in dark theme');

  // MOVE copies reachable from the undo stack are recolored too.
  const remainingUndo = UndoRedoService.getUndoStackSize();
  assert(remainingUndo >= 1, 'undo stack still holds events');
  assertEqual(movedFrom.strokeColor, WHITE, 'undo-stack from copy is white');
  assertEqual(movedTo.strokeColor, WHITE, 'undo-stack to copy is white');

  // Every shape reachable from either stack is white (black/white based only).
  const historyLines = UndoRedoService.getAllHistoryShapes().filter(
    (shape) => shape instanceof LineModel
  ) as LineModel[];
  assert(
    historyLines.every((shape) => shape.strokeColor === WHITE),
    'every history copy (undo + redo) is white in dark theme'
  );

  // HTML text editing layer follows the theme.
  assertEqual(
    (parentDiv as unknown as { input: HTMLElement }).input.style.color,
    WHITE,
    'HTML text input color is white in dark theme'
  );

  // Switching back restores black everywhere.
  const parentDiv2 = createFakeParentDiv(WHITE);
  Store.changeTheme(Theme.Light, parentDiv2);
  assertEqual(
    (Store.allShapes[0] as LineModel).strokeColor,
    BLACK,
    'Store line is black again in light theme'
  );
  assertEqual(movedFrom.strokeColor, BLACK, 'history from copy is black again');
  assertEqual(movedTo.strokeColor, BLACK, 'history to copy is black again');
  assert(
    UndoRedoService.getAllHistoryShapes().every(
      (shape) => !(shape instanceof LineModel) || (shape as LineModel).strokeColor === BLACK
    ),
    'all history line copies are black again'
  );
  assertEqual(
    (parentDiv2 as unknown as { input: HTMLElement }).input.style.color,
    BLACK,
    'HTML text input color is black again in light theme'
  );
}

/* ------------------------------------------------------------------ */
/* 2. Alpha shade is preserved through a theme flip                    */
/* ------------------------------------------------------------------ */
function testAlphaShadePreserved() {
  console.log('\nAlpha shade is preserved:');
  setup();

  const line = new LineModel(0, 0, 10, 10, translucentBlack, 3, StrokeVariant.Solid);
  Store.allShapes.push(line);
  const copy = deepCopy(line);
  UndoRedoService.push({
    type: UndoRedoEventType.UPDATE,
    index: 0,
    shape: { from: copy, to: deepCopy(line) },
  });

  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));
  assertEqual(line.strokeColor, translucentWhite, '0.5 alpha survives black -> white');
  assertEqual(copy.strokeColor, translucentWhite, 'history copy keeps 0.5 alpha');

  Store.changeTheme(Theme.Light, createFakeParentDiv(WHITE));
  assertEqual(line.strokeColor, translucentBlack, '0.5 alpha survives white -> black');
}

/* ------------------------------------------------------------------ */
/* 3. Non black/white colors never change with the theme              */
/* ------------------------------------------------------------------ */
function testColoredShapesUnaffected() {
  console.log('\nNon theme-aware colors are left untouched:');
  setup();

  const pen = new PenModel([{ x: 0, y: 0 }], StrokeColor.Red, 2, StrokeVariant.Solid);
  const ellipse = new EllipseModel(
    0,
    0,
    10,
    10,
    StrokeColor.Blue,
    2,
    StrokeVariant.Solid,
    FillColor.Green
  );
  Store.allShapes.push(pen, ellipse);
  UndoRedoService.push({
    type: UndoRedoEventType.CREATE,
    index: 0,
    shape: { from: null, to: pen },
  });
  UndoRedoService.push({
    type: UndoRedoEventType.CREATE,
    index: 1,
    shape: { from: null, to: ellipse },
  });

  Store.changeTheme(Theme.Dark, createFakeParentDiv(StrokeColor.Red));
  assertEqual(pen.strokeColor, StrokeColor.Red, 'red pen stays red in dark theme');
  assertEqual(ellipse.strokeColor, StrokeColor.Blue, 'blue ellipse stays blue');
  assertEqual(ellipse.fillColor, FillColor.Green, 'green fill stays green');

  // A red HTML text input must not be recolored either.
  const parent = createFakeParentDiv(StrokeColor.Red);
  Store.changeTheme(Theme.Dark, parent);
  assertEqual(
    (parent as unknown as { input: HTMLElement }).input.style.color,
    StrokeColor.Red,
    'red HTML text input stays red'
  );
}

/* ------------------------------------------------------------------ */
/* 4. Selection state survives a theme switch                         */
/* ------------------------------------------------------------------ */
function testSelectionPreserved() {
  console.log('\nSelection state survives theme switching:');
  setup();

  const selected = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);
  selected.setIsSelected(true);
  const unselected = new LineModel(20, 20, 30, 30, BLACK, 3, StrokeVariant.Solid);
  unselected.setIsSelected(false);
  Store.allShapes.push(selected, unselected);

  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));

  assertEqual(selected.isSelected, true, 'previously selected shape stays selected');
  assertEqual(unselected.isSelected, false, 'unselected shape stays unselected');
  assertEqual(
    Store.allShapes.find((shape) => shape.isSelected),
    selected,
    'the same shape instance remains the selected one'
  );
}

/* ------------------------------------------------------------------ */
/* 5. A shape referenced from both from and to is flipped only once   */
/* ------------------------------------------------------------------ */
function testSharedReferenceNotDoubleFlipped() {
  console.log('\nShared from/to references are recolored exactly once:');
  setup();

  const shared = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);
  Store.allShapes.push(shared);

  // Same object instance deliberately referenced from several locations:
  // live Store shape, a `from` copy, a `to` copy and a redo-stack event.
  UndoRedoService.push({
    type: UndoRedoEventType.UPDATE,
    index: 0,
    shape: { from: shared, to: shared },
  });
  UndoRedoService.undo(Tools.Select); // moves the event to the redo stack

  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));

  // If the object were transformed twice the color would be back to black.
  assertEqual(shared.strokeColor, WHITE, 'shared instance flipped exactly once (black -> white)');
  assert(
    UndoRedoService.getAllHistoryShapes().every(
      (shape) => !(shape instanceof LineModel) || (shape as LineModel).strokeColor === WHITE
    ),
    'all aliases of the shared instance report the themed color'
  );

  // Idempotency: applying the same theme again must not change anything.
  Store.changeTheme(Theme.Dark, createFakeParentDiv(WHITE));
  assertEqual(shared.strokeColor, WHITE, 're-applying the same theme is idempotent');
}

/* ------------------------------------------------------------------ */
/* 6. Undo after a theme switch restores themed colors only           */
/* ------------------------------------------------------------------ */
function testUndoAfterThemeSwitch() {
  console.log('\nUndo after a theme switch keeps the current theme:');
  setup();

  const line = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);
  line.setIsSelected(true);
  Store.allShapes.push(line);

  // Simulate a property UPDATE (e.g. stroke width) with a black from-copy.
  const fromCopy = deepCopy(line);
  line.strokeWidth = 8;
  const toCopy = deepCopy(line);
  UndoRedoService.push({
    type: UndoRedoEventType.UPDATE,
    index: 0,
    shape: { from: fromCopy, to: toCopy },
  });

  // Switch theme: every stored copy must become white.
  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));
  assertEqual(fromCopy.strokeColor, WHITE, 'from-copy is white before undo');
  assertEqual(toCopy.strokeColor, WHITE, 'to-copy is white before undo');

  // Undo restores the from-copy into the Store.
  UndoRedoService.undo(Tools.Select);
  const restored = Store.allShapes[0] as LineModel;
  assertEqual(restored, fromCopy, 'undo restores the historical from-copy');
  assertEqual(restored.strokeColor, WHITE, 'undone shape keeps the dark theme color (white)');
  assertEqual(restored.strokeWidth, 3, 'undone shape restores the old width');

  // Redo brings the to-copy back, still themed.
  UndoRedoService.redo(Tools.Select);
  const redone = Store.allShapes[0] as LineModel;
  assertEqual(redone, toCopy, 'redo restores the historical to-copy');
  assertEqual(redone.strokeColor, WHITE, 'redone shape keeps the dark theme color (white)');
  assertEqual(redone.strokeWidth, 8, 'redone shape restores the new width');
}

/* ------------------------------------------------------------------ */
/* 7. Full round trip: create -> theme switch -> undo -> redo         */
/* ------------------------------------------------------------------ */
function testCreateUndoRedoRoundTrip() {
  console.log('\nCreate/undo/redo round trip across a theme switch:');
  setup();

  const line = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);
  Store.allShapes.push(line);
  UndoRedoService.push({
    type: UndoRedoEventType.CREATE,
    index: 0,
    shape: { from: null, to: line },
  });

  // Undo the creation first, then switch theme while the shape only lives in
  // the redo stack.
  UndoRedoService.undo(Tools.Select);
  assertEqual(Store.allShapes.length, 0, 'creation undone: shape removed from Store');

  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));
  assertEqual(line.strokeColor, WHITE, 'redo-stack-only shape is recolored to white');

  UndoRedoService.redo(Tools.Select);
  assertEqual(Store.allShapes.length, 1, 'redo re-creates the shape');
  assertEqual(
    (Store.allShapes[0] as LineModel).strokeColor,
    WHITE,
    'redone created shape appears with the dark theme color'
  );

  // Switch back to light and undo again: no old-theme color may come back.
  Store.changeTheme(Theme.Light, createFakeParentDiv(WHITE));
  UndoRedoService.undo(Tools.Select);
  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));
  UndoRedoService.redo(Tools.Select);
  assertEqual(
    (Store.allShapes[0] as LineModel).strokeColor,
    WHITE,
    'no stale light-theme color returns after another redo'
  );
}

/* ------------------------------------------------------------------ */
/* 8. Text shapes (model + history) follow the theme                  */
/* ------------------------------------------------------------------ */
function testTextShapeTheme() {
  console.log('\nText model colors follow the theme through history:');
  setup();

  const text = new TextModel(5, 5, 'hello', 30, BLACK, 'Arial', 0);
  Store.allShapes.push(text);
  const fromCopy = deepCopy(text);
  UndoRedoService.push({
    type: UndoRedoEventType.UPDATE,
    index: 0,
    shape: { from: fromCopy, to: deepCopy(text) },
  });

  Store.changeTheme(Theme.Dark, createFakeParentDiv(BLACK));
  assertEqual(text.fontColor, WHITE, 'stored text is white in dark theme');
  assertEqual(fromCopy.fontColor, WHITE, 'historical text copy is white in dark theme');

  UndoRedoService.undo(Tools.Select);
  assertEqual(
    (Store.allShapes[0] as TextModel).fontColor,
    WHITE,
    'undone text keeps dark theme color'
  );
  UndoRedoService.redo(Tools.Select);
  assertEqual(
    (Store.allShapes[0] as TextModel).fontColor,
    WHITE,
    'redone text keeps dark theme color'
  );
}

/* ------------------------------------------------------------------ */
/* 9. ThemeService.applyThemeToShape visited-set contract             */
/* ------------------------------------------------------------------ */
function testVisitedSetContract() {
  console.log('\nVisited set guards against double transformation:');
  const visited = new WeakSet<object>();
  const line = new LineModel(0, 0, 10, 10, BLACK, 3, StrokeVariant.Solid);

  ThemeService.applyThemeToShape(line, Theme.Dark, visited);
  assertEqual(line.strokeColor, WHITE, 'first application flips to white');

  // A second application through the same visited set must be a no-op even
  // though the current color is already white.
  ThemeService.applyThemeToShape(line, Theme.Light, visited);
  assertEqual(
    line.strokeColor,
    WHITE,
    'already-visited instance is not transformed again by a later pass'
  );

  // Null/undefined inputs are safe.
  ThemeService.applyThemeToShape(null, Theme.Dark, visited);
  ThemeService.applyThemeToShape(undefined, Theme.Dark, visited);
  assert(true, 'null/undefined history entries are handled');
}

/* ------------------------------------------------------------------ */
/* 10. HTML text editing layer (incl. browser-normalized rgb() colors) */
/* ------------------------------------------------------------------ */
function testHtmlTextLayer() {
  console.log('\nHTML text editing layer follows the theme:');
  setup();

  // Browsers normalize an rgba(...,1) assigned to style.color into rgb(...).
  // The theming code must still recognize it as a black/white based color.
  const rgbBlack = 'rgb(45, 51, 59)';
  const parent = createFakeParentDiv(rgbBlack);

  TextModel.changeHtmlTextTheme(parent, Theme.Dark);
  assertEqual(
    (parent as unknown as { input: HTMLElement }).input.style.color,
    WHITE,
    'browser-normalized rgb() black input becomes white in dark theme'
  );

  TextModel.changeHtmlTextTheme(parent, Theme.Light);
  assertEqual(
    (parent as unknown as { input: HTMLElement }).input.style.color,
    BLACK,
    'white input becomes black again in light theme'
  );

  // A non black/white input is left alone.
  const coloredParent = createFakeParentDiv('rgb(255, 31, 31)');
  TextModel.changeHtmlTextTheme(coloredParent, Theme.Dark);
  assertEqual(
    (coloredParent as unknown as { input: HTMLElement }).input.style.color,
    'rgb(255, 31, 31)',
    'colored HTML input is not recolored'
  );
}

// Run everything.
testStoreAndHistoryStacks();
testAlphaShadePreserved();
testColoredShapesUnaffected();
testSelectionPreserved();
testSharedReferenceNotDoubleFlipped();
testUndoAfterThemeSwitch();
testCreateUndoRedoRoundTrip();
testTextShapeTheme();
testVisitedSetContract();
testHtmlTextLayer();
summary();
