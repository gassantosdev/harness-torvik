# Torvik

Harness para o Claude Code e o Antigravity CLI (`agy`): executa um roadmap fase por fase, confere cada entrega e faz um commit por fase. Instalado uma vez na máquina, serve a qualquer projeto por um arquivo de configuração.

**Situação:** em desenvolvimento. As etapas 1 a 5 do [plano](docs/plano-v1.md) estão concluídas. A 6, de avisos, espera a conferência de cada canal.

## Instalação

Precisa do Node 22.19 ou mais novo. Na pasta deste repositório:

```bash
npm link
```

Isso cria os comandos `tvk` e `torvik`, que são o mesmo programa. São atalhos para esta pasta, sem cópia:

- roda o código da branch aberta aqui, em todos os projetos;
- editar o harness durante uma execução faz o loop parar;
- mover a pasta quebra o comando;
- com `nvm`, vale só para a versão atual do Node: repita ao trocar.

Para desfazer: `npm rm -g torvik`. O histórico continua em `~/.local/share/torvik/`.

## Começar num projeto

Funciona com projetos npm: NestJS, Next.js e React com Vite têm regras próprias, e os outros usam as gerais, com o tipo "Outro". Na pasta do projeto, ou numa pasta vazia:

1. `tvk init` lê o projeto, pergunta só o que não descobriu e cria o `torvik.config.json`. Numa pasta vazia, a primeira funcionalidade cria a base do projeto.
2. `tvk refine` escreve com você o roadmap e as fases, no agente do projeto.
3. `tvk doctor` aponta o que impediria a execução, sem gastar cota.
4. Commite os arquivos e rode `tvk run`.

O `tvk init` sempre pergunta o nome do projeto. Tipo, arquitetura e dados pessoais só são perguntados se a leitura não responder, e o roadmap, se houver mais de um. Essas perguntas aparecem sem explicação. As outras, do `--full` e do `tvk config`, dizem por que importam, com um exemplo e uma recomendação.

Antes de gravar, o resumo separa as respostas em "Descobri", com o arquivo de origem, "Você respondeu" e "Padrão". Digite o número de um item para corrigi-lo. Nada é gravado antes de você confirmar, e Ctrl+C cancela em qualquer ponto até aí.

## Comandos

| Comando | O que faz |
|---|---|
| `tvk` | Abre o menu: escolhe o que rodar e confere a configuração |
| `tvk init [--full]` | Configura o projeto: lê o que existe e pergunta só o que faltou. Com `--full`, pergunta tudo |
| `tvk config` | Mostra a configuração e altera uma resposta por vez, inclusive o webhook dos avisos |
| `tvk notify` | Escolhe quem recebe os avisos deste projeto e envia um teste |
| `tvk doctor [--provider claude|agy]` | Confere se o projeto está pronto para rodar, sem gastar cota |
| `tvk refine [pedido] [--provider claude|agy]` | Abre o agente para escrever com você o roadmap e as fases |
| `tvk run [arquivo] [--pr]` | Roda o roadmap, ou um documento de fases, em segundo plano e abre o painel |
| `tvk run --provider claude|agy` | Escolhe o agente desta execução: Claude Code ou Antigravity CLI. Sem isto, vale o do projeto |
| `tvk run --restart` | Igual, mas recomeça a fase interrompida em vez de continuar dela |
| `tvk watch` | Abre o painel da execução deste projeto. Fora de um projeto, lista todas |
| `tvk ps` | Lista o que está rodando em todos os projetos |
| `tvk pause` | Pausa antes da próxima etapa |
| `tvk resume` | Continua uma execução pausada |
| `tvk stop` | Para a execução deste projeto |
| `tvk status [roadmap] [--all]` | Mostra a situação dos pacotes com funcionalidade a entregar. Com `--all`, do roadmap inteiro |
| `tvk test` | Roda os testes do próprio harness, sem gastar cota |
| `tvk help` | Mostra esta lista |

Funcionam de qualquer pasta do projeto. A execução roda em segundo plano, uma por projeto: fechar o painel ou o terminal não a interrompe, mas desligar o computador ou encerrar o WSL, sim. No painel, `[p]` pausa ou continua, `[s]` para a execução e `[q]` fecha só o painel.

Com uma execução ativa no projeto, mesmo pausada, `tvk init` e `tvk config` recusam: mudar a configuração no meio de uma fase pararia o loop. Espere o fim ou use `tvk stop`.

### Agente

O padrão é o Claude Code. Para usar o Antigravity CLI, instale o `agy` e faça `agy login`. Depois, escolha:

- **numa execução:** `tvk run --provider agy`, ou "alterar" no menu;
- **no projeto:** `"provider": "agy"` no `torvik.config.json`, ou "Agente" no `tvk config`;
- **no terminal:** `RALPH_PROVIDER=agy`.

| | Claude Code | Antigravity CLI |
|---|---|---|
| Implementa | `sonnet` | `gemini-4-neon`, esforço `medium` |
| Revisa | `opus` | `gemini-4-neon`, esforço `xhigh`, sem alterar arquivos |
| Custo | Em dólar, estimado | Não informa: aparecem os tokens, e o teto de custo não vale |

Modelos e esforço se trocam em `providers`, na [configuração](docs/configuracao-e-banco.md). As proteções são as mesmas nos dois, e nada é gravado no projeto. Uma fase começada com um agente pode continuar com o outro: o log avisa.

### Aprovação

Uma especificação só roda depois de aprovada. Escreva no topo do documento de fases, abaixo do título:

```markdown
**Status:** aprovada
```

No roadmap, a que não estiver aprovada aparece antes de a execução começar, e você escolhe se roda sem ela. Se for aprovada antes da vez dela, roda normalmente. Se perder a aprovação ou entrar no roadmap durante a execução, o painel pergunta e espera.

### Pendências

Antes de começar, o `tvk run` e o menu mostram o que depende de você. O `tvk init` e o `tvk doctor` mostram a mesma lista, sem perguntar.

| Grupo | Exemplos | O que acontece |
|---|---|---|
| ⛔ Impede a execução | GitHub sem login quando a execução abre PR, Docker parado quando a preparação usa Docker, configuração com erro | Não começa |
| ⚠️ Impede só uma parte | Documento de fases sem aprovação | Você confere de novo, roda sem ela e sem o que depende dela, ou cancela |
| ℹ️ Para conferir | Variável do `.env.example` sem valor, itens do "Antes de começar" do roadmap | Pede uma confirmação, e só pergunta de novo se surgir um item novo |

Sem pendências, a execução começa direto. Sem terminal, nada é perguntado: com ⛔, ou sem nada aprovado para rodar, não começa; com ⚠️, roda sem a parte pendente e registra no log. As outras observações do `tvk doctor` não impedem nem perguntam.

### Quando uma fase falha

Depois da última tentativa, o código é guardado e o painel abre um menu:

| Tecla | O que faz |
|---|---|
| `c` | Continua do código que existe, com novas tentativas |
| `o` | Igual, com uma orientação sua para o agente |
| `r` | Recomeça a fase; o código anterior continua no Git |
| `p` | Pula: só as que dependem dela ficam bloqueadas |
| `s` | Encerra; `tvk run` retoma depois |

Sem resposta em 5 minutos, a execução segue com as outras funcionalidades. Qualquer tecla cancela a contagem. Duas falhas seguidas encerram. No fim, o painel lista as que falharam, com o motivo, e permite tentar de novo. Os dois limites ficam em `onFailure`, no `torvik.config.json`.

### Retomada

Se a execução parar por falha, limite semanal, `tvk stop` ou computador desligado, rode `tvk run` de novo: ela continua da etapa interrompida, com o código que já existia. Se faltava só a revisão, ela é a única que se repete, com as checagens finais. Se faltavam só as checagens finais, só elas rodam. Para jogar fora o que foi feito e recomeçar a fase, descarte as mudanças da pasta e use `tvk run --restart`.

### Avisos

O harness avisa quando a execução começa, com a lista do que vai ser feito, quando uma fase ou funcionalidade é entregue, quando espera a cota ou a sua resposta, e no fim. Quem entrega é um webhook, como o workflow `Torvik Notifications` do n8n, por Discord, Telegram ou WhatsApp.

1. O `tvk init` pergunta se você quer receber avisos e, se sim, pede o endereço e a chave do webhook. Depois, altere os dois no `tvk config`. Se já existem, Enter mantém.
2. Em seguida, ele pede um ou mais canais e, para cada um, os destinatários e quais avisos enviar. No WhatsApp e no Telegram, separe vários por vírgula; no Discord, cada cadastro recebe um canal do servidor.
3. Um teste vai a todos, e a tela mostra o resultado de cada um. Se algum foi recusado, corrija só ele. Depois, tudo isso fica no `tvk notify`.
4. No fim do `tvk init`, todos recebem a configuração aplicada, sem nenhum valor secreto. Se houver ⛔, ela sai quando o `tvk doctor` passar. Mudar algo no `tvk config` não envia outra.

O terminal, o painel e os avisos mostram o título do documento de fases e o nome do projeto. O `tvk init` sugere o nome da pasta: `sindico-ia` vira "Sindico IA". Para usar outro, como "Síndico IA", responda com ele ou altere "Nome do projeto" no `tvk config`.

Para deixar de receber por um tempo, use "Desligar, sem remover" no `tvk notify`. O destinatário continua na lista, como desligado. Ao religar, ele recebe só o que acontecer dali em diante. Dá para fazer os dois durante uma execução.

O endereço e a chave valem para todos os projetos desta máquina e ficam em `~/.config/torvik/.env`, que só o seu usuário pode ler. A chave não aparece na tela. Os arquivos `.env` do projeto não são lidos: se sobrou algo lá, o `tvk doctor` avisa. `RALPH_WEBHOOK_URL` e `RALPH_WEBHOOK_KEY` definidas no terminal vencem, só naquela execução.

Os destinatários ficam no banco local, fora do projeto. Se um envio falha, ou se ainda não há endereço configurado, a execução segue, e o aviso é enviado de novo no próximo ou no `tvk notify`, só para quem não recebeu. O `tvk notify` mostra a causa da falha e o que fazer. Para desligar numa execução, use `RALPH_NOTIFY_CMD=`.

### Cota

Quando a cota de 5 horas acaba, a execução espera a renovação e continua sozinha da etapa interrompida. O painel mostra a hora da volta, e `tvk stop` funciona durante a espera. No limite semanal, ela salva tudo, avisa a data e encerra. A espera máxima e o uso que antecipa a pausa ficam em `onQuota`, no `torvik.config.json`.

## Repositório

| Pasta | O que tem |
|---|---|
| `bin/` | O comando `tvk` |
| `core/` | Comandos, configuração, loop, roadmap, painel, menu, dependências e as regras entregues ao agente. Em `providers/`, o que é de cada agente; em `guards/`, as proteções comuns |
| `claude/` | Hooks, permissões, agentes, instruções e os modelos do `tvk refine`, carregados de fora do projeto |
| `agy/` | O hook do Antigravity CLI |
| `presets/` | Regras e permissões de cada tipo de projeto, arquiteturas e a base para pasta vazia |
| `tests/` | Testes, com um agente falso e com o Claude Code e o `agy` reais sobre uma API falsa |

`npm test` roda tudo sem gastar cota. Rode também quando o Claude Code ou o `agy` mudar de versão.

| Documento | Conteúdo |
|---|---|
| [Decisões](docs/decisoes.md) | O que foi decidido, por quê e o que ficou de fora |
| [Configuração e banco](docs/configuracao-e-banco.md) | `torvik.config.json`, perguntas do init e tabelas |
| [Plano da primeira versão](docs/plano-v1.md) | Etapas, tarefas e o teste que comprova cada uma |
