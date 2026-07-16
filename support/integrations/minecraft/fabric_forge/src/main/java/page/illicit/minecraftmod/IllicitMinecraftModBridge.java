package page.illicit.minecraftmod;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class IllicitMinecraftModBridge {
  private static final Pattern BALANCE_PATTERN = Pattern.compile("\"balance\"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)");
  private final String apiUrl;
  private final String apiKey;
  private final String accountPrefix;

  public IllicitMinecraftModBridge(String apiUrl, String apiKey, String accountPrefix) {
    this.apiUrl = apiUrl.replaceAll("/+$", "");
    this.apiKey = apiKey;
    this.accountPrefix = accountPrefix == null || accountPrefix.isBlank() ? "minecraft:" : accountPrefix;
  }

  public String accountId(String uuidOrSteamId) {
    if (uuidOrSteamId != null && uuidOrSteamId.matches("^7656119[0-9]{10}$")) return uuidOrSteamId;
    return accountPrefix + String.valueOf(uuidOrSteamId);
  }

  public double balance(String accountId) throws Exception {
    String body = request("GET", "/api/private/balance/" + URLEncoder.encode(accountId, StandardCharsets.UTF_8), null);
    Matcher matcher = BALANCE_PATTERN.matcher(body);
    return matcher.find() ? Double.parseDouble(matcher.group(1)) : 0.0D;
  }

  public double add(String accountId, double amount, String reason) throws Exception {
    return mutate("/api/private/add", accountId, amount, reason);
  }

  public double deduct(String accountId, double amount, String reason) throws Exception {
    return mutate("/api/private/deduct", accountId, amount, reason);
  }

  private double mutate(String path, String accountId, double amount, String reason) throws Exception {
    String json = "{\"steam_id\":\"" + escape(accountId) + "\",\"amount\":" + amount + ",\"reason\":\"" + escape(reason) + "\"}";
    String body = request("POST", path, json).replace("new_balance", "balance");
    Matcher matcher = BALANCE_PATTERN.matcher(body);
    return matcher.find() ? Double.parseDouble(matcher.group(1)) : balance(accountId);
  }

  private String request(String method, String path, String json) throws Exception {
    HttpURLConnection connection = (HttpURLConnection) URI.create(apiUrl + path).toURL().openConnection();
    connection.setRequestMethod(method);
    connection.setRequestProperty("X-Api-Key", apiKey);
    connection.setRequestProperty("Content-Type", "application/json");
    connection.setConnectTimeout(6000);
    connection.setReadTimeout(8000);
    if (json != null) {
      connection.setDoOutput(true);
      try (OutputStream out = connection.getOutputStream()) {
        out.write(json.getBytes(StandardCharsets.UTF_8));
      }
    }
    int status = connection.getResponseCode();
    byte[] bytes = (status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream()).readAllBytes();
    String body = new String(bytes, StandardCharsets.UTF_8);
    if (status < 200 || status >= 300) throw new IllegalStateException("Illicit API HTTP " + status + ": " + body);
    return body;
  }

  private String escape(String value) {
    return String.valueOf(value).replace("\\", "\\\\").replace("\"", "\\\"");
  }
}
