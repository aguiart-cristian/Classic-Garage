/**
 * Gerador PDF 100% client-side (zero dependências externas, funciona offline).
 *
 * Recursos:
 * - PDF 1.4 válido com tabela xref exata e codificação WinAnsi (suporte completo a pt-BR).
 * - Fontes padrão Helvetica / Helvetica-Bold (sem embutir megabytes de fonte).
 * - Quebra de linha precisa usando tabela de larguras proporcional.
 * - Paginação automática com repetição de cabeçalho de tabela, proteção contra linhas quebradas
 *   e prevenção de títulos órfãos.
 * - Incorporação nativa de fotos JPEG (/DCTDecode) preservando proporção original.
 * - Rodapé em todas as páginas com "Página X de Y".
 * - Libera o event loop periodicamente para não travar a interface em relatórios extensos.
 */
import type { ReportDocument, ReportPhotoEntry, ReportSection, ReportTone } from '../lib/reports';
import { formatDate } from '../lib/utils';

/* ------------------------------------------------------------------ */
/* Codificação WinAnsi (pt-BR) e métricas Helvetica                    */
/* ------------------------------------------------------------------ */

const WINANSI_MAP: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

/** Converte string JS em bytes WinAnsi seguros para PDF literal strings. */
export function encodeWinAnsi(text: string): number[] {
  const normalized = String(text ?? '')
    .replace(/[\u00a0\u202f\u2007]/g, ' ') // espaços não separáveis (ex.: Intl BRL)
    .replace(/Ω/g, 'Ohm')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const out: number[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code === 0x09) {
      out.push(0x20, 0x20);
    } else if (code >= 0x20 && code <= 0x7e) {
      out.push(code);
    } else if (code >= 0xa0 && code <= 0xff) {
      out.push(code);
    } else if (WINANSI_MAP[code] !== undefined) {
      out.push(WINANSI_MAP[code]);
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // ignora pares substitutos (emojis) sem quebrar o PDF
      i++;
    } else if (code >= 0x20) {
      out.push(0x3f); // '?'
    }
  }
  return out;
}

function pdfLiteral(text: string): string {
  const bytes = encodeWinAnsi(text);
  let s = '(';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) {
      s += '\\' + String.fromCharCode(b);
    } else if (b >= 0x20 && b <= 0x7e) {
      s += String.fromCharCode(b);
    } else {
      s += '\\' + b.toString(8).padStart(3, '0');
    }
  }
  s += ')';
  return s;
}

/** Estimativa calibrada de largura (em frações de fontSize) para Helvetica. */
function charWidthFactor(ch: string, bold: boolean): number {
  const b = bold ? 1.07 : 1.0;
  if (ch === ' ') return 0.278 * b;
  if ('ijlI|!.,:;\'"`'.includes(ch)) return 0.278 * b;
  if ('frt-()/[]{}ºª°'.includes(ch)) return 0.34 * b;
  if ('mwMW@'.includes(ch)) return 0.84 * b;
  if ('ABCDEFGHJKLMNOPQRSTUVXYZÀÁÂÃÉÊÍÓÔÕÚÇ'.includes(ch)) return 0.68 * b;
  if ('0123456789R$'.includes(ch)) return 0.56 * b;
  if (ch === '•' || ch === '·') return 0.35 * b;
  if (ch === '—') return 0.95 * b;
  if (ch === '–' || ch === '…') return 0.58 * b;
  return 0.52 * b;
}

function measureText(text: string, fontSize: number, bold = false): number {
  let sum = 0;
  for (const ch of text) sum += charWidthFactor(ch, bold);
  return sum * fontSize;
}

function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const paragraphs = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureText(candidate, fontSize, bold) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        if (measureText(word, fontSize, bold) <= maxWidth) {
          current = word;
        } else {
          // Quebra palavras muito longas (URLs / códigos)
          let chunk = '';
          for (const ch of word) {
            if (chunk && measureText(chunk + ch, fontSize, bold) > maxWidth) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
  }

  return lines.length ? lines : [''];
}

/* ------------------------------------------------------------------ */
/* Cores & Dimensões (A4 em pontos)                                    */
/* ------------------------------------------------------------------ */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_X = 36;
const MARGIN_TOP = 38;
const MARGIN_BOTTOM = 44;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const BOTTOM_LIMIT = PAGE_H - MARGIN_BOTTOM;

type RGB = [number, number, number];
const rgbStr = (c: RGB) => `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`;

const COL = {
  darkHeader: [0.075, 0.098, 0.133] as RGB,
  accent: [0.055, 0.56, 0.78] as RGB,
  accentSoft: [0.92, 0.97, 0.99] as RGB,
  text: [0.11, 0.14, 0.19] as RGB,
  muted: [0.39, 0.44, 0.51] as RGB,
  subtle: [0.56, 0.61, 0.67] as RGB,
  border: [0.82, 0.85, 0.89] as RGB,
  surface: [0.96, 0.97, 0.985] as RGB,
  zebra: [0.98, 0.986, 0.994] as RGB,
  white: [1, 1, 1] as RGB,
  success: [0.06, 0.54, 0.34] as RGB,
  warning: [0.74, 0.44, 0.04] as RGB,
  danger: [0.76, 0.18, 0.18] as RGB,
  info: [0.13, 0.42, 0.74] as RGB,
};

function toneColor(tone?: ReportTone): RGB {
  if (tone === 'success') return COL.success;
  if (tone === 'warning') return COL.warning;
  if (tone === 'danger') return COL.danger;
  if (tone === 'info') return COL.info;
  if (tone === 'accent') return COL.accent;
  return COL.text;
}

/* ------------------------------------------------------------------ */
/* Leitura de dimensões JPEG (SOF0/SOF1/SOF2)                          */
/* ------------------------------------------------------------------ */

export interface PdfJpegImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

function parseJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segLen < 2) break;
    if (
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2
    ) {
      const h = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const w = (bytes[offset + 7] << 8) | bytes[offset + 8];
      if (w > 0 && h > 0) return { width: w, height: h };
    }
    offset += 2 + segLen;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Builder de streams PDF                                              */
/* ------------------------------------------------------------------ */

class PdfWriter {
  private pages: string[] = [];
  private current = '';
  private y = MARGIN_TOP;
  private images: { name: string; img: PdfJpegImage; objNum?: number }[] = [];
  private imgCounter = 0;

  constructor(private doc: ReportDocument) {
    this.startPage(true);
  }

  private toPdfY(topY: number): number {
    return PAGE_H - topY;
  }

  private push(cmd: string) {
    this.current += cmd + '\n';
  }

  get pageCount(): number {
    return this.pages.length + (this.current ? 1 : 0);
  }

  private fillRect(x: number, y: number, w: number, h: number, color: RGB) {
    this.push(`q ${rgbStr(color)} rg ${x.toFixed(2)} ${this.toPdfY(y + h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
  }

  private strokeRect(x: number, y: number, w: number, h: number, color: RGB, lineWidth = 0.6) {
    this.push(`q ${rgbStr(color)} RG ${lineWidth.toFixed(2)} w ${x.toFixed(2)} ${this.toPdfY(y + h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S Q`);
  }

  private drawLine(x1: number, y1: number, x2: number, y2: number, color: RGB, lineWidth = 0.5) {
    this.push(`q ${rgbStr(color)} RG ${lineWidth.toFixed(2)} w ${x1.toFixed(2)} ${this.toPdfY(y1).toFixed(2)} m ${x2.toFixed(2)} ${this.toPdfY(y2).toFixed(2)} l S Q`);
  }

  private drawText(text: string, x: number, baselineY: number, size: number, bold = false, color: RGB = COL.text, align: 'left' | 'right' | 'center' = 'left', maxW?: number) {
    let drawX = x;
    if (maxW && (align === 'right' || align === 'center')) {
      const tw = measureText(text, size, bold);
      if (align === 'right') drawX = x + maxW - tw;
      else drawX = x + Math.max(0, (maxW - tw) / 2);
    }
    const font = bold ? '/F2' : '/F1';
    this.push(`BT ${font} ${size.toFixed(2)} Tf ${rgbStr(color)} rg ${drawX.toFixed(2)} ${this.toPdfY(baselineY).toFixed(2)} Td ${pdfLiteral(text)} Tj ET`);
  }

  private drawImage(img: PdfJpegImage, x: number, y: number, w: number, h: number) {
    const name = `Im${++this.imgCounter}`;
    this.images.push({ name, img });
    this.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${this.toPdfY(y + h).toFixed(2)} cm /${name} Do Q`);
  }

  private startPage(first: boolean) {
    if (!first) {
      this.pages.push(this.current);
      this.current = '';
    }
    if (first) {
      this.fillRect(MARGIN_X, MARGIN_TOP, CONTENT_W, 66, COL.darkHeader);
      this.fillRect(MARGIN_X, MARGIN_TOP, 5, 66, COL.accent);
      this.drawText('CLASSIC GARAGE', MARGIN_X + 16, MARGIN_TOP + 21, 9, true, [0.42, 0.80, 0.96]);
      this.drawText(this.doc.title, MARGIN_X + 16, MARGIN_TOP + 40, 17, true, COL.white);
      const subParts = [this.doc.vehicleLabel, this.doc.periodLabel];
      if (this.doc.subtitle) subParts.unshift(this.doc.subtitle);
      const subLine = subParts.join('  ·  ');
      const wrappedSub = wrapText(subLine, CONTENT_W - 140, 8.5, false)[0] ?? '';
      this.drawText(wrappedSub, MARGIN_X + 16, MARGIN_TOP + 55, 8.5, false, [0.78, 0.84, 0.91]);
      this.drawText(`Gerado em ${formatDate(this.doc.generatedDate)}`, MARGIN_X + 16, MARGIN_TOP + 21, 8, false, [0.78, 0.84, 0.91], 'right', CONTENT_W - 30);
      this.y = MARGIN_TOP + 82;
    } else {
      this.drawText('CLASSIC GARAGE', MARGIN_X, MARGIN_TOP + 10, 7.5, true, COL.accent);
      this.drawText(this.doc.title, MARGIN_X + 78, MARGIN_TOP + 10, 7.5, false, COL.muted);
      this.drawText(this.doc.vehicleLabel, MARGIN_X, MARGIN_TOP + 10, 7.5, false, COL.subtle, 'right', CONTENT_W);
      this.drawLine(MARGIN_X, MARGIN_TOP + 16, MARGIN_X + CONTENT_W, MARGIN_TOP + 16, COL.border, 0.6);
      this.y = MARGIN_TOP + 28;
    }
  }

  private ensureSpace(needed: number) {
    if (this.y + needed > BOTTOM_LIMIT) {
      this.startPage(false);
    }
  }

  private renderSectionHeading(title: string, minBodyHeight: number) {
    this.ensureSpace(24 + minBodyHeight);
    this.fillRect(MARGIN_X, this.y, 3, 14, COL.accent);
    this.drawText(title, MARGIN_X + 9, this.y + 11, 11.5, true, COL.text);
    this.drawLine(MARGIN_X, this.y + 18, MARGIN_X + CONTENT_W, this.y + 18, COL.border, 0.5);
    this.y += 24;
  }

  private renderSmallNote(text: string) {
    if (!text.trim()) return;
    const lines = wrapText(text, CONTENT_W, 7.5, false);
    const h = lines.length * 10 + 4;
    this.ensureSpace(h);
    let cy = this.y + 7;
    for (const line of lines) {
      this.drawText(line, MARGIN_X, cy, 7.5, false, COL.muted);
      cy += 10;
    }
    this.y = cy + 2;
  }

  renderWarnings(warnings: string[]) {
    for (const w of warnings) {
      const lines = wrapText(`Atenção: ${w}`, CONTENT_W - 18, 8, false);
      const boxH = lines.length * 10.5 + 10;
      this.ensureSpace(boxH + 6);
      this.fillRect(MARGIN_X, this.y, CONTENT_W, boxH, [0.996, 0.965, 0.90]);
      this.strokeRect(MARGIN_X, this.y, CONTENT_W, boxH, [0.92, 0.72, 0.34], 0.6);
      let cy = this.y + 13;
      for (const line of lines) {
        this.drawText(line, MARGIN_X + 9, cy, 8, false, COL.warning);
        cy += 10.5;
      }
      this.y += boxH + 8;
    }
  }

  async renderSection(
    section: ReportSection,
    loadPhoto?: (mediaId: string) => Promise<PdfJpegImage | null>,
  ) {
    if (section.kind === 'summary') {
      const cols = Math.min(3, Math.max(1, section.cards.length));
      const gap = 8;
      const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
      this.renderSectionHeading(section.title, 48);

      for (let i = 0; i < section.cards.length; i += cols) {
        const rowCards = section.cards.slice(i, i + cols);
        const cardH = rowCards.some((c) => c.hint) ? 50 : 40;
        this.ensureSpace(cardH + 8);
        for (let j = 0; j < rowCards.length; j++) {
          const card = rowCards[j];
          const cx = MARGIN_X + j * (cardW + gap);
          this.fillRect(cx, this.y, cardW, cardH, COL.surface);
          this.strokeRect(cx, this.y, cardW, cardH, COL.border, 0.55);
          const lbl = wrapText(card.label, cardW - 14, 7.2, false)[0] ?? '';
          this.drawText(lbl, cx + 8, this.y + 12, 7.2, false, COL.muted);
          const valLine = wrapText(card.value, cardW - 14, 12.5, true)[0] ?? '';
          this.drawText(valLine, cx + 8, this.y + 29, 12.5, true, toneColor(card.tone));
          if (card.hint) {
            const hintLine = wrapText(card.hint, cardW - 14, 6.8, false)[0] ?? '';
            this.drawText(hintLine, cx + 8, this.y + 42, 6.8, false, COL.subtle);
          }
        }
        this.y += cardH + 8;
      }
      if (section.note) this.renderSmallNote(section.note);
      this.y += 8;
      return;
    }

    if (section.kind === 'kv') {
      this.renderSectionHeading(section.title, 20);
      const labelW = 165;
      const valW = CONTENT_W - labelW - 16;
      for (let i = 0; i < section.rows.length; i++) {
        const [k, v] = section.rows[i];
        const vLines = wrapText(v || '—', valW, 8.5, false);
        const rowH = Math.max(17, vLines.length * 11 + 6);
        this.ensureSpace(rowH);
        if (i % 2 === 1) this.fillRect(MARGIN_X, this.y, CONTENT_W, rowH, COL.zebra);
        this.drawLine(MARGIN_X, this.y + rowH, MARGIN_X + CONTENT_W, this.y + rowH, COL.border, 0.35);
        this.drawText(wrapText(k, labelW - 8, 8.3, true)[0] ?? k, MARGIN_X + 6, this.y + 12, 8.3, true, COL.muted);
        let vy = this.y + 12;
        for (const vl of vLines) {
          this.drawText(vl, MARGIN_X + labelW + 8, vy, 8.5, false, COL.text);
          vy += 11;
        }
        this.y += rowH;
      }
      if (section.note) {
        this.y += 4;
        this.renderSmallNote(section.note);
      }
      this.y += 10;
      return;
    }

    if (section.kind === 'note') {
      const lines = wrapText(section.text, CONTENT_W - 20, 8.6, false);
      this.renderSectionHeading(section.title, Math.min(60, lines.length * 12 + 12));
      this.fillRect(MARGIN_X, this.y, CONTENT_W, Math.min(lines.length * 12 + 14, BOTTOM_LIMIT - this.y), COL.accentSoft);
      let ny = this.y + 13;
      for (const line of lines) {
        if (ny + 12 > BOTTOM_LIMIT) {
          this.startPage(false);
          ny = this.y + 10;
        }
        this.drawText(line, MARGIN_X + 10, ny, 8.6, false, COL.text);
        ny += 12;
      }
      this.y = ny + 10;
      return;
    }

    if (section.kind === 'table') {
      const totalWeight = section.columns.reduce((acc, c) => acc + c.weight, 0) || 1;
      const colWidths = section.columns.map((c) => (c.weight / totalWeight) * CONTENT_W);
      const colX: number[] = [];
      let accX = MARGIN_X;
      for (const w of colWidths) {
        colX.push(accX);
        accX += w;
      }

      const drawHeader = () => {
        const headerH = 20;
        this.fillRect(MARGIN_X, this.y, CONTENT_W, headerH, COL.darkHeader);
        for (let c = 0; c < section.columns.length; c++) {
          const col = section.columns[c];
          const text = wrapText(col.label, colWidths[c] - 10, 7.6, true)[0] ?? col.label;
          this.drawText(text, colX[c] + 5, this.y + 13, 7.6, true, COL.white, col.align ?? 'left', colWidths[c] - 10);
        }
        this.y += headerH;
      };

      this.renderSectionHeading(section.title, 38);

      if (section.rows.length === 0) {
        this.fillRect(MARGIN_X, this.y, CONTENT_W, 28, COL.surface);
        this.strokeRect(MARGIN_X, this.y, CONTENT_W, 28, COL.border, 0.5);
        this.drawText(section.emptyText || 'Sem registros para exibir.', MARGIN_X + 10, this.y + 17, 8.5, false, COL.muted);
        this.y += 34;
        if (section.note) this.renderSmallNote(section.note);
        this.y += 8;
        return;
      }

      drawHeader();

      for (let r = 0; r < section.rows.length; r++) {
        if (r > 0 && r % 60 === 0) {
          // Mantém UI responsiva em relatórios muito grandes
          await new Promise<void>((res) => setTimeout(res, 0));
        }

        const row = section.rows[r];
        const cellLines: string[][] = [];
        let maxLines = 1;
        for (let c = 0; c < section.columns.length; c++) {
          const lines = wrapText(row[c] ?? '—', Math.max(20, colWidths[c] - 10), 7.7, false);
          cellLines.push(lines);
          if (lines.length > maxLines) maxLines = lines.length;
        }
        const rowH = Math.max(17, maxLines * 10 + 7);
        if (this.y + rowH > BOTTOM_LIMIT) {
          this.startPage(false);
          drawHeader();
        }
        if (r % 2 === 1) this.fillRect(MARGIN_X, this.y, CONTENT_W, rowH, COL.zebra);
        this.drawLine(MARGIN_X, this.y + rowH, MARGIN_X + CONTENT_W, this.y + rowH, COL.border, 0.35);

        for (let c = 0; c < section.columns.length; c++) {
          const col = section.columns[c];
          let cy = this.y + 11.5;
          for (const line of cellLines[c]) {
            this.drawText(line, colX[c] + 5, cy, 7.7, false, COL.text, col.align ?? 'left', colWidths[c] - 10);
            cy += 10;
          }
        }
        this.y += rowH;
      }

      if (section.note) {
        this.y += 4;
        this.renderSmallNote(section.note);
      }
      this.y += 10;
      return;
    }

    if (section.kind === 'photos') {
      this.renderSectionHeading(section.title, 40);
      if (section.photos.length === 0) {
        this.fillRect(MARGIN_X, this.y, CONTENT_W, 28, COL.surface);
        this.strokeRect(MARGIN_X, this.y, CONTENT_W, 28, COL.border, 0.5);
        this.drawText(section.note || 'Nenhuma foto selecionada.', MARGIN_X + 10, this.y + 17, 8.3, false, COL.muted);
        this.y += 38;
        return;
      }

      const gap = 12;
      const cellW = (CONTENT_W - gap) / 2;
      const imgBoxH = 150;

      for (let i = 0; i < section.photos.length; i += 2) {
        const pair = section.photos.slice(i, i + 2);
        const cardH = imgBoxH + 48;
        this.ensureSpace(cardH + 10);

        for (let j = 0; j < pair.length; j++) {
          const photo: ReportPhotoEntry = pair[j];
          const px = MARGIN_X + j * (cellW + gap);
          this.fillRect(px, this.y, cellW, cardH, COL.surface);
          this.strokeRect(px, this.y, cellW, cardH, COL.border, 0.55);

          const imgData = loadPhoto ? await loadPhoto(photo.mediaId) : null;
          if (imgData) {
            const scale = Math.min((cellW - 10) / imgData.width, (imgBoxH - 8) / imgData.height);
            const dw = imgData.width * scale;
            const dh = imgData.height * scale;
            const dx = px + (cellW - dw) / 2;
            const dy = this.y + 6 + (imgBoxH - 8 - dh) / 2;
            this.drawImage(imgData, dx, dy, dw, dh);
          } else {
            this.fillRect(px + 6, this.y + 6, cellW - 12, imgBoxH - 12, [0.91, 0.93, 0.95]);
            this.drawText('Imagem indisponível', px + 10, this.y + imgBoxH / 2, 8.2, false, COL.muted, 'center', cellW - 20);
          }

          const titleLine = wrapText(photo.title, cellW - 14, 8.2, true)[0] ?? '';
          this.drawText(titleLine, px + 7, this.y + imgBoxH + 13, 8.2, true, COL.text);
          const metaLine = wrapText(photo.meta, cellW - 14, 7.2, false)[0] ?? '';
          this.drawText(metaLine, px + 7, this.y + imgBoxH + 24, 7.2, false, COL.muted);
          if (photo.notes) {
            const noteLine = wrapText(photo.notes, cellW - 14, 7.0, false)[0] ?? '';
            this.drawText(noteLine, px + 7, this.y + imgBoxH + 35, 7.0, false, COL.subtle);
          }
        }
        this.y += cardH + 10;
        await new Promise<void>((res) => setTimeout(res, 0));
      }
      if (section.note) this.renderSmallNote(section.note);
      this.y += 8;
    }
  }

  finalize(): { bytes: Uint8Array; pageCount: number } {
    this.pages.push(this.current);
    this.current = '';

    const total = this.pages.length;
    const footerLineY = PAGE_H - 28;
    const footerTextY = PAGE_H - 18;

    // Adiciona rodapé "Página X de Y" em todas as páginas
    for (let i = 0; i < total; i++) {
      let s = this.pages[i];
      s += `q ${rgbStr(COL.border)} RG 0.50 w ${MARGIN_X.toFixed(2)} ${(PAGE_H - footerLineY).toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${(PAGE_H - footerLineY).toFixed(2)} l S Q\n`;
      s += `BT /F1 7.40 Tf ${rgbStr(COL.subtle)} rg ${MARGIN_X.toFixed(2)} ${(PAGE_H - footerTextY).toFixed(2)} Td ${pdfLiteral(`Classic Garage  ·  ${this.doc.vehicleLabel}  ·  Dados locais do dispositivo`)} Tj ET\n`;
      const pageLabel = `Página ${i + 1} de ${total}`;
      const tw = measureText(pageLabel, 7.4, false);
      s += `BT /F1 7.40 Tf ${rgbStr(COL.muted)} rg ${(PAGE_W - MARGIN_X - tw).toFixed(2)} ${(PAGE_H - footerTextY).toFixed(2)} Td ${pdfLiteral(pageLabel)} Tj ET\n`;
      this.pages[i] = s;
    }

    // Monta objetos PDF
    const enc = new TextEncoder();
    const chunks: Uint8Array[] = [];
    const offsets: number[] = [0]; // obj 0 dummy
    let cursor = 0;

    const pushBytes = (arr: Uint8Array) => {
      chunks.push(arr);
      cursor += arr.length;
    };
    const pushStr = (str: string) => pushBytes(enc.encode(str));
    const startObj = (num: number) => {
      offsets[num] = cursor;
      pushStr(`${num} 0 obj\n`);
    };

    pushStr('%PDF-1.4\n%\xff\xff\xff\xff\n');

    // 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold
    let nextObj = 5;
    const pageObjNums: number[] = [];
    for (let i = 0; i < total; i++) {
      pageObjNums.push(nextObj++);
      nextObj++; // content stream logo após
    }

    const imageObjMap: Record<string, number> = {};
    for (const im of this.images) {
      im.objNum = nextObj++;
      imageObjMap[im.name] = im.objNum;
    }

    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    startObj(2);
    pushStr(`<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${total} >>\nendobj\n`);

    startObj(3);
    pushStr('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');

    startObj(4);
    pushStr('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n');

    const xObjDict =
      this.images.length > 0
        ? ` /XObject << ${this.images.map((im) => `/${im.name} ${im.objNum} 0 R`).join(' ')} >>`
        : '';

    for (let i = 0; i < total; i++) {
      const pNum = pageObjNums[i];
      const cNum = pNum + 1;
      const streamBytes = enc.encode(this.pages[i]);

      startObj(pNum);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xObjDict} >> /Contents ${cNum} 0 R >>\nendobj\n`,
      );

      startObj(cNum);
      pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushStr('\nendstream\nendobj\n');
    }

    for (const im of this.images) {
      startObj(im.objNum!);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${im.img.width} /Height ${im.img.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.img.bytes.length} >>\nstream\n`,
      );
      pushBytes(im.img.bytes);
      pushStr('\nendstream\nendobj\n');
    }

    const xrefOffset = cursor;
    const objCount = nextObj;
    pushStr(`xref\n0 ${objCount}\n`);
    pushStr('0000000000 65535 f \n');
    for (let i = 1; i < objCount; i++) {
      const off = String(offsets[i] ?? 0).padStart(10, '0');
      pushStr(`${off} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const totalLen = chunks.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }

    return { bytes: out, pageCount: total };
  }
}

/* ------------------------------------------------------------------ */
/* API pública                                                         */
/* ------------------------------------------------------------------ */

export interface GeneratePdfOptions {
  /** Carrega a imagem JPEG redimensionada para um `mediaId` (somente quando há fotos selecionadas). */
  loadPhoto?: (mediaId: string) => Promise<PdfJpegImage | null>;
}

/**
 * Gera o PDF em memória a partir de um `ReportDocument`.
 * Não envia dados pela rede e não grava o PDF no IndexedDB.
 */
export async function generateReportPdf(
  doc: ReportDocument,
  opts: GeneratePdfOptions = {},
): Promise<{ blob: Blob; bytes: Uint8Array; pageCount: number }> {
  const writer = new PdfWriter(doc);

  if (doc.warnings.length > 0) {
    writer.renderWarnings(doc.warnings);
  }

  for (const section of doc.sections) {
    await writer.renderSection(section, opts.loadPhoto);
  }

  const { bytes, pageCount } = writer.finalize();
  // Usa uma cópia ArrayBuffer para compatibilidade estrita com TypeScript 7 / BlobPart
  const copy = bytes.slice();
  const blob = new Blob([copy.buffer], { type: 'application/pdf' });
  return { blob, bytes, pageCount };
}

/**
 * Converte um Blob de imagem local (JPEG/PNG/WEBP etc.) em JPEG dimensionado para PDF.
 * Reutiliza `resizeImage` do serviço de mídia existente quando rodando no navegador.
 */
export async function blobToPdfJpeg(blob: Blob, maxSide = 960, quality = 0.8): Promise<PdfJpegImage | null> {
  try {
    // Se já for JPEG com tamanho modesto, tenta usar direto sem reprocessar
    if (blob.type === 'image/jpeg' && blob.size <= 350 * 1024) {
      const buf = new Uint8Array(await blob.arrayBuffer());
      const dims = parseJpegSize(buf);
      if (dims) return { bytes: buf, width: dims.width, height: dims.height };
    }
    if (typeof document === 'undefined') return null;
    const { resizeImage } = await import('./media');
    const resized = await resizeImage(blob, maxSide, quality);
    const bytes = new Uint8Array(await resized.blob.arrayBuffer());
    const dims = parseJpegSize(bytes) ?? { width: resized.width, height: resized.height };
    return { bytes, width: dims.width, height: dims.height };
  } catch {
    return null;
  }
}
