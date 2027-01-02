# Decisões

Tomadas entre 29 e 30/12/2026. Uma decisão nova entra no fim; uma que muda é marcada como substituída, não apagada.

## O problema

O harness (Ralph Loop) nasceu no `sindico-ia` e foi copiado para o `portfolio`. As cópias já divergiram: o `portfolio` ganhou controle de versão de libs, `npm ci` por branch e correção do `test-runner`, e nada disso voltou para o original.

Uma falha também perde trabalho:

| O que se perde | Causa |
|---|---|
| Código da fase | Vai para o `git stash` e não é restaurado |
| Motivo da reprovação | Fica só na memória do loop |
| Tarefas feitas e tentativas | O painel só lê a execução atual |
| Lista original | O roadmap é remontado sem o que já foi entregue |

Dois casos reais orientaram o desenho:

- **Migration órfã (`sindico-ia`, 25/12):** o stash tirou a migration do repositório, mas ela continuou aplicada no banco local. A execução seguinte travou.
- **Cota (`portfolio`, 29/12):** o harness parou às 23:59:05 por limite de 5 horas, que renovava à 00:00:00. Faltava só a revisão da fase, e a execução seguinte refez a fase inteira.

## D1. Repositório próprio

O harness fica em `~/my-apps/beerandcode/harness_torvik`, com o comando `torvik`. A base do código é a cópia do `portfolio`, por ser a mais nova. Do `sindico-ia` vêm a subida do banco local, os evals e a checagem do `web/`, como opções de configuração.

## D2. Um banco único, do harness

SQLite em `~/.local/share/torvik/torvik.db`, para todos os projetos. Não há um banco por projeto.

- Não exige Docker nem servidor.
- Fica fora dos projetos e deste repositório, para uma atualização não o apagar.
- Vale para uma máquina. O acesso fica num módulo só, para facilitar uma troca por Postgres.

Teste de concorrência em 30/12, no Node 26:

| Carga | Resultado |
|---|---|
| 3 a 4 processos gravando sem pausa | Falhou com `database is locked` |
| 4 processos, cerca de 170 gravações por segundo no total | Sem erro, nada perdido, pior espera de 0,36 s |

O harness grava alguns eventos por minuto. Ainda assim, a gravação tenta de novo quando o banco está ocupado, e o banco é criado uma vez, antes do uso.

## D3. O Git decide o que foi entregue

O banco guarda plano, tentativas e motivos. Código incompleto fica no Git do projeto, num ponto salvo pelo harness, e o banco guarda só a referência.

## D4. Retomada sem sair do harness

Na terceira falha, o harness, nesta ordem:

1. salva código, motivo e tarefas;
2. notifica e abre o menu com contagem de 5 minutos, configurável. Qualquer tecla cancela a contagem;
3. sem resposta, segue com as funcionalidades independentes;
4. no fim, notifica o resumo e deixa o menu aberto com as que falharam.

Opções do menu: continuar, continuar com orientação, recomeçar a fase, pular e sair.

Se a funcionalidade seguinte também falhar 3 vezes, vai direto ao passo 4. Uma entrega entre as duas zera a conta.

O harness não continua sozinho depois de 3 falhas, para não gastar cota sem fim. Tarefa marcada como pronta pelo agente volta como "a confirmar".

## D5. Falta de cota não é falha

O Claude Code informa o tipo do limite e a hora da renovação. O harness confirma com uma chamada mínima, espera até 5 horas e retoma só a etapa interrompida. Só dispara o erro se a cota não voltar.

No limite semanal, salva, notifica com a data da volta e encerra.

## D6. Tarefas em arquivo, uma funcionalidade por vez

A primeira versão usa roadmap e documentos de fases. O init pergunta onde ficam as tarefas, e o banco reserva o ID externo para conectores de ClickUp e Linear.

- No início, carrega só o índice: nome, ordem e dependências.
- Ao começar uma funcionalidade, carrega e congela os detalhes dela.
- Ao terminar, relê a origem e pega a próxima.
- Só roda especificação aprovada. Se a próxima não estiver, avisa e espera.

## D7. n8n é só notificação

- O harness funciona sem o n8n.
- A instância **e o workflow** ficam no repositório `n8n`. Avaliamos trazer o workflow para cá e decidimos manter lá por enquanto.
- Consequência: o formato do evento e o workflow mudam em repositórios diferentes. O evento leva um número de versão para o workflow reconhecer o que recebeu.

## D8. Canais escolhidos no init

Alterado em 31/12/2026: são três canais, Discord, Telegram e WhatsApp, e um projeto pode usar mais de um. O evento leva os destinatários, e o n8n entrega.

- **WhatsApp é um canal só.** Quem escolhe entre a Evolution e a API oficial da Meta é o n8n, em um campo do workflow. O Torvik não pergunta, não guarda e não mostra o provedor.
- **WhatsApp e Telegram aceitam uma lista** separada por vírgula. No Discord, cada cadastro recebe um canal do servidor. Com um item inválido, nada é gravado, e a tela diz só a posição dele.
- **Todos os avisos ou só os importantes:** a escolha é feita uma vez por canal cadastrado.
- **O teste vai a todos os cadastrados** e mostra o resultado de cada um. Só quem foi recusado, ou não recebeu, é corrigido e testado de novo.
- **Cadastros antigos:** o mesmo número nas duas APIs virou um só. Se as escolhas eram diferentes, ficou "todos os avisos". O aviso aceito por um dos dois conta como entregue.

O destinatário fica no banco, não no arquivo versionado, porque telefone é dado pessoal. Tokens e chaves ficam nas credenciais do n8n.

## D9. Configuração no init

O init funciona em projeto existente, onde detecta e pede confirmação, e em pasta vazia, onde pergunta. `torvik config` altera depois; `torvik doctor` testa comandos e permissões antes de gastar cota.

Skills não são perguntadas uma a uma: basta estarem em `.claude/skills`. O init só sugere as que combinam com o projeto.

## D10. Flexível, com três proteções fixas

Tudo é configurável, menos: não ler o `.env`, não fazer push na branch principal e não deixar o agente alterar o próprio harness. A configuração tem versão, para ser convertida quando o formato mudar.

## D11. Regras do harness carregadas de fora

Comprovado em 30/12/2026 (tarefa 1.1), no Claude Code 2.1.358: `--settings` e `--agents` funcionam junto com o `.claude/` do projeto. `--plugin-dir` não é necessário.

- Hooks dos dois lados rodam, e basta um bloquear. Comando idêntico roda uma vez.
- Os `allow` se somam e o `deny` de qualquer lado vence. Por isso, toda proibição do harness é `deny` ou hook.
- Em agente ou variável de mesmo nome, vale o do harness. Os agentes levam o prefixo `torvik-` para não esconder os do projeto.
- O arquivo externo sempre leva `disableAllHooks: false` e o `deny` do `.env`. Sem isso, um projeto que desliga os hooks desliga também a proteção.
- O `allow` do projeto só vale em pasta confiável no Claude Code. O harness avisa, mas não marca a confiança: isso cabe ao usuário.

## D12. Execução em segundo plano

Decidido em 30/12/2026. `tvk` é o nome do dia a dia, e `torvik` continua valendo (D22).

- A execução é separada do painel. Fechar o painel ou o terminal não a interrompe.
- Uma por projeto. Projetos diferentes rodam ao mesmo tempo e dividem a cota.
- `tvk ps` lista todas, com funcionalidade, fase e percentual da entrega.
- O registro e a trava ficam no banco (D13).
- A orientação ao agente depois de uma falha (D4) será feita nesse mesmo painel.

## D13. O que o banco guarda e quando ele para o loop

Decidido em 30/12/2026, na etapa 2.

- **Node 22.19 ou mais novo.** O SQLite vem no próprio Node, sem dependência. Testado no 22.19 e no 26.15.
- **Migrações** em `core/migrations`, numeradas. Uma já publicada não muda: cria-se outra. Cada tabela ou coluna entra na tarefa que a usa.
- **Motivo da reprovação:** o banco guarda o resumo, com os comandos que falharam ou os títulos do revisor. O texto completo pode citar código e fica no `.ralph/` do projeto; o banco guarda o caminho.
- **Banco fora do ar no começo:** a execução não inicia, antes de gastar cota. **No meio:** o log avisa e a fase continua, porque quem decide a entrega é o Git (D3).
- **Banco alterado durante uma sessão do agente:** o loop para se o histórico mudou: execuções, funcionalidades, fases, tarefas, tentativas e etapas. A comparação olha só o projeto, porque os outros gravam ao mesmo tempo. Destinatários e cadastro do projeto só geram um aviso no log (alterado em 31/12/2026): um `tvk notify` do usuário no meio da sessão parava a execução.
- **`projectId`:** acompanha o projeto se a pasta mudar de lugar. Duas pastas com o mesmo ID são recusadas.

## D14. Como a retomada funciona

Decidido em 30/12/2026, na etapa 2.

- **Onde fica o código incompleto:** num commit fora das branches, em `refs/torvik/<funcionalidade>/<fase>`. Não vai no push e sai quando a fase é commitada. Arquivo ignorado pelo Git não entra.
- **Quando é guardado:** no começo de cada etapa e quando a execução para. Por isso a retomada funciona também depois de desligar o computador.
- **Numa fase sozinha**, os arquivos também continuam na pasta. **Num roadmap**, a pasta é limpa para a próxima funcionalidade.
- **Mudança feita à mão** com a fase parada é aceita, e as checagens rodam de novo. Em `torvik.config.json`, `.claude/` ou `protect.paths` é recusada, porque entraria no commit da fase.
- **Fase alterada no documento:** aviso, e volta para a implementação.
- **Código que quebrou uma regra**, como uma migration alterada, é guardado, mas não é retomado sozinho.
- **Conflito com commits novos:** a fase recomeça, e o código antigo fica guardado em outra referência, mostrada no log.
- **Agente que sobrou** de um loop morto à força é encerrado antes da retomada.
- **Antes do `setup`:** o código volta primeiro. Uma migration já aplicada no banco local precisa estar no projeto (caso do `sindico-ia`).

## D15. O painel lê o banco

Decidido em 30/12/2026, na etapa 2.

- **Pacotes** (alterado em 01/01/2027; antes, a lista mostrava o roadmap inteiro): cada `### Pacote N` do roadmap reúne as funcionalidades que entraram juntas. A lista mostra inteiro todo pacote com algo a entregar.
  - O que foi entregue e ainda não teve merge conta como entregue. O que falhou, foi pulado, está bloqueado ou sem aprovação conta como pendente.
  - O pacote concluído durante a execução fica na tela até o fim dela. Com tudo entregue, aparece o último.
  - Linhas antes do primeiro subtítulo formam um pacote só.
  - Os totais, o `tvk status` e o "Entregues" dos avisos seguem o mesmo filtro. `tvk status --all` mostra tudo.
  - O pacote é um subtítulo, e não uma coluna, porque a gravação do status reescreve a linha com as 6 colunas.
- O percentual conta só tarefa de fase aprovada. A que o agente deu como pronta aparece ao lado, como "a confirmar".
- Tempo e custo de cada funcionalidade somam todas as execuções.
- A ação do momento ainda vem dos arquivos do `.ralph/`: a conversa do agente não entra no banco (D13).

## D16. Falta de cota é espera, não falha

Decidido em 30/12/2026, na etapa 3.

- A falta de cota é reconhecida pelos dados do Claude Code (erro 429 ou janela `rejected`), nunca pelo texto da mensagem.
- Antes de esperar, uma chamada mínima no modelo da etapa confirma. Depois do horário, são até 5 tentativas, uma por minuto.
- A etapa cortada roda de novo na mesma tentativa. O custo da sessão cortada continua contando.
- Com 95% de uso, só espera se a renovação da janela de 5 horas estiver a até 30 minutos.
- No limite semanal, ou se a volta passar de `onQuota.maxWait`, salva tudo, avisa a data e encerra.

## D17. O menu da falha e a aprovação

Decidido em 30/12/2026, na etapa 4.

- A pergunta fica no banco e a execução espera em segundo plano. O painel só mostra e responde: fechado, ou sem terminal, a contagem segue.
- O menu só abre com espera quando há outra funcionalidade que possa rodar. Sem ela, a execução encerra e o painel oferece as que falharam.
- No fim, tentar uma de novo abre outra execução, só com ela e as que dependem dela. As outras que falharam esperam.
- A orientação vai para o agente e para o revisor. Onde diverge do documento, vale a orientação.
- Recomeçar guarda o código anterior em `refs/torvik/<funcionalidade>/<fase>-descartado-<momento>`.
- Aprovar é escrever `**Status:** aprovada` no topo do documento de fases. Vale também para um documento rodado sozinho.
- O documento em execução fica congelado: a mudança é desfeita, com aviso e cópia. A mudança nas outras especificações vale para as próximas e, quando estão no Git, vai em commit próprio.

## D18. Init, arquitetura e refinamento

Decidido em 30/12/2026, na etapa 5.

- **Durante uma execução** (decidido em 31/12/2026): `tvk init` e `tvk config` recusam, também com ela pausada, porque gravam arquivos que o loop protege. Conferem ao abrir e de novo ao gravar, na mesma transação que registra uma execução. O `tvk config` fica bloqueado por inteiro, inclusive o webhook, que é mais simples de entender. `tvk notify`, `tvk watch`, `tvk status` e `tvk doctor` continuam liberados.
- `tvk init` grava só no fim, depois da confirmação do resumo. Notificação entra na etapa 6.
- **Perguntas** (alterado em 31/12/2026): o modo rápido pergunta sempre o nome e, do resto, só o que a leitura não respondeu: tipo, arquitetura e dados pessoais. O roadmap só é perguntado se houver mais de um; sem nenhum, vale o caminho padrão. Os outros itens sem resposta também ficam com o padrão. `--full` pergunta tudo.
- **Dados pessoais sem sinal:** Enter não vale como "não". É preciso responder.
- **Explicação** (alterado em 01/01/2027): as perguntas do modo rápido (nome, tipo, arquitetura, dados pessoais e roadmap) aparecem sozinhas. As outras trazem motivo, exemplo e recomendação, em até quatro linhas. O texto fica em `core/question-help.mjs` e é o mesmo no modo rápido, no `--full` e no `tvk config`.
- **Abertura** (decidido em 01/01/2027): antes das perguntas, só aparece o que precisa de atenção: arquivo que não deu para ler, pasta vazia ou projeto sem checagens. O que foi descoberto aparece uma vez só, no resumo.
- **Resumo** (decidido em 31/12/2026): cada item fica em um grupo só, "Descobri", "Você respondeu" ou "Padrão". Os números são os do `tvk config` e não mudam depois de uma correção. Trocar o tipo do projeto pergunta de novo a arquitetura, se ela for do outro tipo.
- **Tipos** (decidido em 01/01/2027): NestJS, Next.js, React com Vite e Outro. O tipo só define regras, permissões, arquiteturas, skills sugeridas e a base da pasta vazia; o loop não depende dele. Vite só define o tipo com React e sem Nest nem Next, que também o usam como ferramenta. "Outro" nunca é suposto: a pergunta aparece. Ele só tem regras gerais, não oferece arquiteturas e fica fora da pasta vazia, por não ter base para criar.
- **Só npm.** Com pnpm, yarn ou bun, o init recusa: o controle de dependências só entende o npm.
- **Arquitetura:** um nome da lista ou um documento `.md` do projeto. A regra é a mesma para o agente e o revisor. Sem escolha, vale o que o código já faz: o preset `nestjs` deixou de exigir use case, que virou uma das opções.
- **Dados pessoais:** `personalData: true` acrescenta as regras da LGPD aos dois.
- **Pasta vazia:** a primeira linha do roadmap é `base`, que passa pela aprovação como as outras. As checagens descobertas nela já conferem essa fase e entram na configuração no mesmo commit.
- **`tvk refine`** abre o Claude Code com as instruções e os modelos da instalação. Nenhum projeto guarda cópia, então não há cópia para desatualizar.
- **Skills:** o loop só enxerga as do projeto. O init lista as do usuário que combinam, mas não copia.
- "Teste novo em toda fase" não virou pergunta: a exceção continua sendo por fase, com `Exceção aprovada`.

## D19. Avisos

Decidido em 30/12/2026, na etapa 6.

- **Um aviso por situação:** execução iniciada, fase entregue, funcionalidade entregue, espera pela cota, espera pela sua resposta e fim da execução. A última fase não gera dois avisos, e parar com `tvk stop` não gera nenhum.
- **O evento** é montado a partir do banco, com texto curto e sem segredo. Leva versão e ID: o workflow recusa versão que não conhece, mas não descarta ID repetido, porque o reenvio usa o mesmo (D20).
- **Entrega** (alterado em 31/12/2026): o evento fica no banco até cada destinatário ser aceito, como descrito em D20. Sem endereço configurado, ele só é guardado se o projeto tem destinatário. A nova tentativa acontece no aviso seguinte ou no `tvk notify`. Se passou do horário, o texto diz. Depois de 3 dias, é descartado; os entregues saem em 30 dias.
- **Nomes** (decidido em 31/12/2026): o terminal, o painel e os avisos mostram nomes de leitura. A funcionalidade usa o título do documento; a fase, o dela; o projeto, o campo `name` da configuração ou o nome da pasta. A inicial fica maiúscula, e o resto não muda; no nome da pasta, siglas comuns também ficam em maiúsculas, como "Sindico IA". Roadmap, arquivos e branches continuam com o nome do arquivo. O `tvk init` sempre pergunta o nome e sugere o da pasta. Se a resposta for igual à sugestão, o `name` não é gravado, e o nome continua acompanhando a pasta.
- **Conteúdo** (decidido em 31/12/2026): um só template. O evento leva `status` (`symbol`, `text`), `lines` (`symbol`, `label`, `value`, na ordem de exibição), `action` e `delay`, a linha de atraso, preenchida no envio. Linha sem dado não vai. Texto corrido é uma linha com `symbol` e `label` nulos. Uma linha pode levar `items`, uma lista opcional de 1 a 21 textos prontos, como `["1. Cabeçalho", "e mais 5"]`, que aparece abaixo dela. O Torvik decide o conteúdo, e o n8n só aplica a marcação. `title` e `details` continuam, para o workflow que não conhece as linhas.
- **Motivo:** até 200 caracteres, em uma linha. Checagem reprovada mostra os comandos; revisão, só o primeiro problema. Se a execução parou antes de uma fase, o aviso traz o motivo, com o nome da funcionalidade nele. Se mais de uma falhou, diz quais, e o motivo da última.
- **Tempo e custo:** os da fase e da funcionalidade somam todas as execuções, também as que falharam. Os da execução são só dela.
- **Link do PR:** fica no `git config` da branch, em `ralphPr`, porque no roadmap quem avisa é outro processo. Sem o link, o aviso sai sem ele.
- **Destinatário:** só no banco. Nem o evento guardado o repete, e a tela mostra apenas o fim. Cada um escolhe entre todos os avisos ou só os que precisam dele.
- **Destinatário desligado** (decidido em 31/12/2026): continua cadastrado e não recebe avisos nem o teste enviado a todos. Desliga por destinatário, não pelo canal inteiro. Ao religar, nada do que ainda esperava envio chega a ele, só o que acontecer depois. Com todos desligados, nada é guardado nem enviado: é diferente da lista vazia, que ainda chama o webhook, porque o workflow pode ter a própria lista. Cadastrar de novo o mesmo endereço religa.
- **Endereço e chave do webhook** (alterado em 31/12/2026): ficam só em `~/.config/torvik/.env`, com permissão 600, e valem para todos os projetos da máquina. Os arquivos `.env` do projeto não são lidos, porque um valor antigo lá vencia o do Torvik sem ninguém perceber. Uma variável do terminal vence, só naquela execução. O `tvk init` pede os dois a quem quer avisos, e o `tvk config` altera. A digitação da chave é oculta.
- **Workflow:** arquivo novo no repositório `n8n`, no caminho `torvik-events`. O antigo continua para os projetos que ainda não trocaram e só entende fase entregue e fim.
- **Harness configurado** (decidido em 31/12/2026): `harness.configured` leva a configuração aplicada. Sai no fim do `tvk init`, se o doctor não apontar ⛔. Com ⛔, fica devido em `projects.settings_due`, e o primeiro `tvk doctor` sem ⛔ envia, uma vez só. Vai também para quem escolheu só os avisos importantes, porque confirma o canal. Não pertence a uma execução. Sem destinatário no init, nada é enviado nem guardado; projeto configurado antes disso não envia, e o `tvk config` também não.
- **Execução iniciada** (decidido em 31/12/2026): `run.started` sai uma vez por execução, depois das pendências e antes da primeira funcionalidade, também ao retomar e ao tentar de novo pelo painel. Lista os títulos que vão rodar, na ordem. "Ficam de fora" traz as sem aprovação, as puladas ao tentar de novo e as que dependem delas. Sem roadmap, leva só o título do documento. Com tudo entregue, não sai. Quem escolheu só os importantes não recebe.
- **Limite da lista:** 20 títulos no total, com prioridade para os que vão rodar, e "e mais N". Títulos longos são cortados, conforme a quantidade, para caber nos 2.000 caracteres do Discord mesmo depois do escape.
- **Menção em título:** nesse aviso, o "@" ganha um caractere invisível depois dele, porque o Telegram notificaria quem tem aquele nome.
- **Proteções na mensagem:** só o tipo, nunca o nome da variável, da pasta ou do comando.
- **Meta:** o texto livre só chega dentro da janela de 24 h. Fora dela, é preciso um modelo aprovado.

## D20. Resposta do webhook

Decidido em 31/12/2026. É o contrato entre o Torvik e o workflow do n8n.

O workflow responde 200 depois de tentar todos os envios, mesmo que todos falhem:

```json
{
  "results": [
    { "index": 0, "status": "accepted" },
    { "index": 1, "status": "refused", "cause": "channel-disconnected" }
  ]
}
```

- **`index`** é a posição em `recipients`, no evento recebido, a partir de 0. A ordem dos resultados não importa. A resposta não leva telefone, ID de chat nem texto de credencial.
- **`accepted`** quer dizer que o canal recebeu o pedido, não que a pessoa leu.
- O evento continua na versão 1.

| Causa | Código | Quem informa |
|---|---|---|
| Chave recusada | `key-refused` | Torvik, pelo HTTP 401 ou 403 |
| Workflow não encontrado | `workflow-not-found` | Torvik, pelo HTTP 404 |
| Canal desconectado | `channel-disconnected` | n8n |
| Credencial do canal recusada | `channel-credential-refused` | n8n |
| Destinatário inválido | `invalid-recipient` | n8n |
| Sem resposta | `no-response` | n8n, se foi o canal; Torvik, se foi o n8n |
| Erro desconhecido | `unknown-error` | os dois |

Como o Torvik lê:

- **200 vazio ou JSON sem `results`:** aceito, sem confirmação do canal.
- **200 que não é JSON, ou `results` que não é uma lista:** erro desconhecido para todos. O conteúdo recebido não é mostrado nem guardado.
- **Resultado que falta, repetido ou com código que ele não conhece:** erro desconhecido só para aquele destinatário. Os dois primeiros códigos da tabela não valem dentro da resposta.
- **Outro status HTTP:** erro desconhecido para todos.

Reenvio e espera:

- **O reenvio usa o mesmo `id`** e leva só quem falhou. O workflow não pode descartar um aviso só porque o `id` se repetiu.
- **O Torvik espera 30 segundos.** Depois disso, conta como sem resposta e repete para todos: o workflow precisa responder antes. O evento fica reservado por 60 segundos, para dois processos não enviarem o mesmo.
- **`RALPH_NOTIFY_CMD`** continua com 5 segundos e não informa resultado por canal.

## D21. Pendências antes de rodar

Decidido em 31/12/2026.

- **Uma lista só:** é a do `tvk doctor`, em três grupos. ⛔ não começa; ⚠️ deixa escolher; ℹ️ pede uma confirmação. O `tvk run` e o menu perguntam antes de criar a execução; o `tvk init` e o `tvk doctor` só mostram. O que não depende de escolha, como dependência não instalada, fica em "Observações", só nesses dois.
- **Opções da execução:** a conferência usa o que vai valer, como `--pr`, a variável do terminal e a escolha do menu, e não só a configuração.
- **Rodar sem** não é falha: a funcionalidade e as dependentes ficam bloqueadas, sem pergunta nem aviso, e o fim da execução é de sucesso, com o nome delas. A escolha vai em `RALPH_LEFT_OUT` e continua ao tentar de novo pelo painel. A aprovação é lida de novo na vez de cada uma.
- **Confirmação dos ℹ️:** fica em `.ralph/confirmed.json`, só com um código por item. Um item resolvido não pergunta de novo; um novo, sim.
- **GitHub e Docker:** cada conferência espera 5 segundos. Sem resposta, vira ℹ️. O GitHub é a única que usa a rede, e só quando a execução abre PR.
- **Destinatário de avisos sem teste** ficou de fora: o `tvk notify` já mostra o resultado no cadastro.

## D22. Comando `tvk`

Decidido em 31/12/2026.

- **`tvk` substitui `vik`** como nome do dia a dia. O nome completo, `torvik`, continua igual. Subcomandos, opções, pastas, banco, `torvik.config.json` e variáveis `RALPH_*` não mudaram.
- **`vik` deixou de existir:** não ficou como apelido nem mostra aviso de troca. Quem já tinha instalado refaz a instalação com `npm rm -g torvik` e `npm link`.
- **O agente** continua proibido de usar os três nomes, porque o `vik` pode ter sobrado em alguma máquina.
- **Textos:** um teste recusa o nome antigo em `bin/`, `core/`, `claude/`, `presets/` e no README, fora esse bloqueio. O histórico do Git não foi reescrito.

## D23. Uma rodada de checagens por papel

Decidido em 31/12/2026, depois de medir 22 tentativas em 5 execuções do `portfolio`. As checagens eram a maior parte do tempo, e o modelo, 13%. A mesma checagem rodava até quatro vezes no mesmo código: no sub-agente, no hook de saída, no loop e no revisor.

- **Agente:** roda os testes do que mudou. As checagens de toda fase rodam no hook de saída, que devolve o que falhou uma vez.
- **Loop:** continua sendo quem decide. Roda todas as da fase, e uma falha reprova. Esta parte não mudou.
- **Revisor:** recebe do loop o que já passou e o que não rodou. Não repete o que passou; do que não rodou, roda só os testes que a fase criou ou mudou. Nas medições, a repetição não achou nenhuma falha, e a leitura do código achou todas.
- **Sub-agente `torvik-test-runner` removido:** fazia o mesmo que o hook, com outro modelo, e às vezes voltava sem resposta quando a checagem era lenta.
- **É uma instrução, não um bloqueio:** o revisor ainda pode rodar um teste para tirar uma dúvida.
- **Checagem de última fase por inteiro:** ficou em aberto aqui e foi resolvido na D24.

## D24. A suíte de ponta a ponta roda uma vez, no fim

Decidido em 01/01/2027, depois de medir de novo o `portfolio`: dos 470 minutos, cerca de 80% eram testes, e a maior parte, de ponta a ponta. Dentro da implementação, o agente rodou a suíte inteira 42 vezes, em 129 minutos. No loop, ela rodou 24 vezes, em 70 minutos, sem achar falha. As reprovações vieram todas do revisor, e cada uma descartava a rodada que tinha acabado de passar.

- **Ordem na última fase:** checagens de toda fase, revisor e só então as de `last-phase`. Se uma delas falhar, a fase volta ao agente e passa de novo por tudo.
- **Agente e revisor:** só rodam dessas checagens os arquivos que escolherem. A suíte inteira é bloqueada pelo hook, também quando chamada pelo comando que está por trás do script do `package.json`.
- **Documento da fase:** citar o comando não antecipa mais a checagem. Como o harness se comporta fica nas definições dele, e não no projeto.
- **Teste unitário primeiro:** o refino e o agente só usam ponta a ponta para o que depende do navegador ou da aplicação no ar.
- **Retomada:** quem parou nas checagens finais continua delas, sem repetir a revisão.
- **Custo aceito:** uma quebra em outra tela só aparece no fim da funcionalidade e gasta mais uma tentativa. Antes, três rodadas completas do agente acharam falha mais cedo.
- **As checagens rápidas não param na primeira falha:** juntas levam menos de 30 segundos, e a lista completa evita gastar uma tentativa por problema.

## D25. Regra do harness fica no harness

Decidido em 01/01/2027. O `guideline.md` do `portfolio` vinha da época em que o harness era copiado, e ainda mandava chamar o `torvik-test-runner`, removido na D23.

- **Harness:** como trabalhar. Testes, checagens, libs, commits, limites e relatório, no prompt da fase, no revisor, nos presets e nos hooks.
- **Projeto:** o que só vale nele. Comandos, design, integrações, URLs e dados que não podem quebrar. Também o que protege o projeto quando o Claude Code é usado fora do loop, como não ler o `.env`.
- **Revisor:** cobra as instruções do projeto pelo papel (`CLAUDE.md`, `AGENTS.md` e o que eles importam), sem depender de um arquivo com nome fixo.

## D26. Dois agentes: Claude Code e Antigravity CLI

Decidido em 01/01/2027, com o `agy` 1.6.7. O que está aqui foi comprovado com ele, a maior parte sobre uma API falsa.

- **Contrato único:** `core/providers/` diz como cada agente é chamado, e o loop não sabe qual está rodando. O stream do `agy` é traduzido para o formato do Claude Code, então o painel e o histórico não mudaram.
- **Proteções comuns:** as regras ficam em `core/guards/`, e cada agente tem só um adaptador. `.agents/`, `.agent/`, `_agents/`, `_agent/` e `GEMINI.md` são protegidos nos dois.
- **Regras de fora (D11):** o `agy` só lê hooks de uma pasta do workspace. Cada sessão ganha a sua, com `--add-dir`, em `~/.local/share/torvik/sessions/`, apagada no fim. Nada é gravado no projeto.
- **O projeto não desliga o hook (D10):** um `.agents/hooks.json` com o mesmo nome e `enabled: false` o desligaria. Por isso o nome é aleatório a cada sessão.
- **O hook nunca sai com erro:** no `agy`, hook que falha libera a chamada. O adaptador responde `deny` em qualquer erro. Ferramenta desconhecida também é negada.
- **Comandos por lista:** sem permissão, o `agy` encerra a sessão em silêncio, com saída 0. O hook nega antes e explica, para o agente seguir. Se ainda assim a sessão acabar vazia, ela continua da mesma conversa, até três vezes, e depois é falha.
- **Revisor:** `--mode plan`, e o hook nega qualquer escrita. As instruções vão no pedido, sem depender de um agente com nome que o projeto poderia repetir.
- **Modelos separados:** `models` é só do Claude Code. `sonnet` e `opus` nunca chegam ao `agy`.
- **Custo:** o `agy` não informa. O teto não vale com ele, e isso só gera aviso no log e no `tvk doctor`, sem pedir confirmação, para o usuário não virar gargalo.
- **Cota:** lida com `agy usage --json`, que não gasta cota. A falta é reconhecida pelo erro 429. **Não comprovado:** o esgotamento real na conta.
- **Trocar de agente no meio da fase:** permitido, com aviso no log.
- **Fica de fora:** hooks, MCP e `GEMINI.md` globais do usuário, em `~/.gemini`, continuam carregando. MCP é negado no loop.

## D27. Um agente assume quando o outro para

Decidido em 01/01/2027, a pedido do usuário, para a execução não esperar nem parar por causa de um agente só.

- **Opcional:** `fallback` começa desligado, porque usa a cota de outra conta.
- **Quando troca:** falta de cota ou sessão encerrada com erro. Não troca quando a sessão passa do tempo, a fase é reprovada ou o teto de custo é atingido: o teto é uma decisão do usuário, e o outro agente não pode contorná-lo.
- **O que continua:** só a etapa interrompida, com os arquivos como estavam. Não conta como tentativa.
- **Volta ao preferido:** na etapa seguinte à renovação da cota. Sem horário conhecido, depois de 30 minutos.
- **Os dois sem cota:** espera o que volta primeiro, com o limite de `onQuota.maxWait`. Se um está fora do ar e o outro sem cota, espera a cota. Se os dois estão fora do ar, para com tudo salvo.
- **Modelos:** o reserva usa os dele, do arquivo ou o padrão. `RALPH_MODEL` e as outras do terminal valem só para o preferido.

## Para o futuro

Os pedidos já aceitos ficam no [backlog](backlog.md).

- Publicação no npm e port do loop para TypeScript. Hoje ele depende de `bash`, `jq` e `timeout`.
- Conectores de ClickUp e Linear.
- Interface web, Postgres e uso em várias máquinas.
- Projetos que não usam npm.

## Aprovações

Aprovado: decisões D1 a D20, D26 e D27, configuração e tabelas.
Etapa 1 do [plano](plano-v1.md) concluída. Etapas 2 a 5 também. Da 6, falta conferir cada canal com credencial real.
