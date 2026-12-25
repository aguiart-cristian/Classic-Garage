/**
 * Filtro dinâmico do catálogo de inspeção adaptado à ficha técnica e equipamentos reais de cada veículo.
 */
import { parseCatalogItem, type CatalogCategory } from '../data/inspectionCatalog';
import { normalize, nowISO, uid } from './utils';
import type {
  TimingSystemType,
  Vehicle,
  VehicleEquipmentFlags,
  VehicleProfile,
  VehicleTransmissionType,
} from '../types';

/** Configuração real do Chevrolet Classic LS 2013 1.0 VHC-E (padrão inicial do app). */
export const CLASSIC_LS_2013_EQUIPMENT: VehicleEquipmentFlags = {
  hasAC: true,
  hasFrontPowerWindows: true,
  hasRearPowerWindows: false,
  hasPowerLocks: false,
  hasRemoteControl: false,
  hasAlarm: false,
  hasABS: false,
  hasUsbCharger: false,
  hasFoldingRearSeat: false,
  hasHubcaps: true,
  hasSparkPlugWires: true,
};

/** Padrão conservador para cadastro manual de um veículo novo. */
export const DEFAULT_MANUAL_EQUIPMENT: VehicleEquipmentFlags = {
  hasAC: true,
  hasFrontPowerWindows: true,
  hasRearPowerWindows: false,
  hasPowerLocks: true,
  hasRemoteControl: false,
  hasAlarm: false,
  hasABS: false,
  hasUsbCharger: false,
  hasFoldingRearSeat: false,
  hasHubcaps: false,
  hasSparkPlugWires: true,
};

export interface EquipmentOptionMeta {
  key: keyof VehicleEquipmentFlags;
  label: string;
  hint: string;
}

export const VEHICLE_EQUIPMENT_OPTIONS: EquipmentOptionMeta[] = [
  { key: 'hasAC', label: 'Ar-condicionado', hint: 'Sistema de refrigeração da cabine' },
  { key: 'hasFrontPowerWindows', label: 'Vidros elétricos dianteiros', hint: 'Acionamento elétrico nas portas da frente' },
  { key: 'hasRearPowerWindows', label: 'Vidros elétricos traseiros', hint: 'Desmarque se atrás forem manivelas manuais' },
  { key: 'hasPowerLocks', label: 'Trava elétrica', hint: 'Travamento elétrico central das portas' },
  { key: 'hasRemoteControl', label: 'Controle remoto', hint: 'Telecomando / chave canivete' },
  { key: 'hasAlarm', label: 'Alarme', hint: 'Alarme original ou instalado' },
  { key: 'hasABS', label: 'Freios ABS', hint: 'Sistema antitravamento das rodas' },
  { key: 'hasUsbCharger', label: 'Carregador / porta USB', hint: 'Porta USB de painel ou adaptador fixo' },
  { key: 'hasFoldingRearSeat', label: 'Banco traseiro rebatível', hint: 'Encosto traseiro dobrável' },
  { key: 'hasHubcaps', label: 'Calotas', hint: 'Rodas de aço com calotas (desmarque se liga leve)' },
  { key: 'hasSparkPlugWires', label: 'Cabos de vela', hint: 'Desmarque se o motor usar bobina individual (COP)' },
];

export function createDefaultVehicleProfile(
  partial: Partial<Omit<VehicleProfile, 'equipment'>> & {
    equipment?: Partial<VehicleEquipmentFlags>;
  } = {},
): VehicleProfile {
  return {
    id: partial.id ?? uid(),
    nickname: partial.nickname ?? '',
    brand: partial.brand ?? 'Chevrolet',
    model: partial.model ?? 'Classic',
    version: partial.version ?? 'LS',
    year: partial.year !== undefined ? partial.year : 2013,
    engine: partial.engine ?? '1.0 VHC-E',
    fuel: partial.fuel ?? 'Flex',
    transmission: partial.transmission ?? 'manual',
    timingSystem: partial.timingSystem ?? 'belt',
    equipment: {
      ...CLASSIC_LS_2013_EQUIPMENT,
      ...(partial.equipment || {}),
    },
    summary: partial.summary ?? '',
    createdAt: partial.createdAt ?? nowISO(),
  };
}

function inferTransmission(raw: string | undefined): VehicleTransmissionType {
  const n = normalize(raw || '');
  if (n.includes('autom') || n.includes('cvt') || n.includes('dsg') || n.includes('dual')) {
    return 'automatic';
  }
  return 'manual';
}

/** Converte um `Vehicle` salvo no IndexedDB em `VehicleProfile` completo (retrocompatível). */
export function vehicleToProfile(v: Vehicle): VehicleProfile {
  const isClassic =
    normalize(v.make) === 'chevrolet' && normalize(v.model) === 'classic';
  const baseEq: VehicleEquipmentFlags = v.equipmentProfile
    ? { ...v.equipmentProfile }
    : isClassic
      ? { ...CLASSIC_LS_2013_EQUIPMENT }
      : { ...DEFAULT_MANUAL_EQUIPMENT };

  // Se ainda não havia equipmentProfile estruturado, respeita listas antigas equipment/missingEquipment
  if (!v.equipmentProfile) {
    const yes = new Set(v.equipment || []);
    const no = new Set(v.missingEquipment || []);
    if (yes.has('ar-condicionado')) baseEq.hasAC = true;
    if (no.has('ar-condicionado')) baseEq.hasAC = false;
    if (yes.has('vidros-eletricos')) baseEq.hasFrontPowerWindows = true;
    if (no.has('vidros-eletricos')) {
      baseEq.hasFrontPowerWindows = false;
      baseEq.hasRearPowerWindows = false;
    }
    if (yes.has('travas-eletricas')) baseEq.hasPowerLocks = true;
    if (no.has('travas-eletricas')) baseEq.hasPowerLocks = false;
    if (yes.has('alarme')) baseEq.hasAlarm = true;
    if (no.has('alarme')) baseEq.hasAlarm = false;
    if (yes.has('abs')) baseEq.hasABS = true;
    if (no.has('abs')) baseEq.hasABS = false;
  }

  return {
    id: v.id,
    nickname: v.nickname || '',
    brand: v.make || 'Chevrolet',
    model: v.model || 'Classic',
    version: v.version || '',
    year: v.year ?? null,
    engine: v.engine || '',
    fuel: v.fuel || '',
    transmission: inferTransmission(v.transmission),
    timingSystem: v.timingSystem ?? 'belt',
    equipment: baseEq,
    summary: v.lookupSummary || '',
    createdAt: v.createdAt,
  };
}

/** Converte `VehicleProfile` em campos compatíveis com `Vehicle` no IndexedDB. */
export function profileToVehicleFields(
  profile: Omit<VehicleProfile, 'id' | 'createdAt'>,
  existingEquipment: string[] = [],
  existingMissing: string[] = [],
): Partial<Vehicle> {
  const eq = profile.equipment;
  const managedPairs: [string, boolean][] = [
    ['ar-condicionado', eq.hasAC],
    ['vidros-eletricos', eq.hasFrontPowerWindows || eq.hasRearPowerWindows],
    ['travas-eletricas', eq.hasPowerLocks],
    ['alarme', eq.hasAlarm],
    ['abs', eq.hasABS],
  ];
  const managedKeys = new Set(managedPairs.map(([k]) => k));
  const nextEquipment = existingEquipment.filter((k) => !managedKeys.has(k));
  const nextMissing = existingMissing.filter((k) => !managedKeys.has(k));
  for (const [key, present] of managedPairs) {
    if (present) nextEquipment.push(key);
    else nextMissing.push(key);
  }

  return {
    nickname: (profile.nickname || '').trim(),
    make: profile.brand.trim(),
    model: profile.model.trim(),
    version: profile.version.trim(),
    year: profile.year,
    engine: profile.engine.trim(),
    fuel: profile.fuel.trim(),
    transmission: profile.transmission === 'automatic' ? 'Automático' : 'Manual',
    timingSystem: profile.timingSystem,
    equipmentProfile: { ...eq },
    equipment: nextEquipment,
    missingEquipment: nextMissing,
    lookupSummary: (profile.summary || '').trim(),
    profileConfirmed: true,
    confirmed: {
      version: Boolean(profile.version.trim()),
      engine: Boolean(profile.engine.trim()),
      fuel: Boolean(profile.fuel.trim()),
      transmission: true,
    },
  };
}

/** Formata rótulo curto amigável de um carro para seletores e cabeçalhos. */
export function formatVehicleTitle(v: Pick<Vehicle, 'nickname' | 'make' | 'model' | 'version' | 'year'>): string {
  const base = [v.make, v.model, v.version, v.year ? String(v.year) : ''].filter(Boolean).join(' ');
  if (v.nickname?.trim()) return `${v.nickname.trim()} (${base || 'Veículo'})`;
  return base || 'Veículo sem nome';
}

function stripQuestionMark(raw: string): string {
  const [namePart, hint = ''] = raw.split('|');
  const cleanName = namePart.trim().replace(/\?$/, '').trim();
  return hint ? `${cleanName}|${hint}` : cleanName;
}

function renameRawItem(raw: string, newName: string, overrideHint?: string): string {
  const [, hint = ''] = raw.split('|');
  const finalHint = overrideHint !== undefined ? overrideHint : hint;
  return finalHint ? `${newName}|${finalHint}` : newName;
}

/**
 * Filtra o catálogo de inspeção (`INSPECTION_CATALOG`) para conter apenas os itens
 * aplicáveis ao `VehicleProfile` confirmado, ajustando rótulos de vidros conforme
 * a combinação dianteiros/traseiros.
 */
export function filterCatalogForVehicle(
  catalog: CatalogCategory[],
  vehicle: VehicleProfile,
): CatalogCategory[] {
  const eq = vehicle.equipment;
  const frontElectric = eq.hasFrontPowerWindows;
  const rearElectric = eq.hasRearPowerWindows;
  const anyElectric = frontElectric || rearElectric;
  const anyManual = !frontElectric || !rearElectric;
  const mixedFrontElectricRearManual = frontElectric && !rearElectric;
  const mixedFrontManualRearElectric = !frontElectric && rearElectric;

  return catalog
    .map((cat) => {
      const nextItems: string[] = [];

      for (const raw of cat.items) {
        const parsed = parseCatalogItem(raw);
        const normName = normalize(parsed.name);

        // 1. Itens condicionais por mecânica / equipamentos
        if (normName === normalize('Pedal da embreagem')) {
          if (vehicle.transmission === 'automatic') continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Cabos de vela')) {
          if (!eq.hasSparkPlugWires) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Ar-condicionado')) {
          if (!eq.hasAC) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Trava elétrica')) {
          if (!eq.hasPowerLocks) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Controles remotos')) {
          if (!eq.hasRemoteControl) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Alarme')) {
          if (!eq.hasAlarm) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('ABS')) {
          if (!eq.hasABS) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Carregador USB')) {
          if (!eq.hasUsbCharger) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Rebatimento do banco traseiro')) {
          if (!eq.hasFoldingRearSeat) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }
        if (normName === normalize('Calotas')) {
          if (!eq.hasHubcaps) continue;
          nextItems.push(stripQuestionMark(raw));
          continue;
        }

        // 2. Regras de vidros (elétricos x manuais)
        if (normName === normalize('Botões dos vidros elétricos') || normName === normalize('Botões dos vidros elétricos (dianteiros)')) {
          if (!anyElectric) continue;
          const label = mixedFrontElectricRearManual
            ? 'Botões dos vidros elétricos (dianteiros)'
            : mixedFrontManualRearElectric
              ? 'Botões dos vidros elétricos (traseiros)'
              : 'Botões dos vidros elétricos';
          nextItems.push(renameRawItem(raw, label));
          continue;
        }
        if (normName === normalize('Manivelas dos vidros manuais') || normName === normalize('Manivelas dos vidros manuais (traseiros)')) {
          if (!anyManual) continue;
          const label = mixedFrontElectricRearManual
            ? 'Manivelas dos vidros manuais (traseiros)'
            : mixedFrontManualRearElectric
              ? 'Manivelas dos vidros manuais (dianteiros)'
              : 'Manivelas dos vidros manuais';
          nextItems.push(renameRawItem(raw, label));
          continue;
        }
        if (normName === normalize('Vidros elétricos') || normName === normalize('Vidros elétricos (dianteiros)')) {
          if (!anyElectric) continue;
          const label = mixedFrontElectricRearManual
            ? 'Vidros elétricos (dianteiros)'
            : mixedFrontManualRearElectric
              ? 'Vidros elétricos (traseiros)'
              : 'Vidros elétricos';
          nextItems.push(renameRawItem(raw, label));
          continue;
        }

        // 3. Dica contextual de correia quando o motor usa corrente de comando
        if (normName === normalize('Correias') && vehicle.timingSystem === 'chain') {
          nextItems.push(
            renameRawItem(
              raw,
              'Correias',
              'Motor com corrente de comando: verifique a correia de acessórios (alternador/A/C) e o tensor.',
            ),
          );
          continue;
        }

        nextItems.push(stripQuestionMark(raw));
      }

      return { ...cat, items: nextItems };
    })
    .filter((cat) => cat.items.length > 0);
}

/** Conta quantos itens totais um catálogo filtrado possui. */
export function countCatalogItems(catalog: CatalogCategory[]): number {
  return catalog.reduce((sum, cat) => sum + cat.items.length, 0);
}

/** Resumo compacto dos principais equipamentos ativos de um perfil. */
export function summarizeVehicleProfileTags(profile: VehicleProfile): string[] {
  const tags: string[] = [];
  tags.push(profile.transmission === 'automatic' ? 'Automático' : 'Manual');
  if (profile.timingSystem === 'chain') tags.push('Corrente de comando');
  if (profile.equipment.hasAC) tags.push('A/C');
  if (profile.equipment.hasFrontPowerWindows && profile.equipment.hasRearPowerWindows) {
    tags.push('4 vidros elétricos');
  } else if (profile.equipment.hasFrontPowerWindows) {
    tags.push('Vidros elét. diant.');
  } else {
    tags.push('Vidros manuais');
  }
  if (profile.equipment.hasABS) tags.push('ABS');
  if (profile.equipment.hasPowerLocks) tags.push('Trava elét.');
  return tags;
}

export type { TimingSystemType };
