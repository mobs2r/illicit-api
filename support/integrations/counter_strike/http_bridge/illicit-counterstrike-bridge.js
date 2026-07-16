'use strict';

const { IllicitApiClient } = require('../../generic_http/node/illicit-api-client');

const client = new IllicitApiClient({
  apiUrl: process.env.ILLICIT_API_URL || 'https://illicit.up.railway.app',
  apiKey: process.env.ILLICIT_API_KEY
});

function accountId(player) {
  const id = player?.steamId64 || player?.steam_id || player?.id || player;
  return client.accountId('counterstrike', id);
}

async function mirrorBalance(player, setLocalCoins) {
  const data = await client.balance(accountId(player));
  if (typeof setLocalCoins === 'function') await setLocalCoins(player, Number(data.balance || 0));
  return data;
}

async function onKill(attacker, reward = 0.25) {
  return client.add(accountId(attacker), reward, 'counterstrike_player_kill');
}

async function onMatchWin(player, reward = 25) {
  return client.add(accountId(player), reward, 'counterstrike_match_win');
}

async function onEntryFee(player, amount) {
  return client.deduct(accountId(player), amount, 'counterstrike_entry_fee');
}

module.exports = { accountId, mirrorBalance, onKill, onMatchWin, onEntryFee };
