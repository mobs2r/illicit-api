using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using GDWeave;
using GDWeave.Godot;
using GDWeave.Modding;

namespace ResupplyLocker.Webfishing;

public sealed class Mod : IMod, IDisposable
{
    private const string DefaultApiBase = "https://illicit.up.railway.app";
    private const string DefaultForkName = "resupply.locker";
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private readonly IModInterface? modInterface;
    private readonly CancellationTokenSource cancellation = new();
    private readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(8) };
    private readonly string apiBase;
    private readonly string forkName;
    private readonly string steamIdOverride;
    private Task? balanceLoop;

    public Mod(IModInterface modInterface)
    {
        this.modInterface = modInterface;
        apiBase = LoadApiBase();
        forkName = LoadForkName();
        steamIdOverride = LoadSteamIdOverride();
        modInterface.RegisterScriptMod(new PlayerDataBridgeScriptMod());
        modInterface.RegisterScriptMod(new MainMenuBridgeScriptMod());
        modInterface.Logger.Information("Resupply Locker WEBFISHING bridge loaded.");
        balanceLoop = Task.Run(() => MirrorLinkedSteamBalance(cancellation.Token), cancellation.Token);
    }

    public void Dispose()
    {
        cancellation.Cancel();
        try { balanceLoop?.Wait(TimeSpan.FromSeconds(1)); } catch { /* best effort shutdown */ }
        http.Dispose();
        cancellation.Dispose();
        modInterface?.Logger.Information("Resupply Locker WEBFISHING bridge unloaded.");
    }

    private async Task MirrorLinkedSteamBalance(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                var steamId = ResolveLocalSteamId();
                if (!string.IsNullOrWhiteSpace(steamId))
                {
                    var url = $"{apiBase}/api/integrations/webfishing/public-balance/{steamId}";
                    using var response = await http.GetAsync(url, token);
                    var text = await response.Content.ReadAsStringAsync(token);
                    if (!response.IsSuccessStatusCode)
                    {
                        modInterface?.Logger.Warning(
                            "Illicit WEBFISHING API returned {StatusCode} for Steam {SteamId}: {Body}",
                            (int)response.StatusCode,
                            steamId,
                            text.Length > 300 ? text[..300] : text
                        );
                        continue;
                    }
                    var payload = JsonSerializer.Deserialize<WebfishingBalance>(text, JsonOptions);
                    if (payload?.Linked == true)
                    {
                        var cachePath = GetBridgeCachePath();
                        Directory.CreateDirectory(Path.GetDirectoryName(cachePath)!);
                        var serverTitle = FormatServerTitle(forkName, payload.Username);
                        await File.WriteAllTextAsync(cachePath, decimal.Ceiling(Math.Max(0m, payload.WebfishingMoney)).ToString("0"), token);
                        await File.WriteAllTextAsync(
                            GetAvatarCachePath(),
                            JsonSerializer.Serialize(new
                            {
                                avatar_loadout = payload.AvatarLoadout ?? new Dictionary<string, JsonElement>(),
                                steam_id = steamId,
                                updated_at = DateTimeOffset.UtcNow
                            }),
                            token
                        );
                        await File.WriteAllTextAsync(GetServerTitleCachePath(), serverTitle, token);
                        await File.WriteAllTextAsync(
                            GetPresenceCachePath(),
                            JsonSerializer.Serialize(new
                            {
                                fork = forkName,
                                username = CleanTitleSegment(payload.Username, "Player", 32),
                                coins = Math.Max(0m, decimal.Ceiling(payload.WebfishingMoney)),
                                server_title = serverTitle,
                                steam_id = steamId,
                                updated_at = DateTimeOffset.UtcNow
                            }),
                            token
                        );
                        modInterface?.Logger.Information(
                            "Illicit WEBFISHING balance mirror found Steam {SteamId}: {Money}; title {Title}",
                            steamId,
                            payload.WebfishingMoney,
                            serverTitle
                        );
                    }
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch (Exception ex)
            {
                modInterface?.Logger.Warning(ex, "Illicit WEBFISHING balance mirror failed.");
            }

            try { await Task.Delay(TimeSpan.FromSeconds(30), token); }
            catch (OperationCanceledException) { return; }
        }
    }

    private static string GetBridgeCachePath()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_money.txt");
    }

    private static string GetServerTitleCachePath()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_server_title.txt");
    }

    private static string GetAvatarCachePath()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_avatar.json");
    }

    private static string GetPresenceCachePath()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_presence.json");
    }

    private static string FormatServerTitle(string forkName, string? username)
    {
        return $"{CleanTitleSegment(forkName, DefaultForkName, 40)} | {CleanTitleSegment(username, "Player", 32)}";
    }

    private static string CleanTitleSegment(string? value, string fallback, int maxLength)
    {
        var clean = System.Text.RegularExpressions.Regex.Replace(value ?? string.Empty, "\\s+", " ").Trim();
        if (string.IsNullOrWhiteSpace(clean)) clean = fallback;
        clean = clean.Replace("|", "/");
        return clean.Length <= maxLength ? clean : clean[..maxLength];
    }

    private static string LoadForkName()
    {
        var value = LoadConfigValue("ILLICIT_WEBFISHING_FORK", ["fork_name", "forkName"]);
        if (!string.IsNullOrWhiteSpace(value)) return CleanTitleSegment(value, DefaultForkName, 40);

        return DefaultForkName;
    }

    private static string LoadApiBase()
    {
        var value = LoadConfigValue("ILLICIT_WEBFISHING_API_URL", ["api_url", "apiUrl", "api_base", "apiBase"]);
        return string.IsNullOrWhiteSpace(value) ? DefaultApiBase : value.Trim().TrimEnd('/');
    }

    private static string LoadSteamIdOverride()
    {
        var value = LoadConfigValue("ILLICIT_WEBFISHING_STEAM_ID", ["steam_id", "steamId"]);
        return IsSteamId(value) ? value! : string.Empty;
    }

    private static string? LoadConfigValue(string envName, string[] configKeys)
    {
        var env = Environment.GetEnvironmentVariable(envName);
        if (!string.IsNullOrWhiteSpace(env)) return env;
        foreach (var path in CandidateConfigFiles())
        {
            try
            {
                if (!File.Exists(path)) continue;
                using var doc = JsonDocument.Parse(File.ReadAllText(path));
                foreach (var key in configKeys)
                {
                    if (doc.RootElement.TryGetProperty(key, out var value))
                    {
                        return value.GetString();
                    }
                }
            }
            catch
            {
                // Bad local config should not block WEBFISHING from launching.
            }
        }

        return null;
    }

    private static IEnumerable<string> CandidateConfigFiles()
    {
        yield return Path.Combine(AppContext.BaseDirectory, "config.json");
        yield return Path.Combine(AppContext.BaseDirectory, "IllicitWebfishingBridge.config.json");

        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        yield return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_config.json");
    }

    private string ResolveLocalSteamId()
    {
        if (IsSteamId(steamIdOverride)) return steamIdOverride;

        foreach (var manifest in CandidateAppManifests())
        {
            try
            {
                var text = File.ReadAllText(manifest);
                var match = System.Text.RegularExpressions.Regex.Match(text, "\"LastOwner\"\\s+\"(?<id>\\d{17})\"");
                if (match.Success) return match.Groups["id"].Value;
            }
            catch
            {
                // Keep scanning possible libraries.
            }
        }

        return string.Empty;
    }

    private static IEnumerable<string> CandidateAppManifests()
    {
        var yielded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var current = AppContext.BaseDirectory;
        if (!string.IsNullOrWhiteSpace(current))
        {
            DirectoryInfo? dir = null;
            try { dir = new DirectoryInfo(current); }
            catch { dir = null; }

            for (; dir != null; dir = dir.Parent)
            {
                var manifest = Path.Combine(dir.FullName, "steamapps", "appmanifest_3146520.acf");
                if (File.Exists(manifest) && yielded.Add(manifest)) yield return manifest;

                var localManifest = Path.Combine(dir.FullName, "appmanifest_3146520.acf");
                if (File.Exists(localManifest) && yielded.Add(localManifest)) yield return localManifest;
            }
        }

        var programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        if (!string.IsNullOrWhiteSpace(programFilesX86))
        {
            var manifest = Path.Combine(programFilesX86, "Steam", "steamapps", "appmanifest_3146520.acf");
            if (File.Exists(manifest) && yielded.Add(manifest)) yield return manifest;
        }

        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        if (!string.IsNullOrWhiteSpace(programFiles))
        {
            var manifest = Path.Combine(programFiles, "Steam", "steamapps", "appmanifest_3146520.acf");
            if (File.Exists(manifest) && yielded.Add(manifest)) yield return manifest;
        }

        var drives = DriveInfo.GetDrives().Where(drive => drive.IsReady);
        foreach (var drive in drives)
        {
            var steamLibraryManifest = Path.Combine(drive.RootDirectory.FullName, "SteamLibrary", "steamapps", "appmanifest_3146520.acf");
            if (File.Exists(steamLibraryManifest) && yielded.Add(steamLibraryManifest)) yield return steamLibraryManifest;

            var steamManifest = Path.Combine(drive.RootDirectory.FullName, "Steam", "steamapps", "appmanifest_3146520.acf");
            if (File.Exists(steamManifest) && yielded.Add(steamManifest)) yield return steamManifest;
        }
    }

    private static bool IsSteamId(string? value)
    {
        return !string.IsNullOrWhiteSpace(value)
            && value.Length == 17
            && value.All(char.IsDigit);
    }

    private sealed class WebfishingBalance
    {
        [JsonPropertyName("linked")]
        public bool Linked { get; set; }

        [JsonPropertyName("webfishing_money")]
        public decimal WebfishingMoney { get; set; }

        [JsonPropertyName("username")]
        public string? Username { get; set; }

        [JsonPropertyName("avatar_loadout")]
        public Dictionary<string, JsonElement>? AvatarLoadout { get; set; }
    }

    private static bool PathEndsWith(string path, string suffix)
    {
        return path.Replace('\\', '/').EndsWith(suffix, StringComparison.OrdinalIgnoreCase);
    }

    private static IEnumerable<Token> AppendTokens(IEnumerable<Token> tokens, string gdScript)
    {
        foreach (var token in tokens) yield return token;
        foreach (var token in ScriptTokenizer.Tokenize(gdScript)) yield return token;
    }

    private static IEnumerable<Token> InjectLine(uint baseIndent, string gdScript)
    {
        foreach (var token in ScriptTokenizer.Tokenize(gdScript, baseIndent)) yield return token;
    }

    private sealed class PlayerDataBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path)
        {
            return PathEndsWith(path, "Scenes/Singletons/playerdata.gdc");
        }

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            return AppendTokens(tokens, """

var _illicit_profile_timer = 0.0
var _illicit_avatar_cache = ""

func _ready():
	set_process(true)
	call_deferred("_illicit_apply_profile")

func _process(delta):
	_illicit_profile_timer += delta
	if _illicit_profile_timer >= 1.0:
		_illicit_profile_timer = 0.0
		_illicit_apply_profile()

func _illicit_read_text(path):
	var file = File.new()
	if !file.file_exists(path):
		return ""
	var error = file.open(path, File.READ)
	if error != OK:
		return ""
	var text = file.get_as_text()
	file.close()
	return text.strip_edges()

func _illicit_apply_profile():
	_illicit_apply_money()
	_illicit_apply_avatar()

func _illicit_apply_money():
	var text = _illicit_read_text("user://illicit_webfishing_money.txt")
	if text == "":
		return
	var amount = int(ceil(float(text)))
	if amount < 0:
		amount = 0
	if amount != money:
		money = amount

func _illicit_slot_id(slot, value):
	var clean = str(value).strip_edges().to_lower()
	if slot == "species":
		if clean == "dog":
			return "species_dog"
		return "species_cat"
	if slot == "pattern":
		var patterns = ["none", "collie", "tux", "spotted", "calico"]
		if patterns.has(clean):
			return "pattern_" + clean
		return "pattern_none"
	if slot == "primary_color":
		var colors = ["white", "tan", "brown", "red", "maroon", "grey", "green", "blue", "purple", "salmon", "yellow", "black", "teal", "olive", "orange"]
		if colors.has(clean):
			return "pcolor_" + clean
		return "pcolor_white"
	if slot == "secondary_color":
		var colors = ["white", "tan", "brown", "red", "maroon", "grey", "green", "blue", "purple", "salmon", "yellow", "black", "teal", "olive", "orange"]
		if colors.has(clean):
			return "scolor_" + clean
		return "scolor_white"
	if slot == "tail":
		if clean == "none":
			return "tail_none"
		if clean == "dog":
			return "tail_dog_thin"
		if clean == "fluffy":
			return "tail_dog_fluffy"
		if clean == "short":
			return "tail_dog_short"
		if clean == "fox":
			return "tail_fox"
		return "tail_cat"
	return ""

func _illicit_unlock_and_equip(slot, value):
	var item_id = _illicit_slot_id(slot, value)
	if item_id == "":
		return false
	if !Globals.cosmetic_data.has(item_id):
		return false
	if typeof(cosmetics_equipped) != TYPE_DICTIONARY || cosmetics_equipped.empty():
		cosmetics_equipped = FALLBACK_COSM.duplicate()
	if !cosmetics_unlocked.has(item_id):
		cosmetics_unlocked.append(item_id)
	if cosmetics_equipped.get(slot, "") == item_id:
		return false
	cosmetics_equipped[slot] = item_id
	return true

func _illicit_apply_avatar():
	var text = _illicit_read_text("user://illicit_webfishing_avatar.json")
	if text == "" || text == _illicit_avatar_cache:
		return
	var parsed = JSON.parse(text)
	if parsed.error != OK:
		return
	if typeof(parsed.result) != TYPE_DICTIONARY:
		return
	var data = parsed.result
	var loadout = data
	if data.has("avatar_loadout") && typeof(data["avatar_loadout"]) == TYPE_DICTIONARY:
		loadout = data["avatar_loadout"]
	var changed = false
	for slot in ["species", "pattern", "primary_color", "secondary_color", "tail"]:
		if loadout.has(slot):
			changed = _illicit_unlock_and_equip(slot, loadout[slot]) || changed
	_illicit_avatar_cache = text
	if changed:
		_illicit_refresh_player_model()

func _illicit_refresh_player_model():
	if !is_inside_tree():
		return
	for player in get_tree().get_nodes_in_group("controlled_player"):
		if player.has_method("_change_cosmetics"):
			player.call_deferred("_change_cosmetics")

""");
        }
    }

    private sealed class MainMenuBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path)
        {
            return PathEndsWith(path, "Scenes/Menus/Main Menu/main_menu.gdc");
        }

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var readyWaiter = new FunctionWaiter("_ready");
            var startLobbyWaiter = new FunctionWaiter("_start_lobby");

            foreach (var token in tokens)
            {
                if (readyWaiter.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_apply_server_title\")"))
                    {
                        yield return injected;
                    }
                    continue;
                }

                if (startLobbyWaiter.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "_illicit_prepare_lobby_title()"))
                    {
                        yield return injected;
                    }
                    continue;
                }

                yield return token;
            }

            foreach (var token in ScriptTokenizer.Tokenize("""

func _illicit_read_text(path):
	var file = File.new()
	if !file.file_exists(path):
		return ""
	var error = file.open(path, File.READ)
	if error != OK:
		return ""
	var text = file.get_as_text()
	file.close()
	return text.strip_edges()

func _illicit_apply_server_title():
	var title = _illicit_read_text("user://illicit_webfishing_server_title.txt")
	if title == "":
		return
	$"%lobbyname".placeholder_text = title
	if $"%lobbyname".text.strip_edges() == "":
		$"%lobbyname".text = title

func _illicit_prepare_lobby_title():
	_illicit_apply_server_title()

"""))
            {
                yield return token;
            }
        }
    }
}
