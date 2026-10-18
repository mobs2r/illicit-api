"use strict";

function rotate(items, cursor, limit) {
  if (!items.length) return { items: [], next: 0 };
  const start = ((Number(cursor) || 0) % items.length + items.length) % items.length;
  if (items.length <= limit) return { items: items.slice(), next: 0 };
  const out = [];
  for (let i = 0; i < limit; i += 1) out.push(items[(start + i) % items.length]);
  return { items: out, next: (start + limit) % items.length };
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function takeWindow(cursor, key, items, limit) {
  if (cursor && typeof cursor.take === "function") {
    return cursor.take(key, items, limit);
  }
  const position = cursor ? await cursor.get(key) : 0;
  const turned = rotate(items, position, limit);
  if (cursor && typeof cursor.set === "function") await cursor.set(key, turned.next);
  return turned.items;
}

module.exports = { rotate, chunk, takeWindow };
