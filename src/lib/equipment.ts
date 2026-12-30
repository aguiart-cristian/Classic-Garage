/**
 * Single immutable equipment registry & source of truth for Classic Garage.
 * Both "Meu veículo" and the Inspection equipment modal consume this registry
 * backed by the `vehicleEquipment` IndexedDB object store.
 */
import { EQUIPMENT, labelOf } from '../data/options';
import { normalize } from './utils';
import type { Vehicle, VehicleEquipmentFlags, VehicleEquipmentRecord } from '../types';

export interface UnifiedEquipmentItem {
  readonly id: string;
  readonly flagKey: keyof VehicleEquipmentFlags;
  readonly label: string;
  readonly hint: string;
}

/**
 * Immutable canonical list of 11 checklist-driving equipment items.
 * Each entry maps 1-to-1 with `VehicleEquipmentFlags` and `Vehicle.equipment` IDs.
 */
export const UNIFIED_EQUIPMENT_REGISTRY: readonly UnifiedEquipmentItem[] = Object.freeze(
  [
    {
      id: 'ar-condicionado',
      flagKey: 'hasAC',
      label: 'Ar-condicionado',
      hint: 'Sistema de refrigeração da cabine',
    },
    {
      id: 'vidros-eletricos-dianteiros',
      flagKey: 'hasFrontPowerWindows',
      label: 'Vidros elétricos dianteiros',
      hint: 'Acionamento elétrico nas portas da frente',
    },
    {
      id: 'vidros-eletricos-traseiros',
      flagKey: 'hasRearPowerWindows',
      label: 'Vidros elétricos traseiros',
      hint: 'Desmarque se atrás forem manivelas manuais',
    },
    {
      id: 'travas-eletricas',
      flagKey: 'hasPowerLocks',
      label: 'Trava elétrica',
      hint: 'Travamento elétrico central das portas',
    },
    {
      id: 'controle-remoto',
      flagKey: 'hasRemoteControl',
      label: 'Chave com controle remoto',
      hint: 'Telecomando / chave canivete',
    },
    {
      id: 'alarme',
      flagKey: 'hasAlarm',
      label: 'Alarme',
      hint: 'Alarme original ou instalado',
    },
    {
      id: 'abs',
      flagKey: 'hasABS',
      label: 'Freios ABS',
      hint: 'Sistema antitravamento das rodas',
    },
    {
      id: 'usb',
      flagKey: 'hasUsbCharger',
      label: 'Carregador / porta USB',
      hint: 'Porta USB de painel ou adaptador fixo',
    },
    {
      id: 'banco-bipartido',
      flagKey: 'hasFoldingRearSeat',
      label: 'Banco traseiro rebatível',
      hint: 'Encosto traseiro dobrável',
    },
    {
      id: 'calotas',
      flagKey: 'hasHubcaps',
      label: 'Calotas',
      hint: 'Rodas de aço com calotas (desmarque se liga leve)',
    },
    {
      id: 'cabos-vela',
      flagKey: 'hasSparkPlugWires',
      label: 'Cabos de vela',
      hint: 'Desmarque se o motor usar bobina individual (COP)',
    },
  ].map((entry) => Object.freeze(entry as UnifiedEquipmentItem)),
);

const MANAGED_IDS = new Set<string>([
  ...UNIFIED_EQUIPMENT_REGISTRY.map((entry) => entry.id),
  // Remove legacy mismatched generic key during normalization
  'vidros-eletricos',
]);

/** Default equipment configuration for Chevrolet Classic LS 2013 1.0 VHC-E. */
export const CLASSIC_LS_2013_EQUIPMENT_DEFAULTS: Readonly<VehicleEquipmentFlags> = Object.freeze({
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
});

/** Conservative default configuration when creating a vehicle manually. */
export const DEFAULT_MANUAL_EQUIPMENT_DEFAULTS: Readonly<VehicleEquipmentFlags> = Object.freeze({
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
});

/**
 * Resolves the canonical `VehicleEquipmentFlags` for a vehicle.
 * Priority:
 * 1. Dedicated `vehicleEquipment` IndexedDB record (single source of truth).
 * 2. Embedded `vehicle.equipmentProfile`.
 * 3. Legacy `vehicle.equipment` / `vehicle.missingEquipment` arrays over model defaults.
 */
export function resolveVehicleEquipmentFlags(
  vehicle: Pick<Vehicle, 'make' | 'model' | 'equipment' | 'missingEquipment' | 'equipmentProfile'>,
  record?: VehicleEquipmentRecord | null,
): VehicleEquipmentFlags {
  if (record?.flags) {
    return {
      hasAC: Boolean(record.flags.hasAC),
      hasFrontPowerWindows: Boolean(record.flags.hasFrontPowerWindows),
      hasRearPowerWindows: Boolean(record.flags.hasRearPowerWindows),
      hasPowerLocks: Boolean(record.flags.hasPowerLocks),
      hasRemoteControl: Boolean(record.flags.hasRemoteControl),
      hasAlarm: Boolean(record.flags.hasAlarm),
      hasABS: Boolean(record.flags.hasABS),
      hasUsbCharger: Boolean(record.flags.hasUsbCharger),
      hasFoldingRearSeat: Boolean(record.flags.hasFoldingRearSeat),
      hasHubcaps: Boolean(record.flags.hasHubcaps),
      hasSparkPlugWires: Boolean(record.flags.hasSparkPlugWires),
    };
  }

  if (vehicle.equipmentProfile) {
    return {
      hasAC: Boolean(vehicle.equipmentProfile.hasAC),
      hasFrontPowerWindows: Boolean(vehicle.equipmentProfile.hasFrontPowerWindows),
      hasRearPowerWindows: Boolean(vehicle.equipmentProfile.hasRearPowerWindows),
      hasPowerLocks: Boolean(vehicle.equipmentProfile.hasPowerLocks),
      hasRemoteControl: Boolean(vehicle.equipmentProfile.hasRemoteControl),
      hasAlarm: Boolean(vehicle.equipmentProfile.hasAlarm),
      hasABS: Boolean(vehicle.equipmentProfile.hasABS),
      hasUsbCharger: Boolean(vehicle.equipmentProfile.hasUsbCharger),
      hasFoldingRearSeat: Boolean(vehicle.equipmentProfile.hasFoldingRearSeat),
      hasHubcaps: Boolean(vehicle.equipmentProfile.hasHubcaps),
      hasSparkPlugWires: Boolean(vehicle.equipmentProfile.hasSparkPlugWires),
    };
  }

  const isClassic =
    normalize(vehicle.make) === 'chevrolet' && normalize(vehicle.model) === 'classic';
  const base: VehicleEquipmentFlags = isClassic
    ? { ...CLASSIC_LS_2013_EQUIPMENT_DEFAULTS }
    : { ...DEFAULT_MANUAL_EQUIPMENT_DEFAULTS };

  const yes = new Set(vehicle.equipment || []);
  const no = new Set(vehicle.missingEquipment || []);

  // Honor legacy generic 'vidros-eletricos' key when upgrading old records
  if (yes.has('vidros-eletricos')) base.hasFrontPowerWindows = true;
  if (no.has('vidros-eletricos')) {
    base.hasFrontPowerWindows = false;
    base.hasRearPowerWindows = false;
  }

  for (const item of UNIFIED_EQUIPMENT_REGISTRY) {
    if (yes.has(item.id)) base[item.flagKey] = true;
    else if (no.has(item.id)) base[item.flagKey] = false;
  }

  return base;
}

/**
 * Converts canonical boolean flags into synchronized `equipment` / `missingEquipment` arrays,
 * preserving any non-managed legacy keys while keeping all 11 unified entries exact.
 */
export function flagsToVehicleEquipmentLists(
  flags: VehicleEquipmentFlags,
  existingEquipment: string[] = [],
  existingMissing: string[] = [],
): { equipment: string[]; missingEquipment: string[] } {
  const equipment = existingEquipment.filter((key) => !MANAGED_IDS.has(key));
  const missingEquipment = existingMissing.filter((key) => !MANAGED_IDS.has(key));

  for (const item of UNIFIED_EQUIPMENT_REGISTRY) {
    if (flags[item.flagKey]) {
      if (!equipment.includes(item.id)) equipment.push(item.id);
    } else if (!missingEquipment.includes(item.id)) {
      missingEquipment.push(item.id);
    }
  }

  return { equipment, missingEquipment };
}

/**
 * Returns deduplicated pt-BR labels for reports, dossiers, and AI context.
 * Uses the unified registry whenever a record or `equipmentProfile` is present,
 * and still preserves any explicit legacy keys stored on the vehicle.
 */
export function resolveEquipmentDisplayLists(
  vehicle: Pick<Vehicle, 'make' | 'model' | 'equipment' | 'missingEquipment' | 'equipmentProfile'>,
  record?: VehicleEquipmentRecord | null,
): { presentLabels: string[]; missingLabels: string[] } {
  const presentSet = new Set<string>();
  const missingSet = new Set<string>();

  if (record?.flags || vehicle.equipmentProfile) {
    const flags = resolveVehicleEquipmentFlags(vehicle, record);
    for (const item of UNIFIED_EQUIPMENT_REGISTRY) {
      if (flags[item.flagKey]) {
        presentSet.add(item.label);
      } else {
        missingSet.add(item.label);
      }
    }
  }

  const labelForLegacy = (id: string) => {
    const fromRegistry = UNIFIED_EQUIPMENT_REGISTRY.find((entry) => entry.id === id);
    if (fromRegistry) return fromRegistry.label;
    const fromOpt = labelOf(EQUIPMENT, id);
    return fromOpt !== '—' ? fromOpt : '';
  };

  for (const id of vehicle.equipment || []) {
    const label = labelForLegacy(id);
    if (label && !missingSet.has(label)) presentSet.add(label);
  }
  for (const id of vehicle.missingEquipment || []) {
    const label = labelForLegacy(id);
    if (label && !presentSet.has(label)) missingSet.add(label);
  }

  return {
    presentLabels: Array.from(presentSet),
    missingLabels: Array.from(missingSet),
  };
}
