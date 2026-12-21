/**
 * Leitor e gravador ZIP em TypeScript puro (sem dependências externas).
 * - Gravação: método STORE (0), ideal para mídias já comprimidas (JPG, PNG, MP4, WebM),
 *   sem conversão para Base64 e com verificação CRC-32.
 * - Leitura: suporta STORE (0) e DEFLATE (8 via DecompressionStream('deflate-raw')).
 */

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

const FLAG_UTF8 = 0x0800;
const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const MAX_UINT32 = 0xffffffff;
const MAX_ENTRIES = 65535;

export interface ZipWriteEntry {
  name: string;
  data: Uint8Array | Blob;
}

function dosDateTime(date = new Date()): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, dosDate };
}

/**
 * Monta um arquivo ZIP (STORE, método 0) preservando os bytes originais das mídias.
 * Retorna um Blob `application/zip`.
 */
export async function createZipBlob(
  entries: ZipWriteEntry[],
  onProgress?: (current: number, total: number, name: string) => void,
): Promise<Blob> {
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`Limite do formato ZIP excedido (${MAX_ENTRIES} arquivos).`);
  }

  const parts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const { time, dosDate } = dosDateTime();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    onProgress?.(i + 1, entries.length, entry.name);

    const nameBytes = enc.encode(entry.name);
    const bytes = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(await entry.data.arrayBuffer());
    const size = bytes.byteLength;
    const crc = crc32(bytes);

    if (offset + 30 + nameBytes.length + size > MAX_UINT32) {
      throw new Error('O backup ultrapassa o limite de 4 GB do formato ZIP padrão. Remova vídeos muito grandes antes de exportar.');
    }

    // Local file header (30 bytes + nome)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, FLAG_UTF8, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, time, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central directory header (46 bytes + nome)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, FLAG_UTF8, true);
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, time, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // local header offset
    ch.set(nameBytes, 46);

    parts.push(lh);
    // Usa Blob/cópia segura para evitar problemas de SharedArrayBuffer no TS 7
    parts.push(entry.data instanceof Blob ? entry.data : new Uint8Array(bytes));
    centralParts.push(ch);

    offset += lh.byteLength + size;
  }

  let centralSize = 0;
  for (const c of centralParts) {
    parts.push(c as unknown as BlobPart);
    centralSize += c.byteLength;
  }

  if (offset + centralSize + 22 > MAX_UINT32) {
    throw new Error('O backup ultrapassa o limite de 4 GB do formato ZIP padrão.');
  }

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  parts.push(eocd);

  return new Blob(parts, { type: 'application/zip' });
}

export interface ZipReadEntry {
  name: string;
  size: number;
  compressedSize: number;
  method: number;
  crc: number;
  readBytes: () => Promise<Uint8Array>;
}

export interface ZipArchive {
  entries: Map<string, ZipReadEntry>;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Este navegador não suporta descompressão DEFLATE em arquivos ZIP. Use um backup gerado pelo Classic Garage.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(new Uint8Array(compressed));
  writer.close();
  const res = new Response(ds.readable);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Abre um arquivo ZIP a partir de um Blob/File, lê o diretório central
 * e expõe leitura sob demanda com validação de integridade CRC-32.
 */
export async function readZipBlob(blob: Blob): Promise<ZipArchive> {
  if (blob.size < 22) {
    throw new Error('O arquivo selecionado não é um backup ZIP válido (arquivo muito pequeno).');
  }

  const tailLen = Math.min(blob.size, 65557);
  const tailBuf = new Uint8Array(await blob.slice(blob.size - tailLen, blob.size).arrayBuffer());
  const tailView = new DataView(tailBuf.buffer, tailBuf.byteOffset, tailBuf.byteLength);

  let eocdOffset = -1;
  for (let i = tailBuf.length - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === SIG_EOCD) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('O arquivo selecionado não é um arquivo ZIP válido (diretório central não encontrado).');
  }

  const entryCount = tailView.getUint16(eocdOffset + 10, true);
  const cdSize = tailView.getUint32(eocdOffset + 12, true);
  const cdOffset = tailView.getUint32(eocdOffset + 16, true);

  if (cdOffset === MAX_UINT32 || cdSize === MAX_UINT32) {
    throw new Error('Arquivos ZIP64 ainda não são suportados.');
  }
  if (cdOffset + cdSize > blob.size) {
    throw new Error('Arquivo ZIP corrompido (diretório central fora dos limites).');
  }

  const cdBuf = new Uint8Array(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const cdView = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);

  const entries = new Map<string, ZipReadEntry>();
  let pos = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdBuf.length || cdView.getUint32(pos, true) !== SIG_CENTRAL) {
      throw new Error('Arquivo ZIP corrompido (cabeçalho do diretório central inválido).');
    }
    const method = cdView.getUint16(pos + 10, true);
    const crc = cdView.getUint32(pos + 16, true);
    const compressedSize = cdView.getUint32(pos + 20, true);
    const size = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    const localHeaderOffset = cdView.getUint32(pos + 42, true);

    const name = dec.decode(cdBuf.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Bloqueia caminhos inseguros (zip slip)
    if (name.startsWith('/') || name.includes('..') || name.includes('\\')) {
      throw new Error(`Caminho inválido dentro do arquivo ZIP: "${name}".`);
    }

    entries.set(name, {
      name,
      size,
      compressedSize,
      method,
      crc,
      readBytes: async () => {
        if (localHeaderOffset + 30 > blob.size) {
          throw new Error(`Entrada corrompida no ZIP: "${name}".`);
        }
        const lhBuf = new Uint8Array(await blob.slice(localHeaderOffset, localHeaderOffset + 30).arrayBuffer());
        const lhView = new DataView(lhBuf.buffer, lhBuf.byteOffset, lhBuf.byteLength);
        if (lhView.getUint32(0, true) !== SIG_LOCAL) {
          throw new Error(`Cabeçalho local inválido no ZIP: "${name}".`);
        }
        const lNameLen = lhView.getUint16(26, true);
        const lExtraLen = lhView.getUint16(28, true);
        const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > blob.size) {
          throw new Error(`Dados truncados no ZIP: "${name}".`);
        }
        const raw = new Uint8Array(await blob.slice(dataStart, dataEnd).arrayBuffer());
        let out: Uint8Array;
        if (method === 0) out = raw;
        else if (method === 8) out = await inflateRaw(raw);
        else throw new Error(`Método de compressão não suportado (${method}) para "${name}".`);

        const actualCrc = crc32(out);
        if (actualCrc !== crc) {
          throw new Error(`Falha de integridade (CRC-32) no arquivo "${name}". O backup pode estar corrompido.`);
        }
        if (out.byteLength !== size) {
          throw new Error(`Tamanho divergente no arquivo "${name}". O backup pode estar corrompido.`);
        }
        return out;
      },
    });
  }

  return { entries };
}
