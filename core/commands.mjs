// The one list of commands: the menu, `tvk help` and the README show it.
export const COMMANDS = [
  ['tvk', 'Abre o menu: escolhe o que rodar e confere a configuração'],
  ['tvk init [--full]', 'Configura o projeto: lê o que existe e pergunta só o que faltou. Com `--full`, pergunta tudo'],
  ['tvk config', 'Mostra a configuração e altera uma resposta por vez, inclusive o webhook dos avisos'],
  ['tvk notify', 'Escolhe quem recebe os avisos deste projeto e envia um teste'],
  ['tvk doctor [--provider claude|agy]', 'Confere se o projeto está pronto para rodar, sem gastar cota'],
  ['tvk refine [pedido] [--provider claude|agy]', 'Abre o agente para escrever com você o roadmap e as fases'],
  ['tvk run [arquivo] [--pr]', 'Roda o roadmap, ou um documento de fases, em segundo plano e abre o painel'],
  ['tvk run --provider claude|agy', 'Escolhe o agente desta execução: Claude Code ou Antigravity CLI. Sem isto, vale o do projeto'],
  ['tvk run --fallback', 'Igual, mas o outro agente continua se este ficar sem cota ou fora do ar'],
  ['tvk run --restart', 'Igual, mas recomeça a fase interrompida em vez de continuar dela'],
  ['tvk watch', 'Abre o painel da execução deste projeto. Fora de um projeto, lista todas'],
  ['tvk ps', 'Lista o que está rodando em todos os projetos'],
  ['tvk pause', 'Pausa antes da próxima etapa'],
  ['tvk resume', 'Continua uma execução pausada'],
  ['tvk stop', 'Para a execução deste projeto'],
  ['tvk status [roadmap] [--all]', 'Mostra a situação dos pacotes com funcionalidade a entregar. Com `--all`, do roadmap inteiro'],
  ['tvk test', 'Roda os testes do próprio harness, sem gastar cota'],
  ['tvk help', 'Mostra esta lista'],
];

export function helpText() {
  const width = Math.max(...COMMANDS.map(([usage]) => usage.length));
  return [
    'Comandos (tvk ou torvik):',
    ...COMMANDS.map(([usage, text]) => `  ${usage.padEnd(width)}  ${text}`),
    '',
    'No painel: [p] pausa ou continua, [s] para a execução, [q] fecha só o painel.',
  ].join('\n');
}

export const helpTable = () =>
  ['| Comando | O que faz |', '|---|---|', ...COMMANDS.map(([usage, text]) => `| \`${usage}\` | ${text} |`)].join('\n');
