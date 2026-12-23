import { putEntry, removeEntry, useCollection } from '../db/collections';
import { sync } from '../sync/instance';
import { Icon } from './Icon';

/** The user's own colours, oldest first; without those that a picker shows already. */
export function useFavoriteColors(standard: readonly string[] = []): string[] {
  const known = new Set(standard.map((c) => c.toLowerCase()));
  return useCollection('colors')
    .map((c) => c.id)
    .filter((c) => /^#[0-9a-f]{6}$/.test(c) && !known.has(c));
}

/**
 * Goes at the end of a row of colours: the favourite ones, and a star that keeps the colour in use
 * (or takes it out again). `className` is what the row's other colours have.
 */
export function FavoriteColors(props: {
  standard: readonly string[];
  value: string | undefined;
  onChange: (color: string) => void;
  className: string;
  /** Added to the colour in use. */
  on?: string;
  /** As it looks on the page. */
  shown?: (color: string) => string;
  label?: string;
  disabled?: boolean;
}) {
  const { className, on = 'selected', shown = (c) => c, label = 'Colour' } = props;
  const colors = useFavoriteColors(props.standard);
  const value = props.value?.toLowerCase() ?? '';
  const isFavorite = colors.includes(value);
  const canKeep = /^#[0-9a-f]{6}$/.test(value) && !props.standard.some((c) => c.toLowerCase() === value);
  return (
    <>
      {colors.map((c) => (
        <button key={c} type="button" className={`${className}${c === value ? ` ${on}` : ''}`} style={{ background: shown(c) }} aria-label={`Favourite ${label.toLowerCase()} ${c}`} disabled={props.disabled} onClick={() => props.onChange(c)} />
      ))}
      {canKeep && (
        <button
          type="button"
          className={`${className} favorite-toggle`}
          aria-pressed={isFavorite}
          aria-label={isFavorite ? 'Remove this colour from the favourites' : 'Add this colour to the favourites'}
          title={isFavorite ? 'Remove from favourites' : 'Add to favourites'}
          onClick={() => void (isFavorite ? removeEntry('colors', value) : putEntry('colors', { id: value })).then(() => sync.syncSoon())}
        >
          <Icon name="star" size={17} filled={isFavorite} />
        </button>
      )}
    </>
  );
}
