use std::collections::HashMap;
use std::env;
use std::fs;
use std::process::ExitCode;

use serde::Serialize;
use tf_demo_parser::demo::data::DemoTick;
use tf_demo_parser::demo::gamevent::GameEvent;
use tf_demo_parser::demo::message::Message;
use tf_demo_parser::demo::message::MessageType;
use tf_demo_parser::demo::parser::analyser::Spawn;
use tf_demo_parser::demo::parser::handler::MessageHandler;
use tf_demo_parser::demo::parser::player_summary_analyzer::PlayerSummaryAnalyzer;
use tf_demo_parser::demo::parser::ParserState;
use tf_demo_parser::{Demo, DemoParser};

const STEAM64_BASE: u64 = 7_656_119_796_026_5728;

#[derive(Debug)]
struct Fail(String);

impl std::fmt::Display for Fail {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Fail {}

struct SpawnPoint {
    user: u16,
    class_name: String,
    tick: u32,
}

#[derive(Default)]
struct SpawnTimeline {
    spawns: Vec<SpawnPoint>,
}

impl MessageHandler for SpawnTimeline {
    type Output = Vec<SpawnPoint>;

    fn does_handle(message_type: MessageType) -> bool {
        matches!(message_type, MessageType::GameEvent)
    }

    fn handle_message(&mut self, message: &Message, tick: DemoTick, _parser_state: &ParserState) {
        let Message::GameEvent(message) = message else { return };
        let GameEvent::PlayerSpawn(event) = &message.event else { return };
        let spawn = Spawn::from_event(event, tick);
        let class_name = spawn.class.to_string();
        if class_name == "other" {
            return;
        }
        self.spawns.push(SpawnPoint {
            user: u16::from(spawn.user),
            class_name,
            tick: tick_num(tick),
        });
    }

    fn into_output(self, _parser_state: &ParserState) -> Self::Output {
        self.spawns
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    parser: &'static str,
    version: u8,
    header: HeaderOut,
    interval_per_tick: f32,
    players: Vec<PlayerOut>,
    deaths: Vec<DeathOut>,
    chat: Vec<ChatOut>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeaderOut {
    map: String,
    server: String,
    nick: String,
    duration: f32,
    ticks: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayerOut {
    steam_id: String,
    name: String,
    team: String,
    scoreboard: bool,
    kills: u32,
    deaths: u32,
    assists: u32,
    damage: u32,
    healing: u32,
    captures: u32,
    defenses: u32,
    dominations: u32,
    revenges: u32,
    ubercharges: u32,
    headshots: u32,
    backstabs: u32,
    buildings_destroyed: u32,
    classes: Vec<ClassOut>,
    weapons: Vec<WeaponOut>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClassOut {
    #[serde(rename = "class")]
    class_name: String,
    spawns: u32,
    seconds: u32,
    kills: u32,
    deaths: u32,
    assists: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WeaponOut {
    weapon: String,
    kills: u32,
    deaths: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeathOut {
    tick: u32,
    seconds: u32,
    weapon: String,
    role: &'static str,
    killer_class: Option<String>,
    victim_class: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatOut {
    text: String,
    tick: u32,
}

struct ClassBucket {
    spawns: u32,
    seconds: u32,
    kills: u32,
    deaths: u32,
    assists: u32,
}

struct WeaponBucket {
    kills: u32,
    deaths: u32,
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(Fail(message)) if message == "missing-steam" => {
            eprintln!("The linked Steam account is not present in this TF2 demo.");
            ExitCode::from(3)
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(1)
        }
    }
}

fn run() -> Result<(), Fail> {
    let mut args = env::args().skip(1);
    let path = args.next().ok_or_else(|| Fail("demo path required".to_string()))?;
    let focus = args.next().map(|value| steam64(&value)).transpose()?.flatten();
    let bytes = fs::read(&path).map_err(|error| Fail(format!("Could not read the demo: {error}")))?;
    if bytes.len() < 8 || &bytes[..8] != b"HL2DEMO\0" {
        return Err(Fail("The file is not a TF2 demo.".to_string()));
    }
    let report = summarize(&bytes, focus.as_deref())?;
    let json = serde_json::to_string(&report).map_err(|error| Fail(error.to_string()))?;
    println!("{json}");
    Ok(())
}

fn summarize(bytes: &[u8], focus: Option<&str>) -> Result<Report, Fail> {
    let demo = Demo::new(bytes);
    let (header, state) = DemoParser::new(demo.get_stream())
        .parse()
        .map_err(|error| Fail(error.to_string()))?;
    let summary_demo = Demo::new(bytes);
    let (_summary_header, summary) = DemoParser::new_with_analyser(summary_demo.get_stream(), PlayerSummaryAnalyzer::new())
        .parse()
        .map_err(|error| Fail(error.to_string()))?;
    let spawn_demo = Demo::new(bytes);
    let (_spawn_header, mut spawns) = DemoParser::new_with_analyser(spawn_demo.get_stream(), SpawnTimeline::default())
        .parse()
        .map_err(|error| Fail(error.to_string()))?;
    spawns.sort_by(|left, right| left.user.cmp(&right.user).then(left.tick.cmp(&right.tick)));

    let interval = if state.interval_per_tick > 0.0 { state.interval_per_tick } else { 0.015 };
    let end_tick = if header.ticks > 0 { header.ticks } else { spawns.last().map(|row| row.tick).unwrap_or(0) };
    let mut users = Vec::new();
    for (user_id, user) in &state.users {
        let steam_id = steam64(&user.steam_id).ok().flatten();
        let Some(steam_id) = steam_id else { continue };
        if let Some(focus) = focus {
            if steam_id != focus {
                continue;
            }
        }
        users.push((u16::from(*user_id), steam_id, user, *user_id));
    }
    if focus.is_some() && users.is_empty() {
        return Err(Fail("missing-steam".to_string()));
    }

    let mut players = Vec::new();
    let mut deaths = Vec::new();
    let mut chat = Vec::new();
    for (user_key, steam_id, user, user_id) in &users {
        let board = summary.player_summaries.get(user_id);
        let mut classes: HashMap<String, ClassBucket> = HashMap::new();
        for (class, spawns_on_class) in user.classes.iter() {
            let name = class.to_string();
            if name == "other" || spawns_on_class == 0 {
                continue;
            }
            classes.entry(name).or_insert(ClassBucket { spawns: 0, seconds: 0, kills: 0, deaths: 0, assists: 0 }).spawns += u32::from(spawns_on_class);
        }
        let mine: Vec<&SpawnPoint> = spawns.iter().filter(|row| row.user == *user_key).collect();
        for (index, spawn) in mine.iter().enumerate() {
            let next = mine.get(index + 1).map(|row| row.tick).unwrap_or(end_tick);
            let bucket = classes.entry(spawn.class_name.clone()).or_insert(ClassBucket { spawns: 0, seconds: 0, kills: 0, deaths: 0, assists: 0 });
            if bucket.spawns == 0 {
                bucket.spawns = 1;
            }
            bucket.seconds = bucket.seconds.saturating_add(seconds_between(spawn.tick, next, interval));
        }
        let mut weapons: HashMap<String, WeaponBucket> = HashMap::new();
        let mut event_kills = 0u32;
        let mut event_deaths = 0u32;
        let mut event_assists = 0u32;
        for death in &state.deaths {
            let victim = u16::from(death.victim);
            let killer = u16::from(death.killer);
            let assister = death.assister.map(u16::from);
            let victim_is = victim == *user_key;
            let killer_is = killer == *user_key && killer != victim;
            let assist_is = assister == Some(*user_key) && assister != Some(killer);
            if !victim_is && !killer_is && !assist_is {
                continue;
            }
            let tick = tick_num(death.tick);
            let killer_class = class_at(&spawns, killer, tick);
            let victim_class = class_at(&spawns, victim, tick);
            let weapon = clean_weapon(&death.weapon);
            if killer_is {
                event_kills += 1;
                if let Some(name) = killer_class.clone() {
                    classes.entry(name).or_insert(ClassBucket { spawns: 0, seconds: 0, kills: 0, deaths: 0, assists: 0 }).kills += 1;
                }
                if let Some(name) = weapon.clone() {
                    weapons.entry(name).or_insert(WeaponBucket { kills: 0, deaths: 0 }).kills += 1;
                }
            }
            if victim_is {
                event_deaths += 1;
                if let Some(name) = victim_class.clone() {
                    classes.entry(name).or_insert(ClassBucket { spawns: 0, seconds: 0, kills: 0, deaths: 0, assists: 0 }).deaths += 1;
                }
                if let Some(name) = weapon.clone() {
                    weapons.entry(name).or_insert(WeaponBucket { kills: 0, deaths: 0 }).deaths += 1;
                }
            }
            if assist_is {
                event_assists += 1;
                if let Some(name) = class_at(&spawns, *user_key, tick) {
                    classes.entry(name).or_insert(ClassBucket { spawns: 0, seconds: 0, kills: 0, deaths: 0, assists: 0 }).assists += 1;
                }
            }
            if focus.is_some() && deaths.len() < 4000 {
                let role = if victim_is { "victim" } else if killer_is { "killer" } else { "assist" };
                deaths.push(DeathOut {
                    tick,
                    seconds: seconds_between(0, tick, interval),
                    weapon: weapon.unwrap_or_default(),
                    role,
                    killer_class,
                    victim_class,
                });
            }
        }
        if focus.is_some() {
            for message in &state.chat {
                if message.from == user.name && chat.len() < 200 {
                    let text = clean_text(&message.text);
                    if !text.is_empty() {
                        chat.push(ChatOut { text, tick: tick_num(message.tick) });
                    }
                }
            }
        }
        let scoreboard = board.is_some();
        players.push(PlayerOut {
            steam_id: steam_id.clone(),
            name: user.name.clone(),
            team: user.team.to_string(),
            scoreboard,
            kills: board.map(|row| row.kills).filter(|value| *value > 0).unwrap_or(event_kills),
            deaths: board.map(|row| row.deaths).filter(|value| *value > 0).unwrap_or(event_deaths),
            assists: board.map(|row| row.assists).filter(|value| *value > 0).unwrap_or(event_assists),
            damage: board.map(|row| row.damage_dealt).unwrap_or(0),
            healing: board.map(|row| row.healing).unwrap_or(0),
            captures: board.map(|row| row.captures).unwrap_or(0),
            defenses: board.map(|row| row.defenses).unwrap_or(0),
            dominations: board.map(|row| row.dominations).unwrap_or(0),
            revenges: board.map(|row| row.revenges).unwrap_or(0),
            ubercharges: board.map(|row| row.ubercharges).unwrap_or(0),
            headshots: board.map(|row| row.headshots).unwrap_or(0),
            backstabs: board.map(|row| row.backstabs).unwrap_or(0),
            buildings_destroyed: board.map(|row| row.buildings_destroyed).unwrap_or(0),
            classes: classes.into_iter().map(|(class_name, row)| ClassOut {
                class_name,
                spawns: row.spawns,
                seconds: row.seconds.min(class_second_cap(header.duration)),
                kills: row.kills,
                deaths: row.deaths,
                assists: row.assists,
            }).collect(),
            weapons: weapons.into_iter().filter_map(|(weapon, row)| {
                if weapon.is_empty() { None } else { Some(WeaponOut { weapon, kills: row.kills, deaths: row.deaths }) }
            }).take(40).collect(),
        });
    }

    Ok(Report {
        parser: "peen-fortress-parse",
        version: 1,
        header: HeaderOut {
            map: header.map.trim().to_string(),
            server: header.server.trim().to_string(),
            nick: header.nick.trim().to_string(),
            duration: header.duration,
            ticks: header.ticks,
        },
        interval_per_tick: interval,
        players,
        deaths,
        chat,
    })
}

fn class_at(spawns: &[SpawnPoint], user: u16, tick: u32) -> Option<String> {
    let mut current = None;
    for spawn in spawns.iter().filter(|row| row.user == user) {
        if spawn.tick <= tick {
            current = Some(spawn.class_name.clone());
        } else {
            break;
        }
    }
    current
}

fn class_second_cap(duration: f32) -> u32 {
    if duration.is_finite() && duration > 0.0 {
        return (duration.round() as u32).clamp(1, 86_400);
    }
    86_400
}

fn seconds_between(start: u32, end: u32, interval: f32) -> u32 {
    if end <= start || interval <= 0.0 {
        return 0;
    }
    let seconds = (end - start) as f32 * interval;
    if !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    seconds.round().min(86_400.0) as u32
}

fn tick_num(tick: DemoTick) -> u32 {
    let mut low = 0u32;
    let mut high = u32::MAX;
    while low < high {
        let mid = low + (high - low) / 2;
        if tick > mid {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    low
}

fn clean_weapon(value: &str) -> Option<String> {
    let mut out = String::new();
    for character in value.chars() {
        if character.is_ascii_alphanumeric() || character == '_' || character == ':' || character == '-' {
            out.push(character.to_ascii_lowercase());
        }
        if out.len() == 80 {
            break;
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn clean_text(value: &str) -> String {
    value.chars().filter(|character| !character.is_control()).take(120).collect::<String>().trim().to_string()
}

fn steam64(value: &str) -> Result<Option<String>, Fail> {
    let text = value.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.len() == 17 && text.starts_with("7656119") && text.bytes().all(|byte| byte.is_ascii_digit()) {
        return Ok(Some(text.to_string()));
    }
    if let Some(account) = text.strip_prefix("[U:1:").and_then(|rest| rest.strip_suffix(']')) {
        return Ok(Some(account64(parse_u64(account)?)));
    }
    if let Some(rest) = text.strip_prefix("STEAM_").or_else(|| text.strip_prefix("steam_")) {
        let mut parts = rest.split(':');
        let _universe = parts.next();
        let auth = parts.next().unwrap_or("");
        let account = parts.next().unwrap_or("");
        if (auth == "0" || auth == "1") && parts.next().is_none() {
            let high = parse_u64(account)?;
            return Ok(Some(account64(high.saturating_mul(2).saturating_add(if auth == "1" { 1 } else { 0 }))));
        }
    }
    Ok(None)
}

fn parse_u64(value: &str) -> Result<u64, Fail> {
    value.parse::<u64>().map_err(|_| Fail("invalid steam id".to_string()))
}

fn account64(account: u64) -> String {
    STEAM64_BASE.saturating_add(account).to_string()
}
