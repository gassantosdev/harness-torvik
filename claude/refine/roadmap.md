# Modelo de roadmap

O roadmap é o índice do que será construído: as funcionalidades, na ordem de execução. O detalhe de cada uma fica no seu documento de fases.

O arquivo é `__ROADMAP__`.

```markdown
# Roadmap: <nome do projeto>

Refinado em <data>.

## Objetivo

<Uma ou duas frases sobre o que o projeto entrega ao fim.>

## Funcionalidades

A ordem das linhas é a ordem de execução.

### Pacote 1: <título curto> (<data, AAAA-MM-DD>)

| # | Funcionalidade | Descrição | Depende de | Documento | Status |
|---|---|---|---|---|---|
| 1 | `<nome>` | <uma frase> | — | [fases-<nome>.md](fases-<nome>.md) | pendente |
| 2 | `<outro-nome>` | <uma frase> | 1 | [fases-<outro-nome>.md](fases-<outro-nome>.md) | pendente |

## Antes de começar

<O que precisa existir e o harness não cria: contas, chaves, acessos. "Nada" se não houver.>

## Fora do escopo

- <O que não será feito, para o agente não fazer.>
```

## Regras

| Campo | Regra |
|---|---|
| `#` | Sequencial, a partir de 1. Não reaproveite um número |
| Funcionalidade | Nome curto, em minúsculas, com hífen. O arquivo tem de ser `fases-<nome>.md`, e o nome dela entra no da branch. Nomes diferentes são recusados |
| Descrição | Uma frase com o que o usuário passa a conseguir fazer |
| Depende de | Números de linhas **anteriores**, separados por vírgula, ou `—` |
| Documento | Link para o documento de fases, relativo à pasta do roadmap. Fica na mesma pasta |
| Status | `pendente`. Quem atualiza é o Torvik |

## Pacotes

Um pacote reúne as funcionalidades que entraram juntas no roadmap. O painel e o `tvk status` mostram inteiro todo pacote com algo a entregar, e escondem o que já foi todo entregue.

- Cada rodada de refino com funcionalidades novas cria um pacote, com o próximo número, no fim de `## Funcionalidades`. Só acrescente a um pacote existente se o usuário pedir.
- Cada pacote tem a sua tabela, com o mesmo cabeçalho. O `#` continua do pacote anterior.
- Linhas antigas sem pacote ficam como estão, antes do primeiro `### Pacote`. Separe-as só se o usuário pedir.

O título `## Funcionalidades`, o começo `### Pacote <número>` e a ordem das colunas são lidos pelo Torvik. Não use `|` na descrição.

## O que o Torvik grava

Depois de cada fase:

- a coluna Status da linha: `em andamento (1/3)` e, no fim, `entregue em <data>` com o link do resumo;
- uma linha `Status:` no documento de fases e em cada fase entregue;
- o resumo em `entregas/<nome>/resultado.md`, ao lado do roadmap: o que foi feito por fase, pontos de atenção e custo;
- na última fase, o documento de fases sai de `fases-<nome>.md` e vai para `entregas/<nome>/fases.md`.

## Quando uma funcionalidade é uma linha

- Ela entrega algo que funciona sozinho e pode virar um PR.
- Cabe em 2 a 4 fases. Se precisar de mais, divida em duas linhas.
- Se duas partes podem ser entregues e revisadas separadamente, são duas linhas.

## O que não vai no roadmap

- **Status marcado à mão.** O Torvik decide pelo Git o que já foi entregue e grava o resultado.
- **Tarefas, testes, checagens e dependências de libs.** Ficam no documento de fases.
- **Decisões de arquitetura.** Ficam em `docs/adr/`.

## Antes de rodar

- [ ] Toda linha tem o seu documento de fases.
- [ ] A ordem respeita as dependências.
- [ ] Libs, conexões externas e evals estão aprovados nos documentos de fases.
- [ ] Cada documento foi aprovado pelo usuário.
- [ ] "Antes de começar" está resolvido.
