import test from 'node:test';
import assert from 'node:assert/strict';
import {nextAudio, fetchMp3} from '../public/next-audio.mjs';

test('la piste prête est réutilisée une seule fois', async () => {
  const next = nextAudio();
  const file = new Blob(['mp3']);
  let reads = 0;
  const read = () => { reads++; return file; };
  await next.prepare('a', read);
  await next.prepare('a', read);
  assert.equal(reads, 1);
  assert.equal(next.take('a'), file);
  assert.equal(next.take('a'), undefined);
});

test('un changement de piste annule le chargement précédent sans attendre', async () => {
  const next = nextAudio();
  let signal;
  const old = next.prepare('a', s => { signal = s; return new Blob(['old']); });
  const file = new Blob(['new']);
  await next.prepare('b', () => file);
  await old;
  assert.ok(signal.aborted);
  assert.equal(next.take('b'), file);
  await next.prepare('c', () => file);
  assert.equal(next.take('d'), undefined);
});

test('un téléchargement incomplet ou en erreur laisse la lecture normale prendre le relais', async t => {
  const next = nextAudio();
  t.mock.method(globalThis, 'fetch', async () => new Response('123', {
    headers: {'Content-Length':'4', 'Content-Type':'audio/mpeg'},
  }));
  await next.prepare('a', signal => fetchMp3('/api/audio/a', signal));
  assert.equal(next.take('a'), undefined);
  await next.prepare('b', () => { throw new Error('offline'); });
  assert.equal(next.take('b'), undefined);
});
