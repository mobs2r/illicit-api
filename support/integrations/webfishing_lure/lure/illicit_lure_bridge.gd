extends Node

signal balance_mirrored(webfishing_money, payload)
signal server_title_updated(server_title, payload)
signal avatar_mirrored(avatar_loadout, payload)

var api_url = "https://illicit.up.railway.app"
var access_token = ""
var device_id = ""
var token_path = "user://illicit_webfishing_token.json"
var money_cache_path = "user://illicit_webfishing_money.txt"
var avatar_cache_path = "user://illicit_webfishing_avatar.json"
var server_title_path = "user://illicit_webfishing_server_title.txt"
var fork_name = "illicit.page"
var local_money_setter = null
var local_avatar_setter = null
var balance_mirror_timer = null
var avatar_mirror_timer = null
var balance_mirror_interval = 15.0
var avatar_mirror_interval = 15.0
var last_webfishing_money = 0.0
var last_crabcoin_balance = 0.0
var last_webfishing_avatar = {}
var known_save_paths = [
	"user://webfishing_save_slot_0.sav",
	"user://webfishing_save.sav",
	"user://save_slot_0.sav",
	"user://save.sav",
	"user://player.sav"
]
var _request_contexts = {}

func _ready():
	randomize()
	load_local_token()

func set_fork_name(value):
	var clean = _clean_title_segment(str(value), "illicit.page", 40)
	fork_name = clean
	return fork_name

func format_resupply_server_title(username, coins, custom_fork_name = ""):
	var fork = fork_name
	if str(custom_fork_name).strip_edges() != "":
		fork = str(custom_fork_name)
	return _clean_title_segment(fork, "illicit.page", 40) + " | " + _clean_title_segment(str(username), "Player", 32)

func get_cached_resupply_server_title(fallback_username = "Player", fallback_coins = 0):
	var file = File.new()
	if file.file_exists(server_title_path) and file.open(server_title_path, File.READ) == OK:
		var cached = file.get_as_text().strip_edges()
		file.close()
		if cached != "":
			return cached
	return format_resupply_server_title(fallback_username, fallback_coins)

func get_cached_webfishing_money(fallback_money = 0):
	var file = File.new()
	if file.file_exists(money_cache_path) and file.open(money_cache_path, File.READ) == OK:
		var cached = file.get_as_text().strip_edges()
		file.close()
		if cached != "":
			return float(cached)
	return float(fallback_money)

func apply_cached_webfishing_money(set_local_money = null, callback = null):
	var value = get_cached_webfishing_money(last_webfishing_money)
	_apply_webfishing_money(value, {"webfishing_money": value, "source": "cache"}, set_local_money)
	_call_callback(callback, true, {"webfishing_money": value, "source": "cache"})
	return value

func get_cached_webfishing_avatar():
	var file = File.new()
	if file.file_exists(avatar_cache_path) and file.open(avatar_cache_path, File.READ) == OK:
		var parsed = parse_json(file.get_as_text())
		file.close()
		if typeof(parsed) == TYPE_DICTIONARY:
			if typeof(parsed.get("avatar_loadout", {})) == TYPE_DICTIONARY:
				return parsed.get("avatar_loadout", {})
			return parsed
	return {}

func apply_cached_webfishing_avatar(set_local_avatar = null, callback = null):
	var avatar = get_cached_webfishing_avatar()
	if typeof(avatar) != TYPE_DICTIONARY:
		avatar = {}
	_apply_webfishing_avatar(avatar, {"avatar_loadout": avatar, "source": "cache"}, set_local_avatar)
	_call_callback(callback, true, {"avatar_loadout": avatar, "source": "cache"})
	return avatar

func save_cached_webfishing_avatar(payload):
	var file = File.new()
	if file.open(avatar_cache_path, File.WRITE) != OK:
		return
	file.store_string(to_json(payload if typeof(payload) == TYPE_DICTIONARY else {}))
	file.close()

func configure_money_mirror(set_local_money, interval_seconds = 15.0, run_now = true):
	local_money_setter = set_local_money
	balance_mirror_interval = max(5.0, float(interval_seconds))
	start_money_mirror(run_now)

func configure_money_target(target, method = "", property = "money", interval_seconds = 15.0, run_now = true):
	configure_money_mirror({
		"target": target,
		"method": str(method),
		"property": str(property)
	}, interval_seconds, run_now)

func configure_avatar_mirror(set_local_avatar, interval_seconds = 15.0, run_now = true):
	local_avatar_setter = set_local_avatar
	avatar_mirror_interval = max(5.0, float(interval_seconds))
	start_avatar_mirror(run_now)

func configure_avatar_target(target, method = "", property = "illicit_avatar", interval_seconds = 15.0, run_now = true):
	configure_avatar_mirror({
		"target": target,
		"method": str(method),
		"property": str(property)
	}, interval_seconds, run_now)

func start_money_mirror(run_now = true):
	if balance_mirror_timer == null:
		balance_mirror_timer = Timer.new()
		balance_mirror_timer.one_shot = false
		add_child(balance_mirror_timer)
		balance_mirror_timer.connect("timeout", self, "_on_balance_mirror_timeout")
	balance_mirror_timer.wait_time = balance_mirror_interval
	if access_token != "" or local_money_setter != null:
		balance_mirror_timer.start()
	if run_now:
		mirror_balance(local_money_setter)

func stop_money_mirror():
	if balance_mirror_timer != null:
		balance_mirror_timer.stop()

func _on_balance_mirror_timeout():
	if access_token != "":
		mirror_balance(local_money_setter)
	else:
		apply_cached_webfishing_money(local_money_setter)

func start_avatar_mirror(run_now = true):
	if avatar_mirror_timer == null:
		avatar_mirror_timer = Timer.new()
		avatar_mirror_timer.one_shot = false
		add_child(avatar_mirror_timer)
		avatar_mirror_timer.connect("timeout", self, "_on_avatar_mirror_timeout")
	avatar_mirror_timer.wait_time = avatar_mirror_interval
	if access_token != "" or local_avatar_setter != null:
		avatar_mirror_timer.start()
	if run_now:
		mirror_avatar(local_avatar_setter)

func stop_avatar_mirror():
	if avatar_mirror_timer != null:
		avatar_mirror_timer.stop()

func _on_avatar_mirror_timeout():
	if access_token != "":
		mirror_avatar(local_avatar_setter)
	else:
		apply_cached_webfishing_avatar(local_avatar_setter)

func authorize_with_steam(steam_id, steam_auth_ticket, callback = null, display_name = "WEBFISHING"):
	var ticket = str(steam_auth_ticket).strip_edges()
	if ticket == "":
		_call_callback(callback, false, {"error": "Missing Steam auth ticket"})
		return
	var preserved = list_native_save_data()
	var payload = {
		"steam_id": str(steam_id).strip_edges(),
		"auth_ticket": ticket,
		"device_id": get_device_id(),
		"display_name": display_name,
		"local_save_deleted": false,
		"native_save_preserved": true,
		"preserved_save_paths": preserved,
		"override_native_save": false,
		"profile_mode": "cloud"
	}
	_json_request("/api/integrations/webfishing/steam-auth", HTTPClient.METHOD_POST, payload, callback, false)

func set_access_token(token):
	access_token = str(token).strip_edges()
	save_local_token()

func clear_access_token():
	access_token = ""
	save_local_token()

func list_native_save_data(extra_paths = []):
	var found = []
	var paths = known_save_paths.duplicate()
	if typeof(extra_paths) == TYPE_ARRAY:
		for path in extra_paths:
			paths.append(str(path))
	var seen = {}
	for raw_path in paths:
		var path = str(raw_path).strip_edges()
		if path == "" or seen.has(path):
			continue
		seen[path] = true
		var file = File.new()
		if file.file_exists(path):
			found.append(path)
	return found

func delete_local_save_data(extra_paths = []):
	return list_native_save_data(extra_paths)

func init_illicit_profile(callback = null, profile_slot = "cloud", local_save_deleted = false):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/profile/init", HTTPClient.METHOD_POST, {
		"profile_slot": str(profile_slot),
		"local_save_deleted": false,
		"native_save_preserved": true,
		"override_native_save": false,
		"profile_mode": "cloud",
		"lure": true
	}, callback, true)

func force_illicit_profile(callback = null, profile_slot = "cloud", extra_save_paths = []):
	var preserved = list_native_save_data(extra_save_paths)
	init_illicit_profile(callback, profile_slot, false)
	return preserved

func get_illicit_profile(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/profile", HTTPClient.METHOD_GET, {}, callback, true)

func get_balance(callback):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true)

func mirror_balance(set_local_money = null, callback = null):
	if set_local_money != null:
		local_money_setter = set_local_money
	var setter = set_local_money if set_local_money != null else local_money_setter
	if access_token == "":
		apply_cached_webfishing_money(setter, callback)
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true, {
		"set_local_money": setter,
		"balance_key": "webfishing_money"
	})

func get_webfishing_inventory(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/inventory", HTTPClient.METHOD_GET, {}, callback, true)

func get_webfishing_avatar(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/avatar", HTTPClient.METHOD_GET, {}, callback, true)

func mirror_avatar(set_local_avatar = null, callback = null):
	if set_local_avatar != null:
		local_avatar_setter = set_local_avatar
	var setter = set_local_avatar if set_local_avatar != null else local_avatar_setter
	if access_token == "":
		apply_cached_webfishing_avatar(setter, callback)
		return
	_json_request("/api/integrations/webfishing/avatar", HTTPClient.METHOD_GET, {}, callback, true, {
		"set_local_avatar": setter,
		"avatar_key": "avatar_loadout"
	})

func set_webfishing_avatar(avatar_loadout, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/avatar", HTTPClient.METHOD_PATCH, {
		"avatar_loadout": avatar_loadout if typeof(avatar_loadout) == TYPE_DICTIONARY else {}
	}, callback, true)

func check_resupply_server(steam_ids, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/server/check", HTTPClient.METHOD_POST, {
		"steam_ids": steam_ids if typeof(steam_ids) == TYPE_ARRAY else [steam_ids]
	}, callback, true)

func sync_webfishing_definitions(definitions, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/definitions", HTTPClient.METHOD_POST, {
		"definitions": definitions if typeof(definitions) == TYPE_ARRAY else [definitions]
	}, callback, true)

func grant_webfishing_item(definition, quantity = 1, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/items/grant", HTTPClient.METHOD_POST, {
		"definition": definition,
		"quantity": int(quantity),
		"source": "webfishing_item_grant"
	}, callback, true)

func wear_webfishing_items(item_ids, amount = 0.005, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/items/wear", HTTPClient.METHOD_POST, {
		"item_ids": item_ids if typeof(item_ids) == TYPE_ARRAY else [item_ids],
		"amount": float(amount)
	}, callback, true)

func repair_webfishing_item(item_id, instance_id = "", callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/items/repair", HTTPClient.METHOD_POST, {
		"item_id": str(item_id),
		"instance_id": str(instance_id)
	}, callback, true)

func create_webfishing_trade(to_user, item_id, instance_id = "", callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/trades/create", HTTPClient.METHOD_POST, {
		"to_user": str(to_user),
		"item_id": str(item_id),
		"instance_id": str(instance_id)
	}, callback, true)

func get_webfishing_trades(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/trades", HTTPClient.METHOD_GET, {}, callback, true)

func sell_fish(sale_amount, set_local_money = null, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/sell-fish", HTTPClient.METHOD_POST, {
		"amount": float(sale_amount),
		"reason": "webfishing_sell_fish"
	}, callback, true, {
		"set_local_money": set_local_money,
		"balance_key": "webfishing_money"
	})

func buy_shop_item(cost, item_key = "item", set_local_money = null, callback = null, grant_definition = null):
	if not _has_token(callback):
		return
	var payload = {
		"amount": float(cost),
		"item_key": str(item_key),
		"reason": "webfishing_shop_purchase:" + str(item_key)
	}
	if grant_definition != null and typeof(grant_definition) == TYPE_DICTIONARY:
		payload["grant_item"] = grant_definition
	_json_request("/api/integrations/webfishing/shop-purchase", HTTPClient.METHOD_POST, payload, callback, true, {
		"set_local_money": set_local_money,
		"balance_key": "webfishing_money"
	})

func revoke(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/revoke", HTTPClient.METHOD_POST, {}, callback, true)
	clear_access_token()

func _has_token(callback):
	if access_token != "":
		return true
	_call_callback(callback, false, {"error": "WEBFISHING is not linked. Call authorize_with_steam first."})
	return false

func _json_request(path, method, payload, callback, use_auth, extra_context = {}):
	var request = HTTPRequest.new()
	add_child(request)
	var headers = ["Content-Type: application/json"]
	if use_auth:
		headers.append("Authorization: Bearer " + access_token)
	var body = ""
	if method != HTTPClient.METHOD_GET:
		body = to_json(payload)
	var request_id = request.get_instance_id()
	_request_contexts[request_id] = {"request": request, "callback": callback, "extra": extra_context}
	request.connect("request_completed", self, "_on_http_request_completed", [request_id])
	var err = request.request(api_url.rstrip("/") + path, headers, true, method, body)
	if err != OK:
		_request_contexts.erase(request_id)
		request.queue_free()
		_call_callback(callback, false, {"error": "Could not start WEBFISHING API request"})

func _on_http_request_completed(result, code, _headers, body, request_id):
	var context = _request_contexts.get(request_id, {})
	_request_contexts.erase(request_id)
	var request = context.get("request", null)
	var callback = context.get("callback", null)
	var extra = context.get("extra", {})
	var text = body.get_string_from_utf8()
	var json = {}
	var parsed = parse_json(text)
	if typeof(parsed) == TYPE_DICTIONARY:
		json = parsed
	var ok = result == HTTPRequest.RESULT_SUCCESS and code >= 200 and code < 300
	if ok and json.has("access_token"):
		access_token = str(json["access_token"])
		save_local_token()
		if local_money_setter != null:
			start_money_mirror(false)
			call_deferred("mirror_balance", local_money_setter)
		if local_avatar_setter != null:
			start_avatar_mirror(false)
			call_deferred("mirror_avatar", local_avatar_setter)
	if ok and typeof(extra) == TYPE_DICTIONARY and extra.has("set_local_money"):
		var key = str(extra.get("balance_key", "balance"))
		var next_balance = json.get(key, json.get("balance", null))
		if next_balance != null:
			_apply_webfishing_money(float(next_balance), json, extra.get("set_local_money", null))
	if ok and typeof(extra) == TYPE_DICTIONARY and extra.has("set_local_avatar"):
		var avatar = _extract_webfishing_avatar(json)
		_apply_webfishing_avatar(avatar, json, extra.get("set_local_avatar", null))
	_call_callback(callback, ok, json)
	if request:
		request.queue_free()

func _apply_webfishing_money(value, payload = {}, setter = null):
	last_webfishing_money = float(value)
	if typeof(payload) == TYPE_DICTIONARY:
		last_crabcoin_balance = float(payload.get("balance", payload.get("crabcoin_balance", value)))
		var server_title = format_resupply_server_title(str(payload.get("username", "Player")), last_webfishing_money)
		_save_server_title(server_title)
		emit_signal("server_title_updated", server_title, payload)
	var money_setter = setter if setter != null else local_money_setter
	_call_value(money_setter, last_webfishing_money)
	emit_signal("balance_mirrored", last_webfishing_money, payload)

func _extract_webfishing_avatar(payload):
	if typeof(payload) != TYPE_DICTIONARY:
		return {}
	if typeof(payload.get("avatar_loadout", {})) == TYPE_DICTIONARY:
		return payload.get("avatar_loadout", {})
	var profile = payload.get("profile", {})
	if typeof(profile) == TYPE_DICTIONARY and typeof(profile.get("avatar_loadout", {})) == TYPE_DICTIONARY:
		return profile.get("avatar_loadout", {})
	return {}

func _apply_webfishing_avatar(avatar_loadout, payload = {}, setter = null):
	if typeof(avatar_loadout) != TYPE_DICTIONARY:
		avatar_loadout = {}
	last_webfishing_avatar = avatar_loadout
	save_cached_webfishing_avatar({
		"avatar_loadout": avatar_loadout,
		"updated_at": OS.get_unix_time()
	})
	var avatar_setter = setter if setter != null else local_avatar_setter
	_call_value(avatar_setter, last_webfishing_avatar)
	emit_signal("avatar_mirrored", last_webfishing_avatar, payload)

func _save_server_title(server_title):
	var file = File.new()
	if file.open(server_title_path, File.WRITE) != OK:
		return
	file.store_string(str(server_title))
	file.close()

func _clean_title_segment(value, fallback, max_length):
	var clean = str(value).replace("|", "/").strip_edges()
	while clean.find("  ") != -1:
		clean = clean.replace("  ", " ")
	if clean == "":
		clean = str(fallback)
	if clean.length() > int(max_length):
		clean = clean.substr(0, int(max_length))
	return clean

func get_device_id():
	if device_id != "":
		return device_id
	device_id = "webfishing-" + str(OS.get_unix_time()) + "-" + str(randi())
	save_local_token()
	return device_id

func load_local_token():
	var file = File.new()
	if not file.file_exists(token_path):
		return
	if file.open(token_path, File.READ) != OK:
		return
	var data = parse_json(file.get_as_text())
	file.close()
	if typeof(data) != TYPE_DICTIONARY:
		return
	access_token = str(data.get("access_token", ""))
	device_id = str(data.get("device_id", ""))

func save_local_token():
	var file = File.new()
	if file.open(token_path, File.WRITE) != OK:
		return
	file.store_string(to_json({
		"access_token": access_token,
		"device_id": device_id
	}))
	file.close()

func _call_callback(callback, ok, data):
	if callback == null:
		return
	if typeof(callback) == TYPE_OBJECT and callback.has_method("call_func"):
		callback.call_func(ok, data)

func _call_value(callback, value):
	if callback == null:
		return
	if typeof(callback) == TYPE_OBJECT and callback.has_method("call_func"):
		callback.call_func(value)
	elif typeof(callback) == TYPE_DICTIONARY:
		var target = callback.get("target", null)
		var method = str(callback.get("method", ""))
		var property = str(callback.get("property", ""))
		if typeof(target) == TYPE_OBJECT:
			if method != "" and target.has_method(method):
				target.call(method, value)
			elif property != "":
				target.set(property, value)
