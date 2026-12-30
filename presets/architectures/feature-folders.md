Arquitetura: pastas por funcionalidade.

- Componentes, hooks, chamadas e tipos de uma funcionalidade ficam juntos, na pasta dela.
- Só vai para a pasta compartilhada o que duas funcionalidades já usam.
- Uma funcionalidade não importa arquivo interno de outra.
- A rota em `app/` só monta a página com o que vem da funcionalidade.
