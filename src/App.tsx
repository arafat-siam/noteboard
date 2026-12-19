import { useEffect, useState } from 'react';
import { db, mainDb } from './db/db';
import { markOpened, purgeExpiredTrash } from './db/library';
import { removeHiddenInk } from './hidden/transfer';
import { cleanUpOffline } from './sync/cleanup';
import { sync } from './sync/instance';
import { startIndexer } from './search/indexer';
import { isBeingHidden, useHiddenState } from './hidden';
import { Sidebar } from './ui/Sidebar';
import { LibraryView } from './ui/LibraryView';
import { NotebookEditor } from './ui/NotebookEditor';
import { AccountChoice } from './ui/AccountDialogs';
import { BackgroundTasks } from './ui/BackgroundTasks';
import { FreeSpaceDialog } from './ui/FreeSpaceDialog';

export type Route =
  | { view: 'library'; folderId: string | null }
  | { view: 'favorites' }
  | { view: 'recents' }
  | { view: 'trash' }
  | { view: 'tag'; tag: string }
  | { view: 'notebook'; id: string; from: Route; pageId?: string };

export function App() {
  const hidden = useHiddenState();

  useEffect(() => {
    void purgeExpiredTrash(mainDb)
      .then(() => cleanUpOffline(mainDb))
      .catch(() => undefined);
    void removeHiddenInk(mainDb, sync.whenQuiet).catch(() => undefined);
    const stopSync = sync.start();
    const stopIndex = startIndexer();
    return () => {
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

  const openNotebook = async (id: string, pageId?: string) => {
    if (await isBeingHidden(id)) {
      alert('This notebook is being encrypted and cannot be opened now.');
      return;
    }
    void markOpened(db, id);
    setRoute((from) => ({ view: 'notebook', id, pageId, from: from.view === 'notebook' ? from.from : from }));
  };

  if (route.view === 'notebook') {
    return <NotebookEditor key={route.id} notebookId={route.id} initialPageId={route.pageId} onClose={() => setRoute(route.from)} onOpenNotebook={openNotebook} />;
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
          onToggleSidebar={() => setSidebarOpen((o) => !o)}
          sidebarOpen={sidebarOpen}
        />
      </main>
      {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}
    </div>
  );
}
