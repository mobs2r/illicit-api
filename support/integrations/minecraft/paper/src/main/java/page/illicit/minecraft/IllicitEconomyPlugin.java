package page.illicit.minecraft;

import net.milkbowl.vault.economy.Economy;
import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public final class IllicitEconomyPlugin extends JavaPlugin implements Listener {
  private IllicitApiClient api;
  private IllicitVaultEconomy vaultEconomy;
  private String accountPrefix;

  @Override
  public void onEnable() {
    saveDefaultConfig();
    accountPrefix = getConfig().getString("account-prefix", "minecraft:");
    api = new IllicitApiClient(
      getConfig().getString("api-url", "https://illicit.up.railway.app"),
      getConfig().getString("api-key", "")
    );
    vaultEconomy = new IllicitVaultEconomy(this, api);
    if (getConfig().getBoolean("register-vault-economy", true) && Bukkit.getPluginManager().getPlugin("Vault") != null) {
      Bukkit.getServicesManager().register(Economy.class, vaultEconomy, this, ServicePriority.Highest);
      getLogger().info("Registered Illicit as a Vault economy provider for Towny/Factions/shop plugins.");
    }
    Bukkit.getPluginManager().registerEvents(this, this);
  }

  @Override
  public void onDisable() {
    Bukkit.getServicesManager().unregisterAll(this);
  }

  String accountId(OfflinePlayer player) {
    UUID uuid = player.getUniqueId();
    return accountPrefix + uuid;
  }

  CompletableFuture<Double> balance(Player player) {
    return CompletableFuture.supplyAsync(() -> vaultEconomy.getBalance(player));
  }

  void syncPlayer(Player player) {
    CompletableFuture.supplyAsync(() -> vaultEconomy.getBalance(player)).thenAccept(balance -> {
      List<String> commands = getConfig().getStringList("mirror-commands.set-balance");
      if (commands.isEmpty() || !getConfig().getBoolean("mirror-commands.enabled", false)) return;
      Bukkit.getScheduler().runTask(this, () -> {
        for (String command : commands) {
          Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command
            .replace("{player}", player.getName())
            .replace("{uuid}", player.getUniqueId().toString())
            .replace("{balance}", String.format("%.3f", balance)));
        }
      });
    }).exceptionally(error -> {
      getLogger().warning("Illicit sync failed for " + player.getName() + ": " + error.getMessage());
      return null;
    });
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    if (!getConfig().getBoolean("sync-on-join", true)) return;
    long delay = getConfig().getLong("sync-delay-ticks", 80L);
    Bukkit.getScheduler().runTaskLater(this, () -> syncPlayer(event.getPlayer()), delay);
  }

  @EventHandler
  public void onPlayerKill(PlayerDeathEvent event) {
    Player killer = event.getEntity().getKiller();
    double reward = getConfig().getDouble("rewards.player-kill", 0.0D);
    if (killer == null || reward <= 0) return;
    CompletableFuture.runAsync(() -> vaultEconomy.depositPlayer(killer, reward, "minecraft_player_kill"));
  }

  @EventHandler
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    double reward = getConfig().getDouble("rewards.advancement", 0.0D);
    if (reward <= 0) return;
    CompletableFuture.runAsync(() -> vaultEconomy.depositPlayer(event.getPlayer(), reward, "minecraft_advancement"));
  }

  @Override
  public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
    if (args.length == 0) return false;
    if (args[0].equalsIgnoreCase("balance") && sender instanceof Player player) {
      if (!sender.hasPermission("resupplylocker.balance")) return true;
      balance(player).thenAccept(value -> sender.sendMessage("IllicitCoins: " + String.format("%.3f", value)));
      return true;
    }
    if (!sender.hasPermission("resupplylocker.admin")) return true;
    if (args[0].equalsIgnoreCase("sync") && args.length >= 2) {
      Player target = Bukkit.getPlayerExact(args[1]);
      if (target != null) syncPlayer(target);
      return true;
    }
    if ((args[0].equalsIgnoreCase("add") || args[0].equalsIgnoreCase("deduct")) && args.length >= 3) {
      Player target = Bukkit.getPlayerExact(args[1]);
      double amount = Double.parseDouble(args[2]);
      if (target == null) return true;
      CompletableFuture.runAsync(() -> {
        if (args[0].equalsIgnoreCase("add")) vaultEconomy.depositPlayer(target, amount, "minecraft_admin_add");
        else vaultEconomy.withdrawPlayer(target, amount, "minecraft_admin_deduct");
      });
      return true;
    }
    return false;
  }
}
