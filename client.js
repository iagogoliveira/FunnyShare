"use strict";

const ICE = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

// --- estado ---
let ws = null;
let selfId = null;
let selfName = "";
let roomId = "";
let localStream = null;
let micStream = null;
let voiceOn = false;
const peers = new Map(); // peerId -> { pc, name, polite, makingOffer, ignoreOffer, screenSenders, micSender, inboundStream }

// --- elementos ---
const $ = (id) => document.getElementById(id);
const lobby = $("lobby");
const stage = $("stage");
const wall = $("wall");
const shareBtn = $("share-btn");
const shareLabel = $("share-label");
const statusLine = $("status");
const peopleCount = $("people-count");
const roomCodeEl = $("room-code");
const micBtn = $("mic-btn");
const chatEl = $("chat");
const chatMessages = $("chat-messages");
const chatToggle = $("chat-toggle");
const chatUnread = $("chat-unread");

let unread = 0;

// prefill room from URL (?room=xxxx)
const urlRoom = new URLSearchParams(location.search).get("room");
if (urlRoom) $("room-input").value = urlRoom;

$("dice-btn").addEventListener("click", () => {
  const words = ["azul", "vento", "lince", "brasa", "orbe", "faro", "eco", "nova", "grao", "iris"];
  const w = words[Math.floor(Math.random() * words.length)];
  $("room-input").value = `${w}-${Math.floor(100 + Math.random() * 900)}`;
});

$("join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  selfName = $("name-input").value.trim() || "Anônimo";
  roomId = $("room-input").value.trim().toLowerCase();
  if (!roomId) return;
  connect();
});

$("leave-btn").addEventListener("click", () => location.reload());

$("copy-btn").addEventListener("click", () => {
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(roomId)}`;
  navigator.clipboard.writeText(url).then(
    () => toast("Link de convite copiado."),
    () => toast("Não consegui copiar. Copie o código: " + roomId)
  );
});

shareBtn.addEventListener("click", () => {
  if (localStream) stopSharing();
  else startSharing();
});

// --- chat ---
$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const text = input.value.trim();
  if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "chat", text }));
  appendMessage(selfName, text, Date.now(), "mine");
  input.value = "";
  input.focus();
});

chatToggle.addEventListener("click", () => {
  const nowHidden = !chatEl.hidden;
  chatEl.hidden = nowHidden;
  if (!nowHidden) clearUnread();
});

$("chat-close").addEventListener("click", () => {
  chatEl.hidden = true;
});

// --- botão de áudio da própria transmissão ---
micBtn.addEventListener("click", () => {
  if (!localStream) return;
  const audio = localStream.getAudioTracks()[0];
  if (!audio) return;
  audio.enabled = !audio.enabled;
  updateMicButton();
});

// --- chat de voz ---
$("voice-btn").addEventListener("click", () => {
  if (voiceOn) stopVoice();
  else startVoice();
});
$("voice-mute").addEventListener("click", toggleVoiceMute);

// --- sinalização ---
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.addEventListener("open", () => {
    ws.send(JSON.stringify({ type: "join", room: roomId, name: selfName }));
  });

  ws.addEventListener("message", (ev) => handleSignal(JSON.parse(ev.data)));

  ws.addEventListener("close", () => {
    setStatus("Conexão encerrada. Recarregue para voltar.");
  });
}

function handleSignal(msg) {
  switch (msg.type) {
    case "joined":
      selfId = msg.selfId;
      enterStage();
      addTile(selfId, selfName, true);
      msg.peers.forEach((p) => {
        ensurePeer(p.id, p.name);
        addTile(p.id, p.name, false);
      });
      updateCount();
      break;

    case "peer-joined":
      ensurePeer(msg.peerId, msg.name);
      addTile(msg.peerId, msg.name, false);
      updateCount();
      toast(`${msg.name} entrou na sala.`);
      appendSystem(`${msg.name} entrou na sala`);
      break;

    case "peer-left": {
      const gone = peers.get(msg.peerId);
      if (gone) appendSystem(`${gone.name} saiu da sala`);
      removePeer(msg.peerId);
      updateCount();
      break;
    }

    case "chat":
      appendMessage(msg.name, msg.text, msg.ts, "theirs");
      if (chatEl.hidden) bumpUnread();
      break;

    case "offer":
    case "answer":
    case "ice-candidate":
      onNegotiation(msg);
      break;
  }
}

function signal(target, payload) {
  ws.send(JSON.stringify({ ...payload, target }));
}

// --- criação de conexões (perfect negotiation) ---
function ensurePeer(peerId, name) {
  if (peers.has(peerId)) return peers.get(peerId);

  const pc = new RTCPeerConnection(ICE);
  const state = {
    pc,
    name,
    polite: selfId > peerId, // determinístico e oposto em cada lado do par
    makingOffer: false,
    ignoreOffer: false,
    screenSenders: [],
    micSender: null,
    inboundStream: new MediaStream(),
  };
  peers.set(peerId, state);

  pc.onnegotiationneeded = async () => {
    try {
      state.makingOffer = true;
      await pc.setLocalDescription();
      signal(peerId, { type: "offer", description: pc.localDescription });
    } catch (err) {
      console.error("negotiation", err);
    } finally {
      state.makingOffer = false;
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) signal(peerId, { type: "ice-candidate", candidate });
  };

  // Acumula as faixas que chegam (tela e/ou voz) num stream único por pessoa.
  pc.ontrack = ({ track }) => {
    state.inboundStream.addTrack(track);
    const refresh = () => updateTileMedia(peerId);
    track.addEventListener("unmute", refresh);
    track.addEventListener("mute", refresh);
    track.addEventListener("ended", () => {
      try { state.inboundStream.removeTrack(track); } catch {}
      refresh();
    });
    refresh();
  };

  pc.onconnectionstatechange = () => {
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
      setTileLive(peerId, false);
    }
  };

  // se eu já estou transmitindo / no áudio, envia para o novo par
  addScreenTracksToPeer(state);
  addMicTrackToPeer(state);

  return state;
}

// --- envio de faixas (rastreadas por origem) ---
function addScreenTracksToPeer(state) {
  if (!localStream) return;
  localStream.getTracks().forEach((t) => {
    state.screenSenders.push(state.pc.addTrack(t, localStream));
  });
}

function removeScreenTracksFromPeer(state) {
  state.screenSenders.forEach((s) => {
    try { state.pc.removeTrack(s); } catch {}
  });
  state.screenSenders = [];
}

function addMicTrackToPeer(state) {
  if (!micStream) return;
  const t = micStream.getAudioTracks()[0];
  if (t) state.micSender = state.pc.addTrack(t, micStream);
}

function removeMicTrackFromPeer(state) {
  if (state.micSender) {
    try { state.pc.removeTrack(state.micSender); } catch {}
    state.micSender = null;
  }
}

async function onNegotiation(msg) {
  const state = ensurePeer(msg.from, msg.name || "Anônimo");
  const { pc } = state;

  try {
    if (msg.type === "offer" || msg.type === "answer") {
      const desc = msg.description;
      const offerCollision =
        desc.type === "offer" &&
        (state.makingOffer || pc.signalingState !== "stable");

      state.ignoreOffer = !state.polite && offerCollision;
      if (state.ignoreOffer) return;

      await pc.setRemoteDescription(desc);
      if (desc.type === "offer") {
        await pc.setLocalDescription();
        signal(msg.from, { type: "answer", description: pc.localDescription });
      }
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
    state.pc.close();
    peers.delete(peerId);
  }
  const tile = document.querySelector(`[data-tile="${peerId}"]`);
  if (tile) tile.remove();
}

// --- compartilhamento de tela ---
async function startSharing() {
  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true,
    });
  } catch {
    return; // usuário cancelou
  }

  // se o usuário parar pela barra do navegador
  localStream.getVideoTracks()[0].addEventListener("ended", stopSharing);

  // adiciona faixas de tela a todas as conexões -> dispara renegociação
  for (const state of peers.values()) addScreenTracksToPeer(state);

  attachStream(selfId, localStream, true);
  setTileLive(selfId, true);
  shareBtn.classList.add("sharing");
  shareLabel.textContent = "Parar de compartilhar";
  setStatus("Você está transmitindo sua tela ao vivo.");

  // mostra o botão de áudio da transmissão
  micBtn.hidden = false;
  updateMicButton();
}

function updateMicButton() {
  const audio = localStream && localStream.getAudioTracks()[0];
  if (!audio) {
    micBtn.classList.add("no-audio");
    micBtn.classList.remove("muted");
    $("mic-icon").textContent = "🔇";
    $("mic-label").textContent = "Sem áudio na captura";
    return;
  }
  micBtn.classList.remove("no-audio");
  if (audio.enabled) {
    micBtn.classList.remove("muted");
    $("mic-icon").textContent = "🔊";
    $("mic-label").textContent = "Áudio ligado";
  } else {
    micBtn.classList.add("muted");
    $("mic-icon").textContent = "🔇";
    $("mic-label").textContent = "Áudio mudo";
  }
}

// --- chat de voz (microfone) ---
async function startVoice() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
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
  toast("Você entrou no áudio da sala.");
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
  const voiceBtn = $("voice-btn");
  const muteBtn = $("voice-mute");
  if (!voiceOn) {
    voiceBtn.classList.remove("active");
    voiceBtn.textContent = "🎙️ Entrar no áudio";
    muteBtn.hidden = true;
    return;
  }
  voiceBtn.classList.add("active");
  voiceBtn.textContent = "🚪 Sair do áudio";
  muteBtn.hidden = false;
  const t = micStream && micStream.getAudioTracks()[0];
  const muted = t ? !t.enabled : false;
  muteBtn.classList.toggle("muted", muted);
  muteBtn.textContent = muted ? "🔇 Microfone mudo" : "🔊 Microfone ligado";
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
  if (!localStream) return;

  for (const state of peers.values()) removeScreenTracksFromPeer(state);

  localStream.getTracks().forEach((t) => t.stop());
  localStream = null;

  attachStream(selfId, null, true);
  setTileLive(selfId, false);
  shareBtn.classList.remove("sharing");
  shareLabel.textContent = "Compartilhar minha tela";
  setStatus("Você parou de transmitir.");

  micBtn.hidden = true;
  micBtn.classList.remove("muted", "no-audio");
}

// --- interface / mural ---
function enterStage() {
  lobby.hidden = true;
  stage.hidden = false;
  roomCodeEl.textContent = roomId;

  // estado inicial do chat
  chatMessages.innerHTML =
    '<p class="chat-empty">Ninguém escreveu ainda.<br>Diga um oi. 👋</p>';
  // no celular o chat começa recolhido para não cobrir a tela
  if (window.matchMedia("(max-width: 760px)").matches) chatEl.hidden = true;
}

// --- mensagens de chat ---
function clearChatEmpty() {
  const empty = chatMessages.querySelector(".chat-empty");
  if (empty) empty.remove();
}

function appendMessage(name, text, ts, kind) {
  clearChatEmpty();
  const div = document.createElement("div");
  div.className = "msg" + (kind === "mine" ? " mine" : "");
  div.innerHTML = `
    <div class="msg-meta">
      <span class="msg-name">${escapeHtml(name)}</span>
      <span class="msg-time">${formatTime(ts)}</span>
    </div>
    <div class="msg-text">${escapeHtml(text)}</div>
  `;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendSystem(text) {
  clearChatEmpty();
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

function addTile(id, name, isSelf) {
  if (document.querySelector(`[data-tile="${id}"]`)) return;

  const tile = document.createElement("div");
  tile.className = "tile";
  tile.dataset.tile = id;
  tile.innerHTML = `
    <div class="tile-empty">
      <div class="avatar">${initials(name)}</div>
      ${isSelf ? "Sua tela aparece aqui quando você compartilha" : "Aguardando transmissão"}
    </div>
    <video autoplay playsinline ${isSelf ? "muted" : ""} hidden></video>
    <div class="tile-label">
      <span>${escapeHtml(name)}</span>
      ${isSelf ? '<span class="you">· você</span>' : ""}
    </div>
    <div class="live-badge">● AO VIVO</div>
    <div class="voice-badge">🎙️ no áudio</div>
    ${isSelf ? "" : `
    <div class="tile-audio" hidden>
      <button class="vol-mute" title="Silenciar / ativar">🔊</button>
      <input class="vol-slider" type="range" min="0" max="100" value="100" title="Volume" />
    </div>`}
  `;
  wall.appendChild(tile);

  if (!isSelf) wireTileAudio(tile);
}

// controle de volume/mudo para a tela de outra pessoa (quem assiste)
function wireTileAudio(tile) {
  const video = tile.querySelector("video");
  const muteBtn = tile.querySelector(".vol-mute");
  const slider = tile.querySelector(".vol-slider");
  if (!video || !muteBtn || !slider) return;

  slider.addEventListener("input", () => {
    const v = slider.value / 100;
    video.volume = v;
    video.muted = v === 0;
    muteBtn.textContent = video.muted ? "🔇" : "🔊";
  });

  muteBtn.addEventListener("click", () => {
    video.muted = !video.muted;
    muteBtn.textContent = video.muted ? "🔇" : "🔊";
    if (!video.muted && Number(slider.value) === 0) {
      slider.value = 100;
      video.volume = 1;
    }
  });
}

// Atualiza uma tela de outra pessoa com base nas faixas que chegaram:
// mostra vídeo se houver tela; mantém o avatar + indicador de voz se for só áudio.
function updateTileMedia(peerId) {
  const state = peers.get(peerId);
  if (!state) return;
  const tile = document.querySelector(`[data-tile="${peerId}"]`);
  if (!tile) return;

  const video = tile.querySelector("video");
  const empty = tile.querySelector(".tile-empty");
  const ctrl = tile.querySelector(".tile-audio");

  if (video.srcObject !== state.inboundStream) {
    video.srcObject = state.inboundStream;
  }

  const live = (t) => t.readyState === "live" && !t.muted;
  const hasVideo = state.inboundStream.getVideoTracks().some(live);
  const hasAudio = state.inboundStream.getAudioTracks().some(live);

  empty.style.display = hasVideo ? "none" : "";
  // mantém o <video> renderizado se houver qualquer faixa viva (áudio precisa dele tocando);
  // quando é só voz, o quadro fica preto atrás do avatar e o som continua.
  video.hidden = !(hasVideo || hasAudio);
  setTileLive(peerId, hasVideo);
  if (ctrl) ctrl.hidden = !hasAudio;
  tile.classList.toggle("has-voice", hasAudio);
}

function attachStream(id, stream, isSelf) {
  const tile = document.querySelector(`[data-tile="${id}"]`);
  if (!tile) return;
  const video = tile.querySelector("video");
  const empty = tile.querySelector(".tile-empty");

  if (stream) {
    video.srcObject = stream;
    video.hidden = false;
    empty.style.display = "none";
  } else {
    video.srcObject = null;
    video.hidden = true;
    empty.style.display = "block";
  }
}

function setTileLive(id, live) {
  const tile = document.querySelector(`[data-tile="${id}"]`);
  if (!tile) return;
  tile.classList.toggle("is-live", live);

  // conta quantos estão ao vivo para a barra de status
  const liveCount = document.querySelectorAll(".tile.is-live").length;
  if (liveCount === 0 && !localStream) {
    setStatus("Conectado. Ninguém está transmitindo ainda.");
  } else if (!localStream) {
    setStatus(`${liveCount} pessoa(s) transmitindo agora.`);
  }
}

function updateCount() {
  const n = peers.size + 1;
  peopleCount.textContent = `${n} na sala`;
}

function setStatus(text) {
  statusLine.textContent = text;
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