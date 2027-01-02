# Agentes

O Torvik roda as fases com o Claude Code ou com o Antigravity CLI (`agy`). Quem gerencia é sempre o Torvik: ordem das fases, checagens, tentativas, commits, PR e avisos são iguais nos dois.

## Preparar o `agy`

1. Instale o Antigravity CLI. O suporte foi testado com a versão 1.6.7.
2. Faça o login, uma vez por máquina: `agy login`.
3. No projeto, rode `tvk doctor --provider agy`. Ele confere a instalação, o login e se o agente pode rodar as checagens, sem gastar cota.

Nada é instalado no projeto. As proteções do Torvik são carregadas de fora a cada sessão.

## Escolher o agente

| Onde | Como | Vale para |
|---|---|---|
| Projeto | `"provider": "agy"` no `torvik.config.json`, ou "Agente" no `tvk config` | Todas as execuções |
| Execução | `tvk run --provider agy` | Só esta, e as novas tentativas dela |
| Menu | `tvk`, opção "alterar" | Só esta |
| Terminal | `RALPH_PROVIDER=agy` | Os comandos deste terminal |

O `--provider` vence o terminal, que vence o projeto. Sem nada, vale o Claude Code. A opção também existe em `tvk refine` e `tvk doctor`.

## Usar em um projeto

Com `"provider": "agy"` gravado, os comandos são os de sempre:

1. `tvk refine` escreve com você o roadmap e as fases.
2. Marque `**Status:** aprovada` em cada documento de fases.
3. `tvk doctor` confere se está tudo pronto.
4. `tvk run` implementa, confere, revisa e commita fase por fase.

Os documentos não dependem do agente: dá para refinar com um e executar com o outro.

## Troca automática

Ligue para um agente assumir quando o outro ficar sem cota ou sair do ar:

```json
"provider": "claude",
"fallback": true
```

Para uma execução só: `tvk run --fallback`, ou "Agente reserva" no menu `tvk`. Vale nos dois sentidos: o de `provider` é o preferido, e o outro é o reserva. Os dois precisam estar instalados e com login, e o `tvk doctor` confere ambos.

| Situação | O que acontece |
|---|---|
| O preferido fica sem cota | O reserva continua a etapa interrompida, na hora |
| O preferido sai do ar ou perde o login | O mesmo. Ele é tentado de novo depois de 30 minutos |
| A cota do preferido volta | Ele reassume na etapa seguinte |
| Os dois sem cota | Espera o que volta primeiro, até `onQuota.maxWait` |
| Os dois fora do ar | Para, com o código guardado. `tvk run` retoma |
| A sessão passa do tempo ou a fase é reprovada | Não troca: segue a regra normal |
| O teto de custo é atingido | Não troca: a execução para |

A troca não conta como tentativa, e o log diz quem está trabalhando. Ela não vale para o `tvk refine`.

## Modelos

| | Claude Code | `agy` |
|---|---|---|
| Implementa | `sonnet` | `gemini-4-neon`, esforço `medium` |
| Revisa | `opus` | `gemini-4-neon`, esforço `xhigh` |

Para mudar, use `tvk config` (ou `tvk init`), ou edite `providers` no `torvik.config.json`. O que faltar usa o padrão:

```json
"providers": {
  "agy": { "implement": { "effort": "high" } },
  "claude": { "review": { "model": "opus", "effort": "high" } }
}
```

`agy models` lista os modelos disponíveis. `sonnet` e `opus` são recusados no `agy`.

## O que muda com o `agy`

- **Custo:** ele não informa o valor em dólar. O painel mostra os tokens, e `limits.maxCostUsd` não limita as sessões dele.
- **Comandos:** só roda os de leitura, as checagens, os do tipo do projeto e os aprovados na fase. O resto é negado, e ele segue sem o comando.
- **Instruções:** lê `AGENTS.md` e `GEMINI.md` sozinho, e o Torvik manda ler o `CLAUDE.md`.
- **Configuração sua:** hooks e `GEMINI.md` globais, em `~/.gemini`, continuam valendo. MCP é negado.

## Problemas comuns

| Mensagem | O que fazer |
|---|---|
| `Ferramenta ausente: agy` | Instale o `agy` ou desligue o `fallback` |
| `Não consegui confirmar o login` | `agy login` |
| `O modelo "opus" não existe no Antigravity CLI` | Corrija `providers.agy`, ou apague `RALPH_MODEL` do terminal |
| `o agente encerrou com erro` | Os dois pararam, ou o `fallback` está desligado. Resolva e rode `tvk run` |

## Ainda não comprovado

- O fim real da cota do `agy`: foi simulado com o erro 429 que ele reconhece.
- O `tvk refine` interativo com o `agy`.
