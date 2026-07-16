IllicitZomboid = IllicitZomboid or {}

IllicitZomboid.Config = IllicitZomboid.Config or {
  ApiUrl = "https://your-api.example",
  ApiKey = "your_api_secret_here",
  AccountPrefix = "zomboid:",
  SurvivalDayReward = 5.0,
  ZombieKillReward = 0.1
}

local function log(message)
  print("[illicit] " .. tostring(message))
end

local function encode_string(value)
  return '"' .. tostring(value)
    :gsub("\\", "\\\\")
    :gsub('"', '\\"')
    :gsub("\n", "\\n")
    :gsub("\r", "\\r") .. '"'
end

local function encode_json(value)
  local kind = type(value)
  if kind == "table" then
    local parts = {}
    for key, child in pairs(value) do
      table.insert(parts, encode_string(key) .. ":" .. encode_json(child))
    end
    return "{" .. table.concat(parts, ",") .. "}"
  elseif kind == "number" or kind == "boolean" then
    return tostring(value)
  elseif value == nil then
    return "null"
  end
  return encode_string(value)
end

function IllicitZomboid.AccountId(player)
  if not player then return nil end
  if player.getSteamID then
    local ok, steamId = pcall(function() return player:getSteamID() end)
    if ok and steamId and tostring(steamId) ~= "" then return tostring(steamId) end
  end
  if player.getUsername then
    local ok, username = pcall(function() return player:getUsername() end)
    if ok and username and tostring(username) ~= "" then return IllicitZomboid.Config.AccountPrefix .. tostring(username) end
  end
  return nil
end

local function url_encode(value)
  return tostring(value):gsub("([^%w%-_%.~:])", function(char)
    return string.format("%%%02X", string.byte(char))
  end)
end

function IllicitZomboid.PostPrivate(path, payload, callback)
  local apiUrl = tostring(IllicitZomboid.Config.ApiUrl or ""):gsub("/+$", "")
  local apiKey = tostring(IllicitZomboid.Config.ApiKey or "")
  if apiUrl == "" or apiKey == "" then
    log("missing ApiUrl or ApiKey")
    if callback then callback(false, "missing_config") end
    return
  end

  local body = encode_json(payload or {})
  local headers = {
    ["Content-Type"] = "application/json",
    ["X-Api-Key"] = apiKey
  }

  if type(IllicitZomboid.PostJson) == "function" then
    return IllicitZomboid.PostJson(apiUrl .. path, body, headers, callback)
  end

  if type(sendHttpRequest) == "function" then
    return sendHttpRequest(apiUrl .. path, "POST", headers, body, callback)
  end

  log("no HTTP helper available; assign IllicitZomboid.PostJson")
  if callback then callback(false, "no_http_helper") end
end

function IllicitZomboid.GetPrivate(path, callback)
  local apiUrl = tostring(IllicitZomboid.Config.ApiUrl or ""):gsub("/+$", "")
  local apiKey = tostring(IllicitZomboid.Config.ApiKey or "")
  if apiUrl == "" or apiKey == "" then
    log("missing ApiUrl or ApiKey")
    if callback then callback(false, "missing_config") end
    return
  end

  local headers = {
    ["X-Api-Key"] = apiKey
  }

  if type(IllicitZomboid.GetJson) == "function" then
    return IllicitZomboid.GetJson(apiUrl .. path, headers, callback)
  end

  if type(sendHttpRequest) == "function" then
    return sendHttpRequest(apiUrl .. path, "GET", headers, "", callback)
  end

  log("no HTTP helper available; assign IllicitZomboid.GetJson")
  if callback then callback(false, "no_http_helper") end
end

function IllicitZomboid.RewardAccount(accountId, amount, reason, callback)
  return IllicitZomboid.PostPrivate("/api/private/add", {
    steam_id = tostring(accountId),
    amount = tonumber(amount),
    reason = reason or "zomboid_reward"
  }, callback)
end

function IllicitZomboid.RewardPlayer(player, amount, reason, callback)
  local accountId = IllicitZomboid.AccountId(player)
  if not accountId then
    log("could not resolve player account id")
    if callback then callback(false, "missing_account") end
    return
  end
  return IllicitZomboid.RewardAccount(accountId, amount, reason, callback)
end

function IllicitZomboid.GrantItem(player, itemId, quantity, source, callback)
  local accountId = IllicitZomboid.AccountId(player)
  if not accountId then
    log("could not resolve player account id")
    if callback then callback(false, "missing_account") end
    return
  end
  return IllicitZomboid.PostPrivate("/api/private/add-inventory-item", {
    steam_id = accountId,
    item_id = tostring(itemId),
    quantity = tonumber(quantity or 1),
    source = source or "zomboid_reward"
  }, callback)
end

function IllicitZomboid.GetBalance(player, callback)
  local accountId = IllicitZomboid.AccountId(player)
  if not accountId then
    log("could not resolve player account id")
    if callback then callback(false, "missing_account") end
    return
  end
  return IllicitZomboid.GetPrivate("/api/private/balance/" .. url_encode(accountId), callback)
end

function IllicitZomboid.MirrorBalance(player, setter, callback)
  return IllicitZomboid.GetBalance(player, function(ok, body, status)
    if ok and type(setter) == "function" then setter(player, body) end
    if callback then callback(ok, body, status) end
  end)
end

function IllicitZomboid.RewardSurvivalDay(player)
  return IllicitZomboid.RewardPlayer(player, IllicitZomboid.Config.SurvivalDayReward, "zomboid_survived_day")
end

function IllicitZomboid.RewardZombieKill(player)
  return IllicitZomboid.RewardPlayer(player, IllicitZomboid.Config.ZombieKillReward, "zomboid_zombie_kill")
end
