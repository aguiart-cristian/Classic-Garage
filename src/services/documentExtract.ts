/**
 * Client service for reading receipt photos and product listing screenshots via /api/extract-document.
 *
 * - Compresses the image locally on Canvas before sending (reusing Item 1's shared compressor).
 * - Converts extracted monetary amounts strictly to integer BRL cents using `reaisToCents`.
 * - Never auto-saves anything: returns fields for user review and editing.
 */
import { normalize, reaisToCents } from '../lib/utils';
import { compressImageForAI } from './media';
import type { Cents, ExpenseCategory } from '../types';

export type DocumentExtractMode = 'receipt' | 'product';

export interface ExtractedDocument {
  name: string;
  amountCents: Cents | null;
  store: string;
  date: string;
  categoryHint: string;
  expenseCategory: ExpenseCategory;
  productCategoryKey: string;
}

export type ExtractDocumentResult =
  | { ok: true; data: ExtractedDocument }
  | { ok: false; reason: string };

export function mapHintToExpenseCategory(hint: string): ExpenseCategory {
  const n = normalize(hint);
  if (!n) return 'manutencao';
  if (n.includes('peca')) return 'pecas';
  if (n.includes('acessor') || n.includes('som') || n.includes('multimid')) return 'acessorios';
  if (n.includes('mao') || n.includes('servico') || n.includes('mecan')) return 'mao-de-obra';
  if (n.includes('repar') || n.includes('consert')) return 'reparos';
  if (n.includes('instal')) return 'instalacao';
  if (n.includes('personal') || n.includes('estetic')) return 'personalizacao';
  if (n.includes('limp') || n.includes('lavag') || n.includes('cera')) return 'limpeza';
  if (n.includes('ferram')) return 'ferramentas';
  if (n.includes('doc') || n.includes('taxa') || n.includes('ipva') || n.includes('licenc')) return 'documentacao';
  if (n.includes('manut') || n.includes('oleo') || n.includes('filtro') || n.includes('freio') || n.includes('pneu')) {
    return 'manutencao';
  }
  return 'outros';
}

export function mapHintToProductCategory(hint: string): string {
  const n = normalize(hint);
  if (!n) return '';
  if (n.includes('multimid') || n.includes('central')) return 'multimidia';
  if (n.includes('carplay') || n.includes('android auto')) return 'carplay-auto';
  if (n.includes('falante') || n.includes('som')) return 'alto-falantes';
  if (n.includes('tweeter')) return 'tweeters';
  if (n.includes('sub')) return 'subwoofers';
  if (n.includes('amplif')) return 'amplificadores';
  if (n.includes('usb')) return 'usb';
  if (n.includes('camera') || n.includes('sensor')) return 'cameras-sensores';
  if (n.includes('roda') || n.includes('calota')) return 'rodas-calotas';
  if (n.includes('pneu')) return 'pneus';
  if (n.includes('ilum') || n.includes('farol') || n.includes('lampada') || n.includes('led')) return 'iluminacao';
  if (n.includes('suspens') || n.includes('amortec')) return 'suspensao';
  if (n.includes('freio') || n.includes('pastilha') || n.includes('disco')) return 'freios';
  if (n.includes('direc')) return 'direcao';
  if (n.includes('ar-cond') || n.includes('ar cond')) return 'ar-condicionado';
  if (n.includes('alarme') || n.includes('segur')) return 'seguranca-alarmes';
  if (n.includes('ferram') || n.includes('manut')) return 'ferramentas';
  if (n.includes('motor') || n.includes('correia') || n.includes('vela') || n.includes('filtro') || n.includes('oleo')) {
    return 'motor-pecas';
  }
  if (n.includes('acessor')) return 'acessorios-externos';
  return '';
}

export async function extractDocumentFromImage(
  file: File,
  mode: DocumentExtractMode,
): Promise<ExtractDocumentResult> {
  if (!file.type.startsWith('image/')) {
    return { ok: false, reason: 'Selecione um arquivo de imagem (foto ou print).' };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      reason: 'Você está sem internet. A leitura por imagem precisa de conexão — preencha os campos manualmente.',
    };
  }

  let compressed: { mimeType: string; base64: string; bytes: number };
  try {
    compressed = await compressImageForAI(file, 1400, 0.8);
  } catch {
    return {
      ok: false,
      reason: 'Não foi possível preparar esta imagem. Tente escolher outra foto ou preencha manualmente.',
    };
  }

  try {
    const res = await fetch('/api/extract-document', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        image: {
          mimeType: compressed.mimeType,
          base64: compressed.base64,
        },
      }),
    });

    const payload = (await res.json().catch(() => null)) as
      | {
          ok?: boolean;
          reason?: string;
          data?: {
            name?: string;
            amount?: number | null;
            store?: string;
            date?: string;
            categoryHint?: string;
          };
        }
      | null;

    if (!res.ok || !payload?.ok || !payload.data) {
      return {
        ok: false,
        reason:
          payload?.reason ||
          'Não foi possível ler a imagem agora. Preencha os campos manualmente.',
      };
    }

    const d = payload.data;
    const name = typeof d.name === 'string' ? d.name.trim() : '';
    const store = typeof d.store === 'string' ? d.store.trim() : '';
    const date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : '';
    const categoryHint = typeof d.categoryHint === 'string' ? d.categoryHint.trim() : '';
    const amountCents =
      typeof d.amount === 'number' && Number.isFinite(d.amount) && d.amount >= 0
        ? reaisToCents(d.amount)
        : null;

    return {
      ok: true,
      data: {
        name,
        amountCents,
        store,
        date,
        categoryHint,
        expenseCategory: mapHintToExpenseCategory(categoryHint || name),
        productCategoryKey: mapHintToProductCategory(categoryHint || name),
      },
    };
  } catch {
    return {
      ok: false,
      reason: 'Sem conexão para ler a imagem agora. Preencha os campos manualmente.',
    };
  }
}
