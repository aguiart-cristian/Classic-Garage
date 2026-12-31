/**
 * Modelo de dados do Classic Garage.
 * Todos os registros ficam no IndexedDB do próprio dispositivo.
 * Todos os valores monetários são armazenados como INTEIROS em centavos de BRL (ex.: R$ 12,34 = 1234).
 */

export type ID = string;
export type Cents = number; // inteiro seguro em centavos de Real (BRL)
export type ISODate = string; // 'AAAA-MM-DD'
export type ISODateTime = string; // ISO completo

export interface SchemaMeta {
  key: 'schema';
  version: number;
  moneyUnit: 'cents';
  migratedFrom: number;
  migratedAt: ISODateTime;
  convertedRecords: number;
  warnings: string[];
}

export interface BaseRecord {
  id: ID;
  vehicleId: ID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/* ------------------------------------------------------------------ */
/* Veículo                                                             */
/* ------------------------------------------------------------------ */

export type ConditionLevel = '' | 'excelente' | 'bom' | 'regular' | 'ruim' | 'critico';
export type ProjectPhase = '' | 'avaliacao' | 'restauracao' | 'manutencao' | 'personalizacao' | 'concluido' | 'pausado';
export type VehicleTransmissionType = 'manual' | 'automatic';
export type TimingSystemType = 'belt' | 'chain';

export interface VehicleEquipmentFlags {
  hasAC: boolean;
  hasFrontPowerWindows: boolean;
  hasRearPowerWindows: boolean;
  hasPowerLocks: boolean;
  hasRemoteControl: boolean;
  hasAlarm: boolean;
  hasABS: boolean;
  hasUsbCharger: boolean;
  hasFoldingRearSeat: boolean;
  hasHubcaps: boolean;
  hasSparkPlugWires: boolean;
}

/** Single source of truth record stored in the `vehicleEquipment` IndexedDB store (1:1 with vehicle). */
export interface VehicleEquipmentRecord {
  /** Matches vehicleId (1:1 per vehicle). */
  id: ID;
  vehicleId: ID;
  flags: VehicleEquipmentFlags;
  updatedAt: ISODateTime;
}

/** Perfil técnico e de equipamentos usado para adaptar o checklist de inspeção a cada carro. */
export interface VehicleProfile {
  id: ID;
  nickname?: string;
  brand: string;
  model: string;
  version: string;
  year: number | null;
  engine: string;
  fuel: string;
  transmission: VehicleTransmissionType;
  timingSystem: TimingSystemType;
  equipment: VehicleEquipmentFlags;
  summary?: string;
  createdAt: ISODateTime;
}

export interface CarLookupResult {
  brand: string;
  model: string;
  version: string;
  year: number | null;
  engine: string;
  fuel: string;
  transmission: VehicleTransmissionType;
  timingSystem: TimingSystemType;
  equipment: VehicleEquipmentFlags;
  summary: string;
}

export interface CarLookupResponse {
  fallbackManual: boolean;
  reason?: string;
  httpStatus?: number;
  cached?: boolean;
  source?: 'local-cache' | 'server-cache' | 'api' | 'manual';
  data?: CarLookupResult;
}

export interface Vehicle {
  id: ID;
  /** Apelido opcional dado pelo dono (ex.: "Classic do dia a dia"). */
  nickname?: string;
  make: string;
  model: string;
  year: number | null;
  modelYear: number | null;
  version: string;
  engine: string;
  fuel: string;
  transmission: string;
  timingSystem?: TimingSystemType;
  color: string;
  plate: string;
  vin: string;
  renavam: string;
  mileage: number | null;
  purchaseDate: ISODate | '';
  purchaseValue: Cents | null;
  condition: ConditionLevel;
  projectPhase: ProjectPhase;
  notes: string;
  /** Equipamentos que o dono confirmou existir no carro (ex.: 'ar-condicionado'). */
  equipment: string[];
  /** Equipamentos que o dono confirmou NÃO existir. */
  missingEquipment: string[];
  /** Mapa booleano detalhado de equipamentos usados no filtro dinâmico do checklist. */
  equipmentProfile?: VehicleEquipmentFlags;
  /** Resumo informativo retornado na pesquisa técnica (se usado). */
  lookupSummary?: string;
  /** Indica se o perfil técnico/equipamentos já passou pela tela de confirmação. */
  profileConfirmed?: boolean;
  /** Ficha rápida de manutenção/oficina editável pelo dono (óleo, pneus, palhetas, lâmpadas...). */
  workshopSpecs?: VehicleWorkshopSpecs;
  mainPhotoId: ID | null;
  /** Campos confirmados pelo dono (versão, motor...), para a IA saber o que é fato. */
  confirmed: Record<string, boolean>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/* ------------------------------------------------------------------ */
/* Inspeção                                                            */
/* ------------------------------------------------------------------ */

export type InspectionStatus =
  | 'nao-avaliado'
  | 'bom'
  | 'limpeza'
  | 'inspecionar'
  | 'manutencao'
  | 'reparo'
  | 'substituir'
  | 'ausente'
  | 'personalizar'
  | 'instalar'
  | 'em-andamento'
  | 'concluido'
  | 'nao-aplicavel';

export type Priority = 'critica' | 'alta' | 'media' | 'baixa' | 'futura';

/** Grupo usado nos indicadores do painel. */
export type AreaGroup = 'exterior' | 'interior' | 'mecanica' | 'eletrica' | 'seguranca' | 'conforto' | 'documentacao';

export interface InspectionCategory extends BaseRecord {
  key: string;
  name: string;
  description: string;
  icon: string;
  group: AreaGroup;
  order: number;
  custom: boolean;
}

export type InspectionHistoryKind =
  | 'status'
  | 'diagnostico'
  | 'prioridade'
  | 'observacao'
  | 'descricao'
  | 'conclusao'
  | 'midia-adicionada'
  | 'midia-removida';

export interface InspectionHistoryEntry {
  id: ID;
  at: ISODateTime;
  kind: InspectionHistoryKind;
  summary: string;
}

export interface InspectionItem extends BaseRecord {
  categoryId: ID;
  name: string;
  /** Explicação curta para leigos. */
  hint: string;
  /** Item que só existe em algumas versões ("se equipado"). */
  conditional: boolean;
  status: InspectionStatus;
  /** Condições técnicas específicas selecionadas para este item (opção 1 = íntegro; demais = defeitos/desgastes). */
  diagnostics?: string[];
  priority: Priority | '';
  description: string;
  notes: string;
  inspectedAt: ISODate | '';
  completedAt?: ISODate | '';
  estimatedCost: Cents | null;
  actualCost: Cents | null;
  order: number;
  custom: boolean;
  history?: InspectionHistoryEntry[];
}

/* ------------------------------------------------------------------ */
/* Projeto / tarefas                                                   */
/* ------------------------------------------------------------------ */

export type ProjectStatus =
  | 'quero-fazer'
  | 'pesquisando'
  | 'aguardando-orcamento'
  | 'planejado-futuro'
  | 'aguardando-compra'
  | 'aguardando-instalacao'
  | 'em-andamento'
  | 'concluido'
  | 'desisti';

export type ProjectType =
  | 'reparo'
  | 'substituicao'
  | 'manutencao'
  | 'acessorio'
  | 'personalizacao'
  | 'mecanica'
  | 'interior'
  | 'exterior'
  | 'tecnologia'
  | 'compra-futura';

export interface ProjectItem extends BaseRecord {
  title: string;
  description: string;
  type: ProjectType;
  /** Categoria de inspeção / área do carro (id da categoria) — opcional. */
  categoryId: ID | '';
  priority: Priority;
  status: ProjectStatus;
  estimatedCost: Cents | null;
  actualCost: Cents | null;
  plannedDate: ISODate | '';
  completedAt: ISODate | '';
  notes: string;
  order: number;
  dependsOn: ID[];
  inspectionItemIds: ID[];
  recommendationIds: ID[];
  maintenanceIds?: ID[];
  parentId?: ID | '';
  supplier?: string;
  links?: string;
}

/* ------------------------------------------------------------------ */
/* Recomendações                                                       */
/* ------------------------------------------------------------------ */

export type RecArea =
  | 'multimidia'
  | 'som'
  | 'interior'
  | 'exterior'
  | 'motor'
  | 'suspensao-freios'
  | 'conforto'
  | 'protecao'
  | 'seguranca'
  | 'manutencao'
  | 'outro';

export type Compatibility = 'confirmado' | 'provavel' | 'verificar' | 'incompativel' | 'nao-aplicavel';
export type Difficulty = '' | 'facil' | 'moderada' | 'dificil' | 'profissional';
export type RecStatus = 'nova' | 'salva' | 'aprovada' | 'rejeitada';
export type RecKind = 'necessaria' | 'opcional';
export type RecSource = 'ia' | 'catalogo' | 'manual' | 'regra';

export interface ProductSuggestion {
  id: ID;
  name: string;
  brand: string;
  model: string;
  estimatedPrice: Cents | null;
  priceNote: string;
  compatibility: Compatibility;
  adaptations: string;
  difficulty: Difficulty;
  benefits: string;
  url: string;
  source: string;
}

export interface Recommendation extends BaseRecord {
  title: string;
  description: string;
  reason: string;
  benefits: string;
  estimatedCostText: string;
  estimatedCostMin: Cents | null;
  estimatedCostMax: Cents | null;
  difficulty: Difficulty;
  compatibility: Compatibility;
  compatibilityNotes: string;
  disadvantages: string;
  safety: string;
  legalNotes: string;
  priority: Priority;
  kind: RecKind;
  area: RecArea;
  nextStep: string;
  status: RecStatus;
  source: RecSource;
  catalogKey: string;
  aiModel: string;
  products: ProductSuggestion[];
  inspectionItemIds: ID[];
  notes: string;
}

/* ------------------------------------------------------------------ */
/* Compras / lista de desejos                                          */
/* ------------------------------------------------------------------ */

export type PurchaseStatus =
  | 'pesquisando'
  | 'desejado'
  | 'verificar-compatibilidade'
  | 'aguardando-orcamento'
  | 'escolhido'
  | 'aguardando'
  | 'comprado'
  | 'instalado'
  | 'desistido';

export interface ProductSpec {
  id: ID;
  key: string;
  label: string;
  value: string;
  unit: string;
}

export interface PriceObservation {
  id: ID;
  price: Cents;
  shippingCost: Cents | null;
  store: string;
  date: ISODate;
  url: string;
  notes: string;
  source: 'manual' | 'online';
}

export interface ProductCategory extends BaseRecord {
  name: string;
}

export interface ProductComparison extends BaseRecord {
  title: string;
  productIds: ID[];
  projectItemId: ID | '';
  notes: string;
}

export interface Purchase extends BaseRecord {
  /** Agrupa opções do mesmo upgrade (ex.: "Central multimídia"). */
  group: string;
  optionLabel: string;
  name: string;
  brand: string;
  model: string;
  manufacturer?: string;
  sku?: string;
  category?: string;
  description: string;
  features: string;
  pros: string;
  cons: string;
  price: Cents | null;
  originalPrice?: Cents | null;
  shippingCost?: Cents | null;
  extraCost?: Cents | null;
  priceDate?: ISODate | '';
  priceNotes?: string;
  priceSource?: 'manual' | 'online';
  store: string;
  url: string;
  warranty?: string;
  compatibility: Compatibility;
  compatibilitySource?: 'fabricante' | 'vendedor' | 'dono' | '';
  compatibilityVerifiedAt?: ISODate | '';
  adaptations: string;
  requiredModifications?: string;
  limitations?: string;
  priority: Priority;
  plannedDate: ISODate | '';
  status: PurchaseStatus;
  chosen: boolean;
  decisionReason?: string;
  specs?: ProductSpec[];
  priceHistory?: PriceObservation[];
  recommendationId: ID | '';
  projectItemId: ID | '';
  maintenanceId?: ID | '';
  expenseId?: ID | '';
  notes: string;
}

/* ------------------------------------------------------------------ */
/* Financeiro                                                          */
/* ------------------------------------------------------------------ */

export type ExpenseCategory =
  | 'pecas'
  | 'acessorios'
  | 'mao-de-obra'
  | 'reparos'
  | 'manutencao'
  | 'combustivel'
  | 'instalacao'
  | 'personalizacao'
  | 'limpeza'
  | 'ferramentas'
  | 'documentacao'
  | 'outros';

export type PaymentStatus = 'pago' | 'pendente' | 'parcial' | 'parcelado' | 'orcamento';
export type OperationKind = 'expense' | 'income' | 'transfer' | 'adjustment' | 'card-payment';

export type FinanceAccountType = 'corrente' | 'dinheiro' | 'poupanca' | 'investimento';

export interface FinanceAccount extends BaseRecord {
  name: string;
  type: FinanceAccountType;
  institution: string;
  description: string;
  color: string;
  openingBalance: Cents;
  archived: boolean;
}

export interface FinanceCategory extends BaseRecord {
  name: string;
  kind: 'despesa' | 'receita';
  color: string;
  icon: string;
  budgetMonthly: Cents | null;
  archived: boolean;
}

export interface CreditCard extends BaseRecord {
  name: string;
  issuer: string;
  /** Somente os 4 últimos dígitos (opcional). Nunca armazenar número completo ou CVV. */
  lastFour: string;
  creditLimit: Cents;
  closingDay: number;
  dueDay: number;
  accountId: ID | '';
  color: string;
  archived: boolean;
}

export interface CreditInvoice extends BaseRecord {
  cardId: ID;
  month: string; // 'AAAA-MM'
  closingDate: ISODate;
  dueDate: ISODate;
  notes: string;
}

export type RecurringFrequency = 'mensal' | 'semanal' | 'anual';

export interface RecurringOperation extends BaseRecord {
  description: string;
  kind: 'expense' | 'income';
  amount: Cents;
  accountId: ID | '';
  category: ExpenseCategory;
  categoryId: ID | '';
  frequency: RecurringFrequency;
  nextDate: ISODate;
  lastGeneratedDate: ISODate | '';
  active: boolean;
  notes: string;
}

/**
 * Lançamento financeiro canônico (único livro-razão).
 * Compatível com registros v1/v2 de despesas (campos novos são opcionais).
 * `amount` é sempre em centavos inteiros de BRL (pode ser negativo apenas em `adjustment`).
 */
export interface Expense extends BaseRecord {
  kind?: OperationKind;
  description: string;
  category: ExpenseCategory;
  categoryId?: ID | '';
  accountId?: ID | '';
  /** Conta de destino quando `kind === 'transfer'`. */
  toAccountId?: ID | '';
  transferId?: ID | '';
  date: ISODate;
  dueDate?: ISODate | '';
  paidDate?: ISODate | '';
  amount: Cents;
  /** Valor já pago quando `paymentStatus === 'parcial'`. */
  paidAmount?: Cents | null;
  paymentStatus: PaymentStatus;
  installments: number | null;
  installmentNumber?: number | null;
  installmentGroupId?: ID | '';
  cardId?: ID | '';
  invoiceMonth?: string;
  isCardPurchase?: boolean;
  recurringId?: ID | '';
  store: string;
  notes: string;
  projectItemId: ID | '';
  purchaseId: ID | '';
  maintenanceId: ID | '';
  inspectionItemId?: ID | '';
  fuelLogId?: ID | '';
}

/* ------------------------------------------------------------------ */
/* Manutenção                                                          */
/* ------------------------------------------------------------------ */

export type MaintenanceType =
  | 'troca-oleo'
  | 'filtro-oleo'
  | 'filtro-ar'
  | 'filtro-combustivel'
  | 'filtro-cabine'
  | 'filtros'
  | 'pneus'
  | 'freios'
  | 'suspensao'
  | 'bateria'
  | 'arrefecimento'
  | 'direcao'
  | 'ar-condicionado'
  | 'motor'
  | 'eletrica'
  | 'cambio'
  | 'alinhamento'
  | 'revisao'
  | 'outro';

export type MaintenanceStatus = 'concluida' | 'planejada';

export interface MaintenanceRecord extends BaseRecord {
  type: MaintenanceType;
  component?: string;
  status?: MaintenanceStatus;
  date: ISODate;
  mileage: number | null;
  description: string;
  parts: string;
  partsCost: Cents | null;
  laborCost: Cents | null;
  totalCost: Cents | null;
  provider: string;
  responsible?: string;
  warranty?: string;
  notes: string;
  reminderId: ID | '';
  inspectionItemId?: ID | '';
  projectItemId?: ID | '';
}

export type ReminderSource = 'dono' | 'fabricante' | 'mecanico';

export interface Reminder extends BaseRecord {
  title: string;
  type: MaintenanceType;
  component?: string;
  intervalKm: number | null;
  intervalMonths: number | null;
  lastDate: ISODate | '';
  lastKm: number | null;
  /** Data/km alvo manual (usado quando o dono reagenda o lembrete). */
  nextDueDate?: ISODate | '';
  nextDueKm?: number | null;
  completedAt?: ISODate | '';
  /** Quando verdadeiro, mantém o alerta ativo imediatamente até o primeiro registro de manutenção. */
  unknownHistory?: boolean;
  source: ReminderSource;
  sourceNote: string;
  active: boolean;
  notes: string;
}

/* ------------------------------------------------------------------ */
/* Mídia                                                               */
/* ------------------------------------------------------------------ */

export type MediaKind = 'image' | 'video' | 'file';
export type MediaPhase = 'geral' | 'original' | 'antes' | 'durante' | 'depois';
export type MediaTag =
  | 'frente'
  | 'traseira'
  | 'lateral'
  | 'motor'
  | 'interior'
  | 'avaria'
  | 'nota-fiscal'
  | 'peca-nova';

/** Referência de vínculo: 'tipo:id' (ex.: 'inspection:abc'). */
export type RefType = 'vehicle' | 'inspection' | 'project' | 'recommendation' | 'maintenance' | 'expense' | 'purchase' | 'analysis' | 'category';
export type RefKey = `${RefType}:${string}`;

export interface MediaRecord extends BaseRecord {
  kind: MediaKind;
  mime: string;
  name: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  description: string;
  notes?: string;
  takenAt: ISODate;
  phase: MediaPhase;
  /** Id da categoria de inspeção (área do veículo). */
  categoryId: ID | '';
  refs: RefKey[];
  hasThumb: boolean;
  /** Formato MIME da miniatura salva em `mediaThumbs` (opcional para compatibilidade com registros antigos). */
  thumbnailMime?: string;
  /** Indica se a imagem principal foi redimensionada/comprimida no envio (opcional). */
  compressed?: boolean;
  /** Etiquetas de ângulo/categoria (opcional para compatibilidade retroativa). */
  tags?: MediaTag[];
}

/** Comparação salva entre duas fotos originais (não duplica Blobs). */
export interface MediaComparison extends BaseRecord {
  title: string;
  beforeMediaId: ID;
  afterMediaId: ID;
  categoryId: ID | '';
  inspectionItemId: ID | '';
  projectItemId: ID | '';
  maintenanceId?: ID | '';
  actionItemId?: ID | '';
  notes: string;
}

export interface MediaBlob {
  id: ID;
  blob: Blob;
}

/* ------------------------------------------------------------------ */
/* Central de Análises (Dossiê Markdown)                               */
/* ------------------------------------------------------------------ */

export type AnalysisDossierCategory =
  | 'mecanica-manutencao'
  | 'personalizacao'
  | 'audio-tecnologia'
  | 'desempenho-dirigibilidade'
  | 'produtos-acessorios'
  | 'projetos-melhorias'
  | 'completa';

export type AnalysisObjective =
  | 'resolver-problema'
  | 'melhorar-recurso'
  | 'personalizar'
  | 'planejar-futuro'
  | 'comparar-alternativas'
  | 'avaliacao-completa';

export type AnalysisBudgetMode = 'nao-definido' | 'maximo' | 'faixa';

export type AnalysisPriorityKey =
  | 'seguranca'
  | 'confiabilidade'
  | 'manutencao'
  | 'conforto'
  | 'tecnologia'
  | 'aparencia'
  | 'desempenho'
  | 'custo-beneficio';

export type AnalysisStyleKey =
  | 'original'
  | 'discreto'
  | 'esportivo'
  | 'moderno'
  | 'personalizado'
  | 'sem-preferencia';

export type AnalysisPartsPref = 'originais' | 'paralelas-qualidade' | 'comparar-ambas';
export type AnalysisInstallPref = 'profissional' | 'faca-voce-mesmo' | 'comparar-ambas';
export type AnalysisDepth = 'concisa' | 'detalhada' | 'abrangente';

export interface AnalysisDossierConfig {
  title: string;
  categories: AnalysisDossierCategory[];
  objective: AnalysisObjective;
  budgetMode: AnalysisBudgetMode;
  budgetMax: Cents | null;
  budgetMin: Cents | null;
  budgetIncludesLabor: boolean;
  priorities: AnalysisPriorityKey[];
  style: AnalysisStyleKey;
  partsPreference: AnalysisPartsPref;
  installPreference: AnalysisInstallPref;
  depth: AnalysisDepth;
  internetResearch: boolean;
  additionalInstructions: string;
  // Privacidade financeira explícita
  includeBudget: boolean;
  includeProjectCosts: boolean;
  includeMaintenanceCosts: boolean;
  includeProductPrices: boolean;
  // Privacidade de identificadores (sempre FALSE por padrão)
  includeSensitiveVehicleIds: boolean;
  // Referências opcionais da galeria (nunca duplica Blobs)
  selectedMediaIds: ID[];
}

export interface AnalysisDossierRecord extends BaseRecord {
  title: string;
  generatedDate: ISODate;
  filename: string;
  config: AnalysisDossierConfig;
  charCount: number;
  mediaCount: number;
}

/* ------------------------------------------------------------------ */
/* IA                                                                  */
/* ------------------------------------------------------------------ */

export type FindingDecision = 'pendente' | 'aprovado' | 'rejeitado';
export type EvidenceType = 'visivel' | 'suposicao';

export interface AnalysisFinding {
  id: ID;
  title: string;
  location: string;
  observed: string;
  evidence: EvidenceType;
  confidence: 'alta' | 'media' | 'baixa';
  whyProblem: string;
  whatToInspect: string;
  repairOptions: string;
  replacement: string;
  improvements: string;
  priority: Priority;
  kind: 'problema' | 'oportunidade';
  /** Nome do item de inspeção sugerido para vincular. */
  suggestedItem: string;
  suggestedStatus: InspectionStatus | '';
  professionalRequired: boolean;
  decision: FindingDecision;
  /** Para onde foi aplicado após aprovação. */
  appliedTo: RefKey[];
}

export interface AIAnalysis extends BaseRecord {
  title: string;
  categoryId: ID | '';
  areaLabel: string;
  mediaIds: ID[];
  frameCount: number;
  ownerNotes: string;
  provider: string;
  model: string;
  status: 'rascunho' | 'analisando' | 'concluida' | 'erro';
  error: string;
  summary: string;
  limitations: string;
  findings: AnalysisFinding[];
  rawResponse: string;
}

export interface ChatAction {
  id: ID;
  target: 'projeto' | 'compra' | 'inspecao' | 'manutencao' | 'financeiro' | 'recomendacao';
  title: string;
  data: Record<string, unknown>;
  applied: boolean;
  dismissed: boolean;
}

export interface ChatMessage {
  id: ID;
  role: 'user' | 'assistant' | 'error';
  content: string;
  createdAt: ISODateTime;
  actions?: ChatAction[];
  mediaIds?: ID[];
}

export interface ChatThread extends BaseRecord {
  title: string;
  messages: ChatMessage[];
}

/* ------------------------------------------------------------------ */
/* Atividades e configurações                                          */
/* ------------------------------------------------------------------ */

export interface Activity {
  id: ID;
  vehicleId: ID;
  at: ISODateTime;
  icon: string;
  text: string;
  link: string;
}

export type AIProviderId = 'nenhum' | 'gemini' | 'openai' | 'anthropic' | 'compativel';

export interface AISettings {
  provider: AIProviderId;
  apiKey: string;
  /** Se falso, a chave só fica na memória da sessão (não é gravada). */
  rememberKey: boolean;
  model: string;
  baseUrl: string;
  maxImages: number;
  framesPerVideo: number;
  imageMaxSide: number;
  temperature: number;
  acceptedTerms: boolean;
}

export type PreferenceKey =
  | 'original'
  | 'sutil'
  | 'esportivo'
  | 'conforto'
  | 'tecnologia'
  | 'audio'
  | 'desempenho'
  | 'originalidade'
  | 'equilibrado';

export interface AppSettings {
  key: 'app';
  activeVehicleId: ID | null;
  theme: 'escuro' | 'claro' | 'sistema';
  accent: 'ciano' | 'azul' | 'verde' | 'ambar';
  compactMode: boolean;
  optimizeImages: boolean;
  maxImageMB: number;
  maxVideoMB: number;
  preferences: PreferenceKey[];
  preferencesNotes: string;
  useBudgetInAI: boolean;
  budgetTotal: Cents | null;
  budgetMonthly: Cents | null;
  categoryBudgets: Partial<Record<ExpenseCategory, Cents>>;
  reminderLeadDays: number;
  reminderLeadKm: number;
  tireAlignmentIntervalKm?: number;
  ai: AISettings;
  lastBackupAt: ISODateTime | '';
  onboarded: boolean;
}

/* ------------------------------------------------------------------ */
/* Closed-Loop Workflow: Report -> Analysis Center -> Action Plan      */
/* ------------------------------------------------------------------ */

export type WorkflowSeverity = 'critical' | 'attention' | 'ok' | 'uninspected' | 'na';

export type AnalysisScope = 'complete' | 'mechanical' | 'electrical' | 'audio' | 'aesthetics';

export type AnalysisSeverityFilter = 'critical_only' | 'critical_and_attention';

export type ActionPriority = 'safety' | 'mechanical' | 'preventive' | 'upgrade';

export type ActionStatus = 'pending' | 'quoting' | 'purchased' | 'done';

export type ActionSource = 'manual' | 'report_shortcut' | 'analysis' | 'ai_plan';

export type ActionPlanMode = 'manual' | 'ai_autopilot';

export interface ActionPlanConfig {
  /** Equal to vehicleId for single-config-per-vehicle lookup while preserving keyPath: 'id'. */
  id: ID;
  vehicleId: ID;
  mode: ActionPlanMode;
  /** Optional monthly budget limit in integer BRL cents. */
  monthlyBudgetLimit?: Cents | null;
  tasksPerMonth?: number | null;
  targetEndDate?: ISODate | '';
  updatedAt: ISODateTime;
}

export interface InspectionSnapshot {
  id: ID;
  vehicleId: ID;
  dossierCode: string;
  createdAt: ISODateTime;
  mileageKm: number | null;
  counts: {
    critical: number;
    attention: number;
    ok: number;
  };
  flaggedItemIds: ID[];
  rawDossierText: string;
}

export interface AnalysisRecommendation {
  id: ID;
  title: string;
  category: string;
  priority: ActionPriority;
  linkedInspectionItemIds: ID[];
  diagnosis: string;
  legalNote?: string;
  /** Stored as integer BRL cents. */
  estimatedPartsCost: Cents;
  /** Stored as integer BRL cents. */
  estimatedLaborCost: Cents;
  /** Optional planned month ('YYYY-MM') used by Action Plan generator. */
  scheduledMonth?: string;
  /** Optional target date ('YYYY-MM-DD') used by Action Plan generator. */
  targetDate?: ISODate | '';
  promotedToActionId?: ID;
}

export interface AnalysisSession {
  id: ID;
  vehicleId: ID;
  snapshotId: ID | '';
  createdAt: ISODateTime;
  scope: AnalysisScope;
  severityFilter: AnalysisSeverityFilter;
  /** Optional budget cap in integer BRL cents. */
  budgetLimit?: Cents | null;
  includedObdData: boolean;
  obdNotes?: string;
  source: 'vercel_api' | 'manual_json';
  summary: string;
  generatedPrompt: string;
  recommendations: AnalysisRecommendation[];
}

export interface ActionItem {
  id: ID;
  vehicleId: ID;
  title: string;
  category: string;
  priority: ActionPriority;
  status: ActionStatus;
  source: ActionSource;
  analysisSessionId?: ID;
  recommendationId?: ID;
  linkedInspectionItemIds: ID[];
  /** Optional planned execution month in 'YYYY-MM' format. */
  scheduledMonth?: string;
  /** Optional target completion date in 'YYYY-MM-DD' format. */
  targetDate?: ISODate | '';
  partName?: string;
  partBrand?: string;
  partCode?: string;
  linkedProductId?: ID | '';
  partUrl?: string;
  workshopName?: string;
  /** Stored as integer BRL cents. */
  partsCost: Cents;
  /** Stored as integer BRL cents. */
  laborCost: Cents;
  notes?: string;
  createdAt: ISODateTime;
  updatedAt?: ISODateTime;
  completedAt?: ISODateTime;
  completedMileageKm?: number | null;
}

export interface MaintenanceLogEntry {
  id: ID;
  vehicleId: ID;
  actionItemId: ID;
  title: string;
  category: string;
  doneAt: ISODateTime;
  mileageKm: number | null;
  /** Stored as integer BRL cents. */
  totalPaid: Cents;
  workshopName?: string;
  notes?: string;
}

/** Unified JSON contract returned by /api/analyze-vehicle, /api/generate-action-plan, and manual AI paste (costs in BRL Reais). */
export interface AnalysisJsonContract {
  summary: string;
  recommendations: {
    title: string;
    category: string;
    priority: ActionPriority;
    linkedInspectionItemIds: string[];
    diagnosis: string;
    legalNote?: string;
    estimatedPartsCost: number;
    estimatedLaborCost: number;
    scheduledMonth?: string;
    targetDate?: string;
  }[];
}

/* ------------------------------------------------------------------ */
/* Ficha rápida de oficina & peças confirmadas na prática              */
/* ------------------------------------------------------------------ */

export interface VehicleWorkshopSpecs {
  oilViscosity: string;
  oilCapacity: string;
  frontTirePsi: string;
  rearTirePsi: string;
  frontWiperSize: string;
  rearWiperSize: string;
  headlightBulb: string;
  tailBulb: string;
  coolantSpec: string;
  sparkPlugSpec: string;
}

export interface ConfirmedPart extends BaseRecord {
  system: string;
  partName: string;
  oemCode: string;
  aftermarketCode: string;
  brand: string;
  notes: string;
  sourceProductId?: ID | '';
  sourceActionId?: ID | '';
}

/* ------------------------------------------------------------------ */
/* OBD-II e Diário de Sintomas                                         */
/* ------------------------------------------------------------------ */

export type ObdCondition =
  | 'partida-fria'
  | 'marcha-lenta-quente'
  | 'aceleracao'
  | 'velocidade-constante'
  | 'ao-frear'
  | 'intermitente';

export type ObdLogStatus = 'ativo' | 'resolvido';

export interface ObdLog extends BaseRecord {
  dtcCode: string;
  title: string;
  date: ISODate;
  mileageKm: number | null;
  condition: ObdCondition;
  status: ObdLogStatus;
  notes: string;
  source: 'manual' | 'bluetooth';
}

/* ------------------------------------------------------------------ */
/* Abastecimento e consumo real                                        */
/* ------------------------------------------------------------------ */

export type FuelType =
  | 'gasolina-comum'
  | 'gasolina-aditivada'
  | 'etanol'
  | 'diesel'
  | 'gnv';

export interface FuelLog extends BaseRecord {
  date: ISODate;
  mileageKm: number;
  liters: number;
  /** Stored as integer BRL cents. */
  totalPaidCents: Cents;
  /** Stored as integer BRL cents per liter. */
  pricePerLiterCents: Cents;
  fuelType: FuelType;
  fullTank: boolean;
  station: string;
  notes: string;
  expenseId: ID | '';
}

/* ------------------------------------------------------------------ */
/* Fase 1 — Elétrica: Fusíveis, Relés e Esquemas Online/Offline        */
/* ------------------------------------------------------------------ */

export type ElectricalBox = 'cofre' | 'cabine';
export type ElectricalItemKind = 'fusivel' | 'rele';
export type ElectricalItemStatus = 'pendente_conferencia' | 'confirmado';

export interface ElectricalFuseItem extends BaseRecord {
  box: ElectricalBox;
  position: string;
  amperage: string;
  circuit: string;
  kind: ElectricalItemKind;
  status: ElectricalItemStatus;
  source: 'ia' | 'manual';
  notes: string;
}

export interface ElectricalReference {
  title: string;
  url: string;
  source: string;
  snippet: string;
}

export interface ElectricalMetaRecord extends BaseRecord {
  status: 'idle' | 'loading' | 'ready' | 'error';
  lastLookupAt: ISODateTime | '';
  vehicleSignature: string;
  coverPhotoCofreId: ID | null;
  coverPhotoCabineId: ID | null;
  references: ElectricalReference[];
  safetyNote: string;
  lastError?: string;
}

export interface ElectricalSchematicRecord extends BaseRecord {
  title: string;
  circuitTag: string;
  mediaId: ID;
  mimeType: string;
  fileName: string;
  size: number;
  notes: string;
}

/* ------------------------------------------------------------------ */
/* Fase 2 — Scanner Visual de Cofre e Garagem                          */
/* ------------------------------------------------------------------ */

export type VisualScanUrgency = 'baixo' | 'atenção' | 'crítico';
export type VisualScanConfidence = 'alta' | 'media' | 'baixa';

export interface VisualScanRecord extends BaseRecord {
  mediaId: ID;
  userNote: string;
  identifiedComponent: string;
  confidence: VisualScanConfidence;
  visualObservations: string;
  probableCauses: string[];
  urgency: VisualScanUrgency;
  safetyAlert: string;
  relatedElectricalCircuit: string;
  recommendedAction: string;
  createdInspectionItemId?: ID | '';
  createdActionItemId?: ID | '';
}

/* ------------------------------------------------------------------ */
/* Fase 3 — Controle de Pneus, Rodízio e Alinhamento                   */
/* ------------------------------------------------------------------ */

export type TirePosition = 'DE' | 'DD' | 'TE' | 'TD' | 'ESTEPE';
export type TireTreadCondition = 'novo' | 'bom' | 'meia-vida' | 'trocar';
export type TireRotationPattern = 'frente_tras' | 'cruzado_x' | 'manual';
export type TireEventKind =
  | 'rodizio'
  | 'alinhamento'
  | 'balanceamento'
  | 'alinhamento_balanceamento';

export interface TireRecord extends BaseRecord {
  position: TirePosition;
  brand: string;
  model: string;
  size: string;
  /** 4-digit DOT code SSAA (week + 2-digit year). */
  dotCode: string;
  installedAt: ISODate | '';
  installedKm: number | null;
  /** Accumulated km carried from previous positions (rolled forward on rotation). */
  kmAccumulated: number;
  treadCondition: TireTreadCondition;
  treadDepthMm: number | null;
  notes: string;
}

export interface TireEventRecord extends BaseRecord {
  kind: TireEventKind;
  date: ISODate;
  mileageKm: number | null;
  pattern?: TireRotationPattern;
  summary: string;
  workshop: string;
  notes: string;
}
