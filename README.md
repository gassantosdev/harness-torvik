# Torvik

Harness para o Claude Code: executa um roadmap fase por fase, confere cada entrega e faz um commit por fase. Instalado uma vez na máquina, serve a qualquer projeto por um arquivo de configuração.

**Situação:** em desenvolvimento, na etapa 1 do plano. O código veio do `portfolio` e ainda tem partes fixas dele, que passam para a configuração na tarefa 1.4. Não há comando instalado: ele chega na 1.6.

| Pasta | O que tem |
|---|---|
| `core/` | Configuração, loop, roadmap, painel, menu, dependências e as regras entregues ao Claude Code |
| `claude/` | Hooks, permissões, agentes e instruções, carregados de fora do projeto |
| `presets/` | Regras de cada tipo de projeto, NestJS e Next.js, para o agente e o revisor |
| `notify/` | Envio do evento |
| `tests/` | Testes, com um agente falso e com o Claude Code real sobre uma API falsa |

`npm test` roda tudo sem gastar cota. Rode também quando o Claude Code mudar de versão.

| Documento | Conteúdo |
|---|---|
| [Decisões](docs/decisoes.md) | O que foi decidido, por quê e o que ficou de fora |
| [Configuração e banco](docs/configuracao-e-banco.md) | `torvik.config.json`, perguntas do init e tabelas |
| [Plano da primeira versão](docs/plano-v1.md) | Etapas, tarefas e o teste que comprova cada uma |
