/**
 * Gerador zero-dependência dos ícones PNG e SVG do Classic Garage.
 * Identidade visual: grafite escuro (#0e1116 / #181d26), borda metálica (#374151),
 * acento ciano automotivo (#38bdf8) e monograma geométrico "CG".
 *
 * Gera:
 * - public/icons/icon.svg
 * - public/icons/icon-192.png
 * - public/icons/icon-512.png
 * - public/icons/icon-maskable-512.png (com área segura para Android adaptive icons)
 * - public/icons/apple-touch-icon.png (180x180)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const OUT_DIR = join(process.cwd(), 'public', 'icons');
mkdirSync(OUT_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* CRC-32 e codificador PNG mínimo (RGBA 8-bit)                        */
/* ------------------------------------------------------------------ */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, pixels) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ */
/* Funções de distância assinada (SDF) para renderização anti-aliased  */
/* ------------------------------------------------------------------ */

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdRingArc(px, py, cx, cy, radius, halfThick, startAngle, endAngle) {
  const vx = px - cx;
  const vy = py - cy;
  const dist = Math.hypot(vx, vy);
  let angle = Math.atan2(vy, vx);
  // normaliza ângulo para [startAngle - pi, startAngle + pi]
  while (angle < startAngle - Math.PI) angle += Math.PI * 2;
  while (angle > startAngle + Math.PI) angle -= Math.PI * 2;

  if (angle >= startAngle && angle <= endAngle) {
    return Math.abs(dist - radius) - halfThick;
  }
  const x1 = cx + Math.cos(startAngle) * radius;
  const y1 = cy + Math.sin(startAngle) * radius;
  const x2 = cx + Math.cos(endAngle) * radius;
  const y2 = cy + Math.sin(endAngle) * radius;
  return Math.min(Math.hypot(px - x1, py - y1), Math.hypot(px - x2, py - y2)) - halfThick;
}

function sdSegment(px, py, x1, y1, x2, y2, halfThick) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(wx - t * vx, wy - t * vy) - halfThick;
}

function blend(dst, idx, r, g, b, alpha) {
  const a = clamp(alpha, 0, 1);
  const inv = 1 - a;
  dst[idx] = Math.round(dst[idx] * inv + r * a);
  dst[idx + 1] = Math.round(dst[idx + 1] * inv + g * a);
  dst[idx + 2] = Math.round(dst[idx + 2] * inv + b * a);
  dst[idx + 3] = 255;
}

function renderIcon(size, maskable = false) {
  const pixels = Buffer.alloc(size * size * 4);
  const aa = 1.15 / size;
  const pad = maskable ? 0.14 : 0.0; // área segura 14% para ícones maskable
  const scale = maskable ? 0.72 : 1.0;

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const idx = (y * size + x) * 4;

      // Fundo grafite com leve gradiente vertical sutil
      const bgR = Math.round(14 + ny * 8);
      const bgG = Math.round(17 + ny * 9);
      const bgB = Math.round(22 + ny * 11);
      pixels[idx] = bgR;
      pixels[idx + 1] = bgG;
      pixels[idx + 2] = bgB;
      pixels[idx + 3] = 255;

      // Coordenadas normalizadas do emblema central
      const lx = (nx - 0.5) / scale + 0.5;
      const ly = (ny - 0.5) / scale + 0.5;

      // Cartão metálico interno (somente quando não maskable preenche quase tudo)
      const cardD = sdRoundedBox(lx, ly, 0.5, 0.5, 0.44 - pad * 0.1, 0.44 - pad * 0.1, 0.18);
      const cardMask = 1 - smoothstep(-aa, aa, cardD);
      blend(pixels, idx, 24, 29, 38, cardMask * 0.96);

      // Borda metálica sutil
      const borderD = Math.abs(cardD) - 0.012;
      const borderMask = 1 - smoothstep(-aa, aa, borderD);
      blend(pixels, idx, 55, 65, 81, borderMask * 0.95);

      // Arco de velocímetro ciano no topo
      const gaugeArc = sdRingArc(lx, ly, 0.5, 0.52, 0.30, 0.022, -Math.PI * 0.85, -Math.PI * 0.15);
      const gaugeMask = 1 - smoothstep(-aa, aa, gaugeArc);
      blend(pixels, idx, 56, 189, 248, gaugeMask * 0.95);

      // Barra de acento ciano na base
      const barD = sdRoundedBox(lx, ly, 0.5, 0.77, 0.18, 0.016, 0.016);
      const barMask = 1 - smoothstep(-aa, aa, barD);
      blend(pixels, idx, 56, 189, 248, barMask * 0.95);

      // Letra "C" (branca nítida)
      const cArc = sdRingArc(lx, ly, 0.385, 0.53, 0.115, 0.028, 0.72, Math.PI * 2 - 0.72);
      const cMask = 1 - smoothstep(-aa, aa, cArc);
      blend(pixels, idx, 238, 244, 250, cMask);

      // Letra "G" (branca nítida com travessa horizontal ciano sutil)
      const gArc = sdRingArc(lx, ly, 0.625, 0.53, 0.115, 0.028, 0.12, Math.PI * 2 - 0.72);
      const gStem = sdSegment(lx, ly, 0.735, 0.535, 0.735, 0.625, 0.025);
      const gBar = sdSegment(lx, ly, 0.635, 0.535, 0.738, 0.535, 0.024);
      const gMask = 1 - smoothstep(-aa, aa, Math.min(gArc, gStem));
      const gBarMask = 1 - smoothstep(-aa, aa, gBar);
      blend(pixels, idx, 238, 244, 250, gMask);
      blend(pixels, idx, 56, 189, 248, gBarMask);
    }
  }

  return encodePng(size, pixels);
}

const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0e1116"/>
      <stop offset="100%" stop-color="#161b23"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <rect x="30" y="30" width="452" height="452" rx="92" fill="#181d26" stroke="#374151" stroke-width="12"/>
  <path d="M118 192 A154 154 0 0 1 394 192" fill="none" stroke="#38bdf8" stroke-width="22" stroke-linecap="round"/>
  <path d="M236 232 A59 59 0 1 0 236 310" fill="none" stroke="#eef4fa" stroke-width="28" stroke-linecap="round"/>
  <path d="M359 232 A59 59 0 1 0 375 276 L375 316" fill="none" stroke="#eef4fa" stroke-width="28" stroke-linecap="round"/>
  <line x1="322" y1="274" x2="378" y2="274" stroke="#38bdf8" stroke-width="24" stroke-linecap="round"/>
  <rect x="164" y="386" width="184" height="16" rx="8" fill="#38bdf8"/>
</svg>
`;

writeFileSync(join(OUT_DIR, 'icon.svg'), svgIcon, 'utf8');
writeFileSync(join(OUT_DIR, 'icon-192.png'), renderIcon(192, false));
writeFileSync(join(OUT_DIR, 'icon-512.png'), renderIcon(512, false));
writeFileSync(join(OUT_DIR, 'icon-maskable-512.png'), renderIcon(512, true));
writeFileSync(join(OUT_DIR, 'apple-touch-icon.png'), renderIcon(180, false));

console.log('Ícones Classic Garage gerados em', OUT_DIR);
