import { tell } from './ui/ask';
import { useEffect, useState } from 'react';
import { db, mainDb } from './db/db';
import { markOpened, purgeExpiredTrash } from './db/library';
import { recoverRecordings } from './db/recordingParts';
import { isLow, keepStorage, storageState } from './db/storage';
import { recoverUnsaved } from './db/unsaved';
import { pruneVersions } from './db/versions';
import { SaveWarning } from './ui/SaveWarning';
import { notify } from './ui/tasks';
import { removeHiddenInk } from './hidden/transfer';
import { cleanUpOffline } from './sync/cleanup';
import { sync } from './sync/instance';
import { startIndexer } from './search/indexer';
import { isBeingHidden, useHiddenState } from './hidden';
import { Sidebar } from './ui/Sidebar';
import { LibraryView } from './ui/LibraryView';
import { NotebookScreen } from './ui/NotebookScreen';
import { isPhone } from './ui/device';
import { forgetHiddenPlaces } from './ui/lastPlace';
import { AccountChoice } from './ui/AccountDialogs';
import { BackgroundTasks } from './ui/BackgroundTasks';
import { FreeSpaceDialog } from './ui/FreeSpaceDialog';

export type Route =
  | { view: 'library'; folderId: string | null }
  | { view: 'favorites' }
  | { view: 'recents' }
  | { view: 'trash' }
  | { view: 'tag'; tag: string }
  | { view: 'smart'; id: string }
  | { view: 'notebook'; id: string; from: Route; pageId?: string; beside?: string };

/** What an earlier run could not finish, and the state of the device's storage. */
async function lookAfterStorage(): Promise<void> {
  if (await recoverUnsaved(mainDb)) notify({ text: 'Changes that could not be saved last time were brought back.', failed: false });
  await keepStorage();
  if (isLow(await storageState())) notify({ text: 'Storage on this iPad is almost full. Free up space, or new notes may not be saved.', failed: true });
}
async function lookForRecordings(): Promise<void> {
  for (const { notebookId, recording } of await recoverRecordings(mainDb)) {
    const notebook = await mainDb.items.get(notebookId);
    notify({ text: `A recording that was interrupted was saved in “${notebook?.name ?? ''}”: ${recording.name}`, failed: false });
    sync.syncSoon();
  }
}

export function App() {
  const hidden = useHiddenState();

  useEffect(() => {
    void purgeExpiredTrash(mainDb)
      .then(() => cleanUpOffline(mainDb))
      .then(() => pruneVersions(mainDb))
      .catch(() => undefined);
    void lookAfterStorage().catch(() => undefined);
    void lookForRecordings().catch(() => undefined);
    // Again a little later, for one that ended just before this launch.
    const later = setTimeout(() => void lookForRecordings().catch(() => undefined), 40_000);
    void removeHiddenInk(mainDb, sync.whenQuiet).catch(() => undefined);
    const stopSync = sync.start();
    const stopIndex = startIndexer();
    return () => {
      clearTimeout(later);
      stopSync();
      stopIndex();
    };
  }, []);

  if (hidden === 'closing') return <div className="app" />;
  // Nothing on screen is carried over between the normal and the hidden library.
  return (
    <>
      <Library key={hidden} hidden={hidden === 'open'} />
      <AccountChoice />
      <FreeSpaceDialog />
      <BackgroundTasks />
      <SaveWarning />
    </>
  );
}

function Library({ hidden }: { hidden: boolean }) {
  const [route, setRoute] = useState<Route>({ view: 'library', folderId: null });
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 900);
  // Beside the notes when the iPad lies flat; over them when upright, so closed until asked for.
  useEffect(() => {
    const upright = window.matchMedia('(max-width: 900px)');
    const onTurn = () => setSidebarOpen(!upright.matches);
    upright.addEventListener('change', onTurn);
    return () => upright.removeEventListener('change', onTurn);
  }, []);

  // Where hidden notes were left is forgotten when they close.
  useEffect(() => () => forgetHiddenPlaces(), []);

  const canSplit = !hidden && !isPhone();
  const onOpening = async (id: string): Promise<boolean> => {
    if (await isBeingHidden(id)) {
      tell('This notebook is being encrypted and cannot be opened now.');
      return false;
    }
    void markOpened(db, id);
    return true;
  };
  const openNotebook = async (id: string, pageId?: string, beside?: string) => {
    if (!(await onOpening(id)) || (beside && !(await onOpening(beside)))) return;
    setRoute((from) => ({ view: 'notebook', id, pageId, beside, from: from.view === 'notebook' ? from.from : from }));
  };

  if (route.view === 'notebook') {
    return <NotebookScreen notebookId={route.id} pageId={route.pageId} beside={route.beside} canSplit={canSplit} onOpening={onOpening} onClose={() => setRoute(route.from)} />;
  }

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : ''}`}>
      <Sidebar
        hidden={hidden}
        route={route}
        onClose={() => setSidebarOpen(false)}
        onNavigate={(r) => {
          setRoute(r);
          if (window.innerWidth <= 900) setSidebarOpen(false);
        }}
      />
      <main className="main">
        <LibraryView
          route={route}
          onNavigate={setRoute}
          onOpenNotebook={openNotebook}
          onOpenPair={canSplit ? (first, second) => void openNotebook(first, undefined, second) : undefined}
          onToggleSidebar={() => setSidebarOpen((o) => !o)}
          sidebarOpen={sidebarOpen}
        />
      </main>
      {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}
    </div>
  );
}
