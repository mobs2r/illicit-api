-- DarkRP and DarkRP-derived modes (StarWarsRP, MilitaryRP, and others that
-- leave the DarkRP global in place). playerWalletChanged's return value
-- replaces the wallet total, so these callbacks never return.

GarrysLock = GarrysLock or {}

local function jobName(teamId)
  local id = tonumber(teamId) or 0
  if RPExtraTeams and RPExtraTeams[id] and RPExtraTeams[id].name then
    return string.sub(tostring(RPExtraTeams[id].name), 1, 48)
  end
  if team and team.GetName then return string.sub(tostring(team.GetName(id) or ""), 1, 48) end
  return ""
end

local function nick(ply)
  if IsValid(ply) and ply.Nick then return string.sub(tostring(ply:Nick() or ""), 1, 48) end
  return ""
end

GarrysLock.AddAdapter("darkrp", function()
  return DarkRP ~= nil
end, function()
  hook.Add("playerArrested", "GarrysLock.DarkRP.Arrested", function(ply, time, actor)
    GarrysLock.Emit("darkrp.arrested", ply, { seconds = math.floor(tonumber(time) or 0), actor = nick(actor) })
  end)

  hook.Add("playerUnArrested", "GarrysLock.DarkRP.UnArrested", function(ply, actor)
    GarrysLock.Emit("darkrp.unarrested", ply, { actor = nick(actor) })
  end)

  hook.Add("playerWanted", "GarrysLock.DarkRP.Wanted", function(ply, actor, reason)
    GarrysLock.Emit("darkrp.wanted", ply, { actor = nick(actor), reason = string.sub(tostring(reason or ""), 1, 80) })
  end)

  hook.Add("playerUnWanted", "GarrysLock.DarkRP.UnWanted", function(ply, actor)
    GarrysLock.Emit("darkrp.unwanted", ply, { actor = nick(actor) })
  end)

  hook.Add("OnPlayerChangedTeam", "GarrysLock.DarkRP.Job", function(ply, before, after)
    GarrysLock.Emit("darkrp.job_changed", ply, {
      ["from"] = jobName(before),
      ["to"] = jobName(after),
      team = jobName(after),
      teamid = tonumber(after) or 0
    })
  end)

  hook.Add("playerWalletChanged", "GarrysLock.DarkRP.Wallet", function(ply, amount, wallet)
    GarrysLock.Emit("darkrp.wallet_changed", ply, {
      amount = math.floor(tonumber(amount) or 0),
      wallet = math.floor(tonumber(wallet) or 0)
    })
  end)

  hook.Add("onPlayerDemoted", "GarrysLock.DarkRP.Demoted", function(source, target, reason)
    local subject = IsValid(target) and target or source
    GarrysLock.Emit("darkrp.demoted", subject, { actor = nick(source), reason = string.sub(tostring(reason or ""), 1, 80) })
  end)

  hook.Add("onHitCompleted", "GarrysLock.DarkRP.HitDone", function(hitman, target, customer)
    GarrysLock.Emit("darkrp.hit_completed", hitman, { target = nick(target), customer = nick(customer) })
  end)

  hook.Add("onHitFailed", "GarrysLock.DarkRP.HitFailed", function(hitman, target, reason)
    GarrysLock.Emit("darkrp.hit_failed", hitman, { target = nick(target), reason = string.sub(tostring(reason or ""), 1, 80) })
  end)

  hook.Add("lockdownStarted", "GarrysLock.DarkRP.LockdownOn", function()
    GarrysLock.Emit("darkrp.lockdown_started", nil, {})
  end)

  hook.Add("lockdownEnded", "GarrysLock.DarkRP.LockdownOff", function()
    GarrysLock.Emit("darkrp.lockdown_ended", nil, {})
  end)

  hook.Add("playerStarved", "GarrysLock.DarkRP.Starved", function(ply)
    GarrysLock.Emit("darkrp.starved", ply, {})
  end)
end)
