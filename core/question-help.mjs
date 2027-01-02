// Why each question matters, an example and what to answer. `tvk init` and
// `tvk config` show the same text. It fits four lines of 80 columns: a line
// break here is one on the screen.

/**
 * By field of torvik.config.json: [why, example, advice]. Empty in the ones
 * that `tvk init` asks without `--full`: there, only the question.
 */
const HELP = {
  name: [],
  preset: [],
  architecture: [],
  personalData: [],
  checks: [
    'checagem é um comando que aprova ou reprova cada fase.',
    'npm run lint, npm test e npm run build.',
    'todas as encontradas.',
  ],
  setup: [
    'roda antes de cada funcionalidade. Se um falhar, a execução para.',
    'docker compose up -d --wait, para subir o banco local.',
    'só comandos que podem ser repetidos sem estragar nada.',
  ],
  'git.visible': [
    'com não, a configuração, o roadmap e as regras ficam só nesta\n    máquina.',
    'não, no repositório de um cliente que não usa o harness.',
    'sim, para a equipe usar a mesma configuração.',
  ],
  'tasks.roadmap': [],
  'git.base': [
    'cada funcionalidade parte dela, e o PR é aberto para ela.',
    'main.',
    'a branch principal do repositório.',
  ],
  'git.branch': [
    'dá nome às branches. {feature} vira o nome da funcionalidade.',
    'feat/{feature} cria a branch feat/login.',
    'não troque com uma funcionalidade em andamento.',
  ],
  'git.openPr': [
    'PR é o pedido de revisão no GitHub. Com sim, o código entregue é\n    enviado para lá, e o PR é aberto.',
    'a branch feat/login vira um PR para a main.',
    'sim, só com o gh instalado e com login feito.',
  ],
  provider: [
    'é o programa que escreve e revisa o código. Dá para trocar em uma\n    execução com `tvk run --provider`.',
    'com agy, os modelos vêm de providers.agy, no torvik.config.json.',
    'o que você já usa e em que tem cota.',
  ],
  fallback: [
    'sem cota, ou com o serviço fora do ar, a fase segue com o outro\n    agente em vez de esperar ou parar.',
    'o Claude Code fica sem cota, e o Antigravity CLI continua.',
    'sim, se você tem os dois instalados e com login.',
  ],
  'models.implement': [
    'escreve o código. Os maiores gastam mais. Só vale no Claude Code.',
    'sonnet, opus ou o nome completo de um modelo.',
    'sonnet.',
  ],
  'models.review': [
    'confere cada fase e pode reprová-la. Só vale no Claude Code.',
    'opus, sonnet ou o nome completo de um modelo.',
    'opus, para a revisão ser mais exigente.',
  ],
  'providers.claude.implement.effort': [
    'controla quanto o Claude Code raciocina ao implementar.',
    'low, medium, high, xhigh ou max.',
    'padrão do modelo, ou high para fases mais complexas.',
  ],
  'providers.claude.review.effort': [
    'controla quanto o Claude Code raciocina ao revisar cada fase.',
    'high, max ou padrão do modelo.',
    'padrão do modelo, ou high para uma revisão mais exigente.',
  ],
  'providers.agy.implement.model': [
    'escreve o código quando o Antigravity CLI roda (principal ou\n    reserva).',
    'gemini-4-neon. Rode `agy models` para ver os disponíveis.',
    'gemini-4-neon.',
  ],
  'providers.agy.implement.effort': [
    'controla quanto o Antigravity CLI raciocina ao implementar.',
    'low, medium, high, xhigh ou max.',
    'medium no gemini-4-neon, ou padrão do modelo em outros.',
  ],
  'providers.agy.review.model': [
    'confere cada fase e pode reprová-la quando o Antigravity CLI roda.',
    'gemini-4-neon. Rode `agy models` para ver os disponíveis.',
    'gemini-4-neon.',
  ],
  'providers.agy.review.effort': [
    'controla quanto o Antigravity CLI raciocina ao revisar cada fase.',
    'xhigh, high ou padrão do modelo.',
    'xhigh no gemini-4-neon, para a revisão ser mais exigente.',
  ],
  'limits.attempts': [
    'é quantas vezes o agente tenta entregar uma fase antes de ela falhar.',
    'com 3, a fase falha depois da terceira reprovação.',
    '3. Mais tentativas gastam mais cota.',
  ],
  'limits.timeout': [
    'sessão é uma chamada do agente. Passou deste tempo, é encerrada.',
    '30m, 1h.',
    '30m. Aumente se as fases forem grandes.',
  ],
  'limits.maxCostUsd': [
    'teto de custo: ao passar deste valor, a execução para e o que foi\n    feito fica guardado.',
    '10, para parar perto de US$ 10.',
    'defina um se você paga por uso, com chave de API.',
  ],
  'onFailure.countdown': [
    'sem resposta neste tempo, seguem as outras funcionalidades.',
    '5m, 1h.',
    '5m. Aumente se você responde de longe.',
  ],
  'onFailure.maxFailedInRow': [
    'falhas seguidas costumam ter a mesma causa. Neste número, a\n    execução encerra.',
    'com 2, a segunda falha seguida encerra.',
    '2.',
  ],
  'onQuota.maxWait': [
    'cota é o limite de uso da sua conta no agente. Quando acaba, a\n    execução espera a renovação, até este tempo.',
    '5h.',
    '5h, porque a cota se renova a cada 5 horas.',
  ],
  'protect.localEnv': [
    'a execução não começa se uma delas apontar para outro servidor.',
    'DATABASE_URL.',
    'todas as que têm o endereço de um banco.',
  ],
  'protect.blankEnv': [
    'o agente recebe estas variáveis sem valor e não consegue usá-las.',
    'STRIPE_SECRET_KEY.',
    'chaves de pagamento, de envio e de produção.',
  ],
  'protect.paths': [
    'o agente pode ler, mas a execução para se ele mudar algo nelas.',
    'infra.',
    'o que só uma pessoa deve mudar. Escreva sem *.',
  ],
  'protect.commands': [
    'o agente é impedido de rodar o comando, também com npx antes.',
    'vercel, prisma studio.',
    'os que publicam ou acessam produção.',
  ],
};

export function explain({ where, name }) {
  const help = HELP[where.join('.')];
  if (!help) throw new Error(`Falta a explicação da pergunta "${name}", em question-help.mjs.`);
  if (help.length === 0) return [];
  const [why, example, advice] = help;
  return `  Por quê: ${why}\n  Exemplo: ${example}\n  Recomendação: ${advice}`.split('\n');
}
