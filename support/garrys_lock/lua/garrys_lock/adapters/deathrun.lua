-- Arizard Deathrun, verified from gamemode/roundsystem/sv_round.lua and
-- gamemode/init.lua. DeathrunShouldMapSwitch and DeathrunFallDamage change
-- gameplay when a hook returns a value, so this adapter does not hook them.

GarrysLock = GarrysLock or {}

GarrysLock.AddAdapter("deathrun", function()
  if DR ~= nil then return true end
  return GarrysLock.GamemodeFolder() == "deathrun"
end, function()
  hook.Add("DeathrunBeginPrep", "GarrysLock.Deathrun.Prep", function()
    GarrysLock.Emit("round.prepared", nil, {})
  end)

  hook.Add("DeathrunBeginActive", "GarrysLock.Deathrun.Active", function()
    GarrysLock.Emit("round.started", nil, {})
  end)

  hook.Add("DeathrunRoundWin", "GarrysLock.Deathrun.Win", function(winteam)
    local winner = "stalemate"
    local id = tonumber(winteam) or 0
    if WIN_RUNNER and id == WIN_RUNNER then
      winner = "runner"
    elseif WIN_DEATH and id == WIN_DEATH then
      winner = "death"
    elseif id == 1 then
      winner = "stalemate"
    end
    GarrysLock.Emit("round.ended", nil, { winner = winner, winnerid = id })
  end)

  hook.Add("DeathrunPlayerDeath", "GarrysLock.Deathrun.Death", function(ply, inflictor, attacker)
    -- Fills trap deaths that call this hook. PlayerDeath dedupes the rest.
    GarrysLock.EmitDeath(ply, inflictor, attacker, nil, false)
  end)

  hook.Add("DeathrunPlayerFinishMap", "GarrysLock.Deathrun.Finish", function(ply)
    GarrysLock.Emit("custom.deathrun_finish", ply, {})
  end)
end)
