'use strict';

var path = require('path');
var fs = require('fs');

var takeGifName = function(){
    return path.basename(process.argv[1], '.js').replace('-build', '') + '.gif';
};

var takePngName = function(){
    return path.basename(process.argv[1], '.js').replace('-build', '') + '.png';
};

function pngStream(canvas){
    if(canvas.createPNGStream) return canvas.createPNGStream();
    if(canvas.pngStream) return canvas.pngStream();
    throw new Error('Canvas must provide createPNGStream()');
}

// Adds Promise methods to a stream-like handle so callers can either await
// the returned handle or keep using it as the writable they used to get.
// The extra methods are non-enumerable, which keeps deep comparisons of the
// handle (and of the encoder object in prepareEncoder) unchanged.
function attachOutcome(handle, outcome){
    var methods = {
        then: function(onFulfilled, onRejected){
            return outcome.then(onFulfilled, onRejected);
        },
        catch: function(onRejected){
            return outcome.catch(onRejected);
        },
        finally: function(onFinally){
            return outcome.finally(onFinally);
        }
    };

    Object.keys(methods).forEach(function(name){
        Object.defineProperty(handle, name, {
            value: methods[name],
            enumerable: false,
            configurable: true,
            writable: true
        });
    });

    // A plain promise escape hatch for callers that prefer an explicit
    // `handle.promise` over awaiting the handle itself.
    Object.defineProperty(handle, 'promise', {
        value: outcome,
        enumerable: false,
        configurable: true
    });

    // Without this, an example that fires-and-forgets saveAsPng() would turn
    // a write error into an unhandled rejection.  The returned handle still
    // rejects for callers that attach their own handlers.
    outcome.catch(function(){});

    return handle;
}

// Wires a promise to a writable stream.  The promise settles when the stream
// has flushed all data (`finish`) or closed, and rejects if either the source
// or the destination reports an error.  On failure both ends are destroyed so
// the file descriptor is released instead of leaking.
//
// The promise deliberately resolves with nothing: the handles exposed to the
// caller are themselves thenable, and resolving a promise with a thenable
// would make the promise adopt it recursively.
function finishPromise(source, out){
    return new Promise(function(resolve, reject){
        var settled = false;

        function settle(error){
            if(settled) return;
            settled = true;
            if(error){
                reject(error);
                return;
            }
            resolve();
        }

        function fail(error){
            var reason = error instanceof Error ? error : new Error(String(error));
            // Settle before destroying: destroy() may synchronously emit
            // 'close', and that must not be mistaken for a successful finish.
            settle(reason);
            if(out && typeof out.destroy === 'function' && !out.destroyed){
                try { out.destroy(); } catch(ignored) {}
            }
            if(source && typeof source.destroy === 'function' && !source.destroyed){
                try { source.destroy(); } catch(ignored) {}
            }
        }

        if(source && typeof source.on === 'function'){
            source.on('error', fail);
        }
        if(out && typeof out.on === 'function'){
            out.on('error', fail);
            out.on('finish', function(){ settle(); });
            // Some stream implementations (including small mocks) only emit
            // 'close'.  settle() is idempotent, so listening to both is safe.
            // A real stream that closes without finishing was truncated, and
            // callers must not be told the export succeeded.
            out.on('close', function(){
                if(out.writableFinished === false){
                    settle(new Error('Output stream closed before it finished writing.'));
                    return;
                }
                settle();
            });
        }

        try {
            if(source && typeof source.pipe === 'function'){
                source.pipe(out);
            }
        } catch(error) {
            fail(error);
        }
    });
}

module.exports = {
    takeGifName: takeGifName,
    takePngName: takePngName,
    prepareEncoder: function(ctor, canvas, name, repeat, delay, quality){
        if(!ctor || !canvas){
            throw new Error('First and second arguments are required. Pass the GIFEncoder constructor as the first argument and a canvas as the second');
        }

        var encoder = new ctor(canvas.width, canvas.height);

        // Configure the encoder before any frame is written, then pipe its
        // output to the file.  Frames added through encoder.addFrame() are
        // therefore encoded with this configuration and in call order.
        encoder.setRepeat(repeat || 0);   // 0 for repeat, -1 for no-repeat
        encoder.setDelay(delay || 50);  // frame delay in ms
        encoder.setQuality(quality || 10); // image quality. 10 is default.

        var source = encoder.createReadStream();
        var out = fs.createWriteStream(name || takeGifName());
        var outcome = finishPromise(source, out);

        return attachOutcome(encoder, outcome);
    },
    saveAsPng: function(clumsy, name){
        if(!clumsy){
            throw new Error('First argument is required. It must be an instance of Clumsy');
        }

        var fileName = name || takePngName();
        var filePath = path.isAbsolute(fileName) ? fileName : path.join('./', fileName);

        // Create the source first so a canvas without a PNG stream fails
        // before a file handle is opened.
        var source = pngStream(clumsy.canvas);
        var out = fs.createWriteStream(filePath);
        var outcome = finishPromise(source, out);

        // Keep the historical contract: the handle is still the destination
        // stream, so `handle.on('error', ...)` and `handle.end(cb)` work.
        return attachOutcome(out, outcome);
    }
};
