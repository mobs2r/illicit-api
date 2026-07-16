-- Generic Illicit API Lua client.
--
-- This module is runtime-agnostic: pass a post_json function that knows how to
-- perform HTTP in your server environment. Keep the API key server-side only.

local IllicitApi = {}
IllicitApi.__index = IllicitApi

local function encode_string(value)
  return '"' .. tostring(value)
    :gsub('\\', '\\\\')
    :gsub('"', '\\"')
    :gsub('\n', '\\n')
    :gsub('\r', '\\r') .. '"'
end

local function encode_json(value)
  local value_type = type(value)
  if value_type == "table" then
    local parts = {}
    for key, child in pairs(value) do
      table.insert(parts, encode_string(key) .. ":" .. encode_json(child))
    end
    return "{" .. table.concat(parts, ",") .. "}"
  elseif value_type == "number" or value_type == "boolean" then
    return tostring(value)
  elseif value == nil then
    return "null"
  end
  return encode_string(value)
end

function IllicitApi.new(config)
  config = config or {}
  assert(config.api_url and config.api_url ~= "", "Missing Illicit API URL")
  assert(config.api_key and config.api_key ~= "", "Missing Illicit API key")
  assert(type(config.post_json) == "function", "Missing post_json callback")
  local self = setmetatable({}, IllicitApi)
  self.api_url = config.api_url:gsub("/+$", "")
  self.api_key = config.api_key
  self.post_json = config.post_json
  self.get_json = config.get_json
  return self
end

function IllicitApi:request(path, payload, callback)
  local headers = {
    ["Content-Type"] = "application/json",
    ["X-Api-Key"] = self.api_key
  }
  return self.post_json(self.api_url .. path, encode_json(payload or {}), headers, callback)
end

function IllicitApi:get(path, callback)
  local headers = {
    ["X-Api-Key"] = self.api_key
  }
  if type(self.get_json) ~= "function" then
    if callback then callback(false, "missing_get_json") end
    return nil
  end
  return self.get_json(self.api_url .. path, headers, callback)
end

function IllicitApi:get_balance(account_id, callback)
  local safe_id = tostring(account_id):gsub("([^%w%-%_%.%:])", function(char)
    return string.format("%%%02X", string.byte(char))
  end)
  return self:get("/api/private/balance/" .. safe_id, callback)
end

function IllicitApi:add_coins(account_id, amount, reason, callback)
  return self:request("/api/private/add", {
    steam_id = tostring(account_id),
    amount = tonumber(amount),
    reason = reason or "server_reward"
  }, callback)
end

function IllicitApi:deduct_coins(account_id, amount, reason, callback)
  return self:request("/api/private/deduct", {
    steam_id = tostring(account_id),
    amount = tonumber(amount),
    reason = reason or "server_deduct"
  }, callback)
end

function IllicitApi:add_inventory_item(account_id, item_id, quantity, source, callback)
  return self:request("/api/private/add-inventory-item", {
    steam_id = tostring(account_id),
    item_id = tostring(item_id),
    quantity = tonumber(quantity or 1),
    source = source or "server_reward"
  }, callback)
end

return IllicitApi
