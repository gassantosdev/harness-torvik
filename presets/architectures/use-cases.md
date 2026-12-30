Arquitetura: use cases.

- Cada operação de negócio é um use case, com um método `execute`. Controller e repositório não decidem regra.
- O use case depende de uma classe abstrata de repositório. O ORM só aparece na implementação dela, ligada pelo módulo.
- Service só existe para integração técnica, sem regra de negócio.
