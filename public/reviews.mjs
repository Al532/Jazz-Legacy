let client, owner, selected, revision = 0;
const flags = new Map();
const dialog = document.getElementById('review-dialog');
const note = document.getElementById('review-note');
const error = document.getElementById('review-error');
const remove = document.getElementById('review-remove');
const save = document.getElementById('review-save');

function paint(button) {
  const item = button.review;
  button.hidden = !owner || !item;
  const marked = !!item && flags.has(item.recording_id);
  button.setAttribute('aria-pressed', String(marked));
  button.title = marked ? 'Modifier le signalement' : 'Signaler une prise à revoir';
  button.setAttribute('aria-label', button.title + (item ? ' · ' + item.title + ' · ' + item.credit : ''));
  button.textContent = marked ? '⚑' : '⚐';
}
function refresh() { document.querySelectorAll('.review-flag').forEach(paint); }

export async function reviewSession(db, userId) {
  const seq = ++revision;
  client = db;
  owner = null;
  flags.clear();
  if (dialog.open) dialog.close();
  refresh();
  if (!userId) return;
  const role = await db.from('catalogue_reviewers').select('user_id').eq('user_id', userId).maybeSingle();
  if (seq !== revision || role.data?.user_id !== userId) return;
  const rows = [];
  for (let start = 0; ; start += 500) {
    const {data, error} = await db.from('catalogue_flags').select('recording_id,note').eq('user_id', userId)
      .order('recording_id').range(start, start + 499);
    if (error || seq !== revision) return;
    rows.push(...data);
    if (data.length < 500) break;
  }
  for (const row of rows) flags.set(row.recording_id, row.note);
  owner = userId;
  refresh();
}

export function reviewButton(item, button = document.createElement('button')) {
  button.type = 'button';
  button.className = 'review-flag';
  button.review = item && {recording_id:item.id, title:item.title, credit:[item.artist,item.year,item.album].filter(Boolean).join(' · ')};
  button.onclick = () => {
    if (!owner || !button.review) return;
    selected = button.review;
    document.getElementById('review-title').textContent = selected.title + ' · ' + selected.credit;
    note.value = flags.get(selected.recording_id) || '';
    remove.hidden = !flags.has(selected.recording_id);
    error.textContent = '';
    save.disabled = remove.disabled = false;
    dialog.showModal();
  };
  paint(button);
  return button;
}

dialog.onclose = () => { selected = null; note.value = ''; document.getElementById('review-title').textContent = ''; };
async function commit(deleting) {
  if (!owner || !selected || save.disabled) return;
  const seq = revision, item = selected, text = note.value.trim();
  save.disabled = remove.disabled = true;
  error.textContent = '';
  try {
    const table = client.from('catalogue_flags');
    const query = deleting ? table.delete().eq('user_id',owner).eq('recording_id',item.recording_id)
      : table.upsert({...item, user_id:owner, note:text, updated_at:new Date().toISOString()}, {onConflict:'user_id,recording_id'});
    const result = await query.select('recording_id').single();
    if (seq !== revision) return;
    if (result.error || result.data?.recording_id !== item.recording_id) throw new Error();
    if (deleting) flags.delete(item.recording_id);
    else flags.set(item.recording_id,text);
    refresh();
    if (item === selected) dialog.close();
  } catch {
    if (seq === revision && item === selected) error.textContent = 'Enregistrement impossible. Vérifie ta connexion puis réessaie.';
  } finally {
    if (seq === revision && item === selected) save.disabled = remove.disabled = false;
  }
}
save.onclick = () => commit(false);
remove.onclick = () => commit(true);
