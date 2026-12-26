import { useContext } from 'react';
import { NightPages } from './theme';
import { backPictures } from '../ink/paper';
import { BOARD_COLORS, PAPER_COLORS, TEMPLATE_LABELS, templateStyle } from '../ink/templates';
import { describeSize } from '../model/pageSizes';
import type { Page, PaperTemplate } from '../model/types';
import { Modal } from './Dialogs';
import { Icon } from './Icon';
import { MenuItem, MenuSeparator } from './Menu';

/** Templates drawn for a whole page need a larger piece of it to be recognised. */
const SAMPLE = { close: { width: 170, scale: 0.42 }, whole: { width: 250, scale: 0.264 } };
const WHOLE: PaperTemplate[] = ['cornell', 'music', 'isometric'];

function PaperSample({ template, paper }: { template: PaperTemplate; paper: string | undefined }) {
  const { width, scale } = WHOLE.includes(template) ? SAMPLE.whole : SAMPLE.close;
  const night = useContext(NightPages);
  return <span className="paper-sample" style={templateStyle(template, scale, night, { width, height: (width * 4) / 3 }, paper)} />;
}

/** What can be done with one page: its paper, its size, and copying, adding or deleting pages. */
export function PageOptions(props: {
  page: Page;
  index: number;
  total: number;
  onPaper: (template: PaperTemplate) => void;
  onColor: (color: string) => void;
  onSize: () => void;
  /** Change the headings and rows of a template page (missing: not such a page). */
  onEditTemplate?: () => void;
  onInsert: () => void;
  onCopy: () => void;
  /** How many copied pages can be pasted. */
  copied: number;
  onPaste: () => void;
  onCopyTo: () => void;
  onAllPages: () => void;
  onVersions: () => void;
  /** Keep the page as a paper for new pages (missing with the hidden notes, as papers are synced readable). */
  onSavePaper?: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { page } = props;
  const night = useContext(NightPages);
  const color = backPictures(page).length ? '' : (page.paper ?? '#ffffff').toLowerCase();
  const then = (run: () => void) => () => {
    props.onClose();
    run();
  };
  return (
    <Modal title="Page options" onClose={props.onClose}>
      <div className="page-options">
        <span className="page-options-place">
          Page {props.index + 1} of {props.total}
        </span>
        <button className="icon-button page-options-close" aria-label="Close" onClick={props.onClose}>
          <Icon name="close" size={20} />
        </button>
        {/* A PDF page shows the PDF, so it has no paper of its own. */}
        {!page.background && (
          <div className="paper-grid" role="radiogroup" aria-label="Paper">
            {(Object.keys(TEMPLATE_LABELS) as PaperTemplate[]).map((t) => (
              <button key={t} role="radio" aria-checked={page.template === t} className={`paper-choice${page.template === t ? ' on' : ''}`} onClick={then(() => props.onPaper(t))}>
                <PaperSample template={t} paper={page.paper} />
                {TEMPLATE_LABELS[t].split(' ')[0]}
              </button>
            ))}
          </div>
        )}
        {!page.background && (
          <div className="page-colors">
            <span>Colour</span>
            <div className="nb-swatches" role="radiogroup" aria-label="Page colour">
              {[...PAPER_COLORS, ...BOARD_COLORS].map((c) => (
                <button key={c.value} role="radio" aria-checked={c.value === color} aria-label={c.name} title={c.name} className={`nb-swatch paper${c.value === color ? ' on' : ''}`} style={{ background: c.value }} onClick={then(() => props.onColor(c.value))} />
              ))}
            </div>
            {night && <small>This notebook is in night mode, so the light colours are not shown.</small>}
          </div>
        )}
        {props.onEditTemplate && <MenuItem icon="template" label="Edit template" onClick={then(props.onEditTemplate)} />}
        <button className="menu-row" onClick={then(props.onSize)}>
          <Icon name="template" size={18} />
          <span className="menu-row-label">Page size</span>
          <span className="menu-hint">{describeSize(page)}</span>
          <Icon name="chevronRight" size={16} />
        </button>
        <MenuSeparator />
        <MenuItem icon="plus" label="Insert page after" onClick={then(props.onInsert)} />
        <MenuItem icon="copy" label="Copy page" onClick={then(props.onCopy)} />
        {props.copied > 0 && <MenuItem icon="download" label={props.copied > 1 ? `Paste ${props.copied} pages after` : 'Paste page after'} onClick={then(props.onPaste)} />}
        <MenuItem icon="move" label="Copy to another notebook" onClick={then(props.onCopyTo)} />
        <MenuItem icon="pages" label="All pages" onClick={then(props.onAllPages)} />
        {props.onSavePaper && <MenuItem icon="template" label="Save as my paper" onClick={then(props.onSavePaper)} />}
        <MenuItem icon="clock" label="Earlier versions" onClick={then(props.onVersions)} />
        <MenuSeparator />
        <MenuItem icon="trash" label="Delete page" danger disabled={props.total <= 1} onClick={then(props.onDelete)} />
      </div>
    </Modal>
  );
}
