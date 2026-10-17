"use strict";

// 17-digit Steam IDs do not fit in a JSON number. Quote them before parsing.
function parseJsonPreserveIds(text) {
  const safe = String(text).replace(/([:[,\s])(\d{17,20})(?=\s*[,}\]])/g, "$1\"$2\"");
  return JSON.parse(safe);
}

module.exports = { parseJsonPreserveIds };
