/**
 * Client service for Phase 1 electrical lookup (`/api/electrical-lookup`).
 * Supports background execution after vehicle creation (only when already authenticated & online)
 * and manual on-demand / reprocess calls inside ElectricalPage.
 */
import { atomic, getByVehicle } from '../db/idb';
import { getElectricalMeta, saveElectricalMeta } from '../db/repo';
import { nowISO, uid } from '../lib/utils';
import type {
  ElectricalFuseItem,
  ElectricalReference,
  Vehicle,
  VehicleEquipmentFlags,
} from '../types';
import { postProtectedAiJson } from './apiClient';
import { getAiAuthState } from './auth';

export function buildVehicleElectricalSignature(
  vehicle: Vehicle,
  eq?: VehicleEquipmentFlags,
): string {
  const parts = [
    vehicle.make,
    vehicle.model,
    vehicle.version,
    vehicle.year ?? '',
    vehicle.engine,
    eq ? JSON.stringify(eq) : '',
  ];
  return parts.join('|').toLowerCase();
}

export type ElectricalLookupRunResult =
  | { ok: true; addedCount: number; referencesCount: number; safetyNote: string }
  | { ok: false; reason: string; authCanceled?: boolean };

const inFlightVehicles = new Set<string>();

export async function runElectricalLookupForVehicle(
  vehicle: Vehicle,
  equipment: VehicleEquipmentFlags,
  opts: { online?: boolean; fetchImpl?: typeof fetch; force?: boolean } = {},
): Promise<ElectricalLookupRunResult> {
  if (inFlightVehicles.has(vehicle.id)) {
    return { ok: false, reason: 'Já existe uma consulta elétrica em andamento para este veículo.' };
  }

  const sig = buildVehicleElectricalSignature(vehicle, equipment);
  const existingMeta = await getElectricalMeta(vehicle.id);
  if (
    !opts.force &&
    existingMeta &&
    existingMeta.status === 'ready' &&
    existingMeta.vehicleSignature === sig
  ) {
    return {
      ok: true,
      addedCount: 0,
      referencesCount: existingMeta.references.length,
      safetyNote: existingMeta.safetyNote,
    };
  }

  inFlightVehicles.add(vehicle.id);
  await saveElectricalMeta(vehicle.id, {
    status: 'loading',
    vehicleSignature: sig,
    lastError: '',
  });

  try {
    const res = await postProtectedAiJson<{
      ok?: boolean;
      reason?: string;
      data?: {
        items?: {
          box: 'cofre' | 'cabine';
          position: string;
          amperage: string;
          circuit: string;
          kind: 'fusivel' | 'rele';
          status?: 'pendente_conferencia';
          notes?: string;
        }[];
        references?: ElectricalReference[];
        safetyNote?: string;
      };
    }>(
      '/api/electrical-lookup',
      {
        vehicle: {
          make: vehicle.make,
          model: vehicle.model,
          version: vehicle.version,
          year: vehicle.year,
          engine: vehicle.engine,
          fuel: vehicle.fuel,
        },
        equipment,
      },
      { online: opts.online, fetchImpl: opts.fetchImpl, timeoutMs: 35_000 },
    );

    if (!res.ok || !res.data?.ok || !res.data.data) {
      const reason = !res.ok
        ? res.reason
        : res.data?.reason || 'Não foi possível consultar a elétrica automaticamente agora.';
      await saveElectricalMeta(vehicle.id, {
        status: 'error',
        lastError: reason,
      });
      return { ok: false, reason, authCanceled: !res.ok ? res.authCanceled : false };
    }

    const existingItems = await getByVehicle<ElectricalFuseItem>('electricalFuses', vehicle.id);
    // Preserve all confirmed and manual items untouched; only add non-duplicate AI items
    const existingKeys = new Set(
      existingItems.map(
        (it) => `${it.box}|${it.position.trim().toLowerCase()}|${it.circuit.trim().toLowerCase()}`,
      ),
    );
    const existingBoxPos = new Set(
      existingItems
        .filter((it) => it.status === 'confirmado' || it.source === 'manual')
        .map((it) => `${it.box}|${it.position.trim().toLowerCase()}`),
    );

    const now = nowISO();
    const toInsert: ElectricalFuseItem[] = [];
    for (const raw of res.data.data.items ?? []) {
      const box = raw.box === 'cofre' ? 'cofre' : 'cabine';
      const posKey = `${box}|${raw.position.trim().toLowerCase()}`;
      const fullKey = `${posKey}|${raw.circuit.trim().toLowerCase()}`;
      if (existingKeys.has(fullKey) || existingBoxPos.has(posKey)) continue;
      existingKeys.add(fullKey);
      toInsert.push({
        id: uid(),
        vehicleId: vehicle.id,
        box,
        position: raw.position.trim(),
        amperage: raw.amperage.trim() || 'A confirmar',
        circuit: raw.circuit.trim(),
        kind: raw.kind === 'rele' ? 'rele' : 'fusivel',
        status: 'pendente_conferencia',
        source: 'ia',
        notes: (raw.notes ?? '').trim(),
        createdAt: now,
        updatedAt: now,
      });
    }

    const references = Array.isArray(res.data.data.references) ? res.data.data.references : [];
    const safetyNote =
      res.data.data.safetyNote ||
      'Todos os itens gerados pela IA nascem como "Pendente de conferência". Confirme posição e amperagem diretamente na tampa real do veículo antes de substituir qualquer fusível ou relé.';

    const currentMeta = await getElectricalMeta(vehicle.id);
    await atomic(['electricalFuses', 'electricalMeta'], (os) => {
      for (const item of toInsert) os('electricalFuses').put(item);
      os('electricalMeta').put({
        id: vehicle.id,
        vehicleId: vehicle.id,
        status: 'ready',
        lastLookupAt: now,
        vehicleSignature: sig,
        coverPhotoCofreId: currentMeta?.coverPhotoCofreId ?? null,
        coverPhotoCabineId: currentMeta?.coverPhotoCabineId ?? null,
        references,
        safetyNote,
        lastError: '',
        createdAt: currentMeta?.createdAt ?? now,
        updatedAt: now,
      });
    });

    return {
      ok: true,
      addedCount: toInsert.length,
      referencesCount: references.length,
      safetyNote,
    };
  } catch {
    const reason = 'Falha temporária ao salvar a pesquisa elétrica no dispositivo.';
    await saveElectricalMeta(vehicle.id, { status: 'error', lastError: reason });
    return { ok: false, reason };
  } finally {
    inFlightVehicles.delete(vehicle.id);
  }
}

/**
 * Fires electrical lookup in the background after creating a vehicle WITHOUT blocking
 * the wizard or forcing a login prompt if the device is not yet authenticated.
 */
export function triggerBackgroundElectricalLookup(
  vehicle: Vehicle,
  equipment: VehicleEquipmentFlags,
): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (getAiAuthState().status !== 'authenticated') return;
  void runElectricalLookupForVehicle(vehicle, equipment, { online: true });
}
