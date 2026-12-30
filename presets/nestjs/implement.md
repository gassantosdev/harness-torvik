Projeto NestJS. O padrão que o código já segue vale mais que esta lista.

- Regra de negócio nunca fica no controller nem no repositório.
- Toda entrada é validada no DTO. Erro esperado é uma exceção tipada do Nest.
- Operação em mais de uma tabela roda numa transação.
- Toda regra de negócio tem teste unitário, com o banco e os serviços externos simulados.
