const statusEl = document.getElementById("status");
const statusDot = document.getElementById("statusDot");
const statusPill = document.getElementById("statusPill");
const hintEl = document.getElementById("hint");
const connectBtn = document.getElementById("connectBtn");
const connectLabel = connectBtn.querySelector(".btn-label");
const muteBtn = document.getElementById("muteBtn");
const muteLabel = muteBtn.querySelector(".btn-label");
const clearBtn = document.getElementById("clearBtn");
const transcriptEl = document.getElementById("transcript");
const remoteAudio = document.getElementById("remoteAudio");
const orb = document.getElementById("orb");
const debugLog = document.getElementById("debugLog");

function log(...args) {
  const line =
    new Date().toISOString().slice(11, 19) +
    " " +
    args
      .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
      .join(" ");
  console.log(line);
  if (debugLog) {
    debugLog.textContent += line + "\n";
    debugLog.scrollTop = debugLog.scrollHeight;
  }
}

window.addEventListener("error", (e) => log("window error:", e.message));
window.addEventListener("unhandledrejection", (e) =>
  log("unhandled:", e.reason?.message || String(e.reason))
);

let pc = null;
let dc = null;
let micTrack = null;
let micStream = null;
let audioCtx = null;
let analyser = null;
let rafId = null;

const partials = new Map();

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusPill.className = "status-pill" + (cls ? " " + cls : "");
  statusDot.className = "dot";
}

function setHint(text) {
  hintEl.textContent = text;
}

function addMessage(role, text, id) {
  let entry = id ? partials.get(id) : null;
  if (!entry) {
    const el = document.createElement("div");
    el.className = "msg " + role;
    const who = role === "user" ? "You" : "Agent";
    el.innerHTML = `<span class="who">${who}</span><span class="body"></span>`;
    transcriptEl.appendChild(el);
    entry = { role, el, text: "" };
    if (id) partials.set(id, entry);
  }
  entry.text = text;
  entry.el.querySelector(".body").textContent = text || "…";
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
  return entry;
}

function finalize(id) {
  if (id) partials.delete(id);
}

async function startSession() {
  connectBtn.disabled = true;
  setStatus("Authorizing", "connecting");
  setHint("Requesting session token…");

  let session;
  try {
    const r = await fetch("/api/session");
    if (!r.ok) throw new Error(await r.text());
    session = await r.json();
  } catch (e) {
    setStatus("Token error", "error");
    setHint("Unable to authorize. Check server logs.");
    log("token err:", e.message);
    connectBtn.disabled = false;
    return;
  }
  if (!session.client_secret) {
    setStatus("No token", "error");
    setHint("Server did not return a client secret.");
    connectBtn.disabled = false;
    return;
  }

  setStatus("Microphone", "connecting");
  setHint("Requesting microphone access…");
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    micTrack = micStream.getAudioTracks()[0];
  } catch (e) {
    setStatus("Mic denied", "error");
    setHint("Microphone permission required.");
    connectBtn.disabled = false;
    return;
  }

  setStatus("Connecting", "connecting");
  setHint("Establishing realtime session…");
  pc = new RTCPeerConnection();

  pc.ontrack = (ev) => {
    log("ontrack:", ev.track.kind);
    remoteAudio.srcObject = ev.streams[0];
    remoteAudio.play().catch((e) => log("audio play err:", e.message));
    setupAnalyser(ev.streams[0]);
  };

  pc.addTrack(micTrack, micStream);

  dc = pc.createDataChannel("oai-events");
  dc.onopen = () => {
    log("dc open");
    setStatus("Connected", "live");
    setHint("Speak naturally. The agent will respond.");
    orb.classList.add("live");
    connectBtn.disabled = false;
    connectLabel.textContent = "End session";
    connectBtn.classList.add("live");
    muteBtn.disabled = false;
  };
  dc.onmessage = (e) => handleEvent(JSON.parse(e.data));
  dc.onclose = () => {
    log("dc close");
    teardown("Disconnected");
  };
  dc.onerror = (e) => log("dc error:", e.error?.message || String(e));

  pc.onconnectionstatechange = () => {
    log("pc state:", pc.connectionState);
    if (["failed", "disconnected", "closed"].includes(pc.connectionState)) {
      teardown(pc.connectionState === "failed" ? "Connection failed" : "Disconnected");
    }
  };
  pc.oniceconnectionstatechange = () =>
    log("ice state:", pc.iceConnectionState);
  pc.onicegatheringstatechange = () =>
    log("ice gather:", pc.iceGatheringState);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  log("offer set, posting SDP…");

  let sdpResp;
  try {
    sdpResp = await fetch(
      `https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(session.model)}`,
      {
        method: "POST",
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${session.client_secret}`,
          "Content-Type": "application/sdp",
        },
      }
    );
  } catch (e) {
    log("SDP fetch threw:", e.message);
    setStatus("Network error", "error");
    setHint("Could not reach realtime endpoint.");
    teardown(null);
    return;
  }

  log("SDP status:", sdpResp.status);
  const answerSdp = await sdpResp.text();
  if (!sdpResp.ok) {
    log("SDP body:", answerSdp.slice(0, 500));
    setStatus("SDP " + sdpResp.status, "error");
    setHint("Realtime handshake rejected.");
    teardown(null);
    return;
  }

  try {
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    log("remote SDP set OK");
  } catch (e) {
    log("setRemoteDescription failed:", e.message);
    setStatus("SDP error", "error");
    setHint("Failed to apply remote description.");
    teardown(null);
  }
}

function handleEvent(ev) {
  switch (ev.type) {
    case "session.created":
    case "session.updated":
      break;

    case "input_audio_buffer.speech_started":
      orb.classList.add("listening");
      setHint("Listening…");
      break;
    case "input_audio_buffer.speech_stopped":
      orb.classList.remove("listening");
      break;

    case "response.created":
      orb.classList.add("speaking");
      setHint("Agent is responding…");
      break;
    case "response.done":
      orb.classList.remove("speaking");
      orb.style.removeProperty("--scale");
      setHint("Speak naturally. The agent will respond.");
      if (ev.response?.output) {
        for (const item of ev.response.output) {
          if (item.id) finalize(item.id);
        }
      }
      break;

    case "response.audio_transcript.delta":
    case "response.output_audio_transcript.delta": {
      const id = ev.item_id || ev.response_id || "asst-current";
      const prev = partials.get(id)?.text || "";
      addMessage("assistant", prev + (ev.delta || ""), id);
      break;
    }
    case "response.audio_transcript.done":
    case "response.output_audio_transcript.done": {
      const id = ev.item_id || ev.response_id || "asst-current";
      if (ev.transcript) addMessage("assistant", ev.transcript, id);
      finalize(id);
      break;
    }

    case "conversation.item.input_audio_transcription.delta": {
      const id = ev.item_id || "user-current";
      const prev = partials.get(id)?.text || "";
      addMessage("user", prev + (ev.delta || ""), id);
      break;
    }
    case "conversation.item.input_audio_transcription.completed": {
      const id = ev.item_id || "user-current";
      if (ev.transcript) addMessage("user", ev.transcript, id);
      finalize(id);
      break;
    }

    case "error":
      log("realtime error:", JSON.stringify(ev.error || ev));
      setStatus("Agent error", "error");
      break;
  }
}

function setupAnalyser(stream) {
  try {
    audioCtx =
      audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const avg = sum / data.length / 255;
      const scale = 1 + Math.min(0.35, avg * 1.1);
      orb.style.setProperty("--scale", scale.toFixed(3));
      rafId = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(rafId);
    tick();
  } catch (e) {
    log("analyser unavailable:", e.message);
  }
}

function teardown(statusText) {
  if (rafId) cancelAnimationFrame(rafId);
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (pc) {
    try {
      pc.close();
    } catch {}
  }
  pc = null;
  dc = null;
  micTrack = null;
  micStream = null;
  orb.classList.remove("live", "speaking", "listening");
  orb.style.removeProperty("--scale");
  muteBtn.disabled = true;
  muteBtn.classList.remove("on");
  muteLabel.textContent = "Mute";
  connectBtn.disabled = false;
  connectLabel.textContent = "Connect";
  connectBtn.classList.remove("live");
  if (statusText) setStatus(statusText);
  else setStatus("Disconnected");
  setHint("Press Connect to begin.");
}

connectBtn.addEventListener("click", () => {
  if (pc) teardown("Disconnected");
  else startSession();
});

muteBtn.addEventListener("click", () => {
  if (!micTrack) return;
  micTrack.enabled = !micTrack.enabled;
  muteBtn.classList.toggle("on", !micTrack.enabled);
  muteLabel.textContent = micTrack.enabled ? "Mute" : "Unmute";
});

clearBtn.addEventListener("click", () => {
  transcriptEl.innerHTML = "";
  partials.clear();
});
