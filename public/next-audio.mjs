// The catalogue serves MP3s with Cache-Control: no-store. Keep one complete
// file in memory so play() can run synchronously in the ended handler.
export function nextAudio() {
  let slot;
  function clear() {
    slot?.controller.abort();
    slot = undefined;
  }
  async function prepare(id, read) {
    if (slot?.id === id) return;
    clear();
    const entry = slot = {id, controller: new AbortController()};
    try {
      const file = await read(entry.controller.signal);
      if (slot === entry && file?.size) entry.file = file;
    } catch { /* Normal playback will load the URL if preparation fails. */ }
  }
  function take(id) {
    const file = slot?.id === id ? slot.file : undefined;
    clear();
    return file;
  }
  return {prepare, take, clear};
}

export async function fetchMp3(url, signal) {
  const response = await fetch(url, {signal, priority: 'low'});
  const size = Number(response.headers.get('Content-Length'));
  if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('audio/')
      || !(size > 0 && size <= 32 * 1024 * 1024)) {
    await response.body?.cancel();
    return;
  }
  const file = await response.blob();
  if (file.size === size) return file;
}
