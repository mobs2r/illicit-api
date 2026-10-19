-- Bridge client. Polls lock state and the opted-in SteamID list.

GarrysLock = GarrysLock or {}

GarrysLock.Active = false
GarrysLock.HasEnd = false
GarrysLock.Remaining = 0
GarrysLock.SyncState = "pending"
GarrysLock.RulesLabel = ""
GarrysLock.LastLabel = ""

local function shorten(value, limit)
  value = tostring(value or "")
  if #value <= limit then return value end
  return string.sub(value, 1, limit)
end

local function actionMark(action, minutes)
  local sign = action == "remove_time" and "-" or "+"
  return sign .. tostring(tonumber(minutes) or 0) .. "m"
end

function GarrysLock.DescribeRules(rules)
  if not istable(rules) or #rules == 0 then return "" end
  local parts = {}
  local limit = math.min(#rules, 3)
  for index = 1, limit do
    local rule = rules[index]
    if istable(rule) then
      parts[#parts + 1] = tostring(rule.event or "event") .. " " .. actionMark(rule.action, rule.minutes)
    end
  end
  local label = tostring(#rules) .. " rules"
  if #parts > 0 then label = label .. " · " .. table.concat(parts, ", ") end
  if #rules > limit then label = label .. " …" end
  return shorten(label, 140)
end

local CONSEQUENCE_STATUS = {
  applied = "applied",
  pending_approval = "awaiting approval",
  applying = "applying",
  apply_unknown = "unconfirmed",
  failed = "failed",
  skipped = "skipped",
  rejected = "rejected"
}

function GarrysLock.DescribeConsequence(row)
  if not istable(row) or not row.action then return "" end
  local status = CONSEQUENCE_STATUS[tostring(row.status or "")] or tostring(row.status or "")
  local label = actionMark(row.action, row.minutes) .. " " .. status
  if row.event then label = tostring(row.event) .. " " .. label end
  return shorten(label, 100)
end

function GarrysLock.Broadcast(target)
  net.Start("GarrysLock.Timer")
  net.WriteBool(GarrysLock.Active == true)
  net.WriteBool(GarrysLock.HasEnd == true)
  net.WriteUInt(math.max(0, math.floor(tonumber(GarrysLock.Remaining) or 0)), 32)
  net.WriteString(shorten(GarrysLock.SyncState or "pending", 32))
  net.WriteString(shorten(GarrysLock.RulesLabel or "", 160))
  net.WriteString(shorten(GarrysLock.LastLabel or "", 120))
  if IsValid(target) then net.Send(target) else net.Broadcast() end
end

function GarrysLock.Poll()
  if not GarrysLock.Configured() then return end
  HTTP({
    url = GarrysLock.Endpoint(""),
    method = "GET",
    headers = {
      ["X-Garrys-Lock-Token"] = GarrysLock.Token:GetString(),
      ["X-Garrys-Lock-Secret"] = string.sub(GarrysLock.ServerSecret:GetString(), 1, 200),
      ["X-Garrys-Lock-Hostname"] = string.sub(GetHostName() or "", 1, 80)
    },
    success = function(code, body)
      if code < 200 or code >= 300 then
        ErrorNoHalt("[Garrys Lock] Timer returned HTTP " .. tostring(code) .. "\n")
        return
      end
      local response = util.JSONToTable(body or "") or {}
      local state = response.session or {}
      local endValue = state.chasterEndsAt or state.endsAt
      GarrysLock.HasEnd = endValue ~= nil and endValue ~= ""
      GarrysLock.Remaining = tonumber(state.chasterRemainingSeconds or state.remainingSeconds) or 0
      GarrysLock.Active = state.active == true
      GarrysLock.SyncState = tostring(state.syncState or state.remoteStatus or "pending")
      GarrysLock.SetOptedIn(response.optedIn or {})
      GarrysLock.RulesLabel = GarrysLock.DescribeRules(response.rules or state.rules)
      GarrysLock.LastLabel = GarrysLock.DescribeConsequence(response.lastConsequence)
      GarrysLock.Broadcast()
    end,
    failed = function(message)
      ErrorNoHalt("[Garrys Lock] Timer failed: " .. tostring(message) .. "\n")
    end
  })
end

timer.Create("GarrysLock.Poll", 5, 0, function()
  GarrysLock.Poll()
end)

timer.Create("GarrysLock.Countdown", 1, 0, function()
  if GarrysLock.Active and GarrysLock.HasEnd and GarrysLock.Remaining > 0 then
    GarrysLock.Remaining = GarrysLock.Remaining - 1
  end
end)

hook.Add("Initialize", "GarrysLock.Start", function()
  timer.Simple(1, function()
    GarrysLock.InstallAdapters()
    GarrysLock.Poll()
    GarrysLock.Emit("server.started", nil, {
      map = game.GetMap() or "",
      hostname = string.sub(GetHostName() or "", 1, 80)
    })
  end)
end)

hook.Add("InitPostEntity", "GarrysLock.AdaptersLate", function()
  GarrysLock.InstallAdapters()
end)

hook.Add("PlayerInitialSpawn", "GarrysLock.SyncJoin", function(ply)
  timer.Simple(1, function()
    if IsValid(ply) then GarrysLock.Broadcast(ply) end
  end)
end)
