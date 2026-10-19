if not SERVER then return end

AddCSLuaFile("autorun/client/garrys_lock_hud.lua")
util.AddNetworkString("GarrysLock.Timer")

include("garrys_lock/core/api.lua")
include("garrys_lock/core/optin.lua")
include("garrys_lock/core/queue.lua")
include("garrys_lock/core/bridge.lua")
include("garrys_lock/adapters/base.lua")
include("garrys_lock/adapters/sandbox.lua")
include("garrys_lock/adapters/darkrp.lua")
include("garrys_lock/adapters/ttt.lua")
include("garrys_lock/adapters/deathrun.lua")
include("garrys_lock/adapters/zombiesurvival.lua")

GarrysLock.InstallAdapters()
