/**
 * Categorias automotivas e modelos de especificações técnicas (somente rótulos e unidades).
 * Nenhum valor técnico é preenchido automaticamente para não inventar dados.
 */
import { uid } from '../lib/utils';
import type { ProductSpec } from '../types';

export interface ProductCategoryPreset {
  value: string;
  label: string;
  templateKey?: keyof typeof SPEC_TEMPLATES;
  safetySensitive?: boolean;
}

export const PRODUCT_CATEGORIES: ProductCategoryPreset[] = [
  { value: 'multimidia', label: 'Centrais multimídia', templateKey: 'multimidia' },
  { value: 'carplay-auto', label: 'Android Auto / Apple CarPlay', templateKey: 'multimidia' },
  { value: 'alto-falantes', label: 'Alto-falantes', templateKey: 'alto-falantes' },
  { value: 'tweeters', label: 'Tweeters', templateKey: 'alto-falantes' },
  { value: 'subwoofers', label: 'Subwoofers', templateKey: 'alto-falantes' },
  { value: 'amplificadores', label: 'Amplificadores' },
  { value: 'tratamento-acustico', label: 'Tratamento acústico' },
  { value: 'usb', label: 'Acessórios USB / USB-C' },
  { value: 'cameras-sensores', label: 'Câmeras de ré e sensores' },
  { value: 'suportes', label: 'Suportes de celular' },
  { value: 'bancos-estofamento', label: 'Bancos e estofamento' },
  { value: 'volante', label: 'Acessórios de volante' },
  { value: 'manoplas', label: 'Manoplas de câmbio' },
  { value: 'pedaleiras', label: 'Pedaleiras' },
  { value: 'tapetes-carpetes', label: 'Tapetes e carpetes' },
  { value: 'forro-acabamentos', label: 'Forro de teto e acabamentos' },
  { value: 'rodas-calotas', label: 'Rodas e calotas', templateKey: 'rodas', safetySensitive: true },
  { value: 'pneus', label: 'Pneus', templateKey: 'pneus', safetySensitive: true },
  { value: 'iluminacao', label: 'Iluminação', templateKey: 'iluminacao', safetySensitive: true },
  { value: 'acessorios-externos', label: 'Acessórios externos' },
  { value: 'pintura-detalhamento', label: 'Pintura e detalhamento' },
  { value: 'motor-pecas', label: 'Peças do motor', templateKey: 'mecanica', safetySensitive: true },
  { value: 'suspensao', label: 'Suspensão', templateKey: 'mecanica', safetySensitive: true },
  { value: 'freios', label: 'Freios', templateKey: 'mecanica', safetySensitive: true },
  { value: 'direcao', label: 'Direção', templateKey: 'mecanica', safetySensitive: true },
  { value: 'ar-condicionado', label: 'Ar-condicionado' },
  { value: 'seguranca-alarmes', label: 'Segurança e alarmes', safetySensitive: true },
  { value: 'ferramentas', label: 'Ferramentas e manutenção' },
];

export interface SpecFieldDef {
  key: string;
  label: string;
  unit: string;
}

export const SPEC_TEMPLATES: Record<string, SpecFieldDef[]> = {
  multimidia: [
    { key: 'screen_size', label: 'Tamanho da tela', unit: 'pol' },
    { key: 'resolution', label: 'Resolução', unit: 'px' },
    { key: 'os', label: 'Sistema operacional', unit: '' },
    { key: 'ram', label: 'Memória RAM', unit: 'GB' },
    { key: 'storage', label: 'Armazenamento interno', unit: 'GB' },
    { key: 'android_auto', label: 'Android Auto', unit: '' },
    { key: 'carplay', label: 'Apple CarPlay', unit: '' },
    { key: 'connection', label: 'Conexão (fio / sem fio)', unit: '' },
    { key: 'bluetooth', label: 'Bluetooth', unit: '' },
    { key: 'usb', label: 'Entradas USB', unit: '' },
    { key: 'audio_outputs', label: 'Saídas de áudio', unit: '' },
    { key: 'amp_power', label: 'Potência do amplificador', unit: 'W' },
    { key: 'dimensions', label: 'Dimensões físicas', unit: 'mm' },
    { key: 'connector', label: 'Compatibilidade do conector', unit: '' },
  ],
  'alto-falantes': [
    { key: 'diameter', label: 'Diâmetro', unit: 'pol' },
    { key: 'rms_power', label: 'Potência RMS', unit: 'W RMS' },
    { key: 'peak_power', label: 'Potência de pico', unit: 'W' },
    { key: 'impedance', label: 'Impedância', unit: 'Ω' },
    { key: 'sensitivity', label: 'Sensibilidade', unit: 'dB' },
    { key: 'freq_response', label: 'Resposta de frequência', unit: 'Hz' },
    { key: 'mount_depth', label: 'Profundidade de instalação', unit: 'mm' },
    { key: 'mount_dim', label: 'Dimensões de montagem', unit: 'mm' },
  ],
  pneus: [
    { key: 'width', label: 'Largura', unit: 'mm' },
    { key: 'aspect_ratio', label: 'Perfil', unit: '%' },
    { key: 'rim_diameter', label: 'Aro', unit: 'pol' },
    { key: 'load_index', label: 'Índice de carga', unit: '' },
    { key: 'speed_rating', label: 'Índice de velocidade', unit: '' },
    { key: 'label_info', label: 'Etiqueta (Inmetro)', unit: '' },
  ],
  rodas: [
    { key: 'diameter', label: 'Diâmetro (aro)', unit: 'pol' },
    { key: 'width', label: 'Tala (largura)', unit: 'pol' },
    { key: 'bolt_pattern', label: 'Furação', unit: 'mm' },
    { key: 'offset', label: 'Offset (ET)', unit: 'mm' },
    { key: 'center_bore', label: 'Furo central', unit: 'mm' },
    { key: 'load_rating', label: 'Capacidade de carga', unit: 'kg' },
    { key: 'material', label: 'Material', unit: '' },
  ],
  iluminacao: [
    { key: 'tech', label: 'Tecnologia (halógena/LED)', unit: '' },
    { key: 'voltage', label: 'Tensão', unit: 'V' },
    { key: 'power', label: 'Potência', unit: 'W' },
    { key: 'socket', label: 'Conector / encaixe', unit: '' },
    { key: 'color_temp', label: 'Temperatura de cor', unit: 'K' },
    { key: 'legal', label: 'Conformidade legal (CONTRAN)', unit: '' },
  ],
  mecanica: [
    { key: 'part_number', label: 'Código da peça (fabricante)', unit: '' },
    { key: 'oem_ref', label: 'Referência OEM (verificada)', unit: '' },
    { key: 'dimensions', label: 'Dimensões', unit: 'mm' },
    { key: 'material', label: 'Material', unit: '' },
    { key: 'application', label: 'Aplicação', unit: '' },
    { key: 'vehicle_compat', label: 'Compatibilidade confirmada', unit: '' },
  ],
};

export function createSpecsFromTemplate(templateKey: keyof typeof SPEC_TEMPLATES): ProductSpec[] {
  return (SPEC_TEMPLATES[templateKey] ?? []).map((def) => ({
    id: uid(),
    key: def.key,
    label: def.label,
    value: '',
    unit: def.unit,
  }));
}

export function isSafetySensitiveCategory(categoryValue: string | undefined): boolean {
  if (!categoryValue) return false;
  return !!PRODUCT_CATEGORIES.find((c) => c.value === categoryValue)?.safetySensitive;
}
