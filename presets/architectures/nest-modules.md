Arquitetura: módulos do Nest.

- Cada assunto é um módulo, com controller, service e DTOs próprios.
- Regra de negócio fica no service. O controller só recebe, valida e responde.
- Um módulo usa outro pelo service exportado, nunca pelas tabelas ou arquivos internos dele.
