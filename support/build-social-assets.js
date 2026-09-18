"use strict";

// Small dependency-free asset builder. The generated PNGs deliberately use the
// same geometric zap/trident marks as the live UI, so social exports stay
// recognizable without pulling an emoji font into a static post.
const fs = require("node:fs");
const path = require("node:path");
const { PNG } = require("pngjs");

const root = path.join(__dirname, "..", "assets", "social");
fs.mkdirSync(root, { recursive: true });

const COLORS = {
  light: { mark: [68, 208, 108, 255], bg: [244, 248, 242, 255], ink: [20, 35, 25, 255], line: [68, 208, 108, 76] },
  dark: { mark: [232, 195, 106, 255], bg: [13, 16, 21, 255], ink: [246, 240, 223, 255], line: [232, 195, 106, 76] },
};

function pixel(png, x, y, color) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const i = (png.width * y + x) << 2;
  png.data[i] = color[0]; png.data[i + 1] = color[1]; png.data[i + 2] = color[2]; png.data[i + 3] = color[3];
}
function rect(png, x, y, w, h, color) {
  for (let yy = Math.max(0, y); yy < Math.min(png.height, y + h); yy += 1)
    for (let xx = Math.max(0, x); xx < Math.min(png.width, x + w); xx += 1) pixel(png, xx, yy, color);
}
function line(png, x0, y0, x1, y1, color, width = 1) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  while (true) {
    for (let yy = -Math.floor(width / 2); yy <= Math.floor(width / 2); yy += 1)
      for (let xx = -Math.floor(width / 2); xx <= Math.floor(width / 2); xx += 1) pixel(png, x0 + xx, y0 + yy, color);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
function polygon(png, points, color) {
  const minY = Math.max(0, Math.floor(Math.min(...points.map(p => p[1]))));
  const maxY = Math.min(png.height - 1, Math.ceil(Math.max(...points.map(p => p[1]))));
  for (let y = minY; y <= maxY; y += 1) {
    const intersections = [];
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i], [xj, yj] = points[j];
      if ((yi > y) !== (yj > y)) intersections.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i < intersections.length; i += 2) {
      for (let x = Math.ceil(intersections[i]); x <= Math.floor(intersections[i + 1] ?? intersections[i]); x += 1) pixel(png, x, y, color);
    }
  }
}
function circle(png, cx, cy, radius, color, fill = false, width = 2) {
  const r2 = radius * radius;
  const inner = (radius - width) * (radius - width);
  for (let y = Math.max(0, cy - radius); y <= Math.min(png.height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(png.width - 1, cx + radius); x += 1) {
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (fill ? d <= r2 : d <= r2 && d >= inner) pixel(png, x, y, color);
    }
  }
}
function mark(png, kind, cx, cy, scale, color) {
  if (kind === "zap") {
    polygon(png, [[cx + 12 * scale, cy - 64 * scale], [cx - 38 * scale, cy + 6 * scale], [cx - 5 * scale, cy + 6 * scale], [cx - 18 * scale, cy + 64 * scale], [cx + 44 * scale, cy - 13 * scale], [cx + 8 * scale, cy - 13 * scale]], color);
    return;
  }
  // Atlantis' trident: a compact flat silhouette that mirrors the UI SVG.
  line(png, cx, cy + 59 * scale, cx, cy - 42 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx - 7 * scale, cy - 27 * scale, cx, cy - 43 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx + 7 * scale, cy - 27 * scale, cx, cy - 43 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx - 36 * scale, cy - 18 * scale, cx - 25 * scale, cy - 33 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx - 25 * scale, cy - 33 * scale, cx - 16 * scale, cy - 19 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx + 36 * scale, cy - 18 * scale, cx + 25 * scale, cy - 33 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx + 25 * scale, cy - 33 * scale, cx + 16 * scale, cy - 19 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx - 36 * scale, cy - 18 * scale, cx - 36 * scale, cy + 13 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx + 36 * scale, cy - 18 * scale, cx + 36 * scale, cy + 13 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx - 36 * scale, cy + 13 * scale, cx - 28 * scale, cy + 30 * scale, color, Math.max(2, Math.round(7 * scale)));
  line(png, cx + 36 * scale, cy + 13 * scale, cx + 28 * scale, cy + 30 * scale, color, Math.max(2, Math.round(7 * scale)));
}
function grid(png, color, gap, alpha = color[3]) {
  const c = [color[0], color[1], color[2], alpha];
  for (let x = 0; x < png.width; x += gap) line(png, x, 0, x, png.height, c, 1);
  for (let y = 0; y < png.height; y += gap) line(png, 0, y, png.width, y, c, 1);
}
function save(png, name) { fs.writeFileSync(path.join(root, name), PNG.sync.write(png)); }

async function buildIcon(site, kind, mode) {
  const png = new PNG({ width: 1024, height: 1024 });
  mark(png, kind, 512, 512, 4.9, COLORS[mode].mark);
  save(png, `${site}-${kind}-${mode}.png`);
}
async function buildBanner(site, kind, mode) {
  const png = new PNG({ width: 2400, height: 900 });
  rect(png, 0, 0, png.width, png.height, COLORS[mode].bg);
  grid(png, COLORS[mode].line, 96);
  circle(png, 380, 450, 260, COLORS[mode].line, false, 3);
  circle(png, 380, 450, 198, COLORS[mode].line, false, 2);
  mark(png, kind, 380, 450, 2.4, COLORS[mode].mark);
  // A restrained accent rail gives the banner a usable social crop without
  // adding fragile font rendering or competing with the brand mark.
  rect(png, 820, 160, 8, 580, COLORS[mode].mark);
  rect(png, 870, 160, 3, 580, COLORS[mode].line);
  save(png, `${site}-banner-${mode}.png`);
}

(async () => {
  for (const mode of ["light", "dark"]) {
    await buildIcon("omerta", "zap", mode);
    await buildIcon("atlantis", "trident", mode);
    await buildBanner("omerta", "zap", mode);
    await buildBanner("atlantis", "trident", mode);
  }
  console.log(`wrote social assets to ${root}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
