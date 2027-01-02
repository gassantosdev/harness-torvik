# Fases: base do projeto React com Vite

## Pedido original

Criar a base de um site React com Vite que instala, compila, passa no lint e nos testes, sem funcionalidade de negócio.

## Decisões

- Gerenciador: npm. TypeScript em modo estrito. Tailwind CSS.
- Testes com Vitest e Testing Library, ao lado do código (`*.spec.tsx`).
- Sem rotas, sem servidor e sem autenticação: entram na funcionalidade que precisar.
- Versões estáveis mais novas que funcionem juntas.

## Fase 1: projeto inicial

A página inicial abre com o nome do projeto.

| Tarefa | Teste que comprova |
|---|---|
| 1.1 `package.json` com os scripts `dev`, `build`, `preview`, `lint` e `test`. O `build` confere os tipos, o `test` roda uma vez e termina, e o lint não altera arquivos | `npm run lint` e `npm run build` passam |
| 1.2 Página inicial com o nome do projeto, em português e sem rolar para o lado no celular | O teste acha o título da página |
| 1.3 Mensagem própria quando a tela quebra, com botão para recarregar | O teste quebra um componente e acha a mensagem e o botão |
| 1.4 `README.md` com os comandos do projeto | Os comandos citados existem no `package.json` |

Casos de recusa:
- erro ao montar a tela mostra a mensagem, e não uma página em branco.

Dependências aprovadas: `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `tailwindcss`, `@tailwindcss/vite`, `vitest`, `jsdom`, `@testing-library/react`, `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals`.
Dependências removidas: nenhuma.
Commit: `chore: scaffold the React project with Vite`
