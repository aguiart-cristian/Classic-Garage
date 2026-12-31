import type {
  AreaGroup,
  Compatibility,
  Difficulty,
  ExpenseCategory,
  InspectionStatus,
  MaintenanceType,
  MediaPhase,
  PaymentStatus,
  PreferenceKey,
  Priority,
  ProjectStatus,
  ProjectType,
  PurchaseStatus,
  RecArea,
  RecKind,
  RecSource,
  RecStatus,
  ReminderSource,
  ConditionLevel,
  ProjectPhase,
} from '../types';

export interface Option<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  tone?: Tone;
  icon?: string;
}

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent' | 'purple' | 'muted';

export function labelOf<T extends string>(options: Option<T>[], value: T | '' | null | undefined): string {
  return options.find((o) => o.value === value)?.label ?? '—';
}
export function toneOf<T extends string>(options: Option<T>[], value: T | '' | null | undefined): Tone {
  return options.find((o) => o.value === value)?.tone ?? 'neutral';
}

/* Inspeção ------------------------------------------------------------ */

export const INSPECTION_STATUS: Option<InspectionStatus>[] = [
  { value: 'nao-avaliado', label: 'Ainda não avaliado', tone: 'muted', hint: 'Você ainda não verificou este item.' },
  { value: 'bom', label: 'Original e em bom estado', tone: 'success' },
  { value: 'limpeza', label: 'Precisa de limpeza', tone: 'info' },
  { value: 'inspecionar', label: 'Precisa de inspeção', tone: 'warning', hint: 'Algo parece estranho e precisa ser verificado melhor (de preferência por um profissional).' },
  { value: 'manutencao', label: 'Precisa de manutenção', tone: 'warning' },
  { value: 'reparo', label: 'Precisa de reparo', tone: 'danger' },
  { value: 'substituir', label: 'Precisa ser substituído', tone: 'danger' },
  { value: 'ausente', label: 'Ausente / faltando', tone: 'danger' },
  { value: 'personalizar', label: 'Quero personalizar', tone: 'purple' },
  { value: 'instalar', label: 'Quero instalar', tone: 'purple' },
  { value: 'em-andamento', label: 'Em andamento', tone: 'accent' },
  { value: 'concluido', label: 'Concluído', tone: 'success' },
  { value: 'nao-aplicavel', label: 'Não se aplica', tone: 'muted', hint: 'O carro não possui este item (ex.: opcional de outra versão).' },
];

/** Status que indicam um problema / pendência de restauração. */
export const ISSUE_STATUSES: InspectionStatus[] = ['limpeza', 'inspecionar', 'manutencao', 'reparo', 'substituir', 'ausente'];
/** Status que indicam desejo de melhoria (não é defeito). */
export const WISH_STATUSES: InspectionStatus[] = ['personalizar', 'instalar'];
/** Status considerados "avaliado". */
export const EVALUATED = (s: InspectionStatus) => s !== 'nao-avaliado';
/** Status considerados resolvidos / sem pendência. */
export const OK_STATUSES: InspectionStatus[] = ['bom', 'concluido', 'nao-aplicavel'];

export const PRIORITY: Option<Priority>[] = [
  { value: 'critica', label: 'Crítica', tone: 'danger', hint: 'Segurança imediata ou problema mecânico sério.' },
  { value: 'alta', label: 'Alta', tone: 'warning', hint: 'Reparo ou manutenção importante.' },
  { value: 'media', label: 'Média', tone: 'info', hint: 'Melhoria útil.' },
  { value: 'baixa', label: 'Baixa', tone: 'neutral', hint: 'Estética ou opcional.' },
  { value: 'futura', label: 'Futura', tone: 'purple', hint: 'Personalização de longo prazo.' },
];
export const PRIORITY_RANK: Record<Priority, number> = { critica: 0, alta: 1, media: 2, baixa: 3, futura: 4 };

export const AREA_GROUPS: Option<AreaGroup>[] = [
  { value: 'exterior', label: 'Exterior', icon: 'car' },
  { value: 'interior', label: 'Interior', icon: 'seat' },
  { value: 'mecanica', label: 'Mecânica', icon: 'engine' },
  { value: 'eletrica', label: 'Elétrica', icon: 'bolt' },
  { value: 'seguranca', label: 'Segurança (freios, rodas, suspensão)', icon: 'shield' },
  { value: 'conforto', label: 'Conforto e tecnologia', icon: 'snow' },
  { value: 'documentacao', label: 'Documentação', icon: 'doc' },
];

export const CONDITION: Option<ConditionLevel>[] = [
  { value: '', label: 'Não informado', tone: 'muted' },
  { value: 'excelente', label: 'Excelente', tone: 'success' },
  { value: 'bom', label: 'Bom', tone: 'success' },
  { value: 'regular', label: 'Regular', tone: 'warning' },
  { value: 'ruim', label: 'Ruim', tone: 'danger' },
  { value: 'critico', label: 'Crítico', tone: 'danger' },
];

export const PROJECT_PHASE: Option<ProjectPhase>[] = [
  { value: '', label: 'Não definido', tone: 'muted' },
  { value: 'avaliacao', label: 'Avaliação inicial', tone: 'info' },
  { value: 'restauracao', label: 'Em restauração', tone: 'warning' },
  { value: 'manutencao', label: 'Manutenção em dia', tone: 'success' },
  { value: 'personalizacao', label: 'Personalização', tone: 'purple' },
  { value: 'concluido', label: 'Projeto concluído', tone: 'success' },
  { value: 'pausado', label: 'Pausado', tone: 'muted' },
];

/* Projeto ------------------------------------------------------------- */

export const PROJECT_STATUS: Option<ProjectStatus>[] = [
  { value: 'quero-fazer', label: 'Quero fazer', tone: 'neutral' },
  { value: 'pesquisando', label: 'Pesquisando opções', tone: 'info' },
  { value: 'aguardando-orcamento', label: 'Aguardando orçamento', tone: 'warning' },
  { value: 'planejado-futuro', label: 'Planejado para o futuro', tone: 'purple' },
  { value: 'aguardando-compra', label: 'Aguardando compra', tone: 'warning' },
  { value: 'aguardando-instalacao', label: 'Aguardando instalação', tone: 'warning' },
  { value: 'em-andamento', label: 'Em andamento', tone: 'accent' },
  { value: 'concluido', label: 'Concluído', tone: 'success' },
  { value: 'desisti', label: 'Desisti', tone: 'muted' },
];
export const OPEN_PROJECT_STATUSES: ProjectStatus[] = [
  'quero-fazer',
  'pesquisando',
  'aguardando-orcamento',
  'planejado-futuro',
  'aguardando-compra',
  'aguardando-instalacao',
  'em-andamento',
];

export const PROJECT_TYPE: Option<ProjectType>[] = [
  { value: 'reparo', label: 'Reparo', icon: 'wrench' },
  { value: 'substituicao', label: 'Substituição', icon: 'swap' },
  { value: 'manutencao', label: 'Manutenção', icon: 'oil' },
  { value: 'acessorio', label: 'Novo acessório', icon: 'plus' },
  { value: 'personalizacao', label: 'Personalização', icon: 'brush' },
  { value: 'mecanica', label: 'Melhoria mecânica', icon: 'engine' },
  { value: 'interior', label: 'Melhoria interna', icon: 'seat' },
  { value: 'exterior', label: 'Melhoria externa', icon: 'car' },
  { value: 'tecnologia', label: 'Tecnologia / multimídia', icon: 'screen' },
  { value: 'compra-futura', label: 'Compra futura', icon: 'cart' },
];
/** Tipos que representam restauração/manutenção (necessário) vs. upgrade (opcional). */
export const RESTORATION_TYPES: ProjectType[] = ['reparo', 'substituicao', 'manutencao'];
export const UPGRADE_TYPES: ProjectType[] = ['acessorio', 'personalizacao', 'mecanica', 'interior', 'exterior', 'tecnologia', 'compra-futura'];

/* Recomendações ------------------------------------------------------- */

export const REC_AREA: Option<RecArea>[] = [
  { value: 'seguranca', label: 'Segurança', icon: 'shield' },
  { value: 'manutencao', label: 'Manutenção', icon: 'oil' },
  { value: 'multimidia', label: 'Multimídia e tecnologia', icon: 'screen' },
  { value: 'som', label: 'Som automotivo', icon: 'speaker' },
  { value: 'interior', label: 'Interior', icon: 'seat' },
  { value: 'exterior', label: 'Exterior', icon: 'car' },
  { value: 'motor', label: 'Motor e desempenho', icon: 'engine' },
  { value: 'suspensao-freios', label: 'Suspensão, freios e dirigibilidade', icon: 'disc' },
  { value: 'conforto', label: 'Conforto e conveniência', icon: 'snow' },
  { value: 'protecao', label: 'Proteção e conservação', icon: 'sparkle' },
  { value: 'outro', label: 'Outros', icon: 'dots' },
];

export const REC_STATUS: Option<RecStatus>[] = [
  { value: 'nova', label: 'Nova', tone: 'accent' },
  { value: 'salva', label: 'Salva para depois', tone: 'info' },
  { value: 'aprovada', label: 'Aprovada', tone: 'success' },
  { value: 'rejeitada', label: 'Rejeitada', tone: 'muted' },
];

export const REC_KIND: Option<RecKind>[] = [
  { value: 'necessaria', label: 'Manutenção / reparo necessário', tone: 'warning' },
  { value: 'opcional', label: 'Melhoria opcional', tone: 'purple' },
];

export const REC_SOURCE: Option<RecSource>[] = [
  { value: 'ia', label: 'Sugerida pela IA', tone: 'accent' },
  { value: 'catalogo', label: 'Catálogo de ideias', tone: 'info' },
  { value: 'manual', label: 'Adicionada por você', tone: 'neutral' },
  { value: 'regra', label: 'Alerta da inspeção', tone: 'warning' },
];

export const COMPATIBILITY: Option<Compatibility>[] = [
  { value: 'confirmado', label: 'Compatível (confirmado)', tone: 'success' },
  { value: 'provavel', label: 'Provavelmente compatível', tone: 'info' },
  { value: 'verificar', label: 'Requer verificação', tone: 'warning' },
  { value: 'incompativel', label: 'Não compatível', tone: 'danger' },
  { value: 'nao-aplicavel', label: 'Não aplicável', tone: 'muted' },
];

export const DIFFICULTY: Option<Difficulty>[] = [
  { value: '', label: 'Não informada', tone: 'muted' },
  { value: 'facil', label: 'Fácil (faça você mesmo)', tone: 'success' },
  { value: 'moderada', label: 'Moderada', tone: 'info' },
  { value: 'dificil', label: 'Difícil', tone: 'warning' },
  { value: 'profissional', label: 'Exige profissional', tone: 'danger' },
];

/* Compras ------------------------------------------------------------- */

export const PURCHASE_STATUS: Option<PurchaseStatus>[] = [
  { value: 'pesquisando', label: 'Pesquisando', tone: 'info' },
  { value: 'desejado', label: 'Interessado', tone: 'neutral' },
  { value: 'verificar-compatibilidade', label: 'Aguardando compatibilidade', tone: 'warning' },
  { value: 'aguardando-orcamento', label: 'Aguardando orçamento', tone: 'warning' },
  { value: 'escolhido', label: 'Selecionado', tone: 'accent' },
  { value: 'aguardando', label: 'Aguardando compra', tone: 'warning' },
  { value: 'comprado', label: 'Comprado', tone: 'success' },
  { value: 'instalado', label: 'Instalado', tone: 'success' },
  { value: 'desistido', label: 'Descartado', tone: 'muted' },
];
export const OPEN_PURCHASE_STATUSES: PurchaseStatus[] = [
  'pesquisando',
  'desejado',
  'verificar-compatibilidade',
  'aguardando-orcamento',
  'escolhido',
  'aguardando',
];

/* Financeiro ---------------------------------------------------------- */

export const EXPENSE_CATEGORY: Option<ExpenseCategory>[] = [
  { value: 'pecas', label: 'Peças', icon: 'gear' },
  { value: 'acessorios', label: 'Acessórios', icon: 'plus' },
  { value: 'mao-de-obra', label: 'Mão de obra', icon: 'wrench' },
  { value: 'reparos', label: 'Reparos', icon: 'tool' },
  { value: 'manutencao', label: 'Manutenção', icon: 'oil' },
  { value: 'combustivel', label: 'Combustível', icon: 'oil' },
  { value: 'instalacao', label: 'Instalações', icon: 'plug' },
  { value: 'personalizacao', label: 'Personalização', icon: 'brush' },
  { value: 'limpeza', label: 'Produtos de limpeza', icon: 'sparkle' },
  { value: 'ferramentas', label: 'Ferramentas', icon: 'tool' },
  { value: 'documentacao', label: 'Documentação e taxas', icon: 'doc' },
  { value: 'outros', label: 'Outros', icon: 'dots' },
];

export const PAYMENT_STATUS: Option<PaymentStatus>[] = [
  { value: 'pago', label: 'Pago', tone: 'success' },
  { value: 'parcial', label: 'Parcialmente pago', tone: 'info' },
  { value: 'pendente', label: 'Pendente', tone: 'warning' },
  { value: 'parcelado', label: 'Parcelado (em andamento)', tone: 'info' },
  { value: 'orcamento', label: 'Orçamento (ainda não gasto)', tone: 'muted' },
];

export const ACCOUNT_TYPES: Option<'corrente' | 'dinheiro' | 'poupanca' | 'investimento'>[] = [
  { value: 'corrente', label: 'Conta corrente / banco', icon: 'money' },
  { value: 'dinheiro', label: 'Carteira / dinheiro', icon: 'money' },
  { value: 'poupanca', label: 'Poupança / reserva', icon: 'shield' },
  { value: 'investimento', label: 'Investimentos', icon: 'chart' },
];

export const OPERATION_KINDS: Option<'expense' | 'income' | 'transfer' | 'adjustment' | 'card-payment'>[] = [
  { value: 'expense', label: 'Despesa', tone: 'danger' },
  { value: 'income', label: 'Receita', tone: 'success' },
  { value: 'transfer', label: 'Transferência', tone: 'info' },
  { value: 'adjustment', label: 'Ajuste de saldo', tone: 'warning' },
  { value: 'card-payment', label: 'Pagamento de fatura', tone: 'purple' },
];

/* Manutenção ---------------------------------------------------------- */

export const MAINTENANCE_TYPE: Option<MaintenanceType>[] = [
  { value: 'troca-oleo', label: 'Óleo do motor', icon: 'oil' },
  { value: 'filtro-oleo', label: 'Filtro de óleo', icon: 'filter' },
  { value: 'filtro-ar', label: 'Filtro de ar', icon: 'filter' },
  { value: 'filtro-combustivel', label: 'Filtro de combustível', icon: 'filter' },
  { value: 'filtro-cabine', label: 'Filtro de cabine (ar interno)', icon: 'filter' },
  { value: 'filtros', label: 'Filtros (conjunto)', icon: 'filter' },
  { value: 'pneus', label: 'Pneus', icon: 'tire' },
  { value: 'freios', label: 'Freios', icon: 'disc' },
  { value: 'suspensao', label: 'Suspensão', icon: 'spring' },
  { value: 'bateria', label: 'Bateria', icon: 'battery' },
  { value: 'arrefecimento', label: 'Arrefecimento (radiador)', icon: 'thermo' },
  { value: 'direcao', label: 'Direção', icon: 'steering' },
  { value: 'ar-condicionado', label: 'Ar-condicionado (se equipado)', icon: 'snow' },
  { value: 'motor', label: 'Motor', icon: 'engine' },
  { value: 'eletrica', label: 'Sistema elétrico', icon: 'bolt' },
  { value: 'cambio', label: 'Câmbio e embreagem', icon: 'gearshift' },
  { value: 'alinhamento', label: 'Alinhamento e balanceamento', icon: 'target' },
  { value: 'revisao', label: 'Manutenção geral / revisão', icon: 'check' },
  { value: 'outro', label: 'Outro componente / serviço', icon: 'dots' },
];

export const REMINDER_SOURCE: Option<ReminderSource>[] = [
  { value: 'dono', label: 'Definido por mim', tone: 'neutral', hint: 'Intervalo escolhido por você.' },
  { value: 'fabricante', label: 'Manual do fabricante', tone: 'info', hint: 'Use somente se você conferiu no manual do proprietário. Anote a página/seção.' },
  { value: 'mecanico', label: 'Indicação do mecânico', tone: 'accent', hint: 'Intervalo recomendado pela sua oficina de confiança.' },
];

/* Mídia --------------------------------------------------------------- */

export const MEDIA_PHASE: Option<MediaPhase>[] = [
  { value: 'geral', label: 'Geral', tone: 'neutral' },
  { value: 'original', label: 'Condição original', tone: 'info' },
  { value: 'antes', label: 'Antes', tone: 'warning' },
  { value: 'durante', label: 'Durante o serviço', tone: 'accent' },
  { value: 'depois', label: 'Depois', tone: 'success' },
];

export const MEDIA_TAGS: Option<import('../types').MediaTag>[] = [
  { value: 'frente', label: 'Frente', tone: 'neutral' },
  { value: 'traseira', label: 'Traseira', tone: 'neutral' },
  { value: 'lateral', label: 'Lateral', tone: 'neutral' },
  { value: 'motor', label: 'Motor', tone: 'info' },
  { value: 'interior', label: 'Interior', tone: 'info' },
  { value: 'avaria', label: 'Avaria', tone: 'danger' },
  { value: 'nota-fiscal', label: 'Nota fiscal', tone: 'warning' },
  { value: 'peca-nova', label: 'Peça nova', tone: 'success' },
];

/* Preferências -------------------------------------------------------- */

export const PREFERENCES: Option<PreferenceKey>[] = [
  { value: 'original', label: 'Aparência original', hint: 'Manter o visual de fábrica.' },
  { value: 'sutil', label: 'Personalização discreta', hint: 'Mudanças leves e de bom gosto.' },
  { value: 'esportivo', label: 'Visual mais esportivo' },
  { value: 'conforto', label: 'Mais conforto' },
  { value: 'tecnologia', label: 'Mais tecnologia' },
  { value: 'audio', label: 'Som melhor' },
  { value: 'desempenho', label: 'Melhor desempenho', hint: 'Sempre depois de garantir a saúde mecânica.' },
  { value: 'originalidade', label: 'Preservar a originalidade', hint: 'Evitar modificações irreversíveis.' },
  { value: 'equilibrado', label: 'Melhorias equilibradas' },
];

/* Equipamentos -------------------------------------------------------- */

/** Lista de equipamentos que o dono pode marcar como existente / ausente. */
export const EQUIPMENT: Option[] = [
  { value: 'ar-condicionado', label: 'Ar-condicionado' },
  { value: 'direcao-hidraulica', label: 'Direção hidráulica', hint: 'Deixa o volante mais leve.' },
  { value: 'vidros-eletricos-dianteiros', label: 'Vidros elétricos dianteiros' },
  { value: 'vidros-eletricos-traseiros', label: 'Vidros elétricos traseiros' },
  { value: 'travas-eletricas', label: 'Travas elétricas (trava central)' },
  { value: 'alarme', label: 'Alarme' },
  { value: 'controle-remoto', label: 'Chave com controle remoto' },
  { value: 'radio', label: 'Rádio / som' },
  { value: 'multimidia', label: 'Central multimídia' },
  { value: 'bluetooth', label: 'Bluetooth' },
  { value: 'usb', label: 'Entrada USB' },
  { value: 'alto-falantes-dianteiros', label: 'Alto-falantes dianteiros' },
  { value: 'alto-falantes-traseiros', label: 'Alto-falantes traseiros' },
  { value: 'camera-re', label: 'Câmera de ré' },
  { value: 'sensor-estacionamento', label: 'Sensor de estacionamento' },
  { value: 'abs', label: 'Freios ABS', hint: 'Impede o travamento das rodas em frenagens fortes.' },
  { value: 'airbag', label: 'Airbags frontais' },
  { value: 'rodas-liga', label: 'Rodas de liga leve' },
  { value: 'calotas', label: 'Calotas' },
  { value: 'farol-neblina', label: 'Faróis de neblina' },
  { value: 'insulfilm', label: 'Película (insulfilm)' },
  { value: 'desembacador-traseiro', label: 'Desembaçador traseiro' },
  { value: 'banco-bipartido', label: 'Banco traseiro rebatível' },
  { value: 'retrovisores-eletricos', label: 'Retrovisores elétricos' },
  { value: 'cabos-vela', label: 'Cabos de vela' },
];
