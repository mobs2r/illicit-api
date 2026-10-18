-- Public server API. Custom gamemodes emit with one line:
--   GarrysLock.Emit("custom.my_event", ply, { score = 1 })
-- Listeners can also hook.Run("GarrysLock.Emit", name, ply, payload).

GarrysLock = GarrysLock or {}

GarrysLock.Api = CreateConVar("garrys_lock_api", "", FCVAR_PROTECTED, "CrabCoin API origin")
GarrysLock.Session = CreateConVar("garrys_lock_session", "", FCVAR_PROTECTED, "Locked Launch session ID")
GarrysLock.Token = CreateConVar("garrys_lock_token", "", FCVAR_PROTECTED, "One-session bridge token")
GarrysLock.ServerSecret = CreateConVar("garrys_lock_server_secret", "", FCVAR_PROTECTED, "Per-server secret issued once by Illicit. Stored on the server only as a hash.")

local KNOWN = {
  ["player.joined"] = true,
  ["player.left"] = true,
  ["player.spawned"] = true,
  ["player.died"] = true,
  ["player.killed"] = true,
  ["player.hurt"] = true,
  ["round.prepared"] = true,
  ["round.started"] = true,
  ["round.ended"] = true,
  ["role.assigned"] = true,
  ["team.changed"] = true,
  ["server.started"] = true
}

function GarrysLock.Configured()
  return GarrysLock.Api:GetString() ~= ""
    and GarrysLock.Session:GetString() ~= ""
    and GarrysLock.Token:GetString() ~= ""
end

function GarrysLock.Endpoint(path)
  return string.TrimRight(GarrysLock.Api:GetString(), "/")
    .. "/api/locked-launch/bridge/"
    .. GarrysLock.Session:GetString()
    .. (path or "")
end

function GarrysLock.ValidEvent(name)
  name = string.lower(tostring(name or ""))
  if KNOWN[name] then return true end
  if string.match(name, "^darkrp%.[a-z0-9_]+$") then return true end
  if string.match(name, "^ttt%.[a-z0-9_]+$") then return true end
  if string.match(name, "^custom%.[a-z0-9_]+$") then return true end
  return false
end

function GarrysLock.NeedsPlayer(name)
  if name == "darkrp.lockdown_started" or name == "darkrp.lockdown_ended" then return false end
  if name == "role.assigned" or name == "team.changed" then return true end
  if string.sub(name, 1, 7) == "player." then return true end
  if string.sub(name, 1, 7) == "darkrp." then return true end
  if string.sub(name, 1, 4) == "ttt." then return true end
  return false
end

function GarrysLock.Gamemode()
  if DarkRP ~= nil then return "darkrp" end
  if TTT2 ~= nil then return "ttt2" end
  local folder = ""
  if engine and engine.ActiveGamemode then
    folder = string.lower(tostring(engine.ActiveGamemode() or ""))
  end
  if folder == "terrortown" or folder == "ttt" then return "ttt" end
  if folder == "zombiesurvival" then return "zombiesurvival" end
  if folder == "deathrun" then return "deathrun" end
  if folder == "" then return "sandbox" end
  return string.sub(folder, 1, 32)
end

function GarrysLock.GamemodeFolder()
  if not engine or not engine.ActiveGamemode then return "" end
  return string.lower(string.sub(tostring(engine.ActiveGamemode() or ""), 1, 32))
end

function GarrysLock.SteamID(ply)
  if not IsValid(ply) or not ply:IsPlayer() or not ply.SteamID64 then return "" end
  local id = tostring(ply:SteamID64() or "")
  if not string.match(id, "^7656119%d%d%d%d%d%d%d%d%d%d$") then return "" end
  return id
end

function GarrysLock.TeamInfo(ply)
  local id = 0
  local name = ""
  if IsValid(ply) and ply.Team then
    id = tonumber(ply:Team()) or 0
    if team and team.GetName then name = tostring(team.GetName(id) or "") end
  end
  return id, string.sub(name, 1, 48)
end

function GarrysLock.SanitizePayload(payload)
  local clean = {}
  if not istable(payload) then return clean end
  local count = 0
  for key, value in pairs(payload) do
    if count >= 16 then break end
    local name = string.lower(tostring(key or ""))
    if string.match(name, "^[a-z][a-z0-9_]{0,31}$") and name ~= "gamemode" and name ~= "variant" and name ~= "steamid" then
      local kind = type(value)
      if kind == "boolean" then
        clean[name] = value
        count = count + 1
      elseif kind == "number" and value == value and value > -1e9 and value < 1e9 then
        clean[name] = value
        count = count + 1
      elseif kind == "string" then
        clean[name] = string.sub(value, 1, 80)
        count = count + 1
      end
    end
  end
  return clean
end

local recent = {}

function GarrysLock.SeenRecently(name, steamId, window)
  local key = name .. "\n" .. steamId
  local now = CurTime()
  local at = recent[key]
  if at and now - at < (window or 0.25) then return true end
  recent[key] = now
  return false
end

local emitting = false
local queuedFromHook = false

function GarrysLock.Emit(name, ply, payload)
  name = string.lower(tostring(name or ""))
  if not GarrysLock.ValidEvent(name) then return end
  if emitting then
    if GarrysLock.Enqueue then GarrysLock.Enqueue(name, ply, payload) end
    return
  end
  emitting = true
  queuedFromHook = false
  local ok, err = pcall(hook.Run, "GarrysLock.Emit", name, ply, payload)
  emitting = false
  if not ok then
    ErrorNoHalt("[Garrys Lock] Emit hook failed: " .. tostring(err) .. "\n")
    if not queuedFromHook and GarrysLock.Enqueue then GarrysLock.Enqueue(name, ply, payload) end
  end
end

hook.Add("GarrysLock.Emit", "GarrysLock.Queue", function(name, ply, payload)
  queuedFromHook = true
  if GarrysLock.Enqueue then GarrysLock.Enqueue(name, ply, payload) end
end)

function GarrysLock.AddAdapter(id, whenActive, register)
  GarrysLock.Adapters = GarrysLock.Adapters or {}
  GarrysLock.Adapters[#GarrysLock.Adapters + 1] = {
    id = id,
    whenActive = whenActive,
    register = register,
    loaded = false
  }
end

function GarrysLock.InstallAdapters()
  local adapters = GarrysLock.Adapters or {}
  for index = 1, #adapters do
    local adapter = adapters[index]
    if not adapter.loaded then
      local active = false
      local ok, result = pcall(adapter.whenActive)
      if ok and result == true then active = true end
      if active then
        adapter.loaded = true
        local registered, err = pcall(adapter.register)
        if not registered then
          adapter.loaded = false
          ErrorNoHalt("[Garrys Lock] Adapter " .. tostring(adapter.id) .. " failed: " .. tostring(err) .. "\n")
        end
      end
    end
  end
end
