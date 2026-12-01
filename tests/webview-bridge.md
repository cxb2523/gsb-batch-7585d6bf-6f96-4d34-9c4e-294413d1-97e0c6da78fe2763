# WebView bridge

The help/shop/menu pages of DriveMad are HTML documents rendered in an iframe
layered over the game canvas. The native (WASM) side controls that iframe
through five global functions:

| Function | Purpose |
| --- | --- |
| `webViewOpen(path)` | Read `path` from the game filesystem and show it in the iframe |
| `webViewClose()` | Remove the iframe, drop pending work, give focus back to the game |
| `webViewExecuteJS(source)` | Evaluate `source` in the page |
| `webViewPostMessage(message)` | Send a message to the native side |
| `webViewError(type, message)` | Report `error\|type\|message` to the native side |

Names and message formats are unchanged; only the lifecycle behind them is new.

## Lifecycle

`js/webview-bridge.js` is the single implementation. It is loaded by
`index.html` before the game script and used directly by the browser tests.

```
closed --open()--> loading --DOMContentLoaded--> ready --close()--> closed
```

- **closed**: no iframe. `webViewExecuteJS` drops the script; messages from any
  old page are ignored.
- **loading**: the iframe has been written but has not reported
  `DOMContentLoaded`. Scripts are queued in call order.
- **ready**: scripts are posted immediately as `"eval:<source>"` messages.

Every teardown (`close()` or the automatic teardown at the start of a new
`open()`) increments a session counter and:

1. removes the `DOMContentLoaded` listener from the old frame,
2. removes the `message` listener from the parent window,
3. removes the iframe from the DOM,
4. clears the queued scripts.

The readiness handler captures the session it was created for, so a
`DOMContentLoaded` or deferred check left over from a previous open cannot mark
a newer view ready. Message forwarding checks `event.source` against the
current iframe window, so a stray message from a removed page is not forwarded.
A pending `set_game_focus(true)` from `close()` is cancelled if a new view opens
right away.

One important detail: `document.open()` drops listeners attached to the frame
window, so listeners are registered after `open()` and before `write()`.
Registering them before `open()` (the obvious-looking order) means
`DOMContentLoaded` never arrives and every script stays queued forever. This was
verified in Chrome; `tests/webview-bridge.html` guards against regressing it.

## Wiring

`index.html` loads the module and injects the game-specific pieces:

```html
<script src="js/webview-bridge.js"></script>
...
var webViewBridge = installWebViewBridge({
  document: document,
  window: window,
  readFile: function (path) { return readLocalFile(path); },
  sendToNative: function (m) {
    Module.ccall("app_webview_message", "v", ["string"], [m]);
  },
  setGameFocus: function () {
    Module.ccall("set_game_focus", "v", ["number"], [true]);
  },
});
```

`js/script.js` (the standalone copy, not loaded by `index.html`) installs the
same module, pulling it in synchronously when it is loaded on its own.

## Running the sample / tests

The test page has no build step and no dependencies. Serve the repository over
HTTP (recommended, so the page runs from the same origin as the module) or open
the file directly:

```sh
# from the repository root
python -m http.server 8000
# then visit:
#   http://localhost:8000/tests/webview-bridge.html
```

Open `tests/webview-bridge.html` in a browser. The test suite runs
automatically on load and prints `PASS`/`FAIL` per scenario plus a summary to
the **Automated results** box. The page also has buttons that drive the real
global functions against a visible iframe, with `open -> queued -> ready ->
close` states logged under **demo log**, so the behaviour can be stepped
through by hand.

To run it headlessly (no browser window) with Chrome:

```sh
chrome --headless=new --disable-gpu --virtual-time-budget=30000 \
  --dump-dom "file:///absolute/path/to/repo/tests/webview-bridge.html"
```

The result appears in the dumped DOM inside `<pre id="output">`. The page also
exposes `window.runWebViewTests()` (returns a promise of the results) and
`window.__webviewTestResults` for automation.

### Scenarios covered

1. The five global function names and the `error|unknown|…` format are intact.
2. Scripts injected before `DOMContentLoaded` queue, then run once in order.
3. Scripts injected after ready are delivered immediately, not queued.
4. Consecutive opens drop the previous queue, iframe and stale
   `DOMContentLoaded`.
5. `close()` removes the iframe, clears the queue, restores game focus, and
   drops late scripts and messages.
6. Opening right after closing cancels the pending focus restore.
7. Only messages from the current iframe are forwarded, verbatim.
8. Duplicate `DOMContentLoaded` never re-delivers or re-executes.
9. A failed open reports `error|unknown|…`, stays closed, drops later scripts.
10. `common.js` / `common.css` are still rewritten to `webapp/` paths.
11. A stale `DOMContentLoaded` cannot mark a newer view ready.
12. A stale deferred readiness check from a previous open is ignored (fake
    document, deterministic timing).
13. Rapid open/inject/close cycles end with exactly one iframe and no stale
    delivery.

### How the test page fakes the game

- A virtual filesystem is simulated by `readFile(path)`, which returns HTML for
  a document that records received messages in `window.__received` and
  executes `"eval:…"` messages in `window.__executed`.
- Native messages are captured in an array instead of going through
  `Module.ccall`; focus calls increment a counter.
- The script is delivered to the page exactly as the game delivers it:
  `contentWindow.postMessage("eval:" + source, "*")`.
