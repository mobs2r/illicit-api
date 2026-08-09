using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using CounterStrikeSharp.API.Core;

namespace ResupplyLocker.CounterStrike;

public sealed class IllicitCounterStrike : BasePlugin
{
    public override string ModuleName => "ResupplyLocker Counter-Strike";
    public override string ModuleVersion => "0.1.0";
    public override string ModuleAuthor => "ResupplyLocker";

    private readonly HttpClient _http = new();
    private string _apiUrl = Environment.GetEnvironmentVariable("ILLICIT_API_URL")?.TrimEnd('/') ?? "https://illicit.up.railway.app";
    private string _apiKey = Environment.GetEnvironmentVariable("ILLICIT_API_KEY") ?? "";

    public override void Load(bool hotReload)
    {
        RegisterEventHandler<EventPlayerDeath>((ev, info) =>
        {
            var attacker = ev.Attacker;
            if (attacker == null || !attacker.IsValid || attacker.IsBot || attacker == ev.Userid) return HookResult.Continue;
            _ = AddCoins(attacker, 0.25m, "counterstrike2_player_kill");
            return HookResult.Continue;
        });
    }

    public override void Unload(bool hotReload)
    {
        _http.Dispose();
    }

    public async Task<decimal> GetBalance(CCSPlayerController player)
    {
        var accountId = AccountId(player);
        using var request = new HttpRequestMessage(HttpMethod.Get, $"{_apiUrl}/api/private/balance/{Uri.EscapeDataString(accountId)}");
        request.Headers.Add("X-Api-Key", _apiKey);
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    public Task<decimal> AddCoins(CCSPlayerController player, decimal amount, string reason)
        => Mutate("/api/private/add", player, amount, reason);

    public Task<decimal> DeductCoins(CCSPlayerController player, decimal amount, string reason)
        => Mutate("/api/private/deduct", player, amount, reason);

    private async Task<decimal> Mutate(string path, CCSPlayerController player, decimal amount, string reason)
    {
        var payload = JsonSerializer.Serialize(new { steam_id = AccountId(player), amount, reason });
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{_apiUrl}{path}");
        request.Headers.Add("X-Api-Key", _apiKey);
        request.Content = new StringContent(payload, Encoding.UTF8, "application/json");
        using var response = await _http.SendAsync(request);
        var json = await response.Content.ReadAsStringAsync();
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("new_balance", out var balance) ? balance.GetDecimal() : 0m;
    }

    private static string AccountId(CCSPlayerController player)
        => player.AuthorizedSteamID?.SteamId64.ToString() ?? $"cs2:{player.UserId}";
}
