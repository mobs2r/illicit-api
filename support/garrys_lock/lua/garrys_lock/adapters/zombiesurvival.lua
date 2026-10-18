-- JetBoom Zombie Survival. Verified gamemode.Call sites: SetWaveActive,
-- EndRound, PostEndRound, OnWaveStateChanged. EndRound's gamemode function
-- must still run, so this hook never returns a value.

GarrysLock = GarrysLock or {}

local function winnerName(winner)
  local id = tonumber(winner)
  if TEAM_HUMAN and id == TEAM_HUMAN then return "human" end
  if TEAM_UNDEAD and id == TEAM_UNDEAD then return "undead" end
  return tostring(id or "")
end

GarrysLock.AddAdapter("zombiesurvival", function()
  if GarrysLock.GamemodeFolder() == "zombiesurvival" then return true end
  return GAMEMODE and GAMEMODE.ZombieClasses ~= nil
end, function()
  hook.Add("SetWaveActive", "GarrysLock.ZS.Wave", function(active)
    if active == true then
      local wave = 0
      if GAMEMODE and GAMEMODE.GetWave then wave = tonumber(GAMEMODE:GetWave()) or 0 end
      GarrysLock.Emit("round.started", nil, { wave = wave })
    end
  end)

  hook.Add("OnWaveStateChanged", "GarrysLock.ZS.WaveState", function()
    local wave = 0
    if GAMEMODE and GAMEMODE.GetWave then wave = tonumber(GAMEMODE:GetWave()) or 0 end
    GarrysLock.Emit("custom.zs_wave_changed", nil, { wave = wave })
  end)

  hook.Add("EndRound", "GarrysLock.ZS.End", function(winner)
    GarrysLock.Emit("round.ended", nil, { winner = winnerName(winner), winnerid = tonumber(winner) or 0 })
  end)
end)
