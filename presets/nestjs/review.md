Reprove também quando:

- há regra de negócio no controller ou no repositório;
- uma rota nova aceita entrada sem validação, ou fica sem a autenticação que as rotas parecidas têm;
- uma regra de negócio nova ou alterada não tem teste unitário;
- uma operação em mais de uma tabela roda fora de transação;
- a resposta ou o log expõe senha, token ou dado pessoal que a fase não pede;
- o schema mudou sem migration, ou a migration não corresponde ao schema.
