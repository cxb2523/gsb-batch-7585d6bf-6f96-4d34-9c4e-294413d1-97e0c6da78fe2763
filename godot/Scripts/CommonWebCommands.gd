extends Node

func _ready():
	var web_commands = get_node_or_null("/root/WebCommands")
	if web_commands == null:
		push_error("CommonWebCommands requires the WebCommands autoload")
		return

	var category = "CommonWebCommands"

	# Register commands to be usable from the console.
	# register_command() is idempotent, so a second _ready() does not duplicate
	# either the callbacks or the help entries.
	web_commands.register_command(
		"set_time_scale",
		category,
		set_time_scale,
		"Sets the game time scale",
		["scale: float"]
	)

	web_commands.register_command(
		"log_memory",
		category,
		log_memory,
		"Logs current memory usage"
	)

	web_commands.register_command(
		"print_example",
		category,
		log_example_message,
		"Logs an example rich text message to the console (BBCode)"
	)

	web_commands.register_command(
		"print_rich",
		category,
		log_rich_message,
		"Logs a rich text message to the console (BBCode)",
		["message: String"]
	)

	web_commands.register_command(
		"toggle_pause",
		category,
		toggle_pause,
		"Toggles the game pause state"
	)

	web_commands.register_command(
		"pause_game",
		category,
		pause_game,
		"Pauses the game"
	)

	web_commands.register_command(
		"unpause_game",
		category,
		unpause_game,
		"Unpauses the game"
	)

	web_commands.register_command(
		"quit",
		category,
		quit_game,
		"Quits the application"
	)

func set_time_scale(scale: float):
	if not is_finite(scale):
		push_error("Time scale must be a finite number, got: %s" % scale)
		return
	if scale < 0.0:
		push_error("Time scale must not be negative, got: %s" % scale)
		return

	Engine.time_scale = scale
	_sync_state()
	print("Time scale set to: ", scale)

func log_memory():
	var stats = Performance.get_monitor(Performance.MEMORY_STATIC)
	print("Static Memory: %d MB" % (stats / (1024 * 1024)))

func log_rich_message(message: String):
	print_rich(message)

func log_example_message():
	print("This is an [b]example of a [i]rich text[/i] message [bgcolor=black][color=white](print())[/color][/bgcolor][/b]. [color=red]It supports[/color] [b]BBCode[/b] [url=https://docs.godotengine.org/en/stable/classes/class_%40globalscope.html#class-globalscope-method-print-rich]like this[/url].")
	print_rich("This is an [b]example of a [i]rich text[/i] message (print_rich())[/b]. [color=red]It supports[/color] [b]BBCode[/b] [url=https://docs.godotengine.org/en/stable/classes/class_%40globalscope.html#class-globalscope-method-print-rich]like this[/url].")
	push_warning("This is a warning message (push_warning())")
	push_error("This is an error message (push_error())")

func toggle_pause():
	if get_tree().paused:
		unpause_game()
	else:
		pause_game()

func pause_game():
	get_tree().paused = true
	_sync_state()
	print("Game paused")

func unpause_game():
	get_tree().paused = false
	# Engine.time_scale is intentionally not touched here. Pausing only freezes
	# the scene tree, so unpausing must never overwrite a time scale the user
	# selected before or during the pause.
	_sync_state()
	print("Game unpaused")

# Publishes paused / time scale to the WebToolPlugins info panel so both are
# observable from the page overlay.
func _sync_state() -> void:
	WebToolPlugins.set_pause_state(get_tree().paused)
	WebToolPlugins.set_time_scale(Engine.time_scale)

func quit_game():
	print("Quitting application...")
	get_tree().quit()
