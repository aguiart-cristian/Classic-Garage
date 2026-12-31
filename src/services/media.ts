/**
 * Serviço de mídia: grava fotos e vídeos no IndexedDB (como Blob),
 * gera miniaturas, valida tamanhos e extrai quadros de vídeos para a IA.
 */
import { atomic, getAll, getAllByIndex, getByVehicle, getOne, putOne, txUpdateRecords } from '../db/idb';
import { getSettings, logActivity } from '../db/repo';
import { formatBytes, nowISO, todayISO, uid } from '../lib/utils';
import type { AIAnalysis, ChatThread, ID, MediaBlob, MediaComparison, MediaKind, MediaPhase, MediaRecord, MediaTag, RefKey, Vehicle } from '../types';

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif', 'image/bmp'];
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-matroska', 'video/ogg'];

export function kindOf(file: { type: string; name: string }): MediaKind {
  const t = (file.type || '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  const n = file.name.toLowerCase();
  if (/\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/.test(n)) return 'image';
  if (/\.(mp4|webm|mov|3gp|mkv|ogv|m4v)$/.test(n)) return 'video';
  return 'file';
}

export interface AddMediaOptions {
  vehicleId: ID;
  refs?: RefKey[];
  phase?: MediaPhase;
  tags?: MediaTag[];
  categoryId?: ID | '';
  description?: string;
  takenAt?: string;
  /** Permite PDFs/arquivos (ex.: notas fiscais). */
  allowFiles?: boolean;
}

export interface AddMediaResult {
  added: MediaRecord[];
  errors: string[];
}

/* ------------------------------------------------------------------ */
/* Processamento de imagens                                            */
/* ------------------------------------------------------------------ */

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível ler a imagem (formato não suportado por este navegador).'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/jpeg', quality = 0.85): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar imagem.'))), type, quality);
  });
}

/**
 * Encodes a canvas trying WebP first and falling back to JPEG whenever the browser
 * does not support WebP encoding (e.g., Safari silently falls back to PNG).
 */
async function encodeCanvasWithFallback(
  canvas: HTMLCanvasElement,
  preferredMime: 'image/webp' | 'image/jpeg' = 'image/webp',
  quality = 0.84,
): Promise<{ blob: Blob; mime: string }> {
  if (preferredMime === 'image/webp') {
    try {
      const webpBlob = await canvasToBlob(canvas, 'image/webp', quality);
      if (webpBlob.type === 'image/webp') {
        return { blob: webpBlob, mime: 'image/webp' };
      }
    } catch {
      /* fallback to JPEG below */
    }
  }
  const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
  return { blob: jpegBlob, mime: jpegBlob.type || 'image/jpeg' };
}

function drawScaled(source: CanvasImageSource, sw: number, sh: number, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}

export interface ProcessedImageResult {
  primaryBlob: Blob;
  primaryMime: string;
  thumbBlob: Blob;
  thumbMime: string;
  width: number;
  height: number;
  compressed: boolean;
}

/**
 * Shared client-side Canvas image processor:
 * - Resizes and compresses the primary image (default max 1600px longest edge) using WebP with automatic JPEG fallback.
 * - Generates a lightweight thumbnail (default max 380px longest edge).
 */
export async function processImageForUpload(
  blob: Blob,
  opts?: {
    maxSide?: number;
    thumbMaxSide?: number;
    quality?: number;
    thumbQuality?: number;
  },
): Promise<ProcessedImageResult> {
  const maxSide = opts?.maxSide ?? 1600;
  const thumbMaxSide = opts?.thumbMaxSide ?? 380;
  const quality = opts?.quality ?? 0.84;
  const thumbQuality = opts?.thumbQuality ?? 0.74;

  const img = await loadImage(blob);
  const naturalW = img.naturalWidth || 1;
  const naturalH = img.naturalHeight || 1;

  const primaryCanvas = drawScaled(img, naturalW, naturalH, maxSide);
  const primary = await encodeCanvasWithFallback(primaryCanvas, 'image/webp', quality);

  const thumbCanvas = drawScaled(img, naturalW, naturalH, thumbMaxSide);
  const thumb = await encodeCanvasWithFallback(thumbCanvas, 'image/webp', thumbQuality);

  return {
    primaryBlob: primary.blob,
    primaryMime: primary.mime,
    thumbBlob: thumb.blob,
    thumbMime: thumb.mime,
    width: primaryCanvas.width,
    height: primaryCanvas.height,
    compressed: true,
  };
}

/**
 * Resizes and compresses an image specifically before sending to the AI document reader.
 * Uses WebP with automatic JPEG fallback and returns clean base64 (without `data:` prefix).
 */
export async function compressImageForAI(
  file: Blob,
  maxSide = 1400,
  quality = 0.8,
): Promise<{ mimeType: string; base64: string; bytes: number }> {
  const img = await loadImage(file);
  const canvas = drawScaled(img, img.naturalWidth || 1, img.naturalHeight || 1, maxSide);
  const encoded = await encodeCanvasWithFallback(canvas, 'image/webp', quality);
  const base64 = await blobToBase64(encoded.blob);
  return {
    mimeType: encoded.mime,
    base64,
    bytes: encoded.blob.size,
  };
}

export interface VisualScanCompressedResult {
  blob: Blob;
  mime: 'image/webp' | 'image/jpeg';
}

/**
 * Safari/iPadOS-safe adaptive image compression loop.
 * - Verifies the ACTUAL `blob.type` returned by the encoder: if requesting `image/webp`
 *   silently falls back to `image/png` (Safari), disables WebP immediately and encodes `image/jpeg`.
 * - If valid WebP still exceeds `maxBytes`, also checks `image/jpeg` and keeps the smaller output.
 * - Progressively reduces dimension and quality until `<= maxBytes`.
 */
export async function compressCanvasToBudget(
  encode: (side: number, mime: 'image/webp' | 'image/jpeg', quality: number) => Promise<Blob>,
  maxBytes = 400 * 1024,
): Promise<VisualScanCompressedResult> {
  const sideSteps = [1024, 900, 780, 640, 512, 420];
  const qualitySteps = [0.8, 0.68, 0.56, 0.44, 0.34];

  let webpSupported = true;
  let bestEncoded: VisualScanCompressedResult | null = null;

  const trackBest = (candidate: VisualScanCompressedResult) => {
    if (!bestEncoded || candidate.blob.size < bestEncoded.blob.size) {
      bestEncoded = candidate;
    }
  };

  for (const side of sideSteps) {
    for (const q of qualitySteps) {
      if (webpSupported) {
        try {
          const webpBlob = await encode(side, 'image/webp', q);
          const actualMime = (webpBlob.type || '').toLowerCase();
          if (actualMime === 'image/webp' && webpBlob.size > 0) {
            const webpCandidate: VisualScanCompressedResult = { blob: webpBlob, mime: 'image/webp' };
            trackBest(webpCandidate);
            if (webpBlob.size <= maxBytes) {
              return webpCandidate;
            }
          } else {
            // Browser silently fell back (e.g., Safari -> image/png): skip WebP for all remaining steps
            webpSupported = false;
          }
        } catch {
          webpSupported = false;
        }
      }

      const jpegBlob = await encode(side, 'image/jpeg', q);
      const jpegCandidate: VisualScanCompressedResult = { blob: jpegBlob, mime: 'image/jpeg' };
      trackBest(jpegCandidate);
      if (jpegBlob.size <= maxBytes) {
        return jpegCandidate;
      }
    }
  }

  return bestEncoded!;
}

/**
 * Compresses an image strictly for the Visual Scanner (`/api/visual-scan`):
 * longest edge <= 1024px and binary size guaranteed <= 400 KB (409,600 bytes)
 * via adaptive quality/dimension reduction (WebP with explicit JPEG fallback for Safari).
 */
export async function compressImageForVisualScan(
  file: Blob,
  maxBytes = 400 * 1024,
): Promise<{ blob: Blob; mimeType: string; base64: string; bytes: number; originalBytes: number }> {
  const img = await loadImage(file);
  const natW = img.naturalWidth || 1;
  const natH = img.naturalHeight || 1;
  const originalBytes = file.size;

  const canvasBySide = new Map<number, HTMLCanvasElement>();
  const getCanvas = (side: number) => {
    let canvas = canvasBySide.get(side);
    if (!canvas) {
      canvas = drawScaled(img, natW, natH, side);
      canvasBySide.set(side, canvas);
    }
    return canvas;
  };

  const finalOut = await compressCanvasToBudget(
    (side, mime, quality) => canvasToBlob(getCanvas(side), mime, quality),
    maxBytes,
  );
  const base64 = await blobToBase64(finalOut.blob);
  return {
    blob: finalOut.blob,
    mimeType: finalOut.mime,
    base64,
    bytes: finalOut.blob.size,
    originalBytes,
  };
}

/** Redimensiona uma imagem mantendo a proporção. */
export async function resizeImage(blob: Blob, maxSide: number, quality = 0.85): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await loadImage(blob);
  const canvas = drawScaled(img, img.naturalWidth, img.naturalHeight, maxSide);
  const out = await encodeCanvasWithFallback(canvas, 'image/webp', quality);
  return { blob: out.blob, width: canvas.width, height: canvas.height };
}

/* ------------------------------------------------------------------ */
/* Vídeos                                                              */
/* ------------------------------------------------------------------ */

function loadVideo(blob: Blob): Promise<{ video: HTMLVideoElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    const timer = setTimeout(() => {
      URL.revokeObjectURL(url);
      reject(new Error('Tempo esgotado ao ler o vídeo.'));
    }, 20000);
    video.onloadeddata = () => {
      clearTimeout(timer);
      resolve({ video, url });
    };
    video.onerror = () => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      reject(new Error('Este navegador não consegue ler o formato deste vídeo.'));
    };
    video.src = url;
  });
}

function seek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = time;
    setTimeout(done, 4000);
  });
}

async function videoInfo(blob: Blob): Promise<{ thumb: Blob | null; width: number | null; height: number | null; duration: number | null }> {
  try {
    const { video, url } = await loadVideo(blob);
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    await seek(video, Math.min(1, (duration || 0) / 3));
    const canvas = drawScaled(video, video.videoWidth || 640, video.videoHeight || 360, 480);
    const thumb = await canvasToBlob(canvas, 'image/jpeg', 0.75).catch(() => null);
    const info = { thumb, width: video.videoWidth || null, height: video.videoHeight || null, duration };
    URL.revokeObjectURL(url);
    return info;
  } catch {
    return { thumb: null, width: null, height: null, duration: null };
  }
}

export interface ExtractedFrame {
  blob: Blob;
  time: number;
}

/**
 * Extrai quadros representativos (distribuídos ao longo do vídeo) para análise visual.
 * Importante: somente imagens são extraídas — o áudio NÃO é analisado.
 */
export async function extractVideoFrames(mediaId: ID, count: number, maxSide = 1280): Promise<ExtractedFrame[]> {
  const blob = await getMediaBlob(mediaId);
  if (!blob) throw new Error('Vídeo não encontrado.');
  const { video, url } = await loadVideo(blob);
  try {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const n = Math.max(1, Math.min(count, 20));
    const times = duration ? Array.from({ length: n }, (_, i) => (duration * (i + 0.5)) / n) : [0];
    const frames: ExtractedFrame[] = [];
    for (const t of times) {
      await seek(video, t);
      const canvas = drawScaled(video, video.videoWidth || 640, video.videoHeight || 360, maxSide);
      frames.push({ blob: await canvasToBlob(canvas, 'image/jpeg', 0.82), time: t });
    }
    return frames;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ------------------------------------------------------------------ */
/* Gravação                                                            */
/* ------------------------------------------------------------------ */

export async function addMediaFiles(files: File[] | FileList, opts: AddMediaOptions): Promise<AddMediaResult> {
  const settings = await getSettings();
  const list = Array.from(files);
  const added: MediaRecord[] = [];
  const errors: string[] = [];

  for (const file of list) {
    const kind = kindOf(file);
    try {
      if (kind === 'file' && !opts.allowFiles) {
        errors.push(`"${file.name}": formato não suportado. Envie fotos (JPG, PNG, WEBP, HEIC) ou vídeos (MP4, WEBM, MOV).`);
        continue;
      }
      const limitMB = kind === 'video' ? settings.maxVideoMB : kind === 'image' ? settings.maxImageMB : 30;
      if (file.size > limitMB * 1024 * 1024) {
        errors.push(`"${file.name}" tem ${formatBytes(file.size)} — o limite para ${kind === 'video' ? 'vídeos' : 'arquivos'} é ${limitMB} MB (ajustável em Configurações).`);
        continue;
      }
      const space = await storageEstimate();
      if (space.quota && space.usage + file.size > space.quota * 0.95) {
        errors.push(`"${file.name}": espaço de armazenamento insuficiente. Faça um backup e libere espaço.`);
        continue;
      }

      let blob: Blob = file;
      let width: number | null = null;
      let height: number | null = null;
      let duration: number | null = null;
      let thumb: Blob | null = null;
      let thumbMime: string | undefined;
      let compressed = false;
      let mime = file.type || 'application/octet-stream';

      if (kind === 'image') {
        try {
          if (mime !== 'image/gif') {
            const processed = await processImageForUpload(file, {
              maxSide: 1600,
              thumbMaxSide: 380,
              quality: 0.84,
              thumbQuality: 0.74,
            });
            width = processed.width;
            height = processed.height;
            thumb = processed.thumbBlob;
            thumbMime = processed.thumbMime;
            if (settings.optimizeImages !== false) {
              const resized = processed.primaryBlob.size < file.size || file.size > 250 * 1024;
              if (resized) {
                blob = processed.primaryBlob;
                mime = processed.primaryMime;
                compressed = processed.compressed;
              }
            }
          } else {
            const img = await loadImage(file);
            width = img.naturalWidth;
            height = img.naturalHeight;
            const thumbEncoded = await encodeCanvasWithFallback(
              drawScaled(img, img.naturalWidth, img.naturalHeight, 380),
              'image/webp',
              0.74,
            );
            thumb = thumbEncoded.blob;
            thumbMime = thumbEncoded.mime;
          }
        } catch {
          // Formato que o navegador não decodifica (ex.: HEIC em alguns aparelhos): guarda o original sem miniatura.
        }
      } else if (kind === 'video') {
        const info = await videoInfo(file);
        thumb = info.thumb;
        thumbMime = info.thumb ? info.thumb.type || 'image/jpeg' : undefined;
        width = info.width;
        height = info.height;
        duration = info.duration;
      }

      const now = nowISO();
      const lastMod = file.lastModified ? todayISO(new Date(file.lastModified)) : todayISO();
      const rec: MediaRecord = {
        id: uid(),
        vehicleId: opts.vehicleId,
        kind,
        mime,
        name: file.name || `${kind}-${Date.now()}`,
        size: blob.size,
        width,
        height,
        duration,
        description: opts.description || '',
        takenAt: opts.takenAt || lastMod,
        phase: opts.phase || 'geral',
        categoryId: opts.categoryId || '',
        refs: [...new Set(opts.refs || [])],
        hasThumb: !!thumb,
        ...(opts.tags && opts.tags.length > 0 ? { tags: [...new Set(opts.tags)] } : {}),
        ...(thumbMime ? { thumbnailMime: thumbMime } : {}),
        ...(compressed ? { compressed: true } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await atomic(['media', 'mediaBlobs', 'mediaThumbs'], (os) => {
        os('media').put(rec);
        os('mediaBlobs').put({ id: rec.id, blob } satisfies MediaBlob);
        if (thumb) os('mediaThumbs').put({ id: rec.id, blob: thumb } satisfies MediaBlob);
      });
      added.push(rec);
    } catch (err) {
      const name = (err as DOMException)?.name;
      errors.push(`"${file.name}": ${name === 'QuotaExceededError' ? 'sem espaço de armazenamento.' : (err as Error).message || 'falha ao salvar.'}`);
    }
  }
  if (added.length) {
    const photos = added.filter((m) => m.kind === 'image').length;
    const videos = added.filter((m) => m.kind === 'video').length;
    const parts = [photos && `${photos} foto(s)`, videos && `${videos} vídeo(s)`, added.length - photos - videos && `${added.length - photos - videos} arquivo(s)`].filter(Boolean);
    await logActivity(opts.vehicleId, `Mídia adicionada: ${parts.join(', ')}`, 'camera', '#/galeria');
  }
  return { added, errors };
}

/** Grava um Blob já pronto (ex.: quadro de vídeo) como mídia. */
export async function addMediaBlob(blob: Blob, name: string, opts: AddMediaOptions): Promise<MediaRecord> {
  const file = new File([blob], name, { type: blob.type || 'image/jpeg', lastModified: Date.now() });
  const r = await addMediaFiles([file], opts);
  if (!r.added[0]) throw new Error(r.errors[0] || 'Falha ao salvar.');
  return r.added[0];
}

export async function getMediaBlob(id: ID): Promise<Blob | null> {
  const r = await getOne<MediaBlob>('mediaBlobs', id);
  return r?.blob ?? null;
}

export async function getThumbBlob(id: ID): Promise<Blob | null> {
  const r = await getOne<MediaBlob>('mediaThumbs', id);
  return r?.blob ?? null;
}

/* Cache limitado de URLs de objeto (evita vazar memória em galerias grandes) */
const MAX_URL_CACHE = 150;
const urlCache = new Map<string, Promise<string | null>>();

function evictOldestUrlIfNeeded() {
  while (urlCache.size > MAX_URL_CACHE) {
    const oldestKey = urlCache.keys().next().value;
    if (!oldestKey) break;
    const p = urlCache.get(oldestKey);
    urlCache.delete(oldestKey);
    if (p) p.then((u) => u && URL.revokeObjectURL(u));
  }
}

export function mediaUrl(id: ID, variant: 'thumb' | 'full' = 'full'): Promise<string | null> {
  const key = `${variant}:${id}`;
  const existing = urlCache.get(key);
  if (existing) {
    // Move para o fim (LRU)
    urlCache.delete(key);
    urlCache.set(key, existing);
    return existing;
  }
  const p = (async () => {
    const blob = variant === 'thumb' ? (await getThumbBlob(id)) ?? (await getMediaBlob(id)) : await getMediaBlob(id);
    return blob ? URL.createObjectURL(blob) : null;
  })();
  urlCache.set(key, p);
  evictOldestUrlIfNeeded();
  return p;
}

export function revokeMediaUrl(id: ID) {
  for (const variant of ['thumb', 'full']) {
    const key = `${variant}:${id}`;
    const p = urlCache.get(key);
    if (p) p.then((u) => u && URL.revokeObjectURL(u));
    urlCache.delete(key);
  }
}

export function clearMediaUrlCache() {
  for (const p of urlCache.values()) {
    p.then((u) => u && URL.revokeObjectURL(u));
  }
  urlCache.clear();
}

export async function updateMedia(rec: MediaRecord): Promise<MediaRecord> {
  const next = { ...rec, updatedAt: nowISO() };
  await putOne('media', next);
  return next;
}

/** Exclui definitivamente a mídia (registro, arquivo, miniatura e referências) em uma única transação atômica. */
export async function deleteMedia(id: ID): Promise<void> {
  revokeMediaUrl(id);
  await atomic(['media', 'mediaBlobs', 'mediaThumbs', 'mediaComparisons', 'vehicles', 'analyses', 'chats'], (os) => {
    const req = os('media').get(id);
    req.onsuccess = () => {
      const rec = req.result as MediaRecord | undefined;
      const now = nowISO();
      os('media').delete(id);
      os('mediaBlobs').delete(id);
      os('mediaThumbs').delete(id);

      txUpdateRecords<Vehicle>(os('vehicles'), null, null, (v) =>
        v.mainPhotoId === id ? { ...v, mainPhotoId: null, updatedAt: now } : null,
      );

      if (rec) {
        txUpdateRecords<MediaComparison>(os('mediaComparisons'), 'vehicleId', rec.vehicleId, (cmp) =>
          cmp.beforeMediaId === id || cmp.afterMediaId === id ? 'DELETE' : null,
        );
        txUpdateRecords<AIAnalysis>(os('analyses'), 'vehicleId', rec.vehicleId, (a) =>
          a.mediaIds.includes(id) ? { ...a, mediaIds: a.mediaIds.filter((mId) => mId !== id), updatedAt: now } : null,
        );
        txUpdateRecords<ChatThread>(os('chats'), 'vehicleId', rec.vehicleId, (chat) => {
          let changed = false;
          const nextMsgs = chat.messages.map((msg) => {
            if (msg.mediaIds?.includes(id)) {
              changed = true;
              return { ...msg, mediaIds: msg.mediaIds.filter((mId) => mId !== id) };
            }
            return msg;
          });
          return changed ? { ...chat, messages: nextMsgs, updatedAt: now } : null;
        });
      }
    };
  });
}

export interface DetachMediaResult {
  deleted: boolean;
  remainingRefs: number;
}

/**
 * Remove um vínculo específico de uma mídia em transação atômica única.
 * Se a mídia NÃO possuir mais nenhum vínculo (refs, mainPhotoId, análises ou chats),
 * o registro, Blob e miniatura são removidos para evitar arquivos órfãos.
 * Caso ainda seja usada em outro registro, o arquivo é preservado intacto.
 */
export async function detachMediaFromRef(mediaId: ID, ref: RefKey): Promise<DetachMediaResult> {
  const result: DetachMediaResult = { deleted: false, remainingRefs: 0 };
  let shouldRevoke = false;

  await atomic(['media', 'mediaBlobs', 'mediaThumbs', 'mediaComparisons', 'vehicles', 'analyses', 'chats'], (os) => {
    const req = os('media').get(mediaId);
    req.onsuccess = () => {
      const rec = req.result as MediaRecord | undefined;
      if (!rec) return;

      const nextRefs = rec.refs.filter((r) => r !== ref);
      result.remainingRefs = nextRefs.length;

      if (nextRefs.length > 0) {
        os('media').put({ ...rec, refs: nextRefs, updatedAt: nowISO() });
        return;
      }

      // Verifica se ainda está referenciada em mainPhotoId, comparações, análises ou chats
      let stillReferenced = false;
      let pendingChecks = 4;

      const finalize = () => {
        pendingChecks -= 1;
        if (pendingChecks > 0) return;
        if (stillReferenced) {
          os('media').put({ ...rec, refs: nextRefs, updatedAt: nowISO() });
        } else {
          os('media').delete(mediaId);
          os('mediaBlobs').delete(mediaId);
          os('mediaThumbs').delete(mediaId);
          result.deleted = true;
          shouldRevoke = true;
        }
      };

      const vReq = os('vehicles').getAll();
      vReq.onsuccess = () => {
        if ((vReq.result as Vehicle[]).some((v) => v.mainPhotoId === mediaId)) stillReferenced = true;
        finalize();
      };

      const cmpReq = os('mediaComparisons').index('vehicleId').getAll(rec.vehicleId);
      cmpReq.onsuccess = () => {
        if ((cmpReq.result as MediaComparison[]).some((c) => c.beforeMediaId === mediaId || c.afterMediaId === mediaId)) {
          stillReferenced = true;
        }
        finalize();
      };

      const aReq = os('analyses').index('vehicleId').getAll(rec.vehicleId);
      aReq.onsuccess = () => {
        if ((aReq.result as AIAnalysis[]).some((a) => a.mediaIds.includes(mediaId))) stillReferenced = true;
        finalize();
      };

      const cReq = os('chats').index('vehicleId').getAll(rec.vehicleId);
      cReq.onsuccess = () => {
        if (
          (cReq.result as ChatThread[]).some((c) =>
            c.messages.some((m) => m.mediaIds?.includes(mediaId)),
          )
        ) {
          stillReferenced = true;
        }
        finalize();
      };
    };
  });

  if (shouldRevoke) revokeMediaUrl(mediaId);
  return result;
}

/**
 * Remove (ou substitui) a foto principal do veículo de forma atômica,
 * limpando o Blob antigo se ele não for mais referenciado em nenhum outro registro.
 */
export async function setVehicleMainPhoto(
  vehicleId: ID,
  newMediaId: ID | null,
  options: { removeOldIfUnreferenced?: boolean } = {},
): Promise<{ removedOldBlob: boolean }> {
  let oldPhotoId: ID | null = null;
  const ref: RefKey = `vehicle:${vehicleId}`;

  await atomic(['vehicles', 'media'], (os) => {
    const vReq = os('vehicles').get(vehicleId);
    vReq.onsuccess = () => {
      const v = vReq.result as Vehicle | undefined;
      if (!v) return;
      oldPhotoId = v.mainPhotoId;
      os('vehicles').put({ ...v, mainPhotoId: newMediaId, updatedAt: nowISO() });

      if (newMediaId) {
        const mReq = os('media').get(newMediaId);
        mReq.onsuccess = () => {
          const m = mReq.result as MediaRecord | undefined;
          if (m && !m.refs.includes(ref)) {
            os('media').put({ ...m, refs: [...m.refs, ref], updatedAt: nowISO() });
          }
        };
      }
    };
  });

  if (options.removeOldIfUnreferenced && oldPhotoId && oldPhotoId !== newMediaId) {
    const res = await detachMediaFromRef(oldPhotoId, ref);
    return { removedOldBlob: res.deleted };
  }
  return { removedOldBlob: false };
}

/** Verifica rapidamente se uma mídia possui outros vínculos além do informado. */
export async function hasOtherMediaReferences(mediaId: ID, ref: RefKey): Promise<boolean> {
  const rec = await getOne<MediaRecord>('media', mediaId);
  if (!rec) return false;
  if (rec.refs.some((r) => r !== ref)) return true;
  const vehicles = await getAll<Vehicle>('vehicles');
  if (vehicles.some((v) => v.mainPhotoId === mediaId)) return true;
  const cmps = await getByVehicle<MediaComparison>('mediaComparisons', rec.vehicleId);
  if (cmps.some((c) => c.beforeMediaId === mediaId || c.afterMediaId === mediaId)) return true;
  const analyses = await getByVehicle<AIAnalysis>('analyses', rec.vehicleId);
  if (analyses.some((a) => a.mediaIds.includes(mediaId))) return true;
  const chats = await getByVehicle<ChatThread>('chats', rec.vehicleId);
  return chats.some((c) => c.messages.some((m) => m.mediaIds?.includes(mediaId)));
}

export async function mediaByRef(ref: RefKey): Promise<MediaRecord[]> {
  const list = await getAllByIndex<MediaRecord>('media', 'refs', ref);
  return list.sort((a, b) => (a.takenAt + a.createdAt < b.takenAt + b.createdAt ? 1 : -1));
}

export async function mediaByVehicle(vehicleId: ID): Promise<MediaRecord[]> {
  return getByVehicle<MediaRecord>('media', vehicleId);
}

/** Converte um Blob para base64 (sem o prefixo data:). */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/* ------------------------------------------------------------------ */
/* Armazenamento                                                       */
/* ------------------------------------------------------------------ */

export interface StorageInfo {
  usage: number;
  quota: number;
  persisted: boolean | null;
  supported: boolean;
}

export async function storageEstimate(): Promise<StorageInfo> {
  try {
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : null;
      return { usage: e.usage || 0, quota: e.quota || 0, persisted, supported: true };
    }
  } catch {
    /* ignora */
  }
  return { usage: 0, quota: 0, persisted: null, supported: false };
}

/** Pede ao navegador para não apagar os dados automaticamente. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    /* ignora */
  }
  return false;
}

export function storageLevel(info: StorageInfo): 'ok' | 'atencao' | 'critico' {
  if (!info.quota) return 'ok';
  const free = info.quota - info.usage;
  const ratio = info.usage / info.quota;
  if (ratio > 0.9 || free < 100 * 1024 * 1024) return 'critico';
  if (ratio > 0.75 || free < 500 * 1024 * 1024) return 'atencao';
  return 'ok';
}
