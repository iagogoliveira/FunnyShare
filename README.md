# Sala de Tela

Site de compartilhamento de tela ao vivo para **vários usuários na mesma sala**.
Cada pessoa pode transmitir a própria tela, e todo mundo vê num mural de vídeos.
As imagens vão **direto de um navegador ao outro** (peer-to-peer, via WebRTC) — o
servidor só serve a página e faz a "apresentação" inicial entre os participantes.

## Como rodar

Você precisa do Node.js instalado (versão 18 ou mais nova).

```bash
npm install
npm start
```

Abra **http://localhost:3000** no navegador.

## Como usar

1. Digite seu nome e um **código de sala** (invente qualquer um, ex: `reuniao-42`).
2. Clique em **Copiar convite** e mande o link para as outras pessoas — ou só
   passe o mesmo código. Mesmo código = mesma sala.
3. Cada um clica em **Compartilhar minha tela** quando quiser transmitir.
   Dá para ter várias pessoas transmitindo ao mesmo tempo.

## Testar sozinho no seu computador

Abra `http://localhost:3000` em duas abas (ou duas janelas) com o mesmo código
de sala. Cada aba vira um participante.

## Colocar na internet (para quem está fora da sua rede)

Rodando só em `localhost`, apenas quem está no seu computador acessa. Para outras
pessoas entrarem, publique em qualquer serviço que rode Node.js — por exemplo
Render, Railway, Fly.io ou um servidor próprio. O código já detecta `https`
automaticamente e usa `wss://` (WebSocket seguro), então funciona em produção
sem alterações.

> **Sobre redes difíceis:** a conexão usa servidores STUN públicos do Google.
> Na maioria dos casos (mesma rede, redes domésticas comuns) funciona direto.
> Em algumas redes corporativas com NAT mais restrito, a conexão P2P pode não
> fechar sem um servidor **TURN**. Se precisar disso, dá para adicionar um
> servidor TURN na lista `ICE` em `public/client.js`.

## Segurança

O servidor já inclui várias proteções básicas:

- **Cabeçalhos de segurança**: Content-Security-Policy, X-Frame-Options: DENY
  (anti-clickjacking), HSTS, nosniff e Referrer-Policy: no-referrer.
- **Só aceita WebSocket da mesma origem** (bloqueia páginas de terceiros e bots).
- **Rate limiting**: conexões por IP, joins por conexão e mensagens por segundo,
  além de um limite de requisições HTTP por IP.
- **maxPayload de 1 MB** e heartbeat ping/pong para derrubar conexões mortas.
- **Não serve arquivos sensíveis** (server.js, package.json, etc.), mesmo se os
  arquivos estiverem soltos na raiz.
- **Código de sala com alta entropia** (8 caracteres aleatórios) e link de convite
  no fragmento `#` da URL (não vaza por Referer/logs).

Ainda assim, o controle de acesso é só o código da sala. Para conteúdo sensível ou
salas com estranhos, o próximo passo recomendado é **senha por sala** e um **servidor
TURN** (que também melhora a conexão em redes restritas). O código de voz/tela usa
STUN público do Google, então o IP dos participantes é visível entre si — o normal
em WebRTC P2P, mas vale saber.

## Arquivos

- `server.js` — servidor Express + sinalização por WebSocket (organiza as salas).
- `public/index.html` — a página.
- `public/style.css` — o visual.
- `public/client.js` — toda a lógica WebRTC (captura de tela e conexões entre pares).

## Como funciona por dentro

- O servidor mantém salas em memória e repassa mensagens de sinalização
  (offer / answer / candidatos ICE) entre os participantes.
- Os navegadores formam uma **malha** (mesh): cada pessoa se conecta diretamente
  a cada outra. É simples e ótimo para grupos pequenos/médios. Para salas muito
  grandes (dezenas de pessoas transmitindo), o ideal seria um servidor de mídia
  (SFU), que é um passo além deste projeto.
- A negociação usa o padrão **"perfect negotiation"**, que evita conflitos quando
  duas pessoas começam a compartilhar ao mesmo tempo.