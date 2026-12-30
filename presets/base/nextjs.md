# Fases: base do projeto Next.js

## Pedido original

Criar a base de um site Next.js que instala, compila, passa no lint e nos testes, sem funcionalidade de negócio.

## Decisões

- Gerenciador: npm. TypeScript em modo estrito. App Router e Tailwind CSS.
- Testes com Vitest e Testing Library, ao lado do código (`*.spec.tsx`).
- Sem banco e sem autenticação: entram na funcionalidade que precisar.
- Versões estáveis mais novas que funcionem juntas.

## Fase 1: projeto inicial

A página inicial abre com o nome do projeto.

| Tarefa | Teste que comprova |
|---|---|
| 1.1 `package.json` com os scripts `dev`, `build`, `start`, `lint` e `test`. O lint não altera arquivos | `npm run lint` e `npm run build` passam |
| 1.2 Página inicial com o nome do projeto, em português e sem rolar para o lado no celular | O teste acha o título da página |
| 1.3 Página 404 própria, com link para o início | O teste acha o link |
| 1.4 `README.md` com os comandos do projeto | Os comandos citados existem no `package.json` |

Casos de recusa:
- endereço que não existe mostra a página 404.

Dependências aprovadas: `next`, `react`, `react-dom`, `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `tailwindcss`, `@tailwindcss/postcss`, `vitest`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react`, `eslint`, `eslint-config-next`.
Dependências removidas: nenhuma.
Commit: `chore: scaffold the Next.js project`
