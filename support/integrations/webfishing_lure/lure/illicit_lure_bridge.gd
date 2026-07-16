extends Node

var api_url = "https://illicit.up.railway.app"
var access_token = ""
var device_id = ""
var token_path = "user://illicit_webfishing_token.json"
var _request_contexts = {}

func _ready():
	randomize()
	load_local_token()

func authorize_with_steam(steam_id, steam_auth_ticket, callback = null, display_name = "WEBFISHING"):
	var ticket = str(steam_auth_ticket).strip_edges()
	if ticket == "":
		_call_callback(callback, false, {"error": "Missing Steam auth ticket"})
		return
	var payload = {
		"steam_id": str(steam_id).strip_edges(),
		"auth_ticket": ticket,
		"device_id": get_device_id(),
		"display_name": display_name
	}
	_json_request("/api/integrations/webfishing/steam-auth", HTTPClient.METHOD_POST, payload, callback, false)

func set_access_token(token):
	access_token = str(token).strip_edges()
	save_local_token()

func clear_access_token():
	access_token = ""
	save_local_token()

func get_balance(callback):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true)

func mirror_balance(set_local_money, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/balance", HTTPClient.METHOD_GET, {}, callback, true, {
		"set_local_money": set_local_money,
		"balance_key": "balance"
	})

func sell_fish(sale_amount, set_local_money = null, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/sell-fish", HTTPClient.METHOD_POST, {
		"amount": float(sale_amount),
		"reason": "webfishing_sell_fish"
	}, callback, true, {
		"set_local_money": set_local_money,
		"balance_key": "new_balance"
	})

func buy_shop_item(cost, item_key = "item", set_local_money = null, callback = null):
	if not _has_token(callback):
		return
	_json_request("/api/integrations/webfishing/shop-purchase", HTTPClient.METHOD_POST, {
		"amount": float(cost),
		"item_key": str(item_key),
		"reason": "webfishing_shop_purchase:" + str(item_key)
	}, callback, true, {
		"set_local_money": set_local_money,
		"balance_key": "new_balance"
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
