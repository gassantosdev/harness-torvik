Arquitetura: portas e adaptadores.

- O domínio não importa framework, ORM nem SDK.
- Tudo que sai do domínio, como banco, fila e API externa, passa por uma porta: uma interface ou classe abstrata que o domínio define.
- O adaptador implementa a porta fora do domínio, e o módulo faz a ligação.
- Controller é adaptador de entrada: traduz o pedido, chama a aplicação e traduz a resposta.
