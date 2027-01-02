Projeto React com Vite, que roda só no navegador. O padrão que o código já segue vale mais que esta lista.

- Se a fase tem tela e existe `.harness/design/README.md`, leia esse arquivo e a página citada antes de escrever.
- A tela é mobile first e não rola para o lado no celular.
- Não há servidor: toda variável `VITE_*` e todo valor importado vão para o navegador. Segredo nunca entra no código nem nelas.
- Não crie lib nem código para o que o React, o Vite, o CSS ou o navegador já fazem.
