using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using GDWeave;
using GDWeave.Godot;
using GDWeave.Modding;

namespace ResupplyLocker.Webfishing;

public sealed class Mod : IMod, IDisposable
{
    private const string DefaultApiBase = "https://illicit.up.railway.app";
    private const string DefaultForkName = "illicit.page";
    private const string ModVersion = "1.0.0";
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private readonly IModInterface? modInterface;
    private readonly CancellationTokenSource cancellation = new();
    private readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private Task? bridgeLoop;
    private string apiBase = DefaultApiBase;
    private string forkName = DefaultForkName;
    private string steamIdOverride = string.Empty;
    private string accessToken = string.Empty;
    private string sessionId = string.Empty;
    private string eventNonce = string.Empty;
    private string instanceKey = string.Empty;
    private string accountUsername = string.Empty;
    private long nextSequence = 1;
    private DateTime nextAuthAttempt = DateTime.MinValue;
    private DateTime nextBalancePoll = DateTime.MinValue;
    private DateTime nextHeartbeat = DateTime.MinValue;
    private string lastError = string.Empty;
    private bool profileActive;

    public Mod(IModInterface modInterface)
    {
        this.modInterface = modInterface;
        ReloadConfiguration(force: true);
        RegisterScriptMods(modInterface);
        modInterface.Logger.Information("ResupplyLocker WEBFISHING {Version} loaded.", ModVersion);
        bridgeLoop = Task.Run(() => RunBridge(cancellation.Token), cancellation.Token);
    }

    private static void RegisterScriptMods(IModInterface modInterface)
    {
        var configured = LoadConfigValue("ILLICIT_WEBFISHING_DEBUG_SCRIPT_MODS", ["debug_script_mods", "debugScriptMods"]);
        var selected = string.IsNullOrWhiteSpace(configured)
            ? null
            : configured.Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
        bool Enabled(string name) => selected == null || selected.Contains("all") || selected.Contains(name);

        if (Enabled("playerdata")) modInterface.RegisterScriptMod(new PlayerDataBridgeScriptMod());
        if (Enabled("mainmenu")) modInterface.RegisterScriptMod(new MainMenuBridgeScriptMod());
        if (Enabled("saveselect")) modInterface.RegisterScriptMod(new SaveSelectBridgeScriptMod());
        if (Enabled("network")) modInterface.RegisterScriptMod(new SteamNetworkBridgeScriptMod());
        if (Enabled("shopbutton")) modInterface.RegisterScriptMod(new ShopButtonBridgeScriptMod());
        if (Enabled("sellbutton")) modInterface.RegisterScriptMod(new SellButtonBridgeScriptMod());
        if (Enabled("shop")) modInterface.RegisterScriptMod(new ShopBridgeScriptMod());

        if (selected != null)
            modInterface.Logger.Warning("ResupplyLocker script-mod diagnostic filter active: {ScriptMods}", string.Join(",", selected));
    }

    public void Dispose()
    {
        cancellation.Cancel();
        try { bridgeLoop?.Wait(TimeSpan.FromSeconds(2)); } catch { /* best effort shutdown */ }
        http.Dispose();
        cancellation.Dispose();
        modInterface?.Logger.Information("ResupplyLocker WEBFISHING unloaded.");
    }

    private async Task RunBridge(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                ReloadConfiguration();
                var wasActive = profileActive;
                profileActive = ReadProfileMode();
                if (!profileActive)
                {
                    if (wasActive && !string.IsNullOrWhiteSpace(sessionId)) await EndSession(token);
                    WriteBridgeState("native_save", authenticated: !string.IsNullOrWhiteSpace(accessToken));
                }
                else
                {
                    if (string.IsNullOrWhiteSpace(accessToken) && DateTime.UtcNow >= nextAuthAttempt)
                    {
                        nextAuthAttempt = DateTime.UtcNow.AddSeconds(15);
                        await AuthenticateWithSteam(token);
                    }
                    if (!string.IsNullOrWhiteSpace(accessToken) && string.IsNullOrWhiteSpace(sessionId))
                    {
                        await StartSession(token);
                    }
                    if (!string.IsNullOrWhiteSpace(sessionId))
                    {
                        await ProcessEventQueue(token);
                        if (DateTime.UtcNow >= nextBalancePoll)
                        {
                            nextBalancePoll = DateTime.UtcNow.AddSeconds(5);
                            await RefreshProfile(token);
                        }
                        if (DateTime.UtcNow >= nextHeartbeat)
                        {
                            nextHeartbeat = DateTime.UtcNow.AddSeconds(8);
                            await SendHeartbeat(token);
                        }
                    }
                }
            }
            catch (OperationCanceledException) { return; }
            catch (Exception ex)
            {
                lastError = ex.Message;
                WriteBridgeState("error", authenticated: !string.IsNullOrWhiteSpace(accessToken));
                modInterface?.Logger.Warning(ex, "ResupplyLocker bridge cycle failed.");
            }

            try { await Task.Delay(TimeSpan.FromMilliseconds(500), token); }
            catch (OperationCanceledException) { return; }
        }
    }

    private void ReloadConfiguration(bool force = false)
    {
        var configuredApi = LoadConfigValue("ILLICIT_WEBFISHING_API_URL", ["api_url", "apiUrl", "api_base", "apiBase"]);
        var nextApi = NormalizeApiBase(configuredApi) ?? DefaultApiBase;
        var nextFork = CleanTitleSegment(LoadConfigValue("ILLICIT_WEBFISHING_FORK", ["fork_name", "forkName"]), DefaultForkName, 40);
        var nextSteamId = LoadConfigValue("ILLICIT_WEBFISHING_STEAM_ID", ["steam_id", "steamId"]);
        if (!force && string.Equals(nextApi, apiBase, StringComparison.OrdinalIgnoreCase)
            && string.Equals(nextFork, forkName, StringComparison.Ordinal)
            && string.Equals(nextSteamId, steamIdOverride, StringComparison.Ordinal)) return;

        var changedInstance = !string.Equals(nextApi, apiBase, StringComparison.OrdinalIgnoreCase);
        apiBase = nextApi;
        forkName = nextFork;
        steamIdOverride = IsSteamId(nextSteamId) ? nextSteamId! : string.Empty;
        if (changedInstance || force)
        {
            accessToken = LoadStoredCredential(apiBase);
            ResetSession();
            nextAuthAttempt = DateTime.MinValue;
            nextBalancePoll = DateTime.MinValue;
        }
    }

    private static string? NormalizeApiBase(string? value)
    {
        var candidate = string.IsNullOrWhiteSpace(value) ? DefaultApiBase : value.Trim().TrimEnd('/');
        if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme != Uri.UriSchemeHttps && !(uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback)) return null;
        return uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
    }

    private async Task AuthenticateWithSteam(CancellationToken token)
    {
        var steamId = ResolveLocalSteamId();
        if (string.IsNullOrWhiteSpace(steamId)) throw new InvalidOperationException("Could not resolve the local Steam profile.");
        using var ticket = SteamTicket.Create();
        if (ticket == null) throw new InvalidOperationException("Steam has not finished initializing its auth ticket API.");
        var payload = new
        {
            steam_id = steamId,
            auth_ticket = ticket.Hex,
            device_id = GetOrCreateDeviceId(),
            display_name = "ResupplyLocker WEBFISHING",
            client_version = ModVersion,
            native_save_preserved = true,
            local_save_deleted = false
        };
        var response = await SendJson(HttpMethod.Post, "/api/integrations/webfishing/steam-auth", payload, token, authenticated: false);
        if (!response.Success) throw new InvalidOperationException($"Steam link failed ({(int)response.Status}): {response.Error}");
        using var document = JsonDocument.Parse(response.Body);
        var root = document.RootElement;
        accessToken = ReadString(root, "access_token");
        if (string.IsNullOrWhiteSpace(accessToken)) throw new InvalidOperationException("The WEBFISHING API did not return an access token.");
        if (root.TryGetProperty("account", out var account))
            accountUsername = ReadString(account, "username");
        SaveStoredCredential(apiBase, accessToken);
        lastError = string.Empty;
        modInterface?.Logger.Information("Authenticated WEBFISHING Steam profile {SteamId} with {ApiBase}.", steamId, apiBase);
    }

    private async Task StartSession(CancellationToken token)
    {
        var payload = new
        {
            mod_version = ModVersion,
            game_build = ResolveGameBuild(),
            native_save_slot = 4,
            native_save_preserved = true
        };
        var response = await SendJson(HttpMethod.Post, "/api/integrations/webfishing/session/start", payload, token);
        if (response.Status == HttpStatusCode.Unauthorized)
        {
            InvalidateCredential();
            return;
        }
        using var document = JsonDocument.Parse(response.Body);
        var root = document.RootElement;
        if (!response.Success)
        {
            lastError = ReadString(root, "error");
            WriteBridgeState("quarantined", authenticated: true);
            throw new InvalidOperationException(lastError.Length > 0 ? lastError : "WEBFISHING session was rejected.");
        }
        if (!root.TryGetProperty("session", out var session)) throw new InvalidOperationException("WEBFISHING session response is incomplete.");
        sessionId = ReadString(session, "id");
        instanceKey = ReadString(session, "instance_key");
        eventNonce = ReadString(root, "event_nonce");
        nextSequence = ReadLong(root, "next_sequence", 1);
        if (string.IsNullOrWhiteSpace(sessionId) || string.IsNullOrWhiteSpace(instanceKey) || string.IsNullOrWhiteSpace(eventNonce))
            throw new InvalidOperationException("WEBFISHING session credentials are incomplete.");
        lastError = string.Empty;
        UpdateMoneyCache(root);
        WriteBridgeState("active", authenticated: true);
        modInterface?.Logger.Information("WEBFISHING session {SessionId} started for instance {InstanceKey}.", sessionId, instanceKey);
    }

    private async Task EndSession(CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(sessionId) || string.IsNullOrWhiteSpace(accessToken)) { ResetSession(); return; }
        try { await SendJson(HttpMethod.Post, "/api/integrations/webfishing/session/end", new { session_id = sessionId }, token); }
        catch { /* the server expires stale sessions */ }
        ResetSession();
    }

    private async Task RefreshProfile(CancellationToken token)
    {
        var response = await SendJson(HttpMethod.Get, "/api/integrations/webfishing/profile", null, token);
        if (response.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
        if (!response.Success) throw new InvalidOperationException(response.Error);
        using var document = JsonDocument.Parse(response.Body);
        UpdateMoneyCache(document.RootElement);
        UpdateAvatarCache(document.RootElement);
    }

    private async Task SendHeartbeat(CancellationToken token)
    {
        var lobby = ReadJsonObject(GetLobbyCachePath());
        var payload = new
        {
            session_id = sessionId,
            lobby_id = lobby?["lobby_id"]?.GetValue<string>(),
            lobby_owner_steam_id = lobby?["lobby_owner_steam_id"]?.GetValue<string>(),
            lobby_open = lobby?["lobby_open"]?.GetValue<bool>() == true,
            scene = lobby?["scene"]?.GetValue<string>() ?? "game"
        };
        var response = await SendJson(HttpMethod.Post, "/api/integrations/webfishing/session/heartbeat", payload, token);
        if (response.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
        if (response.Status == HttpStatusCode.Conflict) { ResetSession(); return; }
        if (!response.Success) throw new InvalidOperationException(response.Error);
    }

    private async Task ProcessEventQueue(CancellationToken token)
    {
        var lines = DrainEventQueue()
            .Select(NormalizeQueuedEvent)
            .Where(line => !string.IsNullOrWhiteSpace(line))
            .ToList();
        if (lines.Count == 0) return;
        for (var index = 0; index < lines.Count; index++)
        {
            var line = lines[index];
            try
            {
                var node = JsonNode.Parse(line) as JsonObject;
                if (node == null) continue;
                if (string.IsNullOrWhiteSpace(node["client_event_id"]?.GetValue<string>()))
                    node["client_event_id"] = Guid.NewGuid().ToString();
                node["sequence"] = nextSequence;
                node["event_nonce"] = eventNonce;
                var response = await SendJson(HttpMethod.Post, "/api/integrations/webfishing/events/commit", new
                {
                    session_id = sessionId,
                    @event = node
                }, token);
                if (response.Status == HttpStatusCode.Unauthorized)
                {
                    RequeueEvents(lines.Skip(index));
                    InvalidateCredential();
                    return;
                }
                if (response.Status == HttpStatusCode.Conflict)
                {
                    RequeueEvents(lines.Skip(index));
                    ResetSession();
                    return;
                }
                using var document = JsonDocument.Parse(response.Body);
                var root = document.RootElement;
                if (root.TryGetProperty("duplicate", out var duplicate) && duplicate.ValueKind == JsonValueKind.True)
                {
                    // The original response was lost after the server committed it. The
                    // nonce itself is intentionally not recoverable from its stored hash,
                    // so reconnect before committing the next queued event.
                    RequeueEvents(lines.Skip(index + 1));
                    UpdateMoneyCache(root);
                    ResetSession();
                    return;
                }
                var nextNonceValue = ReadString(root, "event_nonce");
                var nextSequenceValue = ReadLong(root, "next_sequence", 0);
                if (!string.IsNullOrWhiteSpace(nextNonceValue) && nextSequenceValue > 0)
                {
                    eventNonce = nextNonceValue;
                    nextSequence = nextSequenceValue;
                }
                UpdateMoneyCache(root);
                if (!response.Success)
                {
                    lastError = root.TryGetProperty("event", out var eventResult)
                        ? ReadString(eventResult, "reason")
                        : ReadString(root, "error");
                    modInterface?.Logger.Warning("WEBFISHING event rejected: {Reason}", lastError);
                }
                else lastError = string.Empty;
                WriteBridgeState("active", authenticated: true);
            }
            catch (OperationCanceledException) { RequeueEvents(lines.Skip(index)); throw; }
            catch (Exception ex)
            {
                RequeueEvents(lines.Skip(index));
                throw new InvalidOperationException($"Could not commit queued WEBFISHING event: {ex.Message}", ex);
            }
        }
    }

    private List<string> DrainEventQueue()
    {
        var path = GetEventQueuePath();
        if (!File.Exists(path)) return [];
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var stream = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite);
        using var reader = new StreamReader(stream, Encoding.UTF8, leaveOpen: true);
        var text = reader.ReadToEnd();
        stream.SetLength(0);
        stream.Flush(true);
        return text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).ToList();
    }

    private void RequeueEvents(IEnumerable<string> lines)
    {
        var pending = lines.Where(line => !string.IsNullOrWhiteSpace(line)).ToArray();
        if (pending.Length == 0) return;
        var path = GetEventQueuePath();
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.AppendAllText(path, string.Join(Environment.NewLine, pending) + Environment.NewLine, Encoding.UTF8);
    }

    private static string NormalizeQueuedEvent(string line)
    {
        try
        {
            var node = JsonNode.Parse(line) as JsonObject;
            if (node == null) return string.Empty;
            if (string.IsNullOrWhiteSpace(node["client_event_id"]?.GetValue<string>()))
                node["client_event_id"] = Guid.NewGuid().ToString();
            node.Remove("sequence");
            node.Remove("event_nonce");
            return node.ToJsonString();
        }
        catch { return string.Empty; }
    }

    private async Task<ApiResponse> SendJson(HttpMethod method, string route, object? payload, CancellationToken token, bool authenticated = true)
    {
        using var request = new HttpRequestMessage(method, $"{apiBase}{route}");
        if (authenticated && !string.IsNullOrWhiteSpace(accessToken))
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        request.Headers.UserAgent.ParseAdd($"ResupplyLocker-WEBFISHING/{ModVersion}");
        if (payload != null)
            request.Content = new StringContent(JsonSerializer.Serialize(payload, JsonOptions), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request, token);
        var body = await response.Content.ReadAsStringAsync(token);
        var error = body;
        try
        {
            using var parsed = JsonDocument.Parse(body);
            error = ReadString(parsed.RootElement, "error");
        }
        catch { /* retain raw body */ }
        return new ApiResponse(response.StatusCode, body, error);
    }

    private void UpdateMoneyCache(JsonElement root)
    {
        var source = root;
        if (root.TryGetProperty("balance", out var nested) && nested.ValueKind == JsonValueKind.Object) source = nested;
        var amount = ReadDecimal(source, "webfishing_money", decimal.MinValue);
        if (amount == decimal.MinValue && root.TryGetProperty("account", out var account))
            amount = ReadDecimal(account, "webfishing_money", decimal.MinValue);
        if (amount == decimal.MinValue) return;
        WriteText(GetMoneyCachePath(), decimal.Ceiling(Math.Max(0m, amount)).ToString("0"));
    }

    private void UpdateAvatarCache(JsonElement root)
    {
        JsonElement loadout = default;
        if (root.TryGetProperty("avatar_loadout", out var direct)) loadout = direct;
        else if (root.TryGetProperty("profile", out var profile) && profile.TryGetProperty("avatar_loadout", out var nested)) loadout = nested;
        if (loadout.ValueKind != JsonValueKind.Object) return;
        WriteText(GetAvatarCachePath(), JsonSerializer.Serialize(new { avatar_loadout = loadout, updated_at = DateTimeOffset.UtcNow }));
        WriteText(GetServerTitleCachePath(), FormatServerTitle(forkName,
            string.IsNullOrWhiteSpace(accountUsername) ? ResolveLocalSteamId() : accountUsername));
    }

    private void WriteBridgeState(string status, bool authenticated)
    {
        WriteText(GetBridgeStatePath(), JsonSerializer.Serialize(new
        {
            status,
            authenticated,
            api_origin = apiBase,
            instance_key = instanceKey,
            session_id = string.IsNullOrWhiteSpace(sessionId) ? null : sessionId,
            next_sequence = nextSequence,
            profile_slot = 4,
            native_slots_preserved = new[] { 0, 1, 2, 3 },
            error = string.IsNullOrWhiteSpace(lastError) ? null : lastError,
            updated_at = DateTimeOffset.UtcNow
        }));
    }

    private void ResetSession()
    {
        sessionId = string.Empty;
        eventNonce = string.Empty;
        instanceKey = string.Empty;
        nextSequence = 1;
        nextHeartbeat = DateTime.MinValue;
    }

    private void InvalidateCredential()
    {
        accessToken = string.Empty;
        ResetSession();
        try { File.Delete(GetCredentialPath(apiBase)); } catch { /* best effort */ }
        nextAuthAttempt = DateTime.UtcNow.AddSeconds(5);
    }

    private bool ReadProfileMode()
    {
        try { return File.ReadAllText(GetProfileModePath()).Trim() == "1"; }
        catch { return false; }
    }

    private static string LoadStoredCredential(string origin)
    {
        try
        {
            var node = ReadJsonObject(GetCredentialPath(origin));
            return node?["access_token"]?.GetValue<string>() ?? string.Empty;
        }
        catch { return string.Empty; }
    }

    private static void SaveStoredCredential(string origin, string token)
    {
        WriteText(GetCredentialPath(origin), JsonSerializer.Serialize(new { api_origin = origin, access_token = token, updated_at = DateTimeOffset.UtcNow }));
    }

    private static JsonObject? ReadJsonObject(string path)
    {
        try { return File.Exists(path) ? JsonNode.Parse(File.ReadAllText(path)) as JsonObject : null; }
        catch { return null; }
    }

    private static void WriteText(string path, string value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, value, Encoding.UTF8);
    }

    private static string GetUserDataPath()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver");
    }

    private static string GetMoneyCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_money.txt");
    private static string GetAvatarCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_avatar.json");
    private static string GetServerTitleCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_server_title.txt");
    private static string GetBridgeStatePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_bridge_state.json");
    private static string GetLobbyCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_lobby.json");
    private static string GetEventQueuePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_events.jsonl");
    private static string GetProfileModePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_profile_active.txt");
    private static string GetDeviceIdPath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_device_id.txt");

    private static string GetCredentialPath(string origin)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(origin))).ToLowerInvariant()[..20];
        return Path.Combine(GetUserDataPath(), $"illicit_webfishing_token_{hash}.json");
    }

    private static string GetOrCreateDeviceId()
    {
        var path = GetDeviceIdPath();
        try
        {
            var existing = File.Exists(path) ? File.ReadAllText(path).Trim() : string.Empty;
            if (Guid.TryParse(existing, out _)) return existing;
        }
        catch { /* create below */ }
        var value = Guid.NewGuid().ToString();
        WriteText(path, value);
        return value;
    }

    private static string FormatServerTitle(string fork, string? username) => $"{CleanTitleSegment(fork, DefaultForkName, 40)} | {CleanTitleSegment(username, "Player", 32)}";

    private static string CleanTitleSegment(string? value, string fallback, int maxLength)
    {
        var clean = System.Text.RegularExpressions.Regex.Replace(value ?? string.Empty, "\\s+", " ").Trim();
        if (string.IsNullOrWhiteSpace(clean)) clean = fallback;
        clean = clean.Replace("|", "/");
        return clean.Length <= maxLength ? clean : clean[..maxLength];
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
                    if (doc.RootElement.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String) return value.GetString();
            }
            catch { /* malformed local config must not block game launch */ }
        }
        return null;
    }

    private static IEnumerable<string> CandidateConfigFiles()
    {
        var assemblyDirectory = Path.GetDirectoryName(typeof(Mod).Assembly.Location);
        if (!string.IsNullOrWhiteSpace(assemblyDirectory))
        {
            yield return Path.Combine(assemblyDirectory, "config.json");
            yield return Path.Combine(assemblyDirectory, "IllicitWebfishingBridge.config.json");
        }
        yield return Path.Combine(AppContext.BaseDirectory, "config.json");
        yield return Path.Combine(AppContext.BaseDirectory, "IllicitWebfishingBridge.config.json");
        yield return Path.Combine(GetUserDataPath(), "illicit_webfishing_config.json");
    }

    private string ResolveLocalSteamId()
    {
        if (IsSteamId(steamIdOverride)) return steamIdOverride;
        foreach (var manifest in CandidateAppManifests())
        {
            try
            {
                var match = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(manifest), "\"LastOwner\"\\s+\"(?<id>\\d{17})\"");
                if (match.Success) return match.Groups["id"].Value;
            }
            catch { /* keep scanning */ }
        }
        return string.Empty;
    }

    private string ResolveGameBuild()
    {
        foreach (var manifest in CandidateAppManifests())
        {
            try
            {
                var match = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(manifest), "\"buildid\"\\s+\"(?<id>\\d+)\"", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                if (match.Success) return match.Groups["id"].Value;
            }
            catch { /* keep scanning */ }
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
            try { dir = new DirectoryInfo(current); } catch { /* ignored */ }
            for (; dir != null; dir = dir.Parent)
            {
                foreach (var candidate in new[] { Path.Combine(dir.FullName, "steamapps", "appmanifest_3146520.acf"), Path.Combine(dir.FullName, "appmanifest_3146520.acf") })
                    if (File.Exists(candidate) && yielded.Add(candidate)) yield return candidate;
            }
        }
        foreach (var drive in DriveInfo.GetDrives().Where(drive => drive.IsReady))
        {
            foreach (var candidate in new[]
            {
                Path.Combine(drive.RootDirectory.FullName, "SteamLibrary", "steamapps", "appmanifest_3146520.acf"),
                Path.Combine(drive.RootDirectory.FullName, "Steam", "steamapps", "appmanifest_3146520.acf")
            }) if (File.Exists(candidate) && yielded.Add(candidate)) yield return candidate;
        }
    }

    private static bool IsSteamId(string? value) => !string.IsNullOrWhiteSpace(value) && value.Length == 17 && value.All(char.IsDigit);

    private static string ReadString(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value)) return string.Empty;
        return value.ValueKind == JsonValueKind.String ? value.GetString() ?? string.Empty : value.ToString();
    }

    private static long ReadLong(JsonElement element, string name, long fallback)
    {
        return element.TryGetProperty(name, out var value) && value.TryGetInt64(out var number) ? number : fallback;
    }

    private static decimal ReadDecimal(JsonElement element, string name, decimal fallback)
    {
        return element.TryGetProperty(name, out var value) && value.TryGetDecimal(out var number) ? number : fallback;
    }

    private sealed record ApiResponse(HttpStatusCode Status, string Body, string Error)
    {
        public bool Success => (int)Status is >= 200 and < 300;
    }

    private sealed class SteamTicket : IDisposable
    {
        private readonly IntPtr user;
        private readonly uint handle;
        public string Hex { get; }

        private SteamTicket(IntPtr user, uint handle, string hex) { this.user = user; this.handle = handle; Hex = hex; }

        public static SteamTicket? Create()
        {
            try
            {
                var user = SteamNative.SteamAPI_SteamUser_v023();
                if (user == IntPtr.Zero) return null;
                var buffer = new byte[4096];
                var handle = SteamNative.SteamAPI_ISteamUser_GetAuthSessionTicket(user, buffer, buffer.Length, out var length, IntPtr.Zero);
                if (handle == 0 || length == 0 || length > buffer.Length) return null;
                return new SteamTicket(user, handle, Convert.ToHexString(buffer.AsSpan(0, (int)length)).ToLowerInvariant());
            }
            catch { return null; }
        }

        public void Dispose()
        {
            try { if (user != IntPtr.Zero && handle != 0) SteamNative.SteamAPI_ISteamUser_CancelAuthTicket(user, handle); } catch { /* ignored */ }
        }
    }

    private static class SteamNative
    {
        [DllImport("steam_api64.dll", CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr SteamAPI_SteamUser_v023();

        [DllImport("steam_api64.dll", CallingConvention = CallingConvention.Cdecl)]
        internal static extern uint SteamAPI_ISteamUser_GetAuthSessionTicket(IntPtr self, [Out] byte[] ticket, int maxTicket, out uint ticketLength, IntPtr identity);

        [DllImport("steam_api64.dll", CallingConvention = CallingConvention.Cdecl)]
        internal static extern void SteamAPI_ISteamUser_CancelAuthTicket(IntPtr self, uint authTicket);
    }

    private static bool PathEndsWith(string path, string suffix) => path.Replace('\\', '/').EndsWith(suffix, StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<Token> AppendTokens(IEnumerable<Token> tokens, string gdScript)
    {
        foreach (var token in tokens) yield return token;
        foreach (var token in ScriptTokenizer.Tokenize(gdScript)) yield return token;
    }

    private static IEnumerable<Token> InjectLine(uint baseIndent, string gdScript)
    {
        foreach (var token in ScriptTokenizer.Tokenize(gdScript, baseIndent)) yield return token;
    }

    private static IEnumerable<Token> InjectNearIdentifierLine(
        IEnumerable<Token> tokens,
        IReadOnlyCollection<string> identifiers,
        string gdScript,
        bool before,
        bool onlyOnce = true)
    {
        var line = new List<Token>();
        var injectedOnce = false;
        foreach (var token in tokens)
        {
            line.Add(token);
            if (token.Type != TokenType.Newline && token.Type != TokenType.Eof) continue;
            var lineIdentifiers = line
                .OfType<IdentifierToken>()
                .Select(identifier => identifier.Name)
                .ToHashSet(StringComparer.Ordinal);
            var match = (!onlyOnce || !injectedOnce)
                && identifiers.All(lineIdentifiers.Contains)
                && !line.Any(candidate => candidate.Type == TokenType.PrFunction);
            if (match && before)
                foreach (var injected in InjectLine(1, gdScript)) yield return injected;
            foreach (var original in line) yield return original;
            if (match && !before)
                foreach (var injected in InjectLine(1, gdScript)) yield return injected;
            if (match) injectedOnce = true;
            line.Clear();
        }
        foreach (var original in line) yield return original;
    }

    private sealed class PlayerDataBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/Singletons/playerdata.gdc");

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            // Match the one inventory.append(entry) line inside _add_item. Matching every
            // append call would also instrument inventory validation and unrelated arrays.
            var patched = InjectNearIdentifierLine(
                tokens,
                ["inventory", "append", "entry"],
                "_illicit_queue_acquisition(entry[\"id\"], entry[\"ref\"], entry[\"size\"], entry[\"quality\"])",
                before: false);
            return AppendTokens(patched, """

var _illicit_profile_timer = 0.0
var _illicit_avatar_cache = ""
var _illicit_profile_mode_cache = -1

func _ready():
	set_process(true)
	call_deferred("_illicit_apply_profile")

func _process(delta):
	_illicit_profile_timer += delta
	if _illicit_profile_timer >= 0.5:
		_illicit_profile_timer = 0.0
		_illicit_write_profile_mode()
		_illicit_apply_profile()

func _illicit_read_text(path):
	var file = File.new()
	if !file.file_exists(path): return ""
	if file.open(path, File.READ) != OK: return ""
	var text = file.get_as_text()
	file.close()
	return text.strip_edges()

func _illicit_write_profile_mode():
	var active = 1 if UserSave.current_loaded_slot == 4 else 0
	if active == _illicit_profile_mode_cache: return
	_illicit_profile_mode_cache = active
	var file = File.new()
	if file.open("user://illicit_webfishing_profile_active.txt", File.WRITE) == OK:
		file.store_string(str(active))
		file.close()

func _illicit_profile_enabled():
	return UserSave.current_loaded_slot == 4

func _illicit_queue_event(data):
	if !_illicit_profile_enabled() or typeof(data) != TYPE_DICTIONARY: return
	data["client_time_ms"] = OS.get_system_time_msecs()
	var file = File.new()
	var mode = File.READ_WRITE if file.file_exists("user://illicit_webfishing_events.jsonl") else File.WRITE
	if file.open("user://illicit_webfishing_events.jsonl", mode) != OK: return
	if mode == File.READ_WRITE: file.seek_end()
	file.store_line(to_json(data))
	file.close()

func _illicit_queue_acquisition(item_id, ref, size, quality):
	if !_illicit_profile_enabled() or !Globals.item_data.has(item_id): return
	_illicit_queue_event({"type":"item_acquired", "native_item_id":str(item_id), "local_ref":str(ref), "quantity":1, "size":float(size), "quality":int(quality)})

func _illicit_queue_sale(ref):
	if !_illicit_profile_enabled(): return
	var item = _find_item_code(ref)
	if typeof(item) != TYPE_DICTIONARY or item.empty(): return
	_illicit_queue_event({"type":"item_sale", "native_item_id":str(item.get("id", "")), "local_ref":str(ref), "quantity":1, "amount":float(_get_item_worth(ref))})

func _illicit_queue_sell_all():
	if !_illicit_profile_enabled(): return
	for item in inventory:
		var file = Globals.item_data[item["id"]]["file"]
		if file.unselectable or not file.can_be_sold or locked_refs.has(item["ref"]): continue
		_illicit_queue_sale(item["ref"])

func _illicit_queue_purchase(native_id, amount, label):
	if !_illicit_profile_enabled() or float(amount) <= 0.0: return
	_illicit_queue_event({"type":"shop_purchase", "native_item_id":str(native_id), "amount":float(amount), "payload":{"label":str(label)}})

func _illicit_apply_profile():
	if !_illicit_profile_enabled(): return
	var text = _illicit_read_text("user://illicit_webfishing_money.txt")
	if text != "": money = max(0, int(ceil(float(text))))
	_illicit_apply_avatar()

func _illicit_slot_id(slot, value):
	var clean = str(value).strip_edges().to_lower()
	if slot == "species": return "species_dog" if clean == "dog" else "species_cat"
	if slot == "pattern": return "pattern_" + clean if ["none", "collie", "tux", "spotted", "calico"].has(clean) else "pattern_none"
	if slot == "primary_color": return "pcolor_" + clean
	if slot == "secondary_color": return "scolor_" + clean
	if slot == "tail":
		if clean == "none": return "tail_none"
		if clean == "dog": return "tail_dog_thin"
		if clean == "fluffy": return "tail_dog_fluffy"
		if clean == "short": return "tail_dog_short"
		if clean == "fox": return "tail_fox"
		return "tail_cat"
	return ""

func _illicit_apply_avatar():
	var text = _illicit_read_text("user://illicit_webfishing_avatar.json")
	if text == "" or text == _illicit_avatar_cache: return
	var parsed = JSON.parse(text)
	if parsed.error != OK or typeof(parsed.result) != TYPE_DICTIONARY: return
	var loadout = parsed.result.get("avatar_loadout", parsed.result)
	if typeof(loadout) != TYPE_DICTIONARY: return
	var changed = false
	for slot in ["species", "pattern", "primary_color", "secondary_color", "tail"]:
		if !loadout.has(slot): continue
		var item_id = _illicit_slot_id(slot, loadout[slot])
		if item_id == "" or !Globals.cosmetic_data.has(item_id): continue
		if !cosmetics_unlocked.has(item_id): cosmetics_unlocked.append(item_id)
		if cosmetics_equipped.get(slot, "") != item_id:
			cosmetics_equipped[slot] = item_id
			changed = true
	_illicit_avatar_cache = text
	if changed:
		for player in get_tree().get_nodes_in_group("controlled_player"):
			if player.has_method("_change_cosmetics"): player.call_deferred("_change_cosmetics")

""");
        }
    }

    private sealed class MainMenuBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/Menus/Main Menu/main_menu.gdc");

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var ready = new FunctionWaiter("_ready");
            var startLobby = new FunctionWaiter("_start_lobby");
            var list = new FunctionWaiter("_lobby_list_returned");
            foreach (var token in tokens)
            {
                if (ready.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_install_marker\")\ncall_deferred(\"_illicit_apply_server_title\")")) yield return injected;
                    continue;
                }
                if (startLobby.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "_illicit_apply_server_title()")) yield return injected;
                    continue;
                }
                if (list.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "lobbies = Network._illicit_filter_lobbies(lobbies)")) yield return injected;
                    continue;
                }
                yield return token;
            }
            foreach (var token in ScriptTokenizer.Tokenize("""

func _illicit_read_text(path):
	var file = File.new()
	if !file.file_exists(path) or file.open(path, File.READ) != OK: return ""
	var text = file.get_as_text()
	file.close()
	return text.strip_edges()

func _illicit_install_marker():
	if has_node("ResupplyLockerLoaded"): return
	var marker = Label.new()
	marker.name = "ResupplyLockerLoaded"
	marker.text = "ϟ"
	marker.hint_tooltip = "ResupplyLocker loaded"
	marker.modulate = Color("ef271b")
	marker.rect_position = Vector2(14, 12)
	marker.rect_min_size = Vector2(28, 28)
	marker.align = Label.ALIGN_CENTER
	add_child(marker)

func _illicit_apply_server_title():
	var title = _illicit_read_text("user://illicit_webfishing_server_title.txt")
	if title == "": return
	$"%lobbyname".placeholder_text = title
	if $"%lobbyname".text.strip_edges() == "": $"%lobbyname".text = title

""")) yield return token;
        }
    }

    private sealed class SaveSelectBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/Menus/Main Menu/save_select.gdc");

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var refresh = new FunctionWaiter("_refresh");
            var selected = new FunctionWaiter("_save_selected");
            foreach (var token in tokens)
            {
                if (refresh.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_add_resupply_profile\")")) yield return injected;
                    continue;
                }
                if (selected.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "_illicit_set_profile_mode(slot == 4)")) yield return injected;
                    continue;
                }
                yield return token;
            }
            foreach (var token in ScriptTokenizer.Tokenize("""

func _illicit_set_profile_mode(active):
	var file = File.new()
	if file.open("user://illicit_webfishing_profile_active.txt", File.WRITE) == OK:
		file.store_string("1" if active else "0")
		file.close()

func _illicit_config_origin():
	var file = File.new()
	if !file.file_exists("user://illicit_webfishing_config.json") or file.open("user://illicit_webfishing_config.json", File.READ) != OK: return "https://illicit.up.railway.app"
	var parsed = JSON.parse(file.get_as_text())
	file.close()
	if parsed.error == OK and typeof(parsed.result) == TYPE_DICTIONARY: return str(parsed.result.get("api_url", "https://illicit.up.railway.app"))
	return "https://illicit.up.railway.app"

func _illicit_add_resupply_profile():
	if !is_instance_valid(box) or box.has_node("ResupplyLockerProfile"): return
	var profile = Button.new()
	profile.name = "ResupplyLockerProfile"
	profile.text = "ϟ  ResupplyLocker Profile"
	profile.hint_tooltip = "Uses isolated save slot 5; native slots 1-4 stay untouched."
	profile.connect("pressed", self, "_save_selected", [4])
	box.add_child(profile)
	box.move_child(profile, 0)
	var row = HBoxContainer.new()
	row.name = "ResupplyLockerHost"
	var host = LineEdit.new()
	host.name = "Host"
	host.text = _illicit_config_origin()
	host.placeholder_text = "https://illicit.up.railway.app"
	host.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var apply = Button.new()
	apply.text = "Use Host"
	apply.connect("pressed", self, "_illicit_save_host", [host])
	row.add_child(host)
	row.add_child(apply)
	box.add_child(row)
	box.move_child(row, 1)

func _illicit_save_host(host):
	var origin = str(host.text).strip_edges()
	while origin.ends_with("/"): origin = origin.substr(0, origin.length() - 1)
	if !origin.begins_with("https://") and !origin.begins_with("http://localhost"):
		host.text = "https://illicit.up.railway.app"
		return
	var file = File.new()
	if file.open("user://illicit_webfishing_config.json", File.WRITE) == OK:
		file.store_string(to_json({"api_url":origin, "fork_name":"illicit.page"}))
		file.close()
	host.text = origin

""")) yield return token;
        }
    }

    private sealed class SteamNetworkBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/Singletons/SteamNetwork.gdc");

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var created = new FunctionWaiter("_on_Lobby_Created");
            var connect = new FunctionWaiter("_connect_to_lobby");
            var joined = new FunctionWaiter("_on_Lobby_Joined");
            var leave = new FunctionWaiter("_leave_lobby");
            foreach (var token in tokens)
            {
                if (created.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_stamp_lobby\", lobby_id, connect)")) yield return injected;
                    continue;
                }
                if (connect.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "if !_illicit_lobby_allowed(id):\n\tPopupMessage._show_popup(\"This lobby uses a different ResupplyLocker instance.\")\n\treturn")) yield return injected;
                    continue;
                }
                if (joined.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_write_lobby_state\", lobby_id, response == 1)")) yield return injected;
                    continue;
                }
                if (leave.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "_illicit_write_lobby_state(STEAM_LOBBY_ID, false)")) yield return injected;
                    continue;
                }
                yield return token;
            }
            foreach (var token in ScriptTokenizer.Tokenize("""

func _illicit_bridge_state():
	var file = File.new()
	if !file.file_exists("user://illicit_webfishing_bridge_state.json") or file.open("user://illicit_webfishing_bridge_state.json", File.READ) != OK: return {}
	var parsed = JSON.parse(file.get_as_text())
	file.close()
	return parsed.result if parsed.error == OK and typeof(parsed.result) == TYPE_DICTIONARY else {}

func _illicit_instance_key():
	return str(_illicit_bridge_state().get("instance_key", ""))

func _illicit_filter_lobbies(lobbies):
	var key = _illicit_instance_key()
	if key == "": return []
	var filtered = []
	for lobby in lobbies:
		if Steam.getLobbyData(lobby, "resupply_instance") == key: filtered.append(lobby)
	return filtered

func _illicit_lobby_allowed(lobby_id):
	var key = _illicit_instance_key()
	return key != "" and Steam.getLobbyData(lobby_id, "resupply_instance") == key

func _illicit_stamp_lobby(lobby_id, connect):
	if connect != 1: return
	var state = _illicit_bridge_state()
	var key = str(state.get("instance_key", ""))
	if key == "": return
	Steam.setLobbyData(lobby_id, "resupply_instance", key)
	Steam.setLobbyData(lobby_id, "resupply_origin", str(state.get("api_origin", "")))
	Steam.setLobbyData(lobby_id, "resupply_required", "true")
	_illicit_write_lobby_state(lobby_id, true)

func _illicit_write_lobby_state(lobby_id, open):
	var owner = ""
	if open and int(lobby_id) > 0: owner = str(Steam.getLobbyOwner(lobby_id))
	var file = File.new()
	if file.open("user://illicit_webfishing_lobby.json", File.WRITE) == OK:
		file.store_string(to_json({"lobby_id":str(lobby_id) if open else "", "lobby_owner_steam_id":owner, "lobby_open":bool(open), "scene":"game" if open else "menu"}))
		file.close()

""")) yield return token;
        }
    }

    private sealed class ShopButtonBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/HUD/Shop/ShopButtons/shop_button.gdc");
        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens) =>
            InjectNearIdentifierLine(
                tokens,
                ["PlayerData", "money", "cost"],
                "PlayerData._illicit_queue_purchase(\"\", cost, slot_name)",
                before: false);
    }

    private sealed class SellButtonBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/HUD/Shop/ShopButtons/button_sell.gdc");
        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var waiter = new FunctionWaiter("_custom_purchase");
            foreach (var token in tokens)
            {
                if (waiter.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "PlayerData._illicit_queue_sale(linked_ref)")) yield return injected;
                    continue;
                }
                yield return token;
            }
        }
    }

    private sealed class ShopBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/HUD/Shop/shop.gdc");
        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var waiter = new FunctionWaiter("_sell_all");
            foreach (var token in tokens)
            {
                if (waiter.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "PlayerData._illicit_queue_sell_all()")) yield return injected;
                    continue;
                }
                yield return token;
            }
        }
    }
}
