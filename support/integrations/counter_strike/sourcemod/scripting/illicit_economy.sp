#include <sourcemod>
#include <sdktools>
#include <steamworks>

ConVar gApiUrl;
ConVar gApiKey;
ConVar gKillReward;

public Plugin myinfo = {
  name = "ResupplyLocker Counter-Strike",
  author = "ResupplyLocker",
  description = "Mirrors Illicit API coins into SourceMod-compatible Counter-Strike servers.",
  version = "0.1.0",
  url = "https://illicit.page"
};

public void OnPluginStart() {
  gApiUrl = CreateConVar("illicit_api_url", "https://illicit.up.railway.app", "Illicit API base URL");
  gApiKey = CreateConVar("illicit_api_key", "", "Private API key", FCVAR_PROTECTED);
  gKillReward = CreateConVar("illicit_kill_reward", "0.25", "Coins awarded per kill");
  HookEvent("player_death", OnPlayerDeath);
  RegAdminCmd("sm_illicit_sync", CommandSync, ADMFLAG_GENERIC, "Refresh a player's Illicit balance");
}

public Action CommandSync(int client, int args) {
  if (client <= 0) return Plugin_Handled;
  GetIllicitBalance(client);
  return Plugin_Handled;
}

public void OnClientPostAdminCheck(int client) {
  if (!IsFakeClient(client)) GetIllicitBalance(client);
}

public void OnPlayerDeath(Event event, const char[] name, bool dontBroadcast) {
  int attacker = GetClientOfUserId(event.GetInt("attacker"));
  int victim = GetClientOfUserId(event.GetInt("userid"));
  if (attacker <= 0 || attacker == victim || IsFakeClient(attacker)) return;
  AddIllicitCoins(attacker, gKillReward.FloatValue, "counterstrike_player_kill");
}

void AddIllicitCoins(int client, float amount, const char[] reason) {
  char steamId[64];
  if (!GetClientAuthId(client, AuthId_SteamID64, steamId, sizeof(steamId))) return;

  char payload[256];
  Format(payload, sizeof(payload), "{\"steam_id\":\"%s\",\"amount\":%.3f,\"reason\":\"%s\"}", steamId, amount, reason);
  SendIllicitPost("/api/private/add", payload);
}

void GetIllicitBalance(int client) {
  char steamId[64];
  if (!GetClientAuthId(client, AuthId_SteamID64, steamId, sizeof(steamId))) return;

  char path[160];
  Format(path, sizeof(path), "/api/private/balance/%s", steamId);
  SendIllicitGet(path, client);
}

void SendIllicitPost(const char[] path, const char[] payload) {
  char baseUrl[256], apiKey[256], url[512];
  gApiUrl.GetString(baseUrl, sizeof(baseUrl));
  gApiKey.GetString(apiKey, sizeof(apiKey));
  if (apiKey[0] == '\0') return;
  Format(url, sizeof(url), "%s%s", baseUrl, path);

  Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodPOST, url);
  SteamWorks_SetHTTPRequestHeaderValue(request, "Content-Type", "application/json");
  SteamWorks_SetHTTPRequestHeaderValue(request, "X-Api-Key", apiKey);
  SteamWorks_SetHTTPRequestRawPostBody(request, "application/json", payload, strlen(payload));
  SteamWorks_SendHTTPRequest(request);
}

void SendIllicitGet(const char[] path, int client) {
  char baseUrl[256], apiKey[256], url[512];
  gApiUrl.GetString(baseUrl, sizeof(baseUrl));
  gApiKey.GetString(apiKey, sizeof(apiKey));
  if (apiKey[0] == '\0') return;
  Format(url, sizeof(url), "%s%s", baseUrl, path);

  Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodGET, url);
  SteamWorks_SetHTTPRequestHeaderValue(request, "X-Api-Key", apiKey);
  SteamWorks_SetHTTPRequestContextValue(request, client);
  SteamWorks_SetHTTPCallbacks(request, OnBalanceResponse);
  SteamWorks_SendHTTPRequest(request);
}

public int OnBalanceResponse(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode statusCode, any client) {
  if (failure || !requestSuccessful || client <= 0 || !IsClientInGame(client)) return 0;
  int size = 0;
  SteamWorks_GetHTTPResponseBodySize(request, size);
  char[] body = new char[size + 1];
  SteamWorks_GetHTTPResponseBodyData(request, body, size);
  PrintToChat(client, "[Illicit] Balance synced: %s", body);
  return 0;
}
