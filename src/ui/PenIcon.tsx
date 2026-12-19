import { useId, type ReactNode } from 'react';
import type { BrushKind } from '../ink/brushes';
import { displayColor } from '../ink/inkTheme';

export type PenIconKind = BrushKind | 'highlighter';

/**
 * The pens in the tool tray, standing upright with the tip up (30 × 76; the toolbar shows the top
 * part). All share one construction: flat material colours, one soft light from the left laid over
 * every part, and the pen's own colour at the tip and on the barrel. The other tools are line
 * icons (Icon.tsx).
 */
const STEEL = '#d5d9df';
const STEEL_DARK = '#aab0ba';
const PLASTIC = '#f3f4f6';
const GRAPHITE = '#3b3f46';
const BRASS = '#cfa95c';

export function PenIcon({ kind, color: stored }: { kind: PenIconKind; color: string }) {
  // The colour it writes with on this page: black ink is white on night pages (highlighters do not change).
  const color = kind === 'highlighter' ? stored : displayColor(stored);
  const id = `pen${useId().replace(/[^a-z0-9]/gi, '')}`;
  /** One part: its colour, then the light and shade of something round, then a hairline edge. */
  const part = (d: string, fill: string) => (
    <>
      <path d={d} fill={fill} />
      <path d={d} fill={`url(#${id})`} stroke="rgba(20,24,32,0.22)" strokeWidth="0.5" strokeLinejoin="round" />
    </>
  );
  const line = (d: string, stroke = 'rgba(20,24,32,0.35)', width = 0.7) => <path d={d} fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" />;

  const art: Record<PenIconKind, () => ReactNode> = {
    fountain: () => (
      <>
        {part('M8 38h14v42H8z', GRAPHITE)}
        {part('M11.3 26h7.4l2.3 10H9z', '#2b2e34')}
        {part('M8.4 35.6h13.2v2.8H8.4z', BRASS)}
        {part('M15 3c1 5 4.2 9.4 4.8 15.2L18.7 26h-7.4l-1.1-7.8C10.8 12.4 14 8 15 3z', STEEL)}
        <path d="M15 3c.7 3.4 2.4 6.5 3.6 10h-7.2C12.6 9.5 14.3 6.4 15 3z" fill={color} />
        {line('M15 8v9')}
        <circle cx="15" cy="18" r="1.15" fill="#4a4f58" />
        {part('M8 44h14v4.50H8z', color)}
      </>
    ),
    ballpoint: () => (
      <>
        {part('M8 40h14v40H8z', PLASTIC)}
        {part('M10.6 18h8.80L22 27v13.50H8V27z', color)}
        {line('M9.5 30h11M9.5 33h11M9.5 36h11', 'rgba(255,255,255,0.45)', 0.9)}
        {part('M13.7 7.50h2.60l3.1 10.50h-8.80z', STEEL)}
        {part('M14.2 4.20c0-1 1.6-1 1.6 0l.5 3.30h-2.60z', STEEL_DARK)}
      </>
    ),
    fineliner: () => (
      <>
        {part('M8.5 30h13v50h-13z', PLASTIC)}
        {part('M11.5 16h7l3 10v4.50h-13V26z', GRAPHITE)}
        {part('M13 10h4l1.5 6h-7z', STEEL)}
        <rect x="14.3" y="3.5" width="1.4" height="6.7" rx="0.7" fill={color} />
        {part('M8.5 36h13v6h-13z', color)}
      </>
    ),
    pencil: () => (
      <>
        <path d="M8 24h4.30v56H8z" fill="#f4c04b" />
        <path d="M12.3 24h5.40v56h-5.40z" fill="#eaae2f" />
        <path d="M17.7 24H22v56h-4.30z" fill="#cf9120" />
        {part('M13 10.80h4L22 27.50c-1.4-2-2.9-2-4.3 0-1.7-2.4-3.7-2.4-5.4 0-1.4-2-2.9-2-4.3 0z', '#ecd0a4')}
        {part('M15 3.5 17 10.80h-4z', color)}
      </>
    ),
    brush: () => (
      <>
        {part('M10.6 36h8.80c1.8 9 2.2 18 2 44H8.60c-.2-26 .2-35 2-44z', '#4a3631')}
        {part('M11.3 24h7.40l.9 12h-9.20z', STEEL)}
        {line('M11 28.50h8M10.8 32h8.4')}
        {part('M15 2.50c1.3 5 4.8 8.7 4.8 14 0 3-.6 5.3-1.2 7.50h-7.20c-.6-2.2-1.2-4.5-1.2-7.5 0-5.3 3.5-9 4.8-14z', color)}
      </>
    ),
    marker: () => (
      <>
        {part('M6.5 27c0-1.7 1.3-3 3-3h11c1.7 0 3 1.3 3 3v53h-17z', PLASTIC)}
        {part('M10.8 14h8.40l1.8 10H9z', GRAPHITE)}
        {part('M12 6.80C12 4.4 18 4.4 18 6.80l.7 7.20h-7.40z', color)}
        {part('M6.5 34h17v9h-17z', color)}
      </>
    ),
    calligraphy: () => (
      <>
        {part('M8 38h14v42H8z', '#5b2f3a')}
        {part('M11.3 26h7.40l2.3 10H9z', '#43222b')}
        {part('M8.4 35.60h13.20v2.80H8.40z', BRASS)}
        {part('M10.3 8.5 19.7 4l.6 13-1.6 9h-7.40l-1.6-9z', STEEL)}
        <path d="M10.3 8.5 19.7 4l.2 4.8-9.9 4.70z" fill={color} />
        {part('M12.3 18h5.40v8h-5.40z', BRASS)}
        {part('M8 44h14v4.50H8z', color)}
      </>
    ),
    crayon: () => (
      <>
        {part('M7.5 23h15v57h-15z', color)}
        {part('M13.2 4.50h3.60c.8 0 1.3.5 1.5 1.20L21 23H9l2.7-17.30c.2-.7.7-1.2 1.5-1.20z', color)}
        <path d="M7.5 29h15v51h-15z" fill="rgba(255,255,255,0.38)" />
        {line('M7.5 31.50h15M7.5 34h15', 'rgba(20,24,32,0.45)', 0.9)}
      </>
    ),
    highlighter: () => (
      <>
        {part('M6.5 29c0-1.7 1.3-3 3-3h11c1.7 0 3 1.3 3 3v51h-17z', color)}
        {part('M10.3 16h9.40l1.5 10H8.80z', GRAPHITE)}
        {part('M11.3 9.8 18.7 5.50V16h-7.40z', color)}
        <path d="M6.5 36h17v10h-17z" fill="rgba(255,255,255,0.6)" />
      </>
    ),
  };

  return (
    <svg viewBox="0 0 30 76" aria-hidden="true">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="7" y1="0" x2="23" y2="0">
          <stop offset="0" stopColor="#10141c" stopOpacity="0.2" />
          <stop offset="0.22" stopColor="#fff" stopOpacity="0.12" />
          <stop offset="0.36" stopColor="#fff" stopOpacity="0.5" />
          <stop offset="0.52" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#10141c" stopOpacity="0.3" />
        </linearGradient>
      </defs>
      {art[kind]()}
    </svg>
  );
}
