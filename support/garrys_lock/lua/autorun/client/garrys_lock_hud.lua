if not CLIENT then return end

local active = false
local remaining = 0
local hasEnd = false
local syncState = "pending"
local rulesLabel = ""
local lastLabel = ""
local updatedAt = 0

net.Receive("GarrysLock.Timer", function()
  active = net.ReadBool()
  hasEnd = net.ReadBool()
  remaining = net.ReadUInt(32)
  syncState = net.ReadString()
  rulesLabel = net.ReadString()
  lastLabel = net.ReadString()
  updatedAt = RealTime()
end)

local function displaySeconds()
  if not active then return 0 end
  return math.max(0, remaining - math.floor(RealTime() - updatedAt))
end

hook.Add("HUDPaint", "GarrysLock.Timer", function()
  if active then
  local seconds = displaySeconds()
  local label = "LOCKED LAUNCH  ACTIVE"
  if hasEnd and seconds > 0 then
    local hours = math.floor(seconds / 3600)
    local minutes = math.floor((seconds % 3600) / 60)
    local secs = seconds % 60
    label = string.format("LOCKED LAUNCH  %02d:%02d:%02d", hours, minutes, secs)
  elseif hasEnd then
    label = "LOCKED LAUNCH  AWAITING CHASTER"
  end
  if syncState == "degraded" or syncState == "unverified" then label = label .. "  !" end
  local lines = 1
  if rulesLabel ~= "" then lines = lines + 1 end
  if lastLabel ~= "" then lines = lines + 1 end
  local height = 16 + lines * 16
  draw.RoundedBox(5, ScrW() / 2 - 190, 16, 380, height, Color(16, 0, 0, 220))
  draw.SimpleText(label, "DermaDefaultBold", ScrW() / 2, 28, Color(255, 80, 80), TEXT_ALIGN_CENTER, TEXT_ALIGN_CENTER)
  local y = 44
  if rulesLabel ~= "" then
    draw.SimpleText(rulesLabel, "DermaDefault", ScrW() / 2, y, Color(255, 210, 210), TEXT_ALIGN_CENTER, TEXT_ALIGN_CENTER)
    y = y + 16
  end
  if lastLabel ~= "" then
    draw.SimpleText(lastLabel, "DermaDefault", ScrW() / 2, y, Color(255, 160, 120), TEXT_ALIGN_CENTER, TEXT_ALIGN_CENTER)
  end
  end
end)
