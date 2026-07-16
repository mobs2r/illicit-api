package page.illicit.minecraft;

import net.milkbowl.vault.economy.AbstractEconomy;
import net.milkbowl.vault.economy.EconomyResponse;
import org.bukkit.OfflinePlayer;

import java.io.IOException;
import java.util.Collections;
import java.util.List;

final class IllicitVaultEconomy extends AbstractEconomy {
  private final IllicitEconomyPlugin plugin;
  private final IllicitApiClient api;

  IllicitVaultEconomy(IllicitEconomyPlugin plugin, IllicitApiClient api) {
    this.plugin = plugin;
    this.api = api;
  }

  @Override public boolean isEnabled() { return plugin.isEnabled(); }
  @Override public String getName() { return "IllicitCoins"; }
  @Override public boolean hasBankSupport() { return false; }
  @Override public int fractionalDigits() { return 3; }
  @Override public String format(double amount) { return String.format("%.3f IllicitCoins", amount); }
  @Override public String currencyNamePlural() { return "IllicitCoins"; }
  @Override public String currencyNameSingular() { return "IllicitCoin"; }
  @Override public boolean hasAccount(OfflinePlayer player) { return player != null; }
  @Override public boolean hasAccount(OfflinePlayer player, String worldName) { return hasAccount(player); }
  @Override public boolean createPlayerAccount(OfflinePlayer player) { return player != null; }
  @Override public boolean createPlayerAccount(OfflinePlayer player, String worldName) { return createPlayerAccount(player); }
  @Override public double getBalance(OfflinePlayer player) { return callBalance(player); }
  @Override public double getBalance(OfflinePlayer player, String world) { return getBalance(player); }
  @Override public boolean has(OfflinePlayer player, double amount) { return getBalance(player) >= amount; }
  @Override public boolean has(OfflinePlayer player, String world, double amount) { return has(player, amount); }
  @Override public EconomyResponse withdrawPlayer(OfflinePlayer player, double amount) { return withdrawPlayer(player, amount, "minecraft_vault_withdraw"); }
  @Override public EconomyResponse withdrawPlayer(OfflinePlayer player, String world, double amount) { return withdrawPlayer(player, amount); }
  @Override public EconomyResponse depositPlayer(OfflinePlayer player, double amount) { return depositPlayer(player, amount, "minecraft_vault_deposit"); }
  @Override public EconomyResponse depositPlayer(OfflinePlayer player, String world, double amount) { return depositPlayer(player, amount); }

  EconomyResponse depositPlayer(OfflinePlayer player, double amount, String reason) {
    return mutate(player, amount, reason, true);
  }

  EconomyResponse withdrawPlayer(OfflinePlayer player, double amount, String reason) {
    return mutate(player, amount, reason, false);
  }

  private EconomyResponse mutate(OfflinePlayer player, double amount, String reason, boolean add) {
    if (player == null || amount < 0) return new EconomyResponse(0, 0, EconomyResponse.ResponseType.FAILURE, "Invalid player or amount");
    try {
      double balance = add
        ? api.add(plugin.accountId(player), amount, reason)
        : api.deduct(plugin.accountId(player), amount, reason);
      return new EconomyResponse(amount, balance, EconomyResponse.ResponseType.SUCCESS, null);
    } catch (IOException error) {
      return new EconomyResponse(amount, 0, EconomyResponse.ResponseType.FAILURE, error.getMessage());
    }
  }

  private double callBalance(OfflinePlayer player) {
    if (player == null) return 0.0D;
    try {
      return api.balance(plugin.accountId(player));
    } catch (IOException error) {
      plugin.getLogger().warning("Illicit balance failed for " + player.getName() + ": " + error.getMessage());
      return 0.0D;
    }
  }

  @Override public EconomyResponse createBank(String name, String player) { return noBanks(); }
  @Override public EconomyResponse deleteBank(String name) { return noBanks(); }
  @Override public EconomyResponse bankBalance(String name) { return noBanks(); }
  @Override public EconomyResponse bankHas(String name, double amount) { return noBanks(); }
  @Override public EconomyResponse bankWithdraw(String name, double amount) { return noBanks(); }
  @Override public EconomyResponse bankDeposit(String name, double amount) { return noBanks(); }
  @Override public EconomyResponse isBankOwner(String name, String player) { return noBanks(); }
  @Override public EconomyResponse isBankMember(String name, String player) { return noBanks(); }
  @Override public List<String> getBanks() { return Collections.emptyList(); }
  private EconomyResponse noBanks() { return new EconomyResponse(0, 0, EconomyResponse.ResponseType.NOT_IMPLEMENTED, "Bank accounts are not supported"); }
}
