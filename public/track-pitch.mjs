import SignalsmithStretch from './signalsmith-stretch.mjs';

SignalsmithStretch.moduleUrl = new URL('./signalsmith-stretch.mjs', import.meta.url).href;

function formatOffset(cents) {
  const semitones = Math.trunc(Math.abs(cents) / 100);
  const remainder = Math.abs(cents) % 100;
  const parts = [];
  if (semitones) parts.push(`${semitones} demi-ton${semitones > 1 ? 's' : ''}`);
  if (remainder || !semitones) parts.push(`${remainder} cent${remainder > 1 ? 's' : ''}`);
  return 'Transposition · ' + (cents > 0 ? '+' : cents < 0 ? '−' : '') + parts.join(' et ');
}

async function withTimeout(request) {
  let timer;
  try {
    return await Promise.race([
      request,
      new Promise((_, reject) => { timer = setTimeout(reject, 4000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function freshTrack() {
  return {semitones: 0, fine: 0, applied: 0, applying: false, graph: null};
}

export function setupTrackPitch(audio, feedback, settings, settingsFeedback) {
  let track = freshTrack();
  let context;
  let feedbackTimer;

  function show(message) {
    clearTimeout(feedbackTimer);
    feedback.textContent = '';
    settingsFeedback.textContent = '';
    if (!message) return;
    const target = settings.open ? settingsFeedback : feedback;
    target.textContent = message;
    feedbackTimer = setTimeout(() => { target.textContent = ''; }, 1600);
  }

  function release(session) {
    const graph = session.graph;
    if (!graph) return;
    session.graph = null;
    graph.source.disconnect();
    graph.gain.disconnect();
    graph.processor.disconnect();
    graph.processor.port.close();
    graph.stream.getTracks().forEach(mediaTrack => mediaTrack.stop());
    audio.muted = graph.wasMuted;
  }

  function resetPitch() {
    release(track);
    track = freshTrack();
    show('');
  }

  function reset() {
    audio.playbackRate = 1;
    resetPitch();
  }

  function unavailable() {
    resetPitch();
    show('Transposition indisponible pour cet audio.');
  }

  async function makeGraph(session) {
    const capture = audio.captureStream || audio.mozCaptureStream;
    if (!capture || !audio.hasAttribute('src') || !audio.currentSrc || new URL(audio.currentSrc).origin !== location.origin) {
      throw new Error('Audio capture unavailable');
    }
    if (!context) {
      context = new AudioContext();
      context.addEventListener('statechange', () => {
        if (track.graph && context.state !== 'running') unavailable();
      });
    }
    if (context.state !== 'running') await withTimeout(context.resume());
    if (track !== session || !(session.semitones * 100 + session.fine)) return;
    const pending = SignalsmithStretch(context);
    let processor;
    try { processor = await withTimeout(pending); }
    catch (error) {
      pending.then(node => node.port.close(), () => {});
      throw error;
    }
    if (track !== session || !(session.semitones * 100 + session.fine)) {
      processor.port.close();
      return;
    }

    // Capture lets the original media element resume native playback on track changes.
    let stream;
    try {
      stream = capture.call(audio);
      const capturedAudio = stream.getAudioTracks()[0];
      if (!capturedAudio || capturedAudio.muted) throw new Error('Audio track unavailable');
      const source = context.createMediaStreamSource(stream);
      const gain = context.createGain();
      source.connect(processor).connect(gain);
      session.graph = {stream, source, gain, processor, wasMuted: audio.muted, connected: false};
      processor.addEventListener('processorerror', () => {
        if (track === session) unavailable();
      });
    } catch (error) {
      stream?.getTracks().forEach(mediaTrack => mediaTrack.stop());
      processor.port.close();
      throw error;
    }
  }

  async function apply(session) {
    if (session.applying) return;
    session.applying = true;
    try {
      let cents = session.semitones * 100 + session.fine;
      if (!session.graph && cents) await makeGraph(session);
      while (track === session) {
        cents = session.semitones * 100 + session.fine;
        if (cents === session.applied) {
          if (!cents) release(session);
          break;
        }
        if (!cents) release(session);
        else {
          const {graph} = session;
          await withTimeout(graph.processor.schedule({active: true, semitones: cents / 100}));
          if (track !== session) break;
          if (cents !== session.semitones * 100 + session.fine) {
            if (graph.connected) session.applied = cents;
            continue;
          }
          if (!graph.connected) {
            if (context.state !== 'running') throw new Error('Audio context unavailable');
            graph.gain.gain.value = graph.wasMuted ? 0 : audio.volume;
            graph.gain.connect(context.destination);
            audio.muted = true;
            graph.connected = true;
          }
        }
        session.applied = cents;
        show(formatOffset(cents));
      }
    } catch {
      if (track === session) unavailable();
    } finally {
      session.applying = false;
    }
  }

  audio.addEventListener('volumechange', () => {
    const graph = track.graph;
    if (graph?.connected) graph.gain.gain.value = graph.wasMuted ? 0 : audio.volume;
  });

  return {
    reset,
    fineTune(cents) {
      track.fine = cents;
      apply(track);
    },
    transpose(semitones) {
      track.semitones += semitones;
      apply(track);
    },
    setSpeed(percent) {
      if (!audio.hasAttribute('src') || !audio.currentSrc) {
        show('Vitesse indisponible pour cet audio.');
        return;
      }
      const rate = percent / 100;
      if (audio.playbackRate === rate) return;
      audio.preservesPitch = true;
      audio.playbackRate = rate;
      show(`Vitesse · ${percent} % · ${formatOffset(track.applied)}`);
    },
  };
}
