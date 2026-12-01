import { Theme } from '@/enums/Theme';
import PenModel from '@/models/pen.model';
import LineModel from '@/models/line.model';
import EllipseModel from '@/models/ellipse.model';
import ArrowModel from '@/models/arrow.model';
import PolygonModel from '@/models/polygon.model';
import BaseModel from '@/models/base.model';
import { StrokeColor } from '@/enums/Colors';
import TextModel from '@/models/text.model';
import { Shape } from '@/store/Store';

class ThemeService {
  /**
   * Recomputes the theme-aware color (black/white shades) for a single shape.
   *
   * Only black and white based colors follow the theme; every other color is
   * left untouched. The method is idempotent: applying the same theme twice
   * produces the same result, so it is safe to call on shapes that are shared
   * across the Store and the undo/redo stacks.
   */
  static changeShapesTheme(shape: Shape, theme: Theme) {
    switch (shape.constructor) {
      case PenModel:
      case LineModel:
      case EllipseModel:
      case ArrowModel:
      case PolygonModel:
        {
          const base = shape as BaseModel;
          // for changing the stroke color of the shapes based on the theme,
          // the stroke color should be either black or white or their shades
          const shade = base.strokeColor.split(',')[3].replace(')', '');
          const baseColor = base.strokeColor.substring(0, base.strokeColor.lastIndexOf(','));

          if (StrokeColor.Black.includes(baseColor) || StrokeColor.White.includes(baseColor)) {
            base.strokeColor =
              theme === Theme.Dark
                ? (StrokeColor.White.replace('1)', shade + ')') as StrokeColor)
                : (StrokeColor.Black.replace('1)', shade + ')') as StrokeColor);
          }
        }
        break;
      case TextModel:
        {
          const text = shape as TextModel;
          //changing theme for canvas converted text
          let shade = text.fontColor.split(',')[3];
          let baseColor = text.fontColor;
          if (shade === undefined) {
            //it means the color is rgb() not rgba()
            //convert it to rgba() by adding alpha value 1

            baseColor = baseColor.replace('rgb', 'rgba').replace(')', ',1)') as StrokeColor;

            shade = '1';
          } else {
            shade = shade.replace(')', '');
          }

          baseColor = baseColor
            .replaceAll(' ', '')
            .substring(0, baseColor.lastIndexOf(',') - 1) as StrokeColor;

          if (StrokeColor.Black.includes(baseColor) || StrokeColor.White.includes(baseColor)) {
            text.fontColor =
              theme === Theme.Dark
                ? (StrokeColor.White.replace('1)', shade + ')') as StrokeColor)
                : (StrokeColor.Black.replace('1)', shade + ')') as StrokeColor);
          }
        }
        break;
      default:
        break;
    }
  }

  /**
   * Runs the theme color rule exactly once per unique shape instance.
   *
   * The same shape object can be referenced from several places at once
   * (the Store, the `from` copy of one history event, the `to` copy of
   * another, ...). The shared `visited` set makes sure such an object is
   * recolored a single time instead of being flipped back and forth.
   */
  static applyThemeToShape(
    shape: Shape | null | undefined,
    theme: Theme,
    visited: WeakSet<object>
  ) {
    if (!shape || visited.has(shape)) {
      return;
    }
    visited.add(shape);
    this.changeShapesTheme(shape, theme);
  }

  /**
   * Applies the theme to every shape reachable from the application:
   * the Store shapes, every `from`/`to` copy stored in the undo and redo
   * stacks and the HTML text editing layer.
   *
   * A single visited set is shared across all of those locations so that one
   * physical object is never transformed more than once. Selection state is
   * never touched, therefore selected shapes stay selected.
   */
  static applyTheme(
    theme: Theme,
    parentDiv: HTMLElement,
    storeShapes: Shape[],
    historyShapes: Array<Shape | null | undefined>
  ) {
    const visited = new WeakSet<object>();

    //1. shapes currently rendered on the canvas
    storeShapes.forEach((shape) => this.applyThemeToShape(shape, theme, visited));

    //2. every from/to copy kept in the undo and redo stacks
    historyShapes.forEach((shape) => this.applyThemeToShape(shape, theme, visited));

    //3. live HTML text inputs (these are DOM nodes, not model instances)
    TextModel.changeHtmlTextTheme(parentDiv, theme);
  }
}

export default ThemeService;
