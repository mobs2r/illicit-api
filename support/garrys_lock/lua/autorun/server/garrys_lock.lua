if not SERVER then return end

AddCSLuaFile("autorun/client/garrys_lock_hud.lua")
util.AddNetworkString("GarrysLock.Timer")

local api = CreateConVar("garrys_lock_api", "", FCVAR_PROTECTED, "CrabCoin API origin")
local session = CreateConVar("garrys_lock_session", "", FCVAR_PROTECTED, "Locked Launch session ID")
local token = CreateConVar("garrys_lock_token", "", FCVAR_PROTECTED, "One-session bridge token")
local remaining = 0
local active = false
local hasEnd = false
local syncState = "pending"

local function endpoint(path)
  return string.TrimRight(api:GetString(), "/") .. "/api/locked-launch/bridge/" .. session:GetString() .. (path or "")
end

local function configured()
  return api:GetString() ~= "" and session:GetString() ~= "" and token:GetString() ~= ""
end

local function broadcastTimer(target)
  net.Start("GarrysLock.Timer")
  net.WriteBool(active)
  net.WriteBool(hasEnd)
  net.WriteUInt(math.max(0, math.floor(remaining)), 32)
  net.WriteString(string.sub(syncState or "pending", 1, 32))
  if IsValid(target) then net.Send(target) else net.Broadcast() end
end

local function postEvent(eventType, payload)
  if not configured() then return end
  HTTP({
    url = endpoint("/events"),
    method = "POST",
    headers = {
      ["X-Garrys-Lock-Token"] = token:GetString(),
      ["Content-Type"] = "application/json"
    },
    body = util.TableToJSON({ eventType = eventType, payload = payload or {} }),
    failed = function(message) ErrorNoHalt("[Garrys Lock] Event failed: " .. tostring(message) .. "\n") end
  })
end

local function pollTimer()
  if not configured() then return end
  HTTP({
    url = endpoint(),
    method = "GET",
    headers = { ["X-Garrys-Lock-Token"] = token:GetString() },
    success = function(code, body)
      if code < 200 or code >= 300 then
        ErrorNoHalt("[Garrys Lock] Timer returned HTTP " .. tostring(code) .. "\n")
        return
      end
      local response = util.JSONToTable(body or "") or {}
      local state = response.session or {}
      local endValue = state.chasterEndsAt or state.endsAt
      hasEnd = endValue ~= nil and endValue ~= ""
      remaining = tonumber(state.chasterRemainingSeconds or state.remainingSeconds) or 0
      active = state.active == true
      syncState = tostring(state.syncState or state.remoteStatus or "pending")
      broadcastTimer()
    end,
    failed = function(message) ErrorNoHalt("[Garrys Lock] Timer failed: " .. tostring(message) .. "\n") end
  })
end

timer.Create("GarrysLock.Poll", 5, 0, pollTimer)
timer.Create("GarrysLock.Countdown", 1, 0, function()
  if active and hasEnd and remaining > 0 then remaining = remaining - 1 end
end)

hook.Add("Initialize", "GarrysLock.Start", function()
  timer.Simple(1, pollTimer)
  postEvent("server.started", { map = game.GetMap(), hostname = GetHostName() })
end)

hook.Add("PlayerInitialSpawn", "GarrysLock.Join", function(ply)
  timer.Simple(1, function() if IsValid(ply) then broadcastTimer(ply) end end)
  postEvent("player.joined", { steamId = ply:SteamID64(), name = ply:Nick() })
end)

hook.Add("PlayerDisconnected", "GarrysLock.Left", function(ply)
  postEvent("player.left", { steamId = ply:SteamID64(), name = ply:Nick() })
end)

hook.Add("PlayerDeath", "GarrysLock.Death", function(victim, inflictor, attacker)
  postEvent("player.death", {
    victim = IsValid(victim) and victim:SteamID64() or "",
    attacker = IsValid(attacker) and attacker:IsPlayer() and attacker:SteamID64() or "world"
  })
end)
