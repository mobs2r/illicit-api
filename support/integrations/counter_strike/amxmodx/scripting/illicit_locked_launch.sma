#include <amxmodx>
#include <amxmisc>
#include <easy_http>

// Counter-Strike 1.6 Locked Launch bridge. Sends STEAM_ authids and lets the
// API convert them. Bomb and hostage events come from server logs, so the
// server needs `log on`. Stock AMXX sockets cannot do HTTPS; install easy_http.
// ReAPI is not required. MVP is not a stock 1.6 event: other plugins may call
// illicit_locked_launch_mvp(id).

new g_url
new g_token
new g_roster[8192]
new g_queue[8][384]
new g_queue_count
new g_serial
new g_posting

public plugin_init() {
  register_plugin("Illicit Locked Launch", "1.0.0", "ResupplyLocker")
  g_url = register_cvar("illicit_ll_url", "https://illicit.up.railway.app")
  g_token = register_cvar("illicit_ll_token", "")
  register_event("DeathMsg", "on_death", "a")
  register_event("TeamInfo", "on_team", "a")
  register_event("SendAudio", "on_audio", "a")
  register_event("HLTV", "on_new_round", "a", "1=0", "2=0")
  register_logevent("on_planted", 3, "2=Planted_The_Bomb")
  register_logevent("on_defused", 3, "2=Defused_The_Bomb")
  register_logevent("on_exploded", 6, "3=Target_Bombed")
  register_logevent("on_hostage", 3, "2=Rescued_A_Hostage")
  register_concmd("illicit_ll_roster", "cmd_roster", ADMIN_RCON, "Refresh the Locked Launch roster")
  set_task(20.0, "task_roster", .flags = "b")
  set_task(1.0, "task_flush", .flags = "b")
}

public illicit_locked_launch_mvp(id) {
  if (!is_user_connected(id) || is_user_bot(id)) return
  new authid[35], team[8]
  get_user_authid(id, authid, charsmax(authid))
  team_code(id, team, charsmax(team))
  queue_event(authid, "round_mvp", "player", 0, 0, "", team, "", 0)
}

public cmd_roster(id, level, cid) {
  if (!cmd_access(id, level, cid, 1)) return PLUGIN_HANDLED
  task_roster()
  return PLUGIN_HANDLED
}

stock team_code(id, dest[], len) {
  new team = get_user_team(id)
  if (team == 1) copy(dest, len, "T")
  else if (team == 2) copy(dest, len, "CT")
  else copy(dest, len, "SPEC")
}

stock opted(const authid[]) {
  if (authid[0] == 0 || g_roster[0] == 0) return 0
  new needle[64]
  formatex(needle, charsmax(needle), "^"%s^"", authid)
  return contain(g_roster, needle) != -1
}

stock clean_word(const source[], dest[], len) {
  new n = 0
  for (new i = 0; source[i] && n < len - 1; i++) {
    new c = source[i]
    if (c >= 'A' && c <= 'Z') c += 32
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_') dest[n++] = c
  }
  dest[n] = 0
}

stock queue_event(const authid[], const type[], const role[], headshot, teamkill, const weapon[], const team[], const winner[], won) {
  if (!opted(authid)) return
  if (g_queue_count >= 8) flush_queue()
  if (g_queue_count >= 8) return
  new event_id[40], safe_weapon[24]
  g_serial++
  clean_word(weapon, safe_weapon, charsmax(safe_weapon))
  formatex(event_id, charsmax(event_id), "cs16-%d-%d", get_systime(), g_serial)
  formatex(g_queue[g_queue_count], charsmax(g_queue[]), "{^"eventId^":^"%s^",^"type^":^"%s^",^"steamId^":^"%s^",^"payload^":{^"role^":^"%s^",^"headshot^":%s,^"teamkill^":%s,^"won^":%s,^"team^":^"%s^",^"winner^":^"%s^",^"weapon^":^"%s^"}}", event_id, type, authid, role, headshot ? "true" : "false", teamkill ? "true" : "false", won ? "true" : "false", team, winner, safe_weapon)
  g_queue_count++
}

stock queue_client(id, const type[], const role[], headshot, teamkill, const weapon[], const winner[], won) {
  if (!is_user_connected(id) || is_user_bot(id) || is_user_hltv(id)) return
  new authid[35], team[8]
  get_user_authid(id, authid, charsmax(authid))
  team_code(id, team, charsmax(team))
  if (equal(type, "round_end") && equal(team, "SPEC")) return
  queue_event(authid, type, role, headshot, teamkill, weapon, team, winner, won)
}

public on_new_round() {
  new players[32], count, i
  get_players(players, count, "ch")
  for (i = 0; i < count; i++) queue_client(players[i], "round_start", "player", 0, 0, "", "", 0)
}

public on_audio() {
  new audio[32], winner[8], players[32], count, i, team, won
  read_data(2, audio, charsmax(audio))
  if (contain(audio, "terwin") != -1) copy(winner, charsmax(winner), "T")
  else if (contain(audio, "ctwin") != -1) copy(winner, charsmax(winner), "CT")
  else if (contain(audio, "rounddraw") != -1) copy(winner, charsmax(winner), "draw")
  else return
  get_players(players, count, "ch")
  for (i = 0; i < count; i++) {
    team = get_user_team(players[i])
    won = (equal(winner, "T") && team == 1) || (equal(winner, "CT") && team == 2)
    queue_client(players[i], "round_end", "player", 0, 0, "", winner, won)
  }
}

public on_death() {
  new killer = read_data(1)
  new victim = read_data(2)
  new headshot = read_data(3)
  new weapon[24], clean[24], teamkill
  read_data(4, weapon, charsmax(weapon))
  clean_word(weapon, clean, charsmax(clean))
  if (victim >= 1 && victim <= get_maxplayers()) queue_client(victim, "player_death", "victim", headshot, 0, clean, "", 0)
  if (killer >= 1 && killer != victim && killer <= get_maxplayers()) {
    teamkill = is_user_connected(killer) && is_user_connected(victim) && get_user_team(killer) == get_user_team(victim)
    queue_client(killer, "player_death", "attacker", headshot, teamkill, clean, "", 0)
  }
}

public on_team() {
  new id = read_data(1)
  new name[16], code[8], authid[35]
  read_data(2, name, charsmax(name))
  if (equal(name, "TERRORIST")) copy(code, charsmax(code), "T")
  else if (equal(name, "CT")) copy(code, charsmax(code), "CT")
  else copy(code, charsmax(code), "SPEC")
  if (!is_user_connected(id) || is_user_bot(id)) return
  get_user_authid(id, authid, charsmax(authid))
  queue_event(authid, "team_change", "player", 0, 0, "", code, "", 0)
}

stock log_authid(authid[], len) {
  new text[96], name[32]
  read_logargv(0, text, charsmax(text))
  parse_loguser(text, name, charsmax(name), _, authid, len)
}

public on_planted() {
  new authid[35]
  log_authid(authid, charsmax(authid))
  queue_event(authid, "bomb_planted", "planter", 0, 0, "", "T", "", 0)
}

public on_defused() {
  new authid[35]
  log_authid(authid, charsmax(authid))
  queue_event(authid, "bomb_defused", "defuser", 0, 0, "", "CT", "", 0)
}

public on_exploded() {
  new authid[35]
  log_authid(authid, charsmax(authid))
  queue_event(authid, "bomb_exploded", "player", 0, 0, "", "", "", 0)
}

public on_hostage() {
  new authid[35]
  log_authid(authid, charsmax(authid))
  queue_event(authid, "hostage_rescued", "rescuer", 0, 0, "", "CT", "", 0)
}

stock read_origin(origin[], len) {
  get_pcvar_string(g_url, origin, len)
  new n = strlen(origin)
  while (n > 0 && origin[n - 1] == '/') {
    origin[--n] = 0
  }
}

stock bridge_options() {
  new token[128], bearer[160]
  get_pcvar_string(g_token, token, charsmax(token))
  new EzHttpOptions:options = ezhttp_create_options()
  formatex(bearer, charsmax(bearer), "Bearer %s", token)
  ezhttp_option_set_header(options, "X-Locked-Launch-Token", token)
  ezhttp_option_set_header(options, "Authorization", bearer)
  return _:options
}

public task_roster() {
  new token[128], origin[192], url[320]
  get_pcvar_string(g_token, token, charsmax(token))
  if (token[0] == 0) return
  read_origin(origin, charsmax(origin))
  formatex(url, charsmax(url), "%s/api/locked-launch/bridge/classic/roster", origin)
  ezhttp_get(url, "on_roster", EzHttpOptions:bridge_options())
}

public on_roster(EzHttpRequest:request) {
  if (ezhttp_get_http_code(request) != 200) {
    if (ezhttp_get_http_code(request) == 401) server_print("[Locked Launch] bridge token was rejected")
    return
  }
  new body[8192], pos, end, i, n
  ezhttp_get_data(request, body, charsmax(body))
  pos = contain(body, "^"ids^"")
  if (pos == -1) return
  end = contain(body[pos], "]")
  if (end == -1) return
  g_roster[0] = 0
  n = 0
  for (i = pos; i <= pos + end && n < charsmax(g_roster) - 1; i++) g_roster[n++] = body[i]
  g_roster[n] = 0
}

public task_flush() {
  flush_queue()
}

stock flush_queue() {
  if (g_posting || g_queue_count <= 0) return
  new token[128]
  get_pcvar_string(g_token, token, charsmax(token))
  if (token[0] == 0) {
    g_queue_count = 0
    return
  }
  new body[4096], origin[192], url[320], i
  formatex(body, charsmax(body), "{^"events^":[")
  for (i = 0; i < g_queue_count; i++) {
    if (i) add(body, charsmax(body), ",")
    add(body, charsmax(body), g_queue[i])
  }
  add(body, charsmax(body), "]}")
  g_queue_count = 0
  read_origin(origin, charsmax(origin))
  formatex(url, charsmax(url), "%s/api/locked-launch/bridge/classic/events", origin)
  new EzHttpOptions:options = EzHttpOptions:bridge_options()
  ezhttp_option_set_header(options, "Content-Type", "application/json")
  ezhttp_option_set_body(options, body)
  g_posting = 1
  ezhttp_post(url, "on_posted", options)
}

public on_posted(EzHttpRequest:request) {
  g_posting = 0
  if (ezhttp_get_http_code(request) == 401) server_print("[Locked Launch] bridge token was rejected")
}
