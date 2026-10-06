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
    private const string ModVersion = "1.2.0";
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
    private DateTime nextProgressUpload = DateTime.MinValue;
    private bool progressHydrated;
    private string lastUploadedProgress = string.Empty;
    private string lastError = string.Empty;
    private bool profileActive;
    private bool lockedLaunchActive;
    private string lockedLaunchSessionId = string.Empty;
    private string lockedLaunchStatus = string.Empty;
    private string lockedLaunchSyncState = string.Empty;
    private long? lockedLaunchRemainingSeconds;

    public Mod(IModInterface modInterface)
    {
        this.modInterface = modInterface;
        // Cloud mode is opt-in for each game launch. A stale marker must never
        // make the bridge overlay a user's native save before they click Cloud.
        WriteText(GetProfileModePath(), "0");
        ClearProgressFiles(includeImport: true);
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
                    if (wasActive) ResetProgressSync();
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
                        if (!string.IsNullOrWhiteSpace(sessionId)) await SyncCloudSaveOnStart(token);
                    }
                    if (!string.IsNullOrWhiteSpace(sessionId))
                    {
                        await ProcessEventQueue(token);
                        if (progressHydrated && DateTime.UtcNow >= nextProgressUpload)
                        {
                            nextProgressUpload = DateTime.UtcNow.AddSeconds(10);
                            await UploadProgress(token);
                        }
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
            profile_mode = "cloud",
            native_save_slot = (int?)null,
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
        UpdateLockedLaunchState(root);
        WriteBridgeState("active", authenticated: true);
        modInterface?.Logger.Information("WEBFISHING session {SessionId} started for instance {InstanceKey}.", sessionId, instanceKey);
    }

    private async Task EndSession(CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(sessionId) || string.IsNullOrWhiteSpace(accessToken)) { ResetSession(); return; }
        try { await UploadProgress(token); }
        catch (Exception ex) { modInterface?.Logger.Warning(ex, "Final WEBFISHING cloud save upload failed."); }
        try { await SendJson(HttpMethod.Post, "/api/integrations/webfishing/session/end", new { session_id = sessionId }, token); }
        catch { /* the server expires stale sessions */ }
        ResetSession();
    }

    // The cloud profile replaces a native save: the first session of a game run
    // hydrates level, journal, quests and upgrades from the API (seeding them once
    // from the native slot that was loaded when Cloud was clicked), and later
    // sessions only upload what the game has changed since.
    private async Task SyncCloudSaveOnStart(CancellationToken token)
    {
        if (progressHydrated)
        {
            await UploadProgress(token);
            return;
        }
        var response = await SendJson(HttpMethod.Get, "/api/integrations/webfishing/cloud-save", null, token);
        if (response.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
        if (!response.Success) throw new InvalidOperationException($"Cloud save load failed: {response.Error}");
        var cloud = JsonNode.Parse(response.Body) as JsonObject;
        var revision = cloud?["revision"]?.GetValue<long>() ?? 0;
        var progress = cloud?["progress"] as JsonObject ?? new JsonObject();

        var import = ReadJsonObject(GetProgressImportPath());
        if (import?["progress"] is JsonObject nativeProgress)
        {
            if (revision == 0)
            {
                var imported = await SendJson(HttpMethod.Put, "/api/integrations/webfishing/cloud-save", new
                {
                    session_id = sessionId,
                    source = "native_import",
                    progress = nativeProgress
                }, token);
                if (imported.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
                // Keep the import file and retry on the next cycle unless the server
                // accepted it or already has progress (409 returns the cloud copy).
                if (!imported.Success && imported.Status != HttpStatusCode.Conflict)
                    throw new InvalidOperationException($"Native save import failed: {imported.Error}");
                var importedRoot = JsonNode.Parse(imported.Body) as JsonObject;
                revision = importedRoot?["revision"]?.GetValue<long>() ?? revision;
                progress = importedRoot?["progress"] as JsonObject ?? progress;
                modInterface?.Logger.Information("WEBFISHING native slot import: {Status}.", imported.Success ? "imported" : imported.Error);
            }
            TryDelete(GetProgressImportPath());
        }

        lastUploadedProgress = string.Empty;
        TryDelete(GetProgressOutPath());
        WriteText(GetProgressInPath(), new JsonObject
        {
            ["revision"] = revision,
            ["progress"] = progress.DeepClone()
        }.ToJsonString());
        progressHydrated = true;
        nextProgressUpload = DateTime.UtcNow.AddSeconds(10);
        modInterface?.Logger.Information("WEBFISHING cloud save revision {Revision} hydrated.", revision);
    }

    private async Task UploadProgress(CancellationToken token)
    {
        if (!progressHydrated || string.IsNullOrWhiteSpace(sessionId)) return;
        string text;
        try { text = File.Exists(GetProgressOutPath()) ? File.ReadAllText(GetProgressOutPath()).Trim() : string.Empty; }
        catch { return; }
        if (text.Length == 0 || string.Equals(text, lastUploadedProgress, StringComparison.Ordinal)) return;
        if (JsonNode.Parse(text) is not JsonObject progress) return;
        var response = await SendJson(HttpMethod.Put, "/api/integrations/webfishing/cloud-save", new
        {
            session_id = sessionId,
            source = "cloud",
            progress
        }, token);
        if (response.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
        if (response.Status == HttpStatusCode.Conflict) { ResetSession(); return; }
        if (!response.Success) throw new InvalidOperationException($"Cloud save upload failed: {response.Error}");
        lastUploadedProgress = text;
    }

    private void ResetProgressSync()
    {
        progressHydrated = false;
        lastUploadedProgress = string.Empty;
        nextProgressUpload = DateTime.MinValue;
        ClearProgressFiles(includeImport: false);
    }

    private static void ClearProgressFiles(bool includeImport)
    {
        TryDelete(GetProgressInPath());
        TryDelete(GetProgressOutPath());
        if (includeImport) TryDelete(GetProgressImportPath());
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { /* best effort */ }
    }

    private async Task RefreshProfile(CancellationToken token)
    {
        var response = await SendJson(HttpMethod.Get, "/api/integrations/webfishing/profile", null, token);
        if (response.Status == HttpStatusCode.Unauthorized) { InvalidateCredential(); return; }
        if (!response.Success) throw new InvalidOperationException(response.Error);
        WriteText(GetProfileCachePath(), response.Body);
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
        using var document = JsonDocument.Parse(response.Body);
        UpdateLockedLaunchState(document.RootElement);
        WriteBridgeState("active", authenticated: true);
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
                UpdateLockedLaunchState(root);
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

    private void UpdateLockedLaunchState(JsonElement root)
    {
        if (!root.TryGetProperty("locked_launch", out var state) || state.ValueKind != JsonValueKind.Object)
        {
            lockedLaunchActive = false;
            lockedLaunchSessionId = string.Empty;
            lockedLaunchStatus = string.Empty;
            lockedLaunchSyncState = string.Empty;
            lockedLaunchRemainingSeconds = null;
            return;
        }
        lockedLaunchActive = state.TryGetProperty("active", out var active) && active.ValueKind == JsonValueKind.True;
        lockedLaunchSessionId = ReadString(state, "id");
        lockedLaunchStatus = ReadString(state, "status");
        lockedLaunchSyncState = ReadString(state, "syncState");
        lockedLaunchRemainingSeconds = state.TryGetProperty("remainingSeconds", out var remaining) && remaining.TryGetInt64(out var seconds)
            ? Math.Max(0, seconds)
            : null;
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
            profile_mode = "cloud",
            native_save_slot = (int?)null,
            native_save_preserved = true,
            native_slots_preserved = new[] { 0, 1, 2, 3 },
            locked_launch = new
            {
                active = lockedLaunchActive,
                session_id = string.IsNullOrWhiteSpace(lockedLaunchSessionId) ? null : lockedLaunchSessionId,
                status = string.IsNullOrWhiteSpace(lockedLaunchStatus) ? null : lockedLaunchStatus,
                sync_state = string.IsNullOrWhiteSpace(lockedLaunchSyncState) ? null : lockedLaunchSyncState,
                remaining_seconds = lockedLaunchRemainingSeconds
            },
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
        lockedLaunchActive = false;
        lockedLaunchSessionId = string.Empty;
        lockedLaunchStatus = string.Empty;
        lockedLaunchSyncState = string.Empty;
        lockedLaunchRemainingSeconds = null;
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
    private static string GetProfileCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_profile.json");
    private static string GetServerTitleCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_server_title.txt");
    private static string GetBridgeStatePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_bridge_state.json");
    private static string GetLobbyCachePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_lobby.json");
    private static string GetEventQueuePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_events.jsonl");
    private static string GetProfileModePath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_profile_active.txt");
    private static string GetDeviceIdPath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_device_id.txt");
    private static string GetProgressInPath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_progress.json");
    private static string GetProgressOutPath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_progress_out.json");
    private static string GetProgressImportPath() => Path.Combine(GetUserDataPath(), "illicit_webfishing_progress_import.json");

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
        // The in-game Cloud dialog writes this file. It intentionally wins over
        // the packaged default while environment variables remain authoritative.
        yield return Path.Combine(GetUserDataPath(), "illicit_webfishing_config.json");
        var assemblyDirectory = Path.GetDirectoryName(typeof(Mod).Assembly.Location);
        if (!string.IsNullOrWhiteSpace(assemblyDirectory))
        {
            yield return Path.Combine(assemblyDirectory, "config.json");
            yield return Path.Combine(assemblyDirectory, "IllicitWebfishingBridge.config.json");
        }
        yield return Path.Combine(AppContext.BaseDirectory, "config.json");
        yield return Path.Combine(AppContext.BaseDirectory, "IllicitWebfishingBridge.config.json");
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
var _illicit_inventory_cache = ""
var _illicit_profile_mode_cache = -1
var _illicit_hydrating = false
var _illicit_progress_timer = 0.0
var _illicit_progress_cache = ""
var _illicit_progress_out_cache = ""
var _illicit_progress_ready = false
const _ILLICIT_PROGRESS_KEYS = ["badge_level", "badge_xp", "journal_logs", "current_quests", "completed_quests", "quest_progress", "cosmetics_equipped", "saved_tags", "bait_inv", "bait_unlocked", "bait_selected", "max_bait", "lure_unlocked", "lure_selected", "rod_power_level", "rod_speed_level", "rod_chance_level", "rod_luck_level", "buddy_level", "buddy_speed", "guitar_shapes", "fish_caught", "cash_total", "voice_pitch", "voice_speed"]

func _ready():
	set_process(true)
	call_deferred("_illicit_apply_profile")

func _process(delta):
	_illicit_profile_timer += delta
	if _illicit_profile_timer >= 0.5:
		_illicit_profile_timer = 0.0
		_illicit_read_profile_mode()
		_illicit_apply_profile()
	_illicit_progress_timer += delta
	if _illicit_progress_timer >= 5.0:
		_illicit_progress_timer = 0.0
		_illicit_export_progress()

func _illicit_read_text(path):
	var file = File.new()
	if !file.file_exists(path): return ""
	if file.open(path, File.READ) != OK: return ""
	var text = file.get_as_text()
	file.close()
	return text.strip_edges()

func _illicit_read_profile_mode():
	var active = 1 if _illicit_read_text("user://illicit_webfishing_profile_active.txt") == "1" else 0
	if active == _illicit_profile_mode_cache: return
	_illicit_profile_mode_cache = active
	if active == 0:
		_illicit_avatar_cache = ""
		_illicit_inventory_cache = ""
		_illicit_progress_cache = ""
		_illicit_progress_out_cache = ""
		_illicit_progress_ready = false

func _illicit_profile_enabled():
	return _illicit_profile_mode_cache == 1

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
	if _illicit_hydrating or !_illicit_profile_enabled() or !Globals.item_data.has(item_id): return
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
	_illicit_apply_inventory()
	_illicit_apply_progress()
	_illicit_apply_avatar()

func _illicit_progress_snapshot():
	var data = {}
	for key in _ILLICIT_PROGRESS_KEYS:
		if key in self: data[key] = get(key)
	return data

func _illicit_coerce(current, value):
	var kind = typeof(current)
	if kind == TYPE_INT and (typeof(value) == TYPE_REAL or typeof(value) == TYPE_INT): return int(value)
	if kind == TYPE_REAL and (typeof(value) == TYPE_REAL or typeof(value) == TYPE_INT): return float(value)
	if kind == TYPE_STRING: return str(value)
	if kind == TYPE_BOOL: return bool(value)
	if kind == TYPE_DICTIONARY and typeof(value) == TYPE_DICTIONARY: return value
	if kind == TYPE_ARRAY and typeof(value) == TYPE_ARRAY: return value
	return null

func _illicit_apply_progress():
	var text = _illicit_read_text("user://illicit_webfishing_progress.json")
	if text == "" or text == _illicit_progress_cache: return
	var parsed = JSON.parse(text)
	if parsed.error != OK or typeof(parsed.result) != TYPE_DICTIONARY: return
	var progress = parsed.result.get("progress", {})
	if typeof(progress) != TYPE_DICTIONARY: progress = {}
	for key in _ILLICIT_PROGRESS_KEYS:
		if key == "cosmetics_equipped" or !progress.has(key) or !(key in self): continue
		var value = _illicit_coerce(get(key), progress[key])
		if value != null: set(key, value)
	# Equip only cosmetics the server inventory says this profile owns.
	var equipped = progress.get("cosmetics_equipped", {})
	if typeof(equipped) == TYPE_DICTIONARY and typeof(cosmetics_equipped) == TYPE_DICTIONARY:
		for slot in equipped.keys():
			var value = equipped[slot]
			if typeof(value) == TYPE_STRING:
				if value == "" or cosmetics_unlocked.has(value): cosmetics_equipped[slot] = value
			elif typeof(value) == TYPE_ARRAY:
				var owned = []
				for entry in value:
					if typeof(entry) == TYPE_STRING and cosmetics_unlocked.has(entry): owned.append(entry)
				cosmetics_equipped[slot] = owned
	_illicit_progress_cache = text
	_illicit_progress_ready = true
	# Web-edited avatar slots win over the saved snapshot, so re-apply them.
	_illicit_avatar_cache = ""
	emit_signal("_inventory_refresh")
	emit_signal("_hotbar_refresh")
	for player in get_tree().get_nodes_in_group("controlled_player"):
		if player.has_method("_change_cosmetics"): player.call_deferred("_change_cosmetics")

func _illicit_export_progress():
	if !_illicit_profile_enabled() or !_illicit_progress_ready: return
	var text = to_json(_illicit_progress_snapshot())
	if text == _illicit_progress_out_cache: return
	var file = File.new()
	if file.open("user://illicit_webfishing_progress_out.json", File.WRITE) != OK: return
	file.store_string(text)
	file.close()
	_illicit_progress_out_cache = text

func _illicit_apply_inventory():
	var text = _illicit_read_text("user://illicit_webfishing_profile.json")
	if text == "": return
	var parsed = JSON.parse(text)
	if parsed.error != OK or typeof(parsed.result) != TYPE_DICTIONARY: return
	var rows = parsed.result.get("inventory", [])
	if typeof(rows) != TYPE_ARRAY: return
	var inventory_text = to_json(rows)
	if inventory_text == _illicit_inventory_cache: return
	_illicit_hydrating = true
	inventory = []
	hotbar = {0: 1, 1: 0, 2: 0, 3: 0, 4: 0}
	var empty_ref = _add_item("empty_hand", 1, 1.0, 0, [], false)
	hotbar[0] = empty_ref
	for row in rows:
		if typeof(row) != TYPE_DICTIONARY or str(row.get("status", "active")) != "active": continue
		var properties = row.get("properties", {})
		var traits = row.get("traits", {})
		var provenance = row.get("provenance", {})
		if typeof(properties) != TYPE_DICTIONARY: properties = {}
		if typeof(traits) != TYPE_DICTIONARY: traits = {}
		if typeof(provenance) != TYPE_DICTIONARY: provenance = {}
		var native_id = str(properties.get("native_id", traits.get("native_item_id", "")))
		if native_id == "": continue
		if str(row.get("type", "")).begins_with("webfishing_cosmetic"):
			if Globals.cosmetic_data.has(native_id) and !cosmetics_unlocked.has(native_id): cosmetics_unlocked.append(native_id)
			continue
		if !Globals.item_data.has(native_id): continue
		var quantity = clamp(int(row.get("quantity", 1)), 1, 100)
		var local_ref = str(provenance.get("localRef", provenance.get("local_ref", "")))
		var base_ref = int(local_ref) if local_ref.is_valid_integer() else abs(str(row.get("instance_id", native_id)).hash())
		var size = float(traits.get("size", properties.get("average_size", 1.0)))
		var quality = clamp(int(traits.get("quality", 0)), 0, 5)
		for copy in quantity:
			_add_item(native_id, base_ref + copy, size, quality, [], false)
	_illicit_hydrating = false
	_illicit_inventory_cache = inventory_text
	emit_signal("_inventory_refresh")
	emit_signal("_hotbar_refresh")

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
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_install_marker\")\ncall_deferred(\"_illicit_install_cloud_button\")\ncall_deferred(\"_illicit_apply_server_title\")")) yield return injected;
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
	if has_node("ResupplyLockerOverlay"): return
	var overlay = CanvasLayer.new()
	overlay.name = "ResupplyLockerOverlay"
	overlay.layer = 120
	add_child(overlay)
	var marker = Polygon2D.new()
	marker.name = "ResupplyLockerLoaded"
	marker.polygon = PoolVector2Array([
		Vector2(10, 0), Vector2(1, 14), Vector2(8, 14),
		Vector2(5, 28), Vector2(21, 10), Vector2(13, 10), Vector2(18, 0)
	])
	marker.color = Color("ef271b")
	marker.position = Vector2(14, 12)
	overlay.add_child(marker)

func _illicit_cloud_icon():
	var icon = Polygon2D.new()
	icon.name = "CloudIcon"
	icon.polygon = PoolVector2Array([
		Vector2(10, 31), Vector2(10, 25), Vector2(14, 21), Vector2(20, 20),
		Vector2(22, 14), Vector2(28, 11), Vector2(34, 13), Vector2(38, 19),
		Vector2(43, 19), Vector2(48, 23), Vector2(48, 31)
	])
	icon.color = Color("ffeed5")
	icon.position = Vector2(2, 5)
	return icon

func _illicit_install_cloud_button():
	if has_node("resupply_cloud_button") or !has_node("save_select_button"): return
	var native_button = $save_select_button
	var cloud = native_button.duplicate(0)
	cloud.name = "resupply_cloud_button"
	cloud.icon = null
	cloud.anchor_left = native_button.anchor_left - 0.043
	cloud.anchor_right = native_button.anchor_right - 0.043
	cloud.hint_tooltip = "Connect a ResupplyLocker cloud profile"
	for child in cloud.get_children(): child.queue_free()
	cloud.add_child(_illicit_cloud_icon())
	cloud.connect("pressed", self, "_illicit_open_cloud_dialog")
	add_child(cloud)

func _illicit_config_origin():
	var file = File.new()
	if !file.file_exists("user://illicit_webfishing_config.json") or file.open("user://illicit_webfishing_config.json", File.READ) != OK: return "https://illicit.up.railway.app"
	var parsed = JSON.parse(file.get_as_text())
	file.close()
	if parsed.error == OK and typeof(parsed.result) == TYPE_DICTIONARY: return str(parsed.result.get("api_url", "https://illicit.up.railway.app"))
	return "https://illicit.up.railway.app"

func _illicit_open_cloud_dialog():
	if has_node("ResupplyLockerCloudDialog"):
		$ResupplyLockerCloudDialog.popup_centered(Vector2(500, 210))
		return
	var dialog = WindowDialog.new()
	dialog.name = "ResupplyLockerCloudDialog"
	dialog.window_title = "ResupplyLocker Cloud"
	var content = VBoxContainer.new()
	content.name = "Content"
	content.anchor_right = 1.0
	content.anchor_bottom = 1.0
	content.margin_left = 18
	content.margin_top = 18
	content.margin_right = -18
	content.margin_bottom = -18
	var label = Label.new()
	label.text = "Cloud API host"
	var host = LineEdit.new()
	host.name = "Host"
	host.text = _illicit_config_origin()
	host.placeholder_text = "https://illicit.up.railway.app"
	var import_box = CheckBox.new()
	import_box.name = "ImportNative"
	import_box.text = "Bring this save's level, journal and upgrades (first connect only)"
	import_box.pressed = UserSave.current_loaded_slot >= 0
	import_box.disabled = UserSave.current_loaded_slot < 0
	var connect_button = Button.new()
	connect_button.text = "Connect Cloud Profile"
	connect_button.connect("pressed", self, "_illicit_connect_cloud", [dialog, host, import_box])
	content.add_child(label)
	content.add_child(host)
	content.add_child(import_box)
	content.add_child(connect_button)
	dialog.add_child(content)
	add_child(dialog)
	dialog.popup_centered(Vector2(500, 210))

func _illicit_set_profile_mode(active):
	var file = File.new()
	if file.open("user://illicit_webfishing_profile_active.txt", File.WRITE) == OK:
		file.store_string("1" if active else "0")
		file.close()

func _illicit_write_native_import():
	var file = File.new()
	if file.open("user://illicit_webfishing_progress_import.json", File.WRITE) != OK: return
	file.store_string(to_json({"slot": UserSave.current_loaded_slot, "progress": PlayerData._illicit_progress_snapshot()}))
	file.close()

func _illicit_connect_cloud(dialog, host, import_box):
	var origin = str(host.text).strip_edges()
	while origin.ends_with("/"): origin = origin.substr(0, origin.length() - 1)
	if !origin.begins_with("https://") and !origin.begins_with("http://localhost"):
		host.text = "https://illicit.up.railway.app"
		return
	var file = File.new()
	if file.open("user://illicit_webfishing_config.json", File.WRITE) != OK: return
	file.store_string(to_json({"api_url":origin, "fork_name":"illicit.page"}))
	file.close()
	UserSave._quick_save()
	if import_box.pressed and UserSave.current_loaded_slot >= 0: _illicit_write_native_import()
	UserSave.current_loaded_slot = -1
	_illicit_set_profile_mode(true)
	PlayerData._reset_save()
	dialog.hide()
	PopupMessage._show_popup("Connecting ResupplyLocker cloud profile...")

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
            var selected = new FunctionWaiter("_save_selected");
            foreach (var token in tokens)
            {
                if (selected.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "_illicit_set_profile_mode(false)")) yield return injected;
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

""")) yield return token;
        }
    }

    private sealed class SteamNetworkBridgeScriptMod : IScriptMod
    {
        public bool ShouldRun(string path) => PathEndsWith(path, "Scenes/Singletons/SteamNetwork.gdc");

        public IEnumerable<Token> Modify(string path, IEnumerable<Token> tokens)
        {
            var configuredHooks = LoadConfigValue("ILLICIT_WEBFISHING_DEBUG_NETWORK_HOOKS", ["debug_network_hooks", "debugNetworkHooks"]);
            var selectedHooks = string.IsNullOrWhiteSpace(configuredHooks)
                ? null
                : configuredHooks.Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
            bool HookEnabled(string name) => selectedHooks == null || selectedHooks.Contains("all") || selectedHooks.Contains(name);
            var created = new FunctionWaiter("_on_Lobby_Created");
            var connect = new FunctionWaiter("_connect_to_lobby");
            var joined = new FunctionWaiter("_on_Lobby_Joined");
            var leave = new FunctionWaiter("_leave_lobby");
            foreach (var token in tokens)
            {
                if (HookEnabled("created") && created.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_stamp_lobby\", lobby_id, connect)")) yield return injected;
                    continue;
                }
                if (HookEnabled("connect") && connect.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "if !_illicit_lobby_allowed(id): return")) yield return injected;
                    continue;
                }
                if (HookEnabled("joined") && joined.Check(token))
                {
                    yield return token;
                    foreach (var injected in InjectLine(1, "call_deferred(\"_illicit_write_lobby_state\", lobby_id, response == 1)")) yield return injected;
                    continue;
                }
                if (HookEnabled("leave") && leave.Check(token))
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
	var allowed = key != "" and Steam.getLobbyData(lobby_id, "resupply_instance") == key
	if !allowed: PopupMessage._show_popup("This lobby uses a different ResupplyLocker instance.")
	return allowed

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
