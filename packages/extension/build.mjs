// Builds the extension into dist/: background (ESM), content script (IIFE), React side panel, static files, icons.
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist");
const watch = process.argv.includes("--watch");

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "icons"), { recursive: true });
cpSync(join(root, "static"), out, { recursive: true });
makeIcons();

const common = {
  bundle: true,
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  target: "chrome116",
  logLevel: "info",
  alias: { "@bmcp/protocol": join(root, "../protocol/src/index.ts") },
  define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
};

const builds = [
  { ...common, entryPoints: { background: join(root, "src/background/index.ts") }, format: "esm", outdir: out },
  { ...common, entryPoints: { content: join(root, "src/content/main.ts") }, format: "iife", outdir: out },
  { ...common, entryPoints: { sidepanel: join(root, "src/sidepanel/main.tsx") }, format: "iife", outdir: out, jsx: "automatic" },
];

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
  console.log("watching… reload the extension in chrome://extensions after changes");
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  console.log(`✓ extension built → ${out}`);
}

// ───────────── Icon: rounded gradient square with 4 dots (four models) ─────────────
function makeIcons() {
  for (const size of [16, 32, 48, 128]) writeFileSync(join(out, "icons", `icon${size}.png`), png(size));
}
function png(n) {
  const px = Buffer.alloc(n * n * 4);
  const r = n * 0.22;
  const dots = [[0.36, 0.36], [0.64, 0.36], [0.36, 0.64], [0.64, 0.64]];
  const dotR = n * 0.1;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const cx = Math.min(Math.max(x + 0.5, r), n - r), cy = Math.min(Math.max(y + 0.5, r), n - r);
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const a = Math.max(0, Math.min(1, r - d + 0.5));
      const t = (x + y) / (2 * n);
      let R = 99 + (168 - 99) * t, G = 102 + (85 - 102) * t, B = 241 + (247 - 241) * t; // indigo → violet
      for (const [dx, dy] of dots) {
        const dd = Math.hypot(x + 0.5 - dx * n, y + 0.5 - dy * n);
        const k = Math.max(0, Math.min(1, dotR - dd + 0.5));
        R = R + (255 - R) * k; G = G + (255 - G) * k; B = B + (255 - B) * k;
      }
      const i = (y * n + x) * 4;
      px[i] = R; px[i + 1] = G; px[i + 2] = B; px[i + 3] = a * 255;
    }
  const raw = Buffer.alloc(n * (n * 4 + 1));
  for (let y = 0; y < n; y++) px.copy(raw, y * (n * 4 + 1) + 1, y * n * 4, (y + 1) * n * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
