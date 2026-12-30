Projeto Next.js. O padrão que o código já segue vale mais que esta lista.

- Se a fase tem tela e existe `.harness/design/README.md`, leia esse arquivo e a página citada antes de escrever.
- A tela é mobile first e não rola para o lado no celular.
- Server Component por padrão; `'use client'` só com interação, hook ou evento do navegador.
- Não crie lib nem código para o que o Next, o React, o CSS ou o navegador já fazem.
