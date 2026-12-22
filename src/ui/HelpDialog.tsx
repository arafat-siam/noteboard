import { useState } from 'react';
import { Modal } from './Dialogs';
import { Icon, type IconName } from './Icon';

/** What the app can do, in the words of its buttons. Keep it true: change it with the feature. */
const TOPICS: { icon: IconName; title: string; rows: [string, string][] }[] = [
  {
    icon: 'pen',
    title: 'Writing',
    rows: [
      ['Change a pen', 'Tap the pen in hand once more: colour, thickness, pen type and line.'],
      ['Straight lines and shapes', 'Draw a shape and keep the Pencil still at the end. It becomes clean, and you can still adjust it.'],
      ['Erase without the eraser', 'Scribble back and forth over handwriting with a pen.'],
      ['Reorder the pens', 'Press a pen in the toolbar and drag it.'],
      ['Quick palette', 'With a Pencil that hovers, keep it still just above the page.'],
    ],
  },
  {
    icon: 'hand',
    title: 'Fingers',
    rows: [
      ['Scroll and zoom', 'One finger scrolls, two fingers zoom.'],
      ['Undo and redo', 'Tap with two fingers to undo, with three to redo.'],
      ['Select', 'Tap writing or a picture with a finger. The lasso selects several things.'],
      ['More on a spot', 'Hold a finger on the page: paste, select all and more.'],
      ['Move with the Pencil', 'Choose the hand tool. The Pencil then moves the page.'],
    ],
  },
  {
    icon: 'lasso',
    title: 'Selected things',
    rows: [
      ['Move, turn, resize', 'Drag the selection, or its handles.'],
      ['Copy', 'Copy, then hold a finger on any page and choose Paste. It works between notebooks.'],
      ['Links', 'Link a selection to a page, another notebook or a website. Tap it with a finger to follow it.'],
      ['Read handwriting', '“Copy as text” reads it with Google Drive.'],
    ],
  },
  {
    icon: 'pages',
    title: 'Pages',
    rows: [
      ['All pages', 'Tap the title at the top left. Drag pages to reorder them.'],
      ['Paper and size', 'Tap “Page options” at a page: paper, size, copy and delete.'],
      ['Earlier versions', 'In “Page options”. Noteboard keeps earlier versions of a page for 30 days on this device.'],
      ['Deleted pages', 'They wait in the Trash of the library for 30 days.'],
      ['Two notebooks', '“Open side by side” in the “…” menu puts a second notebook beside this one.'],
    ],
  },
  {
    icon: 'shapes',
    title: 'More tools',
    rows: [
      ['Tape', 'Cover an answer, and tap it to peek. “Flashcards”, behind the title at the top left, goes through all of them.'],
      ['Ruler and protractor', 'In “…” of the toolbar. Draw along the edge; move them with your fingers.'],
      ['Audio', 'Record while you write, and put pins on the page that play a moment.'],
      ['Your own toolbar', 'Settings, “Customize toolbar”: choose the tools and their order.'],
    ],
  },
  {
    icon: 'folder',
    title: 'Library',
    rows: [
      ['Move things', 'Hold a notebook or folder for a moment, then drag it onto a folder.'],
      ['Menu', 'Hold it longer, or tap “…”: rename, tags, export, share, lock.'],
      ['Search', 'Finds names, tags, typed text, PDF text and, with Google Drive, your handwriting.'],
      ['Several at once', 'Tap “Select”.'],
    ],
  },
  {
    icon: 'cloud',
    title: 'Backup and other devices',
    rows: [
      ['Google Drive', 'Connect it under your account. Notes then sync by themselves, also after working offline.'],
      ['Backup file', 'Settings, “Export a full backup”. Keep it outside this device.'],
      ['Before removing the app', 'Make sure that everything is synced. Removing the icon from the Home Screen can delete the notes on this device.'],
    ],
  },
];

export function HelpDialog({ onClose, onReport }: { onClose: () => void; onReport: () => void }) {
  const [open, setOpen] = useState(0);
  return (
    <Modal title="Help" onClose={onClose}>
      <div className="help">
        {TOPICS.map((t, i) => (
          <section key={t.title}>
            <h3>
              <button aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
                <Icon name={t.icon} size={20} /> <span>{t.title}</span>
                <Icon name={open === i ? 'chevronUp' : 'chevronDown'} size={18} />
              </button>
            </h3>
            {open === i && (
              <dl>
                {t.rows.map(([name, text]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        ))}
      </div>
      <div className="modal-actions">
        <button onClick={onReport}>Report a problem</button>
        <button className="primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
