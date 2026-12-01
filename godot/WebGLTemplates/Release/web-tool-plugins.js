var WebToolPlugins = {
    _pauseState: false,
    _timeScale: 1,
    _infoPanelVisible: false,
    _releasedRunCommand: null,

    _SetStringVariable: function(variableName, variableValue) {
        window[variableName] = variableValue;
        _refreshInfoPanelHeader();
    },

    _SetInfoPanelVisible: function(visible) {
        WebToolPlugins._infoPanelVisible = Boolean(visible);
        // The Develop template ships debug-console.js which owns the panel;
        // the Release template uses the fallback panel below.
        if(typeof setInfoPanelVisible !== 'undefined') {
            setInfoPanelVisible(visible);
        } else {
            _applyInfoPanelVisibility();
        }
        if(visible) {
            // Show the initial state right away instead of waiting for the
            // first pause / time scale command.
            _renderPauseState();
            _renderTimeScale();
        }
    },

    // Called by WebCommands when the page is hidden right before the callback
    // is detached from the console entry point.
    _ReleaseRunCommand: function() {
        if(window.godotFunctions && typeof window.godotFunctions.runCommand === 'function') {
            WebToolPlugins._releasedRunCommand = window.godotFunctions.runCommand;
            delete window.godotFunctions.runCommand;
        }
    },

    // ... and restored when the page is visible again.
    _RestoreRunCommand: function() {
        if(WebToolPlugins._releasedRunCommand) {
            window.godotFunctions = window.godotFunctions || {};
            window.godotFunctions.runCommand = WebToolPlugins._releasedRunCommand;
            WebToolPlugins._releasedRunCommand = null;
        }
    },

    // Release template fallback: exposes the same `godotFunctions.runCommand`
    // entry point that the Develop template's `externalator` creates, plus a
    // global `runCommand(...)` alias for the browser console.
    // A Callable cannot be assigned through JavaScriptObject.set(), which is
    // why the callback is handed over as a real JS function here.
    _InstallRunCommand: function(callback) {
        window.godotFunctions = window.godotFunctions || {};
        window.godotFunctions.runCommand = callback;

        if(typeof window.runCommand !== 'function') {
            window.runCommand = function() {
                if(typeof window.godotFunctions.runCommand !== 'function') {
                    console.error('Godot command bridge is not available.');
                    return undefined;
                }
                return window.godotFunctions.runCommand.apply(null, arguments);
            };
            window.__godotCommandGlobalAlias = true;
        }
    },

    // Releases and re-attaches the console entry point around page visibility
    // changes. Guarded so repeated calls never stack event listeners.
    _InstallCommandBridgeLifecycle: function() {
        if(window.__godotCommandBridgeLifecycleInstalled) {
            return;
        }
        window.__godotCommandBridgeLifecycleInstalled = true;

        window.__godotCommandBridgeVisibilityHandler = function() {
            if(document.visibilityState === 'hidden') {
                WebToolPlugins._ReleaseRunCommand();
            } else {
                WebToolPlugins._RestoreRunCommand();
            }
        };
        document.addEventListener('visibilitychange', window.__godotCommandBridgeVisibilityHandler);

        window.__godotCommandBridgePageHideHandler = function() {
            WebToolPlugins._ReleaseRunCommand();
        };
        window.addEventListener('pagehide', window.__godotCommandBridgePageHideHandler);
    },

    _DisposeCommandBridge: function() {
        if(window.__godotCommandBridgeVisibilityHandler) {
            document.removeEventListener('visibilitychange', window.__godotCommandBridgeVisibilityHandler);
            window.__godotCommandBridgeVisibilityHandler = null;
        }
        if(window.__godotCommandBridgePageHideHandler) {
            window.removeEventListener('pagehide', window.__godotCommandBridgePageHideHandler);
            window.__godotCommandBridgePageHideHandler = null;
        }
        window.__godotCommandBridgeLifecycleInstalled = false;

        WebToolPlugins._ReleaseRunCommand();
        if(window.godotFunctions) {
            delete window.godotFunctions.runCommand;
        }
        WebToolPlugins._releasedRunCommand = null;

        if(window.__godotCommandGlobalAlias) {
            delete window.runCommand;
            window.__godotCommandGlobalAlias = false;
        }
    },

    _SetPauseState: function(paused) {
        WebToolPlugins._pauseState = Boolean(paused);
        _renderPauseState();
    },

    _SetTimeScale: function(timeScale) {
        const parsed = Number(timeScale);
        WebToolPlugins._timeScale = Number.isFinite(parsed) ? parsed : 1;
        _renderTimeScale();
    },

    _AddTimeTrackingEvent: function(eventName) {
        if(typeof godotTimeTrackers == 'undefined') {
            godotTimeTrackers = new Map();
        }

        const currentTime = performance.now();
        godotTimeTrackers.set(eventName, currentTime);

        if(typeof onAddTimeTracker !== 'undefined') {
            onAddTimeTracker(eventName);
        }

        var currentTimeRounded = currentTime.toFixed(2);
        console.log('Time tracker event ' + eventName + ': ' + currentTimeRounded + 'ms');
    },

    _AddFpsTrackingEvent: function(fps) {
        if(typeof onFpsTrackingEvent !== 'undefined') {
            onFpsTrackingEvent(fps);
        }
    },

    // Removes global event listeners registered by the bridge, so a reloaded
    // page does not accumulate duplicate handlers.
    _Dispose: function() {
        if(typeof window === 'undefined') {
            return;
        }
        if(window.__godotBrowserShortcutHandler) {
            document.removeEventListener('keydown', window.__godotBrowserShortcutHandler, true);
            window.__godotBrowserShortcutHandler = null;
        }
        window.__godotBrowserShortcutsInstalled = false;
    }
};

// Builds the info panel lazily. The Develop template gets its panel from
// debug-console.js; the Release template does not ship it, so this fallback
// makes the same state observable there.
function _getOrCreateInfoPanel() {
    let infoPanel = document.getElementById('infoPanel');
    if(!infoPanel) {
        infoPanel = document.createElement('div');
        infoPanel.id = 'infoPanel';
        infoPanel.style.cssText = 'z-index:10;position:absolute;top:0;left:0;padding:8px;' +
            'font-family:"Lucida Console","Courier New",monospace;text-align:left;color:black;' +
            'background:rgba(255,255,255,0.4);visibility:hidden;';
        document.body.appendChild(infoPanel);
    }

    if(!document.getElementById('infoPanelHeader')) {
        const infoHeader = document.createElement('h3');
        infoHeader.id = 'infoPanelHeader';
        infoPanel.appendChild(infoHeader);
    }
    _refreshInfoPanelHeader();

    return infoPanel;
}

function _applyInfoPanelVisibility() {
    const infoPanel = _getOrCreateInfoPanel();
    infoPanel.style.visibility = WebToolPlugins._infoPanelVisible ? 'visible' : 'hidden';
}

function _refreshInfoPanelHeader() {
    const infoHeader = document.getElementById('infoPanelHeader');
    if(!infoHeader) {
        return;
    }
    if (typeof godotVersion != `undefined` && typeof applicationVersion != `undefined` && typeof webGlVersion != `undefined`) {
        // Set by WebToolPlugins.set_variable in Godot
        infoHeader.textContent = `Godot ${godotVersion}@${applicationVersion} (${webGlVersion})`;
    } else {
        infoHeader.textContent = `Godot InfoPanel`;
    }
}

function _getOrCreateInfoEntry(id) {
    // Prefer the debug console implementation when it is available.
    if(typeof getOrCreateInfoEntry === 'function') {
        return getOrCreateInfoEntry(id);
    }

    const infoPanel = _getOrCreateInfoPanel();
    let entry = infoPanel.querySelector(':scope > #' + id);
    if(!entry) {
        entry = document.createElement('div');
        entry.id = id;
        infoPanel.appendChild(entry);
    }
    return entry;
}

function _renderPauseState() {
    const entry = _getOrCreateInfoEntry('pauseState');
    entry.textContent = WebToolPlugins._pauseState ? 'Paused' : 'Running';
}

function _renderTimeScale() {
    const entry = _getOrCreateInfoEntry('timeScale');
    entry.textContent = 'Time scale: ' + WebToolPlugins._timeScale;
}

// Make these functions available to Godot and to the browser console
if (typeof window !== 'undefined') {
    window.WebToolPlugins = WebToolPlugins;
}
