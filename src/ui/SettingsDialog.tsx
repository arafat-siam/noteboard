import { tell } from './ask';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from '../db/db';
import { storageState, type StorageState } from '../db/storage';
import { formatBytes } from '../sync/account';
import { LAST_BACKUP } from './BackupNotice';
import { importBackup } from '../export/exporters';
import { SecurityDialog } from '../security/SecurityDialog';
import { CustomizeToolbar } from './CustomizeToolbar';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { SaveCopy } from './SaveCopy';
import { act } from './useLibrary';
import { ProblemReport } from './ProblemReport';
import { useTheme, type ThemeChoice } from './theme';
import { applyUpdate, checkForUpdate } from './updates';
import { APP_VERSION } from '../version';

/** The last backup, and what the browser says about its storage. */
function StorageInfo() {
  const last = useLiveQuery(() => db.getMeta<number>(LAST_BACKUP), []);
  const [state, setState] = useState<StorageState | null>(null);
  useEffect(() => void storageState().then(setState), []);
  return (
    <p className="settings-hint">
      {last ? `Last backup: ${new Date(last).toLocaleDateString(undefined, { dateStyle: 'medium' })}. ` : 'No backup has been made on this device yet. '}
      {state?.used != null && `Noteboard uses ${formatBytes(state.used)} here${state.free !== null ? `, and ${formatBytes(state.free)} are available` : ''}. `}
      {state?.kept === true && 'The browser keeps these notes until you delete them.'}
      {state?.kept === false && 'The browser may clear these notes when the device runs out of space, so keep a copy in Google Drive or a backup.'}
    </p>
  );
}

/** App settings: appearance, security, backups. */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [theme, setTheme] = useTheme();
  const [securityOpen, setSecurityOpen] = useState(false);
  const [toolbarOpen, setToolbarOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [update, setUpdate] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  if (securityOpen) return <SecurityDialog onClose={() => setSecurityOpen(false)} />;

  if (toolbarOpen) return <CustomizeToolbar onClose={() => setToolbarOpen(false)} />;

  if (reportOpen) return <ProblemReport onClose={() => setReportOpen(false)} />;

  const lookForUpdate = async () => {
    setUpdate('Looking for a new version.');
    const found = await checkForUpdate();
    if (found === 'ready') void applyUpdate();
    else setUpdate(found === 'current' ? 'This is the latest version.' : 'Noteboard could not look for a new version now. Please try again when you are online.');
  };

  const themes: { value: ThemeChoice; label: string; icon: 'display' | 'sun' | 'moon' }[] = [
    { value: 'system', label: 'Automatic', icon: 'display' },
    { value: 'light', label: 'Light', icon: 'sun' },
    { value: 'dark', label: 'Dark', icon: 'moon' },
  ];

  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="settings">
        <section>
          <div className="field-label">Appearance</div>
          <div className="theme-choices" role="radiogroup" aria-label="Appearance">
            {themes.map((t) => (
              <button key={t.value} role="radio" aria-checked={theme === t.value} className={`theme-choice ${theme === t.value ? 'on' : ''}`} onClick={() => setTheme(t.value)}>
                <span className={`theme-preview ${t.value}`}>
                  <Icon name={t.icon} size={20} />
                </span>
                {t.label}
              </button>
            ))}
          </div>
          <p className="settings-hint">Automatic matches the iPad's appearance setting. Pages remain white so ink colours display accurately.</p>
        </section>

        <section>
          <div className="field-label">Toolbar</div>
          <div className="menu-list">
            <button onClick={() => setToolbarOpen(true)}>
              <Icon name="sliders" size={18} /> Customize toolbar
            </button>
          </div>
        </section>

        <section>
          <div className="field-label">Security</div>
          <div className="menu-list">
            <button onClick={() => setSecurityOpen(true)}>
              <Icon name="shield" size={18} /> Passcode and lock
            </button>
          </div>
        </section>

        <section>
          <div className="field-label">Backup</div>
          <div className="menu-list">
            <SaveCopy kind="backup" label="Export a full backup" className="" />
            <button onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={18} /> Restore from a backup
            </button>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void act(async () => tell(`Imported ${await importBackup(db, file)} items.`, 'Backup restored'));
            }}
          />
          <StorageInfo />
          <p className="settings-hint">A backup holds your notes with their PDFs, pictures and recordings. Restoring merges the backup into your library. Nothing you have now is overwritten.</p>
        </section>

        <section>
          <div className="field-label">About</div>
          <div className="menu-list">
            <button onClick={() => void lookForUpdate()}>
              <Icon name="download" size={18} /> Check for updates
            </button>
            <button onClick={() => setReportOpen(true)}>
              <Icon name="warning" size={18} /> Report a problem
            </button>
          </div>
          <p className="settings-hint" role="status">
            {update || `Version ${APP_VERSION}`}
          </p>
        </section>
      </div>
      <div className="modal-actions">
        <button className="primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
