/**
 * Pure helpers for the quick-reference workshop specifications sheet in "Meu Veículo".
 * All values are entered/confirmed by the owner — never invented.
 */
import type { Vehicle, VehicleWorkshopSpecs } from '../types';

export const EMPTY_WORKSHOP_SPECS: VehicleWorkshopSpecs = {
  oilViscosity: '',
  oilCapacity: '',
  frontTirePsi: '',
  rearTirePsi: '',
  frontWiperSize: '',
  rearWiperSize: '',
  headlightBulb: '',
  tailBulb: '',
  coolantSpec: '',
  sparkPlugSpec: '',
};

export interface WorkshopSpecFieldMeta {
  key: keyof VehicleWorkshopSpecs;
  label: string;
  placeholder: string;
  hint?: string;
}

export const WORKSHOP_SPEC_FIELDS: WorkshopSpecFieldMeta[] = [
  { key: 'oilViscosity', label: 'Viscosidade do óleo do motor', placeholder: 'Ex.: 5W-30 API SN' },
  { key: 'oilCapacity', label: 'Volume do cárter (com filtro)', placeholder: 'Ex.: 3,5 L' },
  { key: 'frontTirePsi', label: 'Pressão pneus dianteiros', placeholder: 'Ex.: 30 psi' },
  { key: 'rearTirePsi', label: 'Pressão pneus traseiros', placeholder: 'Ex.: 28 psi' },
  { key: 'frontWiperSize', label: 'Palheta dianteira', placeholder: 'Ex.: 18" / 18"' },
  { key: 'rearWiperSize', label: 'Palheta traseira', placeholder: 'Ex.: 12" (se houver)' },
  { key: 'headlightBulb', label: 'Lâmpada farol principal', placeholder: 'Ex.: H4 12V 60/55W' },
  { key: 'tailBulb', label: 'Lâmpada lanterna / freio', placeholder: 'Ex.: P21/5W (1 polo/2 polos)' },
  { key: 'coolantSpec', label: 'Líquido de arrefecimento', placeholder: 'Ex.: Aditivo orgânico 50/50' },
  { key: 'sparkPlugSpec', label: 'Velas de ignição', placeholder: 'Ex.: NGK BPR6EY' },
];

export function resolveWorkshopSpecs(vehicle: Pick<Vehicle, 'workshopSpecs'>): VehicleWorkshopSpecs {
  return {
    ...EMPTY_WORKSHOP_SPECS,
    ...(vehicle.workshopSpecs ?? {}),
  };
}
