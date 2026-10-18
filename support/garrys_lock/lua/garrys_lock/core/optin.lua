-- Opt-in allowlist. Player events are kept until the bridge poll returns the
-- session's SteamIDs, then dropped unless that player opted in.

GarrysLock = GarrysLock or {}
GarrysLock.Opted = GarrysLock.Opted or {}
GarrysLock.OptInKnown = false

function GarrysLock.SetOptedIn(list)
  local nextSet = {}
  if istable(list) then
    for index = 1, #list do
      local id = tostring(list[index] or "")
      if string.match(id, "^7656119%d%d%d%d%d%d%d%d%d%d$") then
        nextSet[id] = true
      end
    end
  end
  GarrysLock.Opted = nextSet
  GarrysLock.OptInKnown = true
end

function GarrysLock.IsOptedIn(steamId)
  return GarrysLock.Opted[tostring(steamId or "")] == true
end

function GarrysLock.OptInCount()
  local count = 0
  for _ in pairs(GarrysLock.Opted) do count = count + 1 end
  return count
end
