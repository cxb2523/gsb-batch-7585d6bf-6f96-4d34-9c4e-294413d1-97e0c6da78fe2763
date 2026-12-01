/**
 * Web view bridge lifecycle.
 *
 * The game renders its help/shop/menu pages in an iframe that is layered over
 * the canvas. The native side drives it through five global functions:
 *
 *   webViewOpen(path)        open a page from the game's virtual filesystem
 *   webViewClose()           tear the page down and give focus back to the game
 *   webViewExecuteJS(source) evaluate a script inside the page
 *   webViewPostMessage(msg)  send a message to the native side
 *   webViewError(type, msg)  report a bridge error to the native side
 *
 * This module owns a single, explicit lifecycle so repeated opens/closes cannot
 * leak listeners, double-execute queued scripts, or deliver anything to a page
 * that has already been removed:
 *
 *   closed  -> no iframe; scripts and messages are dropped
 *   loading -> iframe written, waiting for DOMContentLoaded; scripts queue
 *   ready   -> DOMContentLoaded fired; scripts are posted immediately
 *
 * Each teardown bumps a session counter. The DOMContentLoaded handler and the
 * message listener capture the session (or the iframe window) they belong to,
 * so a late callback from an old document becomes a no-op instead of touching
 * the current page.
 */
(function (global) {
  "use strict";

  var STATE_CLOSED = "closed";
  var STATE_LOADING = "loading";
  var STATE_READY = "ready";

  function createWebViewBridge(options) {
    options = options || {};

    var doc = options.document || global.document;
    var win = options.window || global;
    var readFile =
      options.readFile ||
      function () {
        throw new Error("readFile is not configured");
      };
    var sendToNative = options.sendToNative || function () {};
    var setGameFocus = options.setGameFocus || function () {};
    var schedule =
      options.setTimeout ||
      function (fn, delay) {
        return global.setTimeout(fn, delay);
      };
    var cancel =
      options.clearTimeout ||
      function (id) {
        global.clearTimeout(id);
      };
    var containerId = options.containerId || "webview_content";
    var focusDelay = options.focusDelay == null ? 100 : options.focusDelay;

    var state = STATE_CLOSED;
    var session = 0;
    var iframe = null;
    var queuedScripts = [];
    var domLoaded = false;
    var readyTarget = null;
    var readyHandler = null;
    var messageHandler = null;
    var focusTimer = null;

    function postMessage(message) {
      sendToNative(message);
    }

    function error(type, message) {
      postMessage("error|" + type + "|" + message);
    }

    function clearFocusTimer() {
      if (focusTimer != null) {
        cancel(focusTimer);
        focusTimer = null;
      }
    }

    /**
     * The only teardown path. Invalidates in-flight readiness callbacks,
     * detaches the message listener, removes the iframe and drops queued work.
     * Safe to call when already closed.
     */
    function teardown() {
      session++;

      if (readyTarget && readyHandler) {
        try {
          readyTarget.removeEventListener("DOMContentLoaded", readyHandler);
        } catch (ignored) {}
      }
      readyTarget = null;
      readyHandler = null;

      if (messageHandler) {
        try {
          win.removeEventListener("message", messageHandler);
        } catch (ignored) {}
        messageHandler = null;
      }

      if (iframe && iframe.parentNode) {
        try {
          iframe.parentNode.removeChild(iframe);
        } catch (ignored) {}
      }
      iframe = null;

      queuedScripts = [];
      domLoaded = false;
      state = STATE_CLOSED;
    }

    function flushQueue() {
      if (state !== STATE_READY || !iframe) {
        return;
      }
      var target = iframe.contentWindow;
      if (!target) {
        return;
      }
      // Snapshot and clear before posting: a script queued by a re-entrant call
      // stays queued for the next delivery instead of being posted twice.
      var pending = queuedScripts;
      queuedScripts = [];
      for (var i = 0; i < pending.length; i++) {
        try {
          target.postMessage("eval:" + pending[i], "*");
        } catch (err) {
          error("unknown", err);
        }
      }
    }

    function handleReady(forSession) {
      if (forSession !== session || state !== STATE_LOADING) {
        return;
      }
      if (domLoaded) {
        return;
      }
      domLoaded = true;
      state = STATE_READY;
      flushQueue();
    }

    function forwardMessage(event) {
      if (state === STATE_CLOSED || !iframe) {
        return;
      }
      // Ignore messages from a stale iframe or any other window.
      if (event.source && event.source !== iframe.contentWindow) {
        return;
      }
      postMessage(event.data);
    }

    function open(path) {
      var content = null;
      try {
        // Start from a clean state: a previous view may still be loading, may
        // have queued scripts, or may still have listeners attached.
        teardown();
        // A close() moments ago may still have a pending focus restore;
        // opening a new view must not hand focus back to the game.
        clearFocusTimer();

        content = doc.getElementById(containerId);
        if (!content) {
          throw new Error("webview container #" + containerId + " not found");
        }

        var bytes = readFile(path);
        var html = new TextDecoder("utf-8").decode(bytes);
        html = html.replace("common.js", "webapp/view_common.js");
        html = html.replace("common.css", "webapp/view_common.css");

        state = STATE_LOADING;
        domLoaded = false;
        queuedScripts = [];

        var frame = doc.createElement("iframe");
        frame.classList.add("webview");
        frame.allowtransparency = true;
        iframe = frame;

        var forSession = session;
        var onReady = function () {
          handleReady(forSession);
        };

        content.style.display = "block";
        content.appendChild(frame);

        var frameWindow = frame.contentWindow;
        if (!frameWindow) {
          throw new Error("webview iframe has no contentWindow");
        }

        // document.open() resets the frame document and drops listeners that
        // were attached to the previous document, so open first and register
        // the readiness listener afterwards, before writing the content.
        frameWindow.document.open();

        readyTarget = frameWindow;
        readyHandler = onReady;
        messageHandler = forwardMessage;
        win.addEventListener("message", messageHandler);
        frameWindow.addEventListener("DOMContentLoaded", onReady);

        frameWindow.document.write(html);
        frameWindow.document.close();

        // Fallback for engines where DOMContentLoaded was already dispatched
        // by the time write()/close() returned. handleReady is idempotent, so
        // if the event does fire it still wins and flushes the queue exactly
        // once.
        if (
          forSession === session &&
          state === STATE_LOADING &&
          frameWindow.document.readyState !== "loading"
        ) {
          schedule(function () {
            handleReady(forSession);
          }, 0);
        }
      } catch (err) {
        teardown();
        try {
          if (content) {
            content.style.display = "none";
          }
        } catch (ignored) {}
        error("unknown", err);
      }
    }

    function close() {
      try {
        var content = doc.getElementById(containerId);
        teardown();
        if (content) {
          content.style.display = "none";
        }
        clearFocusTimer();
        focusTimer = schedule(function () {
          focusTimer = null;
          try {
            setGameFocus();
          } catch (err) {
            error("unknown", err);
          }
        }, focusDelay);
      } catch (err) {
        error("unknown", err);
      }
    }

    function executeJS(jsString) {
      try {
        if (state === STATE_CLOSED || !iframe) {
          // Late script after close: never deliver it to a stale page.
          return;
        }
        if (state === STATE_LOADING || !domLoaded) {
          queuedScripts.push(jsString);
          return;
        }
        iframe.contentWindow.postMessage("eval:" + jsString, "*");
      } catch (err) {
        error("unknown", err);
      }
    }

    return {
      open: open,
      close: close,
      executeJS: executeJS,
      postMessage: postMessage,
      error: error,
      // Read-only introspection, mainly for tests and debugging.
      getState: function () {
        return state;
      },
      getIframe: function () {
        return iframe;
      },
      getSession: function () {
        return session;
      },
      getQueuedScripts: function () {
        return queuedScripts.slice();
      },
    };
  }

  /**
   * Creates the bridge and publishes the five expected global functions.
   * Returns the bridge instance so callers can also use it directly.
   */
  function installWebViewBridge(options) {
    var bridge = createWebViewBridge(options);
    global.webViewOpen = bridge.open;
    global.webViewClose = bridge.close;
    global.webViewExecuteJS = bridge.executeJS;
    global.webViewPostMessage = bridge.postMessage;
    global.webViewError = bridge.error;
    return bridge;
  }

  global.createWebViewBridge = createWebViewBridge;
  global.installWebViewBridge = installWebViewBridge;

  // A page may queue its options before this file has loaded (see js/script.js);
  // install as soon as the module is available so the webView* globals exist.
  if (global.__webViewBridgePendingOptions) {
    var pendingOptions = global.__webViewBridgePendingOptions;
    delete global.__webViewBridgePendingOptions;
    global.webViewBridge = installWebViewBridge(pendingOptions);
  }
})(typeof window !== "undefined" ? window : this);
