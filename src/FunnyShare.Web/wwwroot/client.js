"use strict";

const ICE = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

// A transmissão é pensada para jogos e filmes: prioriza fluidez (60 fps)
// e, quando a rede aperta, reduz a resolução em vez de perder quadros.
const VIDEO = { degradation: "maintain-framerate", maxFramerate: 60 };

// A sala é uma malha: quem transmite envia uma cópia para cada pessoa. Por isso o
// upload total é dividido entre os espectadores, em vez de 8 Mbps fixos por cópia
// (com 4 pessoas isso pediria 32 Mbps de upload, mais do que a maioria das casas tem).
const UPLOAD_BUDGET = 10_000_000;
const PER_VIEWER_MAX = 6_000_000;
const PER_VIEWER_MIN = 1_500_000;
const videoBitrateFor = (viewers) =>
  Math.round(Math.min(PER_VIEWER_MAX, Math.max(PER_VIEWER_MIN, UPLOAD_BUDGET / Math.max(1, viewers))));
// Opus estéreo a 256 kbps: praticamente transparente para música e jogos, e ainda
// pouco perto do vídeo (até 6 Mbps por pessoa).
const SCREEN_AUDIO_BITRATE = 256_000;

// A câmera aparece quase sempre pequena, ao lado de uma tela: gasta bem menos upload.
const CAMERA = {
  video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
  maxFramerate: 30,
  bitrateFor: (viewers) => Math.round(Math.min(1_200_000, Math.max(400_000, 3_000_000 / Math.max(1, viewers)))),
};

// Pede só o som do que está sendo transmitido:
// - janela: o som daquele aplicativo (Chrome 141+), não o do PC inteiro;
// - tela inteira: o som do PC, mas sem as vozes da própria sala (restrictOwnAudio),
//   para ninguém ouvir eco de si mesmo.
// O processamento de voz fica desligado porque estraga música e efeitos de jogo.
const DISPLAY_MEDIA = {
  // Até 1080p: telas 1440p/4K custam muito para codificar e chegam reduzidas de qualquer jeito.
  video: {
    frameRate: { ideal: 60, max: 60 },
    width: { max: 1920 },
    height: { max: 1080 },
    displaySurface: "window",
  },
  audio: {
    restrictOwnAudio: true,
    suppressLocalAudioPlayback: false,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2 },
    sampleRate: { ideal: 48000 },
  },
  windowAudio: "window",
  systemAudio: "include",
  selfBrowserSurface: "exclude",
};

// --- estado ---
let hub = null; // conexão SignalR com o servidor
let selfId = null;
let selfName = "";
let roomId = "";
let roomPassword = ""; // fica só na memória; vazia para quem entrou por convite
let roomKey = ""; // recebida ao entrar, para voltar à sala se a conexão cair
let inviteCode = ""; // convite que trouxe a pessoa até aqui
let localStream = null; // minha tela
let cameraStream = null; // minha câmera
let micStream = null;
let voiceOn = false;
const peers = new Map(); // peerId -> { pc, name, polite, makingOffer, ignoreOffer, lives, micSender, streams }

// Cada pessoa pode ter duas lives ao mesmo tempo: a tela e a câmera. A da tela usa o id da
// própria pessoa; a da câmera, o id com um sufixo.
const LIVE_KINDS = ["screen", "camera"];
const liveIdOf = (peerId, kind) => (kind === "camera" ? `${peerId}:camera` : peerId);
const localStreamOf = (kind) => (kind === "camera" ? cameraStream : localStream);
const kindOf = (info) => (info.kind === "camera" ? "camera" : "screen");
const newLive = () => ({
  on: false, // esta pessoa está transmitindo
  viewers: [], // quem assiste à live dela
  joined: false, // eu entrei na live dela (só por clique)
  watching: false, // esta pessoa assiste à minha
  senders: [], // o que envio da minha para ela
  restarts: 0,
  blankSince: 0,
  unreachable: false, // desistiu de conectar sozinho; a pessoa pode tentar de novo
  needsTap: false, // o navegador só toca o vídeo depois de um toque
});
function findLive(id) {
  const [peerId, kind = "screen"] = id.split(":");
  const state = peers.get(peerId);
  return { peerId, kind, state, live: state?.lives[kind] };
}

// --- elementos ---
const $ = (id) => document.getElementById(id);
const tileOf = (id) => document.querySelector(`[data-tile="${id}"]`);
const lobby = $("lobby");
const stage = $("stage");
const wall = $("wall");
const shareBtn = $("share-btn");
const shareLabel = $("share-label");
// celulares não oferecem captura de tela na web: neles a sala é só para assistir e conversar
const canShare = !!navigator.mediaDevices?.getDisplayMedia && !navigator.userAgentData?.mobile;
shareBtn.hidden = !canShare;
const switchBtn = $("switch-btn");
const statusLine = $("status");
const peopleCount = $("people-count");
const roomCodeEl = $("room-code");
const micBtn = $("mic-btn");
const sideEl = $("side");
const chatMessages = $("chat-messages");
const chatUnread = $("chat-unread");
const peopleList = $("people-list");
const micSelect = $("mic-select");
const spkSelect = $("spk-select");
const spkRow = $("spk-row");

let unread = 0;
let selectedMicId = null;
let selectedSpkId = null;
const supportsSinkId =
  typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

// prefill room from URL (#room=... preferido; ?room=... por compatibilidade)
const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
const queryParams = new URLSearchParams(location.search);
const urlRoom = hashParams.get("room") || queryParams.get("room");
if (urlRoom) $("room-input").value = urlRoom;

// O convite vem no fragmento (#), que o navegador não envia ao servidor. Ele sai da barra de
// endereço na hora, para não aparecer quando alguém transmitir a própria tela, e fica guardado
// só nesta aba, para um F5 não perder o convite.
const INVITE_KEY = "funnyshare.invite";
const linkInvite = hashParams.get("convite");
if (linkInvite) {
  saveInvite(linkInvite);
  history.replaceState(null, "", location.pathname);
}
const oldLinkPassword = hashParams.get("senha"); // links antigos, com a senha
if (urlRoom && oldLinkPassword) {
  saveInvite("");
  $("password-input").value = oldLinkPassword;
  history.replaceState(null, "", `${location.pathname}#room=${encodeURIComponent(urlRoom)}`);
  setInviteMode(true);
} else if (!urlRoom && savedInvite()) {
  inviteCode = savedInvite();
  setInviteMode(true);
}
$("name-input").focus();
// Colar um convite com o site já aberto só troca o fragmento, sem recarregar a página.
window.addEventListener("hashchange", () => location.reload());

function savedInvite() {
  try { return sessionStorage.getItem(INVITE_KEY) || ""; } catch { return ""; }
}
function saveInvite(code) {
  try {
    if (code) sessionStorage.setItem(INVITE_KEY, code);
    else sessionStorage.removeItem(INVITE_KEY);
  } catch {}
}

// Quem chega por convite só precisa dizer o nome.
function setInviteMode(on) {
  $("room-fields").hidden = on;
  $("other-room").hidden = !on;
  $("lobby-title").textContent = on ? "Você recebeu um convite" : "Entre em uma sala";
  $("lobby-sub").textContent = on
    ? "Diga seu nome para entrar na sala."
    : "Assista e transmita telas ao vivo com o seu grupo.";
}
$("other-room").addEventListener("click", () => {
  inviteCode = "";
  saveInvite("");
  showJoinError("");
  setInviteMode(false);
  $("room-input").value = $("password-input").value = "";
  $("room-input").focus();
});

// (5) Código de sala com alta entropia: 8 chars base32 (~40 bits), sem caracteres ambíguos.
function randomCode(len = 8) {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

$("dice-btn").addEventListener("click", () => {
  $("room-input").value = randomCode(8);
  setFieldError("room", "");
});

$("join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  showJoinError("");
  const fields = inviteCode ? ["name"] : Object.keys(REQUIRED_FIELDS);
  const missing = fields.filter((field) => {
    const empty = !$(`${field}-input`).value.trim();
    setFieldError(field, empty ? REQUIRED_FIELDS[field] : "");
    return empty;
  });
  if (missing.length) {
    // um convite incompleto: mostra os campos que estavam escondidos
    if ($("room-fields").hidden && missing.some((field) => field !== "name")) setInviteMode(false);
    $(`${missing[0]}-input`).focus();
    return;
  }
  selfName = $("name-input").value.trim();
  roomId = $("room-input").value.trim().toLowerCase();
  roomPassword = $("password-input").value.trim();
  connect();
});

// Avisos embaixo de cada campo, no lugar dos balões do navegador (o formulário usa novalidate).
const REQUIRED_FIELDS = {
  name: "Digite seu nome.",
  room: "Digite o código da sala ou gere um novo.",
  password: "Digite a senha da sala.",
};
function setFieldError(field, text) {
  const error = $(`${field}-error`);
  error.textContent = text;
  error.hidden = !text;
  $(`${field}-input`).setAttribute("aria-invalid", String(!!text));
}
Object.keys(REQUIRED_FIELDS).forEach((field) =>
  $(`${field}-input`).addEventListener("input", () => setFieldError(field, "")));

$("show-password").addEventListener("click", (e) => {
  const input = $("password-input");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  e.currentTarget.textContent = show ? "Ocultar" : "Mostrar";
  e.currentTarget.setAttribute("aria-pressed", String(show));
});

const JOIN_FAILURES = {
  "missing-password": REQUIRED_FIELDS.password,
  "wrong-password": "Senha incorreta para esta sala.",
  "invalid-invite": "Este convite não vale mais ou a sala está vazia. Peça um novo link.",
  "too-many-attempts": "Muitas senhas erradas. Espere um minuto e tente de novo.",
};

function showJoinError(text) {
  $("join-error").textContent = text;
  $("join-error").hidden = !text;
}

$("leave-btn").addEventListener("click", () => location.reload());

// --- convites ---
// O link leva um código criado pelo servidor, nunca a senha da sala.
async function createInviteLink(cancelOthers) {
  const code = await hub.invoke("CreateInvite", cancelOthers);
  if (!code) throw new Error("sem convite");
  return `${location.origin}${location.pathname}#convite=${code}`;
}

async function copyInvite(cancelOthers) {
  const link = createInviteLink(cancelOthers);
  try {
    await copyWhenReady(link);
    toast(cancelOthers
      ? "Novo convite copiado. Os links anteriores não valem mais."
      : "Convite copiado. O link vale por 24 horas.");
  } catch {
    const created = await link.then(() => true, () => false);
    toast(created
      ? "Não consegui copiar o convite. Permita o acesso à área de transferência e tente de novo."
      : "Não consegui criar o convite. Confira a conexão e tente de novo.");
  }
}

// O Safari só deixa copiar durante o clique, então recebe a promessa do texto.
function copyWhenReady(text) {
  if (!window.ClipboardItem) return text.then((value) => navigator.clipboard.writeText(value));
  const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

$("copy-btn").addEventListener("click", () => copyInvite(false));
$("new-invite").addEventListener("click", () => {
  setSettingsOpen(false);
  copyInvite(true);
});

shareBtn.addEventListener("click", () => {
  if (localStream) stopSharing();
  else startSharing();
});
switchBtn.addEventListener("click", startSharing);

// --- chat ---
$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const text = input.value.trim();
  if (!text) return input.focus();
  if (!hub || hub.state !== signalR.HubConnectionState.Connected) {
    toast("Sem conexão com o servidor. Tentando reconectar, sua mensagem continua no campo.");
    return;
  }
  hub.send("Chat", text).catch(() => toast("Não consegui enviar a mensagem."));
  appendMessage(selfName, text, Date.now(), "mine");
  input.value = "";
  input.focus();
});

$("people-toggle").addEventListener("click", () => togglePanel("people"));
$("chat-toggle").addEventListener("click", () => togglePanel("chat"));
$("side-close").addEventListener("click", () => showPanel(null));

// --- painel lateral: mostra Pessoas ou Chat, um de cada vez ---
const PANEL_KEY = "funnyshare.painel";
const PANELS = { people: "Pessoas", chat: "Chat" };
const isPhone = window.matchMedia("(max-width: 760px)");

// No computador, lembra a escolha. No celular o painel cobre a live, então começa fechado.
function savedPanel() {
  if (isPhone.matches) return null;
  try {
    const saved = localStorage.getItem(PANEL_KEY);
    return Object.hasOwn(PANELS, saved) ? saved : null;
  } catch { return null; }
}

function togglePanel(name) {
  const open = $(`${name}-toggle`).getAttribute("aria-expanded") === "true";
  showPanel(open ? null : name);
  if (!open && name === "chat" && !isPhone.matches) $("chat-input").focus();
}

function showPanel(name, { remember = true } = {}) {
  sideEl.hidden = !name;
  for (const [id, title] of Object.entries(PANELS)) {
    const on = id === name;
    $(`pane-${id}`).hidden = !on;
    $(`${id}-toggle`).setAttribute("aria-expanded", String(on));
    if (on) $("side-title").textContent = title;
  }
  if (name === "chat") {
    clearUnread();
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
  if (remember && !isPhone.matches) {
    try { localStorage.setItem(PANEL_KEY, name || ""); } catch {}
  }
  updateWall();
}

// --- ajustes de áudio ---
function setSettingsOpen(open) {
  $("settings").hidden = !open;
  $("settings-btn").setAttribute("aria-expanded", String(open));
  if (open) refreshDevices();
}
$("settings-btn").addEventListener("click", () => setSettingsOpen($("settings").hidden));
document.addEventListener("click", (e) => {
  if (!e.target.closest("#settings, #settings-btn")) setSettingsOpen(false);
});

// O mural tem três modos:
// - em foco: a live em que cliquei fica grande e as outras, abertas ou não, vão para a lateral;
// - escolhendo: há lives no ar, mas não entrei em nenhuma: um cartão grande para cada;
// - parado: ninguém ao vivo, mostra quem está na sala.
let focusedId = null; // a live que a pessoa escolheu ver grande
let mainId = null; // a que está grande agora (outra assume se a escolhida fechar)

function updateWall() {
  const tiles = [...wall.querySelectorAll(".tile")];
  const showing = tiles.filter((t) => t.classList.contains("showing"));
  const lives = tiles.filter((t) => t.matches(".showing, .available"));
  const open = (id) => showing.find((t) => t.dataset.tile === id);
  const main = open(focusedId) || open(mainId) || showing.find((t) => !t.classList.contains("self")) || showing[0];
  mainId = main?.dataset.tile ?? null;

  for (const tile of tiles) {
    tile.classList.toggle("main", tile === main);
    tile.classList.toggle("aside", !!main && tile !== main && lives.includes(tile));
  }
  wall.classList.toggle("focus", !!main);
  wall.classList.toggle("choosing", !main && lives.length > 0);
  wall.classList.toggle("idle", !lives.length);
  if (main) fitFocus(lives.length - 1);
  else if (lives.length) fitTiles(lives.length);
}

function focusLive(id) {
  focusedId = id;
  updateWall();
}

// Entrar em uma live por clique também a coloca em foco.
function openLive(id) {
  focusLive(id);
  setWatching(id, true);
}

function wallSpace() {
  const style = getComputedStyle(wall);
  return {
    gap: parseFloat(style.columnGap) || 0,
    width: wall.clientWidth - 2 * parseFloat(style.paddingLeft),
    height: wall.clientHeight - 2 * parseFloat(style.paddingTop),
  };
}

// Tamanho da live em foco e das laterais. A pilha lateral nunca passa da altura da principal.
// Em área mais alta do que larga (celular em pé), as outras ficam embaixo, em duas colunas.
const RATIO = 16 / 9;
function fitFocus(others) {
  const { gap, width, height } = wallSpace();
  if (width <= 0 || height <= 0) return; // a sala ainda não está na tela
  const stacked = others > 0 && width < height;
  let aside = 0;
  let main = Math.min(width, height * RATIO);
  if (stacked) {
    aside = (width - gap) / 2;
  } else if (others) {
    const gaps = (others - 1) * gap;
    aside = Math.max(140, Math.min(
      width * 0.26,
      (width - gap - gaps * RATIO) / (others + 1), // pilha com a altura exata da principal
      ((height - gaps) / others) * RATIO
    ));
    main = Math.min(width - gap - aside, height * RATIO);
  }
  wall.classList.toggle("stacked", stacked);
  wall.style.setProperty("--main-width", `${Math.floor(main)}px`);
  wall.style.setProperty("--aside-width", `${Math.floor(aside)}px`);
  wall.style.setProperty("--aside-count", Math.max(others, 1));
  // A última linha absorve a sobra, para a pilha começar no topo da principal. Com uma lateral
  // ou nenhuma só existe essa linha: repeat(0) não vale no CSS e criaria uma linha a mais.
  const fixedRows = others > 1 ? `repeat(${others - 1}, ${(Math.floor(aside) / RATIO).toFixed(2)}px) ` : "";
  wall.style.setProperty("--focus-rows", `${fixedRows}max-content`);
}

// Deixa as telas no maior tamanho em que todas cabem sem rolagem. No celular elas
// ficam uma embaixo da outra, cada uma cabendo inteira na área visível.
function fitTiles(count) {
  const { gap, width, height } = wallSpace();
  if (width <= 0 || height <= 0) return; // a sala ainda não está na tela
  const visible = isPhone.matches ? 1 : count;
  let best = 0;
  for (let cols = 1; cols <= visible; cols++) {
    const rows = Math.ceil(visible / cols);
    const byWidth = (width - gap * (cols - 1)) / cols;
    const byHeight = ((height - gap * (rows - 1)) / rows) * RATIO;
    best = Math.max(best, Math.min(byWidth, byHeight));
  }
  wall.style.setProperty("--tile-width", `${Math.floor(Math.max(best, 240))}px`);
}

new ResizeObserver(() => updateWall()).observe(wall);
isPhone.addEventListener("change", () => updateWall());

// --- seletores de dispositivo de áudio ---
async function refreshDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();

    const mics = devices.filter((d) => d.kind === "audioinput");
    micSelect.innerHTML = "";
    mics.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = d.deviceId;
      o.textContent = d.label || `Microfone ${i + 1}`;
      micSelect.appendChild(o);
    });
    const cams = devices.filter((d) => d.kind === "videoinput");
    camSelect.replaceChildren(...cams.map((d, i) => new Option(d.label || `Câmera ${i + 1}`, d.deviceId)));
    if (selectedCamId) camSelect.value = selectedCamId;
    $("cam-row").hidden = !cams.length;

    if (selectedMicId) micSelect.value = selectedMicId;
    else selectedMicId = micSelect.value || null;

    if (supportsSinkId) {
      const spks = devices.filter((d) => d.kind === "audiooutput");
      spkSelect.innerHTML = "";
      spks.forEach((d, i) => {
        const o = document.createElement("option");
        o.value = d.deviceId;
        o.textContent = d.label || `Alto-falante ${i + 1}`;
        spkSelect.appendChild(o);
      });
      spkRow.hidden = spks.length === 0;
      if (selectedSpkId) spkSelect.value = selectedSpkId;
    } else {
      spkRow.hidden = true;
    }
  } catch {}
}

micSelect.addEventListener("change", async () => {
  selectedMicId = micSelect.value;
  if (!voiceOn || !micStream) return;
  try {
    const fresh = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: selectedMicId },
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const newTrack = fresh.getAudioTracks()[0];
    const prev = micStream.getAudioTracks()[0];
    newTrack.enabled = prev ? prev.enabled : true;
    for (const state of peers.values()) {
      if (state.micSender) await state.micSender.replaceTrack(newTrack);
    }
    micStream.getTracks().forEach((t) => t.stop());
    micStream = fresh;
    updateVoiceButtons();
    updateSelfVoice();
    toast("Microfone trocado.");
  } catch {
    toast("Não consegui trocar o microfone.");
  }
});

spkSelect.addEventListener("change", () => {
  selectedSpkId = spkSelect.value;
  applyOutputDevice();
});

function applyOutputDevice(root = document) {
  if (!supportsSinkId || !selectedSpkId) return;
  root.querySelectorAll("audio.voice-sink, .tile video").forEach((el) => {
    if (el.setSinkId) el.setSinkId(selectedSpkId).catch(() => {});
  });
}

navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);

// --- botão de áudio da própria transmissão ---
micBtn.addEventListener("click", () => {
  if (!localStream) return;
  const audio = localStream.getAudioTracks()[0];
  if (!audio) return;
  audio.enabled = !audio.enabled;
  updateMicButton();
});

// --- chat de voz ---
// O primeiro clique liga o microfone; os seguintes silenciam e reativam.
$("voice-btn").addEventListener("click", () => {
  if (voiceOn) toggleVoiceMute();
  else startVoice();
});
$("voice-leave").addEventListener("click", () => {
  stopVoice();
  setSettingsOpen(false);
});

// --- sinalização ---
async function connect() {
  if (hub) return; // já está conectando
  const connection = new signalR.HubConnectionBuilder()
    .withUrl("/hubs/room", { transport: signalR.HttpTransportType.WebSockets })
    // O Render reinicia o servidor em publicações e no plano gratuito. Tenta voltar
    // sozinho: na hora, depois a cada poucos segundos, e no máximo a cada 30 s.
    .withAutomaticReconnect({
      nextRetryDelayInMilliseconds: ({ previousRetryCount }) =>
        [0, 2000, 5000, 10000][previousRetryCount] ?? 30000,
    })
    .configureLogging(signalR.LogLevel.Warning)
    .build();
  hub = connection;

  // Outra pessoa pode entrar antes de o "Joined" chegar. Nesse caso, guarda os
  // eventos e processa depois, porque a negociação depende do selfId.
  const pending = [];
  const whenJoined = (handler) => (...args) => {
    if (selfId) handler(...args);
    else pending.push(() => handler(...args));
  };

  connection.on("Joined", (id, others, iceServers, access) => {
    if (iceServers?.length) ICE.iceServers = iceServers; // inclui TURN, quando configurado
    roomId = access.roomId;
    roomKey = access.key;
    onJoined(id, others);
    pending.splice(0).forEach((run) => run());
  });
  connection.on("JoinFailed", (reason) => {
    hub = null; // libera uma nova tentativa
    connection.stop();
    onJoinFailed(reason);
  });
  connection.on("PeerJoined", whenJoined(onPeerJoined));
  connection.on("PeerLeft", whenJoined(onPeerLeft));
  connection.on("Chat", whenJoined(onChat));
  connection.on("Signal", whenJoined((from, message) =>
    onNegotiation({ ...message, from: from.id, name: from.name })));

  connection.onreconnecting(() => {
    setStatus("Conexão perdida. Reconectando…");
  });

  // A conexão volta com outro id e o servidor pode ter reiniciado sem lembrar
  // da sala. Por isso refaz tudo: desfaz os pares antigos e entra de novo.
  connection.onreconnected(async () => {
    resetRoomForRejoin();
    try {
      await enterRoom(connection);
    } catch {
      toast("Não consegui voltar para a sala. Recarregue a página.");
    }
  });

  connection.onclose(() => {
    if (hub !== connection) return; // entrada recusada: a mensagem já foi mostrada
    setStatus("Sem conexão. Recarregue a página.");
    toast("A conexão com o servidor caiu. Recarregue a página para voltar.");
  });

  try {
    await connection.start();
    await enterRoom(connection);
  } catch {
    hub = null;
    toast("Não consegui conectar. Tente de novo.");
  }
}

function enterRoom(connection) {
  if (roomKey) return connection.send("Rejoin", roomId, selfName, roomPassword, roomKey);
  if (inviteCode) return connection.send("JoinByInvite", inviteCode, selfName);
  return connection.send("Join", roomId, selfName, roomPassword);
}

let rejoining = false;

function onJoinFailed(reason) {
  // quem entrou por convite não conhece a senha: o aviso não pode falar dela
  if (reason === "wrong-password" && !roomPassword) reason = "invalid-invite";
  const text = JOIN_FAILURES[reason] || "Não consegui entrar na sala.";
  if (rejoining) {
    setStatus("Você saiu da sala. Recarregue a página.");
    toast(text);
    return;
  }
  if (inviteCode) return showJoinError(text);
  setInviteMode(false); // mostra os campos, para dar para corrigir
  if (reason.endsWith("-password")) setFieldError("password", text);
  else showJoinError(text);
  $("password-input").select();
}

function resetRoomForRejoin() {
  rejoining = true;
  [...peers.keys()].forEach(removePeer);
  LIVE_KINDS.forEach((kind) => tileOf(liveIdOf(selfId, kind))?.remove());
  document.querySelector(`[data-person="${selfId}"]`)?.remove();
  selfId = null;
  updateWall();
}

function onJoined(id, others) {
  selfId = id;
  if (rejoining) {
    rejoining = false;
    setStatus("");
    appendSystem("Você voltou para a sala");
  } else {
    enterStage();
    // também denuncia um código digitado errado, que abriria outra sala
    if (!others.length) toast("Sala aberta. Quem entrar vai precisar desta senha.");
  }
  addTile(selfId, selfName, true);
  // restaura o que eu já estava transmitindo antes da queda
  LIVE_KINDS.forEach((kind) => showSelfLive(kind));
  if (voiceOn) updateSelfVoice();
  others.forEach((p) => {
    ensurePeer(p.id, p.name, { waitForOffer: true });
    addTile(p.id, p.name, false);
  });
  announceLives();
  updateCount();
}

function onPeerJoined(peer) {
  ensurePeer(peer.id, peer.name);
  addTile(peer.id, peer.name, false);
  announceLives();
  updateCount();
  toast(`${peer.name} entrou na sala.`);
  appendSystem(`${peer.name} entrou na sala`);
}

function onPeerLeft(peerId) {
  const gone = peers.get(peerId);
  if (gone) appendSystem(`${gone.name} saiu da sala`);
  removePeer(peerId);
  announceLives();
  updateCount();
}

function onChat(from, text, timestamp) {
  appendMessage(from.name, text, timestamp, "theirs");
  if (sideEl.hidden || $("pane-chat").hidden) bumpUnread();
}

function signal(target, message) {
  hub.send("Signal", target, message).catch((err) => console.error("signal", err));
}

// --- criação de conexões (perfect negotiation) ---
// Quem chega na sala só envia tela e voz depois da primeira oferta de quem já
// estava lá. Se os dois oferecessem juntos, o Chrome pode estragar a conexão ao
// descartar uma das ofertas, e a tela de um não chega para o outro.
function ensurePeer(peerId, name, { waitForOffer = false, lives, cameraStreams } = {}) {
  if (peers.has(peerId)) return peers.get(peerId);

  const pc = new RTCPeerConnection(ICE);
  const state = {
    pc,
    name,
    polite: selfId > peerId, // determinístico e oposto em cada lado do par
    makingOffer: false,
    ignoreOffer: false,
    applyingAnswer: false,
    lives: lives || { screen: newLive(), camera: newLive() },
    cameraStreams: cameraStreams || new Set(), // ids dos streams que são da câmera dela
    micSender: null,
    streams: new Map(), // streamId -> MediaStream (recebidos)
    waitingForOffer: waitForOffer,
    failedOffers: 0,
    localTypes: new Set(), // tipos de rota encontrados, para diagnóstico
  };
  peers.set(peerId, state);

  pc.onnegotiationneeded = () => makeOffer(peerId, state);

  pc.onicecandidate = ({ candidate }) => {
    if (!candidate) return;
    if (candidate.type) state.localTypes.add(candidate.type);
    signal(peerId, { type: "ice-candidate", candidate });
  };

  // Registra os streams que chegam. A voz vem num stream só de áudio;
  // a tela vem num stream com vídeo (e talvez áudio da transmissão junto).
  pc.ontrack = ({ track, streams }) => {
    const stream = streams && streams[0];
    if (!stream) return;
    registerInboundStream(peerId, stream);
    const refresh = () => updateTileMedia(peerId);
    track.addEventListener("unmute", refresh);
    track.addEventListener("mute", refresh);
    track.addEventListener("ended", refresh);
    refresh();
  };

  pc.onconnectionstatechange = () => {
    for (const live of Object.values(state.lives)) live.blankSince = 0; // cada etapa da conexão tem o próprio prazo
    updateTileMedia(peerId);
  };

  if (waitForOffer) return state;

  // Abre todos os canais já na primeira oferta: som e imagem da tela, câmera e voz. Se cada
  // lado criasse os seus depois, duas ofertas simultâneas poderiam numerar as extensões de
  // forma diferente, e o Chrome recusaria as próximas ("BUNDLE group contains a collision").
  ["audio", "audio", "video", "video"].forEach((kind) => pc.addTransceiver(kind, { direction: "recvonly" }));

  // se eu já estou transmitindo / no áudio, envia para o novo par
  LIVE_KINDS.forEach((kind) => addLiveTracksToPeer(state, kind));
  addMicTrackToPeer(state);

  return state;
}

async function makeOffer(peerId, state) {
  const { pc } = state;
  try {
    state.makingOffer = true;
    if (!(await setStereoLocalDescription(pc, "offer"))) return;
    signal(peerId, { type: "offer", description: pc.localDescription });
    state.failedOffers = 0;
  } catch (err) {
    state.failedOffers += 1;
    console.error("negotiation", err);
  } finally {
    state.makingOffer = false;
    // se esta oferta foi descartada no meio por uma colisão, confere o que ficou
    setTimeout(() => renegotiateIfPending(peerId, state), 0);
  }
}

// Quando os dois lados oferecem ao mesmo tempo, o lado educado descarta a própria
// oferta. O Chrome nem sempre avisa de novo que ficou faixa sem negociar, e aí a
// tela ou a voz não chegam. Depois de cada troca, confere e renegocia se preciso.
function renegotiateIfPending(peerId, state) {
  const { pc } = state;
  if (pc.signalingState !== "stable" || state.makingOffer || pc.connectionState === "closed") return;
  if (state.waitingForOffer || state.failedOffers >= 3) return; // não insiste sem fim
  const pending = pc.getTransceivers().some((t) =>
    !t.stopped && isSending(t) &&
    (!t.currentDirection || t.currentDirection === "recvonly" || t.currentDirection === "inactive"));
  if (pending) makeOffer(peerId, state);
}

// --- envio de faixas (rastreadas por origem) ---
// Reaproveita um canal parado em vez de criar outro: com addTrack e removeTrack, cada
// entrada e saída de uma live deixaria um canal morto na conexão.
const isSending = (t) => t.direction === "sendrecv" || t.direction === "sendonly";
const senderKinds = new WeakMap(); // sender -> "audio" ou "video"; sender.track demora a mudar

function sendTrack(pc, track, stream) {
  const idle = pc.getTransceivers().find((t) =>
    t.receiver.track.kind === track.kind && !isSending(t) && t.direction !== "stopped" && t.sender.setStreams);
  const sender = idle ? idle.sender : pc.addTrack(track, stream);
  if (idle) {
    sender.setStreams(stream);
    sender.replaceTrack(track).catch((err) => console.error("envio", err));
    idle.direction = idle.direction === "recvonly" ? "sendrecv" : "sendonly";
  }
  senderKinds.set(sender, track.kind);
  return sender;
}

function stopSender(pc, sender) {
  const used = pc.getTransceivers().find((t) => t.sender === sender);
  if (!used || used.direction === "stopped") return;
  used.direction = used.direction === "sendrecv" ? "recvonly" : "inactive";
  sender.replaceTrack(null).catch(() => {});
}

// Enquanto espera a primeira oferta, não envia nada: as faixas entram depois dela.
function addLiveTracksToPeer(state, kind) {
  const stream = localStreamOf(kind);
  const live = state.lives[kind];
  if (!stream || state.waitingForOffer || !live.watching || live.senders.length) return;
  stream.getTracks().forEach((t) => {
    const track = kind === "screen" && t.kind === "video" && screenSource ? screenSource.track : t;
    live.senders.push(sendTrack(state.pc, track, stream));
  });
  rebalanceUpload();
}

// Quando alguém entra ou sai, redistribui o upload entre todos os espectadores.
function rebalanceUpload() {
  for (const state of peers.values()) applyEncodings(state);
}
function applyEncodings(state) {
  LIVE_KINDS.forEach((kind) => state.lives[kind].senders.forEach((sender) => applyEncoding(sender, kind)));
}

const viewerCount = (kind = "screen") => [...peers.values()].filter((p) => p.lives[kind].watching).length;

// O Chrome começa supondo 0,3 Mbps de banda e só aumenta enquanto envia dados. Com a
// imagem quase parada ele quase não envia e fica preso em ~480x256, mesmo com internet
// rápida. Este parâmetro (do Chrome) faz a estimativa começar perto do limite; se a
// rede não aguentar, o controle de congestionamento reduz sozinho.
function withStartBitrate(sdp, kbps) {
  const param = `x-google-start-bitrate=${kbps}`;
  return sdp.split(/(?=^m=)/m).map((section) => {
    if (!section.startsWith("m=video")) return section;
    const codecs = [...section.matchAll(/^a=rtpmap:(\d+) (?:H264|VP8|VP9|AV1)\/.*$/gm)];
    for (const [line, pt] of codecs) {
      const fmtp = new RegExp(`^a=fmtp:${pt} .*$`, "m");
      section = fmtp.test(section)
        ? section.replace(fmtp, (found) => `${found};${param}`)
        : section.replace(line, () => `${line}\r\na=fmtp:${pt} ${param}`);
    }
    return section;
  }).join("");
}

// Por padrão o Chrome negocia Opus em mono, mesmo quando a captura é estéreo. Cada lado
// precisa declarar que aceita estéreo na própria descrição. Se o navegador recusar a
// alteração, segue com a descrição padrão.
// Devolve false se, enquanto a oferta era criada, chegou uma oferta do outro lado: a nossa
// perdeu a vez, e o Chrome pede uma nova negociação quando aquela terminar.
async function setStereoLocalDescription(pc, type) {
  const lostTurn = () => type === "offer" && pc.signalingState !== "stable";
  const desc = type === "answer" ? await pc.createAnswer() : await pc.createOffer();
  if (lostTurn()) return false;
  try {
    await pc.setLocalDescription({ type, sdp: withStereo(desc.sdp) });
  } catch {
    if (lostTurn()) return false;
    await pc.setLocalDescription(desc);
  }
  return true;
}
function withStereo(sdp) {
  const pt = sdp.match(/^a=rtpmap:(\d+) opus\/48000\/2/m)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`^a=fmtp:${pt} (?!.*stereo=1).*$`, "gm"), (line) => `${line};stereo=1;sprop-stereo=1`);
}

// Ajusta o encoder das faixas da transmissão.
async function applyEncoding(sender, liveKind = "screen") {
  const kind = sender && sender.track && sender.track.kind;
  if (!kind) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    if (liveKind === "camera") {
      params.encodings[0].maxFramerate = CAMERA.maxFramerate;
      params.encodings[0].maxBitrate = CAMERA.bitrateFor(viewerCount("camera"));
      params.encodings[0].scaleResolutionDownBy = 1; // o canal pode ter sido da tela antes
    } else if (kind === "video") {
      params.encodings[0].maxFramerate = VIDEO.maxFramerate;
      params.encodings[0].maxBitrate = videoBitrateFor(viewerCount());
      // Uma cópia é codificada por espectador. Em jogos com 3 ou mais pessoas vendo,
      // 720p mantém a fluidez e fica mais limpo do que 1080p com pouco bitrate.
      const height = sender.track.getSettings().height || 0;
      const reduce = sender.track.contentHint === "motion" && viewerCount() >= 3 && height > 720;
      params.encodings[0].scaleResolutionDownBy = reduce ? height / 720 : 1;
      if ("degradationPreference" in params) params.degradationPreference = VIDEO.degradation;
    } else {
      params.encodings[0].maxBitrate = SCREEN_AUDIO_BITRATE;
    }
    await sender.setParameters(params);
  } catch {
    // alguns navegadores restringem certos campos; ignora sem quebrar
  }
}

function removeLiveTracksFromPeer(state, kind) {
  state.lives[kind].senders.forEach((s) => stopSender(state.pc, s));
  state.lives[kind].senders = [];
}

function addMicTrackToPeer(state) {
  if (!micStream || state.waitingForOffer) return;
  const t = micStream.getAudioTracks()[0];
  if (t) state.micSender = sendTrack(state.pc, t, micStream);
}

function removeMicTrackFromPeer(state) {
  if (state.micSender) {
    stopSender(state.pc, state.micSender);
    state.micSender = null;
  }
}

// Fecha a conexão com uma pessoa e abre outra, sem ninguém precisar sair da sala.
function recreatePeer(peerId, waitForOffer) {
  const old = peers.get(peerId);
  if (!old) return;
  old.pc.close();
  peers.delete(peerId);
  const { lives, cameraStreams } = old;
  for (const live of Object.values(lives)) {
    Object.assign(live, { senders: [], blankSince: 0, unreachable: false, needsTap: false });
  }
  ensurePeer(peerId, old.name, { waitForOffer, lives, cameraStreams });
  updateTileMedia(peerId);
}

// Se alguém está transmitindo e nenhum quadro chega, refaz a conexão com essa pessoa.
// Enquanto a rede ainda negocia, espera mais: no celular isso leva vários segundos, e
// recomeçar cedo demais impediria a conexão de fechar.
const BLANK_LIMIT = { connected: { wait: 4000, restarts: 3 }, failed: { wait: 0, restarts: 1 } };
const CONNECTING_LIMIT = { wait: 15000, restarts: 1 };

// Os canais são reaproveitados e a contagem de quadros continua de uma live para a outra.
// Guarda quantos havia com o canal parado, para só valer como imagem o que chegar depois.
const oldFrames = new WeakMap(); // faixa recebida -> quadros já contados
async function framesDecoded(receiver) {
  const report = await receiver.getStats();
  return [...report.values()].find((s) => s.type === "inbound-rtp")?.framesDecoded || 0;
}
async function countOldFrames(state) {
  const watching = (track) => LIVE_KINDS.some((kind) =>
    state.lives[kind].joined && receiverOf(state, kind)?.track === track);
  for (const receiver of state.pc.getReceivers()) {
    if (receiver.track.kind !== "video" || watching(receiver.track)) continue;
    const frames = await framesDecoded(receiver);
    if (!watching(receiver.track)) oldFrames.set(receiver.track, frames);
  }
}

setInterval(async () => {
  for (const [peerId, state] of [...peers]) {
    await countOldFrames(state);
    for (const kind of LIVE_KINDS) {
      if (await needsRestart(peerId, state, kind)) {
        console.warn("sem imagem, refazendo a conexão com", peerId);
        restartPeer(peerId);
        break;
      }
    }
  }
}, 1000);

async function needsRestart(peerId, state, kind) {
  const live = state.lives[kind];
  const receiver = receiverOf(state, kind);
  if (!live.joined || live.needsTap || (!receiver && !live.on)) {
    live.blankSince = 0;
    return false;
  }
  const network = state.pc.connectionState;
  if (receiver && network !== "failed") {
    const decoded = await framesDecoded(receiver);
    if (peers.get(peerId) !== state) return false;
    if (decoded > (oldFrames.get(receiver.track) || 0)) {
      live.blankSince = live.restarts = 0;
      if (live.unreachable) { live.unreachable = false; updateTileMedia(peerId); }
      return false;
    }
  }
  live.blankSince ||= Date.now();
  const limit = BLANK_LIMIT[network] || CONNECTING_LIMIT;
  if (live.unreachable || Date.now() - live.blankSince < limit.wait) return false;
  if (live.restarts >= limit.restarts) {
    live.unreachable = true;
    updateTileMedia(peerId);
    return false;
  }
  live.restarts += 1;
  return true;
}

function restartPeer(peerId) {
  recreatePeer(peerId, true);
  signal(peerId, { type: "restart" });
}

function retryLive(id) {
  const { peerId, live } = findLive(id);
  if (!live) return;
  live.restarts = 0;
  restartPeer(peerId);
}

// O stream de vídeo que chega de cada live. Quem transmite avisa qual é o da câmera.
const isLiveTrack = (t) => t.readyState === "live";
function streamOf(state, kind) {
  return [...state.streams.values()].findLast((s) =>
    s.getVideoTracks().some(isLiveTrack) && state.cameraStreams.has(s.id) === (kind === "camera"));
}
function receiverOf(state, kind) {
  const track = streamOf(state, kind)?.getVideoTracks().find(isLiveTrack);
  return track && state.pc.getReceivers().find((r) => r.track === track);
}

async function onNegotiation(msg) {
  if (msg.type === "restart") return recreatePeer(msg.from, false);
  if (msg.type === "live") return onLiveInfo(msg.from, msg.description);
  if (msg.type === "watch") return onWatchChange(msg.from, msg.description);
  const state = ensurePeer(msg.from, msg.name || "Anônimo", { waitForOffer: true });
  const { pc } = state;

  try {
    if (msg.type === "offer" || msg.type === "answer") {
      const desc = msg.description;
      const offerCollision =
        desc.type === "offer" &&
        // uma resposta sendo aplicada já deixa a conexão livre: a oferta seguinte não é colisão
        (state.makingOffer || (pc.signalingState !== "stable" && !state.applyingAnswer));

      state.ignoreOffer = !state.polite && offerCollision;
      if (state.ignoreOffer) return;

      // o valor inicial fica fixo por conexão: mudá-lo depois zeraria a estimativa do Chrome
      state.startKbps ??= Math.round((videoBitrateFor(viewerCount()) * 0.8) / 1000);
      state.applyingAnswer = desc.type === "answer";
      try {
        await pc.setRemoteDescription({ type: desc.type, sdp: withStartBitrate(desc.sdp, state.startKbps) });
      } finally {
        state.applyingAnswer = false;
      }
      if (desc.type === "offer") {
        await setStereoLocalDescription(pc, "answer");
        signal(msg.from, { type: "answer", description: pc.localDescription });
        if (state.waitingForOffer) {
          state.waitingForOffer = false;
          LIVE_KINDS.forEach((kind) => addLiveTracksToPeer(state, kind));
          addMicTrackToPeer(state);
        }
      }
      // limites de envio só valem depois de negociados; reaplica a cada troca
      applyEncodings(state);
      setTimeout(() => renegotiateIfPending(msg.from, state), 0);
    } else if (msg.type === "ice-candidate") {
      try {
        await pc.addIceCandidate(msg.candidate);
      } catch (err) {
        if (!state.ignoreOffer) throw err;
      }
    }
  } catch (err) {
    console.error("onNegotiation", err);
  }
}

function removePeer(peerId) {
  const state = peers.get(peerId);
  if (state) {
    for (const kind of LIVE_KINDS) {
      if (!state.lives[kind].joined) continue;
      resumeLives.set(`${kind}:${state.name}`, { until: Date.now() + RESUME_MS, id: liveIdOf(peerId, kind) });
    }
    state.pc.close();
    peers.delete(peerId);
    rebalanceUpload();
  }
  LIVE_KINDS.forEach((kind) => removeTile(liveIdOf(peerId, kind)));
  const row = document.querySelector(`[data-person="${peerId}"]`);
  if (row) row.remove();
  updateWall();
}

// --- entrar e sair de cada live ---
// Ninguém entra em uma live sem clicar. A exceção é voltar para a que já estava assistindo
// quando a conexão de um dos dois cai e retorna logo em seguida.
const RESUME_MS = 60_000;
const resumeLives = new Map(); // tipo e nome -> { até quando vale voltar sozinho, id antigo }

// Quem transmite é a fonte da verdade: guarda quem está assistindo e conta para a sala.
function announceLive(kind) {
  const stream = localStreamOf(kind);
  const viewers = stream
    ? [...peers].filter(([, p]) => p.lives[kind].watching).map(([id, p]) => ({ id, name: p.name }))
    : [];
  const description = { on: !!stream, viewers, kind, stream: stream?.id };
  for (const id of peers.keys()) signal(id, { type: "live", description });
  renderViewers(liveIdOf(selfId, kind), viewers);
}
function announceLives() {
  LIVE_KINDS.filter(localStreamOf).forEach(announceLive);
}

function onLiveInfo(peerId, info) {
  const state = peers.get(peerId);
  if (!state || !info) return;
  const kind = kindOf(info);
  const live = state.lives[kind];
  const id = liveIdOf(peerId, kind);
  live.on = !!info.on;
  live.viewers = Array.isArray(info.viewers) ? info.viewers : [];
  // guarda também os ids antigos: a faixa anterior pode demorar um instante para sair
  if (kind === "camera" && info.stream) state.cameraStreams.add(String(info.stream));
  if (!live.on) live.joined = live.needsTap = live.unreachable = false; // a próxima live pede outro clique
  const resume = resumeLives.get(`${kind}:${state.name}`);
  if (live.on && resume) {
    resumeLives.delete(`${kind}:${state.name}`);
    if (resume.until > Date.now()) {
      if (focusedId === resume.id) focusedId = id; // volta para o lugar em que estava
      setWatching(id, true);
    }
  }
  updateTileMedia(peerId);
  renderViewers(id, live.viewers);
}

// Alguém entrou ou saiu da minha live: começa ou para de enviar só para essa pessoa.
function onWatchChange(peerId, info) {
  const state = peers.get(peerId);
  if (!state || !info) return;
  const kind = kindOf(info);
  const live = state.lives[kind];
  if (live.watching === !!info.on) return;
  live.watching = !!info.on;
  if (!localStreamOf(kind)) return;
  if (live.watching) {
    addLiveTracksToPeer(state, kind);
  } else {
    removeLiveTracksFromPeer(state, kind);
    rebalanceUpload();
  }
  announceLive(kind);
}

function setWatching(id, on) {
  const { peerId, kind, live } = findLive(id);
  if (!live?.on || live.joined === on) return;
  live.joined = on;
  live.needsTap = live.unreachable = false;
  live.blankSince = live.restarts = 0;
  signal(peerId, { type: "watch", description: { on, kind } });
  updateTileMedia(peerId);
}

// "👁 2" no canto da live; ao passar o mouse, os nomes de quem assiste.
function renderViewers(id, viewers) {
  const box = document.querySelector(`[data-tile="${id}"] .viewers`);
  if (!box) return;
  const names = viewers.map((v) => (v.id === selfId ? "você" : String(v.name)));
  box.querySelector(".viewers-count").textContent = `👁 ${names.length}`;
  const list = box.querySelector(".viewers-list");
  list.replaceChildren();
  const title = document.createElement("strong");
  title.textContent = names.length ? `Assistindo (${names.length})` : "Ninguém assistindo";
  list.appendChild(title);
  names.forEach((name) => {
    const item = document.createElement("span");
    item.textContent = name;
    list.appendChild(item);
  });
}

// --- compartilhamento de tela ---

// Com a tela parada, a captura do Windows não gera quadros novos. O primeiro quadro sai
// antes de a conexão ficar pronta, se perde, e quem já estava na sala fica vendo preto.
// Por isso há duas fontes de vídeo para os espectadores:
// - tela parada: uma faixa que reenvia o último quadro a cada 500 ms;
// - tela em movimento (jogo, filme): a captura direta, sem intermediário.
// A contagem usa os quadros da captura, e não o <video>, porque funciona com a aba em
// segundo plano, que é o normal para quem está jogando.
const STILL_REPEAT_MS = 500;
const MOVING_FPS = 10;
let screenSource = null; // { track, stop }

function createScreenSource(raw) {
  if (!window.MediaStreamTrackProcessor || !window.MediaStreamTrackGenerator) {
    raw.contentHint = "motion";
    return { track: raw, stop() {} };
  }
  raw.contentHint = "motion";
  const input = raw.clone();
  const reader = new MediaStreamTrackProcessor({ track: input }).readable.getReader();
  const generator = new MediaStreamTrackGenerator({ kind: "video" });
  generator.contentHint = "detail";
  const writer = generator.writable.getWriter();

  const source = { track: generator, stop };
  let last = null;
  let lastAt = 0;
  let frames = 0;
  let stillFor = 0;
  let stopped = false;

  const send = (frame) => {
    if (writer.desiredSize > 0) writer.write(frame).catch(() => frame.close());
    else frame.close();
  };

  const use = (track) => {
    if (source.track === track) return;
    source.track = track;
    for (const state of peers.values()) {
      const sender = state.lives.screen.senders.find((s) => senderKinds.get(s) === "video");
      if (sender) sender.replaceTrack(track).then(() => applyEncoding(sender)).catch(() => {});
    }
  };

  (async () => {
    while (!stopped) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      frames += 1;
      last?.close();
      last = null;
      if (stopped) { frame.close(); break; }
      last = frame;
      lastAt = performance.now();
      if (source.track === generator) send(frame.clone());
    }
  })().catch(() => {});

  const repeat = setInterval(() => {
    const idle = performance.now() - lastAt;
    if (source.track !== generator || !last || idle < STILL_REPEAT_MS - 50) return;
    send(new VideoFrame(last, { timestamp: last.timestamp + Math.round(idle * 1000) }));
  }, STILL_REPEAT_MS);

  const measure = setInterval(() => {
    const moving = frames >= MOVING_FPS;
    frames = 0;
    stillFor = moving ? 0 : stillFor + 1;
    if (moving) use(raw);
    else if (stillFor >= 2) use(generator);
  }, 1000);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(repeat);
    clearInterval(measure);
    reader.cancel().catch(() => {});
    writer.close().catch(() => {});
    input.stop();
    last?.close();
    last = null;
  }
  return source;
}

// Na tela inteira sem restrictOwnAudio, as vozes da sala vão junto na transmissão.
function warnIfVoicesCanLeak(videoTrack, audioTrack) {
  if (!audioTrack || !videoTrack) return;
  const surface = videoTrack.getSettings().displaySurface;
  const filtered = audioTrack.getSettings().restrictOwnAudio === true;
  if (surface === "monitor" && !filtered) {
    toast("Seu navegador vai transmitir todo o som do PC. Para enviar só o do jogo, compartilhe a janela dele.");
  }
}

// Abre o seletor do navegador. Se já houver uma live no ar, ela continua enquanto a
// pessoa escolhe, e só é trocada se a escolha for confirmada.
async function startSharing() {
  if (shareBtn.disabled) return; // o seletor já está aberto
  shareBtn.disabled = switchBtn.disabled = true;
  let picked;
  try {
    picked = await navigator.mediaDevices.getDisplayMedia(DISPLAY_MEDIA);
  } catch {
    return; // usuário cancelou
  } finally {
    shareBtn.disabled = switchBtn.disabled = false;
  }

  const vt = picked.getVideoTracks()[0];
  const at = picked.getAudioTracks()[0];
  if (at && "contentHint" in at) at.contentHint = "music";
  if (!at) toast("Esta fonte não envia som. Para ter som, marque a opção de áudio ao escolher.");
  warnIfVoicesCanLeak(vt, at);
  // se o usuário parar pela barra do navegador
  vt.addEventListener("ended", stopSharing);

  // confere só agora: a live pode ter sido encerrada com o seletor aberto
  if (localStream) return switchSource(vt, at);

  localStream = picked;
  screenSource = createScreenSource(vt);

  // adiciona faixas de tela a todas as conexões -> dispara renegociação
  for (const state of peers.values()) addLiveTracksToPeer(state, "screen");

  showSelfLive("screen");
  announceLive("screen");
  shareBtn.classList.add("sharing");
  shareLabel.textContent = "Parar live";

  // mostra os botões de quem está transmitindo
  switchBtn.hidden = false;
  updateMicButton();
}

// Troca o que está sendo transmitido sem encerrar a live. O MediaStream continua o mesmo,
// então quem assiste só vê a imagem mudar.
function switchSource(vt, at) {
  const oldVideo = localStream.getVideoTracks()[0];
  const oldAudio = localStream.getAudioTracks()[0];
  if (at && oldAudio) at.enabled = oldAudio.enabled; // quem estava mudo continua mudo

  screenSource?.stop();
  screenSource = createScreenSource(vt);
  for (const track of [oldVideo, oldAudio]) {
    if (!track) continue;
    localStream.removeTrack(track);
    track.stop();
  }
  localStream.addTrack(vt);
  if (at) localStream.addTrack(at);

  for (const state of peers.values()) replaceScreenTracks(state, at);
  showSelfLive("screen");
  updateMicButton();
}

function replaceScreenTracks(state, newAudio) {
  const live = state.lives.screen;
  if (!live.senders.length) return; // esta pessoa não está assistindo
  const failed = (err) => console.error("troca de tela", err);
  const audioSender = live.senders.find((s) => senderKinds.get(s) === "audio");
  const videoSender = live.senders.find((s) => s !== audioSender);
  videoSender?.replaceTrack(screenSource.track).then(() => applyEncoding(videoSender)).catch(failed);

  if (audioSender && newAudio) {
    audioSender.replaceTrack(newAudio).catch(failed);
  } else if (audioSender) {
    // a nova fonte não tem som: tira a faixa, senão o volume continuaria aparecendo
    stopSender(state.pc, audioSender);
    live.senders = live.senders.filter((s) => s !== audioSender);
  } else if (newAudio) {
    const sender = sendTrack(state.pc, newAudio, localStream);
    live.senders.push(sender);
    applyEncoding(sender);
  }
}

// Som da própria live. Sem som na captura, não há o que ligar ou desligar.
function updateMicButton() {
  const audio = localStream && localStream.getAudioTracks()[0];
  micBtn.hidden = !audio;
  micBtn.classList.toggle("off", !!audio && !audio.enabled);
  $("mic-label").textContent = audio && !audio.enabled ? "Ligar som da live" : "Mutar som da live";
}

// --- chat de voz (microfone) ---
async function startVoice() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: selectedMicId ? { exact: selectedMicId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch {
    toast("Não consegui acessar o microfone.");
    return;
  }

  voiceOn = true;
  for (const state of peers.values()) addMicTrackToPeer(state);
  updateVoiceButtons();
  updateSelfVoice();
  refreshDevices(); // agora com permissão, os nomes dos dispositivos aparecem
  toast("Microfone ligado. A sala já ouve você.");
}

function stopVoice() {
  if (!micStream) return;
  for (const state of peers.values()) removeMicTrackFromPeer(state);
  micStream.getTracks().forEach((t) => t.stop());
  micStream = null;
  voiceOn = false;
  updateVoiceButtons();
  updateSelfVoice();
}

function toggleVoiceMute() {
  if (!micStream) return;
  const t = micStream.getAudioTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  updateVoiceButtons();
  updateSelfVoice();
}

function updateVoiceButtons() {
  const speaking = voiceOn && !!micStream?.getAudioTracks()[0]?.enabled;
  const btn = $("voice-btn");
  btn.classList.toggle("off", !speaking);
  btn.classList.toggle("on", speaking);
  btn.setAttribute("aria-pressed", String(speaking));
  $("voice-label").textContent = speaking ? "Silenciar" : voiceOn ? "Ativar microfone" : "Ligar microfone";
  $("voice-leave").hidden = !voiceOn;
}

function updateSelfVoice() {
  const tile = document.querySelector(`[data-tile="${selfId}"]`);
  if (!tile) return;
  const t = micStream && micStream.getAudioTracks()[0];
  const muted = t ? !t.enabled : false;
  tile.classList.toggle("has-voice", voiceOn);
  tile.classList.toggle("voice-muted", voiceOn && muted);
}

function stopSharing() {
  screenSource?.stop();
  screenSource = null;
  if (!localStream) return;

  stopSending("screen");
  localStream.getTracks().forEach((t) => t.stop());
  localStream = null;

  showSelfLive("screen");
  announceLive("screen");
  shareBtn.classList.remove("sharing");
  shareLabel.textContent = "Compartilhar tela";

  switchBtn.hidden = true;
  updateMicButton();
}

function stopSending(kind) {
  for (const state of peers.values()) {
    removeLiveTracksFromPeer(state, kind);
    state.lives[kind].watching = false;
  }
  rebalanceUpload();
}

// --- câmera: outra live, que pode ficar no ar junto com a tela ---
const cameraBtn = $("camera-btn");
const camSelect = $("cam-select");
let selectedCamId = null;

cameraBtn.addEventListener("click", () => {
  if (cameraStream) stopCamera();
  else startCamera();
});

async function openCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { ...CAMERA.video, ...(selectedCamId && { deviceId: { ideal: selectedCamId } }) },
  });
  const track = stream.getVideoTracks()[0];
  // câmera desconectada; o stop() da própria página não dispara este evento
  track.addEventListener("ended", () => {
    if (cameraStream?.getTracks().includes(track)) stopCamera();
  });
  selectedCamId = track.getSettings().deviceId || selectedCamId;
  return stream;
}

const CAMERA_ERRORS = {
  NotAllowedError: "O navegador bloqueou a câmera. Permita o acesso a ela e tente de novo.",
  NotFoundError: "Nenhuma câmera encontrada neste aparelho.",
};
const cameraError = (err) =>
  toast(CAMERA_ERRORS[err?.name] || "Não consegui abrir a câmera. Veja se outro programa está usando ela.");

async function startCamera() {
  if (cameraBtn.disabled) return;
  cameraBtn.disabled = true;
  try {
    cameraStream = await openCamera();
  } catch (err) {
    return cameraError(err);
  } finally {
    cameraBtn.disabled = false;
  }
  showSelfLive("camera");
  announceLive("camera");
  updateCameraButton();
  refreshDevices(); // agora com permissão, os nomes das câmeras aparecem
}

function stopCamera() {
  if (!cameraStream) return;
  stopSending("camera");
  cameraStream.getTracks().forEach((t) => t.stop());
  cameraStream = null;
  showSelfLive("camera");
  announceLive("camera");
  updateCameraButton();
}

// Troca de câmera sem encerrar a live. A atual fecha antes, porque muitos celulares só
// abrem uma por vez.
camSelect.addEventListener("change", async () => {
  selectedCamId = camSelect.value;
  if (!cameraStream || cameraBtn.disabled) return;
  const current = cameraStream;
  const old = current.getVideoTracks()[0];
  cameraBtn.disabled = camSelect.disabled = true;
  old.stop();
  try {
    const track = (await openCamera()).getVideoTracks()[0];
    current.removeTrack(old);
    current.addTrack(track);
    for (const state of peers.values()) {
      state.lives.camera.senders.forEach((s) => s.replaceTrack(track).catch((err) => console.error("câmera", err)));
    }
    showSelfLive("camera");
  } catch (err) {
    stopCamera();
    cameraError(err);
  } finally {
    cameraBtn.disabled = camSelect.disabled = false;
  }
});

function updateCameraButton() {
  const on = !!cameraStream;
  cameraBtn.classList.toggle("on", on);
  cameraBtn.classList.toggle("off", !on);
  cameraBtn.setAttribute("aria-pressed", String(on));
  $("camera-label").textContent = on ? "Desligar câmera" : "Ligar câmera";
}

// --- interface / mural ---
function enterStage() {
  lobby.hidden = true;
  stage.hidden = false;
  roomCodeEl.textContent = roomId;

  // estado inicial do chat
  chatMessages.innerHTML =
    '<p class="chat-empty">Nenhuma mensagem ainda.</p>';

  refreshDevices();
  $("idle-text").textContent = canShare
    ? "Compartilhe sua tela ou ligue a câmera para começar."
    : "Ligue a câmera ou espere alguém transmitir.";

  showPanel(savedPanel(), { remember: false });
}

// --- mensagens de chat ---
function clearChatEmpty() {
  const empty = chatMessages.querySelector(".chat-empty");
  if (empty) empty.remove();
}

// Mensagens seguidas da mesma pessoa ficam juntas: nome e hora só na primeira.
const GROUP_MS = 5 * 60_000;
let lastMessage = null; // { author, ts }

function appendMessage(name, text, ts, kind) {
  clearChatEmpty();
  const mine = kind === "mine";
  const author = `${kind}:${name}`;
  const grouped = lastMessage?.author === author && ts - lastMessage.ts < GROUP_MS;
  lastMessage = { author, ts };

  const div = document.createElement("div");
  div.className = `msg${mine ? " mine" : ""}${grouped ? " grouped" : ""}`;
  div.innerHTML = `
    ${grouped ? "" : `<div class="msg-meta">
      <span class="msg-name">${mine ? "Você" : escapeHtml(name)}</span>
      <span class="msg-time">${formatTime(ts)}</span>
    </div>`}
    <div class="msg-text" title="${formatTime(ts)}">${escapeHtml(text)}</div>
  `;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendSystem(text) {
  clearChatEmpty();
  lastMessage = null;
  const div = document.createElement("div");
  div.className = "msg-system";
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function formatTime(ts) {
  const d = ts ? new Date(ts) : new Date();
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function bumpUnread() {
  unread += 1;
  chatUnread.textContent = unread > 99 ? "99+" : String(unread);
  chatUnread.hidden = false;
}

function clearUnread() {
  unread = 0;
  chatUnread.hidden = true;
}

function initials(name) {
  return name.trim().slice(0, 2).toUpperCase() || "??";
}

function removeTile(id) {
  const tile = tileOf(id);
  if (!tile) return;
  closeViewersOf(tile);
  tile.remove();
  updateWall();
}

// O cartão da tela existe enquanto a pessoa está na sala; o da câmera, só com ela ligada.
function addTile(peerId, name, isSelf, kind = "screen") {
  const id = liveIdOf(peerId, kind);
  if (tileOf(id)) return;
  const isCamera = kind === "camera";

  const tile = document.createElement("div");
  tile.className = `tile${isSelf ? " self" : ""}${isCamera ? " camera" : ""}`;
  tile.dataset.tile = id;
  tile.innerHTML = `
    <div class="tile-empty">
      <div class="avatar">${initials(name)}</div>
      <div class="empty-text"></div>
      ${isSelf ? "" : '<button class="tile-action" hidden></button>'}
    </div>
    <video autoplay playsinline ${isSelf || isCamera ? "muted" : ""} hidden></video>
    ${isSelf || isCamera ? "" : '<audio class="voice-sink" autoplay hidden></audio>'}
    <div class="tile-top">
      <div class="viewers" tabindex="0" aria-label="Quem está assistindo">
        <span class="viewers-count">👁 0</span>
        <div class="viewers-list"></div>
      </div>
    </div>
    <div class="tile-label">
      <span class="voice-mark" title="Microfone ligado">${ICONS.mic}</span>
      <span class="tile-name">${escapeHtml(name)}</span>
      ${isCamera ? '<span class="you">· câmera</span>' : ""}
      ${isSelf ? '<span class="you">· você</span>' : ""}
    </div>
    <button class="back-to-room" title="Voltar para a sala (Esc)">← Voltar para a sala</button>
    <pre class="stats-box" hidden></pre>
    <div class="player-bar">
      <div class="pb-left">
        ${isSelf ? "" : `
        <div class="pb-volume">
          <button class="pb-btn mute-screen" title="Silenciar transmissão (m)">${ICONS.volume}</button>
          <input class="vol vol-screen" type="range" min="0" max="100" value="100" aria-label="Volume da transmissão" />
        </div>`}
      </div>
      <div class="pb-right">
        <button class="pb-btn focus-btn" title="Ver em destaque" aria-label="Ver em destaque">${ICONS.focus}</button>
        ${isSelf ? "" : `<button class="pb-btn leave-live" title="Sair desta live">${ICONS.leave}</button>`}
        <button class="pb-btn stats-btn" title="Estatísticas da transmissão">${ICONS.stats}</button>
        <button class="pb-btn pip-btn" title="Janela flutuante">${ICONS.pip}</button>
        <button class="pb-btn tab-btn" title="Ocupar a aba inteira (t)">${ICONS.tab}</button>
        <button class="pb-btn fullscreen-btn" title="Tela cheia (f)">${ICONS.fullscreen}</button>
      </div>
    </div>
  `;
  // a câmera fica logo depois da tela da mesma pessoa
  if (isCamera && tileOf(peerId)) tileOf(peerId).after(tile);
  else wall.appendChild(tile);
  wirePlayerBar(tile);
  tile.querySelector(".tab-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    fillTab(tile.classList.contains("tab-full") ? null : tile);
  });
  tile.querySelector(".back-to-room").addEventListener("click", (e) => {
    e.stopPropagation();
    fillTab(null);
  });
  tile.querySelector(".stats-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleStats(tile, id, isSelf);
  });
  {
    const video = tile.querySelector("video");
    tile.querySelector(".pip-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePictureInPicture(video);
    });
    tile.querySelector(".fullscreen-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFullscreen(tile, video);
    });
    video.addEventListener("dblclick", () => toggleFullscreen(tile, video));
    if (!isSelf) wireScreenAudio(tile, id);
  }
  // o cartão inteiro serve de botão: entra na live fechada ou traz a da lateral para o foco
  tile.addEventListener("click", (e) => {
    if (e.target.closest("button, input")) return;
    if (tile.classList.contains("available")) openLive(id);
    else if (tile.classList.contains("aside")) focusLive(id);
  });
  tile.querySelector(".focus-btn").addEventListener("click", () => focusLive(id));
  if (!isSelf) {
    tile.querySelector(".leave-live").addEventListener("click", (e) => {
      e.stopPropagation();
      setWatching(id, false);
    });
    tile.querySelector(".tile-action").addEventListener("click", (e) => {
      e.stopPropagation();
      LIVE_STATES[tile.dataset.live]?.act?.(id);
    });
    // o primeiro quadro tira o aviso de "conectando"
    const video = tile.querySelector("video");
    ["loadeddata", "playing", "emptied"].forEach((name) => video.addEventListener(name, () => updateTileMedia(peerId)));
  }

  if (!isCamera) renderParticipant(id, name, isSelf);
  applyOutputDevice(tile);
  updateWall();
}

// --- barra do player (estilo YouTube) ---
const svg = (path) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="${path}"/></svg>`;
const ICONS = {
  camera: svg("M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z"),
  mic: svg("M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"),
  volume: svg("M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"),
  muted: svg("M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.45 2.45c.03-.2.05-.41.05-.65zM19 12c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12a9 9 0 0 0-7-8.77v2.06A7 7 0 0 1 19 12zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a9 9 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z"),
  pip: svg("M19 11h-8v6h8v-6zm4 8V5a2 2 0 0 0-2-2H3a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h18a2 2 0 0 0 2-2zm-2 .02H3V4.97h18v14.05z"),
  fullscreen: svg("M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"),
  tab: svg("M21 3H3a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V8h18v11z"),
  focus: svg("M3 5v14h18V5H3zm16 12H5V7h14v10zM7 9h7v5H7z"),
  tabExit: svg("M21 3H3a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18v14zM5 15h6v2H5v-2zm0-3h6v2H5v-2z"),
  leave: svg("M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5-5-5zM4 5h8V3H4a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"),
  stats: svg("M11 7h2v2h-2V7zm0 4h2v6h-2v-6zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16z"),
  fullscreenExit: svg("M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"),
};

// A barra aparece ao mexer o mouse sobre a tela e some após 2,5 s parado,
// como no YouTube. No toque, um toque mostra e esconde.
function wirePlayerBar(tile) {
  let timer = null;
  const show = () => {
    tile.classList.add("controls-on");
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!tile.querySelector(".player-bar:hover, .viewers:hover")) tile.classList.remove("controls-on");
    }, 2500);
  };
  tile.addEventListener("mousemove", show);
  tile.addEventListener("mouseleave", () => { clearTimeout(timer); tile.classList.remove("controls-on"); });
  tile.addEventListener("focusin", show);
  tile.addEventListener("touchstart", (e) => {
    if (e.target.closest(".player-bar, .viewers")) return show();
    if (tile.classList.contains("controls-on")) tile.classList.remove("controls-on");
    else show();
  }, { passive: true });
}

// Atalhos do YouTube para a tela com o mouse em cima: f = tela cheia, m = mudo.
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
  const tile = document.fullscreenElement || document.querySelector(".tab-full, .tile.is-live:hover");
  if (!tile) return;
  if (e.key === "f") tile.querySelector(".fullscreen-btn").click();
  if (e.key === "t" && !document.fullscreenElement) tile.querySelector(".tab-btn").click();
  if (e.key === "m") tile.querySelector(".mute-screen")?.click();
});

// --- estatísticas da transmissão (como o "Estatísticas para nerds" do YouTube) ---
const LIMIT_REASON = {
  none: "nenhum",
  cpu: "processador de quem transmite",
  bandwidth: "estimativa de banda até esta pessoa",
  other: "outro",
};
const statsTimers = new Map();
const lastBytes = new Map();

function toggleStats(tile, id, isSelf) {
  const box = tile.querySelector(".stats-box");
  if (statsTimers.has(tile)) {
    clearInterval(statsTimers.get(tile));
    statsTimers.delete(tile);
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.textContent = "Medindo…";
  const update = async () => {
    if (!tile.isConnected) {
      clearInterval(statsTimers.get(tile));
      statsTimers.delete(tile);
      return;
    }
    box.textContent = isSelf ? await senderStats(findLive(id).kind) : await receiverStats(id);
  };
  update();
  statsTimers.set(tile, setInterval(update, 1000));
}

// bitrate a partir da diferença de bytes desde a última leitura
function rate(key, bytes, timestamp) {
  const prev = lastBytes.get(key);
  lastBytes.set(key, { bytes, timestamp });
  if (!prev || timestamp <= prev.timestamp) return "…";
  return ((8 * (bytes - prev.bytes)) / (timestamp - prev.timestamp) / 1000).toFixed(1) + " Mbps";
}

async function connectionInfo(report) {
  const pair = [...report.values()].find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");
  if (!pair) return { route: "—", rtt: "—", estimate: "—" };
  const local = report.get(pair.localCandidateId);
  const remote = report.get(pair.remoteCandidateId);
  const relayed = local?.candidateType === "relay" || remote?.candidateType === "relay";
  return {
    estimate: pair.availableOutgoingBitrate ? (pair.availableOutgoingBitrate / 1e6).toFixed(1) + " Mbps" : "—",
    route: relayed ? "via servidor TURN" : "direta (P2P)",
    rtt: pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) + " ms" : "—",
  };
}

async function receiverStats(id) {
  const { state, kind } = findLive(id);
  if (!state) return "Sem conexão com esta pessoa.";
  const receiver = receiverOf(state, kind);
  if (!receiver) return "Aguardando vídeo…";
  const report = await state.pc.getStats();
  const v = [...(await receiver.getStats()).values()].find((s) => s.type === "inbound-rtp" && s.kind === "video" && s.bytesReceived > 0);
  if (!v) return "Aguardando vídeo…";
  const codec = report.get(v.codecId)?.mimeType?.replace("video/", "") || "—";
  const lossPct = v.packetsReceived ? ((100 * v.packetsLost) / (v.packetsReceived + v.packetsLost)).toFixed(1) : "0";
  const { route, rtt } = await connectionInfo(report);
  return [
    `Resolução   ${v.frameWidth || "—"}x${v.frameHeight || "—"}`,
    `Quadros     ${Math.round(v.framesPerSecond || 0)} fps`,
    `Recebendo   ${rate(id + ":in", v.bytesReceived, v.timestamp)}`,
    `Codec       ${codec}`,
    `Perda       ${lossPct}% dos pacotes`,
    `Travadas    ${v.freezeCount ?? 0}`,
    `Atraso      ${rtt}`,
    `Conexão     ${route}`,
  ].join("\n");
}

async function senderStats(kind) {
  if (!localStreamOf(kind)) return "Você não está transmitindo.";
  const lines = [];
  for (const [peerId, state] of peers) {
    const sender = state.lives[kind].senders.find((s) => senderKinds.get(s) === "video");
    if (!sender) continue;
    const report = await state.pc.getStats();
    const v = [...(await sender.getStats()).values()].find((s) => s.type === "outbound-rtp");
    if (!v) continue;
    const codec = report.get(v.codecId)?.mimeType?.replace("video/", "") || "—";
    const { route, estimate } = await connectionInfo(report);
    lines.push(
      `Para ${state.name}`,
      `  ${v.frameWidth || "—"}x${v.frameHeight || "—"} · ${Math.round(v.framesPerSecond || 0)} fps · ${rate(liveIdOf(peerId, kind) + ":out", v.bytesSent, v.timestamp)}`,
      `  ${codec}${v.powerEfficientEncoder ? " (placa de vídeo)" : ""} · ${route}`,
      `  Banda estimada: ${estimate}`,
      `  Limitado por: ${LIMIT_REASON[v.qualityLimitationReason] || v.qualityLimitationReason || "—"}`,
    );
  }
  if (lines.length) lines.push("(imagem parada usa poucos quadros: é normal)");
  return lines.length ? lines.join("\n") : "Ninguém está assistindo ainda.";
}

// --- picture-in-picture e tela cheia ---
const pipSupported = "pictureInPictureEnabled" in document && document.pictureInPictureEnabled;
if (!pipSupported) document.documentElement.classList.add("no-pip");

async function togglePictureInPicture(video) {
  try {
    if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch {
    toast("Não consegui abrir o picture-in-picture neste navegador.");
  }
}

async function toggleFullscreen(tile, video) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (tile.requestFullscreen) await tile.requestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); // iPhone
  } catch {
    toast("Não consegui abrir a tela cheia neste navegador.");
  }
}

// Ocupa a aba inteira com uma live, sem usar a tela cheia do monitor.
function fillTab(tile) {
  document.querySelectorAll(".tile").forEach((t) => {
    const on = t === tile;
    t.classList.toggle("tab-full", on);
    const btn = t.querySelector(".tab-btn");
    btn.innerHTML = on ? ICONS.tabExit : ICONS.tab;
    btn.title = on ? "Voltar para a sala (Esc)" : "Ocupar a aba inteira (t)";
  });
}

document.addEventListener("keydown", (e) => {
  // com a tela cheia aberta, o Esc é dela
  if (e.key !== "Escape" || document.fullscreenElement) return;
  fillTab(null);
  setSettingsOpen(false);
});

// O botão de tela cheia vira "Sair" enquanto ela está aberta.
document.addEventListener("fullscreenchange", () => {
  document.querySelectorAll(".fullscreen-btn").forEach((btn) => {
    const open = document.fullscreenElement === btn.closest(".tile");
    btn.innerHTML = open ? ICONS.fullscreenExit : ICONS.fullscreen;
    btn.title = open ? "Sair da tela cheia (f)" : "Tela cheia (f)";
  });
});

// Fecha a janela flutuante e a tela cheia quando a transmissão daquela tela acaba.
function closeViewersOf(tile) {
  if (!tile) return;
  if (statsTimers.has(tile)) toggleStats(tile);
  const video = tile.querySelector("video");
  if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
  if (document.fullscreenElement === tile) document.exitFullscreen().catch(() => {});
  if (tile.classList.contains("tab-full")) fillTab(null);
}

// --- coluna de participantes (controles separados das telas) ---
function renderParticipant(id, name, isSelf) {
  if (document.querySelector(`[data-person="${id}"]`)) return;

  const row = document.createElement("div");
  row.className = "person";
  row.dataset.person = id;
  row.innerHTML = `
    <div class="person-head">
      <div class="person-avatar">${initials(name)}</div>
      <div class="person-name">${escapeHtml(name)}${isSelf ? ' <span class="you">· você</span>' : ""}</div>
    </div>
    ${isSelf ? "" : `
    <button class="person-cam" hidden>${ICONS.camera}</button>
    <button class="person-live" hidden></button>
    <div class="ctl ctl-voice" hidden>
      <button class="mute-btn mute-voice" aria-label="Silenciar a voz de ${escapeHtml(name)}">${ICONS.volume}</button>
      <input class="vol vol-voice" type="range" min="0" max="100" value="100" aria-label="Volume da voz de ${escapeHtml(name)}" />
    </div>`}
  `;
  peopleList.appendChild(row);
  if (!isSelf) wireParticipant(row, id);
}

function tileMedia(id) {
  const tile = document.querySelector(`[data-tile="${id}"]`);
  return {
    video: tile ? tile.querySelector("video") : null,
    audio: tile ? tile.querySelector("audio.voice-sink") : null,
  };
}

function wireParticipant(row, id) {
  const muteVoice = row.querySelector(".mute-voice");
  const volVoice = row.querySelector(".vol-voice");

  const setVoiceIcon = (m) => { muteVoice.innerHTML = m ? ICONS.muted : ICONS.volume; muteVoice.classList.toggle("off", m); };

  muteVoice.addEventListener("click", () => {
    const { audio } = tileMedia(id);
    if (!audio) return;
    audio.muted = !audio.muted;
    if (!audio.muted && Number(volVoice.value) === 0) { volVoice.value = 100; audio.volume = 1; }
    setVoiceIcon(audio.muted);
  });
  volVoice.addEventListener("input", () => {
    const { audio } = tileMedia(id);
    if (!audio) return;
    const v = volVoice.value / 100;
    audio.volume = v;
    audio.muted = v === 0;
    setVoiceIcon(audio.muted);
  });

  const toggleLive = (liveId) => (findLive(liveId).live?.joined ? setWatching(liveId, false) : openLive(liveId));
  row.querySelector(".person-live").addEventListener("click", () => toggleLive(id));
  row.querySelector(".person-cam").addEventListener("click", () => toggleLive(liveIdOf(id, "camera")));
}

// Volume da transmissão, na barra em cima da própria tela.
function wireScreenAudio(container, id) {
  const mute = container.querySelector(".mute-screen");
  const vol = container.querySelector(".vol-screen");
  mute.addEventListener("click", (e) => {
    e.stopPropagation();
    const { video } = tileMedia(id);
    if (!video) return;
    // como no YouTube: tirar o mudo volta ao volume de antes (ou 100% se estava em zero)
    const muted = !video.muted;
    setScreenVolume(id, !muted && video.volume === 0 ? 1 : video.volume, muted);
  });
  vol.addEventListener("input", () => setScreenVolume(id, vol.value / 100, Number(vol.value) === 0));
  vol.addEventListener("click", (e) => e.stopPropagation());
  vol.addEventListener("dblclick", (e) => e.stopPropagation());
}

function setScreenVolume(id, volume, muted) {
  const { video } = tileMedia(id);
  if (!video) return;
  video.volume = volume;
  video.muted = muted;
  const tile = document.querySelector(`[data-tile="${id}"]`);
  const mute = tile.querySelector(".mute-screen");
  tile.querySelector(".vol-screen").value = muted ? 0 : Math.round(volume * 100);
  mute.innerHTML = muted ? ICONS.muted : ICONS.volume;
  mute.classList.toggle("off", muted);
}

function refreshParticipant(id, hasVoice) {
  const voice = document.querySelector(`[data-person="${id}"] .ctl-voice`);
  if (voice) voice.hidden = !hasVoice;
}

// Guarda um stream recebido e revê a exibição da tela dessa pessoa.
function registerInboundStream(peerId, stream) {
  const state = peers.get(peerId);
  if (!state) return;
  // ao voltar para uma live, o navegador cria outro stream com o mesmo id: vale o novo
  if (state.streams.get(stream.id) !== stream) {
    state.streams.set(stream.id, stream);
    stream.addEventListener("addtrack", () => updateTileMedia(peerId));
    stream.addEventListener("removetrack", () => updateTileMedia(peerId));
  }
  updateTileMedia(peerId);
}

// Alguns navegadores bloqueiam vídeo com som que começa sozinho. Nesse caso toca sem som
// e avisa como ligar. Se nem sem som ele deixa (iPhone economizando bateria), pede um toque.
function playScreen(video, id) {
  video.play().catch((err) => {
    if (err.name !== "NotAllowedError") return;
    setScreenVolume(id, video.volume, true);
    video.play().then(
      () => toast("Seu navegador bloqueou o som. Toque no alto-falante da live para ligar."),
      (again) => {
        const { peerId, live } = findLive(id);
        if (again.name !== "NotAllowedError" || !live) return;
        live.needsTap = true;
        updateTileMedia(peerId);
      });
  });
}

function playAfterTap(id) {
  const { video } = tileMedia(id);
  const { peerId, live } = findLive(id);
  if (!video || !live) return;
  live.needsTap = false;
  playScreen(video, id);
  updateTileMedia(peerId);
}

// O que a tela de cada pessoa mostra enquanto não há imagem.
const LIVE_STATES = {
  none: {},
  available: { action: "Assistir", act: (id) => openLive(id) },
  connecting: { text: "Conectando à live…" },
  tap: { text: "Seu navegador pediu um toque para começar", action: "Assistir", act: playAfterTap },
  failed: { action: "Tentar de novo", act: retryLive },
  playing: {},
};

function liveState(state, live, video, hasStream) {
  if (!live.on && !hasStream) return "none";
  if (!live.joined) return "available";
  if (live.needsTap) return "tap";
  if (live.unreachable) return "failed";
  const hasImage = hasStream && video.readyState >= 2 && state.pc.connectionState !== "failed";
  return hasImage ? "playing" : "connecting";
}

function failureText(state) {
  if (state.pc.connectionState === "connected") {
    return "A conexão abriu, mas a imagem não chegou. Peça para reiniciarem a live.";
  }
  const routes = [...state.localTypes].join(", ") || "nenhuma";
  return `Sua rede não deixou conectar à live. Tente outra rede. (rotas: ${routes})`;
}

// Separa o que chega de uma pessoa: tela e câmera (streams com vídeo) vão cada uma para o
// seu cartão, e a voz (stream só de áudio) toca no cartão da tela, que sempre existe.
function updateTileMedia(peerId) {
  const state = peers.get(peerId);
  const tile = tileOf(peerId);
  if (!state || !tile) return;

  // Não usa t.muted: depois de uma negociação simultânea, o Chrome pode deixar a
  // faixa marcada como muda mesmo recebendo som. Quem para de enviar sai do stream.
  const voiceStream = [...state.streams.values()].findLast((s) =>
    !s.getVideoTracks().some(isLiveTrack) && s.getAudioTracks().some(isLiveTrack));
  const audio = tile.querySelector("audio.voice-sink");
  if (audio && audio.srcObject !== (voiceStream || null)) audio.srcObject = voiceStream || null;
  tile.classList.toggle("has-voice", !!voiceStream);
  refreshParticipant(peerId, !!voiceStream);

  LIVE_KINDS.forEach((kind) => updateLiveTile(peerId, state, kind));
  updateWall();
}

function updateLiveTile(peerId, state, kind) {
  const id = liveIdOf(peerId, kind);
  const live = state.lives[kind];
  if (kind === "camera" && live.on) addTile(peerId, state.name, false, "camera");
  const tile = tileOf(id);
  if (!tile) return updateLiveButton(peerId, state.name, kind, "none");

  const video = tile.querySelector("video");
  // ao sair, some na hora, sem esperar a renegociação
  const stream = (live.joined && streamOf(state, kind)) || null;
  if (video.srcObject !== stream) {
    video.srcObject = stream;
    if (stream) playScreen(video, id);
  }
  applyOutputDevice(tile);
  if (!stream) closeViewersOf(tile);
  video.hidden = !stream;

  const status = liveState(state, live, video, !!stream);
  const info = LIVE_STATES[status];
  tile.dataset.live = status;
  tile.querySelector(".tile-empty").hidden = status === "playing";
  tile.querySelector(".empty-text").textContent =
    status === "available" ? (kind === "camera" ? `Câmera de ${state.name}` : `${state.name} está ao vivo`)
    : status === "failed" ? failureText(state)
    : info.text || "";
  const action = tile.querySelector(".tile-action");
  action.hidden = !info.action;
  action.textContent = info.action || "";
  tile.classList.toggle("available", status === "available");
  tile.classList.toggle("showing", status !== "none" && status !== "available");
  tile.classList.toggle("is-live", status === "playing");
  tile.classList.toggle("has-screen-audio", !!stream?.getAudioTracks().some(isLiveTrack));

  updateLiveButton(peerId, state.name, kind, status);
  if (kind === "camera" && status === "none") removeTile(id);
}

// Entrar e sair de cada live pela lista de pessoas.
function updateLiveButton(peerId, name, kind, status) {
  const btn = document.querySelector(`[data-person="${peerId}"] .${kind === "camera" ? "person-cam" : "person-live"}`);
  if (!btn) return;
  const available = status === "available";
  btn.hidden = status === "none";
  btn.classList.toggle("join", available);
  if (kind === "camera") {
    btn.title = `${available ? "Ver" : "Fechar"} a câmera de ${name}`;
    btn.setAttribute("aria-label", btn.title);
  } else {
    btn.textContent = available ? "Assistir" : "Sair da live";
  }
}

// Mostra no meu mural a tela ou a câmera que estou transmitindo.
function showSelfLive(kind) {
  if (!selfId) return; // sem conexão: aparece quando voltar para a sala
  const id = liveIdOf(selfId, kind);
  const stream = localStreamOf(kind);
  if (kind === "camera") {
    if (!stream) return removeTile(id);
    addTile(selfId, selfName, true, "camera");
  }
  const tile = tileOf(id);
  if (!tile) return;
  const video = tile.querySelector("video");
  video.srcObject = stream;
  video.hidden = !stream;
  tile.querySelector(".tile-empty").hidden = !!stream;
  if (!stream) closeViewersOf(tile);
  tile.classList.toggle("is-live", !!stream);
  tile.classList.toggle("showing", !!stream);
  updateWall();
}

function updateCount() {
  const n = peers.size + 1;
  peopleCount.textContent = String(n);
  $("people-toggle").title = n === 1 ? "Só você na sala" : `${n} pessoas na sala`;
}

// Só aparece quando há algo errado com a conexão.
function setStatus(text) {
  statusLine.textContent = text;
  statusLine.hidden = !text;
}

let toastTimer;
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3200);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}