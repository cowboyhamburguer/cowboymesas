# Controle de Mesas e Caixa Cowboy Burger

Versão da cliente, pronta para hospedar na Netlify e ligar no Supabase.
Não precisa de build: são arquivos estáticos, é arrastar a pasta e publicar.

## O que você vai fazer no PC, passo a passo

### 1. Criar o projeto no Supabase
1. Entre em supabase.com e crie um projeto novo para a Cowboy Burger.
2. Guarde a senha do banco que você definir na criação.

### 2. Criar as tabelas e o cardápio
1. No projeto, abra **SQL Editor**.
2. Abra o arquivo `supabase/schema.sql` desta pasta, copie tudo e cole no editor.
3. Clique em **Run**. Isso cria as tabelas, as travas de segurança e já carrega o cardápio real da Cowboy Burger com os 43 itens e 11 adicionais.
4. Rodar o SQL de novo não duplica o cardápio.

### 3. Criar o login da cliente
O sistema tem login de e-mail e senha, porque o link fica na internet e o caixa não pode ficar aberto para qualquer pessoa.

1. No Supabase, abra **Authentication** e depois **Users**.
2. Clique em **Add user** e crie o usuário com o e-mail e a senha que a cliente vai usar.
3. Marque o e-mail como confirmado, se a opção aparecer.
4. Em **Authentication**, confira se o cadastro público está desligado, para ninguém criar conta sozinho. O caminho costuma ser **Sign In / Providers** ou **Settings**, desativando novos cadastros por e-mail.

### 4. Ligar o site no Supabase
1. No Supabase, abra **Project Settings** e depois **API**.
2. Copie a **Project URL** e a chave pública **anon**.
3. Abra o arquivo `config.js` desta pasta e cole os dois valores:

```js
window.COWBOY_CONFIG = {
  SUPABASE_URL: "https://SEU-PROJETO.supabase.co",
  SUPABASE_ANON_KEY: "SUA_CHAVE_PUBLICA_ANON"
};
```

**Nunca coloque a chave secreta `service_role` no site, no GitHub ou na Netlify.** Ela dá acesso total ao banco. No site vai só a chave pública anon, e quem protege os dados é o login junto com as regras de segurança criadas pelo SQL.

### 5. Subir na Netlify
Jeito rápido: entre na Netlify, arraste esta pasta inteira para a área de deploy manual.
Jeito com GitHub: suba a pasta para um repositório e conecte na Netlify, sem comando de build, pasta de publicação na raiz.

### 6. Testar antes de entregar
1. Abra o link publicado e entre com o e-mail e a senha criados.
2. Toque em **+ Mesas** e coloque a quantidade real de mesas do salão.
3. Abra uma mesa, lance um burger com adicional e uma bebida, finalize no Pix e confira se a mesa liberou.
4. Abra o **Caixa** e veja se a venda entrou separada por forma de pagamento.
5. Toque em **Enviar resumo para o WhatsApp** e confira se abre a escolha de grupo ou conversa.

### 7. Instalar no celular da cliente
Com o link aberto no Chrome do Android, toque no botão **Instalar** dentro do sistema, se aparecer, ou no menu do navegador em **Instalar aplicativo** ou **Adicionar à tela inicial**. O ícone fica na tela inicial igual aplicativo e abre em tela cheia.

Os dados ficam salvos no Supabase, então o sistema precisa de internet para abrir comandas, lançar itens e fechar o caixa. O aplicativo instalado guarda a tela do sistema no aparelho, mas não promete trabalhar sem internet.

## Avisos importantes

- As vendas de teste do protótipo não migram. A versão da cliente começa limpa, já com o cardápio real carregado e 12 mesas por padrão, ajustável no botão **+ Mesas**.
- Mesa finalizada depois da meia-noite conta no caixa da noite em que a comanda foi aberta, junto do fundo e das sangrias daquele expediente.
- Sangria é a retirada de dinheiro da gaveta durante o dia. Despesa só sai da gaveta na conferência se for paga em dinheiro.
- Para trocar a senha da cliente, use o painel **Authentication** do Supabase.

## Estrutura da pasta

- `index.html`, `styles.css`, `app.js`: o sistema
- `config.js`: onde você cola a URL e a chave pública do Supabase
- `manifest.webmanifest`, `sw.js`, `icons/`: instalação como aplicativo
- `supabase/schema.sql`: tabelas, segurança e cardápio inicial
- `netlify.toml`: configuração simples de publicação
