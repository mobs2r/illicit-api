'use strict';

const fs = require('fs');

const MAX_READ = 256 * 1024;
const MAX_LINE = 8192;

function consumeAppend(buffer, chunk) {
  const text = `${buffer || ''}${chunk || ''}`;
  const parts = text.split(/\r?\n/);
  const rest = parts.pop();
  return { lines: parts, rest };
}

function createTailer(file) {
  let offset = 0;
  let inode = null;
  let waiting = true;
  let rest = '';
  let skippingLongLine = false;

  function arm(stat) {
    waiting = false;
    inode = stat.ino;
    offset = stat.size;
    rest = '';
    skippingLongLine = false;
  }

  return {
    poll() {
      if (!fs.existsSync(file)) {
        waiting = true;
        inode = null;
        return { status: 'waiting' };
      }
      const stat = fs.statSync(file);
      if (waiting || inode == null) {
        const skippedBytes = stat.size;
        arm(stat);
        return { status: 'opened', skippedBytes };
      }
      if (stat.ino !== inode || stat.size < offset) {
        const skippedBytes = stat.size;
        arm(stat);
        return { status: 'rotated', skippedBytes };
      }
      if (stat.size === offset) return { status: 'idle' };
      const length = Math.min(stat.size - offset, MAX_READ);
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(length);
        fs.readSync(fd, buf, 0, length, offset);
        offset += length;
        const consumed = consumeAppend(rest, buf.toString('utf8'));
        const lines = [];
        for (const line of consumed.lines) {
          if (skippingLongLine) {
            skippingLongLine = false;
            continue;
          }
          if (line.length > MAX_LINE) continue;
          lines.push(line);
        }
        if (consumed.rest.length > MAX_LINE) {
          rest = '';
          skippingLongLine = true;
        } else {
          rest = consumed.rest;
        }
        return { status: 'lines', lines };
      } finally {
        fs.closeSync(fd);
      }
    }
  };
}

module.exports = {
  MAX_LINE,
  MAX_READ,
  consumeAppend,
  createTailer
};
