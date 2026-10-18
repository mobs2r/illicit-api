'use strict';

// One grammar for Steam friend chat, X, Discord, and Omerta. Steam lowercases the command body;
// !feedback keeps the original text because it is forwarded to the devs.
const NAME = /^(status|last|help|queue|matches|rank|stats|result|settings|links|ping|card|history|commands|modes|rules)$/;
const TF2 = /^tf2(?:\s+(last|stats))?$/;
const ALIAS = { card: 'last', history: 'matches', commands: 'help' };
const TOGGLE = /^(?:settings\s+)?(cards|private|performance|kick|coop|bombs|hostages|flashes|freeze|topfrag|bottomfrag|negativekd|streak|humiliation|teamkills|review|leaderboard)\s+(on|off)$/;
const TASK = /^(?:settings\s+)?task\s+(off|win|positive_kd|top_frag)(?::([1-9]|10))?$/;
const MODE = /^mode\s+(premier|competitive|wingman)\s+(on|off)$/;
const PET = /^(?:last|card)\s+([a-z0-9_.-]{1,80})$/;
const MATCH = /^match\s+([1-5])$/;

function parseBotCommand(message) {
  if (typeof message !== 'string' || !message.trim().startsWith('!')) return null;
  const feedback = /^\s*!feedback(?:\s+([\s\S]*))?$/i.exec(message);
  if (feedback) return message.length > 1024 ? { kind: 'unknown' } : { kind: 'feedback', text: feedback[1] || '' };
  if (message.length > 100) return { kind: 'unknown' };
  const input = message.trim().toLowerCase().replace(/^!/, '');
  const pet = PET.exec(input);
  const toggle = TOGGLE.exec(input);
  const task = TASK.exec(input);
  const mode = MODE.exec(input);
  const match = MATCH.exec(input);
  const name = NAME.exec(input)?.[1];
  const tf2 = TF2.exec(input);
  if (!pet && !toggle && !task && !mode && !match && !name && !tf2) return { kind: 'unknown' };
  const command = tf2 ? (tf2[1] ? `tf2 ${tf2[1]}` : 'tf2') : pet ? `last ${pet[1]}` : toggle ? `${toggle[1]} ${toggle[2]}` : task ? `task ${task[1]}${task[2] ? ':' + task[2] : ''}` : mode ? `mode ${mode[1]} ${mode[2]}` : match ? `match ${match[1]}` : (ALIAS[name] || name);
  return { kind: 'command', command };
}

module.exports = { parseBotCommand };
