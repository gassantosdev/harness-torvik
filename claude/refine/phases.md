# Modelo de documento de fases

Detalha **uma** funcionalidade do roadmap. Cada fase roda em uma execução nova, que só conhece este documento, o código e as regras do projeto.

O arquivo é `__SPECS__/fases-<nome>.md`, com o mesmo `<nome>` do roadmap.

O título da funcionalidade e o de cada fase são formais, porque aparecem nos avisos e no PR. Título formal: "Formulário de contato", e não "contato por formulário". Só o nome do arquivo leva hífen.

```markdown
# Fases: <título formal da funcionalidade>

Refinado em <data>.

## Pedido original

<O pedido com as palavras de quem pediu, e o resultado esperado. O revisor confere a entrega contra este texto.>

## Decisões

- <Cada comportamento que poderia ser feito de dois jeitos, já decidido.>

## Referência no código

<Arquivos e padrões existentes a copiar.>

## Fase 1: <título formal da fase>

<O que muda de comportamento nesta fase, em uma frase.>

| Tarefa | Teste que comprova |
|---|---|
| 1.1 <o que fazer> | <o que o teste verifica> |
| 1.2 <o que fazer> | <o que o teste verifica> |

Casos de recusa:
- <quem ou o que deve ser recusado, e com qual resposta>.

Dependências aprovadas: nenhuma.
Dependências removidas: nenhuma.
Evals aprovados: nenhum.
Commit: `<tipo>(<escopo>): <descrição curta, em inglês>`
```

## O que o Torvik lê

Escreva estas linhas exatamente assim. Outro formato muda o comportamento do loop sem avisar.

| No documento | Efeito |
|---|---|
| `# Fases: <título>` | Título da branch e do PR, e nome da funcionalidade nos avisos |
| `## Fase N: <título>` | Uma execução. Numere a partir de 1. O título aparece nos avisos |
| Linha de tabela começando por `\| 1.1 ` | Tarefa no painel |
| `**Status:** aprovada` abaixo do título | Libera o documento para rodar. Só o usuário aprova |
| `Dependências aprovadas:` com cada `nome@versão` entre crases, na mesma linha | Libera instalar ou atualizar só essas libs, só nessa versão |
| `Dependências removidas:` com cada nome entre crases, na mesma linha | Libera desinstalar só essas libs |
| `Evals aprovados:` com cada comando `npm run eval:…` entre crases, na mesma linha | Libera só esses evals |
| `Commit:` com a mensagem entre crases, na mesma linha | Mensagem do commit da fase, em Conventional Commits, até 72 caracteres. Não cite fase nem harness |
| `Exceção aprovada` em qualquer ponto da fase | Dispensa o teste novo |

A última vale pela simples presença do texto: não a cite para dizer que não se aplica.

`next@16` aceita qualquer 16.x; `next@16.5`, qualquer 16.5.x; `next`, sem versão, aceita todas. Vale também para lib que já existe.

As outras linhas `Status:` são do Torvik: ele as grava no título e em cada fase entregue.

As checagens configuradas rodam sozinhas: não as cite. As de última fase, como a de ponta a ponta, rodam uma vez, no fim da funcionalidade. Lib que nenhum arquivo importa reprova a fase: se a fase tira o último uso de uma lib, aprove a remoção dela.

## Uma boa fase

- Cabe em uma execução: poucas tarefas, um assunto.
- Termina com tudo verde e não quebra o que já existe.
- Cada tarefa tem um teste que falharia sem ela: unitário sempre que ele bastar, e de ponta a ponta só para o que depende do navegador ou da aplicação no ar.
- Tem casos de recusa quando grava dado, lê dado de alguém ou expõe uma rota.
- Diz o critério, não a implementação.
- Se não dá para testar, declara a `Exceção aprovada`, o motivo e quem confere.
