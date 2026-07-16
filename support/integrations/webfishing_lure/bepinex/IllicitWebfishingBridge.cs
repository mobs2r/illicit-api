using System;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using BepInEx;

namespace ResupplyLocker.Webfishing;

[BepInPlugin("page.illicit.resupply_locker_webfishing", "Resupply Locker WEBFISHING", "0.1.0")]
public sealed class IllicitWebfishingBridge : BaseUnityPlugin
{
    private readonly HttpClient _http = new();
    private string _apiUrl = "https://illicit.up.railway.app";
    private string _apiKey = "";
    private string _accountPrefix = "webfishing:";

    private void Awake()
    {
        _apiUrl = Environment.GetEnvironmentVariable("ILLICIT_API_URL")?.TrimEnd('/') ?? _apiUrl;
        _apiKey = Environment.GetEnvironmentVariable("ILLICIT_API_KEY") ?? _apiKey;
        _accountPrefix = Environment.GetEnvironmentVariable("ILLICIT_ACCOUNT_PREFIX") ?? _accountPrefix;
        Logger.LogInfo("Resupply Locker WEBFISHING bridge loaded.");
    }

    public Task<decimal> GetBalance(string playerId)
        => ReadBalance(AccountId(playerId));

    public async Task<decimal> MirrorBalance(string playerId, Action<decimal>? setLocalMoney = null)
    {
        var balance = await GetBalance(playerId);
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    public async Task<decimal> SellFish(string playerId, decimal saleAmount, Action<decimal>? setLocalMoney = null)
    {
        var balance = await Mutate("/api/private/add", AccountId(playerId), saleAmount, "webfishing_sell_fish");
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    public async Task<decimal> BuyShopItem(string playerId, decimal cost, string itemKey, Action<decimal>? setLocalMoney = null)
    {
        var balance = await Mutate("/api/private/deduct", AccountId(playerId), cost, $"webfishing_shop_purchase:{itemKey}");
        setLocalMoney?.Invoke(balance);
        return balance;
    }

    public Task<decimal> DeductCoins(string playerId, decimal amount, string reason)
        => Mutate("/api/private/deduct", AccountId(playerId), amount, reason);

    private string AccountId(string playerId)
        => playerId.StartsWith("7656119", StringComparison.Ordinal) ? playerId : $"{_accountPrefix}{playerId}";

    private async Task<decimal> ReadBalance(string accountId)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"{_apiUrl}/api/private/balance/{Uri.EscapeDataString(accountId)}");
        request.Headers.Add("X-Api-Key", _apiKey);
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    private async Task<decimal> Mutate(string path, string accountId, decimal amount, string reason)
    {
        var payload = JsonSerializer.Serialize(new { steam_id = accountId, amount, reason });
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{_apiUrl}{path}");
        request.Headers.Add("X-Api-Key", _apiKey);
        request.Content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("new_balance", out var balance) ? balance.GetDecimal() : 0m;
    }
}
