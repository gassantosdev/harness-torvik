Arquitetura: camadas.

- Componente só mostra e compõe. Estado e efeito ficam em hooks; chamada HTTP, em services sem React.
- Componente genérico fica separado dos de funcionalidade e não conhece regra de negócio.
- A dependência segue um sentido: componente, hook, service.
