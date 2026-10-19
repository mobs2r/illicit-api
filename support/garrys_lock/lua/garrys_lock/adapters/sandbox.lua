-- Sandbox spawn hooks. Loaded only for the sandbox gamemode itself.

GarrysLock = GarrysLock or {}

local function emitSpawn(name, ply, class)
  GarrysLock.Emit("custom." .. name, ply, { class = string.sub(tostring(class or ""), 1, 64) })
end

GarrysLock.AddAdapter("sandbox", function()
  if DarkRP ~= nil or TTT2 ~= nil then return false end
  local folder = GarrysLock.GamemodeFolder()
  return folder == "sandbox"
end, function()
  hook.Add("PlayerSpawnedProp", "GarrysLock.Sandbox.Prop", function(ply, model)
    emitSpawn("sandbox_prop", ply, model)
  end)
  hook.Add("PlayerSpawnedSENT", "GarrysLock.Sandbox.Sent", function(ply, ent)
    local class = IsValid(ent) and ent.GetClass and ent:GetClass() or ""
    emitSpawn("sandbox_entity", ply, class)
  end)
  hook.Add("PlayerSpawnedNPC", "GarrysLock.Sandbox.Npc", function(ply, ent)
    local class = IsValid(ent) and ent.GetClass and ent:GetClass() or ""
    emitSpawn("sandbox_npc", ply, class)
  end)
  hook.Add("PlayerSpawnedSWEP", "GarrysLock.Sandbox.Swep", function(ply, ent)
    local class = IsValid(ent) and ent.GetClass and ent:GetClass() or ""
    emitSpawn("sandbox_weapon", ply, class)
  end)
  hook.Add("PlayerSpawnedVehicle", "GarrysLock.Sandbox.Vehicle", function(ply, ent)
    local class = IsValid(ent) and ent.GetClass and ent:GetClass() or ""
    emitSpawn("sandbox_vehicle", ply, class)
  end)
end)
