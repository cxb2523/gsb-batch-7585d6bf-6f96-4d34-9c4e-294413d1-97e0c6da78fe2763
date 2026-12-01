import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Compressor, loadImageAsBlob, utilities, TEST_IMAGE, TEST_IMAGE_PNG } from '../helpers.js';

const { resetCanvasReliableCache } = utilities;

describe('abort', () => {
  it('should abort the compressing process before read', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      const compressor = new Compressor(image, {
        retainExif: true,
        success() {
          expect.fail('Should not succeed');
        },
        error(err) {
          expect(err.message).toBe('Aborted to read the image with FileReader.');
          resolve();
        },
      });

      compressor.abort();
    });
  });

  it('should abort the compressing process before load', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      const compressor = new Compressor(image, {
        success() {
          expect.fail('Should not succeed');
        },
        error(err) {
          expect(err.message).toBe('Aborted to load the image.');
          resolve();
        },
      });

      compressor.abort();
    });
  });

  it('should abort the compressing process before draw', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      new Compressor(image, {
        beforeDraw() {
          this.abort();
        },
        drew() {
          expect.fail('Should not call drew');
        },
        error(err) {
          expect(err.message).toBe('The compression process has been aborted.');
          resolve();
        },
      });
    });
  });

  it('should abort the compressing process after drew', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      new Compressor(image, {
        drew() {
          this.abort();
        },
        success() {
          expect.fail('Should not succeed');
        },
        error(err) {
          expect(err.message).toBe('The compression process has been aborted.');
          resolve();
        },
      });
    });
  });

  it('should abort the compressing process before output', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      new Compressor(image, {
        drew() {
          setTimeout(() => {
            this.abort();
          }, 0);
        },
        success() {
          expect.fail('Should not succeed');
        },
        error(err) {
          expect(err.message).toBe('The compression process has been aborted.');
          resolve();
        },
      });
    });
  });

  it('should only be aborted once', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      let count = 0;
      const compressor = new Compressor(image, {
        error() {
          count += 1;
          compressor.abort();
        },
      });

      compressor.abort();
      setTimeout(() => {
        expect(count).toBe(1);
        resolve();
      }, 500);
    });
  });

  it('should revoke blob URL when aborted before load', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      const compressor = new Compressor(image, {
        error() {
          expect(compressor.url).toBeNull();
          resolve();
        },
      });

      expect(compressor.url).toBeTypeOf('string');
      expect(compressor.url.startsWith('blob:')).toBe(true);
      compressor.abort();
    });
  });

  it('should revoke blob URL when aborted during draw', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      let urlBeforeAbort;

      new Compressor(image, {
        beforeDraw() {
          urlBeforeAbort = this.url;
          this.abort();
        },
        error() {
          expect(urlBeforeAbort).toBeTypeOf('string');
          expect(this.url).toBeNull();
          resolve();
        },
      });
    });
  });

  it('should revoke blob URL on successful completion', async () => {
    const image = await loadImageAsBlob(TEST_IMAGE);

    return new Promise((resolve) => {
      new Compressor(image, {
        success() {
          expect(this.url).toBeNull();
          resolve();
        },
      });
    });
  });

  describe('cancellation as terminal state', () => {
    it('should report a single error when the FileReader has already finished', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);

      return new Promise((resolve, reject) => {
        let errorCount = 0;
        const compressor = new Compressor(image, {
          retainExif: true,
          success() {
            expect.fail('Should not succeed');
          },
          error(err) {
            errorCount += 1;
            expect(err.message).toBe('Aborted to read the image with FileReader.');
          },
        });

        expect(compressor.reader).toBeTruthy();

        // A `FileReader` that already reached `DONE` ignores `abort()` and
        // emits no event; cancellation must still be reported exactly once
        compressor.reader.abort = () => {};
        compressor.abort();
        compressor.abort();

        setTimeout(() => {
          try {
            expect(errorCount).toBe(1);
            resolve();
          } catch (err) {
            reject(err);
          }
        }, 300);
      });
    });

    it('should not succeed when aborted during the Exif write-back', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);

      return new Promise((resolve, reject) => {
        let errorCount = 0;
        let resolveRead;

        new Compressor(image, {
          retainExif: true,
          drew(context, canvas) {
            const blob = new Blob([Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9])], { type: 'image/jpeg' });

            // Hold the read of the encoded image open so the cancellation
            // lands in the middle of the Exif write-back
            blob.arrayBuffer = () => new Promise((resolveArrayBuffer) => {
              resolveRead = resolveArrayBuffer;
            });

            canvas.toBlob = (callback) => {
              callback(blob);
            };

            setTimeout(() => this.abort(), 0);
          },
          success() {
            expect.fail('Should not succeed');
          },
          error(err) {
            errorCount += 1;
            expect(err.message).toBe('The compression process has been aborted.');

            // Let the pending read finish after the cancellation
            resolveRead(new ArrayBuffer(8));
            setTimeout(() => {
              try {
                expect(errorCount).toBe(1);
                resolve();
              } catch (failure) {
                reject(failure);
              }
            }, 100);
          },
        });
      });
    });

    it('should not succeed when aborted during the strict fallback EXIF stripping', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);

      return new Promise((resolve, reject) => {
        let errorCount = 0;
        let compressor;

        // Hold the read of the original file open so the cancellation lands
        // in the middle of the strict fallback's EXIF stripping
        image.arrayBuffer = () => new Promise((resolveArrayBuffer) => {
          setTimeout(() => {
            compressor.abort();
            resolveArrayBuffer(new ArrayBuffer(8));
          }, 0);
        });

        compressor = new Compressor(image, {
          drew(context, canvas) {
            // Force a result larger than the original so `strict` falls back
            // to the original file and starts the asynchronous EXIF strip
            canvas.toBlob = (callback) => {
              callback(new Blob([new Uint8Array(image.size + 1)], { type: 'image/jpeg' }));
            };
          },
          success() {
            expect.fail('Should not succeed');
          },
          error(err) {
            errorCount += 1;
            expect(err.message).toBe('The compression process has been aborted.');
            setTimeout(() => {
              try {
                expect(errorCount).toBe(1);
                resolve();
              } catch (failure) {
                reject(failure);
              }
            }, 100);
          },
        });
      });
    });

    it('should not report an error when aborted after completion', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);

      return new Promise((resolve, reject) => {
        let errorCount = 0;
        const compressor = new Compressor(image, {
          success() {
            setTimeout(() => {
              compressor.abort();
              setTimeout(() => {
                try {
                  expect(errorCount).toBe(0);
                  expect(compressor.url).toBeNull();
                  resolve();
                } catch (err) {
                  reject(err);
                }
              }, 100);
            }, 0);
          },
          error() {
            errorCount += 1;
          },
        });
      });
    });

    it('should treat `abort()` called from the `success` callback as a no-op', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);

      return new Promise((resolve, reject) => {
        let errorCount = 0;

        new Compressor(image, {
          success() {
            this.abort();
            setTimeout(() => {
              try {
                expect(errorCount).toBe(0);
                resolve();
              } catch (err) {
                reject(err);
              }
            }, 100);
          },
          error() {
            errorCount += 1;
          },
        });
      });
    });

    describe('canvas unreliable', () => {
      let originalGetImageData;

      beforeEach(() => {
        originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        resetCanvasReliableCache();

        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
          const imageData = originalGetImageData.apply(this, args);

          imageData.data[0] = 255;
          return imageData;
        };
      });

      afterEach(() => {
        CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
        resetCanvasReliableCache();
      });

      it('should not succeed when aborted while reading the JPEG for EXIF stripping', async () => {
        const image = await loadImageAsBlob(TEST_IMAGE);

        return new Promise((resolve) => {
          let errorCount = 0;
          const compressor = new Compressor(image, {
            success() {
              expect.fail('Should not succeed');
            },
            error(err) {
              errorCount += 1;
              expect(err.message).toBe('Aborted to read the image with FileReader.');
              setTimeout(() => {
                expect(errorCount).toBe(1);
                resolve();
              }, 100);
            },
          });

          compressor.abort();
        });
      });

      it('should not succeed when aborted before returning the non-JPEG original', async () => {
        const image = await loadImageAsBlob(TEST_IMAGE_PNG);

        return new Promise((resolve) => {
          const compressor = new Compressor(image, {
            success() {
              expect.fail('Should not succeed');
            },
            error(err) {
              expect(err.message).toBe('The compression process has been aborted.');
              setTimeout(resolve, 100);
            },
          });

          compressor.abort();
        });
      });
    });
  });

  describe('object URL lifecycle', () => {
    it('should revoke the object URL exactly once on cancellation', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);
      const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

      return new Promise((resolve, reject) => {
        const compressor = new Compressor(image, {
          error() {
            const url = createdUrl;

            setTimeout(() => {
              try {
                expect(revokeSpy.mock.calls.filter(([value]) => value === url)).toHaveLength(1);
                expect(compressor.url).toBeNull();
                resolve();
              } catch (err) {
                reject(err);
              }
            }, 100);
          },
        });
        const createdUrl = compressor.url;

        expect(createdUrl).toMatch(/^blob:/);
        compressor.abort();
      }).finally(() => revokeSpy.mockRestore());
    });

    it('should revoke the object URL exactly once on success', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);
      const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

      return new Promise((resolve, reject) => {
        const compressor = new Compressor(image, {
          success() {
            const url = createdUrl;

            setTimeout(() => {
              try {
                expect(revokeSpy.mock.calls.filter(([value]) => value === url)).toHaveLength(1);
                expect(compressor.url).toBeNull();
                resolve();
              } catch (err) {
                reject(err);
              }
            }, 100);
          },
        });
        const createdUrl = compressor.url;

        expect(createdUrl).toMatch(/^blob:/);
      }).finally(() => revokeSpy.mockRestore());
    });

    it('should revoke the object URL exactly once on success with `retainExif`', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);
      const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

      return new Promise((resolve, reject) => {
        let createdUrl;

        new Compressor(image, {
          retainExif: true,
          success() {
            setTimeout(() => {
              try {
                expect(createdUrl).toMatch(/^blob:/);
                expect(revokeSpy.mock.calls.filter(([value]) => value === createdUrl)).toHaveLength(1);
                expect(this.url).toBeNull();
                resolve();
              } catch (err) {
                reject(err);
              }
            }, 100);
          },
          beforeDraw() {
            createdUrl = this.url;
          },
        });
      }).finally(() => revokeSpy.mockRestore());
    });

    it('should revoke the object URL exactly once on failure and not again on late failures', async () => {
      const image = await loadImageAsBlob(TEST_IMAGE);
      const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

      return new Promise((resolve, reject) => {
        const compressor = new Compressor(image, {
          error(err) {
            const url = createdUrl;

            setTimeout(() => {
              try {
                expect(err.message).toBe('Failed to load the image.');
                expect(revokeSpy.mock.calls.filter(([value]) => value === url)).toHaveLength(1);
                expect(compressor.url).toBeNull();
                resolve();
              } catch (failure) {
                reject(failure);
              }
            }, 100);
          },
        });
        const createdUrl = compressor.url;

        expect(createdUrl).toMatch(/^blob:/);

        // Simulate a second late failure after the instance has settled
        compressor.image.onload = null;
        compressor.image.onerror();
        compressor.fail(new Error('Late failure'));
      }).finally(() => revokeSpy.mockRestore());
    });
  });
});
