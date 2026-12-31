// The one list of commands: the menu, `vik help` and the README show it.
export const COMMANDS = [
  ['vik', 'Abre o menu: escolhe o que rodar e confere a configuração'],
  ['vik init [--full]', 'Configura o projeto: lê o que existe e pergunta só o que faltou. Com `--full`, pergunta tudo'],
  ['vik config', 'Mostra a configuração e altera uma resposta por vez, inclusive o webhook dos avisos'],
  ['vik notify', 'Escolhe quem recebe os avisos deste projeto e envia um teste'],
  ['vik doctor', 'Confere se o projeto está pronto para rodar, sem gastar cota'],
  ['vik refine [pedido]', 'Abre o Claude Code para escrever com você o roadmap e as fases'],
  ['vik run [arquivo] [--pr]', 'Roda o roadmap, ou um documento de fases, em segundo plano e abre o painel'],
  ['vik run --restart', 'Igual, mas recomeça a fase interrompida em vez de continuar dela'],
  ['vik watch', 'Abre o painel da execução deste projeto. Fora de um projeto, lista todas'],
  ['vik ps', 'Lista o que está rodando em todos os projetos'],
  ['vik pause', 'Pausa antes da próxima etapa'],
  ['vik resume', 'Continua uma execução pausada'],
  ['vik stop', 'Para a execução deste projeto'],
  ['vik status [roadmap]', 'Mostra a situação de cada funcionalidade do roadmap'],
  ['vik test', 'Roda os testes do próprio harness, sem gastar cota'],
  ['vik help', 'Mostra esta lista'],
];

export function helpText() {
  const width = Math.max(...COMMANDS.map(([usage]) => usage.length));
  return [
    'Comandos (vik ou torvik):',
    ...COMMANDS.map(([usage, text]) => `  ${usage.padEnd(width)}  ${text}`),
    '',
    'No painel: [p] pausa ou continua, [s] para a execução, [q] fecha só o painel.',
  ].join('\n');
}

export const helpTable = () =>
  ['| Comando | O que faz |', '|---|---|', ...COMMANDS.map(([usage, text]) => `| \`${usage}\` | ${text} |`)].join('\n');
