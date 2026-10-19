-- Base hooks. Callbacks must not return: a returned value stops later hooks.

GarrysLock = GarrysLock or {}
GarrysLock.Headshots = GarrysLock.Headshots or {}

local function weaponClass(inflictor, attacker, dmg)
  local ent = nil
  if IsValid(inflictor) then ent = inflictor end
  if not IsValid(ent) and dmg and dmg.GetInflictor then
    local fromDamage = dmg:GetInflictor()
    if IsValid(fromDamage) then ent = fromDamage end
  end
  if IsValid(ent) and ent.IsWeapon and ent:IsWeapon() and ent.GetClass then
    return string.sub(tostring(ent:GetClass() or ""), 1, 64)
  end
  if IsValid(ent) and ent.GetClass then
    local class = tostring(ent:GetClass() or "")
    if class ~= "" and class ~= "player" and class ~= "worldspawn" then
      return string.sub(class, 1, 64)
    end
  end
  if IsValid(attacker) and attacker:IsPlayer() and attacker.GetActiveWeapon then
    local weapon = attacker:GetActiveWeapon()
    if IsValid(weapon) and weapon.GetClass then
      return string.sub(tostring(weapon:GetClass() or ""), 1, 64)
    end
  end
  return ""
end

local function attackerId(attacker)
  if IsValid(attacker) and attacker:IsPlayer() then
    local id = GarrysLock.SteamID(attacker)
    if id ~= "" then return id end
  end
  return "world"
end

function GarrysLock.EmitDeath(victim, inflictor, attacker, dmg, silent)
  if not IsValid(victim) or not victim:IsPlayer() then return end
  local teamId, teamName = GarrysLock.TeamInfo(victim)
  local payload = {
    weapon = weaponClass(inflictor, attacker, dmg),
    headshot = GarrysLock.Headshots[victim] ~= nil and CurTime() - GarrysLock.Headshots[victim] < 1.5,
    attacker = attackerId(attacker),
    team = teamName,
    teamid = teamId,
    silent = silent == true
  }
  GarrysLock.Emit("player.died", victim, payload)
  if IsValid(attacker) and attacker:IsPlayer() and attacker ~= victim then
    local attackerTeam, attackerTeamName = GarrysLock.TeamInfo(attacker)
    GarrysLock.Emit("player.killed", attacker, {
      weapon = payload.weapon,
      headshot = payload.headshot,
      victim = GarrysLock.SteamID(victim),
      team = attackerTeamName,
      teamid = attackerTeam
    })
  end
end

GarrysLock.AddAdapter("base", function()
  return true
end, function()
  hook.Add("ScalePlayerDamage", "GarrysLock.Headshot", function(ply, hitgroup)
    if hitgroup == HITGROUP_HEAD and IsValid(ply) then
      GarrysLock.Headshots[ply] = CurTime()
    end
  end)

  hook.Add("PlayerInitialSpawn", "GarrysLock.Joined", function(ply)
    timer.Simple(1, function()
      if not IsValid(ply) then return end
      local teamId, teamName = GarrysLock.TeamInfo(ply)
      GarrysLock.Emit("player.joined", ply, { name = string.sub(ply:Nick() or "", 1, 64), team = teamName, teamid = teamId })
    end)
  end)

  hook.Add("PlayerSpawn", "GarrysLock.Spawned", function(ply)
    if IsValid(ply) then
      local teamId, teamName = GarrysLock.TeamInfo(ply)
      GarrysLock.Emit("player.spawned", ply, { team = teamName, teamid = teamId })
    end
  end)

  hook.Add("DoPlayerDeath", "GarrysLock.Died", function(ply, attacker, dmg)
    local inflictor = nil
    if dmg and dmg.GetInflictor then inflictor = dmg:GetInflictor() end
    GarrysLock.EmitDeath(ply, inflictor, attacker, dmg, false)
  end)

  hook.Add("PlayerDeath", "GarrysLock.DiedFallback", function(victim, inflictor, attacker)
    GarrysLock.EmitDeath(victim, inflictor, attacker, nil, false)
  end)

  hook.Add("PlayerSilentDeath", "GarrysLock.SilentDeath", function(ply)
    GarrysLock.EmitDeath(ply, nil, nil, nil, true)
  end)

  hook.Add("PlayerHurt", "GarrysLock.Hurt", function(victim, attacker, healthRemaining, damageTaken)
    local damage = tonumber(damageTaken) or 0
    if damage > 0 and IsValid(victim) then
      GarrysLock.Emit("player.hurt", victim, {
        damage = math.floor(damage),
        health = math.max(0, math.floor(tonumber(healthRemaining) or 0)),
        attacker = attackerId(attacker),
        weapon = weaponClass(nil, attacker, nil)
      })
    end
  end)

  hook.Add("PlayerDisconnected", "GarrysLock.Left", function(ply)
    local teamId, teamName = GarrysLock.TeamInfo(ply)
    GarrysLock.Emit("player.left", ply, { name = string.sub(IsValid(ply) and ply:Nick() or "", 1, 64), team = teamName, teamid = teamId })
    GarrysLock.Headshots[ply] = nil
  end)

  hook.Add("OnPlayerChangedTeam", "GarrysLock.Team", function(ply, oldTeam, newTeam)
    local oldId = tonumber(oldTeam) or 0
    local newId = tonumber(newTeam) or 0
    local oldName = team and team.GetName and tostring(team.GetName(oldId) or "") or ""
    local newName = team and team.GetName and tostring(team.GetName(newId) or "") or ""
    GarrysLock.Emit("team.changed", ply, {
      from = string.sub(oldName, 1, 48),
      to = string.sub(newName, 1, 48),
      fromid = oldId,
      toid = newId,
      team = string.sub(newName, 1, 48),
      teamid = newId
    })
  end)
end)
