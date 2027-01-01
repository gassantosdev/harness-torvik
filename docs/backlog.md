# Backlog

Pedidos aceitos e ainda não implementados. Cada um vira um documento de fases antes de rodar. Ideias sem pedido ficam em [Para o futuro](decisoes.md#para-o-futuro).

## 1. Bloquear `tvk init` e `tvk config` durante uma execução

Pedido em 31/12/2026.

**Problema:** os dois gravam arquivos que o loop protege, como o `torvik.config.json`. Se um deles mudar no meio de uma fase, o loop para com "o harness foi alterado", e a entrega em andamento é interrompida.

**Pronto quando:**
- Com uma execução ativa no projeto, os dois comandos recusam antes de perguntar ou gravar qualquer coisa. A mensagem diz o motivo e o que fazer: esperar o fim ou usar `tvk stop`.
- Execução pausada conta como ativa. Execução parada, terminada ou de processo morto não bloqueia.
- Uma execução em outro projeto não bloqueia.
- Se a execução começar com o `tvk config` já aberto, ele recusa na hora de gravar. A conferência só na abertura não basta.
- `tvk notify`, `tvk watch`, `tvk status` e `tvk doctor` continuam liberados.

**Decidido em 31/12/2026:** o `tvk config` fica bloqueado por inteiro, inclusive para trocar o endereço do webhook, que não fica no `torvik.config.json`. É mais simples de entender; para corrigir o webhook, é preciso esperar o fim ou parar a execução.

## 2. Desligar um destinatário sem remover

Pedido em 31/12/2026.

**Problema:** para deixar de receber avisos por um tempo, hoje é preciso remover o destinatário e depois digitar de novo o número, o grupo ou o canal.

**Pronto quando:**
- O `tvk notify` tem as opções de desligar e religar. Religar não pede o endereço nem os avisos escolhidos.
- A lista mostra quem está desligado.
- Quem está desligado não recebe avisos nem o teste enviado a todos.
- Ao religar, não chegam os avisos do período em que esteve desligado.
- Com todos desligados, nada é enviado. Hoje uma lista vazia ainda chama o webhook, porque o workflow pode ter a própria lista: "todos desligados" não pode cair nesse caso.
- O `tvk doctor` diferencia "ninguém cadastrado" de "todos desligados".
- Desligar ou religar durante uma execução não para o loop.

**Exige** uma migration nova na tabela `recipients`. Aplicar com nenhuma execução ativa.

**Decidido em 31/12/2026:** desliga por destinatário, não pelo canal inteiro.

**Proposta:** poder escolher vários de uma vez.
