-- Batched event queue. Each event has an id. Transport failures retry with
-- exponential backoff. The server dedupes ids, so a retry cannot double-apply.

GarrysLock = GarrysLock or {}

local queue = {}
local flushing = false
local failStreak = 0
local nextFlush = 0
local sequence = 0

local function eventId()
  sequence = sequence + 1
  return string.format("%d-%d-%d", os.time(), sequence, math.random(100000, 999999))
end

local function drop(id)
  for index = #queue, 1, -1 do
    if queue[index].id == id then table.remove(queue, index) end
  end
end

function GarrysLock.Enqueue(name, ply, payload)
  if not GarrysLock.Configured() or not GarrysLock.ValidEvent(name) then return end
  local steamId = GarrysLock.SteamID(ply)
  local scoped = GarrysLock.NeedsPlayer(name)
  if string.sub(name, 1, 7) == "custom." then scoped = steamId ~= "" end
  if not scoped then steamId = "" end
  if scoped and steamId == "" then return end
  if (name == "player.died" or name == "player.killed") and GarrysLock.SeenRecently(name, steamId, 0.25) then return end
  if name == "player.hurt" and GarrysLock.SeenRecently(name, steamId, 5) then return end
  if #queue >= 200 then table.remove(queue, 1) end
  local body = GarrysLock.SanitizePayload(payload)
  local teamId, teamName = GarrysLock.TeamInfo(ply)
  if scoped and body.team == nil then body.team = teamName end
  if scoped and body.teamid == nil then body.teamid = teamId end
  queue[#queue + 1] = {
    id = eventId(),
    event = name,
    steamId = steamId,
    payload = body,
    at = os.time(),
    queuedAt = CurTime(),
    scoped = scoped
  }
end

local function readyBatch()
  local batch = {}
  local now = CurTime()
  for index = 1, #queue do
    local event = queue[index]
    local include = false
    if event.scoped then
      if GarrysLock.OptInKnown then
        if GarrysLock.IsOptedIn(event.steamId) then
          include = true
        else
          event.drop = true
        end
      elseif now - event.queuedAt > 30 then
        event.drop = true
      end
    else
      include = true
    end
    if include then
      batch[#batch + 1] = event
      if #batch >= 20 then break end
    end
  end
  for index = #queue, 1, -1 do
    if queue[index].drop then table.remove(queue, index) end
  end
  return batch
end

local function applyResults(batch, body)
  local parsed = util.JSONToTable(body or "") or {}
  local results = parsed.results
  if not istable(results) then
    for index = 1, #batch do drop(batch[index].id) end
    return
  end
  local handled = {}
  for index = 1, #results do
    local row = results[index]
    if istable(row) and row.id then
      handled[tostring(row.id)] = true
      drop(tostring(row.id))
    end
  end
  for index = 1, #batch do
    if not handled[batch[index].id] then drop(batch[index].id) end
  end
end

function GarrysLock.Flush()
  if flushing or not GarrysLock.Configured() then return end
  if CurTime() < nextFlush then return end
  local batch = readyBatch()
  if #batch == 0 then return end
  flushing = true
  local events = {}
  for index = 1, #batch do
    local event = batch[index]
    events[index] = {
      id = event.id,
      event = event.event,
      steamId = event.steamId,
      payload = event.payload,
      at = event.at
    }
  end
  HTTP({
    url = GarrysLock.Endpoint("/events"),
    method = "POST",
    headers = {
      ["X-Garrys-Lock-Token"] = GarrysLock.Token:GetString(),
      ["X-Garrys-Lock-Secret"] = string.sub(GarrysLock.ServerSecret:GetString(), 1, 200),
      ["X-Garrys-Lock-Hostname"] = string.sub(GetHostName() or "", 1, 80),
      ["Content-Type"] = "application/json"
    },
    body = util.TableToJSON({
      gamemode = GarrysLock.Gamemode(),
      variant = GarrysLock.GamemodeFolder(),
      events = events
    }),
    success = function(code, body)
      flushing = false
      if code == 409 then
        queue = {}
        return
      end
      if code < 200 or code >= 300 then
        failStreak = math.min(failStreak + 1, 6)
        nextFlush = CurTime() + math.min(60, 2 ^ failStreak)
        ErrorNoHalt("[Garrys Lock] Event batch HTTP " .. tostring(code) .. "\n")
        return
      end
      failStreak = 0
      nextFlush = 0
      applyResults(batch, body)
    end,
    failed = function(message)
      flushing = false
      failStreak = math.min(failStreak + 1, 6)
      nextFlush = CurTime() + math.min(60, 2 ^ failStreak)
      ErrorNoHalt("[Garrys Lock] Event batch failed: " .. tostring(message) .. "\n")
    end
  })
end

timer.Create("GarrysLock.Flush", 2, 0, function()
  GarrysLock.Flush()
end)
