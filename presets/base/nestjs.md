# Fases: base do projeto NestJS

## Pedido original

Criar a base de uma API NestJS que instala, compila, passa no lint e nos testes, sem funcionalidade de negócio.

## Decisões

- Gerenciador: npm. TypeScript em modo estrito.
- Testes com Jest: unitários ao lado do código (`*.spec.ts`), e2e em `test/` (`*.e2e-spec.ts`).
- Sem banco e sem autenticação: entram na funcionalidade que precisar.
- Versões estáveis mais novas que funcionem juntas.

## Fase 1: projeto inicial

A API sobe e responde em `/health`.

| Tarefa | Teste que comprova |
|---|---|
| 1.1 `package.json` com os scripts `build`, `start`, `start:dev`, `lint`, `test` e `test:e2e`. O lint não altera arquivos | `npm run lint` e `npm run build` passam |
| 1.2 `GET /health` responde 200 com `{ "status": "ok" }` | Unitário do controller e e2e da rota |
| 1.3 Entrada validada em toda a API, com campo desconhecido recusado | Unitário da configuração do `ValidationPipe` |
| 1.4 `README.md` com os comandos do projeto | Os comandos citados existem no `package.json` |

Casos de recusa:
- rota que não existe responde 404.

Dependências aprovadas: `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `reflect-metadata`, `rxjs`, `class-validator`, `class-transformer`, `@nestjs/cli`, `@nestjs/schematics`, `@nestjs/testing`, `typescript`, `@types/node`, `@types/express`, `jest`, `ts-jest`, `@types/jest`, `supertest`, `@types/supertest`, `eslint`, `@eslint/js`, `typescript-eslint`.
Dependências removidas: nenhuma.
Commit: `chore: scaffold the NestJS project`
