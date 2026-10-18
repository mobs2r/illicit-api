#include <sourcemod>
#include <sdktools>
#include <steamworks>

// Locked Launch for Counter-Strike: Source. Polls opted-in Steam IDs and posts
// events only for those players. The bridge token stays in a protected convar.
// This plugin does not parse demos and does not call the economy coin API.

ConVar gOrigin;
ConVar gToken;
char gOpted[12288];
char gQueue[12][384];
int gQueueCount;
int gSerial;
int gPlanter;
bool gPosting;

public Plugin myinfo = {
  name = "Illicit Locked Launch",
  author = "ResupplyLocker",
  description = "Reports opted-in CS:S players to Locked Launch.",
  version = "1.0.0",
  url = "https://illicit.page"
};

public void OnPluginStart() {
  gOrigin = CreateConVar("illicit_locked_launch_url", "https://illicit.up.railway.app", "Locked Launch API origin");
  gToken = CreateConVar("illicit_locked_launch_token", "", "Server bridge token", FCVAR_PROTECTED);
  HookEvent("round_start", OnRoundStart);
  HookEvent("round_end", OnRoundEnd);
  HookEvent("player_death", OnPlayerDeath);
  HookEvent("bomb_planted", OnBombPlanted);
  HookEvent("bomb_defused", OnBombDefused);
  HookEvent("bomb_exploded", OnBombExploded);
  HookEvent("hostage_rescued", OnHostageRescued);
  HookEvent("player_team", OnPlayerTeam);
  HookEventEx("round_mvp", OnRoundMvp);
  RegAdminCmd("sm_locked_launch_roster", CommandRoster, ADMFLAG_GENERIC, "Refresh the Locked Launch roster");
  CreateTimer(20.0, Timer_Roster, _, TIMER_REPEAT);
  CreateTimer(1.0, Timer_Flush, _, TIMER_REPEAT);
}

public Action CommandRoster(int client, int args) {
  PullRoster();
  return Plugin_Handled;
}

public Action Timer_Roster(Handle timer) {
  PullRoster();
  return Plugin_Continue;
}

public Action Timer_Flush(Handle timer) {
  FlushQueue();
  return Plugin_Continue;
}

void TeamCode(int team, char[] buffer, int size) {
  if (team == 2) strcopy(buffer, size, "T");
  else if (team == 3) strcopy(buffer, size, "CT");
  else strcopy(buffer, size, "SPEC");
}

void ClientSteam(int client, char[] buffer, int size) {
  buffer[0] = '\0';
  if (client <= 0 || client > MaxClients || !IsClientInGame(client) || IsFakeClient(client)) return;
  if (GetClientAuthId(client, AuthId_SteamID64, buffer, size) && strlen(buffer) == 17) return;
  GetClientAuthId(client, AuthId_Steam2, buffer, size);
}

bool IsOpted(const char[] steamId) {
  if (steamId[0] == '\0' || gOpted[0] == '\0') return false;
  char needle[96];
  Format(needle, sizeof(needle), "\"%s\"", steamId);
  return StrContains(gOpted, needle) != -1;
}

void CleanWord(const char[] source, char[] dest, int size) {
  int written = 0;
  for (int i = 0; source[i] != '\0' && written < size - 1; i++) {
    int c = source[i];
    if (c >= 'A' && c <= 'Z') c += 32;
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_') dest[written++] = c;
  }
  dest[written] = '\0';
}

void Enqueue(int client, const char[] type, const char[] role, bool headshot, bool teamkill, const char[] weapon, const char[] team, const char[] winner, bool won) {
  char steamId[64];
  ClientSteam(client, steamId, sizeof(steamId));
  if (!IsOpted(steamId)) return;
  if (gQueueCount >= 12) FlushQueue();
  if (gQueueCount >= 12) return;
  char eventId[48];
  char safeWeapon[32];
  gSerial++;
  CleanWord(weapon, safeWeapon, sizeof(safeWeapon));
  Format(eventId, sizeof(eventId), "css-%d-%d-%d", GetTime(), gSerial, client);
  Format(gQueue[gQueueCount], sizeof(gQueue[]),
    "{\"eventId\":\"%s\",\"type\":\"%s\",\"steamId\":\"%s\",\"payload\":{\"role\":\"%s\",\"headshot\":%s,\"teamkill\":%s,\"won\":%s,\"team\":\"%s\",\"winner\":\"%s\",\"weapon\":\"%s\"}}",
    eventId, type, steamId, role, headshot ? "true" : "false", teamkill ? "true" : "false", won ? "true" : "false", team, winner, safeWeapon);
  gQueueCount++;
}

void EnqueueTeam(int client, const char[] type, const char[] role, bool headshot, bool teamkill, const char[] weapon, const char[] winner, bool won) {
  char team[8];
  TeamCode(GetClientTeam(client), team, sizeof(team));
  if (StrEqual(type, "round_end") && StrEqual(team, "SPEC")) return;
  Enqueue(client, type, role, headshot, teamkill, weapon, team, winner, won);
}

public void OnRoundStart(Event event, const char[] name, bool dontBroadcast) {
  for (int client = 1; client <= MaxClients; client++) EnqueueTeam(client, "round_start", "player", false, false, "", "", false);
}

public void OnRoundEnd(Event event, const char[] name, bool dontBroadcast) {
  char winner[8];
  int winningTeam = event.GetInt("winner");
  TeamCode(winningTeam, winner, sizeof(winner));
  bool draw = winningTeam != 2 && winningTeam != 3;
  if (draw) strcopy(winner, sizeof(winner), "draw");
  for (int client = 1; client <= MaxClients; client++) {
    if (!IsClientInGame(client) || IsFakeClient(client)) continue;
    int team = GetClientTeam(client);
    bool won = !draw && team == winningTeam;
    EnqueueTeam(client, "round_end", "player", false, false, "", winner, won);
  }
}

public void OnPlayerDeath(Event event, const char[] name, bool dontBroadcast) {
  int victim = GetClientOfUserId(event.GetInt("userid"));
  int attacker = GetClientOfUserId(event.GetInt("attacker"));
  char weapon[32];
  event.GetString("weapon", weapon, sizeof(weapon));
  bool headshot = event.GetBool("headshot");
  bool teamkill = attacker > 0 && victim > 0 && attacker != victim && GetClientTeam(attacker) == GetClientTeam(victim);
  if (victim > 0) EnqueueTeam(victim, "player_death", "victim", headshot, false, weapon, "", false);
  if (attacker > 0 && attacker != victim) EnqueueTeam(attacker, "player_death", "attacker", headshot, teamkill, weapon, "", false);
}

public void OnBombPlanted(Event event, const char[] name, bool dontBroadcast) {
  int client = GetClientOfUserId(event.GetInt("userid"));
  gPlanter = client;
  EnqueueTeam(client, "bomb_planted", "planter", false, false, "", "", false);
}

public void OnBombDefused(Event event, const char[] name, bool dontBroadcast) {
  EnqueueTeam(GetClientOfUserId(event.GetInt("userid")), "bomb_defused", "defuser", false, false, "", "", false);
}

public void OnBombExploded(Event event, const char[] name, bool dontBroadcast) {
  int client = GetClientOfUserId(event.GetInt("userid"));
  if (client <= 0) client = gPlanter;
  EnqueueTeam(client, "bomb_exploded", "player", false, false, "", "", false);
  gPlanter = 0;
}

public void OnHostageRescued(Event event, const char[] name, bool dontBroadcast) {
  EnqueueTeam(GetClientOfUserId(event.GetInt("userid")), "hostage_rescued", "rescuer", false, false, "", "", false);
}

public void OnPlayerTeam(Event event, const char[] name, bool dontBroadcast) {
  EnqueueTeam(GetClientOfUserId(event.GetInt("userid")), "team_change", "player", false, false, "", "", false);
}

public void OnRoundMvp(Event event, const char[] name, bool dontBroadcast) {
  EnqueueTeam(GetClientOfUserId(event.GetInt("userid")), "round_mvp", "player", false, false, "", "", false);
}

void OriginUrl(const char[] path, char[] url, int size) {
  char origin[192];
  gOrigin.GetString(origin, sizeof(origin));
  int length = strlen(origin);
  while (length > 0 && origin[length - 1] == '/') {
    origin[--length] = '\0';
  }
  Format(url, size, "%s%s", origin, path);
}

void ApplyToken(Handle request) {
  char token[160];
  char bearer[180];
  gToken.GetString(token, sizeof(token));
  Format(bearer, sizeof(bearer), "Bearer %s", token);
  SteamWorks_SetHTTPRequestHeaderValue(request, "X-Locked-Launch-Token", token);
  SteamWorks_SetHTTPRequestHeaderValue(request, "Authorization", bearer);
}

void PullRoster() {
  char token[8];
  gToken.GetString(token, sizeof(token));
  if (token[0] == '\0') return;
  char url[256];
  OriginUrl("/api/locked-launch/bridge/classic/roster", url, sizeof(url));
  Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodGET, url);
  if (request == null) return;
  ApplyToken(request);
  SteamWorks_SetHTTPCallbacks(request, OnRoster);
  SteamWorks_SendHTTPRequest(request);
}

public int OnRoster(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode statusCode) {
  if (failure || !requestSuccessful || statusCode != k_EHTTPStatusCode200OK) {
    if (statusCode == k_EHTTPStatusCode401Unauthorized) PrintToServer("[Locked Launch] bridge token was rejected");
    return 0;
  }
  int size = 0;
  SteamWorks_GetHTTPResponseBodySize(request, size);
  if (size <= 0 || size > 12000) return 0;
  char[] body = new char[size + 1];
  SteamWorks_GetHTTPResponseBodyData(request, body, size);
  int start = StrContains(body, "\"ids\"");
  if (start < 0) return 0;
  int end = StrContains(body[start], "]");
  if (end < 0) return 0;
  int length = end + 1;
  if (length >= sizeof(gOpted)) length = sizeof(gOpted) - 1;
  strcopy(gOpted, length + 1, body[start]);
  gOpted[length] = '\0';
  return 0;
}

void FlushQueue() {
  if (gPosting || gQueueCount <= 0) return;
  char token[8];
  gToken.GetString(token, sizeof(token));
  if (token[0] == '\0') {
    gQueueCount = 0;
    return;
  }
  char body[6144];
  strcopy(body, sizeof(body), "{\"events\":[");
  for (int i = 0; i < gQueueCount; i++) {
    if (i > 0) StrCat(body, sizeof(body), ",");
    StrCat(body, sizeof(body), gQueue[i]);
  }
  StrCat(body, sizeof(body), "]}");
  gQueueCount = 0;
  char url[256];
  OriginUrl("/api/locked-launch/bridge/classic/events", url, sizeof(url));
  Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodPOST, url);
  if (request == null) return;
  ApplyToken(request);
  SteamWorks_SetHTTPRequestHeaderValue(request, "Content-Type", "application/json");
  SteamWorks_SetHTTPRequestRawPostBody(request, "application/json", body, strlen(body));
  SteamWorks_SetHTTPCallbacks(request, OnPosted);
  gPosting = true;
  SteamWorks_SendHTTPRequest(request);
}

public int OnPosted(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode statusCode) {
  gPosting = false;
  if (statusCode == k_EHTTPStatusCode401Unauthorized) PrintToServer("[Locked Launch] bridge token was rejected");
  return 0;
}
