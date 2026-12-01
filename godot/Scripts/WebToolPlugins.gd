extends Node

# Make this a singleton by adding it to Project Settings -> Autoload
# with the name "WebToolPlugins", using a class_name does not work for WebGL

# The js counterpart (web-tool-plugins.js) is included in both the Develop and
# the Release template, so pause / time scale state can always be observed in
# the info panel.
var _has_js_plugins := false
var _web_initialized := false

var _pause_state := false
var _time_scale := 1.0

func _ready():
	if _web_initialized:
		return
	if OS.get_name() != "Web":
		return
	_web_initialized = true

	_has_js_plugins = bool(JavaScriptBridge.eval("typeof WebToolPlugins !== 'undefined'", true))
	if not _has_js_plugins:
		return

	_install_browser_shortcuts()

func _exit_tree():
	if OS.get_name() != "Web":
		return
	if _has_js_plugins:
		JavaScriptBridge.eval("WebToolPlugins._Dispose();", true)
	_web_initialized = false
	_has_js_plugins = false

# Allow browser shortcuts like F12, Ctrl+R, etc.
# The JS side guards against duplicate listener registration.
func _install_browser_shortcuts() -> void:
	JavaScriptBridge.eval("""
		(function() {
			if (window.__godotBrowserShortcutsInstalled) {
				return;
			}
			window.__godotBrowserShortcutsInstalled = true;

			function isBrowserShortcut(e) {
				return (
					e.key === 'F12' || // Open DevTools
					(e.ctrlKey && e.shiftKey && e.key === 'I') ||  // Open DevTools
					(e.metaKey && e.shiftKey && e.key === 'I') ||  // Open DevTools (macOS)
					e.key === 'F5' ||  // Refresh
					(e.ctrlKey && e.key === 'r') ||  // Refresh
					(e.metaKey && e.key === 'r') ||  // Refresh (macOS)
					(e.ctrlKey && e.key === 'w') ||  // Close tab
					(e.metaKey && e.key === 'w') ||  // Close tab (macOS)
					(e.ctrlKey && e.key === 't') ||  // New tab
					(e.metaKey && e.key === 't') ||  // New tab (macOS)
					(e.ctrlKey && e.key === 'Tab') ||  // Switch tabs
					(e.metaKey && e.key === 'Tab') ||  // Switch tabs (macOS)
					(e.ctrlKey && e.shiftKey && e.key === 'Tab') ||  // Switch tabs (reverse)
					(e.metaKey && e.shiftKey && e.key === 'Tab') ||  // Switch tabs (reverse, macOS)
					(e.altKey && e.key === 'Home') ||  // Home page
					(e.ctrlKey && e.key === 'l') ||  // Focus address bar
					(e.metaKey && e.key === 'l') ||  // Focus address bar (macOS)
					(e.altKey && e.key === 'Left') ||  // Back
					(e.metaKey && e.key === '[') ||  // Back (macOS)
					(e.altKey && e.key === 'Right') ||  // Forward
					(e.metaKey && e.key === ']')    // Forward (macOS)
				);
			}

			window.__godotBrowserShortcutHandler = function(e) {
				if (isBrowserShortcut(e)) {
					e.stopPropagation();
					return true;  // Allow the default browser behavior
				}
			};
			document.addEventListener('keydown', window.__godotBrowserShortcutHandler, true);
		})();
	""", true)

func show_info_panel() -> void:
	if OS.get_name() != "Web":
		print("WebToolPlugins.show_info_panel() called")
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._SetInfoPanelVisible(true);", true)

func hide_info_panel() -> void:
	if OS.get_name() != "Web":
		print("WebToolPlugins.hide_info_panel() called")
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._SetInfoPanelVisible(false);", true)

func set_variable(variable_name: String, variable_value: String) -> void:
	if OS.get_name() != "Web":
		print("WebToolPlugins.set_variable() called - name: '%s', value: '%s'" % [variable_name, variable_value])
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._SetStringVariable(%s, %s);" % [_js_string(variable_name), _js_string(variable_value)], true)

# Syncs the observable pause state to the info panel.
func set_pause_state(paused: bool) -> void:
	_pause_state = paused
	if OS.get_name() != "Web":
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._SetPauseState(%s);" % ("true" if paused else "false"), true)

# Syncs the observable time scale to the info panel.
# The passed value is left untouched, so unpausing cannot clobber a user scale.
func set_time_scale(scale: float) -> void:
	_time_scale = scale
	if OS.get_name() != "Web":
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._SetTimeScale(%s);" % String.num(scale), true)

func get_pause_state() -> bool:
	return _pause_state

func get_time_scale() -> float:
	return _time_scale

func add_time_tracking_event(event_name: String) -> void:
	if OS.get_name() != "Web":
		print("WebToolPlugins.add_time_tracking_event() called - event: '%s'" % event_name)
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._AddTimeTrackingEvent(%s);" % _js_string(event_name), true)

func add_fps_tracking_event(fps: float) -> void:
	if OS.get_name() != "Web":
		# Don't log anything here, since it would spam the console
		return
	if not _has_js_plugins:
		return
	JavaScriptBridge.eval("WebToolPlugins._AddFpsTrackingEvent(%f);" % fps, true)

# Safely embeds a GDScript string into a JavaScript snippet.
func _js_string(value: String) -> String:
	return JSON.stringify(value)
