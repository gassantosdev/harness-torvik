// Why each question matters, an example and what to answer. `tvk init` and
// `tvk config` show the same text. It fits four lines of 80 columns: a line
// break here is one on the screen.

/** By field of torvik.config.json: [why, example, advice] */
const HELP = {
  name: [
    'identifica o projeto no terminal, no painel e nos avisos.',
    'Síndico IA, para a pasta sindico-ia.',
    'o nome que as pessoas conhecem. Sem nome, vale o da pasta.',
  ],
  preset: [
    'define as regras, os comandos e os sites liberados para o agente.',
    'uma API com controllers é NestJS; um site com páginas é Next.js.',
    'o tipo do código que fica na raiz do projeto.',
  ],
  architecture: [
    'o agente segue essas regras, e o revisor reprova o que fugir delas.',
    'em use cases, cada ação tem um arquivo: create-user.use-case.ts.',
    'a que o código já usa. Na dúvida, nenhuma em especial.',
  ],
  personalData: [
    'com sim, o agente e o revisor seguem também as regras da LGPD.',
    'cadastro com nome, e-mail, CPF, telefone ou endereço.',
    'sim, se o projeto guarda qualquer dado de uma pessoa.',
  ],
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
  'tasks.roadmap': [
    'é a lista de funcionalidades que o tvk run executa, em ordem.',
    'docs/specs/roadmap.md.',
    'o que já existe. Se ficar fora do Git, use .harness/.',
  ],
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
  'models.implement': [
    'é o modelo do Claude que escreve o código. Os maiores gastam mais.',
    'sonnet, opus ou o nome completo de um modelo.',
    'sonnet.',
  ],
  'models.review': [
    'é o modelo do Claude que confere cada fase e pode reprová-la.',
    'opus, sonnet ou o nome completo de um modelo.',
    'opus, para a revisão ser mais exigente.',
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
    'cota é o limite de uso da sua conta no Claude. Quando acaba, a\n    execução espera a renovação, até este tempo.',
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
  const [why, example, advice] = help;
  return `  Por quê: ${why}\n  Exemplo: ${example}\n  Recomendação: ${advice}`.split('\n');
}
