"use strict";

function parseRobots(text) {
  const groups = [];
  let current = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((field === "allow" || field === "disallow") && current) {
      current.rules.push({ type: field, path: value });
    }
  }
  return groups;
}

function patternToRegExp(pattern) {
  let source = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "*") source += ".*";
    else if (ch === "$" && i === pattern.length - 1) source += "$";
    else source += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    i += 1;
  }
  return new RegExp(source);
}

function ruleMatches(pattern, path) {
  if (!pattern) return false;
  return patternToRegExp(pattern).test(path);
}

function isAllowed(groups, urlPath, ua) {
  const agent = String(ua || "*").toLowerCase();
  const path = String(urlPath || "/").split("?")[0] || "/";
  const specific = groups.filter((group) => group.agents.some((name) => name !== "*" && agent.includes(name)));
  const chosen = specific.length ? specific : groups.filter((group) => group.agents.includes("*"));
  let best = null;
  let bestLen = -1;
  for (const group of chosen) {
    for (const rule of group.rules) {
      if (!rule.path) continue;
      if (!ruleMatches(rule.path, path)) continue;
      if (rule.path.length > bestLen) {
        best = rule;
        bestLen = rule.path.length;
      } else if (rule.path.length === bestLen && rule.type === "allow") {
        best = rule;
      }
    }
  }
  if (!best) return true;
  return best.type === "allow";
}

module.exports = { parseRobots, isAllowed };
