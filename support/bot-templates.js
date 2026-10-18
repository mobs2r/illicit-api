'use strict';

const TEMPLATES = ['assistant', 'automod', 'welcome', 'polls', 'reminders', 'dice'];
const TEMPLATE_SET = new Set(TEMPLATES);

function mentions(body, slug) {
  const name = String(slug || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!name) return false;
  return new RegExp(`(?:^|\\s)@${name}(?=$|\\s|[.,!?:])`, 'i').test(String(body || ''));
}

function commandOf(body) {
  const match = /^\/([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]{0,400}))?$/.exec(String(body || '').trim());
  if (!match) return null;
  return { name: match[1].toLowerCase(), rest: String(match[2] || '').trim() };
}

function termsOf(config) {
  const raw = Array.isArray(config?.terms) ? config.terms : String(config?.terms || '').split(',');
  return raw.map(term => String(term || '').trim().toLowerCase()).filter(term => term.length >= 2 && term.length <= 40).slice(0, 40);
}

function hitsTerm(body, terms) {
  const text = String(body || '').toLowerCase();
  return terms.some(term => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
  });
}

function rollDice(spec, random = Math.random) {
  const match = /^(\d{1,2})d(\d{1,3})$/i.exec(String(spec || '1d6').replace(/\s+/g, ''));
  if (!match) return null;
  const count = Math.min(20, Math.max(1, Number(match[1])));
  const sides = Math.min(100, Math.max(2, Number(match[2])));
  const rolls = [];
  for (let index = 0; index < count; index += 1) rolls.push(1 + Math.floor(random() * sides));
  return { total: rolls.reduce((sum, value) => sum + value, 0), rolls, sides, count };
}

function remindDelay(spec) {
  const match = /^(\d{1,4})([smhd])\b\s*([\s\S]{1,400})$/i.exec(String(spec || '').trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const body = match[3].trim();
  const scale = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  const delayMs = amount * scale;
  if (!body || delayMs < 5_000 || delayMs > 7 * 86_400_000) return null;
  return { delayMs, body: body.slice(0, 400) };
}

// Pure decision. The caller posts through chat moderation and the room grant.
function planTemplate({ template, config = {}, message, slug, permissions = [], random }) {
  if (!TEMPLATE_SET.has(template) || !message) return null;
  const body = String(message.body || '');
  const command = commandOf(body);
  const canSend = permissions.includes('send_messages');
  const canManage = permissions.includes('manage_messages');
  const canCommand = permissions.includes('use_commands');
  if (template === 'automod') {
    if (!canManage || message.isBot) return null;
    if (!hitsTerm(body, termsOf(config))) return null;
    return { type: 'delete', messageId: message.id };
  }
  if (template === 'assistant') {
    if (!canSend) return null;
    const dm = message.channel === 'dm' && message.recipientIsBot === true;
    if (!dm && !mentions(body, slug)) return null;
    return { type: 'ai', prompt: body.slice(0, 1000) };
  }
  if (template === 'welcome') return null;
  if (!canCommand || !canSend || !command) return null;
  if (template === 'dice' && (command.name === 'roll' || command.name === 'flip')) {
    if (command.name === 'flip') {
      const face = (random ? random() : Math.random()) < 0.5 ? 'heads' : 'tails';
      return { type: 'reply', body: `flip: ${face}` };
    }
    const rolled = rollDice(command.rest || '1d6', random);
    if (!rolled) return { type: 'reply', body: 'Use /roll 2d6.' };
    return { type: 'reply', body: `rolled ${rolled.total} (${rolled.rolls.join(', ')}) on ${rolled.count}d${rolled.sides}` };
  }
  if (template === 'polls' && command.name === 'poll') {
    const bits = command.rest.split('|').map(part => part.trim()).filter(Boolean).slice(0, 6);
    if (bits.length < 3) return { type: 'reply', body: 'Use /poll question | yes | no.' };
    const [question, ...choices] = bits;
    return { type: 'reply', body: `poll: ${question}\n${choices.map((choice, index) => `${index + 1}. ${choice}`).join('\n')}`.slice(0, 500) };
  }
  if (template === 'reminders' && command.name === 'remind') {
    const reminder = remindDelay(command.rest);
    if (!reminder) return { type: 'reply', body: 'Use /remind 5m check the door.' };
    return { type: 'remind', delayMs: reminder.delayMs, body: reminder.body };
  }
  return null;
}

function welcomeText(config) {
  const text = String(config?.text || config?.message || 'The room noticed you.').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return text.slice(0, 300) || 'The room noticed you.';
}

module.exports = { TEMPLATES, TEMPLATE_SET, planTemplate, commandOf, mentions, welcomeText, rollDice };
