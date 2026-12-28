import {reviewButton} from './reviews.mjs';
import {addPlaylistVersion, buildLibrary, byTitle, catalogueArtists, keepImportsInPlaylists, playable, playlistRecordings,
  playlistVersionRefs, recordingMediaIds, removePlaylistRecording} from './listening.mjs';

const catalogueStorage = 'heads.catalogue.personal.v1';
const playlistsStorage = 'heads.playlists.v1';
const importsStorage = 'jazz-legacy.youtube-imports';
const minimumArtistVersions = 10;
const viewTitles = {standards: 'Standards', artists: 'Artistes', favorites: 'Favoris'};
const get = id => document.getElementById(id);
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, onClick, disabled = false) {
  const button = element('button', label, 'btn-outline');
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

function shareAction(label, className, onClick) {
  const button = action('', onClick);
  button.className = 'share-button ' + className;
  button.setAttribute('aria-label', label);
  button.title = label;
  return button;
}

export function setupLibrary({items, publicItems, canListen, listen, shareLink, notify, onChange}) {
  let base = [];
  let cataloguePromise;
  const personal = read(catalogueStorage, {});
  const trackFavorites = new Set(personal.trackFavorites || []);
  const legacyFavorites = new Set(personal.favorites || []);
  let playlists = read(playlistsStorage, []);
  let imports = read(importsStorage, []);
  keepImportsInPlaylists(playlists, imports);
  let guest = true;
  let groups = [];
  let artists = [];
  let publicStandards = new Map();
  let publicRecordings = new Map();
  let playlistId = '';
  let activePlaylist;
  const list = get('items');
  const search = get('search');
  let playlistTrack;
  let openGroupId;
  let openArtistKey;
  let playingGroupId;
  let view = 'standards';
  const selected = () => playlists.find(playlist => playlist.id === playlistId);
  const all = () => groups.flatMap(playable);
  const isFavoriteTrack = track => track && [track.id, track.legacyId, track.youtubeImportId].some(id => trackFavorites.has(id));
  const favorites = () => all().filter(track => isFavoriteTrack(track) && canListen(track));
  const normalize = text => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr');

  function migrateFavorites() {
    if (!guest) return;
    let migrated = false;
    for (const group of groups) {
      const tracks = playable(group);
      if (!tracks.length || !legacyFavorites.delete(group.id)) continue;
      for (const track of tracks) trackFavorites.add(track.id);
      migrated = true;
    }
    if (migrated && guest) save();
  }

  function save() {
    if (guest) {
      localStorage.setItem(catalogueStorage, JSON.stringify({
        ...personal, favorites: [...legacyFavorites], trackFavorites: [...trackFavorites],
      }));
      localStorage.setItem(playlistsStorage, JSON.stringify(playlists));
      localStorage.setItem(importsStorage, JSON.stringify(imports));
    }
    onChange();
  }

  function refresh() {
    const catalogue = [...base, ...(personal.standards || [])].map(standard => ({
      ...standard,
      versions: [...(standard.versions || []), ...(personal.versions?.[standard.id] || [])]
        .filter((version, index, versions) => !version.youtube ||
          versions.findIndex(entry => entry.youtube === version.youtube) === index),
    }));
    groups = buildLibrary(catalogue, [...items(), ...imports]);
    publicStandards = new Map();
    publicRecordings = new Map();
    const publicGroups = buildLibrary(base, publicItems());
    artists = catalogueArtists(publicGroups, minimumArtistVersions);
    for (const group of publicGroups) {
      const versions = playable(group);
      if (!versions.length) continue;
      publicStandards.set(group.id, versions);
      for (const version of versions) {
        publicRecordings.set(version.id, version);
        if (version.legacyId) publicRecordings.set(version.legacyId, version);
      }
    }
    migrateFavorites();
    render();
  }

  function renderPlaylists() {
    const select = get('playlist-select');
    select.replaceChildren(new Option('Choisir une playlist', ''),
      ...playlists.map(playlist => new Option(playlist.name, playlist.id)));
    select.value = playlistId;
    const playlist = selected();
    get('playlist-listen').setAttribute('aria-pressed', String(playlistId === activePlaylist));
    get('playlist-listen').disabled = !playlist || !playlistRecordings(groups, playlist.entries).length;
    get('playlist-rename').disabled = !playlist;
    get('playlist-delete').disabled = !playlist;
    const recordings = document.createDocumentFragment();
    if (playlist) for (const version of playlistRecordings(groups, playlist.entries)) {
      const row = element('li');
      const label = [version.title, version.artist].filter(Boolean).join(' – ');
      const button = action(label,
        () => resume({type: 'playlist', id: playlist.id}, true, version.id), !canListen(version));
      button.className = 'standard-choice';
      const remove = action('Retirer', () => {
        const nextRow = row.nextElementSibling || row.previousElementSibling;
        removeRecording(playlist, version);
        const target = [...get('playlist-versions').children].find(entry => entry.dataset.versionId === nextRow?.dataset.versionId);
        (target?.querySelector('.playlist-remove') || select).focus();
      });
      remove.classList.add('playlist-remove');
      remove.setAttribute('aria-label', `Retirer ${label} de la playlist`);
      row.dataset.versionId = version.id;
      row.append(button, remove);
      recordings.append(row);
    }
    get('playlist-versions').replaceChildren(recordings);
    showMembership();
  }

  function removeRecording(playlist, version) {
    removePlaylistRecording(playlist, version);
    if (version.youtubeImportId && !playlists.some(entry => entry.entries.includes(`version:${version.youtubeImportId}`))) {
      const group = groups.find(entry => entry.id === version.standardId);
      const remaining = group && playlists.find(entry => entry !== playlist &&
        playlistRecordings([group], entry.entries).some(track => track.id === version.id));
      if (remaining) addPlaylistVersion(playlists, remaining.id, version.youtubeImportId);
      else {
        imports = imports.filter(item => item.id !== version.youtubeImportId);
        trackFavorites.delete(version.youtubeImportId);
        if (!publicRecordings.has(version.id)) {
          trackFavorites.delete(version.id);
          trackFavorites.delete(version.legacyId);
        }
        refresh();
      }
    }
    save();
    renderPlaylists();
    notify(`Piste retirée de « ${playlist.name} ».`);
  }

  function showMembership() {
    const playlist = selected();
    get('playlist-membership').hidden = !playlist || !playlistTrack;
    if (!playlist || !playlistTrack) return;
    const {standardId} = playlistTrack;
    const versionRefs = playlistVersionRefs(playlistTrack);
    for (const [buttonId, refs, label] of [
      ['playlist-track', versionRefs, 'la version en cours'],
      ['playlist-standard', [`standard:${standardId}`], 'le standard en cours'],
    ]) {
      const button = get(buttonId);
      const added = refs.some(ref => playlist.entries.includes(ref));
      button.textContent = (added ? 'Retirer ' : 'Ajouter ') + label;
      button.setAttribute('aria-pressed', String(added));
      button.onclick = () => {
        if (added && buttonId === 'playlist-track') {
          removeRecording(playlist, playlistTrack);
          return;
        }
        if (added) playlist.entries = playlist.entries.filter(entry => !refs.includes(entry));
        else playlist.entries.push(refs[0]);
        save();
        renderPlaylists();
      };
    }
  }

  function versionChoice(version, label, subtitle) {
    const row = element('li');
    const available = canListen(version);
    const button = action(label, () => resume({type: 'recording', id: version.id}), !available);
    button.className = 'standard-choice';
    const description = [subtitle, !available && 'Audio indisponible'].filter(Boolean).join(' · ');
    if (description) button.append(element('span', description, 'artist-version-credit'));
    if (available && !subtitle) button.setAttribute('aria-label', 'Écouter ' + label);
    row.append(button);
    if (publicRecordings.has(version.id)) {
      row.append(reviewButton(version));
      const credit = [version.artist || 'Artiste inconnu', version.year].filter(Boolean).join(' – ');
      row.append(shareAction('Partager ' + version.title + ' – ' + credit, 'version-share',
        () => shareLink('version', version.id, version.title + ' – ' + credit)));
    }
    return row;
  }

  function renderArtists(query) {
    const rows = document.createDocumentFragment();
    let count = 0;
    for (const {key, name, credits} of artists) {
      const visible = !query || normalize(name).includes(query) ? credits : credits.filter(({version}) =>
        normalize([version.title, version.recordingTitle].join(' ')).includes(query));
      if (!visible.length) continue;
      count++;
      const row = element('article', '', 'standard-row');
      const details = element('details');
      details.name = 'jazz-artist';
      details.open = openArtistKey === key;
      details.addEventListener('toggle', () => {
        if (!details.isConnected) return;
        if (details.open) openArtistKey = key;
        else if (openArtistKey === key) openArtistKey = undefined;
      });
      const summary = element('summary');
      const heading = element('span', name, 'standard-heading');
      const total = visible.length;
      heading.append(element('span', `${total} ${total === 1 ? 'version' : 'versions'}`, 'current-version-label'));
      summary.append(heading);
      const choices = element('ul', '', 'standard-choices');
      for (const {version, principal} of visible) {
        const label = [version.title, version.year].filter(Boolean).join(' – ');
        const subtitle = [principal ? 'Crédit principal' : 'Collaborateur', version.artist].filter(Boolean).join(' · ');
        choices.append(versionChoice(version, label, subtitle));
      }
      details.append(summary, choices);
      row.append(details);
      rows.append(row);
    }
    get('count').textContent = String(count);
    const empty = query ? 'Aucun résultat.' : `Aucun artiste avec au moins ${minimumArtistVersions} versions au catalogue.`;
    list.replaceChildren(count ? rows : element('p', empty, 'empty'));
  }

  function render() {
    const query = normalize(search.value.trim());
    get('listen-all').disabled = !all().length;
    get('listen-favorites').disabled = !favorites().length;
    renderPlaylists();
    if (view === 'artists') return renderArtists(query);
    const showingFavorites = view === 'favorites';
    const visibleGroups = groups.flatMap(group => {
      const recordings = group.recordings.filter(track =>
        canListen(track) && (!showingFavorites || isFavoriteTrack(track)));
      return !showingFavorites || recordings.length ? [{...group, recordings}] : [];
    });
    const candidates = visibleGroups.filter(group => !query || normalize([
      group.title, group.composer, ...(group.aliases || []),
      ...group.recordings.flatMap(version => [version.artist, version.album]),
      ...(group.externalReferences || []).map(ref => ref.label),
    ].join(' ')).includes(query)).sort(byTitle);
    const versionCount = candidates.reduce((total, group) => total + group.recordings.length, 0);
    get('count').textContent = `${candidates.length} (${versionCount} ${versionCount === 1 ? 'version' : 'versions'})`;
    const rows = document.createDocumentFragment();
    for (const group of candidates) {
      const row = element('article', '', 'standard-row');
      const details = element('details');
      details.name = 'jazz-standard';
      details.dataset.standardId = group.id;
      details.open = openGroupId === group.id;
      details.addEventListener('toggle', () => {
        if (!details.isConnected) return;
        if (details.open) openGroupId = group.id;
        else if (openGroupId === group.id) openGroupId = undefined;
      });
      const summary = element('summary');
      summary.setAttribute('aria-label', group.title);
      const heading = element('span', '', 'standard-heading');
      heading.append(element('span', group.title));
      if (publicStandards.has(group.id)) {
        heading.append(shareAction('Partager le standard ' + group.title, 'standard-share', event => {
          event.preventDefault();
          event.stopPropagation();
          shareLink('standard', group.id, group.title);
        }));
      }
      summary.append(heading);
      if (playingGroupId === group.id) summary.setAttribute('aria-current', 'true');
      details.append(summary);
      const versions = group.recordings;
      if (versions.length) {
        const choices = element('ul', '', 'standard-choices');
        for (const version of versions) {
          const label = [version.artist || 'Artiste inconnu', version.year].filter(Boolean).join(' – ');
          choices.append(versionChoice(version, label));
        }
        details.append(choices);
      }
      const references = showingFavorites ? [] : (group.externalReferences || [])
        .filter(ref => /^[a-zA-Z0-9_-]{11}$/.test(ref.videoId));
      if (references.length) {
        const links = element('ul', '', 'standard-choices');
        for (const ref of references) {
          const item = element('li');
          const link = element('a', ref.label + (ref.reviewTag === 'referenceOnly' ? ' · comparaison' : ref.reviewTag === 'originalCandidate' ? ' · originale possible' : '') + ' ↗', 'external-recording');
          link.href = 'https://www.youtube.com/watch?v=' + ref.videoId;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          item.append(link, reviewButton({id:group.id + ':external:' + ref.videoId, title:group.title, artist:ref.label}));
          links.append(item);
        }
        details.append(element('p', 'YouTube · prises à vérifier', 'standard-unavailable'), links);
      } else if (!versions.length) details.append(element('p', 'Aucune version à écouter.', 'standard-unavailable'));
      row.append(details);
      rows.append(row);
    }
    const emptyMessage = showingFavorites && !visibleGroups.length ? 'Aucun enregistrement favori.' : 'Aucun standard trouvé.';
    list.replaceChildren(candidates.length ? rows : element('p', emptyMessage, 'empty'));
  }

  function markPlayingStandard(standardId) {
    if (playingGroupId === standardId) return;
    playingGroupId = standardId;
    list.querySelector('summary[aria-current]')?.removeAttribute('aria-current');
    if (standardId) list.querySelector(`[data-standard-id="${CSS.escape(standardId)}"] > summary`)?.setAttribute('aria-current', 'true');
  }

  function resume(mode, gesture = true, firstId) {
    if (mode.type === 'all') return listen(all(), 'Standards au hasard', mode, gesture);
    if (mode.type === 'favorites') return listen(favorites(), 'Favoris', mode, gesture);
    if (mode.type === 'recording') {
      const track = lookup(mode.id);
      return track ? listen([track], '', mode, gesture) : false;
    }
    if (mode.type === 'playlist') {
      const playlist = playlists.find(entry => entry.id === mode.id);
      if (!playlist) return false;
      playlistId = playlist.id;
      renderPlaylists();
      return listen(playlistRecordings(groups, playlist.entries), playlist.name, mode, gesture, true, firstId);
    }
    return false;
  }

  get('listen-all').onclick = () => resume({type: 'all'});
  get('listen-favorites').onclick = () => resume({type: 'favorites'});
  get('playlist-select').onchange = event => { playlistId = event.target.value; renderPlaylists(); };
  get('playlist-listen').onclick = () => resume({type: 'playlist', id: playlistId});
  get('playlist-new').onclick = () => {
    const name = prompt('Nom de la playlist')?.trim();
    if (!name) return;
    playlistId = crypto.randomUUID();
    playlists.push({id: playlistId, name: name.slice(0, 100), entries: []});
    save();
    render();
  };
  get('playlist-rename').onclick = () => {
    const playlist = selected();
    if (!playlist) return;
    const name = prompt('Nouveau nom', playlist.name)?.trim();
    if (!name) return;
    playlist.name = name.slice(0, 100);
    save();
    renderPlaylists();
  };
  get('playlist-delete').onclick = () => {
    if (!selected() || !confirm(`Supprimer la playlist « ${selected().name} » ?`)) return;
    playlists = playlists.filter(playlist => playlist.id !== playlistId);
    playlistId = '';
    keepImportsInPlaylists(playlists, imports);
    save();
    render();
  };
  const navigation = document.querySelectorAll('[data-library]');
  function showView(nextView) {
    if (view === nextView) return;
    view = nextView;
    const showCollection = Boolean(viewTitles[view]);
    for (const item of navigation) item.setAttribute('aria-pressed', String(item.dataset.library === view));
    get('collection').hidden = !showCollection;
    get('playlists').hidden = view !== 'playlists';
    get('import-panel').hidden = view !== 'import';
    if (showCollection) {
      search.value = '';
      get('collection-title').textContent = viewTitles[view];
      get('listen-favorites').hidden = view !== 'favorites';
      render();
    }
  }
  for (const button of navigation) button.addEventListener('click', () => {
    showView(button.dataset.library);
    if (view === 'import') get('youtube-link').focus();
  });
  search.addEventListener('input', render);
  const lookup = id => id ? all().find(version => version.id === id || version.legacyId === id || version.youtubeImportId === id) || null : null;
  return {
    all, lookup, refresh, markPlayingStandard,
    playlistTracks(id) {
      const playlist = playlists.find(playlist => playlist.id === id);
      return playlist ? playlistRecordings(groups, playlist.entries) : [];
    },
    showImport: () => showView('import'),
    importOptions: () => ({standards: groups, playlists: playlists.map(({id, name}) => ({id, name}))}),
    migrateGuestImports(candidates) {
      const state = this.guestState();
      const migrated = new Set();
      for (const entry of candidates) {
        if (entry.deleted || !/^[\w-]{11}$/.test(entry.videoId) || !entry.title ||
            [...publicRecordings.values()].some(version =>
              recordingMediaIds(version).includes(entry.videoId))) continue;
        const id = `youtube:${entry.videoId}`;
        if (!state.imports.some(item => item.id === id)) {
          state.imports.push({id, videoId: entry.videoId, title: entry.title, artist: entry.artist,
            order: entry.order, updatedAt: entry.updatedAt, usualKey: entry.usualKey, versionKey: entry.versionKey,
            legacyId: entry.id, standardId: entry.standardId || `custom:${entry.id}`});
        }
        for (const playlist of state.playlists) {
          playlist.entries = [...new Set(playlist.entries.map(ref => ref === `version:${entry.id}` ? `version:${id}` : ref))];
        }
        migrated.add(entry.id);
      }
      if (!migrated.size) return migrated;
      keepImportsInPlaylists(state.playlists, state.imports);
      localStorage.setItem(importsStorage, JSON.stringify(state.imports));
      localStorage.setItem(playlistsStorage, JSON.stringify(state.playlists));
      if (guest) this.setState(state, true);
      return migrated;
    },
    saveImport({versionId, item, destination}) {
      if (!addPlaylistVersion(playlists, destination, versionId)) return false;
      if (item && !imports.some(entry => entry.id === item.id)) imports.push(item);
      save();
      refresh();
      playlistId = destination;
      showView('playlists');
      renderPlaylists();
      get('playlist-select').focus();
      notify('Version enregistrée dans « ' + selected().name + ' ».');
      return true;
    },
    publicRecording: id => publicRecordings.get(id),
    sharedVersions(type, id) {
      if (type === 'standard') return (publicStandards.get(id) || []).map(version => lookup(version.id)).filter(Boolean);
      const track = publicRecordings.get(id);
      const version = track && lookup(track.id);
      return version ? [version] : [];
    },
    versionsOf(standardId) {
      const group = groups.find(entry => entry.id === standardId);
      return group ? playable(group) : [];
    },
    setActivePlaylist(id) {
      activePlaylist = id;
      get('playlist-listen').setAttribute('aria-pressed', String(playlistId === activePlaylist));
    },
    setPlaylistTrack(item) {
      if (playlistTrack?.id === item?.id && playlistTrack?.standardId === item?.standardId &&
          playlistTrack?.youtubeImportId === item?.youtubeImportId && playlistTrack?.legacyId === item?.legacyId) return;
      playlistTrack = item;
      showMembership();
    },
    byVideo: id => all().find(version => recordingMediaIds(version).includes(id) || version.importVideoId === id),
    isFavorite: id => Boolean(isFavoriteTrack(lookup(id))),
    toggleFavorite(id) {
      const track = lookup(id);
      if (!track) return;
      if (isFavoriteTrack(track)) {
        trackFavorites.delete(track.id);
        trackFavorites.delete(track.legacyId);
        trackFavorites.delete(track.youtubeImportId);
      } else trackFavorites.add(track.id);
      save();
      get('listen-favorites').disabled = !favorites().length;
      if (view === 'favorites') render();
    },
    resume,
    state: () => ({favorites: [...trackFavorites], playlists: structuredClone(playlists), imports: [...imports]}),
    setState(state, isGuest) {
      guest = isGuest;
      trackFavorites.clear();
      for (const id of state.favorites || []) trackFavorites.add(id);
      playlists = structuredClone(state.playlists || []);
      imports = [...(state.imports || [])];
      keepImportsInPlaylists(playlists, imports);
      if (!selected()) playlistId = '';
      refresh();
    },
    guestState() {
      const saved = read(catalogueStorage, {});
      const favorites = new Set(saved.trackFavorites || []);
      const standardIds = new Set(saved.favorites || []);
      for (const group of groups) if (standardIds.has(group.id)) {
        for (const track of playable(group)) favorites.add(track.id);
      }
      const guestImports = read(importsStorage, []);
      const guestPlaylists = read(playlistsStorage, []);
      keepImportsInPlaylists(guestPlaylists, guestImports);
      return {favorites: [...favorites], playlists: guestPlaylists, imports: guestImports};
    },
    load() {
      cataloguePromise ||= (async () => {
        try {
          const response = await fetch('./catalogue-data.json');
          if (!response.ok) throw new Error();
          base = (await response.json()).standards;
        } catch { notify('Le catalogue des standards est indisponible.'); }
        refresh();
      })();
      return cataloguePromise;
    },
  };
}
