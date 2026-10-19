-- TTT and TTT2. TTTKarmaGivePenalty blocks the karma penalty when a hook
-- returns true, so this adapter never returns a value.
-- Roles use ply:GetRole(), with TTT2 subrole names when that method exists.

GarrysLock = GarrysLock or {}

local ROLE_NAMES = {
  [0] = "innocent",
  [1] = "traitor",
  [2] = "detective"
}

local function roleName(ply)
  if not IsValid(ply) or not ply:IsPlayer() then return "" end
  if ply.GetSubRoleData then
    local ok, data = pcall(ply.GetSubRoleData, ply)
    if ok and istable(data) and data.name then return string.sub(tostring(data.name), 1, 32) end
  end
  if not ply.GetRole then return "" end
  local ok, role = pcall(ply.GetRole, ply)
  if not ok then return "" end
  role = tonumber(role)
  if not role then return "" end
  return ROLE_NAMES[role] or ("role_" .. tostring(role))
end

local function winnerName(result)
  local id = tonumber(result)
  if WIN_TRAITOR and id == WIN_TRAITOR then return "traitor" end
  if WIN_INNOCENT and id == WIN_INNOCENT then return "innocent" end
  if WIN_TIMELIMIT and id == WIN_TIMELIMIT then return "timelimit" end
  if id == 2 then return "traitor" end
  if id == 3 then return "innocent" end
  if id == 4 then return "timelimit" end
  return "none"
end

local function assignRoles()
  local players = player.GetAll()
  for index = 1, #players do
    local ply = players[index]
    GarrysLock.Emit("role.assigned", ply, { role = roleName(ply) })
  end
end

GarrysLock.AddAdapter("ttt", function()
  if TTT2 ~= nil then return true end
  local folder = GarrysLock.GamemodeFolder()
  return folder == "terrortown" or folder == "ttt" or folder == "ttt2"
end, function()
  hook.Add("TTTPrepareRound", "GarrysLock.TTT.Prepare", function()
    GarrysLock.Emit("round.prepared", nil, {})
  end)

  hook.Add("TTTBeginRound", "GarrysLock.TTT.Begin", function()
    GarrysLock.Emit("round.started", nil, {})
    assignRoles()
  end)

  hook.Add("TTTEndRound", "GarrysLock.TTT.End", function(result)
    GarrysLock.Emit("round.ended", nil, { winner = winnerName(result), winnerid = tonumber(result) or 0 })
    assignRoles()
  end)

  hook.Add("TTTKarmaGivePenalty", "GarrysLock.TTT.Karma", function(ply, penalty, victim)
    GarrysLock.Emit("ttt.karma_penalty", ply, {
      penalty = math.floor(tonumber(penalty) or 0),
      victim = GarrysLock.SteamID(victim)
    })
  end)

  hook.Add("TTTBodyFound", "GarrysLock.TTT.Body", function(ply, dead)
    GarrysLock.Emit("ttt.body_found", ply, { victim = GarrysLock.SteamID(dead), role = roleName(dead) })
  end)

  hook.Add("TTTOrderedEquipment", "GarrysLock.TTT.Equipment", function(ply, equipment, isItem)
    local name = ""
    local kind = type(equipment)
    if kind == "string" then
      name = equipment
    elseif kind == "number" then
      name = tostring(equipment)
    end
    GarrysLock.Emit("ttt.equipment_ordered", ply, { equipment = string.sub(name, 1, 64), item = isItem == true })
  end)
end)
