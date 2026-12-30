Projeto NestJS. O padrão que o código já segue vale mais que esta lista.

- Regra de negócio fica em use case, nunca no controller nem no repositório.
- O use case depende de uma abstração do repositório; o Prisma ou outro ORM só aparece na implementação.
- Toda entrada é validada no DTO. Erro esperado é uma exceção tipada do Nest.
- Operação em mais de uma tabela roda numa transação.
- Cada use case tem teste unitário, com os repositórios simulados.
