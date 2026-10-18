'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const start = server.indexOf('const TYPING_WORD_BANK');
const end = server.indexOf('function typingChallengeSignature', start);
if (start < 0 || end < 0) throw new Error('Could not locate typing content helpers');

const helpers = new Function(
  'crypto',
  `${server.slice(start, end)}; return { TYPING_QUOTE_PASSAGES, cleanTypingChallengeConfig, createTypingContent };`
)(crypto);

const dictionaryConfig = helpers.cleanTypingChallengeConfig({
  mode: 'sprint',
  length: 50,
  punctuation: true,
  numbers: true,
  seed: 'repeatable_seed_42'
});
const firstDictionary = helpers.createTypingContent(dictionaryConfig);
const replayedDictionary = helpers.createTypingContent(dictionaryConfig);
if (firstDictionary.seed !== 'repeatable_seed_42' || firstDictionary.text !== replayedDictionary.text) {
  throw new Error('Dictionary seed replay is not deterministic');
}

const differentDictionary = helpers.createTypingContent({ ...dictionaryConfig, seed: 'different_seed_42' });
if (firstDictionary.text === differentDictionary.text) throw new Error('Different dictionary seeds produced the same passage');

const quoteIds = helpers.TYPING_QUOTE_PASSAGES.map(quote => quote.id);
if (quoteIds.length < 30 || new Set(quoteIds).size !== quoteIds.length) {
  throw new Error('Typing quote catalog must contain at least 30 uniquely identified quotes');
}

const quoteConfig = helpers.cleanTypingChallengeConfig({ mode: 'quote', length: 'medium' });
const firstQuote = helpers.createTypingContent(quoteConfig);
const nextQuote = helpers.createTypingContent(quoteConfig, { excludeQuoteId: firstQuote.quote.id });
if (firstQuote.quote.id === nextQuote.quote.id) throw new Error('A new quote repeated the excluded quote');

const replayedQuote = helpers.createTypingContent({ ...quoteConfig, quoteId: firstQuote.quote.id });
if (replayedQuote.quote.id !== firstQuote.quote.id || replayedQuote.text !== firstQuote.text) {
  throw new Error('Explicit quote replay did not preserve quote identity');
}

const botStart = server.indexOf('const TYPING_RACE_BOT_NAMES');
const botEnd = server.indexOf('function refreshTypingRace', botStart);
if (botStart < 0 || botEnd < 0) throw new Error('Could not locate typing race bot helpers');
const raceBots = new Function(
  'crypto',
  'TYPING_RACE_MAX_PLAYERS',
  'TYPING_RACE_BOT_FIELD_SIZE',
  'ARCADE_CATALOG',
  `${server.slice(botStart, botEnd)}; return { fillTypingRaceBots, updateTypingRaceBots };`
)(crypto, 8, 4, [
  { id: 'clash', type: 'ball' },
  { id: 'eyeball', type: 'ball' },
  { id: 'rainbowTrail', type: 'trail' },
  { id: 'embersTrail', type: 'trail' },
  { id: 'greenFelt', type: 'felt' },
  { id: 'blueFelt', type: 'felt' }
]);
const botLobby = {
  id: 'test-lobby',
  code: 'BOT123',
  status: 'waiting',
  allowBots: true,
  config: { mode: 'sprint', length: 50 },
  text: firstDictionary.text,
  participants: new Map([['human', { accountId: 'human', status: 'ready' }]])
};
raceBots.fillTypingRaceBots(botLobby);
if (botLobby.participants.size !== 4 || Array.from(botLobby.participants.values()).filter(participant => participant.isBot).length !== 3) {
  throw new Error('Typing race bots did not fill a four-racer quickplay field');
}
if (!Array.from(botLobby.participants.values()).filter(participant => participant.isBot).every(participant => participant.ballItemId && participant.trailItemId && participant.feltItemId)) {
  throw new Error('Typing race bots did not receive complete cosmetic loadouts');
}
const noBotLobby = { ...botLobby, allowBots: false, participants: new Map([['human', { accountId: 'human', status: 'ready' }]]) };
raceBots.fillTypingRaceBots(noBotLobby);
if (noBotLobby.participants.size !== 1) throw new Error('Private lobby bot opt-out was ignored');
botLobby.startsAt = Date.now() - 5000;
raceBots.updateTypingRaceBots(botLobby, Date.now());
if (!Array.from(botLobby.participants.values()).filter(participant => participant.isBot).every(participant => participant.progress > 0 && participant.wpm > 0)) {
  throw new Error('Typing race bots did not advance after the race started');
}

const earningsStart = server.indexOf('function typingPlacementLabel');
const earningsEnd = server.indexOf("app.post('/api/game/typing/start'", earningsStart);
if (earningsStart < 0 || earningsEnd < 0) throw new Error('Could not locate typing earnings helpers');
const typingEarningsHelpers = new Function(
  'TYPING_MAX_BASE_RESULT_REWARD',
  'normalizeCoinAmount',
  'applyB1BonusAmount',
  `${server.slice(earningsStart, earningsEnd)}; return { typingEarningsBase, typingBoostedReward };`
)(
  150,
  (value, minimum = 0, maximum = 1000000) => Math.max(minimum, Math.min(maximum, Number(value) || 0)),
  (amount, bonus) => Math.round(Math.max(0, Number(amount) || 0) * Math.max(1, Number(bonus?.multiplier) || 1) * 10000) / 10000
);
const earnings = typingEarningsHelpers.typingEarningsBase(
  { ranked: true, durationMs: 30000, wpm: 115, accuracy: 97, consistency: 86 },
  { place: 2, label: '2nd place', opponentCount: 3, placementReward: 18 },
  3
);
if (earnings.baseReward <= 25 || earnings.baseReward > 150 || !earnings.items.some(item => item.key === 'placement')) {
  throw new Error('Typing earnings did not produce the raised, placement-aware reward breakdown');
}
const lowerEarnings = typingEarningsHelpers.typingEarningsBase(
  { ranked: true, durationMs: 15000, wpm: 60, accuracy: 90, consistency: 60 },
  null,
  0
);
const lowerBoostedReward = typingEarningsHelpers.typingBoostedReward(lowerEarnings.baseReward, { multiplier: 2.04 });
const higherBoostedReward = typingEarningsHelpers.typingBoostedReward(earnings.baseReward, { multiplier: 2.04 });
if (!(higherBoostedReward > lowerBoostedReward && higherBoostedReward > 150)) {
  throw new Error('Typing account bonuses flattened dynamic rewards at the former 150 payout cap');
}

for (const marker of ['TYPING_DAILY_CREDIT_CAP', 'dailyRemainingBefore', "key: 'daily_cap'"]) {
  if (server.includes(marker)) throw new Error(`Typing daily reward cap is still present: ${marker}`);
}
if (!server.includes('unlimitedEarnings: true')) {
  throw new Error('Typing API does not advertise unlimited earnings');
}
const schemaBootstrap = fs.readFileSync(path.join(__dirname, 'schema-bootstrap.js'), 'utf8');
if (!schemaBootstrap.includes("input_device text NOT NULL DEFAULT 'desktop'")
    && !server.includes("input_device text NOT NULL DEFAULT 'desktop'")) {
  throw new Error('Typing input device attribution is missing');
}

console.log(`Typing content ready: ${quoteIds.length} quotes, deterministic seeds, bot races, unlimited itemized earnings, and device attribution`);
