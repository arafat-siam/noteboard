import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MenuItem } from './Menu';
import { GOOGLE_API_KEY } from '../config';
import { db } from '../db/db';
import type { Folder, ID, LibraryItem } from '../model/types';
import { checkNotebookPasscode, sessionPasscode } from '../security/notebookLock';
import { createShare, inkChanged, isChanged, listShares, shareCandidates, stopShare, syncShares, updateShare, type ShareCandidate, type ShareRecord } from '../share/share';
import { ensureToken, getToken, hasSession, signIn } from '../sync/auth';
import { DriveClient } from '../sync/drive';
import { sync } from '../sync/instance';
import { expandLocalOnly, getLocalOnlyRoots } from '../sync/localOnly';
import { FolderGlyph } from './Dialogs';
import { Icon } from './Icon';
import { NotebookListIcon, pagesLabel } from './LibraryView';

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The menu entry: says whether there is a link already. */
export function ShareMenuItem({ itemId, onClick }: { itemId: string; onClick: () => void }) {
  const shared = useLiveQuery(async () => (await listShares(db)).some((s) => s.itemId === itemId), [itemId]);
  return <MenuItem icon="link" label={shared ? 'Manage shared link' : 'Share by link'} onClick={onClick} />;
}

const NEW = 'new';
/** Folders start open when everything in them is easy to look through. */
const OPEN_UP_TO = 30;

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const updatedAt = (link: ShareRecord) => link.updatedAt ?? link.createdAt;

/** What the user set for a link but did not send yet. */
interface Draft {
  chosen: ReadonlySet<ID>;
  allowDownload: boolean;
}

type Mark = 'new' | 'changed' | 'add' | 'remove';
const MARKS: Record<Mark, string> = { new: 'New', changed: 'Changed', add: 'Will be added', remove: 'Will be removed' };

function markOf(c: ShareCandidate, link: ShareRecord | undefined, on: boolean): Mark | null {
  if (!link?.contents) return null;
  const known = link.contents[c.notebook.id];
  if (on) return !known ? 'add' : isChanged(c, known, updatedAt(link)) ? 'changed' : null;
  if (known) return 'remove';
  return c.notebook.createdAt > updatedAt(link) ? 'new' : null;
}

/**
 * Share a notebook or folder by link: a read-only copy anyone with the link can open. In a folder
 * the user ticks what goes into it. The copy changes only with "Update link", under the same
 * address. Locked notebooks are encrypted with their passcode, so viewers must know it.
 */
export function ShareDialog({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const links = useLiveQuery(async () => (await listShares(db)).filter((s) => s.itemId === item.id).sort((a, b) => a.createdAt - b.createdAt), [item.id]);
  const data = useLiveQuery(async () => {
    const items = await db.items.toArray();
    const root = items.find((i) => i.id === item.id);
    return {
      items,
      root,
      candidates: root ? await shareCandidates(db, items, root) : [],
      localOnly: expandLocalOnly(items, await getLocalOnlyRoots(db)),
    };
  }, [item.id]);
  /** The link shown: its id, NEW, or null = the first one there is. */
  const [current, setCurrent] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [label, setLabel] = useState('');
  /** Folders opened or closed by hand. */
  const [folded, setFolded] = useState<Record<ID, boolean>>({});
  const [codes, setCodes] = useState<Record<ID, string>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    // Links made, updated or stopped on another device a moment ago.
    void ensureToken()
      .then((token) => (token ? syncShares(db, new DriveClient(token)) : undefined))
      .catch(() => undefined);
  }, [item.id]);

  const frame = (body: ReactNode) => (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal share-window${item.kind === 'folder' && GOOGLE_API_KEY ? ' tall' : ''}`} role="dialog" aria-modal="true" aria-label={`Share ${item.name}`} onClick={(e) => e.stopPropagation()}>
        <div className="chooser-head">
          <h2>Share “{item.name}”</h2>
          <button className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </div>
        {body}
      </div>
    </div>
  );
  if (!GOOGLE_API_KEY)
    return frame(
      <p className="settings-hint share-note">
        Sharing by link needs a one-time setup (a free Google API key). Follow docs/SHARING_SETUP.md, then this button works.
      </p>,
    );
  if (!links || !data) return frame(null);

  const isFolder = item.kind === 'folder';
  const { candidates } = data;
  const link = current === NEW ? undefined : (links.find((l) => l.manifestId === current) ?? links[0]);
  const key = link?.manifestId ?? NEW;
  const everything = candidates.map((c) => c.notebook.id);
  const inLink = everything.filter((id) => link?.contents?.[id]);
  const draft: Draft = drafts[key] ?? { chosen: new Set(isFolder ? inLink : everything), allowDownload: !!link?.allowDownload };
  const chosen = candidates.filter((c) => draft.chosen.has(c.notebook.id));
  /** A link of an older version whose content was not read yet. */
  const unread = !!link && !link.contents;
  const connected = !!getToken() || hasSession();

  const change = (part: Partial<Draft>) => {
    setError('');
    setDrafts({ ...drafts, [key]: { ...draft, ...part } });
  };
  const choose = (ids: ID[], on: boolean) => {
    const next = new Set(draft.chosen);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    change({ chosen: next });
  };
  const show = (id: string) => {
    setCurrent(id);
    setError('');
    setStopping(false);
    setCopied(false);
  };

  const codeOf = (id: ID) => codes[id] ?? sessionPasscode(id);
  /** Encrypting needs the passcode; a locked notebook that did not change stays as it is in the link. */
  const needsCode = (c: ShareCandidate) => {
    const known = link?.contents?.[c.notebook.id];
    return !!c.notebook.lock && (!known || inkChanged(c, known, updatedAt(link!)));
  };
  const asks = (c: ShareCandidate) => draft.chosen.has(c.notebook.id) && needsCode(c) && !codeOf(c.notebook.id);
  const waiting = chosen.find(asks);

  const marks = candidates.map((c) => markOf(c, link, draft.chosen.has(c.notebook.id)));
  const count = (m: Mark) => marks.filter((x) => x === m).length;
  /** Still in the link, but deleted, hidden or moved to another folder since. */
  const gone = Object.keys(link?.contents ?? {}).filter((id) => !everything.includes(id));
  const removed = count('remove') + gone.length;
  const news = [
    count('add') && `${count('add')} added`,
    count('changed') && `${count('changed')} changed`,
    removed && `${removed} removed`,
    link && isFolder && data.root && data.root.kind === 'folder' && data.root.name !== link.name && 'folder renamed',
    link && draft.allowDownload !== !!link.allowDownload && `download turned ${draft.allowDownload ? 'on' : 'off'}`,
  ].filter(Boolean);

  const what = link ? 'Update link' : 'Create link';
  let action = what;
  let ready = false;
  let summary = '';
  if (progress) {
    action = progress;
    summary = 'Please keep Noteboard open.';
  } else if (unread) summary = connected ? 'Reading what is in this link. This needs the internet.' : 'Connect Google Drive to see what is in this link.';
  else if (!chosen.length) summary = !candidates.length ? 'There are no notebooks in this folder.' : link ? 'Choose at least one notebook, or stop sharing.' : 'Choose at least one notebook.';
  else if (waiting) summary = `Enter the passcode of “${waiting.notebook.name}” first.`;
  else if (!link) {
    summary = isFolder ? `${plural(chosen.length, 'notebook')} will be shared. Viewers cannot edit ${chosen.length === 1 ? 'it' : 'them'}.` : 'Anyone with the link can view this notebook, but cannot edit it.';
    ready = true;
  } else if (!news.length) {
    action = 'Link is up to date';
    summary = isFolder ? 'Viewers see exactly what is chosen above.' : 'Viewers see the notebook as it is now.';
  } else {
    summary = isFolder ? `Not in the link yet: ${news.join(', ')}.` : 'Viewers do not see your latest changes yet.';
    ready = true;
  }

  const send = async () => {
    setError('');
    setStopping(false);
    setProgress(link ? 'Updating the link' : 'Creating the link');
    try {
      const passcodes = new Map<ID, string>();
      for (const c of chosen) {
        const code = needsCode(c) ? codeOf(c.notebook.id) : undefined;
        if (!code || !c.notebook.lock) continue;
        if (!(await checkNotebookPasscode(c.notebook.lock, code))) throw new Error(`The passcode for “${c.notebook.name}” is wrong.`);
        passcodes.set(c.notebook.id, code);
      }
      // First what other devices wrote, so that an older version never replaces a newer one.
      if (link) await sync.afterPull(async () => undefined);
      const token = await ensureToken();
      if (!token) throw new Error('Connect Google Drive first: the shared copy is stored in your Drive.');
      const choice = { chosen: new Set(chosen.map((c) => c.notebook.id)), passcodes, allowDownload: draft.allowDownload, onProgress: setProgress };
      if (link) await updateShare(db, new DriveClient(token), link.manifestId, choice);
      else {
        const made = await createShare(db, new DriveClient(token), item.id, { ...choice, label });
        setCurrent(made.manifestId);
        setLabel('');
      }
      setDrafts(({ [key]: _sent, ...others }) => others);
    } catch (e) {
      setError(e instanceof TypeError ? 'Noteboard could not reach Google Drive. Viewers see the link as before. Please try again.' : e instanceof Error ? e.message : 'Sharing failed. Please try again.');
    } finally {
      setProgress(null);
    }
  };

  const stop = async () => {
    if (!link) return;
    setError('');
    setProgress('Stopping');
    try {
      const token = await ensureToken();
      if (!token) throw new Error();
      await stopShare(db, new DriveClient(token), link.manifestId);
      show(links.find((l) => l !== link)?.manifestId ?? NEW);
    } catch {
      setError('Sharing could not be stopped. Check the internet connection and Google Drive, then try again.');
    } finally {
      setProgress(null);
      setStopping(false);
    }
  };

  const unlock = (c: ShareCandidate) => (
    <PasscodeRow
      key={`${c.notebook.id}-code`}
      name={c.notebook.name}
      check={async (code) => {
        const right = !!c.notebook.lock && (await checkNotebookPasscode(c.notebook.lock, code));
        if (right) setCodes((all) => ({ ...all, [c.notebook.id]: code }));
        return right;
      }}
    />
  );

  const inFolder = new Map<ID, ShareCandidate[]>();
  for (const c of candidates) if (c.folderId) inFolder.set(c.folderId, [...(inFolder.get(c.folderId) ?? []), c]);
  const foldersIn = (id: ID) => data.items.filter((i): i is Folder => i.kind === 'folder' && i.parentId === id && !i.deleted && !i.trashedAt).sort(byName);
  const allIn = (id: ID): ShareCandidate[] => [...foldersIn(id).flatMap((f) => allIn(f.id)), ...(inFolder.get(id) ?? [])];

  const rows = (folderId: ID, depth: number): ReactNode[] => [
    ...foldersIn(folderId).map((f) => {
      const inside = allIn(f.id);
      if (!inside.length) return null;
      const ids = inside.map((c) => c.notebook.id);
      const on = ids.filter((id) => draft.chosen.has(id)).length;
      const open = folded[f.id] ?? candidates.length <= OPEN_UP_TO;
      const hiddenMarks = open ? [] : (['new', 'changed'] as const).flatMap((m) => {
        const n = inside.filter((c) => marks[candidates.indexOf(c)] === m).length;
        return n ? `${n} ${m}` : [];
      });
      return (
        <div key={f.id} role="group" aria-label={f.name}>
          <Row depth={depth} checked={on === 0 ? false : on === ids.length ? true : 'mixed'} icon={<FolderGlyph color={f.color} size={30} />} name={f.name} sub={[`${on} of ${plural(ids.length, 'notebook')}`, ...hiddenMarks].join(', ')} disabled={!!progress || unread} onToggle={() => choose(ids, on < ids.length)}>
            <button className="icon-button share-twist" aria-expanded={open} aria-label={`${open ? 'Close' : 'Open'} ${f.name}`} onClick={() => setFolded({ ...folded, [f.id]: !open })}>
              <Icon name="chevronRight" size={18} />
            </button>
          </Row>
          {open && rows(f.id, depth + 1)}
        </div>
      );
    }),
    ...[...(inFolder.get(folderId) ?? [])].sort((a, b) => byName(a.notebook, b.notebook)).map((c) => {
      const { notebook } = c;
      const on = draft.chosen.has(notebook.id);
      const sub = [pagesLabel(notebook), notebook.lock && 'locked', data.localOnly.has(notebook.id) && 'not in your Google Drive'].filter(Boolean).join(', ');
      return (
        <div key={notebook.id} style={{ '--depth': depth } as CSSProperties}>
          <Row depth={depth} checked={on} icon={<NotebookListIcon notebook={notebook} />} name={notebook.name} sub={sub} mark={marks[candidates.indexOf(c)]} disabled={!!progress || unread} onToggle={() => choose([notebook.id], !on)} />
          {asks(c) && unlock(c)}
        </div>
      );
    }),
  ];

  return frame(
    <>
      {links.length > 0 && (
        <div className="share-links" role="group" aria-label="Links">
          {links.map((l, i) => (
            <button key={l.manifestId} aria-pressed={l === link} disabled={!!progress} onClick={() => show(l.manifestId)}>
              {l.label || `Link ${i + 1}`}
            </button>
          ))}
          <button aria-pressed={!link} disabled={!!progress} onClick={() => show(NEW)}>
            <Icon name="plus" size={16} /> New link
          </button>
        </div>
      )}
      {link ? (
        <div className="share-address">
          <div>
            <b>{link.link.replace(/^https?:\/\//, '')}</b>
            <small>Updated {when(updatedAt(link))}</small>
          </div>
          {typeof navigator.share === 'function' && (
            <button className="icon-button" aria-label="Send the link" onClick={() => void navigator.share({ title: item.name, url: link.link }).catch(() => undefined)}>
              <Icon name="share" size={20} />
            </button>
          )}
          <button
            onClick={() =>
              void copy(link.link).then((ok) => {
                if (!ok) return setError('The link could not be copied.');
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              })
            }
          >
            <Icon name={copied ? 'check' : 'link'} size={17} /> {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      ) : (
        <label className="share-label">
          <span>Name of this link (only you see it)</span>
          <input className="text-input" maxLength={40} placeholder={isFolder ? 'For example: Class 9 students' : 'For example: For my students'} value={label} disabled={!!progress} onChange={(e) => setLabel(e.target.value)} />
        </label>
      )}
      {isFolder ? (
        <>
          <div className="share-count">
            <span>
              {chosen.length} of {plural(candidates.length, 'notebook')} chosen
            </span>
            {candidates.length > 0 && (
              <button disabled={!!progress || unread} onClick={() => choose(everything, chosen.length < candidates.length)}>
                {chosen.length < candidates.length ? 'Select all' : 'Select none'}
              </button>
            )}
          </div>
          <div className="share-tree">
            {rows(item.id, 0)}
            {gone.map((id) => {
              const old = data.items.find((i) => i.id === id && !i.deleted);
              return (
                <div key={id} className="share-row share-gone">
                  <span className="share-text">
                    <b>{old?.name || 'A deleted notebook'}</b>
                    <small>{!old || old.trashedAt ? 'Deleted, but still in the link' : 'No longer in this folder'}</small>
                  </span>
                  <span className="share-mark remove">{MARKS.remove}</span>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        chosen.filter(asks).map(unlock)
      )}
      <div className="share-foot">
        <button className="toggle-row share-download" role="switch" aria-checked={draft.allowDownload} disabled={!!progress || unread} onClick={() => change({ allowDownload: !draft.allowDownload })}>
          <span>
            Allow download
            <small>{draft.allowDownload ? 'Viewers can save the notes as PDF' : 'Viewers see no download buttons'}</small>
          </span>
          <span className={`switch ${draft.allowDownload ? 'on' : ''}`} />
        </button>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="share-summary" aria-live="polite">
            {summary}
          </p>
        )}
        {connected ? (
          <button className="primary share-send" disabled={!ready} onClick={() => void send()}>
            {action}
          </button>
        ) : (
          <button className="primary share-send" onClick={() => signIn()}>
            <Icon name="cloud" size={18} /> Connect Google Drive
          </button>
        )}
        {link &&
          (stopping ? (
            <div className="share-stop-sure">
              <button disabled={!!progress} onClick={() => setStopping(false)}>
                Keep sharing
              </button>
              <button className="danger" disabled={!!progress} onClick={() => void stop()}>
                Stop this link
              </button>
            </div>
          ) : (
            <button className="danger-text share-stop" disabled={!!progress} onClick={() => setStopping(true)}>
              Stop sharing
            </button>
          ))}
      </div>
    </>,
  );
}

function Row(props: { depth: number; checked: boolean | 'mixed'; icon: ReactNode; name: string; sub: string; mark?: Mark | null; disabled: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <div className="share-row" style={{ '--depth': props.depth } as CSSProperties}>
      <button className="share-pick" role="checkbox" aria-checked={props.checked} disabled={props.disabled} onClick={props.onToggle}>
        <span className="share-box">{props.checked && <Icon name={props.checked === 'mixed' ? 'minus' : 'check'} size={16} />}</span>
        {props.icon}
        <span className="share-text">
          <b>{props.name}</b>
          <small>{props.sub}</small>
        </span>
        {props.mark && <span className={`share-mark ${props.mark}`}>{MARKS[props.mark]}</span>}
      </button>
      {props.children}
    </div>
  );
}

/** Asks for the passcode of a locked notebook, which its shared copy is encrypted with. */
function PasscodeRow({ name, check }: { name: string; check: (code: string) => Promise<boolean> }) {
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code || busy) return;
    setBusy(true);
    void check(code).then((right) => {
      setBusy(false);
      setWrong(!right);
    });
  };
  return (
    <form className="share-code" onSubmit={submit}>
      <p>{wrong ? 'The passcode is wrong. Please try again.' : 'The shared copy is encrypted. Viewers need this passcode too.'}</p>
      <input className="text-input" type="password" autoComplete="off" placeholder="Notebook passcode" aria-label={`Passcode of ${name}`} aria-invalid={wrong} value={code} onChange={(e) => setCode(e.target.value)} />
      <button disabled={busy || !code}>Unlock</button>
    </form>
  );
}
