extends Node

var api_url := "https://illicit.up.railway.app"
var api_key := ""
var account_prefix := "webfishing:"

func account_id(player_id: String) -> String:
	if player_id.begins_with("7656119"):
		return player_id
	return account_prefix + player_id

func get_balance(player_id: String, callback: Callable) -> void:
	var request := HTTPRequest.new()
	add_child(request)
	request.request_completed.connect(func(_result, code, _headers, body):
		var json = JSON.parse_string(body.get_string_from_utf8())
		callback.call(code >= 200 and code < 300, json)
		request.queue_free()
	)
	var headers := ["X-Api-Key: " + api_key]
	request.request(api_url.rstrip("/") + "/api/private/balance/" + account_id(player_id).uri_encode(), headers, HTTPClient.METHOD_GET)

func add_coins(player_id: String, amount: float, reason := "webfishing_reward", callback := Callable()) -> void:
	_mutate("/api/private/add", player_id, amount, reason, callback)

func deduct_coins(player_id: String, amount: float, reason := "webfishing_deduct", callback := Callable()) -> void:
	_mutate("/api/private/deduct", player_id, amount, reason, callback)

func _mutate(path: String, player_id: String, amount: float, reason: String, callback: Callable) -> void:
	var request := HTTPRequest.new()
	add_child(request)
	request.request_completed.connect(func(_result, code, _headers, body):
		var json = JSON.parse_string(body.get_string_from_utf8())
		if callback.is_valid():
			callback.call(code >= 200 and code < 300, json)
		request.queue_free()
	)
	var headers := ["Content-Type: application/json", "X-Api-Key: " + api_key]
	var payload := JSON.stringify({ "steam_id": account_id(player_id), "amount": amount, "reason": reason })
	request.request(api_url.rstrip("/") + path, headers, HTTPClient.METHOD_POST, payload)
