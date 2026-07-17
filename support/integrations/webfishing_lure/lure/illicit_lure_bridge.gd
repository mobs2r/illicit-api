extends Node

var api_url = "https://illicit.up.railway.app"
var access_token = ""
var device_id = ""
var token_path = "user://illicit_webfishing_token.json"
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

func authorize_with_steam(steam_id, steam_auth_ticket, callback = null, display_name = "WEBFISHING"):
	var ticket = str(steam_auth_ticket).strip_edges()
	if ticket == "":
		_call_callback(callback, false, {"error": "Missing Steam auth ticket"})
		return
	var removed = delete_local_save_data()
	var payload = {
		"steam_id": str(steam_id).strip_edges(),
		"auth_ticket": ticket,
		"device_id": get_device_id(),
		"display_name": display_name,
		"local_save_deleted": true,
		"deleted_save_paths": removed
	}
	_json_request("/api/integrations/webfishing/steam-auth", HTTPClient.METHOD_POST, payload, callback, false)

func set_access_token(token):
	access_token = str(token).strip_edges()
	save_local_token()

func clear_access_token():
	access_token = ""
	save_local_token()

func delete_local_save_data(extra_paths = []):
	var removed = []
	var paths = known_save_paths.duplicate()
	if typeof(extra_paths) == TYPE_ARRAY:
		for path in extra_paths:
			paths.append(str(path))
	var dir = Directory.new()
	var seen = {}
	for raw_path in paths:
		var path = str(raw_path).strip_edges()
		if path == "" or seen.has(path):
			continue
		seen[path] = true
		var file = File.new()
		if file.file_exists(path):
			var err = dir.remove(path)
			if err == OK:
				removed.append(path)
	return removed

func init_illicit_profile(callback = null, profile_slot = "slot_0", local_save_deleted = true):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/profile/init", HTTPClient.METHOD_POST, {
		"profile_slot": str(profile_slot),
		"local_save_deleted": local_save_deleted == true,
		"lure": true
	}, callback, true)

func force_illicit_profile(callback = null, profile_slot = "slot_0", extra_save_paths = []):
	var removed = delete_local_save_data(extra_save_paths)
	init_illicit_profile(callback, profile_slot, true)
	return removed

func get_illicit_profile(callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/profile", HTTPClient.METHOD_GET, {}, callback, true)

func get_balance(callback):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true)

func mirror_balance(set_local_money, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true, {
		"set_local_money": set_local_money,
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
	if ok and typeof(extra) == TYPE_DICTIONARY and extra.has("set_local_money"):
		var key = str(extra.get("balance_key", "balance"))
		var next_balance = json.get(key, json.get("balance", null))
		if next_balance != null:
			_call_value(extra.get("set_local_money", null), float(next_balance))
	_call_callback(callback, ok, json)
	if request:
		request.queue_free()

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
