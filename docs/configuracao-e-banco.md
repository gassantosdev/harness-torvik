# Configuração e banco

Desenho aprovado em 30/12/2026. Os nomes podem ser ajustados no desenvolvimento, com registro em [decisões](decisoes.md).

## torvik.config.json

Fica na raiz do projeto, sem segredos nem dados pessoais.

```json
{
  "version": 1,
  "projectId": "3f9c1e7a",
  "preset": "nestjs",
  "architecture": "ports-and-adapters",
  "personalData": false,
  "tasks": { "source": "files", "roadmap": "docs/specs/roadmap.md" },
  "git": { "base": "main", "branch": "feat/{feature}", "openPr": false, "visible": true },
  "setup": ["docker compose up -d --wait db"],
  "checks": [
    { "name": "lint", "run": "npm run lint" },
    { "name": "testes", "run": "npm test" },
    { "name": "e2e", "run": "npm run test:e2e", "when": "last-phase" }
  ],
  "provider": "claude",
  "fallback": false,
  "models": { "implement": "sonnet", "review": "opus" },
  "providers": {
    "agy": {
      "implement": { "model": "gemini-4-neon", "effort": "medium" },
      "review": { "model": "gemini-4-neon", "effort": "xhigh" }
    }
  },
  "limits": { "attempts": 3, "timeout": "30m", "maxCostUsd": null },
  "onFailure": { "countdown": "5m", "maxFailedInRow": 2 },
  "onQuota": { "maxWait": "5h", "pauseAt": 0.95 },
  "protect": { "paths": [], "commands": [], "blankEnv": [] }
}
```

| Campo | Para que serve |
|---|---|
| `version` | Formato do arquivo, para conversão futura |
| `projectId` | Gerado no init. Identifica o projeto no banco, mesmo que a pasta mude de lugar. Cada projeto precisa do seu |
| `name` | Opcional. Nome do projeto no terminal e nos avisos, como "Síndico IA", em uma linha. Sem ele, vale o da pasta, com espaços, inicial maiúscula e siglas comuns em maiúsculas: `sindico-ia` vira "Sindico IA" |
| `preset` | `nestjs`, `nextjs`, `vite` (React com Vite) ou `other`: regras, comandos e sites liberados para o agente. `other` só tem as regras gerais |
| `architecture` | Regras que o agente segue e o revisor cobra: `use-cases`, `ports-and-adapters` e `nest-modules` (NestJS), `feature-folders` e `layers` (Next.js e React com Vite), ou um documento `.md` do projeto. Sem ela, vale o que o código já faz |
| `personalData` | `true` acrescenta as regras de dados pessoais |
| `git.branch` | Nome da branch de cada funcionalidade; `{feature}` é o nome do documento de fases. Não troque com uma funcionalidade em andamento: a branch antiga não seria encontrada |
| `git.visible` | `true` permite versionar `.claude/`, `.harness/`, `CLAUDE.md`, `AGENTS.md` e o `torvik.config.json`. `false` mantém todos fora do Git, como no `portfolio`, e também `GEMINI.md` e as pastas do `agy`, se o projeto ainda não os versiona; nesse caso, deixe o roadmap em `.harness/`. O `.ralph/` fica sempre fora |
| `setup` | Comandos que rodam antes do loop, na ordem. Num roadmap, rodam a cada funcionalidade: precisam poder repetir. Se um falhar ou alterar arquivos do projeto, o loop para |
| `checks` | Checagens, na ordem. Com `paths`, a checagem só roda se algo mudou neles, como `["web"]`. Com `"when": "last-phase"`, só na última fase, uma vez, depois da aprovação do revisor. O agente recebe permissão para rodar cada uma, mas, das de última fase, só com os arquivos escolhidos: a rodada inteira é bloqueada. As de toda fase também rodam quando o agente termina, para ele corrigir antes da conferência. O revisor recebe a lista do que já passou, do que não rodou e do que roda depois dele, e não repete a primeira. Só roda o que está na lista: se o projeto tem `test:e2e` fora dela, o loop avisa |
| `provider` | Agente que executa: `claude` (Claude Code, o padrão) ou `agy` (Antigravity CLI) |
| `fallback` | `true` faz o outro agente continuar quando o escolhido fica sem cota ou sai do ar. Veja [Agentes](agentes.md) |
| `models` | Modelos do Claude Code. Não valem para o `agy` |
| `providers` | Opcional. Modelo (`model`) e esforço (`effort`: `low`, `medium`, `high`, `xhigh` ou `max`) de cada agente, por papel. Vence `models`. O que faltar usa o padrão do agente, que no `agy` é o do exemplo. Ao trocar só o modelo, o esforço padrão não é enviado, porque o outro modelo pode não aceitá-lo |
| `onFailure` | Contagem do menu e quantas funcionalidades seguidas podem falhar |
| `onQuota` | Espera máxima e uso a partir do qual o harness se antecipa |
| `protect` | Caminhos e comandos proibidos, e variáveis que chegam vazias ao agente |

O agente também não usa o comando `tvk` nem acessa a pasta de instalação nem o banco. Isso não se configura.

O `protect` só acrescenta: os bloqueios do harness valem mesmo com ele vazio.

- `paths`: pasta ou arquivo, sem `*`. O agente pode ler, mas não alterar, criar nem apagar. O loop confere depois de cada sessão e para se algo mudou.
- `appendOnly`: pasta que só aceita arquivo novo, como a de casos de eval. Os que já estão no Git não mudam. As migrations já funcionam assim.
- `localEnv`: variáveis com endereço que precisa ser desta máquina, como `DATABASE_URL`. O loop confere o ambiente e os `.env` da raiz antes do `setup`, e para sem mostrar o valor.
- `commands`: proibidos para o agente em qualquer posição da linha. `prisma studio` bloqueia também `npx prisma studio --port 5555`. É uma comparação de texto: evita engano, não quem queira contornar.
- `blankEnv`: nomes de variáveis que chegam vazias ao `setup`, ao agente e às checagens. Não vale para ferramenta que faz o `.env` substituir o ambiente.

Exemplo com banco local e um front em `web/`:

```jsonc
"setup": ["docker compose up -d --wait db", "npx prisma migrate deploy"],
"checks": [
  { "name": "prisma", "run": "npx prisma generate" },
  { "name": "testes", "run": "npm test" },
  { "name": "web", "run": "npm --prefix web run build", "paths": ["web"] },
  { "name": "e2e", "run": "npx prisma migrate deploy && npm run test:e2e", "when": "last-phase" }
],
"protect": { "localEnv": ["DATABASE_URL"], "appendOnly": ["evals"] }
```

Eval gasta dinheiro, então não fica na configuração: a fase aprova cada um com a linha ``Evals aprovados: `npm run eval:nome` ``, e só esses o agente pode rodar.

Regras de leitura:

- Obrigatórios: `version`, `projectId`, `preset` e `checks`, que pode ser uma lista vazia. Os outros usam os valores do exemplo; `architecture`, `setup` e `protect` começam vazios.
- Campo desconhecido é erro, para um nome digitado errado não ser ignorado.
- Todos os erros aparecem juntos. Se a versão for desconhecida, só ela é informada.
- Uma variável `RALPH_*` definida no terminal vence o arquivo, só naquela execução. Para o agente: `RALPH_PROVIDER`, `RALPH_FALLBACK` (`1` ou `0`), `RALPH_MODEL`, `RALPH_REVIEW_MODEL`, `RALPH_EFFORT` e `RALPH_REVIEW_EFFORT`. O `--provider` vence todas.
- Um nome curto do Claude, como `opus`, é recusado no `agy`, venha de onde vier.

## Perguntas do init

`tvk init` lê o projeto antes e faz só estas:

| Pergunta | Quando |
|---|---|
| Nome do projeto | Sempre, com o da pasta como sugestão |
| Tipo, arquitetura e dados pessoais | Se a leitura não respondeu. Com o tipo `other`, a arquitetura não é perguntada |
| Roadmap | Se houver mais de um |

O que foi descoberto e os valores padrão aparecem no resumo, onde cada item pode ser corrigido pelo número antes de gravar. `tvk init --full` faz todas as perguntas abaixo, e `tvk config` altera uma por vez, com as mesmas explicações.

O init termina oferecendo os avisos: pede o endereço e a chave do webhook, que o `tvk config` altera depois, e os destinatários, que ficam com o `tvk notify`. O endereço e a chave valem para a máquina toda e não vão para o `torvik.config.json`. Se a conferência não achar ⛔, quem recebe os avisos ganha uma mensagem com a configuração aplicada; se achar, ela sai no primeiro `tvk doctor` sem ⛔.

| Tema | Perguntas |
|---|---|
| Projeto | Nome? Tipo? Arquitetura? |
| Tarefas | Onde fica o roadmap? |
| Git | Branch base? Formato da branch? Abre PR? O harness aparece no Git? |
| Qualidade | Quais checagens? |
| Execução | Agente? Agente reserva? Modelos? Tentativas? Tempo e custo máximos? |
| Falha | Tempo da contagem? Quanto esperar pela cota? |
| Ambiente | O que subir antes? Quais variáveis apontam para produção? |
| Proteção | Quais pastas e comandos são proibidos? |
| Dados | Há dados pessoais? |
| Notificação | Quais plataformas, quais destinatários e quais eventos? |

| Plataforma | O init pede | Fica no n8n |
|---|---|---|
| Discord | ID do canal | Token do bot |
| Telegram | Um ou mais IDs de chat, depois de a pessoa iniciar a conversa com o bot, ou de grupo | Token do bot |
| WhatsApp | Um ou mais números com DDI e DDD | A escolha do serviço que entrega (Evolution ou API da Meta) e as credenciais dele |

Um projeto pode usar mais de uma plataforma. No Telegram e no WhatsApp, separe os destinatários por vírgula.

## Banco

`~/.local/share/torvik/torvik.db`, com acesso só do usuário.

| Tabela | Guarda |
|---|---|
| `projects` | ID, nome, pasta e se a mensagem com a configuração ainda está devida |
| `recipients` | Plataforma, destinatário, eventos que recebe e se está desligado, por projeto |
| `features` | Ordem, dependências, status, especificação congelada e ID externo |
| `phases` | Fases de cada funcionalidade e a situação de cada uma |
| `tasks` | Tarefas de cada fase: pendente, a confirmar ou pronta |
| `runs` | Cada execução: início, fim e resultado |
| `attempts` | Número, motivo da reprovação, orientação do usuário, referência do código incompleto e etapa em que continua |
| `steps` | Implementação, checagens e revisão: resultado, agente, custo ou tokens, duração e sessão |
| `events` | Avisos enviados e pendentes |
| `deliveries` | Resultado de cada aviso por destinatário: entregue, dispensado ao religar, ou a causa da falha |

Não guarda: código, conversa completa do agente, segredos nem conteúdo do `.env`.
