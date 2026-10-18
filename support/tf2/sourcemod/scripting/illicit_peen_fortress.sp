#include <sourcemod>
#include <sdktools>
#include <steamworks>

#pragma semicolon 1
#pragma newdecls required

#define PLUGIN_VERSION "1.0.0"
#define QUEUE_LIMIT 32

public Plugin myinfo = {
	name = "Illicit Peen Fortress",
	author = "Illicit",
	description = "Posts opted-in TF2 lock events to Locked Launch",
	version = PLUGIN_VERSION,
	url = "https://illicit.page"
};

char g_Api[192];
StringMap g_SessionIds;
StringMap g_SessionTokens;
char g_QueueSteam[QUEUE_LIMIT][32];
char g_QueueBody[QUEUE_LIMIT][768];
int g_QueueCount;
bool g_Sending;

public void OnPluginStart() {
	if (GetExtensionFileStatus("SteamWorks.ext") != 1) {
		SetFailState("SteamWorks is required. Peen Fortress will not report events without it.");
	}
	g_SessionIds = new StringMap();
	g_SessionTokens = new StringMap();
	int sessions = LoadSessions();
	if (sessions < 1) {
		return;
	}
	HookEvent("player_death", Event_Death);
	HookEvent("player_chargedeployed", Event_Uber);
	HookEvent("teamplay_point_captured", Event_Cap);
	HookEvent("object_destroyed", Event_Building);
	HookEvent("player_domination", Event_Domination);
	HookEvent("player_revenge", Event_Revenge);
	HookEvent("player_say", Event_Chat);
}

int LoadSessions() {
	char path[PLATFORM_MAX_PATH];
	BuildPath(Path_SM, path, sizeof(path), "configs/illicit_peen_fortress.cfg");
	KeyValues kv = new KeyValues("IllicitPeenFortress");
	if (!kv.ImportFromFile(path)) {
		delete kv;
		return 0;
	}
	kv.GetString("api", g_Api, sizeof(g_Api));
	int count = 0;
	if (kv.JumpToKey("sessions") && kv.GotoFirstSubKey()) {
		do {
			char steam[32], id[80], token[128];
			kv.GetSectionName(steam, sizeof(steam));
			kv.GetString("id", id, sizeof(id));
			kv.GetString("token", token, sizeof(token));
			if (steam[0] && id[0] && token[0]) {
				g_SessionIds.SetString(steam, id);
				g_SessionTokens.SetString(steam, token);
				count++;
			}
		} while (kv.GotoNextKey());
	}
	delete kv;
	return count;
}

bool IsOptedIn(int client) {
	if (client < 1 || client > MaxClients || !IsClientInGame(client) || IsFakeClient(client)) return false;
	char steam[32];
	if (!GetClientAuthId(client, AuthId_SteamID64, steam, sizeof(steam))) return false;
	return g_SessionIds.ContainsKey(steam);
}

void Escape(const char[] input, char[] output, int maxlen) {
	int written = 0;
	for (int i = 0; input[i] != '\0' && written < maxlen - 2; i++) {
		if (input[i] < 32) continue;
		if (input[i] == '"' || input[i] == '\\') output[written++] = '\\';
		output[written++] = input[i];
	}
	output[written] = '\0';
}

void QueueReport(int client, const char[] eventType, const char[] role, const char[] weapon, bool backstab, bool headshot, const char[] text) {
	if (!IsOptedIn(client)) {
		return;
	}
	if (g_QueueCount >= QUEUE_LIMIT) return;
	char steam[32];
	if (!GetClientAuthId(client, AuthId_SteamID64, steam, sizeof(steam))) return;
	if (!g_SessionIds.ContainsKey(steam)) return;
	char safeWeapon[80], safeText[160], body[768];
	Escape(weapon, safeWeapon, sizeof(safeWeapon));
	Escape(text, safeText, sizeof(safeText));
	// The body carries only this opted-in subject's SteamID. The other player is never copied in.
	Format(body, sizeof(body), "{\"eventType\":\"%s\",\"payload\":{\"steamId\":\"%s\",\"role\":\"%s\",\"weapon\":\"%s\",\"backstab\":%s,\"headshot\":%s,\"text\":\"%s\"}}",
		eventType, steam, role, safeWeapon, backstab ? "true" : "false", headshot ? "true" : "false", safeText);
	strcopy(g_QueueSteam[g_QueueCount], sizeof(g_QueueSteam[]), steam);
	strcopy(g_QueueBody[g_QueueCount], sizeof(g_QueueBody[]), body);
	g_QueueCount++;
	PumpQueue();
}

void PumpQueue() {
	if (g_Sending || g_QueueCount < 1) return;
	g_Sending = true;
	char steam[32], body[768], sessionId[80], token[128], url[320];
	strcopy(steam, sizeof(steam), g_QueueSteam[0]);
	strcopy(body, sizeof(body), g_QueueBody[0]);
	for (int i = 1; i < g_QueueCount; i++) {
		strcopy(g_QueueSteam[i - 1], sizeof(g_QueueSteam[]), g_QueueSteam[i]);
		strcopy(g_QueueBody[i - 1], sizeof(g_QueueBody[]), g_QueueBody[i]);
	}
	g_QueueCount--;
	if (!g_SessionIds.GetString(steam, sessionId, sizeof(sessionId)) || !g_SessionTokens.GetString(steam, token, sizeof(token))) {
		g_Sending = false;
		PumpQueue();
		return;
	}
	Format(url, sizeof(url), "%s/api/locked-launch/bridge/%s/events", g_Api, sessionId);
	Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodPOST, url);
	if (request == null) {
		g_Sending = false;
		return;
	}
	SteamWorks_SetHTTPRequestHeaderValue(request, "x-garrys-lock-token", token);
	SteamWorks_SetHTTPRequestHeaderValue(request, "Content-Type", "application/json");
	SteamWorks_SetHTTPRequestRawPostBody(request, "application/json", body, strlen(body));
	SteamWorks_SetHTTPCallbacks(request, OnHttpComplete);
	if (!SteamWorks_SendHTTPRequest(request)) {
		delete request;
		g_Sending = false;
	}
}

public void OnHttpComplete(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode status) {
	delete request;
	g_Sending = false;
	PumpQueue();
}

public void Event_Death(Event event, const char[] name, bool dontBroadcast) {
	int victim = GetClientOfUserId(event.GetInt("userid"));
	int attacker = GetClientOfUserId(event.GetInt("attacker"));
	int customkill = event.GetInt("customkill");
	char weapon[64];
	event.GetString("weapon", weapon, sizeof(weapon));
	bool backstab = customkill == 2;
	bool headshot = customkill == 1;
	char eventType[32];
	strcopy(eventType, sizeof(eventType), backstab ? "tf2.backstab" : headshot ? "tf2.headshot" : "tf2.death");
	QueueReport(victim, eventType, "victim", weapon, backstab, headshot, "");
	if (attacker > 0 && attacker != victim) QueueReport(attacker, eventType, "attacker", weapon, backstab, headshot, "");
}

public void Event_Uber(Event event, const char[] name, bool dontBroadcast) {
	int client = GetClientOfUserId(event.GetInt("userid"));
	QueueReport(client, "tf2.uber", "deploy", "", false, false, "");
}

public void Event_Cap(Event event, const char[] name, bool dontBroadcast) {
	char cappers[MAXPLAYERS + 1];
	event.GetString("cappers", cappers, sizeof(cappers));
	int length = strlen(cappers);
	for (int i = 0; i < length; i++) {
		int client = cappers[i];
		QueueReport(client, "tf2.cap", "capper", "", false, false, "");
	}
}

public void Event_Building(Event event, const char[] name, bool dontBroadcast) {
	int owner = GetClientOfUserId(event.GetInt("userid"));
	int attacker = GetClientOfUserId(event.GetInt("attacker"));
	QueueReport(owner, "tf2.building", "lost", "", false, false, "");
	if (attacker > 0 && attacker != owner) QueueReport(attacker, "tf2.building", "destroyed", "", false, false, "");
}

public void Event_Domination(Event event, const char[] name, bool dontBroadcast) {
	int attacker = GetClientOfUserId(event.GetInt("attacker"));
	QueueReport(attacker, "tf2.domination", "attacker", "", false, false, "");
}

public void Event_Revenge(Event event, const char[] name, bool dontBroadcast) {
	int attacker = GetClientOfUserId(event.GetInt("attacker"));
	QueueReport(attacker, "tf2.revenge", "attacker", "", false, false, "");
}

public void Event_Chat(Event event, const char[] name, bool dontBroadcast) {
	int client = GetClientOfUserId(event.GetInt("userid"));
	char text[160];
	event.GetString("text", text, sizeof(text));
	QueueReport(client, "tf2.chat", "speaker", "", false, false, text);
}
