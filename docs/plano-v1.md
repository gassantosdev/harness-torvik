# Plano da primeira versão

Escrito em 30/12/2026. As [decisões](decisoes.md) explicam o porquê; aqui está o que fazer, em que ordem e como comprovar.

Cada etapa termina com todos os testes verdes e com algo que já dá para usar. Os testes usam um agente falso e não gastam cota, salvo onde está dito.

| # | Etapa | Depende de | Situação |
|---|---|---|---|
| 1 | Núcleo fora do projeto | — | concluída em 30/12 |
| 2 | Banco e retomada por etapa | 1 | concluída em 30/12 |
| 3 | Cota | 2 | concluída em 30/12 |
| 4 | Falha e menu | 2 | concluída em 30/12 |
| 5 | Init, config e doctor | 1, 2 | concluída em 30/12 |
| 6 | Notificações | 2, 5 | em conferência: falta testar cada canal |
| 7 | Validação real | 1 a 6 | pendente |

## Estrutura do repositório

```
harness_torvik/
├── bin/             comando `tvk`, ou `torvik`
├── core/            loop, roadmap, painel, menu, dependências
├── store/           banco: esquema, migrações, acesso
├── init/            perguntas, detecção, doctor
├── claude/          hooks, agentes, prompts, refinar-projeto
├── presets/         nestjs, nextjs
├── notify/          envio do evento
├── templates/       modelos de roadmap e fases
├── tests/           com agente falso
└── docs/
```

## Etapa 1: núcleo fora do projeto

O `torvik` roda um documento de fases num projeto que só tem o `torvik.config.json`, escrito à mão.

| Tarefa | Teste que comprova |
|---|---|
| 1.1 Provar que hooks, permissões e agentes funcionam carregados de fora (`--settings`, `--agents`), junto com o `.claude/` do projeto. **Gasta um pouco de cota** | Num repositório temporário, o hook externo bloqueia a leitura do `.env`, a permissão externa vale, o `reviewer` externo responde e o que é do projeto continua valendo |
| 1.2 Trazer do `portfolio` loop, painel, roadmap, menu, libs, hooks, agentes, prompts e testes | Os testes trazidos passam no novo repositório. Um hook externo bloqueia também dentro de um subagente |
| 1.3 Ler e validar o `torvik.config.json` | Campo faltando, tipo errado ou versão desconhecida param com mensagem clara |
| 1.4 Trocar por configuração o que é fixo: checagens, pastas de código, `setup`, `blankEnv`, caminhos e comandos, `git.branch` e `git.visible` | O mesmo loop passa com uma configuração `nestjs` e outra `nextjs` |
| 1.5 Trazer do `sindico-ia` a subida do banco local, a checagem do `web/` e os evals aprovados | Cada opção roda quando configurada e não roda quando ausente |
| 1.6 Comando `tvk` (ou `torvik`), instalado na máquina, com execução em segundo plano, uma por projeto (D12) | Funciona de qualquer subpasta de um projeto e recusa fora de um repositório Git. Fechar o painel não para a execução |
| 1.7 Proteger a configuração, a pasta do harness, o banco e o registro das execuções contra o agente, e impedir que ele use o `tvk` | Alterar qualquer um durante a fase para o loop. Um projeto com `disableAllHooks: true` continua sem acesso ao `.env` |

**Se a 1.1 falhar, o desenho é revisto antes da 1.2.**

## Etapa 2: banco e retomada por etapa

Interromper e rodar de novo continua do mesmo ponto.

| Tarefa | Teste que comprova |
|---|---|
| 2.1 Criar o banco com migrações versionadas e definir a versão mínima do Node (D13) | Banco novo e banco de versão anterior chegam ao mesmo esquema |
| 2.2 Tentar de novo quando o banco estiver ocupado | Quatro processos gravam ao mesmo tempo sem perder registro |
| 2.3 Impedir duas execuções no mesmo projeto | A segunda é recusada; a trava de um processo morto é liberada |
| 2.4 Gravar plano, tentativas, etapas e custos | O banco reflete uma execução completa, com aprovação e reprovação |
| 2.5 Salvar o código incompleto num ponto próprio do Git, no lugar do `git stash` | Arquivos novos, alterados e apagados são restaurados; arquivos ignorados, como o `.env`, não entram |
| 2.6 Retomar da etapa interrompida (D14) | Interromper na implementação, nas checagens e na revisão retoma em cada uma; se faltava a revisão, só ela roda |
| 2.7 Entregar ao agente a última reprovação, com as tarefas "a confirmar" | O pedido enviado ao agente contém o motivo e a lista |
| 2.8 Conferir banco e Git na retomada | Fase commitada conta como entregue mesmo se o banco não souber; documento alterado desde a falha gera aviso |
| 2.9 Painel lendo o banco | Depois da retomada, a lista continua completa, com o que já foi entregue |

## Etapa 3: cota

A falta de cota vira espera, não falha.

| Tarefa | Teste que comprova |
|---|---|
| 3.1 Reconhecer a falta de cota pelos dados do Claude Code (`rate_limit_event`, erro 429), não pelo texto | Os registros reais de 25/12 e 29/12, sem conteúdo do projeto, são reconhecidos; outro erro não é |
| 3.2 Confirmar com uma chamada mínima, no mesmo modelo da etapa | Se a chamada passa, a etapa segue sem espera |
| 3.3 Esperar até a renovação, no máximo 5 horas, com contagem no painel | O agente falso sem cota espera e retoma só a etapa interrompida |
| 3.4 Tentar algumas vezes depois do horário e só então disparar o erro | Cota que não volta termina em erro claro, com tudo salvo |
| 3.5 Com 95% de uso, esperar antes de outra etapa se a renovação estiver próxima | Perto da renovação, espera; longe dela, segue |
| 3.6 Limite semanal: salvar, avisar a data e encerrar | Não espera, e a retomada continua do ponto |
| 3.7 Não contar a espera como tentativa nem falha | O número de tentativas não muda |

## Etapa 4: falha e menu

| Tarefa | Teste que comprova |
|---|---|
| 4.1 Salvar tudo antes de abrir o menu | Encerrar o processo durante a contagem não perde nada |
| 4.2 Menu com contagem de 5 minutos, configurável | Qualquer tecla cancela; o fim da contagem segue adiante |
| 4.3 Continuar e continuar com orientação | O código é mantido, há mais 3 tentativas e a orientação chega ao agente |
| 4.4 Recomeçar a fase | O código anterior sai da árvore e continua recuperável; se a fase criou migration, há aviso |
| 4.5 Pular e sair | Pular bloqueia só as dependentes; sair permite retomar depois |
| 4.6 Encerrar com duas falhas seguidas | Duas seguidas encerram; uma entrega entre elas zera a conta |
| 4.7 Resumo final com menu das que falharam | Lista todas, com o motivo de cada uma |
| 4.8 Carregar uma funcionalidade por vez, congelada ao começar | Mudança na próxima é lida; mudança na atual gera aviso e não altera a execução |
| 4.9 Não rodar especificação sem aprovação | A não aprovada gera aviso e espera |
| 4.10 Execução sem terminal | Não trava esperando tecla: usa a contagem |

A aprovação é a linha `**Status:** aprovada` no topo do documento de fases (D17).

## Etapa 5: init, config e doctor

| Tarefa | Teste que comprova |
|---|---|
| 5.1 Detectar gerenciador, scripts, branch base, framework e skills | Repositórios de exemplo NestJS, Next.js e sem testes dão o resultado esperado |
| 5.2 `torvik init` rápido e completo | As respostas geram uma configuração válida; cancelar não grava nada |
| 5.3 Pasta vazia: perguntar e criar a base na primeira funcionalidade | Ao fim dela, os comandos são detectados e gravados |
| 5.4 Presets `nestjs` e `nextjs`: as instruções vieram na 1.4 | Cada um gera checagens e permissões próprias |
| 5.5 Arquitetura válida para o agente e o revisor | As regras escolhidas aparecem nos dois pedidos |
| 5.6 `torvik config` | Altera uma resposta sem mexer nas outras |
| 5.7 `torvik doctor` | Acusa comando negado, ferramenta ausente, variável de produção e pasta não confiável, sem chamar o Claude |
| 5.8 Trazer o `refinar-projeto` e os modelos, como `tvk refine` (D18) | Os documentos gerados são aceitos pelo loop |

## Etapa 6: notificações

| Tarefa | Teste que comprova |
|---|---|
| 6.1 Evento versionado com ID, projeto, funcionalidade, fase, tentativa, custo, duração e destinatários | O formato é validado; não há código nem segredo |
| 6.2 Tipos novos: aguardando cota, aguardando resposta e resumo final | Cada situação gera um evento, uma vez |
| 6.3 Guardar e reenviar o que não foi entregue | Com o n8n fora, a execução segue; quando volta, chega sem duplicar |
| 6.4 Cadastro de destinatários no init | O dado fica no banco e não aparece no arquivo versionado nem no log |
| 6.5 Workflow novo **no repositório `n8n`**, com um caminho por canal | Conferência manual em cada canal com credencial |
| 6.6 Mensagem de teste no init | Pergunta se chegou e permite corrigir |

O workflow atual continua atendendo o `sindico-ia` e o `portfolio` até a troca deles.

## Etapa 7: validação real

**Gasta cota.**

| Tarefa | Como conferir |
|---|---|
| 7.1 `malhalog`, que nunca teve harness: uma funcionalidade pequena | Do init ao fim, com uma interrupção proposital |
| 7.2 `sindico-ia`: trocar a cópia pelo `torvik` | Entrega uma funcionalidade, e só então a cópia sai |
| 7.3 `portfolio`: o mesmo, só depois da refatoração | Idem, com `git.visible: false` |

## Riscos

| Risco | O que fazer |
|---|---|
| Regras de fora não valerem, ou rodarem em dobro com as do projeto | Comprovado na 1.1 (D11). Repetir o teste quando o Claude Code mudar de versão |
| O agente contornar um bloqueio por um script | O hook evita o erro comum. O harness confere os arquivos protegidos depois de cada sessão |
| Perder um comportamento que já funciona | Testes atuais primeiro, mudança depois |
| O Claude Code mudar os dados de cota | Dado desconhecido é tratado como erro comum, com tudo salvo |
| Evento e workflow em repositórios diferentes | Número de versão no evento (6.1) |

## O que depende do usuário

| O quê | Quando |
|---|---|
| Aprovar a chamada ao Claude da tarefa 1.1 | Etapa 1 |
| Bots do Discord e do Telegram, e modelo de mensagem da Meta | Etapa 6 |
| Escolher a funcionalidade do `malhalog` | Etapa 7 |
