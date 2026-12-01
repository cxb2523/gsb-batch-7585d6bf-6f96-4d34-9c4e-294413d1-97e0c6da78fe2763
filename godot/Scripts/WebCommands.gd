extends Node

# Bridges browser console calls to registered GDScript commands.
#
# The Develop template provides the `externalator` helper, the Release template
# does not. In both cases the bridge is exposed as
# `godotFunctions.runCommand(...)`, so commands keep working after switching
# templates. The Release template additionally gets a global `runCommand(...)`
# alias for convenience in the browser console.

# Dictionary to store all registered commands
# Format: { "command_name": { "method": method_ref, "category": str, "description": str, "params": [], "param_types": [] } }
var _commands = {}
# Sorted structure for categories and commands
# Format: { category: [sorted_command_names] }
var _sorted_commands = {}

var _my_js_callback
var externalator

# Guards so that calling _ready() more than once never registers the same JS
# callback twice.
var _initialized := false
var _bridge_ready := false
var _uses_externalator := false

func _ready():
	if _initialized:
		return
	_initialized = true

	# Built-in commands must be registered regardless of the template, otherwise
	# `runCommand("help")` does not work in the Release template.
	register_command("help", "System", help, "Shows all available commands")

	if not OS.has_feature("web"):
		return

	_setup_web_bridge()

func _exit_tree():
	_shutdown_web_bridge()
	_initialized = false

func _notification(what):
	match what:
		NOTIFICATION_WM_CLOSE_REQUEST, NOTIFICATION_PREDELETE:
			_shutdown_web_bridge()

func _setup_web_bridge() -> void:
	if _bridge_ready:
		return
	_bridge_ready = true

	_my_js_callback = JavaScriptBridge.create_callback(commandCallback)

	# The externalator interface is only defined in the Develop template.
	_uses_externalator = bool(JavaScriptBridge.eval("typeof externalator !== 'undefined'", true))
	if _uses_externalator:
		externalator = JavaScriptBridge.get_interface("externalator")
		externalator.addGodotFunction('runCommand', _my_js_callback)
	else:
		_install_fallback_bridge()

	_install_js_lifecycle_handlers()

	print("Godot WebCommands ready -> Run 'runCommand(\"help\")' in browser console to see usage")

# Release template fallback: create the same `godotFunctions.runCommand` entry
# point that the Develop template's `externalator` would create. Installing is
# idempotent, so a repeated _ready() reuses the existing entry point.
func _install_fallback_bridge() -> void:
	var has_js_plugins := bool(JavaScriptBridge.eval("typeof WebToolPlugins !== 'undefined' && typeof WebToolPlugins._InstallRunCommand === 'function'", true))
	if not has_js_plugins:
		push_error("WebCommands: web-tool-plugins.js is missing, the browser console bridge is unavailable")
		return

	var js_plugins = JavaScriptBridge.get_interface("WebToolPlugins")
	if js_plugins == null:
		push_error("WebCommands: could not access WebToolPlugins")
		return

	# The callback is handed over as an argument (a real JS function) because a
	# Callable cannot be assigned through JavaScriptObject.set().
	# Calling the method directly (instead of `.call(...)`) invokes the JS
	# member through JavaScriptObject, which is what forwards the callback.
	js_plugins._InstallRunCommand(_my_js_callback)

# Installs the JS side lifecycle handling:
#  - remembers the callback so it can be re-attached after the page is hidden
#  - releases it when the page is hidden / unloaded
#  - listener installation is guarded, so repeated calls do not stack handlers
func _install_js_lifecycle_handlers() -> void:
	# The JS side guards against duplicate listener registration, so calling
	# this repeatedly is safe. The fallback bridge needs it for its own
	# visibility handling; the Develop template still gets the same guard for
	# `godotFunctions.runCommand`.
	JavaScriptBridge.eval("""
		(function() {
			if (window.WebToolPlugins && window.WebToolPlugins._InstallCommandBridgeLifecycle) {
				window.WebToolPlugins._InstallCommandBridgeLifecycle();
			}
		})();
	""", true)

func _shutdown_web_bridge() -> void:
	if not _bridge_ready:
		return
	_bridge_ready = false

	if OS.has_feature("web"):
		JavaScriptBridge.eval("""
			(function() {
				if (window.WebToolPlugins && window.WebToolPlugins._DisposeCommandBridge) {
					window.WebToolPlugins._DisposeCommandBridge();
				}
			})();
		""", true)

	_my_js_callback = null
	externalator = null
	_uses_externalator = false

func register_command(commandName: String, category: String, method: Callable, description: String, params: Array = []):
	commandName = commandName.to_lower()

	# Re-registering the same command must update it in place instead of adding
	# duplicate entries to the sorted help structure.
	if _commands.has(commandName):
		var previous_category: String = _commands[commandName].category
		if previous_category != category:
			_remove_sorted_command(previous_category, commandName)

	if not _sorted_commands.has(category):
		_sorted_commands[category] = []

	var commands: Array = _sorted_commands[category]
	if not commands.has(commandName):
		# Insert command name in sorted position
		var insert_pos = 0
		for existing_command in commands:
			if commandName < existing_command:
				break
			insert_pos += 1
		commands.insert(insert_pos, commandName)

	# Store command in main dictionary
	_commands[commandName] = {
		"method": method,
		"category": category,
		"description": description,
		"params": params,
		"param_types": _parse_param_types(params),
	}

func _remove_sorted_command(category: String, commandName: String) -> void:
	if not _sorted_commands.has(category):
		return
	var commands: Array = _sorted_commands[category]
	commands.erase(commandName)
	if commands.is_empty():
		_sorted_commands.erase(category)

# Parses declarations like "scale: float" into Variant type ids so incoming
# console arguments can be validated before they reach GDScript.
func _parse_param_types(params: Array) -> Array:
	var result: Array = []
	for param in params:
		var declaration := str(param)
		var separator := declaration.find(":")
		var type_name := ""
		if separator >= 0:
			type_name = declaration.substr(separator + 1).strip_edges().to_lower()

		var param_type := TYPE_NIL
		match type_name:
			"float", "number", "double":
				param_type = TYPE_FLOAT
			"int", "integer":
				param_type = TYPE_INT
			"string", "str", "text":
				param_type = TYPE_STRING
			"bool", "boolean":
				param_type = TYPE_BOOL
		result.append(param_type)
	return result

func commandCallback(args):
	# Handle both string and array inputs
	var command_name
	var command_args := []

	if args is String:
		command_name = args
	elif args is Array and args.size() > 0:
		command_name = args[0]
		command_args = args.slice(1)
	else:
		var format_error := "Invalid command format: expected a command name"
		push_error(format_error)
		return "Error: " + format_error

	if typeof(command_name) != TYPE_STRING:
		var name_error := "Invalid command name: expected a string, got %s" % type_string(typeof(command_name))
		push_error(name_error)
		return "Error: " + name_error

	# change command name to be always lower case
	var command_name_lower: String = str(command_name).strip_edges().to_lower()
	if command_name_lower.is_empty():
		var empty_error := "Invalid command name: command name is empty"
		push_error(empty_error)
		return "Error: " + empty_error

	if not _commands.has(command_name_lower):
		var not_found_error := "Command not found: " + command_name_lower
		push_error(not_found_error)
		return "Error: " + not_found_error

	var command: Dictionary = _commands[command_name_lower]
	var method: Callable = command.method
	if not method.is_valid():
		var invalid_error := "Command '%s' is no longer available" % command_name_lower
		push_error(invalid_error)
		return "Error: " + invalid_error

	var validation_error := _validate_command_arguments(command_name_lower, command, command_args)
	if not validation_error.is_empty():
		push_error(validation_error)
		return "Error: " + validation_error

	method.callv(command_args)
	return null

# Basic type validation. Invalid arguments are reported instead of being passed
# to the engine, which would otherwise abort the call or spam engine errors.
func _validate_command_arguments(command_name: String, command: Dictionary, args: Array) -> String:
	var param_types: Array = command.get("param_types", [])

	# Commands without a declared signature fall back to the callable's own
	# argument count, so a wrong number of arguments is still rejected.
	var expected_count: int = param_types.size()
	if expected_count == 0:
		var method: Callable = command.method
		if method.is_valid():
			expected_count = method.get_argument_count()

	if args.size() != expected_count:
		return "Command '%s' expects %d argument(s), got %d" % [command_name, expected_count, args.size()]

	for i in param_types.size():
		var expected_type: int = param_types[i]
		if expected_type == TYPE_NIL:
			# Unknown/unspecified type: accept any value.
			continue

		var value = args[i]
		var actual_type := typeof(value)
		match expected_type:
			TYPE_FLOAT:
				if actual_type == TYPE_INT:
					args[i] = float(value)
				elif actual_type == TYPE_FLOAT:
					if is_nan(value) or is_inf(value):
						return "Argument %d of command '%s' must be a finite number" % [i + 1, command_name]
				else:
					return "Argument %d of command '%s' must be a number, got %s" % [i + 1, command_name, type_string(actual_type)]
			TYPE_INT:
				if actual_type == TYPE_FLOAT:
					if is_nan(value) or is_inf(value) or value != floor(value):
						return "Argument %d of command '%s' must be an integer" % [i + 1, command_name]
					args[i] = int(value)
				elif actual_type != TYPE_INT:
					return "Argument %d of command '%s' must be an integer, got %s" % [i + 1, command_name, type_string(actual_type)]
			TYPE_STRING:
				if actual_type != TYPE_STRING:
					return "Argument %d of command '%s' must be a string, got %s" % [i + 1, command_name, type_string(actual_type)]
			TYPE_BOOL:
				if actual_type != TYPE_BOOL:
					return "Argument %d of command '%s' must be a boolean, got %s" % [i + 1, command_name, type_string(actual_type)]

	return ""

func help():
	var help_text = ""

	# Display commands using pre-sorted structure
	for category in _sorted_commands:
		help_text += "[b]%s[/b]\n" % category

		for command_name in _sorted_commands[category]:
			var command = _commands[command_name]
			var params_str = ""
			for param in command.params:
				params_str += ", " + str(param)

			help_text += "  runCommand(\"%s\"%s) -> %s\n" % [
				command_name,
				params_str,
				command.description
			]

	# Strip all newlines and spaces before and after the text
	help_text = help_text.strip_edges()

	print(help_text)
