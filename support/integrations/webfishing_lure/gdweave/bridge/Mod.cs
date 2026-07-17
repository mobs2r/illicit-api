using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using GDWeave;

namespace ResupplyLocker.Webfishing;

public sealed class Mod : IMod, IDisposable
{
    private const string ApiBase = "https://illicit.page";
    private const string DefaultForkName = "resupply.locker";
    private readonly IModInterface? modInterface;
    private readonly CancellationTokenSource cancellation = new();
    private readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(8) };
    private readonly string forkName;
    private Task? balanceLoop;

    public Mod(IModInterface modInterface)
    {
        this.modInterface = modInterface;
        forkName = LoadForkName();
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
                    var payload = await http.GetFromJsonAsync<WebfishingBalance>(
                        $"{ApiBase}/api/integrations/webfishing/public-balance/{steamId}",
                        cancellationToken: token
                    );
                    if (payload?.Linked == true)
                    {
                        var cachePath = GetBridgeCachePath();
                        Directory.CreateDirectory(Path.GetDirectoryName(cachePath)!);
                        var serverTitle = FormatServerTitle(forkName, payload.Username);
                        await File.WriteAllTextAsync(cachePath, payload.WebfishingMoney.ToString("0"), token);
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
        var env = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_FORK");
        if (!string.IsNullOrWhiteSpace(env)) return CleanTitleSegment(env, DefaultForkName, 40);

        foreach (var path in CandidateConfigFiles())
        {
            try
            {
                if (!File.Exists(path)) continue;
                using var doc = JsonDocument.Parse(File.ReadAllText(path));
                if (doc.RootElement.TryGetProperty("fork_name", out var forkName))
                {
                    return CleanTitleSegment(forkName.GetString(), DefaultForkName, 40);
                }
                if (doc.RootElement.TryGetProperty("forkName", out var forkNameCamel))
                {
                    return CleanTitleSegment(forkNameCamel.GetString(), DefaultForkName, 40);
                }
            }
            catch
            {
                // Bad local config should not block WEBFISHING from launching.
            }
        }

        return DefaultForkName;
    }

    private static IEnumerable<string> CandidateConfigFiles()
    {
        yield return Path.Combine(AppContext.BaseDirectory, "config.json");
        yield return Path.Combine(AppContext.BaseDirectory, "IllicitWebfishingBridge.config.json");

        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        yield return Path.Combine(appData, "Godot", "app_userdata", "webfishing_2_newver", "illicit_webfishing_config.json");
    }

    private static string ResolveLocalSteamId()
    {
        var explicitId = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_STEAM_ID");
        if (IsSteamId(explicitId)) return explicitId!;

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
}
