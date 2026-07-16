using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using BepInEx;

namespace ResupplyLocker.Webfishing;

[BepInPlugin("page.illicit.resupply_locker_webfishing", "Resupply Locker WEBFISHING", "0.2.0")]
public sealed class IllicitWebfishingBridge : BaseUnityPlugin
{
    private readonly HttpClient _http = new();
    private string _apiUrl = "https://illicit.up.railway.app";
    private string _accessToken = "";
    private string _deviceId = "";

    private void Awake()
    {
        _apiUrl = Environment.GetEnvironmentVariable("ILLICIT_API_URL")?.TrimEnd('/') ?? _apiUrl;
        _accessToken = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_TOKEN") ?? "";
        _deviceId = Environment.GetEnvironmentVariable("ILLICIT_WEBFISHING_DEVICE_ID") ?? Environment.MachineName;
        Logger.LogInfo("Resupply Locker WEBFISHING bridge loaded.");
    }

    public async Task<bool> AuthorizeWithSteam(string steamId, string steamAuthTicket, string displayName = "WEBFISHING")
    {
        var payload = JsonSerializer.Serialize(new
        {
            steam_id = steamId,
            auth_ticket = steamAuthTicket,
            device_id = _deviceId,
            display_name = displayName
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

    public async Task<decimal> MirrorBalance(Action<decimal>? setLocalMoney = null)
    {
        var balance = await GetBalance();
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    public async Task<decimal> SellFish(decimal saleAmount, Action<decimal>? setLocalMoney = null)
    {
        var balance = await Mutate("/api/integrations/webfishing/sell-fish", new
        {
            amount = saleAmount,
            reason = "webfishing_sell_fish"
        });
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    public async Task<decimal> BuyShopItem(decimal cost, string itemKey, Action<decimal>? setLocalMoney = null)
    {
        var balance = await Mutate("/api/integrations/webfishing/shop-purchase", new
        {
            amount = cost,
            item_key = itemKey,
            reason = $"webfishing_shop_purchase:{itemKey}"
        });
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    private async Task<decimal> ReadBalance()
    {
        using var request = AuthorizedRequest(HttpMethod.Get, $"{_apiUrl}/api/integrations/webfishing/balance");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    private async Task<decimal> Mutate(string path, object payload)
    {
        using var request = AuthorizedRequest(HttpMethod.Post, $"{_apiUrl}{path}");
        request.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        if (doc.RootElement.TryGetProperty("new_balance", out var newBalance)) return newBalance.GetDecimal();
        return doc.RootElement.TryGetProperty("balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    private HttpRequestMessage AuthorizedRequest(HttpMethod method, string url)
    {
        if (string.IsNullOrWhiteSpace(_accessToken)) throw new InvalidOperationException("WEBFISHING is not linked. AuthorizeWithSteam must run first.");
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _accessToken);
        return request;
    }
}
