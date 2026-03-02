const el = (id) => document.getElementById(id);

const createCard = el("createCard");
const createBtn = el("createBtn");
const createJoinBtn = el("createJoinBtn");
const roomName = el("roomName");
const roomDesc = el("roomDesc");
const duration = el("duration");
const createOut = el("createOut");

const shareBox = el("shareBox");
const shareLink = el("shareLink");
const copyLinkBtn = el("copyLinkBtn");

const userName = el("userName");
const joinHostBtn = el("joinHostBtn");
const joinGuestBtn = el("joinGuestBtn");
const leaveBtn = el("leaveBtn");
const endNowBtn = el("endNowBtn");

const warningBanner = el("warningBanner");
const warningTime = el("warningTime");
const timeLeftEl = el("timeLeft");
const roleTag = el("roleTag");
const endedTag = el("endedTag");

const conference = el("conference");
const peersEl = el("peers");
const muteAud = el("muteAud");
const muteVid = el("muteVid");
const toastEl = el("toast");

const hostControls = el("hostControls");
const hostPeers = el("hostPeers");
const endRoomForAllBtn = el("endRoomForAllBtn");

const LOW_LATENCY_PRESET = true;
const GUEST_VIDEO_OFF_BY_DEFAULT = false;

let state = {
  roomId: null,
  hostCode: null,
  guestCode: null,
  endsAt: null,
  warningLastSeconds: 120,
  timer: null,
  ended: false,
};

let hmsStore = null;
let hmsActions = null;
const peerViews = new Map();
let hmsInitError = null;
let hmsReady = false;
let hmsInitPromise = null;
let toastTimer = null;

let selectIsLocalAudioEnabled;
let selectIsLocalVideoEnabled;
let selectPeers;
let selectRemotePeers;
let selectLocalPeer;
let selectIsConnectedToRoom;
let selectVideoTrackByID;
let selectVideoTrackByPeerID;
let HMSSimulcastLayer;

function toast(msg, ms = 2600) {
  toastEl.textContent = String(msg);
  toastEl.classList.remove("hide");
  if (toastTimer) clearTimeout(toastTimer);
  if (ms > 0) {
    toastTimer = setTimeout(() => {
      toastEl.classList.add("hide");
      toastTimer = null;
    }, ms);
  }
}

function toastError(msg) {
  toast(msg, 0);
}

function fmtMMSS(sec) {
  const s = Math.max(0, sec | 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

async function requestJSON(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error ? `${data.error} (HTTP ${res.status})` : `HTTP ${res.status}`;
    const details = data?.body ? JSON.stringify(data.body) : data?.message || "";
    throw new Error(details ? `${msg} - ${details}` : msg);
  }
  return data;
}

function setCreateOutput(obj) {
  createOut.textContent = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
}

function pickRoleCodes(roleCodes = {}) {
  const host = roleCodes.host || roleCodes.moderator || roleCodes.admin || null;
  const guest = roleCodes.guest || roleCodes.viewer || roleCodes.participant || null;

  const entries = Object.entries(roleCodes).filter(([, v]) => typeof v === "string" && v.trim());
  return {
    hostCode: host || entries[0]?.[1] || null,
    guestCode: guest || entries[1]?.[1] || entries[0]?.[1] || null,
  };
}

async function loadHmsSdk() {
  // 100ms docs CDN reference for plain JS uses Skypack.
  // Source: https://www.100ms.live/docs/javascript/v2/how-to-guides/install-the-sdk/integration
  const sources = [
    "/static/vendor/hms-video-store.mjs",
    "https://cdn.skypack.dev/@100mslive/hms-video-store",
    "https://esm.sh/@100mslive/hms-video-store",
    "https://cdn.jsdelivr.net/npm/@100mslive/hms-video-store/+esm",
    "https://unpkg.com/@100mslive/hms-video-store/dist/index.js?module",
  ];

  const errors = [];
  for (const src of sources) {
    try {
      return await import(src);
    } catch (e) {
      errors.push(`${src} => ${String(e)}`);
      console.error(`SDK load failed from ${src}`, e);
    }
  }

  throw new Error(
    "Impossible de charger le SDK 100ms. Verifie internet/CDN ou place un fichier local dans /static/vendor/hms-video-store.mjs.\n"
      + errors.join("\n")
  );
}

async function ensureHmsReady(timeoutMs = 12000) {
  if (hmsReady && hmsActions) return true;
  if (!hmsInitPromise) hmsInitPromise = initHms();

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Timeout initialisation SDK 100ms.")), timeoutMs);
  });

  try {
    await Promise.race([hmsInitPromise, timeoutPromise]);
  } catch (e) {
    const rootCause = hmsInitError ? ` Cause: ${hmsInitError}` : "";
    throw new Error(`${String(e)}${rootCause}`);
  }

  if (!hmsReady || !hmsActions) {
    const rootCause = hmsInitError ? ` Cause: ${hmsInitError}` : "";
    throw new Error(`SDK 100ms non pret.${rootCause}`);
  }
  return true;
}

function clearPeers() {
  peerViews.forEach((view) => {
    if (typeof view.unsubscribeTrack === "function") view.unsubscribeTrack();
    if (view.currentTrackId) hmsActions?.detachVideo(view.currentTrackId, view.videoEl);
  });
  peerViews.clear();
  peersEl.innerHTML = "";
}

function extractVideoTrackId(peer) {
  const vt = peer?.videoTrack;
  if (!vt) return null;
  if (typeof vt === "string") return vt;
  if (typeof vt === "object") return vt.id || vt.trackId || null;
  return null;
}

function attachTrackToView(view, track) {
  const nextTrackId = track?.id || null;
  if (view.currentTrackId && view.currentTrackId !== nextTrackId) {
    hmsActions.detachVideo(view.currentTrackId, view.videoEl);
    view.currentTrackId = null;
  }
  if (!track || !track.enabled) {
    view.tile.classList.toggle("degraded", false);
    return;
  }
  view.tile.classList.toggle("degraded", Boolean(track.isDegraded));
  hmsActions.attachVideo(track.id, view.videoEl);
  view.videoEl.play?.().catch(() => {});
  view.currentTrackId = track.id;

  // Prefer lower layer when available to reduce latency on weak connections.
  if (
    HMSSimulcastLayer &&
    typeof hmsActions?.setPreferredLayer === "function" &&
    track.layerDefinitions?.length &&
    view.preferredLayerTrackId !== track.id
  ) {
    const layer = HMSSimulcastLayer.LOW || HMSSimulcastLayer.MEDIUM;
    if (layer) {
      hmsActions.setPreferredLayer(track.id, layer).catch(() => {});
      view.preferredLayerTrackId = track.id;
    }
  }
}

function makePeerView(peer) {
  const tile = document.createElement("div");
  tile.className = "peer";
  tile.dataset.peerId = peer.id;

  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = peer.isLocal;
  video.playsInline = true;

  const name = document.createElement("div");
  name.className = "name";

  const left = document.createElement("span");
  left.textContent = peer.name || peer.id;

  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = peer.roleName || "role";

  name.appendChild(left);
  name.appendChild(badge);

  tile.appendChild(video);
  tile.appendChild(name);

  const view = {
    tile,
    videoEl: video,
    nameEl: left,
    roleEl: badge,
    currentTrackId: null,
    preferredLayerTrackId: null,
    unsubscribeTrack: null,
  };

  if (typeof selectVideoTrackByPeerID === "function") {
    const selector = selectVideoTrackByPeerID(peer.id);
    const current = hmsStore.getState(selector);
    attachTrackToView(view, current);
    view.unsubscribeTrack = hmsStore.subscribe((track) => attachTrackToView(view, track), selector);
  } else {
    const fallbackTrackId = extractVideoTrackId(peer);
    if (fallbackTrackId && typeof selectVideoTrackByID === "function") {
      const selector = selectVideoTrackByID(fallbackTrackId);
      const current = hmsStore.getState(selector);
      attachTrackToView(view, current);
      view.unsubscribeTrack = hmsStore.subscribe((track) => attachTrackToView(view, track), selector);
    }
  }

  return view;
}

function renderPeers() {
  const peers = hmsStore.getState(selectPeers) || [];
  const liveIds = new Set(peers.map((p) => p.id));

  peerViews.forEach((view, peerId) => {
    if (!liveIds.has(peerId)) {
      if (typeof view.unsubscribeTrack === "function") view.unsubscribeTrack();
      if (view.currentTrackId) hmsActions.detachVideo(view.currentTrackId, view.videoEl);
      view.tile.remove();
      peerViews.delete(peerId);
    }
  });

  peers.forEach((peer) => {
    const existing = peerViews.get(peer.id);
    if (existing) {
      existing.nameEl.textContent = peer.name || peer.id;
      existing.roleEl.textContent = peer.roleName || "role";
      return;
    }
    const view = makePeerView(peer);
    peerViews.set(peer.id, view);
    peersEl.appendChild(view.tile);
  });
}

function onConnection(isConnected) {
  if (isConnected) {
    conference.classList.remove("hide");
    leaveBtn.disabled = false;
    endNowBtn.disabled = !state.roomId;
  } else {
    conference.classList.add("hide");
    leaveBtn.disabled = true;
    clearPeers();
    hostControls.classList.add("hide");
    hostPeers.innerHTML = "";
  }
}

function isLocalHost() {
  const lp = hmsStore.getState(selectLocalPeer);
  const role = (lp?.roleName || "").toLowerCase();
  return role === "host" || role === "moderator" || role === "admin";
}

function renderHostPeers() {
  if (!isLocalHost()) {
    hostControls.classList.add("hide");
    hostPeers.innerHTML = "";
    return;
  }

  hostControls.classList.remove("hide");
  const remotes = hmsStore.getState(selectRemotePeers) || [];
  hostPeers.innerHTML = "";

  remotes.forEach((p) => {
    const row = document.createElement("div");
    row.className = "host-peer";

    const left = document.createElement("div");
    left.className = "left";

    const title = document.createElement("div");
    title.className = "title";
    title.textContent = p.name || p.id;

    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = `role: ${p.roleName || "?"} - peer_id: ${p.id}`;

    left.appendChild(title);
    left.appendChild(sub);

    const actions = document.createElement("div");
    actions.className = "actions";

    const mute = document.createElement("button");
    mute.textContent = "Mute audio";
    mute.onclick = async () => {
      try {
        if (!p.audioTrack) return toast("No audio track for this peer");
        await hmsActions.setRemoteTrackEnabled(p.audioTrack, false);
        toast("Remote mute sent");
      } catch (e) {
        toast(String(e));
      }
    };

    const unmute = document.createElement("button");
    unmute.textContent = "Unmute audio";
    unmute.onclick = async () => {
      try {
        if (!p.audioTrack) return toast("No audio track for this peer");
        await hmsActions.setRemoteTrackEnabled(p.audioTrack, true);
        toast("Remote unmute request sent");
      } catch (e) {
        toast(String(e));
      }
    };

    const kick = document.createElement("button");
    kick.className = "danger";
    kick.textContent = "Kick";
    kick.onclick = async () => {
      try {
        await hmsActions.removePeer(p.id, "Removed by host");
        toast("Peer removed");
      } catch (e) {
        toast(String(e));
      }
    };

    actions.appendChild(mute);
    actions.appendChild(unmute);
    actions.appendChild(kick);

    row.appendChild(left);
    row.appendChild(actions);
    hostPeers.appendChild(row);
  });
}

muteAud.onclick = async () => {
  if (!hmsStore) return;
  try {
    const enabled = !hmsStore.getState(selectIsLocalAudioEnabled);
    await hmsActions.setLocalAudioEnabled(enabled);
    muteAud.textContent = enabled ? "Mute" : "Unmute";
  } catch (e) {
    toast(String(e));
  }
};

muteVid.onclick = async () => {
  if (!hmsStore) return;
  try {
    const enabled = !hmsStore.getState(selectIsLocalVideoEnabled);
    await hmsActions.setLocalVideoEnabled(enabled);
    muteVid.textContent = enabled ? "Hide" : "Unhide";
  } catch (e) {
    toast(String(e));
  }
};

leaveBtn.onclick = async () => {
  if (!hmsActions) return;
  try {
    await hmsActions.leave();
    roleTag.classList.add("hide");
  } catch (e) {
    toast(String(e));
  }
};

endNowBtn.onclick = async () => {
  if (!state.roomId) return;
  try {
    await requestJSON("/api/end", {
      method: "POST",
      body: JSON.stringify({ room_id: state.roomId }),
    });
    state.ended = true;
    endedTag.classList.remove("hide");
    toast("Room disabled (server-side)");
  } catch (e) {
    toast(String(e));
  }
};

endRoomForAllBtn.onclick = async () => {
  if (!hmsActions) return;
  try {
    await hmsActions.endRoom(true, "Session ended by host");
    toast("End room requested");
  } catch (e) {
    toast(String(e));
  }
};

function stopTimer() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}

function startTimer() {
  stopTimer();
  state.ended = false;
  endedTag.classList.add("hide");
  warningBanner.classList.add("hide");

  state.timer = setInterval(async () => {
    if (!state.endsAt) return;
    const now = Math.floor(Date.now() / 1000);
    const remaining = state.endsAt - now;

    timeLeftEl.textContent = fmtMMSS(remaining);

    if (remaining <= state.warningLastSeconds && remaining > 0) {
      warningBanner.classList.remove("hide");
      warningTime.textContent = fmtMMSS(remaining);
    } else {
      warningBanner.classList.add("hide");
    }

    if (remaining <= 0 && !state.ended) {
      state.ended = true;
      endedTag.classList.remove("hide");
      warningBanner.classList.add("hide");

      try {
        await hmsActions.leave();
      } catch (_) {}

      if (state.roomId) {
        try {
          await requestJSON("/api/end", {
            method: "POST",
            body: JSON.stringify({ room_id: state.roomId }),
          });
        } catch (_) {}
      }

      stopTimer();
      joinHostBtn.disabled = true;
      joinGuestBtn.disabled = true;
      endNowBtn.disabled = true;
      toast("Session ended");
    }
  }, 500);
}

async function joinWithRoomCode(roomCode, roleLabel) {
  try {
    await ensureHmsReady();
  } catch (e) {
    const msg = `SDK 100ms non pret: ${String(e)}`;
    toastError(msg);
    setCreateOutput(msg);
    return;
  }
  if (!roomCode) return toast("Room code missing");

  const name =
    (userName.value || "").trim() ||
    (roleLabel === "host" ? "Host" : "Guest");

  const guestVideoMuted = LOW_LATENCY_PRESET && GUEST_VIDEO_OFF_BY_DEFAULT && roleLabel !== "host";
  const joinSettings = {
    isAudioMuted: false,
    isVideoMuted: guestVideoMuted,
  };

  try {
    const authToken = await hmsActions.getAuthTokenByRoomCode({ roomCode });
    await hmsActions.join({
      userName: name,
      authToken,
      settings: joinSettings,
      rememberDeviceSelection: true,
    });
    try {
      await hmsActions.setPlaybackForAllAudio?.(true);
    } catch (_) {}
    try {
      await hmsActions.setLocalVideoEnabled(!guestVideoMuted);
    } catch (_) {}
    roleTag.textContent = `role: ${roleLabel}`;
    roleTag.classList.remove("hide");
    toast(`Joined as ${roleLabel}`);
  } catch (e) {
    toast(String(e));
    setCreateOutput(`Join failed: ${String(e)}`);
  }
}

joinHostBtn.onclick = () => joinWithRoomCode(state.hostCode, "host");
joinGuestBtn.onclick = () => joinWithRoomCode(state.guestCode, "guest");

function updateShareLink() {
  if (!state.roomId || !state.guestCode) return;
  const url = new URL(window.location.href);
  url.searchParams.set("room_id", state.roomId);
  url.searchParams.set("guest_code", state.guestCode);
  shareLink.value = url.toString();
  shareBox.classList.remove("hide");
}

copyLinkBtn.onclick = async () => {
  try {
    await navigator.clipboard.writeText(shareLink.value);
    toast("Lien copie");
  } catch {
    toast("Copie impossible - copie manuellement");
  }
};

async function createSession({ autoJoinHost }) {
  setCreateOutput("Creating session...");

  try {
    const payload = {
      room_name: roomName.value.trim() || undefined,
      description: roomDesc.value.trim() || undefined,
      duration_minutes: Number(duration.value || "5"),
    };

    const data = await requestJSON("/api/create_session", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    state.roomId = data?.session?.room_id || null;
    state.endsAt = data?.session?.ends_at || null;
    state.warningLastSeconds = data?.session?.warning_last_seconds || 120;

    const { hostCode, guestCode } = pickRoleCodes(data?.role_codes || {});
    state.hostCode = hostCode;
    state.guestCode = guestCode;

    joinHostBtn.disabled = !state.hostCode;
    joinGuestBtn.disabled = !state.guestCode;
    endNowBtn.disabled = !state.roomId;

    updateShareLink();
    startTimer();
    setCreateOutput(data);

    if (!state.hostCode || !state.guestCode) {
      toast("Role codes incomplets: verifie les roles du template 100ms");
    }

    if (autoJoinHost && state.hostCode) await joinWithRoomCode(state.hostCode, "host");
  } catch (e) {
    const errMsg = String(e);
    setCreateOutput(errMsg);
    toast(errMsg);
    console.error("createSession failed", e);
  }
}

createBtn.onclick = () => createSession({ autoJoinHost: false });
createJoinBtn.onclick = () => createSession({ autoJoinHost: true });

async function initFromURL() {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get("room_id");
  const guestCode = params.get("guest_code");

  if (roomId && guestCode) {
    createCard.classList.add("hide");
    state.roomId = roomId;
    state.guestCode = guestCode;
    joinGuestBtn.disabled = false;
    joinHostBtn.disabled = true;
    toast("Mode invite: Guest par defaut");
  }
}

function bootstrap() {
  joinHostBtn.disabled = true;
  joinGuestBtn.disabled = true;
  leaveBtn.disabled = true;
  endNowBtn.disabled = true;
  createJoinBtn.disabled = true;
  setCreateOutput("Initialisation...");
}

async function initHms() {
  try {
    const sdk = await loadHmsSdk();
    const HMSReactiveStore = sdk.HMSReactiveStore;
    selectIsLocalAudioEnabled = sdk.selectIsLocalAudioEnabled;
    selectIsLocalVideoEnabled = sdk.selectIsLocalVideoEnabled;
    selectPeers = sdk.selectPeers;
    selectRemotePeers = sdk.selectRemotePeers;
    selectLocalPeer = sdk.selectLocalPeer;
    selectIsConnectedToRoom = sdk.selectIsConnectedToRoom;
    selectVideoTrackByID = sdk.selectVideoTrackByID;
    selectVideoTrackByPeerID = sdk.selectVideoTrackByPeerID;
    HMSSimulcastLayer = sdk.HMSSimulcastLayer;

    const hmsManager = new HMSReactiveStore();
    hmsManager.triggerOnSubscribe();
    hmsStore = hmsManager.getStore();
    hmsActions = hmsManager.getActions ? hmsManager.getActions() : hmsManager.getHMSActions();

    hmsStore.subscribe(renderPeers, selectPeers);
    hmsStore.subscribe(onConnection, selectIsConnectedToRoom);
    hmsStore.subscribe(renderHostPeers, selectRemotePeers);
    hmsStore.subscribe(renderHostPeers, selectLocalPeer);

    hmsReady = true;
    hmsInitError = null;
    createJoinBtn.disabled = false;
    setCreateOutput("Pret. Cree une room puis rejoins en Host ou Guest.");
  } catch (e) {
    hmsReady = false;
    hmsInitError = String(e);
    const msg = `Erreur SDK 100ms: ${String(e)}`;
    setCreateOutput(msg);
    toastError(msg);
    console.error(msg, e);
  }
}

bootstrap();
initFromURL();
hmsInitPromise = initHms();
