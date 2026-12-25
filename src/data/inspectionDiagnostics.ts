/**
 * Catálogo técnico de opções de diagnóstico por item de vistoria
 * (Chevrolet Classic LS 2013 1.0 VHC-E, câmbio manual, A/C, vidros elétricos dianteiros e manuais traseiros).
 *
 * Regra estrutural:
 * - `normal` (opção 1): representa o estado íntegro / normal do componente.
 * - `issues` (opções seguintes): representam condições reais de desgaste, anomalia ou defeito.
 * - Nenhum item do catálogo padrão utiliza respostas genéricas ("bom", "ruim", "regular").
 */
import { normalize } from '../lib/utils';

export interface DiagnosticDefinition {
  /** Primeira opção: estado íntegro / normal. */
  normal: string;
  /** Demais opções: condições específicas de desgaste, anomalia ou defeito. */
  issues: string[];
  /** Lista completa na ordem canônica ([normal, ...issues]). */
  options: string[];
}

function def(normal: string, ...issues: string[]): DiagnosticDefinition {
  return { normal, issues, options: [normal, ...issues] };
}

/**
 * Mapa completo por categoria (key de INSPECTION_CATALOG) -> nome do item -> opções técnicas.
 * Organizado por categoria para desambiguar itens com nomes semelhantes entre áreas
 * (ex.: "Iluminação interna (luz de teto)" em Iluminação vs. "Iluminação interna" em Conforto).
 */
export const DIAGNOSTICS_BY_CATEGORY: Record<string, Record<string, DiagnosticDefinition>> = {
  carroceria: {
    Portas: def(
      'íntegras sem folga',
      'amassado na folha externa',
      'ferrugem na borda inferior',
      'fechamento pesado exigindo força',
      'barulho metálico interno ao bater',
    ),
    'Alinhamento das portas': def(
      'vãos uniformes',
      'porta caída com folga no batente',
      'desalinhamento em relação ao para-lama',
      'porta saltada fora do nível da carroceria',
    ),
    'Maçanetas externas': def(
      'acionamento firme e retorno normal',
      'ressecada ou esbranquiçada',
      'folga no pino de acionamento',
      'dura para destravar',
      'trincada ou quebrada',
    ),
    'Fechaduras das portas': def(
      'travamento macio na chave e no pino',
      'cilindro emperrado',
      'chave gira em falso',
      'batente frouxo',
      'pino interno duro ou travando',
    ),
    'Capô': def(
      'alinhado e sem ondulações',
      'desalinhado nas laterais',
      'mossa ou amassado frontal',
      'trava de segurança dura ou sem retorno',
      'ferrugem na borda interna',
    ),
    'Tampa do porta-malas': def(
      'fechamento firme e alinhado',
      'desalinhamento nos cantos',
      'amassado próximo à fechadura',
      'ferrugem na calha de escoamento',
      'infiltração pela borda',
    ),
    'Para-lamas': def(
      'íntegros e alinhados',
      'amassado no arco da roda',
      'massa plástica trincada',
      'ferrugem na borda interna',
      'desencaixe na junção com o para-choque',
    ),
    'Painéis laterais': def(
      'lisos e sem ondulações',
      'ondulação visível contra a luz',
      'amassado na caixa de ar',
      'ferrugem próxima à roda traseira',
      'repintura com degrau',
    ),
    Teto: def(
      'chapa lisa e sem deformações',
      'amassado por impacto ou granizo',
      'bolhas de ferrugem próximo ao para-brisa',
      'friso de teto solto ou ausente',
    ),
    Colunas: def(
      'estrutura íntegra sem marcas',
      'amassado na coluna A ou B',
      'massa ou sinal de solda',
      'ferrugem na junção com o teto',
    ),
    'Componentes estruturais': def(
      'longarinas e painel frontal íntegros',
      'sinal de dobra ou repuxo na longarina',
      'solda não original no painel frontal',
      'caixa de estepe amassada',
      'ferrugem na bandeja da bateria',
    ),
    Ferrugem: def(
      'ausente em pontos visíveis',
      'oxidação superficial em pontos isolados',
      'bolhas sob a pintura',
      'ferrugem nas caixas de ar ou assoalhos',
      'oxidação avançada na parede corta-fogo',
    ),
    'Corrosão': def(
      'chapa sã sem perfuração',
      'início de corrosão em frestas e drenos',
      'chapa esfarelando em bordas',
      'perfuração ativa na lataria ou assoalho',
    ),
    Amassados: def(
      'lataria lisa sem vincos',
      'pequenos amassados de estacionamento (ovos)',
      'amassado médio sem quebra de pintura',
      'amassado profundo com vinco na chapa',
    ),
    'Arranhões na lataria': def(
      'superfície sem marcas',
      'riscos superficiais só no verniz',
      'arranhão atingindo o primer',
      'risco fundo expondo a chapa metálica',
    ),
    'Vedações da carroceria': def(
      'sem passagem de água ou poeira',
      'dreno da churrasqueira obstruído',
      'tampão de borracha do assoalho ausente ou solto',
      'passa-fios da parede corta-fogo rasgado',
      'infiltração ativa no assoalho',
    ),
    'Borrachas de vedação (portas e porta-malas)': def(
      'macias e assentando bem',
      'ressecadas e endurecidas',
      'rasgadas ou amassadas na dobra',
      'soltando do encaixe metálico',
      'deixando entrar água ou vento',
    ),
    'Dobradiças das portas': def(
      'firmes sem folga vertical',
      'pino com folga fazendo a porta cair',
      'rangido por falta de lubrificação',
      'oxidação nos pinos',
      'limitador de porta estalando ou quebrado',
    ),
    'Dobradiças do porta-malas': def(
      'movimento suave e firme',
      'braços empenados',
      'rangido ao abrir',
      'molas sem pressão deixando a tampa cair',
    ),
    'Para-choques': def(
      'firmes e bem encaixados',
      'presilhas laterais quebradas ou caído',
      'ralado nos cantos',
      'trinca no plástico',
      'desbotado ou sem pintura uniforme',
    ),
    Grades: def(
      'íntegras e bem fixadas',
      'aletas quebradas',
      'travas soltas vibrando',
      'plástico esbranquiçado',
      'emblema desbotado ou ausente',
    ),
    'Frisos e acabamentos externos': def(
      'firmes e alinhados',
      'descolando nas pontas',
      'plástico ressecado ou cinza',
      'peça faltando',
      'arranhado ou empenado',
    ),
    'Suporte da placa': def(
      'firme sem vibração',
      'quebrado ou torto',
      'placa frouxa batendo na lataria',
      'parafuso enferrujado ou faltando',
    ),
  },

  pintura: {
    'Estado geral da pintura': def(
      'brilho uniforme e superfície lisa',
      'aspecto fosco sem brilho',
      'pintura áspera ao toque (contaminação)',
      'pintura ressecada com múltiplos defeitos',
    ),
    Verniz: def(
      'íntegro e transparente',
      'início de opacificação',
      'verniz queimado de sol (esbranquiçado)',
      'verniz descascando em placas no teto ou capô',
    ),
    Desbotamento: def(
      'cor viva em toda a carroceria',
      'desbotamento leve nas partes horizontais',
      'desbotamento severo no teto, capô e tampa traseira',
      'peças plásticas com cor alterada',
    ),
    Descascamento: def(
      'tinta aderida sem falhas',
      'descascamento localizado em bordas',
      'pintura soltando em escamas no para-choque',
      'desplacamento expondo fundo ou chapa',
    ),
    'Riscos na pintura': def(
      'superfície sem marcas',
      'teia de aranha (swirls) de lavagem',
      'riscos leves removíveis no polimento',
      'riscos profundos com perda de tinta',
    ),
    'Imperfeições na pintura': def(
      'acabamento liso de fábrica',
      'efeito casca de laranja',
      'escorrimento de verniz ou tinta',
      'sujeira ou bolhas presas sob o verniz',
      'marca de lixa aparente',
    ),
    'Uniformidade da cor': def(
      'tom idêntico entre todas as peças',
      'diferença leve de tonalidade em uma peça',
      'peça visivelmente mais clara ou escura',
      'diferença evidente entre metal e para-choque',
    ),
    'Reparos anteriores': def(
      'sem indícios de repintura',
      'repintura bem executada em painel isolado',
      'retoque manual aparente com pincel',
      'massa plástica mal nivelada',
      'névoa de tinta em borrachas ou plásticos',
    ),
    Polimento: def(
      'superfície com reflexo nítido',
      'necessita polimento comercial leve',
      'necessita polimento técnico para corrigir oxidação',
      'verniz fino demais para novo polimento',
    ),
    Enceramento: def(
      'superfície repelindo água',
      'proteção vencida sem hidrorepelência',
      'resíduo seco de cera em frisos e borrachas',
    ),
    'Proteção da pintura': def(
      'proteção ativa aplicada',
      'sem camada protetora atual',
      'pintura exposta com manchas de chuva ácida ou seiva',
    ),
    'Detalhamento (estética automotiva)': def(
      'frestas, cantos e plásticos limpos',
      'acúmulo de sujeira encrostada em emblemas e borrachas',
      'plásticos externos ressecados precisando revitalização',
      'manchas de piche na parte inferior',
    ),
    'Limpeza externa': def(
      'carroceria limpa para inspeção',
      'poeira leve superficial',
      'barro encrostado em caixas de roda',
      'sujeira pesada impedindo avaliação fiel da pintura',
    ),
  },

  iluminacao: {
    'Faróis': def(
      'facho alinhado e boa intensidade',
      'facho desregulado (alto ou baixo demais)',
      'refletor interno descascado ou escuro',
      'regulador interno quebrado deixando o bloco solto',
    ),
    'Farol baixo': def(
      'ambos acendendo com intensidade igual',
      'lado esquerdo queimado',
      'lado direito queimado',
      'luz fraca por queda de tensão',
      'diferença de cor entre as lâmpadas',
    ),
    'Farol alto': def(
      'acionamento firme no relampejo e fixo',
      'um lado inoperante',
      'não mantém fixo na alavanca',
      'ambos inoperantes',
    ),
    'Setas (piscas)': def(
      'ritmo normal nas quatro pontas',
      'piscando acelerado (lâmpada queimada ou mal encaixada)',
      'lado esquerdo sem sinal',
      'lado direito sem sinal',
      'intermitência por mau contato no soquete',
    ),
    'Pisca-alerta': def(
      'acende todas as setas simultaneamente',
      'botão travado ou sem retenção',
      'acende apenas um lado',
      'não aciona (falha no botão ou relé)',
    ),
    'Luzes de posição dianteiras': def(
      'ambos os pingos acesos',
      'um lado queimado',
      'ambos queimados',
      'piscando por folga no soquete',
    ),
    'Lanternas traseiras': def(
      'funcionamento normal em todas as funções',
      'efeito árvore de natal (falha de aterramento)',
      'mau contato na placa de circuito do soquete',
      'infiltração de água com umidade interna',
      'trinca ou quebra na lente',
    ),
    'Luzes de freio': def(
      'acendem simultaneamente ao pisar no pedal',
      'um lado inoperante',
      'não acendem (interruptor do pedal ou fusível)',
      'ficam acesas direto',
      'break-light inoperante ou ausente',
    ),
    'Luz de ré': def(
      'acende imediatamente ao engatar a ré',
      'lâmpada queimada',
      'não acende (interruptor da caixa de câmbio)',
      'acende com falha intermitente',
    ),
    'Luz da placa': def(
      'placa totalmente iluminada',
      'lâmpada queimada',
      'lente amarelada ou quebrada',
      'soquete oxidado sem contato',
    ),
    'Iluminação interna (luz de teto)': def(
      'acende na porta e no botão',
      'não acende ao abrir a porta (interruptor de coluna)',
      'botão com mau contato',
      'lâmpada queimada',
      'lente ressecada ou solta',
    ),
    'Lâmpadas': def(
      'padrão original compatível com o soquete',
      'lâmpada queimada ou filamento rompido',
      'vidro escurecido indicando fim de vida',
      'potência acima da especificada aquecendo o soquete',
      'LED sem canceller gerando erro ou foco disperso',
    ),
    'Conectores elétricos das luzes': def(
      'encaixe firme sem oxidação',
      'zinabre nos terminais',
      'plástico derretido por aquecimento',
      'trava quebrada soltando com vibração',
      'fio emendado com fita isolante',
    ),
    'Carcaças dos faróis e lanternas': def(
      'íntegras e bem vedadas',
      'suporte de fixação quebrado',
      'tampa traseira de vedação ausente',
      'carcaça trincada permitindo entrada de água',
    ),
    'Estado das lentes': def(
      'transparentes e sem rachaduras',
      'amareladas ou opacas de sol',
      'craqueladas internamente',
      'trinca plástica na lente',
      'lente quebrada com buraco',
    ),
  },

  vidros: {
    'Para-brisa': def(
      'limpo e sem avarias',
      'marca de pedra (estrela) fora da visão',
      'trinca ativa no campo de visão',
      'riscado pela palheta seca',
      'manchado por chuva ácida',
    ),
    'Vidro traseiro': def(
      'íntegro e transparente',
      'película (insulfilm) com bolhas ou roxa',
      'filetes do desembaçador rompidos',
      'riscos na superfície',
    ),
    'Vidros laterais': def(
      'íntegros e correndo livres',
      'riscos verticais causados por canaleta suja',
      'película descolando ou rasgada',
      'vidro subindo torto fora da guia',
    ),
    'Mecanismos dos vidros (máquinas de vidro)': def(
      'subida e descida suaves e silenciosas',
      'vidro elétrico dianteiro lento ou pesado',
      'estalo metálico indicando cabo desfiado',
      'vidro travando no meio do curso',
      'vidro caindo dentro da porta',
    ),
    'Botões dos vidros elétricos (dianteiros)': def(
      'clique firme nos dois sentidos',
      'comando intermitente por sujeira no contato',
      'botão afundado ou quebrado',
      'não aciona o vidro do passageiro pelo lado do motorista',
    ),
    'Manivelas dos vidros manuais (traseiros)': def(
      'giro leve e encaixe firme',
      'manivela com folga no eixo estriado',
      'plástico quebrado ou faltando manopla',
      'acionamento duro travando no curso',
    ),
    'Palhetas do limpador': def(
      'varredura silenciosa e sem rastros',
      'borracha ressecada pulando no vidro',
      'deixando faixas de água',
      'borracha rasgada ou soltando da haste',
    ),
    'Motor do limpador': def(
      'todas as velocidades e retorno automático ok',
      'funcionamento lento ou forçado',
      'não para na posição de descanso',
      'temporizador inoperante',
      'ruído alto na engrenagem ou varão',
    ),
    'Sistema do lavador (esguicho)': def(
      'jato forte e reservatório estanque',
      'motorzinho não aciona ao puxar a alavanca',
      'reservatório rachado vazando água',
      'mangueira desconectada ou ressecada',
    ),
    'Bicos do esguicho': def(
      'jato direcionado ao centro do vidro',
      'bico entupido com jato fraco',
      'jato desregulado jogando fora do para-brisa',
      'bico quebrado ou solto',
    ),
    'Retrovisores externos': def(
      'carcaça firme e espelho íntegro',
      'espelho trincado ou descolando',
      'espelho oxidado nas bordas',
      'carcaça ralada ou solta vibrando em velocidade',
    ),
    'Regulagem dos retrovisores': def(
      'ajuste interno manual preciso',
      'pino de regulagem quebrado',
      'ajuste travado ou sem resposta',
      'espelho não segura a posição ajustada',
    ),
    'Retrovisor interno': def(
      'fixação firme e função dia/noite funcional',
      'espelho frouxo caindo com trepidação',
      'espelho manchado ou descascado',
      'trava antiofuscante quebrada',
    ),
    'Borrachas dos vidros': def(
      'pestanas e canaletas íntegras',
      'pestana externa ressecada deixando entrar água na porta',
      'canaleta rígida travando o vidro',
      'borracha soltando ou rasgada',
    ),
    'Vedação do para-brisa': def(
      'vedação perimetral intacta',
      'guarnição superior ressecada ou encolhida',
      'infiltração de água no canto do painel',
      'vestígio de cola mal aplicada de troca anterior',
    ),
  },

  interior: {
    Painel: def(
      'íntegro e sem ruídos',
      'plásticos ressecados ou esbranquiçados',
      'ruídos de grilo em piso irregular',
      'trinca ou marca de cola de suporte',
      'furos de acessórios antigos',
    ),
    'Painel de instrumentos': def(
      'ponteiros, display e iluminação normais',
      'lâmpada de iluminação queimada',
      'display do hodômetro/relógio falhando dígitos',
      'acrílico riscado ou opaco',
      'ponteiro de velocidade ou combustível oscilando',
    ),
    'Console central': def(
      'firme e completo',
      'folga na fixação vibrando',
      'porta-copos ou cinzeiro quebrado',
      'arranhões profundos',
      'coifa do câmbio rasgada',
    ),
    'Forros das portas': def(
      'bem fixados e limpos',
      'grampos quebrados deixando o forro solto',
      'tecido descolando ou sujo',
      'apoio de braço trincado',
      'marca de umidade na parte inferior',
    ),
    'Acabamentos internos': def(
      'molduras encaixadas sem folgas',
      'moldura de coluna solta',
      'tampa de fusível ou acabamento ausente',
      'peças riscadas ou quebradas',
    ),
    'Botões do painel': def(
      'acionamento firme e ícones legíveis',
      'símbolos apagados pelo uso',
      'botão travado ou sem retorno',
      'iluminação interna do botão queimada',
    ),
    Interruptores: def(
      'resposta elétrica imediata',
      'mau contato exigindo pressão extra',
      'folga excessiva no corpo',
      'inoperante',
    ),
    'Botões giratórios (ventilação, rádio)': def(
      'giro firme com travas definidas',
      'botão girando em falso',
      'comando de direcionamento do ar travado',
      'manopla quebrada ou faltando',
      'seletor de velocidade falhando posições',
    ),
    'Saídas de ar': def(
      'todas as aletas intactas e móveis',
      'aletas quebradas ou soltas',
      'difusor travado em uma posição',
      'moldura trincada',
    ),
    'Plásticos internos': def(
      'cor uniforme e sem quebras',
      'arranhões nas soleiras e base das portas',
      'ressecamento pelo sol',
      'peças com travas quebradas',
    ),
    'Porta-luvas': def(
      'abre e fecha travando firme',
      'fechadura quebrada não mantendo fechado',
      'dobradiça trincada deixando a tampa torta',
      'ruído de batida ao rodar',
    ),
    'Forro do teto': def(
      'limpo e totalmente aderido',
      'tecido descolando formando barriga',
      'manchas de infiltração de água',
      'sujo de poeira ou nicotina',
      'rasgado nas bordas',
    ),
    Carpete: def(
      'seco, limpo e inteiro',
      'úmido ou encharcado no assoalho dianteiro',
      'manta acústica inferior molhada',
      'rasgado na região dos pedais',
      'manchado de graxa ou lama',
    ),
    Tapetes: def(
      'íntegros e sem escorregar sob os pedais',
      'tapete do motorista furado no calcanhar',
      'borrachas ressecadas ou rasgadas',
      'tapete dobrando atrás do pedal do acelerador',
    ),
    'Puxadores e alças internas': def(
      'fixação firme sem folga',
      'puxador de porta trincado ou solto',
      'alça de teto frouxa ou ausente',
      'acabamento desgastado',
    ),
    'Vedações internas': def(
      'sem entrada de poeira, calor ou cheiro',
      'passagem de calor ou cheiro de motor pela coifa da direção',
      'entrada de água sob o painel',
      'vedação da alavanca de câmbio rasgada',
    ),
    'Para-sóis (quebra-sol)': def(
      'firmes nas duas posições',
      'sem pressão caindo sobre o para-brisa',
      'presilha central quebrada',
      'tecido rasgado ou sujo',
      'espelho quebrado',
    ),
    'Porta-objetos': def(
      'limpos e sem quebras',
      'fundo trincado',
      'divisória quebrada',
      'tampa com trava defeituosa',
    ),
    'Limpeza interna': def(
      'cabine higienizada e pronta para uso',
      'poeira acumulada em frestas e painel',
      'manchas em tecidos exigindo extratora',
      'sujeira pesada sob os bancos',
    ),
    'Odores internos': def(
      'neutro sem cheiros estranhos',
      'cheiro de mofo ou umidade no carpete',
      'odor de cigarro impregnado',
      'cheiro de combustível na cabine',
      'cheiro de óleo queimado ou fluido de arrefecimento',
    ),
  },

  bancos: {
    'Banco do motorista': def(
      'estrutura firme e confortável',
      'estrutura com folga balançando na frenagem',
      'encosto com jogo no mecanismo',
      'tecido gasto na lateral de entrada',
    ),
    'Banco do passageiro': def(
      'firme e sem avarias',
      'folga na base',
      'encosto difícil de inclinar',
      'desgaste ou mancha localizada',
    ),
    'Banco traseiro': def(
      'encaixe firme do assento e encosto',
      'trava do encosto solta fazendo barulho',
      'assento solto fora da presilha',
      'manchas ou furos no tecido',
    ),
    'Espuma dos bancos': def(
      'densidade firme e formato preservado',
      'aba lateral do motorista cedida ou amassada',
      'espuma esfarelando sob o banco',
      'assento afundado expondo a armação',
    ),
    'Estofamento (revestimento)': def(
      'tecido íntegro e sem rasgos',
      'costura abrindo nas laterais',
      'furo de cigarro ou corte',
      'tecido desbotado ou puído',
      'manchas profundas',
    ),
    'Capas de banco': def(
      'sem capas (original visível)',
      'capa instalada em bom estado',
      'capa rasgada ou solta',
      'capa escondendo rasgo ou espuma destruída',
    ),
    'Regulagens dos bancos': def(
      'alavancas suaves e travando bem',
      'regulagem de distância travada',
      'manopla de reclinação quebrada ou girando em falso',
      'trava não segura na posição',
    ),
    'Trilhos dos bancos': def(
      'deslize livre sem folga',
      'trilho enferrujado ou duro',
      'folga lateral causando rangido ou batida',
      'batente faltando',
    ),
    'Cintos de segurança': def(
      'tecido íntegro e recolhimento rápido',
      'cinto lento ou não recolhendo sozinho',
      'fita desfiada ou cortada',
      'mecanismo não trava no puxão brusco',
      'cinto traseiro ausente ou escondido sob o banco',
    ),
    'Fivelas dos cintos': def(
      'travamento com clique firme e liberação fácil',
      'botão vermelho travando ao soltar',
      'fivela não segura a lingueta',
      'capa plástica da fivela quebrada',
    ),
    'Encostos de cabeça': def(
      'firmes e com ajuste de altura',
      'haste presa sem regulagem',
      'folga excessiva vibrando',
      'encosto ausente',
      'revestimento rasgado',
    ),
    'Rebatimento do banco traseiro': def(
      'destrava, rebate e trava novamente com firmeza',
      'trava emperrada ou dura para liberar',
      'encosto não trava corretamente ao retornar',
      'puxador ou alça de liberação quebrado',
    ),
  },

  comandos: {
    Volante: def(
      'firme, centralizado e sem desgaste severo',
      'aro descascando ou esfarelando na parte superior',
      'aro girando solto sobre o núcleo interno',
      'volante torto com o carro em linha reta',
      'folga no cubo',
    ),
    'Capa do volante': def(
      'sem capa',
      'capa bem ajustada e firme',
      'capa folgada escorregando na mão (risco)',
      'capa rasgada ou desgastada',
    ),
    'Coluna de direção': def(
      'firme sem folga axial ou radial',
      'folga ou estalo ao girar parado',
      'barulho seco em paralelepípedo (cruzeta/rolamento)',
      'capa plástica da coluna solta ou quebrada',
    ),
    Buzina: def(
      'som limpo e acionamento imediato',
      'contato falhando em alguns pontos do volante',
      'som abafado ou fraco',
      'inoperante (fusível, relé ou corneta)',
    ),
    'Alavanca das setas': def(
      'engate firme e retorno automático ok',
      'não retorna sozinha após a curva',
      'folga excessiva caindo para o lado',
      'falha ao acionar farol alto ou relampejo',
    ),
    'Comando dos faróis': def(
      'seletor firme em todas as posições',
      'botão girando solto ou travando',
      'falha ao acender lanterna ou farol baixo',
      'dimmer ou puxador de luz interna inoperante',
    ),
    'Comando dos limpadores': def(
      'todas as posições funcionais',
      'intermitente não atua',
      'alavanca dura ou sem clique',
      'puxador do esguicho sem resposta',
    ),
    Pedais: def(
      'firmes, alinhados e com borrachas íntegras',
      'borracha gasta expondo o metal liso',
      'folga lateral no eixo do pedal',
      'rangido metálico ao acionar',
    ),
    'Alavanca de câmbio': def(
      'curso justo e retorno central definido',
      'folga excessiva no trambulador (alavanca boba)',
      'trava de ré quebrada ou emperrando',
      'manopla solta ou gasta',
      'coifa rasgada',
    ),
    'Freio de mão': def(
      'trava firme entre 4 e 6 cliques',
      'curso alto demais precisando regulagem',
      'botão de liberação travando',
      'catraca escapando sem segurar o carro',
      'cabo duro ou emperrado',
    ),
    'Pedal da embreagem': def(
      'acionamento progressivo e altura normal',
      'pedal pesado ou duro (cabo ou platô)',
      'pedal rangendo ao pisar',
      'pedal muito alto indicando disco no fim',
      'pedal baixo com dificuldade de engate',
    ),
  },

  eletrica: {
    Bateria: def(
      'carga plena e partida rápida (acima de 12,4V desligada)',
      'partida pesada indicando carga baixa',
      'zinabre nos polos',
      'carcaça inchada ou vazando ácido',
      'suporte solto deixando a bateria se mover',
      'data de fabricação vencida',
    ),
    Alternador: def(
      'carregando estável (13,8V a 14,4V)',
      'carga abaixo do padrão (não recarrega)',
      'sobrecarga acima de 14,7V',
      'rolamento roncando ou chiando',
      'luz da bateria acesa ou piscando no painel',
    ),
    'Motor de partida': def(
      'giro forte e imediato',
      'giro lento indicando escovas gastas',
      'apenas estalo seco (automático/bendix)',
      'patinando em falso sem virar o motor',
      'barulho metálico ao desacoplar',
    ),
    'Fusíveis': def(
      'todos no padrão de amperagem correto',
      'fusível queimado',
      'fusível com amperagem acima da especificada',
      'jumper ou arame no lugar do fusível',
    ),
    'Caixa de fusíveis': def(
      'limpa e com encaixes firmes',
      'terminal derretido por aquecimento',
      'oxidação por entrada de água',
      'tampa ausente ou quebrada',
      'fios puxados por fora com adaptação',
    ),
    'Chicote elétrico': def(
      'encapado, preso e sem gambiarras',
      'conduíte ressecado ou quebradiço',
      'fios expostos ou descascados',
      'emendas excessivas com fita isolante soltando',
      'chicote roçando em peça quente ou móvel',
    ),
    Conectores: def(
      'travas íntegras e contatos limpos',
      'trava quebrada amarrada com abraçadeira',
      'oxidação verde nos pinos',
      'mau contato causando falha intermitente',
    ),
    Aterramentos: def(
      'cabos firmes e pontos limpos na carroceria e motor',
      'parafuso frouxo',
      'oxidação pesada no ponto de massa',
      'cabo negativo ressecado ou partido causando queda de tensão',
    ),
    'Relés': def(
      'encaixe firme e acionamento normal',
      'relé aquecendo excessivamente',
      'relé colando contato',
      'falha intermitente na ventoinha, bomba ou setas',
    ),
    Sensores: def(
      'leitura coerente sem códigos de falha',
      'sensor de rotação falhando a quente',
      'sensor de temperatura indicando leitura errada',
      'sonda lambda lenta ou inoperante',
      'sensor MAP ou TPS causando marcha lenta irregular',
    ),
    'Luzes de alerta do painel': def(
      'acendem na chave e apagam após a partida',
      'luz de injeção acesa ou piscando',
      'luz de óleo demorando a apagar',
      'luz da bateria acesa',
      'luz de temperatura acesa',
      'luz ausente ou desligada no teste de chave',
    ),
    'Acessórios elétricos': def(
      'rádio, tomada 12V e alarmes funcionando sem fuga',
      'tomada 12V sem alimentação',
      'rádio com ruído ou não desligando na chave',
      'alarme ou trava paralela drenando bateria',
      'fuga de corrente com o carro desligado',
    ),
    'Sistema de carga': def(
      'tensão estável mesmo com farol e A/C ligados',
      'queda acentuada de tensão ao ligar cargas elétricas',
      'oscilação de brilho nas luzes em marcha lenta',
      'correia do alternador patinando',
    ),
  },

  motor: {
    'Estado geral do motor': def(
      'funcionamento redondo, limpo e sem falhas',
      'falha de cilindro (motor falhando/quadrado)',
      'marcha lenta oscilando',
      'baixa potência ou engasgo em aceleração',
      'motor lavado escondendo vazamentos recentes',
    ),
    'Óleo do motor': def(
      'nível entre mínimo e máximo e cor limpa',
      'nível abaixo do mínimo',
      'óleo muito escuro ou vencido por tempo/km',
      'borra visível na tampa de abastecimento',
      'aspecto de café com leite (contaminação por água)',
    ),
    'Filtro de óleo': def(
      'seco e dentro do prazo de troca',
      'vazamento pela vedação do filtro',
      'filtro amassado ou muito antigo sem histórico de troca',
    ),
    'Filtro de ar': def(
      'elemento limpo e caixa bem vedada',
      'filtro saturado de poeira',
      'filtro umedecido de óleo (respiro do motor)',
      'caixa do filtro trincada ou com presilhas quebradas',
    ),
    'Filtro de combustível': def(
      'dentro do prazo e sem vazamentos',
      'vencido ou sem registro de troca',
      'engate rápido ressecado ou umedecido de combustível',
      'filtro obstruído gerando falta em alta rotação',
    ),
    'Velas de ignição': def(
      'eletrodos limpos e queima seca',
      'eletrodo gasto com abertura excessiva',
      'ponta carbonizada (mistura rica)',
      'vela encharcada de óleo',
      'cerâmica trincada',
    ),
    'Cabos de vela': def(
      'isolamento íntegro sem fuga',
      'fuga de centelha visível ou audível',
      'borracha ressecada ou rachada',
      'resistência fora do padrão causando engasgos',
    ),
    'Sistema de ignição': def(
      'partida fácil a frio e a quente',
      'bobina com trinca ou fuga de faísca',
      'falha intermitente ao esquentar',
      'dificuldade de partida no etanol a frio (sistema de partida a frio inoperante)',
    ),
    'Sistema de arrefecimento': def(
      'temperatura estável no meio da escala e aditivo limpo',
      'usando apenas água sem aditivo',
      'líquido marrom de ferrugem',
      'aquecimento acima do normal no trânsito',
      'pressão excessiva nas mangueiras',
    ),
    Radiador: def(
      'colmeia limpa e sem vazamentos',
      'vazamento na caixa lateral plástica',
      'aletas amassadas ou obstruídas',
      'obstrução interna reduzindo troca térmica',
    ),
    Ventoinha: def(
      'aciona nos estágios corretos e desliga no tempo',
      'não aciona no primeiro estágio',
      'vibração ou folga no eixo',
      'ruído alto de rolamento',
      'acionamento direto (ligação direta adaptada)',
    ),
    'Reservatório de água (expansão)': def(
      'transparente com nível correto',
      'amarelado ou opaco impedindo ver o nível',
      'trincado com microvazamento',
      'tampa sem vedação perdendo pressão',
      'vestígio de óleo misturado no líquido',
    ),
    Mangueiras: def(
      'flexíveis, secas e abraçadeiras firmes',
      'ressecadas ou endurecidas',
      'inchadas perto das conexões',
      'vazamento nas pontas',
      'tubo rígido de água atrás do motor vazando',
    ),
    Correias: def(
      'tensão correta e borracha sem rachaduras',
      'correia de acessórios ressecada ou trincada',
      'chiado a frio indicando patinação ou tensor gasto',
      'correia dentada sem histórico de troca (risco de quebra)',
    ),
    "Bomba d'água": def(
      'silenciosa e sem vazamento',
      'vazamento de líquido pelo ladrão',
      'ruído de rolamento roncando',
      'circulação fraca no retorno do reservatório',
    ),
    'Válvula termostática': def(
      'abertura na temperatura correta',
      'travada aberta (motor demora a aquecer)',
      'travada fechada (superaquecimento rápido)',
      'vazamento na carcaça da válvula',
    ),
    'Coxins do motor': def(
      'borracha íntegra absorvendo vibrações',
      'borracha rasgada ou arriada',
      'motor sacudindo demais na partida e desligamento',
      'tranco ao acelerar e tirar o pé',
    ),
    'Sistema de admissão': def(
      'mangote íntegro e corpo de borboleta limpo',
      'mangote do filtro rachado (entrada falsa de ar)',
      'TBI sujo causando lenta irregular',
      'vazamento de vácuo em mangueirinhas',
    ),
    'Sistema de escapamento': def(
      'silencioso, firme e sem furos',
      'furo com ronco alto no intermediário ou abafador',
      'ferrugem avançada nas soldas',
      'coxins de borracha partidos batendo no assoalho',
      'catalisador oco ou fazendo barulho de peça solta',
      'fumaça azulada ou branca densa na saída',
    ),
    'Sistema de combustível': def(
      'pressão estável e sem cheiro',
      'cheiro forte de combustível perto do tanque ou cofre',
      'bomba de combustível zumbindo alto',
      'bicos injetores gotejando ou desequalizados',
      'vazamento na flauta ou mangueiras',
    ),
    Vazamentos: def(
      'motor e agregado inferiores secos',
      'suor leve na junta da tampa de válvulas',
      'vazamento ativo na tampa de válvulas ou cárter',
      'vazamento no retentor do volante ou comando',
      'gotejamento de fluido de arrefecimento no chão',
    ),
    'Ruídos anormais no motor': def(
      'som regular e suave',
      'batida de tucho a frio que some ao aquecer',
      'tucho ou comando batendo constantemente',
      'batida metálica grave na parte inferior (biela/saia)',
      'assobio de entrada de ar ou rolamento',
    ),
    'Vibrações': def(
      'marcha lenta estável sem tremer a cabine',
      'trepidação no volante e painel em marcha lenta',
      'vibração forte em aceleração',
      'motor sacudindo por falha de ignição',
    ),
  },

  transmissao: {
    Embreagem: def(
      'acoplamento suave sem patinar',
      'patinando em subidas ou aceleração forte',
      'trepidação ao arrancar em 1ª marcha',
      'rolamento roncando ao pisar no pedal',
      'pedal muito alto no fim da vida útil',
    ),
    'Câmbio': def(
      'funcionamento silencioso e carcaça seca',
      'vazamento de óleo na tampa inferior ou retentores',
      'dificuldade de manter marcha engatada (escapando)',
      'ronco interno em movimento',
    ),
    'Engates das marchas': def(
      'precisos em todas as 5 marchas e ré',
      'engate duro na 1ª e 2ª',
      'arranhando ao engatar marcha (sincronizador gasto)',
      'folga nas buchas do trambulador dificultando achar a marcha',
      'ré arranhando sempre ao engatar',
    ),
    'Óleo do câmbio': def(
      'nível correto e sem contaminação',
      'nível baixo por vazamento nos retentores',
      'óleo muito escuro ou com limalha',
      'nunca verificado ou sem histórico',
    ),
    Semieixos: def(
      'íntegros e balanceados',
      'vibração no carro ao acelerar em velocidade',
      'empeno perceptível',
      'folga na tulipa/trizeta',
    ),
    'Juntas homocinéticas': def(
      'silenciosas em curvas fechadas',
      'estalos secos ao esterçar tudo para a esquerda',
      'estalos secos ao esterçar tudo para a direita',
      'folga radial ao arrancar',
    ),
    Coifas: def(
      'borracha íntegra e abraçadeiras firmes',
      'coifa ressecada com rachaduras',
      'coifa rasgada jogando graxa na roda ou motor',
      'abraçadeira solta',
    ),
    'Coxins do câmbio': def(
      'firmes sem folga excessiva',
      'coxim traseiro rasgado',
      'alavanca de câmbio mexendo muito ao acelerar e reduzir',
      'tranco metálico nas trocas de marcha',
    ),
    'Ruídos na transmissão': def(
      'silenciosa em todas as marchas',
      'zumbido crescente conforme a velocidade',
      'estalo ao sair da inércia',
      'chiado que muda ao pisar na embreagem',
    ),
  },

  suspensao: {
    Amortecedores: def(
      'secos e segurando a carroceria sem balançar',
      'vazamento de óleo no corpo',
      'carro quicando após lombadas',
      'batida seca de fim de curso',
      'dianteiro ou traseiro travado',
    ),
    Molas: def(
      'altura simétrica nos quatro cantos',
      'mola cansada deixando o carro arriado',
      'elo quebrado',
      'rangido no prato da mola',
      'mola cortada ou aquecida',
    ),
    Buchas: def(
      'borracha íntegra sem folgas',
      'bucha da bandeja rasgada',
      'bucha da barra estabilizadora (morceguinho) gasta batendo seco',
      'bucha do eixo traseiro estourada',
      'rangido em lombadas',
    ),
    'Pivôs': def(
      'firmes e com coifa íntegra',
      'coifa rasgada expondo graxa',
      'folga vertical detectada na roda',
      'estalo seco ao manobrar ou frear',
    ),
    'Terminais de direção': def(
      'firmes sem jogo',
      'coifa rompida',
      'folga perceptível balançando a roda',
      'batida seca em piso irregular',
    ),
    'Componentes da direção': def(
      'caixa e barra firmes sem vazamentos (direção mecânica ou hidráulica)',
      'folga interna na caixa de direção',
      'coifa da caixa rasgada',
      'vazamento de fluido (se hidráulica)',
      'direção pesada ou prendendo em algum ponto',
    ),
    'Rolamentos das rodas': def(
      'giro livre e silencioso',
      'ronco grave contínuo que aumenta com a velocidade',
      'ronco que muda de intensidade ao fazer curva',
      'folga axial perceptível ao balançar a roda suspensa',
    ),
    'Coxins da suspensão': def(
      'borracha inteira e rolamento livre',
      'coxim dianteiro estourado com folga no topo da torre',
      'estalo de mola ao esterçar parado',
      'batida seca no topo do amortecedor',
    ),
    Alinhamento: def(
      'carro segue reto soltando o volante brevemente',
      'puxando para a esquerda',
      'puxando para a direita',
      'volante desalinhado em linha reta',
      'desgaste de pneu indicando cambagem ou convergência fora',
    ),
    'Folga na direção': def(
      'resposta imediata ao girar o volante',
      'zona morta perceptível no centro',
      'carro bobo exigindo correções constantes em reta',
      'batida seca na caixa em piso ruim',
    ),
    'Ruídos na suspensão': def(
      'silenciosa em buracos e lombadas',
      'batida seca metálica na dianteira',
      'rangido de borracha ao passar em lombada',
      'batida surda na traseira',
    ),
  },

  freios: {
    'Pastilhas de freio': def(
      'espessura acima de metade da vida útil',
      'desgaste avançado próximo ao limite',
      'pastilha vidrada com chiado agudo',
      'desgaste desigual entre roda esquerda e direita',
    ),
    'Discos de freio': def(
      'superfície lisa e espessura dentro do mínimo',
      'rebarba funda na borda externa',
      'disco empenado trepidando no pedal ao frear',
      'riscos profundos na pista',
      'oxidação severa',
    ),
    'Tambores de freio': def(
      'íntegros e sem ovalização',
      'desgaste interno com degrau',
      'tambor ovalizado causando pulsação ao frear',
      'vazamento visível no espelho da roda',
    ),
    'Lonas / sapatas de freio': def(
      'espessura adequada e regulagem correta',
      'lonas gastas no fim',
      'descolamento de lona',
      'vazamento no cilindro de roda contaminando a lona',
      'regulador automático travado',
    ),
    'Fluido de freio': def(
      'nível correto e cor clara/âmbar',
      'fluido escuro ou turvo',
      'contaminado por umidade (mais de 2 anos sem troca)',
      'nível abaixo do mínimo indicando desgaste ou vazamento',
    ),
    'Mangueiras de freio': def(
      'flexíveis e totalmente secas',
      'borracha ressecada com microtrincas',
      'mangueira inchando sob pressão',
      'umedecida de fluido nas conexões',
    ),
    'Tubulações de freio': def(
      'canos rígidos íntegros e fixos',
      'oxidação superficial nos dutos sob o assoalho',
      'cano amassado por pancada',
      'vazamento em conexões',
    ),
    'Cilindro mestre': def(
      'mantém pressão constante no pedal',
      'pedal cedendo lentamente com o pé pressionado',
      'vazamento interno sem perda externa',
      'vazamento externo próximo ao hidrovácuo',
    ),
    'Freio de mão (funcionamento)': def(
      'segura o carro firme em rampa íngreme',
      'segura apenas em piso plano',
      'não trava uma das rodas traseiras',
      'cabo esticado ou enferrujado travando a roda após soltar',
    ),
    ABS: def(
      'sistema operacional sem luz de falha',
      'luz do ABS acesa ou piscando no painel',
      'sensor de roda com leitura intermitente ou falhando',
      'acionamento prematuro ou pulsação irregular em baixa velocidade',
    ),
    'Pedal do freio': def(
      'firme com curso curto e progressivo',
      'pedal borrachudo (ar no sistema)',
      'pedal duro exigindo força excessiva (falha no hidrovácuo)',
      'pedal muito baixo',
    ),
    'Ruídos nos freios': def(
      'frenagem silenciosa',
      'assobio ou chiado agudo ao frear leve',
      'raspado metálico forte (ferro com ferro)',
      'estalo na pinça em piso irregular',
    ),
    'Eficiência de frenagem': def(
      'parada reta e progressiva',
      'carro puxando para um lado ao frear',
      'distância de frenagem longa',
      'travamento prematuro de uma roda',
    ),
  },

  rodas: {
    Rodas: def(
      'alinhadas sem empenos ou trincas',
      'borda amassada por buraco',
      'ferrugem na roda de aço',
      'vibração por roda empenada',
      'arranhão profundo de guia',
    ),
    Calotas: def(
      'todas presentes, firmes e íntegras',
      'faltando uma ou mais calotas',
      'calota trincada ou ralada',
      'fixação frouxa com risco de soltar',
    ),
    'Estado dos pneus': def(
      'banda íntegra acima do indicador TWI',
      'meia vida utilizável',
      'próximo ao TWI precisando troca em breve',
      'careca (abaixo do TWI)',
      'bolha ou corte na lateral',
      'ressecamento com rachaduras nos sulcos',
    ),
    Calibragem: def(
      'pressão correta nas quatro rodas',
      'pneu murchando frequentemente (furo lento ou válvula)',
      'pressão muito baixa visualmente',
      'bico de válvula ressecado ou sem tampa',
    ),
    'Desgaste dos pneus': def(
      'desgaste uniforme em toda a largura',
      'desgaste maior nas bordas internas ou externas (alinhamento/cambagem)',
      'desgaste no centro (excesso de pressão)',
      'desgaste escamado (amortecedor ruim)',
    ),
    Estepe: def(
      'calibrado, acima do TWI e bem fixado',
      'murcho ou vazio',
      'pneu ressecado ou vencido',
      'pneu careca ou com bolha',
      'ausente no porta-malas',
    ),
    'Parafusos das rodas': def(
      'todos presentes e com torque adequado',
      'parafuso faltando',
      'cabeça espanada dificultando remoção',
      'parafuso enferrujado ou diferente do padrão',
    ),
    'Alinhamento das rodas': def(
      'geometria dentro dos parâmetros',
      'desalinhamento perceptível no desgaste dos pneus',
      'sem histórico recente de alinhamento',
    ),
    Balanceamento: def(
      'rodagem suave em qualquer velocidade',
      'vibração no volante entre 80 e 110 km/h',
      'vibração no assoalho (rodas traseiras)',
      'contrapeso faltando',
    ),
    'Idade dos pneus': def(
      'fabricação recente (DOT com menos de 5 anos)',
      'DOT entre 5 e 7 anos (atenção ao ressecamento)',
      'DOT acima de 7 anos (troca recomendada mesmo com sulco)',
      'pneu remoldado instalado',
    ),
    Macaco: def(
      'presente, lubrificado e funcional',
      'rosca dura ou enferrujada',
      'manivela ausente',
      'base empenada',
      'ausente no veículo',
    ),
    'Chave de roda': def(
      'presente e compatível com os parafusos',
      'boca espanada',
      'incompatível com o tamanho dos parafusos atuais',
      'ausente no veículo',
    ),
  },

  conforto: {
    'Ar-condicionado': def(
      'gela rápido e desarma corretamente',
      'vento apenas fresco (pouco gás)',
      'compressor não atraca',
      'cheiro forte de mofo ao ligar',
      'água pingando no carpete do passageiro (dreno entupido)',
      'ruído metálico no rolamento do compressor',
    ),
    Aquecimento: def(
      'ar quente atuando rápido',
      'não esquenta (radiador interno isolado ou entupido)',
      'comando de temperatura travado',
      'cheiro de aditivo na cabine ao ligar',
    ),
    'Ventilação': def(
      'todas as 4 velocidades funcionando',
      'funciona apenas na velocidade máxima (resistor queimado)',
      'motor ventilador roncando ou vibrando',
      'fluxo de ar muito fraco (filtro ou caixa obstruída)',
    ),
    'Circulação de ar interna': def(
      'botão/alavanca alterna entre ar externo e recirculação',
      'portinhola travada na posição aberta (entra fumaça externa)',
      'travada na recirculação (embaça vidros)',
      'acionamento quebrado',
    ),
    'Vidros elétricos (dianteiros)': def(
      'sobem e descem sincronizados sem esforço',
      'subida lenta exigindo lubrificação ou reparo',
      'função um-toque ou subida no alarme inoperante',
      'lado do passageiro inoperante',
    ),
    'Trava elétrica': def(
      'travamento e destravamento simultâneo em todas as portas',
      'uma ou mais portas não travam ou destravam',
      'atuador fraco ou fazendo ruído anormal',
      'acionamento intermitente por mau contato no chicote',
    ),
    Alarme: def(
      'acionamento, sirene e bloqueio funcionando sem falhas',
      'disparo falso ou sensor ultrassom desregulado',
      'sirene muda ou muito baixa',
      'drenando bateria com o carro parado',
    ),
    'Controles remotos': def(
      'botões responsivos e bom alcance',
      'bateria fraca ou alcance muito curto',
      'carcaça quebrada ou botão sem clique',
      'controle reserva ausente ou descodificado',
    ),
    'Carregador USB': def(
      'alimentação estável e encaixe firme',
      'mau contato soltando o cabo com vibração',
      'carregamento muito lento ou intermitente',
      'porta USB sem alimentação',
    ),
    'Iluminação interna': def(
      'luz de teto e porta-malas (se equipada) acendendo bem',
      'iluminação fraca',
      'interruptor de porta oxidado',
      'apenas acionamento manual funcionando',
    ),
    'Acessórios de organização': def(
      'porta-objetos, tampão traseiro e suportes íntegros',
      'tampão do porta-malas empenado ou sem cordinhas',
      'quebra no suporte lateral do tampão',
      'acessórios soltos gerando ruído',
    ),
  },

  documentacao: {
    'Documentos do veículo (CRLV)': def(
      'CRLV-e atual emitido e sem restrições',
      'exercício anterior atrasado',
      'restrição administrativa ou judicial (Renajud)',
      'divergência de dados no documento',
      'recibo/ATPV-e pendente',
    ),
    Licenciamento: def(
      'licenciamento do ano quitado',
      'vencido aguardando pagamento',
      'bloqueado por multas pendentes',
    ),
    IPVA: def(
      'quitado integralmente',
      'parcelado em dia',
      'parcelas vencidas em aberto',
      'dívida ativa inscrita',
    ),
    Seguro: def(
      'apólice ativa e vigente',
      'proteção veicular ativa',
      'sem seguro contratado',
      'renovação próxima do vencimento',
    ),
    'Registros de vistoria': def(
      'laudo cautelar ou vistoria anterior aprovada',
      'apontamento anterior de sinistro ou leilão',
      'histórico de vistoria sem pendências',
      'sem registros anteriores',
    ),
    'Registros de manutenção': def(
      'notas e datas recentes de óleo, filtros e correias',
      'registros parciais sem datas de correia dentada',
      'sem nenhum comprovante de manutenção preventiva',
    ),
    'Reparos anteriores (histórico)': def(
      'apenas manutenção preventiva registrada',
      'histórico de colisão leve ou funilaria',
      'histórico de retífica de motor ou câmbio',
      'passagem por enchente ou sinistro relatado',
    ),
    'Histórico de quilometragem': def(
      'hodômetro coerente com desgaste de volante, pedais e registros',
      'salto ou inconsistência entre registros',
      'painel trocado alterando marcação',
      'desgaste interno incompatível com a quilometragem exibida',
    ),
  },
};

/**
 * Compatibilidade retroativa para itens opcionais de bancos salvos antes da adequação
 * ao Classic LS 2013 (não são mais semeados no catálogo padrão, mas continuam
 * funcionando com opções técnicas caso já existam no IndexedDB local do usuário).
 */
const LEGACY_OPTIONAL_DIAGNOSTICS: Record<string, DiagnosticDefinition> = {
  'rebatimento do banco traseiro': def(
    'mecanismo funcional (se equipado)',
    'trava dura ou emperrada',
    'não equipado nesta versão',
  ),
  abs: def(
    'sistema operacional sem luz de falha (se equipado)',
    'luz do ABS acesa no painel',
    'sensor de roda com falha',
    'não equipado nesta versão',
  ),
  'trava eletrica': def(
    'travamento simultâneo funcional (acessório instalado)',
    'uma ou mais portas sem acionamento',
    'mau contato ou atuador fraco',
    'não equipado nesta versão',
  ),
  alarme: def(
    'acionamento e bloqueio funcionais (acessório instalado)',
    'disparo falso ou sensor desregulado',
    'drenando bateria em repouso',
    'não equipado nesta versão',
  ),
  'controles remotos': def(
    'botões responsivos e alcance normal (acessório instalado)',
    'bateria fraca ou alcance curto',
    'carcaça quebrada ou botão sem clique',
    'não equipado nesta versão',
  ),
  'carregador usb': def(
    'alimentação estável sem folga (acessório instalado)',
    'mau contato na tomada 12V',
    'sem carregamento',
    'não equipado nesta versão',
  ),
};

/** Opções técnicas fallback apenas para itens personalizados criados manualmente pelo usuário. */
export const CUSTOM_ITEM_DIAGNOSTICS: DiagnosticDefinition = def(
  'íntegro e em funcionamento normal',
  'desgaste visível ou folga',
  'necessita limpeza ou ajuste',
  'defeito funcional exigindo reparo',
  'componente danificado ou ausente',
);

/** Aliases de nomes presentes entre catálogo mestre e variações filtradas por veículo. */
const ITEM_NAME_ALIASES: Record<string, { categoryKey?: string; targetName: string }> = {
  [normalize('Botões dos vidros elétricos')]: {
    categoryKey: 'vidros',
    targetName: 'Botões dos vidros elétricos (dianteiros)',
  },
  [normalize('Botões dos vidros elétricos (traseiros)')]: {
    categoryKey: 'vidros',
    targetName: 'Botões dos vidros elétricos (dianteiros)',
  },
  [normalize('Manivelas dos vidros manuais')]: {
    categoryKey: 'vidros',
    targetName: 'Manivelas dos vidros manuais (traseiros)',
  },
  [normalize('Manivelas dos vidros manuais (dianteiros)')]: {
    categoryKey: 'vidros',
    targetName: 'Manivelas dos vidros manuais (traseiros)',
  },
  [normalize('Vidros elétricos')]: {
    categoryKey: 'conforto',
    targetName: 'Vidros elétricos (dianteiros)',
  },
  [normalize('Vidros elétricos (traseiros)')]: {
    categoryKey: 'conforto',
    targetName: 'Vidros elétricos (dianteiros)',
  },
};

// Índice normalizado pré-computado para consulta O(1)
const NORMALIZED_BY_CAT = new Map<string, Map<string, DiagnosticDefinition>>();
const NORMALIZED_GLOBAL = new Map<string, DiagnosticDefinition>();

for (const [catKey, itemsMap] of Object.entries(DIAGNOSTICS_BY_CATEGORY)) {
  const catIndex = new Map<string, DiagnosticDefinition>();
  for (const [itemName, definition] of Object.entries(itemsMap)) {
    const norm = normalize(itemName);
    catIndex.set(norm, definition);
    if (!NORMALIZED_GLOBAL.has(norm)) NORMALIZED_GLOBAL.set(norm, definition);
  }
  NORMALIZED_BY_CAT.set(catKey, catIndex);
}

/**
 * Retorna a definição técnica exata de opções para um item de inspeção.
 * - Primeiro tenta correspondência exata na categoria informada (resolve nomes próximos como Iluminação interna).
 * - Depois tenta aliases de compatibilidade retroativa (bancos salvos anteriormente).
 * - Depois tenta busca global por nome normalizado.
 * - Por fim, verifica itens opcionais legados ou retorna fallback técnico para itens customizados pelo usuário.
 */
export function getDiagnosticOptionsForItem(
  itemName: string,
  categoryKey?: string,
): { definition: DiagnosticDefinition; matchedCatalog: boolean } {
  const norm = normalize(itemName);
  const alias = ITEM_NAME_ALIASES[norm];
  const resolvedNorm = alias ? normalize(alias.targetName) : norm;
  const resolvedCat = categoryKey || alias?.categoryKey;

  if (resolvedCat) {
    const catMap = NORMALIZED_BY_CAT.get(resolvedCat);
    const directInCat = catMap?.get(norm) ?? catMap?.get(resolvedNorm);
    if (directInCat) return { definition: directInCat, matchedCatalog: true };
  }

  const directGlobal = NORMALIZED_GLOBAL.get(norm) ?? NORMALIZED_GLOBAL.get(resolvedNorm);
  if (directGlobal) return { definition: directGlobal, matchedCatalog: true };

  const legacy = LEGACY_OPTIONAL_DIAGNOSTICS[norm];
  if (legacy) return { definition: legacy, matchedCatalog: true };

  return { definition: CUSTOM_ITEM_DIAGNOSTICS, matchedCatalog: false };
}

export const TOTAL_DIAGNOSTIC_ITEMS = Object.values(DIAGNOSTICS_BY_CATEGORY).reduce(
  (sum, map) => sum + Object.keys(map).length,
  0,
);
