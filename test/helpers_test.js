'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const helpers = require('../helpers');

function withArgv(scriptName, fn) {
    const previous = process.argv[1];
    process.argv[1] = scriptName;
    try {
        return fn();
    } finally {
        process.argv[1] = previous;
    }
}

describe('helpers', function() {
    it('builds png and gif names from the script', function() {
        withArgv('/tmp/spiral-build.js', function() {
            assert.equal(helpers.takePngName(), 'spiral.png');
            assert.equal(helpers.takeGifName(), 'spiral.gif');
        });
    });

    it('rejects incomplete encoder and png arguments', function() {
        assert.throws(() => helpers.prepareEncoder(), /GIFEncoder/);
        assert.throws(() => helpers.saveAsPng(), /Clumsy/);
    });

    it('configures a gif encoder', async function() {
        const file = path.join(__dirname, 'encoder-out.gif');
        let output;

        function Encoder(width, height) {
            this.size = [width, height];
        }
        Encoder.prototype.createReadStream = function() {
            return {
                pipe(dest) {
                    output = dest;
                }
            };
        };
        Encoder.prototype.setRepeat = function(value) {
            this.repeat = value;
        };
        Encoder.prototype.setDelay = function(value) {
            this.delay = value;
        };
        Encoder.prototype.setQuality = function(value) {
            this.quality = value;
        };

        const encoder = helpers.prepareEncoder(Encoder, { width: 10, height: 20 }, file, -1, 40, 5);
        assert.deepEqual(encoder.size, [10, 20]);
        assert.equal(encoder.repeat, -1);
        assert.equal(encoder.delay, 40);
        assert.equal(encoder.quality, 5);
        await new Promise((resolve, reject) => {
            output.on('error', reject);
            output.end(resolve);
        });
        fs.rmSync(file, { force: true });
    });

    it('prefers createPNGStream and falls back to pngStream', async function() {
        const created = path.join(__dirname, 'created.png');
        const legacy = path.join(__dirname, 'legacy.png');

        function canvasWith(method) {
            const used = [];
            const canvas = {};
            canvas[method] = function() {
                used.push(method);
                return { pipe() {} };
            };
            return { canvas, used };
        }

        async function save(clumsy, file) {
            const out = helpers.saveAsPng(clumsy, file);
            await new Promise((resolve, reject) => {
                out.on('error', reject);
                out.end(resolve);
            });
            fs.rmSync(file, { force: true });
        }

        const modern = canvasWith('createPNGStream');
        modern.canvas.pngStream = function() {
            modern.used.push('pngStream');
            return { pipe() {} };
        };
        await save({ canvas: modern.canvas }, created);
        assert.deepEqual(modern.used, ['createPNGStream']);

        const old = canvasWith('pngStream');
        await save({ canvas: old.canvas }, legacy);
        assert.deepEqual(old.used, ['pngStream']);
    });

    it('resolves the png handle only after the stream finishes', async function() {
        const { Readable } = require('node:stream');
        const file = path.join(__dirname, 'finish.png');
        const chunks = [Buffer.from('hello '), Buffer.from('world')];

        const source = new Readable({
            read() {
                this.push(chunks.length ? chunks.shift() : null);
            }
        });
        let streamed = false;
        source.pipe = function(destination) {
            streamed = true;
            return Readable.prototype.pipe.call(this, destination);
        };

        const handle = helpers.saveAsPng(
            { canvas: { createPNGStream: () => source } },
            file
        );

        // Nothing is written until the handle can be awaited.
        assert.equal(handle instanceof Promise, false);
        const bytes = await handle;
        assert.equal(bytes, undefined);
        assert.ok(streamed);
        assert.equal(fs.readFileSync(file, 'utf8'), 'hello world');
        assert.equal(handle.promise instanceof Promise, true);
        fs.rmSync(file, { force: true });
    });

    it('rejects the png handle and releases the stream on error', async function() {
        const { Readable } = require('node:stream');
        const file = path.join(__dirname, 'error.png');
        const source = new Readable({
            read() {
                this.destroy(new Error('png boom'));
            }
        });

        const handle = helpers.saveAsPng(
            { canvas: { createPNGStream: () => source } },
            file
        );

        await assert.rejects(handle, /png boom/);
        fs.rmSync(file, { force: true });
    });

    it('waits for the encoder stream and writes frames in order', async function() {
        const { Readable } = require('node:stream');
        const file = path.join(__dirname, 'encoder-order.gif');
        const frames = [];
        const source = new Readable({
            read() {
                this.push(null);
            }
        });

        function Encoder(width, height) {
            this.size = [width, height];
            this.frames = frames;
        }
        Encoder.prototype.createReadStream = function() {
            return source;
        };
        Encoder.prototype.setRepeat = function(value) { this.repeat = value; };
        Encoder.prototype.setDelay = function(value) { this.delay = value; };
        Encoder.prototype.setQuality = function(value) { this.quality = value; };
        Encoder.prototype.addFrame = function(frame) {
            frames.push(frame);
        };

        const encoder = helpers.prepareEncoder(Encoder, { width: 4, height: 5 }, file, 2, 30, 7);
        assert.deepEqual(encoder.size, [4, 5]);
        assert.equal(encoder.repeat, 2);
        assert.equal(encoder.delay, 30);
        assert.equal(encoder.quality, 7);

        encoder.addFrame('frame-a');
        encoder.addFrame('frame-b');
        assert.deepEqual(encoder.frames, ['frame-a', 'frame-b']);

        await encoder;
        assert.ok(fs.existsSync(file));
        fs.rmSync(file, { force: true });
    });

    it('rejects the encoder handle when its stream fails', async function() {
        const { Readable } = require('node:stream');
        const file = path.join(__dirname, 'encoder-error.gif');
        const broken = new Readable({
            read() {
                this.destroy(new Error('gif boom'));
            }
        });

        function Encoder() {}
        Encoder.prototype.createReadStream = function() { return broken; };
        Encoder.prototype.setRepeat = function() {};
        Encoder.prototype.setDelay = function() {};
        Encoder.prototype.setQuality = function() {};

        const encoder = helpers.prepareEncoder(Encoder, { width: 4, height: 5 }, file);
        await assert.rejects(encoder, /gif boom/);
        fs.rmSync(file, { force: true });
    });

    it('rejects the png handle when the destination cannot be opened', async function() {
        const { Readable } = require('node:stream');
        const source = Readable.from([Buffer.from('x')]);

        // Passing a directory as the target makes the writable fail asynchronously.
        const handle = helpers.saveAsPng(
            { canvas: { createPNGStream: () => source } },
            __dirname
        );

        await assert.rejects(handle, (error) => error.code === 'EISDIR');
    });

    it('does not produce an unhandled rejection when nobody awaits the handle', async function() {
        const { Readable } = require('node:stream');
        const file = path.join(__dirname, 'ignored-error.png');
        const source = new Readable({
            read() {
                this.destroy(new Error('ignored boom'));
            }
        });

        let unhandled = 0;
        function onUnhandled() { unhandled += 1; }
        process.on('unhandledRejection', onUnhandled);
        try {
            helpers.saveAsPng({ canvas: { createPNGStream: () => source } }, file);
            await new Promise((resolve) => setTimeout(resolve, 100));
        } finally {
            process.removeListener('unhandledRejection', onUnhandled);
            fs.rmSync(file, { force: true });
        }
        assert.equal(unhandled, 0);
    });
});
