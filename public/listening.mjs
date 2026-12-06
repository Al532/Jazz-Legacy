import {visibleItems} from './lib.mjs';

const alphabetical = new Intl.Collator('fr', {sensitivity: 'base', ignorePunctuation: true});

export const byTitle = (a, b) => alphabetical.compare(a.title, b.title);

function artistName(credit) {
  return credit.trim().replace(/\s+/gu, ' ');
}

function artistKey(name) {
  return name.normalize('NFD').replace(/[\p{M}."“”]/gu, '')
    .replace(/[’‘]/gu, "'").toLocaleLowerCase('fr');
}

function artistCredits(credit) {
  const [main, ...guests] = (credit || '').split(/\s+(?:avec|with|featuring|feat\.?)\s+|,\s*direction\s+/iu);
  const names = part => part
    .replace(/\s+(?:et|and|&)\s+(?:son|his|her|their)\s+[^,]+/giu, '')
    .replace(/,\s*(Jr\.|Sr\.)/giu, ' $1')
    .split(/\s*(?:,|\/)\s*|\s+(?:et|and|&)\s+/iu)
    .map(name => artistName(name).replace(/^l[’']orchestre de\s+/iu, '')).filter(Boolean);
  return [names(main), guests.flatMap(names)];
}

export function catalogueArtists(groups, minimum) {
  const artists = new Map();
  const documentedNames = new Set();
  const recordings = groups.flatMap(group => group.recordings.map(version => {
    const [main, guests] = artistCredits(version.artist);
    const personnel = (version.musicians || [])
      .map(musician => artistName(typeof musician === 'string' ? musician : musician?.name || ''))
      .filter(Boolean);
    for (const name of [...main, ...guests, ...personnel]) documentedNames.add(artistKey(name));
    return {version, main, guests, personnel};
  }));

  function add(name, version, principal) {
    const leader = name.replace(/^(?:the |l[’'])/iu, '')
      .replace(/(?:[’']s)?\s+(?:New\s+)?(?:Big Band|Trio|Quartet|Quartette|Quintet|Sextet|Septet|Octet|Orchestra)$/iu, '');
    if (documentedNames.has(artistKey(leader))) name = leader;
    const key = artistKey(name);
    if (!artists.has(key)) artists.set(key, {key, name, credits: new Map()});
    const credits = artists.get(key).credits;
    if (principal || !credits.has(version.id)) credits.set(version.id, {version, principal});
  }

  for (const {version, main, guests, personnel} of recordings) {
    for (const name of main) add(name, version, true);
    for (const name of [...guests, ...personnel]) add(name, version, false);
  }
  return [...artists.values()].filter(artist => artist.credits.size >= minimum)
    .map(({key, name, credits}) => ({key, name, credits: [...credits.values()].sort((a, b) =>
      byTitle(a.version, b.version) || recordingYear(a.version) - recordingYear(b.version))}))
    .sort((a, b) => b.credits.length - a.credits.length || alphabetical.compare(a.name, b.name));
}

function recordingYear({year}) {
  const value = Number(year);
  return Number.isInteger(value) && value > 0 ? value : Number.MAX_SAFE_INTEGER;
}

const lyricsText = entry => typeof entry?.lyrics === 'string' ? entry.lyrics.trim() || undefined : undefined;

export function recordingMediaIds(version) {
  return [version.videoId || version.youtube, version.previousYoutube, version.duplicateYoutube,
    ...(version.mediaAliases || [])].filter(Boolean);
}

export function buildLibrary(catalogue, items) {
  const personal = new Map(visibleItems(items).map(item => [item.videoId || item.mediaId, item]));
  const linked = new Set();
  const groups = catalogue.map(standard => {
    const versions = standard.versions || [];
    const lyrics = lyricsText(standard) || lyricsText(versions.find(version => version.category === 'original' && lyricsText(version))) ||
      lyricsText(versions.find(lyricsText));
    const recordings = versions.map((version, index) => {
      const videoId = version.youtube || null;
      const audioUrl = version.audioUrl || null;
      const mediaIds = recordingMediaIds(version);
      mediaIds.forEach(id => linked.add(id));
      const saved = mediaIds.map(id => personal.get(id)).find(Boolean);
      const recordingId = version.previousYoutube || videoId || version.id || index;
      return {
        ...version, id: `${standard.id}:${recordingId}`,
        legacyId: version.legacyId || (version.duplicateYoutube ? `${standard.id}:${version.duplicateYoutube}` : undefined),
        standardId: standard.id, title: standard.title, lyrics: lyricsText(version) || lyrics, usualKey: standard.usualKey || saved?.usualKey,
        key: version.key || saved?.versionKey,
        videoId, audioUrl, savedId: saved?.id,
        youtubeImportId: saved?.id === `youtube:${saved?.videoId}` ? saved.id : undefined,
        importVideoId: saved?.id === `youtube:${saved?.videoId}` ? saved.videoId : undefined,
      };
    });
    return {...standard, lyrics, recordings};
  });
  const groupsById = new Map(groups.map(group => [group.id, group]));
  const custom = new Map();
  const visible = visibleItems(items);
  const importedVideos = new Map(visible.filter(item => item.id === `youtube:${item.videoId}`).map(item => [item.videoId, item]));
  const legacyVideos = new Map(visible.filter(item => importedVideos.get(item.videoId) !== item)
    .map(item => [item.videoId, item.id]));
  for (const item of visible) {
    if (linked.has(item.videoId || item.mediaId)) continue;
    const imported = importedVideos.get(item.videoId);
    if (imported && imported !== item) continue;
    const key = item.title.toLocaleLowerCase('fr').trim();
    const group = groupsById.get(item.standardId) || [...custom.values()].find(entry => entry.id === item.standardId) || custom.get(key) || {
      id: item.standardId?.startsWith('custom:') ? item.standardId : `custom:${item.id}`, title: item.title, recordings: [],
    };
    if (!groupsById.has(group.id)) custom.set(key, group);
    const {start, end, startMarked, ...metadata} = item;
    group.recordings.push({
      ...metadata, id: item.id, savedId: item.id, standardId: group.id, title: group.title, lyrics: lyricsText(item) || group.lyrics,
      youtubeImportId: imported?.id, importVideoId: imported?.videoId,
      legacyId: imported ? item.legacyId || legacyVideos.get(item.videoId) : item.legacyId,
      usualKey: item.usualKey || group.usualKey, key: item.versionKey,
    });
  }
  const library = [...groups, ...custom.values()];
  for (const group of library) {
    group.recordings.sort((a, b) => recordingYear(a) - recordingYear(b));
  }
  return library;
}

export const youtubePlaylistId = 'youtube-imports';

export function addPlaylistVersion(playlists, playlistId, versionId) {
  let playlist = playlists.find(entry => entry.id === playlistId);
  if (!playlist && playlistId === youtubePlaylistId) {
    playlist = {id: youtubePlaylistId, name: 'Liens YouTube', entries: []};
    playlists.push(playlist);
  }
  if (!playlist) return false;
  const ref = `version:${versionId}`;
  if (!playlist.entries.includes(ref)) playlist.entries.push(ref);
  return true;
}

export function keepImportsInPlaylists(playlists, imports) {
  const members = new Set(playlists.flatMap(playlist => playlist.entries));
  for (const item of imports) {
    if (!members.has(`version:${item.id}`)) addPlaylistVersion(playlists, youtubePlaylistId, item.id);
  }
}

export const normalTitle = title => String(title || '').normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function suggestStandard(title, standards) {
  const source = normalTitle(title);
  let match;
  let best = 0;
  let tied = false;
  for (const standard of standards) {
    for (const alias of [standard.title, ...(standard.aliases || [])]) {
      const candidate = normalTitle(alias);
      if (!candidate || !(source === candidate || (candidate.length >= 4 && ` ${source} `.includes(` ${candidate} `)))) continue;
      const score = candidate.length + (source === candidate ? source.length : 0);
      if (score > best) { match = standard; best = score; tied = false; }
      else if (score === best && match.id !== standard.id) tied = true;
    }
  }
  return tied ? undefined : match;
}

export function playable(group) {
  return group.recordings.filter(version => version.audioUrl || version.videoId);
}

export function playlistVersionRefs({id, legacyId, youtubeImportId}) {
  return [...new Set([youtubeImportId, id, legacyId].filter(Boolean).map(value => `version:${value}`))];
}

export function removePlaylistRecording(playlist, version) {
  const refs = playlistVersionRefs(version);
  playlist.entries = playlist.entries.filter(entry => !refs.includes(entry));
  if (playlist.entries.includes(`standard:${version.standardId}`) &&
      !refs.some(ref => playlist.entries.includes(`exclude:${ref}`))) {
    playlist.entries.push(`exclude:version:${version.id}`);
  }
}

export function playlistRecordings(groups, entries) {
  const ids = new Set(entries);
  return groups.flatMap(group => playable(group).filter(version => {
    const refs = playlistVersionRefs(version);
    return refs.some(ref => ids.has(ref)) ||
      (ids.has(`standard:${group.id}`) && !refs.some(ref => ids.has(`exclude:${ref}`)));
  }));
}

export function shuffle(ids, previous = null, random = Math.random) {
  const result = [...new Set(ids)];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  if (result.length > 1 && result[0] === previous) result.push(result.shift());
  return result;
}

export function groupByStandard(tracks) {
  const groups = new Map();
  for (const track of tracks) {
    const standardId = track.standardId || track.id;
    if (!groups.has(standardId)) groups.set(standardId, []);
    groups.get(standardId).push(track);
  }
  return groups;
}

export function shuffleStandards(groups, previous, hasAudio, random = Math.random) {
  return shuffle(groups.keys(), previous, random).map(standardId => {
    const versions = groups.get(standardId);
    const ready = versions.filter(hasAudio);
    const candidates = ready.length ? ready : versions;
    return candidates[Math.floor(random() * candidates.length)].id;
  });
}
