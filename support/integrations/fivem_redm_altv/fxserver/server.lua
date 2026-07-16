local apiUrl = GetConvar("illicit_api_url", "https://illicit.up.railway.app"):gsub("/+$", "")
local apiKey = GetConvar("illicit_api_key", "")
local accountPrefix = GetConvar("illicit_account_prefix", "fivem:")
local mirrorFramework = GetConvar("illicit_mirror_framework", "none")
local mirrorAccount = GetConvar("illicit_mirror_account", "money")

local function log(message)
  print(("[illicit] %s"):format(message))
end

local function urlEncode(value)
  return tostring(value):gsub("([^%w%-_%.~:])", function(char)
    return string.format("%%%02X", string.byte(char))
  end)
end

local function playerAccountId(source)
  local identifiers = GetPlayerIdentifiers(source)
  for _, identifier in ipairs(identifiers) do
    if identifier:sub(1, 6) == "steam:" then
      local hex = identifier:sub(7)
      return tostring(tonumber(hex, 16))
    end
  end
  for _, identifier in ipairs(identifiers) do
    if identifier:sub(1, 8) == "license:" then
      return accountPrefix .. identifier:sub(9)
    end
  end
  return accountPrefix .. tostring(source)
end

local function decodeJson(body)
  if not body or body == "" then return nil end
  local ok, decoded = pcall(json.decode, body)
  if ok then return decoded end
  return nil
end

local function postPrivate(path, payload, callback)
  if apiUrl == "" or apiKey == "" then
    log("missing illicit_api_url or illicit_api_key")
    if callback then callback(false, "missing_config") end
    return
  end

  PerformHttpRequest(apiUrl .. path, function(status, body)
    local ok = status >= 200 and status < 300
    if not ok then log(("API error %s: %s"):format(status, body or "")) end
    if callback then callback(ok, body, status) end
  end, "POST", json.encode(payload), {
    ["Content-Type"] = "application/json",
    ["X-Api-Key"] = apiKey
  })
end

local function getPrivate(path, callback)
  if apiUrl == "" or apiKey == "" then
    log("missing illicit_api_url or illicit_api_key")
    if callback then callback(false, "missing_config") end
    return
  end

  PerformHttpRequest(apiUrl .. path, function(status, body)
    local ok = status >= 200 and status < 300
    if not ok then log(("API error %s: %s"):format(status, body or "")) end
    if callback then callback(ok, decodeJson(body), status, body) end
  end, "GET", "", {
    ["X-Api-Key"] = apiKey
  })
end

local function mirrorToFramework(source, balance)
  local amount = tonumber(balance or 0) or 0
  if mirrorFramework == "esx" and exports["es_extended"] then
    local xPlayer = exports["es_extended"]:getSharedObject().GetPlayerFromId(source)
    if xPlayer and xPlayer.setAccountMoney then xPlayer.setAccountMoney(mirrorAccount, amount) end
  elseif mirrorFramework == "qbcore" and exports["qb-core"] then
    local QBCore = exports["qb-core"]:GetCoreObject()
    local player = QBCore.Functions.GetPlayer(source)
    if player and player.Functions and player.Functions.SetMoney then player.Functions.SetMoney(mirrorAccount, amount, "illicit_sync") end
  elseif mirrorFramework == "vorp" and exports.vorp_core then
    local core = exports.vorp_core:GetCore()
    if core and core.getUser then
      local user = core.getUser(source)
      if user and user.getUsedCharacter and user.getUsedCharacter.setMoney then user.getUsedCharacter.setMoney(amount) end
    end
  end
end

function IllicitAddCoins(source, amount, reason, callback)
  postPrivate("/api/private/add", {
    steam_id = playerAccountId(source),
    amount = tonumber(amount),
    reason = reason or "fivem_reward"
  }, callback)
end

function IllicitGetBalance(source, callback)
  local accountId = playerAccountId(source)
  getPrivate("/api/private/balance/" .. urlEncode(accountId), function(ok, data, status, raw)
    if callback then callback(ok, data, status, raw) end
  end)
end

function IllicitSyncBalance(source, callback)
  IllicitGetBalance(source, function(ok, data, status, raw)
    if ok and data then mirrorToFramework(source, data.balance) end
    if callback then callback(ok, data, status, raw) end
  end)
end

function IllicitDeductCoins(source, amount, reason, callback)
  postPrivate("/api/private/deduct", {
    steam_id = playerAccountId(source),
    amount = tonumber(amount),
    reason = reason or "fivem_deduct"
  }, callback)
end

RegisterNetEvent("illicit:add", function(target, amount, reason)
  IllicitAddCoins(target or source, amount, reason)
end)

RegisterNetEvent("illicit:deduct", function(target, amount, reason)
  IllicitDeductCoins(target or source, amount, reason)
end)

RegisterNetEvent("illicit:sync", function(target)
  IllicitSyncBalance(target or source)
end)

AddEventHandler("playerJoining", function()
  local src = source
  SetTimeout(3500, function() IllicitSyncBalance(src) end)
end)

exports("AddCoins", IllicitAddCoins)
exports("DeductCoins", IllicitDeductCoins)
exports("GetBalance", IllicitGetBalance)
exports("SyncBalance", IllicitSyncBalance)

RegisterCommand("illicit_test_reward", function(source)
  if source <= 0 then return end
  IllicitAddCoins(source, 1.0, "fivem_test_reward", function(ok)
    if ok then log(("test reward sent for %s"):format(GetPlayerName(source))) end
  end)
end, false)

RegisterCommand("illicit_sync", function(source)
  if source <= 0 then return end
  IllicitSyncBalance(source, function(ok, data)
    if ok and data then log(("synced %s to %.3f"):format(GetPlayerName(source), tonumber(data.balance or 0) or 0)) end
  end)
end, false)
