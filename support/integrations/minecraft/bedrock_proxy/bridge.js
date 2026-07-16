'use strict';

const { IllicitApiClient } = require('../../generic_http/node/illicit-api-client');

const client = new IllicitApiClient({
  apiUrl: process.env.ILLICIT_API_URL || 'https://illicit.up.railway.app',
  apiKey: process.env.ILLICIT_API_KEY
});

function bedrockAccountId(xuidOrName) {
  return client.accountId('bedrock', xuidOrName);
}

async function mirrorBedrockBalance(xuidOrName, setLocalBalance) {
  const data = await client.balance(bedrockAccountId(xuidOrName));
  if (typeof setLocalBalance === 'function') await setLocalBalance(xuidOrName, Number(data.balance || 0));
  return data;
}

async function rewardBedrockPlayer(xuidOrName, amount, reason = 'bedrock_reward') {
  return client.add(bedrockAccountId(xuidOrName), amount, reason);
}

async function deductBedrockPlayer(xuidOrName, amount, reason = 'bedrock_deduct') {
  return client.deduct(bedrockAccountId(xuidOrName), amount, reason);
}

module.exports = {
  bedrockAccountId,
  mirrorBedrockBalance,
  rewardBedrockPlayer,
  deductBedrockPlayer
};
