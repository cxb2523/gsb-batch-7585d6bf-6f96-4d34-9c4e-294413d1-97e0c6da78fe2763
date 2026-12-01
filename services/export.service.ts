import { CanvasThemeColor, Theme } from '@/enums/Theme';

/**
 * Centralizes canvas export logic so that an exported image always reflects
 * the active theme:
 *   - the shapes are already drawn on the source canvas with theme-aware
 *     colors (see ThemeService),
 *   - when a background is requested it is composited from the same theme
 *     color used for the live canvas.
 */
class ExportService {
  static getCanvasBackgroundColor(theme: Theme) {
    return theme === Theme.Dark ? CanvasThemeColor.Dark : CanvasThemeColor.Light;
  }

  /**
   * Returns the raw canvas data URL (transparent background). The shape
   * colors already match the current theme because the canvas is redrawn
   * from the themed Store on every animation frame.
   */
  static getCanvasData(canvas: HTMLCanvasElement | null | undefined) {
    return canvas?.toDataURL();
  }

  /**
   * Composites the source canvas over the themed background color and returns
   * a PNG data URL. Falls back to the raw canvas data when the image cannot be
   * decoded or no 2D context is available.
   */
  static exportWithBackground(
    canvasData: string | undefined,
    theme: Theme
  ): Promise<string | undefined> {
    if (!canvasData) {
      return Promise.resolve(undefined);
    }

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(canvasData);
          return;
        }

        ctx.fillStyle = this.getCanvasBackgroundColor(theme);
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);

        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => resolve(canvasData);
      img.src = canvasData;
    });
  }

  /**
   * Composites the source canvas over the themed background and resolves with
   * a PNG Blob (used for clipboard copy).
   */
  static exportBlobWithBackground(
    canvasData: string | undefined,
    theme: Theme
  ): Promise<Blob | null> {
    if (!canvasData) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }

        ctx.fillStyle = this.getCanvasBackgroundColor(theme);
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);

        canvas.toBlob((blob) => resolve(blob));
      };
      img.onerror = () => resolve(null);
      img.src = canvasData;
    });
  }
}

export default ExportService;
