using System;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using BepInEx;

namespace ResupplyLocker.Webfishing;

[BepInPlugin("page.illicit.resupply_locker_webfishing", "Resupply Locker WEBFISHING", "0.5.0")]
public sealed class IllicitWebfishingBridge : BaseUnityPlugin
{
    private readonly HttpClient _http = new();
    private string _apiUrl = "https://illicit.up.railway.app";
    private string _accessToken = "";
    private string _deviceId = "";
    private CancellationTokenSource? _balanceMirrorCts;

    public event Action<decimal>? BalanceMirrored;

    private void Awake()
    {
        _apiUrl = Environment.GetEnvironmentVariable("ILLICIT_API_URL")?.TrimEnd('/') ?? _apiUrl;
        _accessToken = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_TOKEN") ?? "";
        _deviceId = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_DEVICE_ID") ?? Environment.MachineName;
        Logger.LogInfo("Resupply Locker WEBFISHING bridge loaded.");
    }

    private void OnDestroy()
    {
        StopBalanceMirror();
        _http.Dispose();
    }

    public async Task<bool> AuthorizeWithSteam(string steamId, string steamAuthTicket, string displayName = "WEBFISHING", bool localSaveDeleted = false)
    {
        var payload = JsonSerializer.Serialize(new
        {
            steam_id = steamId,
            auth_ticket = steamAuthTicket,
            device_id = _deviceId,
            display_name = displayName,
            local_save_deleted = false,
            native_save_preserved = true,
            override_native_save = false,
            profile_mode = "cloud"
        });
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{_apiUrl}/api/integrations/webfishing/steam-auth");
        request.Content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode)
        {
            Logger.LogWarning($"WEBFISHING Steam auth failed: {json}");
            return false;
        }
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("access_token", out var token)) return false;
        _accessToken = token.GetString() ?? "";
        return _accessToken.Length > 0;
    }

    public Task<decimal> GetBalance()
        => ReadBalance();

    public Task<decimal> GetWebfishingMoney()
        => ReadMoney();

    public async Task<decimal> MirrorBalance(Action<decimal>? setLocalMoney = null)
    {
        var money = await GetWebfishingMoney();
        ApplyMirroredMoney(money, setLocalMoney);
        return money;
    }

    public void StartBalanceMirror(Action<decimal> setLocalMoney, TimeSpan? interval = null)
    {
        StopBalanceMirror();
        var delay = interval ?? TimeSpan.FromSeconds(15);
        _balanceMirrorCts = new CancellationTokenSource();
        var token = _balanceMirrorCts.Token;
        _ = Task.Run(async () =>
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    await MirrorBalance(setLocalMoney);
                }
                catch (Exception ex) when (!(ex is TaskCanceledException))
                {
                    Logger.LogWarning($"WEBFISHING balance mirror failed: {ex.Message}");
                }

                try
                {
                    await Task.Delay(delay, token);
                }
                catch (TaskCanceledException)
                {
                    break;
                }
            }
        }, token);
    }

    public void StopBalanceMirror()
    {
        _balanceMirrorCts?.Cancel();
        _balanceMirrorCts?.Dispose();
        _balanceMirrorCts = null;
    }

    public async Task<decimal> SellFish(decimal saleAmount, Action<decimal>? setLocalMoney = null)
    {
        var balance = await Mutate("/api/integrations/webfishing/sell-fish", new
        {
            amount = saleAmount,
            reason = "webfishing_sell_fish"
        });
        ApplyMirroredMoney(balance, setLocalMoney);
        return balance;
    }

    public async Task<decimal> BuyShopItem(decimal cost, string itemKey, Action<decimal>? setLocalMoney = null, object? grantDefinition = null)
    {
        var balance = await Mutate("/api/integrations/webfishing/shop-purchase", new
        {
            amount = cost,
            item_key = itemKey,
            reason = $"webfishing_shop_purchase:{itemKey}",
            grant_item = grantDefinition
        });
        ApplyMirroredMoney(balance, setLocalMoney);
        return balance;
    }

    public async Task<JsonDocument> InitProfile(string profileSlot = "cloud", bool localSaveDeleted = false)
        => await PostJson("/api/integrations/webfishing/profile/init", new
        {
            profile_slot = profileSlot,
            local_save_deleted = false,
            native_save_preserved = true,
            override_native_save = false,
            profile_mode = "cloud",
            bepinex = true
        });

    public async Task<JsonDocument> ForceIllicitProfile(string profileSlot = "cloud", params string[] localSavePaths)
    {
        CountLocalSaveData(localSavePaths);
        return await InitProfile(profileSlot, false);
    }

    [Obsolete("Native WEBFISHING saves are preserved; this now only reports matching save files.")]
    public int DeleteLocalSaveData(params string[] localSavePaths)
        => CountLocalSaveData(localSavePaths);

    public int CountLocalSaveData(params string[] localSavePaths)
    {
        var found = 0;
        foreach (var savePath in localSavePaths)
        {
            if (string.IsNullOrWhiteSpace(savePath) || !File.Exists(savePath)) continue;
            found++;
        }
        return found;
    }

    public async Task<JsonDocument> GetInventory()
    {
        using var request = AuthorizedRequest(HttpMethod.Get, $"{_apiUrl}/api/integrations/webfishing/inventory");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(json);
    }

    public async Task<JsonDocument> SyncDefinitions(object definitions)
        => await PostJson("/api/integrations/webfishing/definitions", new { definitions });

    public async Task<JsonDocument> GetAvatar()
    {
        using var request = AuthorizedRequest(HttpMethod.Get, $"{_apiUrl}/api/integrations/webfishing/avatar");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(json);
    }

    public async Task<JsonDocument> SetAvatar(object avatarLoadout)
        => await SendJson(HttpMethod.Patch, "/api/integrations/webfishing/avatar", new { avatar_loadout = avatarLoadout });

    public async Task<JsonDocument> CheckResupplyServer(string[] steamIds)
        => await PostJson("/api/integrations/webfishing/server/check", new { steam_ids = steamIds });

    public async Task<JsonDocument> GrantItem(object definition, int quantity = 1)
        => await PostJson("/api/integrations/webfishing/items/grant", new { definition, quantity });

    public async Task<JsonDocument> WearItems(string[] itemIds, decimal amount = 0.005m)
        => await PostJson("/api/integrations/webfishing/items/wear", new { item_ids = itemIds, amount });

    public async Task<JsonDocument> RepairItem(string itemId, string? instanceId = null)
        => await PostJson("/api/integrations/webfishing/items/repair", new { item_id = itemId, instance_id = instanceId ?? "" });

    public async Task<JsonDocument> CreateTrade(string toUser, string itemId, string? instanceId = null)
        => await PostJson("/api/integrations/webfishing/trades/create", new { to_user = toUser, item_id = itemId, instance_id = instanceId ?? "" });

    private async Task<decimal> ReadBalance()
    {
        using var request = AuthorizedRequest(HttpMethod.Get, $"{_apiUrl}/api/integrations/webfishing/balance");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    private async Task<decimal> ReadMoney()
    {
        using var request = AuthorizedRequest(HttpMethod.Get, $"{_apiUrl}/api/integrations/webfishing/balance");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return ReadMoneyValue(doc.RootElement);
    }

    private async Task<decimal> Mutate(string path, object payload)
    {
        using var doc = await PostJson(path, payload);
        return ReadMoneyValue(doc.RootElement);
    }

    private async Task<JsonDocument> PostJson(string path, object payload)
        => await SendJson(HttpMethod.Post, path, payload);

    private async Task<JsonDocument> SendJson(HttpMethod method, string path, object payload)
    {
        using var request = AuthorizedRequest(method, $"{_apiUrl}{path}");
        request.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        return JsonDocument.Parse(json);
    }

    private void ApplyMirroredMoney(decimal money, Action<decimal>? setLocalMoney = null)
    {
        setLocalMoney?.Invoke(money);
        BalanceMirrored?.Invoke(money);
    }

    private static decimal ReadMoneyValue(JsonElement root)
    {
        if (root.TryGetProperty("webfishing_money", out var webfishingMoney)) return webfishingMoney.GetDecimal();
        if (root.TryGetProperty("money", out var money)) return money.GetDecimal();
        if (root.TryGetProperty("new_balance", out var newBalance)) return Math.Ceiling(newBalance.GetDecimal());
        return root.TryGetProperty("balance", out var balance) ? Math.Ceiling(balance.GetDecimal()) : 0m;
    }

    private HttpRequestMessage AuthorizedRequest(HttpMethod method, string url)
    {
        if (string.IsNullOrWhiteSpace(_accessToken)) throw new InvalidOperationException("WEBFISHING is not linked. AuthorizeWithSteam must run first.");
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
        return request;
    }
}
