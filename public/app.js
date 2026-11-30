import {clock,mergeItems,keyLabels} from './lib.mjs';
import {groupByStandard, shuffle, shuffleStandards} from './listening.mjs';
import {setupLibrary} from './library-ui.mjs';
import {parseLoudness, volumeForTrack} from './loudness.mjs';
import {setupAccount} from './account.mjs';
import {offlineAudio} from './offline.mjs';
import {setupYouTubeImport, youtubeThumbnail} from './youtube-import.mjs';
import {embedYouTube} from './youtube-player.mjs';
import {setupMidi} from './midi.mjs';
import {setupTrackPitch} from './track-pitch.mjs';

const $ = id => document.getElementById(id);
const STORAGE = 'heads-standards-v1';
const audio = $('audio');
const trackPitch = setupTrackPitch(audio, $('pitch-status'), $('settings-dialog'), $('midi-track-feedback'));
const cover = $('player-cover');
let coverIds = [];
cover.addEventListener('load', () => {
  if (cover.currentSrc !== cover.src || !cover.naturalWidth) return;
  cover.hidden = false;
  if (positionReady) updateMediaSession();
});
cover.addEventListener('error', () => {
  cover.hidden = true;
  const next = coverIds.shift();
  if (next) cover.src = '/api/cover/' + next;
});
let coverSelection = '';
let mediaMetadataKey;
let items = loadLocal();
let sharedItems = [];

let currentId = null;
let isPlaying = false;
let duration = 0;
let currentTime = 0;
let returnTime = 0;
let operation = 0;
let syncTimer = null;
let syncBusy = false;
let syncQueued = false;
let advanceGuard = false;
let scope = [];
let radioGroups = new Map();
let storedAudioIds = new Set();
let offlineIds = new Set();
let playingStoredAudio = false;
let pending = [];
let historyIds = [];
let scopeLabel = '';
let positionReady = false;
let loudnessRecords = [];
let loudnessLoad;
let loudnessExpires = 0;

function applyTrackVolume(item) {
  if (item) audio.volume = playingYouTube ? 1 : volumeForTrack(item, loudnessRecords);
}

function loadSharedLoudness() {
  if (loudnessLoad && Date.now() < loudnessExpires) return loudnessLoad;
  loudnessExpires = Date.now() + 60000;
  loudnessLoad = (async () => {
    try {
      const response = await fetch('/api/loudness?playback=1', {cache: 'no-store'});
      if (!response.ok) throw new Error();
      const {state, data} = await response.json();
      if (state === 'available') {
        try { loudnessRecords = parseLoudness(data); }
        catch { loudnessRecords = []; }
      } else if (state !== 'unavailable') {
        loudnessRecords = [];
      }
    } catch { /* Keep the last loaded adjustments. */ }
    applyTrackVolume(current());
  })();
  return loudnessLoad;
}
const defaultMode = {type: 'all'};
const library = setupLibrary({
  items: () => mergeItems(items, sharedItems),
  publicItems: () => sharedItems,
  canListen, listen, shareLink, notify, onChange: () => {
    account.changed();
    updateLibraryPlayback();
  },
});
const account = setupAccount(library, updateLibraryPlayback);

function updateLibraryPlayback() {
  if (listeningMode.type === 'playlist') {
    const members = new Set(library.playlistTracks(listeningMode.id).map(track => track.id));
    scope = scope.filter(id => members.has(id));
    pending = pending.filter(id => members.has(id));
    historyIds = historyIds.filter(id => members.has(id));
  }
  if (currentId && !current()) {
    operation++;
    currentId = null;
    trackPitch.reset();
    positionReady = false;
    youtubePlayer?.close();
    youtubePlayer = undefined;
    playingYouTube = false;
    unloadAudio?.();
    audio.pause();
    $('youtube-fallback').hidden = true;
    notify('');
    setPlaying(false);
  }
  updatePlayerUi();
}
const localAudio = offlineAudio();
let objectUrl;
let skippedUnavailable = 0;
let unloadAudio;
let listeningMode = defaultMode;
let playerAboveViewport = false;
let displayedVersions = '';
let youtubePlayer;
let playingYouTube = false;

function scopeCount() { return listeningMode.type === 'all' ? radioGroups.size : scope.length; }

function canGoNext() {
  return scopeCount() > 1 || (listeningMode.type === 'playlist' && scope.length === 1 && scope[0] !== currentId);
}

function hasDirectAudio(track) {
  return offlineIds.has(track.id) || storedAudioIds.has(track.videoId) || Boolean(track.audioUrl);
}

function canListen(track) {
  return navigator.onLine ? hasDirectAudio(track) || Boolean(track.youtubeImportId) : offlineIds.has(track.id);
}

function shuffledQueue(previous = null) {
  if (listeningMode.type !== 'all') return shuffle(scope, previous?.id);
  return shuffleStandards(radioGroups, previous?.standardId || previous?.id, hasDirectAudio);
}

function listen(versions, label, mode, gesture = true, autoplay = true, firstId) {
  const tracks = !navigator.onLine || mode.type === 'offline'
    ? versions.filter(track => offlineIds.has(track.id)) : versions;
  if (!tracks.length) {
    if (gesture) notify('Aucun enregistrement disponible dans ce mode.');
    return false;
  }
  skippedUnavailable = 0;
  listeningMode = mode;
  if (gesture) account.mode(mode);
  scope = [...new Set(tracks.map(version => version.id))];
  if (mode.type === 'all') {
    const indexed = storedAudioIds.size ? tracks.filter(hasDirectAudio) : [];
    radioGroups = groupByStandard(indexed.length ? indexed : tracks);
  }
  scopeLabel = label;
  historyIds = [];
  if (autoplay) {
    const fromRadioButton = document.activeElement === $('listen-all');
    pending = shuffledQueue();
    if (firstId && pending.includes(firstId)) pending = [firstId, ...pending.filter(id => id !== firstId)];
    playItem(pending.shift());
    if (fromRadioButton) $('play').focus({preventScroll: true});
  } else {
    if (currentId !== scope[0]) trackPitch.reset();
    currentId = scope[0];
    pending = shuffle(scope.slice(1));
    updatePlayerUi();
    notify('Appuie sur Lecture pour lancer l’enregistrement.');
  }
  return true;
}

async function refreshOffline() {
  try { offlineIds = new Set(await localAudio.keys()); }
  catch { offlineIds = new Set(); }
  render();
}

function loadLocal() {
  try {
    const entries = JSON.parse(localStorage.getItem(STORAGE));
    if (Array.isArray(entries)) return entries.map(({start, end, startMarked, ...item}) => item);
  } catch { /* Start with an empty local collection. */ }
  return [];
}
function current() {return library.lookup(currentId);}
function availableVersions(item) {
  if (!item) return [];
  return library.versionsOf(item.standardId).filter(listeningMode.type === 'offline'
    ? version => offlineIds.has(version.id) : canListen);
}
async function loadStoredAudio() {
  try {
    if (!navigator.onLine) return;
    const response = await fetch('/api/audio', {cache: 'no-store', signal: AbortSignal.timeout(4000)});
    const {ids} = await response.json();
    if (response.ok && Array.isArray(ids)) {
      const nextIds = new Set(ids);
      if (nextIds.size !== storedAudioIds.size || ids.some(id => !storedAudioIds.has(id))) {
        storedAudioIds = nextIds;
        render();
      }
    }
  } catch { /* Existing playback sources stay available. */ }
}
function render() {library.refresh();updatePlayerUi();}
function notify(message) {$('player-status').textContent=message;}

let shareFeedbackTimer;
async function shareLink(type, id, title) {
  const url = new URL('/', location.origin);
  url.searchParams.set(type, id);
  if (navigator.share) {
    try {
      await navigator.share({title, url: url.href});
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const feedback = $('share-status');
  clearTimeout(shareFeedbackTimer);
  feedback.textContent = '';
  try {
    await navigator.clipboard.writeText(url.href);
    feedback.textContent = 'Lien d’écoute copié.';
    shareFeedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 3000);
  } catch {
    const field = $('share-url');
    field.value = url.href;
    const dialog = $('share-dialog');
    if (!dialog.open) dialog.showModal();
    field.select();
  }
}

function openListeningLink(type, id) {
  const versions = library.sharedVersions(type, id);
  const mode = {type: type === 'version' ? 'recording' : 'standard', id};
  return listen(versions, '', mode, false, false);
}

function updateCover(item) {
  if (item?.importVideoId) {
    const thumbnail = youtubeThumbnail(item.importVideoId);
    if (coverSelection !== thumbnail) {
      coverSelection = thumbnail;
      coverIds = [item.importVideoId];
      cover.hidden = true;
      cover.src = thumbnail;
    }
    return;
  }
  if (item?.coverUrl && /^\/api\/cover\/local-[0-9a-f]{32}$/.test(item.coverUrl)) {
    if (coverSelection !== item.coverUrl) {
      coverSelection = item.coverUrl;
      coverIds = [];
      cover.hidden = true;
      cover.src = item.coverUrl;
    }
    return;
  }
  const ids = [...new Set([item?.videoId, item?.previousYoutube, item?.duplicateYoutube])]
    .filter(id => /^[A-Za-z0-9_-]{11}$/.test(id || ''));
  const selection = ids.join(',');
  if (selection === coverSelection) return;
  coverSelection = selection;
  cover.hidden = true;
  const [first, ...fallbacks] = ids;
  coverIds = fallbacks;
  if (first) cover.src = '/api/cover/' + first;
  else cover.removeAttribute('src');
}

function safeInt(value) {return Number.isFinite(value)&&value>=0?value:0;}

function selectVersion(id) {
  if (id === currentId) return;
  if (listeningMode.type === 'recording') {
    library.resume({type: 'recording', id});
    return;
  }
  skippedUnavailable = 0;
  if (listeningMode.type !== 'all') historyIds.push(currentId);
  pending = pending.filter(trackId => trackId !== id);
  playItem(id, {advanceOnError: false});
}

function updateVersionOptions(item) {
  const disclosure = $('player-versions');
  const options = $('version-options');
  const versions = availableVersions(item);
  disclosure.hidden = versions.length < 2;
  const key = JSON.stringify(versions.map(({id, artist, year}) => [id, artist, year]));
  if (key !== displayedVersions) {
    displayedVersions = key;
    disclosure.open = false;
    options.replaceChildren(...versions.map(version => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'standard-choice';
      button.dataset.versionId = version.id;
      button.textContent = [version.artist || 'Artiste inconnu', version.year].filter(Boolean).join(' · ');
      button.addEventListener('click', () => selectVersion(version.id));
      const status = document.createElement('span');
      status.textContent = 'Version en cours';
      status.className = 'current-version-label';
      button.append(status);
      row.append(button);
      return row;
    }));
  }
  for (const button of options.querySelectorAll('button')) {
    const active = button.dataset.versionId === item?.id;
    button.setAttribute('aria-current', String(active));
    button.lastElementChild.hidden = !active;
  }
}

function updateMiniPlayer(item) {
  $('mini-player').hidden = !item || !playerAboveViewport;
  $('mini-title').textContent = item?.title || '';
  $('mini-artist').textContent = item?.artist || '';
  $('mini-play').textContent = $('play').textContent;
  $('mini-play').setAttribute('aria-label', $('play').getAttribute('aria-label'));
  $('mini-next').disabled = $('next').disabled;
  $('mini-next').setAttribute('aria-label', $('next-label').textContent);
}

function updatePlayerUi(){
  const item = current();
  const radio = listeningMode.type === 'all';
  updateCover(item);
  updateVersionOptions(item);
  library.markPlayingStandard(item?.standardId);
  $('radio-intro').hidden = Boolean(item);
  $('now-playing').hidden = !item;
  $('listen-all').hidden = Boolean(item) && radio;
  $('radio-start-label').textContent = item ? 'Écouter des standards au hasard' : 'Lancer l’écoute';
  $('listening-mode').textContent = scopeLabel || 'En écoute';
  const favorite = $('favorite-track');
  const isFavorite = !!item && library.isFavorite(item.id);
  favorite.disabled = !item;
  favorite.setAttribute('aria-pressed', String(isFavorite));
  favorite.firstElementChild.textContent = isFavorite ? '★' : '☆';
  $('share-version').disabled = !item || !library.publicRecording(item.id);
  if ($('current-title').textContent !== (item?.title || '')) $('current-title').textContent = item?.title || '';
  $('current-artist').textContent = [item?.artist, item?.year].filter(Boolean).join(' · ');
  $('current-sub').textContent = [item?.album, ...keyLabels({usualKey:item?.usualKey, versionKey:item?.key || item?.versionKey})].filter(Boolean).join(' · ');
  $('current-personnel').replaceChildren(...(item?.musicians || []).map(({name,instrument}) => {
    const musician = document.createElement('li');
    musician.textContent = name + ' — ' + instrument;
    return musician;
  }));
  $('personnel-details').hidden = !item?.musicians?.length;
  $('play').textContent = isPlaying ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', isPlaying ? 'Mettre en pause' : 'Lire');
  $('engine-indicator').textContent = playingYouTube ? 'YouTube' : playingStoredAudio ? 'MP3' : objectUrl ? 'Hors ligne' : '';
  library.setPlaylistTrack(item);
  const max = Math.max(1, duration || 120);
  $('seek').max = String(max);
  $('seek').value = String(Math.min(max, safeInt(currentTime)));
  $('listen-favorites').setAttribute('aria-pressed', String(listeningMode.type === 'favorites'));
  library.setActivePlaylist(listeningMode.type === 'playlist' ? listeningMode.id : undefined);
  $('seek').disabled = !positionReady;
  $('back-five').disabled = $('forward-five').disabled = !positionReady;
  $('time-current').textContent = clock(currentTime);
  $('time-end').textContent = clock(duration || 0);
  $('prev').disabled = !historyIds.length;
  $('next').disabled = !item || !canGoNext();
  $('next-label').textContent = radio ? 'Standard suivant' : 'Enregistrement suivant';
  $('prev').setAttribute('aria-label', radio ? 'Standard précédent' : 'Enregistrement précédent');
  $('play').disabled = !item && !library.all().length;
  updateMiniPlayer(item);
}
function playbackTime() { return youtubePlayer ? youtubePlayer.time() : audio.currentTime; }

function pausePlayback() {
  if (youtubePlayer) youtubePlayer.pause();
  else audio.pause();
  setPlaying(false);
}

function pause() {
  if (positionReady && isPlaying) returnTime = playbackTime();
  pausePlayback();
}

function returnToLastPosition(resume) {
  if (!positionReady) return;
  if (!resume) pausePlayback();
  seekTo(returnTime, {remember: false});
  if (resume && !isPlaying) resumePlayback();
}

function setPlaying(playing) {
  isPlaying = playing;
  updatePlayerUi();
  updateMediaSession({refreshMetadata: playing});
}
function next({automatic = false} = {}) {
  if (!canGoNext()) return;
  if (!pending.length) pending = shuffledQueue(current());
  const id = pending.shift();
  if (currentId && currentId !== id) historyIds.push(currentId);
  playItem(id, {automatic});
}
function prev() {
  const id = historyIds.pop();
  if (!id) return;
  if (currentId) pending.unshift(currentId);
  playItem(id);
}
function autoAdvance(){
  if (advanceGuard || !positionReady) return;
  advanceGuard = true;
  if (!canGoNext()) {
    pausePlayback();
    trackPitch.reset();
    seekTo(0, {remember: false});
  } else next({automatic: true});
}

function skipUnavailable(limit) {
  if (scopeCount() < 2 || skippedUnavailable >= Math.min(limit, scopeCount() - 1)) return false;
  skippedUnavailable++;
  next({automatic: true});
  return true;
}

async function playItem(id, {skipStored = false, advanceOnError = true, automatic = false} = {}) {
  const item = library.lookup(id);
  if (!item) return;
  const seq = ++operation;
  youtubePlayer?.close();
  youtubePlayer = undefined;
  playingYouTube = false;
  unloadAudio?.();
  audio.pause();
  trackPitch.reset();
  audio.removeAttribute('src');
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
  currentId = item.id;
  currentTime = 0;
  returnTime = 0;
  duration = 0;
  isPlaying = false;
  positionReady = false;
  advanceGuard = false;
  const storedUrl = !skipStored && storedAudioIds.has(item.videoId) ? '/api/audio/' + item.videoId : null;
  playingStoredAudio = Boolean(storedUrl);
  $('youtube-fallback').hidden = true;
  notify('Chargement de l’audio…');
  updatePlayerUi();
  updateMediaSession({loading: true});

  let storedAudioStatus = skipStored ? 'readFailed' : undefined;
  try {
    let url;
    if (offlineIds.has(item.id)) {
      const file = await localAudio.get(item.id);
      if (seq !== operation) return;
      if (file) url = objectUrl = URL.createObjectURL(file);
    }
    if (!url && !navigator.onLine) throw new Error('Hors ligne');
    if (!url) url = storedUrl || item.audioUrl;
    const videoId = item.importVideoId || item.videoId;
    if (!url && videoId) {
      const response = await fetch('/api/stream/' + videoId + (skipStored ? '?external=1' : ''), {
        signal: AbortSignal.timeout(4500),
      });
      if (!response.ok) throw new Error('Flux audio indisponible');
      const stream = await response.json();
      if (seq !== operation) return;
      storedAudioStatus = stream.storedAudio || storedAudioStatus;
      if (stream.available !== false) {
        url = stream.url;
        playingYouTube = stream.storedAudio !== 'available';
        if (stream.storedAudio === 'available') {
          playingStoredAudio = true;
          if (!storedAudioIds.has(videoId)) {
            storedAudioIds.add(videoId);
            library.refresh();
          }
        }
      }
    }
    if (!url) throw new Error('Audio indisponible');
    if (seq !== operation) return;
    playingStoredAudio = !objectUrl && playingStoredAudio;
    applyTrackVolume(item);
    await startAudio(url);
    if (seq !== operation) return;
    duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    positionReady = true;
    skippedUnavailable = 0;
    setPlaying(!audio.paused);
    notify('');
  } catch (error) {
    if (seq !== operation) return;
    if (error.name === 'AbortError' && audio.hasAttribute('src')) {
      notify('');
      return;
    }
    if (error.name === 'NotAllowedError') {
      positionReady = audio.readyState > 0;
      duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      notify('Appuie sur Lecture pour lancer l’audio.');
      setPlaying(false);
      return;
    }
    if (playingStoredAudio && navigator.onLine) return playItem(item.id, {skipStored: true, advanceOnError, automatic});
    if (navigator.onLine && item.youtubeImportId) {
      if (automatic && document.hidden && skipUnavailable(Infinity)) return;
      positionReady = false;
      playingYouTube = true;
      showYouTubeLink(item);
      notify('Chargement du lecteur YouTube…');
      youtubePlayer = embedYouTube($('youtube-player'), item.importVideoId, {
        ready() { positionReady = true; updatePlayerUi(); updateMediaSession(); },
        playing() { skippedUnavailable = 0; setPlaying(true); notify(''); },
        paused({background = false} = {}) {
          if (isPlaying && !background) returnTime = playbackTime();
          setPlaying(false);
        },
        ended: autoAdvance,
        prompt({manual}) {
          if (automatic && !manual && skipUnavailable(Infinity)) return;
          notify('Appuie sur Lecture pour lancer la vidéo YouTube.');
        },
        error() {
          if (automatic && skipUnavailable(Infinity)) return;
          youtubePlayer?.close();
          youtubePlayer = undefined;
          positionReady = false;
          setPlaying(false);
          notify('Cette vidéo ne peut pas être lue ici. Ouvre-la sur YouTube ou passe à la suivante.');
        },
      });
      updatePlayerUi();
      return;
    }
    if (advanceOnError && skipUnavailable(3)) return;
    showAudioFallback(item, storedAudioStatus);
  }
}

function startAudio(url) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      if (unloadAudio === failed) unloadAudio = undefined;
      audio.removeEventListener('loadedmetadata', clearLoadTimeout);
      audio.removeEventListener('error', failed);
      clearLoadTimeout();
    };
    const clearLoadTimeout = () => clearTimeout(timer);
    const started = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('Audio indisponible')); };
    const timer = setTimeout(() => {
      audio.pause();
      failed();
    }, 13000);
    unloadAudio = failed;
    audio.addEventListener('loadedmetadata', clearLoadTimeout);
    audio.addEventListener('error', failed);
    audio.src = url;
    // Request playback now so a hidden page does not need another event to start it.
    audio.play().then(started, error => { cleanup(); reject(error); });
  });
}

function showAudioFallback(item, storedAudioStatus) {
  positionReady = false;
  playingStoredAudio = false;
  playingYouTube = false;
  setPlaying(false);
  const messages = {
    notUploaded: 'Aucun MP3 correspondant dans le stockage pour cette version.',
    storageUnavailable: 'Le stockage des MP3 est momentanément indisponible.',
    readFailed: 'Le MP3 a été trouvé, mais sa lecture a échoué.',
  };
  notify(messages[storedAudioStatus] || 'Audio indisponible pour cette version.');
  if (!navigator.onLine) notify('Cette version est indisponible hors connexion.');
  else showYouTubeLink(item);
}

function showYouTubeLink(item) {
  const videoId = item?.importVideoId || item?.videoId;
  if (!videoId) return;
  const link = $('youtube-fallback');
  link.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId);
  link.hidden = false;
}

function togglePlay() {
  if (!current()) { library.resume(defaultMode); return; }
  if (isPlaying) { pause(); return; }
  resumePlayback();
}

function resumePlayback() {
  advanceGuard = false;
  if (youtubePlayer) { youtubePlayer.play(true); return; }
  if (positionReady) {
    const seq = operation;
    audio.play().then(() => {
      if (seq === operation && !audio.paused) { setPlaying(true); notify(''); }
    }).catch(error => {
      if (seq !== operation || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') notify('Appuie sur Lecture pour lancer l’audio.');
      else playItem(currentId);
    });
  } else playItem(currentId);
}

function seekTo(value, {remember = true} = {}) {
  const time = Number(value);
  if (!positionReady || !Number.isFinite(time)) return;
  const seconds = Math.max(0, Math.min(duration || Infinity, time));
  if (youtubePlayer) youtubePlayer.seek(seconds);
  else if (audio.readyState) audio.currentTime = seconds;
  currentTime = seconds;
  if (remember) returnTime = seconds;
  updatePlayerUi();
  updateMediaPosition(seconds);
}

function updateMediaPosition(position = playbackTime()) {
  const session = navigator.mediaSession;
  if (!session?.setPositionState) return;
  const length = youtubePlayer ? youtubePlayer.duration() : audio.duration;
  if (!positionReady || !Number.isFinite(length) || length <= 0 || !Number.isFinite(position)) {
    session.setPositionState();
    return;
  }
  session.setPositionState({
    duration: length,
    position: Math.max(0, Math.min(length, position)),
    playbackRate: youtubePlayer ? 1 : audio.playbackRate,
  });
}

function updateMediaSession({loading = false, refreshMetadata = false} = {}) {
  const session = navigator.mediaSession;
  if (!session) return;
  const item = positionReady || loading ? current() : null;
  if (item && typeof MediaMetadata === 'function') {
    const artwork = cover.hidden
      ? {src: new URL('/icon.png', location.href).href, sizes: '512x512', type: 'image/png'}
      : {src: cover.currentSrc, sizes: `${cover.naturalWidth}x${cover.naturalHeight}`};
    const key = JSON.stringify([item.id, item.title, item.artist, artwork]);
    if (refreshMetadata || key !== mediaMetadataKey) {
      session.metadata = new MediaMetadata({title: item.title, artist: item.artist || 'Jazz Legacy', artwork: [artwork]});
      mediaMetadataKey = key;
    }
  } else if (mediaMetadataKey !== undefined) {
    session.metadata = null;
    mediaMetadataKey = undefined;
  }
  session.playbackState = !item || loading ? 'none' : isPlaying ? 'playing' : 'paused';
  updateMediaPosition();
}

if (navigator.mediaSession) {
  const actions = {
    play: () => {
      if (!current()) library.resume(defaultMode);
      else if (youtubePlayer ? !isPlaying : audio.paused) resumePlayback();
    },
    pause,
    nexttrack: skipToNext,
    previoustrack: prev,
    seekto: event => seekTo(event.seekTime),
    seekbackward: event => jumpBy(-(event.seekOffset ?? 10)),
    seekforward: event => jumpBy(event.seekOffset ?? 10),
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
  }
}
audio.addEventListener('ended',autoAdvance);
audio.addEventListener('pause', () => { if (!youtubePlayer && audio.paused && isPlaying) setPlaying(false); });
audio.addEventListener('error',()=>{if (positionReady) playItem(currentId, {skipStored: true});});
for (const event of ['durationchange', 'seeked', 'ratechange']) {
  audio.addEventListener(event, () => { if (positionReady && !youtubePlayer) updateMediaPosition(); });
}
setInterval(()=>{
  if (positionReady && youtubePlayer) { currentTime = youtubePlayer.time(); duration = youtubePlayer.duration(); }
  else if(positionReady && audio.readyState>0){currentTime=audio.currentTime;duration=Number.isFinite(audio.duration)?audio.duration:duration;}
  $('time-current').textContent = clock(currentTime);
  $('time-end').textContent = clock(duration);
  $('seek').max = String(Math.max(1, duration || 120));
  $('seek').value = String(Math.min(Number($('seek').max), safeInt(currentTime)));
},250);

function scheduleSync(){clearTimeout(syncTimer);syncTimer=setTimeout(syncNow,750);}
async function syncNow(){
  if(!navigator.onLine)return;
  if(syncBusy){syncQueued=true;return;}syncBusy=true;
  try{
    for(let attempt=0;attempt<4;attempt++){
      const remoteRes=await fetch('/api/data',{cache:'no-store'});
      const remote=await remoteRes.json();
      if(!remoteRes.ok)throw new Error(remote.error||`Erreur ${remoteRes.status}`);
      sharedItems = remote.items;
      if (!remote.canEdit) {
        render();
        if (items.some(item => !item.deleted)) {
          await library.load();
          const publicIds = new Set(sharedItems.map(item => item.id));
          const migrated = library.migrateGuestImports(items.filter(item => !publicIds.has(item.id)));
          if (migrated.size) {
            items = items.filter(item => !migrated.has(item.id));
            localStorage.setItem(STORAGE, JSON.stringify(items));
            render();
            account.syncGuest();
          }
        }
        return;
      }
      const merged=mergeItems(items,sharedItems);
      items=merged;localStorage.setItem(STORAGE,JSON.stringify(items));render();
      // Une égalité ne nécessite pas d'écriture serveur.
      const normalize=arr=>JSON.stringify([...arr].sort((a,b)=>a.id.localeCompare(b.id)));
      if(normalize(merged)===normalize(remote.items))return;
      const put=await fetch('/api/data',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:remote.version,items:merged})});
      if(put.status===409)continue;
      const saved=await put.json();if(!put.ok)throw new Error(saved.error||'Écriture impossible');
      return;
    }
    throw new Error('Modification simultanée : réessaie.');
  }catch(e){console.warn('Catalogue',e.message);}
  finally{syncBusy=false;if(syncQueued){syncQueued=false;scheduleSync();}}
}
$('play').addEventListener('click', togglePlay);
$('mini-play').addEventListener('click', togglePlay);
function skipToNext() { skippedUnavailable = 0; next(); }
$('next').addEventListener('click', skipToNext);
$('mini-next').addEventListener('click', skipToNext);
$('prev').addEventListener('click', () => { skippedUnavailable = 0; prev(); });
new IntersectionObserver(([entry]) => {
  playerAboveViewport = entry.boundingClientRect.bottom <= 0;
  updateMiniPlayer(current());
}).observe(document.querySelector('.now-panel'));
$('seek').addEventListener('input',e=>seekTo(e.target.value));
function jumpBy(delta) {
  if (!positionReady) return;
  seekTo(playbackTime() + delta);
}
$('back-five').addEventListener('click', () => jumpBy(-5));
$('forward-five').addEventListener('click', () => jumpBy(5));
setupMidi({
  togglePlay,
  stop: () => returnToLastPosition(false),
  repeat: () => returnToLastPosition(true),
  jumpBy,
  fineTune: cents => { if (positionReady && !youtubePlayer) trackPitch.fineTune(cents); },
  transpose: semitones => { if (positionReady && !youtubePlayer) trackPitch.transpose(semitones); },
  setSpeed: percent => { if (positionReady && !youtubePlayer) trackPitch.setSpeed(percent); },
});
$('share-version').addEventListener('click', () => {
  const version = library.publicRecording(currentId);
  if (version) shareLink('version', version.id, [version.title, version.artist].filter(Boolean).join(' – '));
});
$('favorite-track').addEventListener('click', () => {
  const item = current();
  if (!item) return;
  library.toggleFavorite(item.id);
  updatePlayerUi();
});
document.addEventListener('keydown',e=>{if(e.code==='Space'&&!['INPUT','TEXTAREA','SELECT','BUTTON'].includes(document.activeElement?.tagName)&&!document.activeElement?.closest('textarea, summary, a')&&!document.querySelector('dialog[open]')){e.preventDefault();togglePlay();}});
window.addEventListener('online', () => {render(); syncNow(); loadStoredAudio(); loadSharedLoudness();});
window.addEventListener('jazz-session-changed', () => {
  loudnessExpires = 0;
  loadStoredAudio();
  loadSharedLoudness();
});
window.addEventListener('offline', render);
function refreshActiveMediaSession() {
  if (positionReady) updateMediaSession({refreshMetadata: true});
}
window.addEventListener('pageshow', refreshActiveMediaSession);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) youtubePlayer?.background();
  else {
    refreshActiveMediaSession();
    syncNow();
  }
});
// Android peut transmettre le lien dans le champ « text ».
const query=new URLSearchParams(location.search);
const hasSharedLink = ['url', 'text', 'title'].some(key => query.has(key));
const sharedType = query.has('version') ? 'version' : query.has('standard') ? 'standard' : null;
const audioIndexReady = Promise.race([loadStoredAudio(), new Promise(resolve => setTimeout(resolve, 500))]);
render();
const sharedCatalogueReady = syncNow();
const ready = Promise.all([library.load(), refreshOffline(), account.ready(), audioIndexReady]);
const openYouTubeImport = setupYouTubeImport(library, ready);
if (!sharedType && hasSharedLink) {
  history.replaceState(null,'',location.pathname);
  openYouTubeImport(query);
}
ready.then(async () => {
  updatePlayerUi();
  if (sharedType) {
    const id = query.get(sharedType);
    if (current() || openListeningLink(sharedType, id)) return;
    await sharedCatalogueReady;
    if (current() || openListeningLink(sharedType, id)) return;
    notify(navigator.onLine ? 'Ce lien d’écoute ne correspond à aucun enregistrement disponible.'
      : 'Ce lien d’écoute est indisponible hors connexion.');
  }
});
loadSharedLoudness();
if('serviceWorker' in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>{});
