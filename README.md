# FunnyShare

Compartilhamento de tela, voz e chat em tempo real para várias pessoas na mesma sala, direto no navegador.

**No ar em [funnyguys.com.br](https://www.funnyguys.com.br/)**

## Como funciona

- Áudio e vídeo vão **direto de um navegador ao outro** (WebRTC, P2P). Eles não passam pelo servidor.
- O servidor, em **ASP.NET Core com SignalR**, só apresenta os participantes e repassa a sinalização (offer, answer e candidatos ICE) e o chat.
- Cada pessoa se conecta a todas as outras (malha). É simples e funciona bem em grupos pequenos. Para dezenas de pessoas transmitindo, o ideal seria um servidor de mídia (SFU).

## Tecnologias

.NET 10, ASP.NET Core, SignalR, WebRTC, JavaScript, xUnit, Docker e GitHub Actions.

## Como rodar

Você precisa do [SDK do .NET 10](https://dotnet.microsoft.com/download).

```bash
dotnet run --project src/FunnyShare.Web
```

Abra <http://localhost:3000> em duas abas com o mesmo código de sala. Cada aba vira um participante.

No Visual Studio, abra `FunnyShare.sln` e pressione F5.

## Testes

```bash
dotnet test
```

## Estrutura

| Pasta | O que tem |
|---|---|
| `src/FunnyShare.Web/Hubs` | Hub do SignalR: entrada na sala, sinalização e chat |
| `src/FunnyShare.Web/Rooms` | Estado das salas em memória e validação das entradas |
| `src/FunnyShare.Web/Security` | Limites de uso, checagem de origem e cabeçalhos |
| `src/FunnyShare.Web/wwwroot` | Página, estilo e lógica WebRTC do navegador |
| `tests/FunnyShare.Tests` | Testes com xUnit |

## Segurança

- Cabeçalhos: Content-Security-Policy, HSTS, X-Frame-Options, nosniff e Referrer-Policy.
- O hub só aceita conexões vindas do próprio site.
- Limites por IP (requisições e conexões) e por conexão (mensagens por segundo e entradas em salas).
- Cada sala tem senha, conferida no servidor, que guarda só o hash e em memória. Depois de 10 senhas erradas em um minuto, o IP fica bloqueado até o minuto virar.
- O link de convite não leva a senha.
- O código da sala não vai para os logs e fica no fragmento `#` do link de convite.

## Limitações

- Não há login. Quem abre a sala define a senha, e ela vale até a última pessoa sair.
- A conexão usa servidores STUN públicos do Google. Redes corporativas mais restritas podem exigir um servidor TURN, que pode ser incluído na lista `ICE` de `wwwroot/client.js`.
- Os participantes conseguem ver o IP uns dos outros, o que é normal em WebRTC P2P.
- As salas ficam na memória, então o servidor roda em uma única instância.
