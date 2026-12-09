// The sidebar redraws only when the posted view differs from the last one drawn: a redraw replaces the rows, which
// can swallow a click in progress and clear a text selection, and the extension re-posts every few seconds.

export const viewKey = (view: unknown): string => JSON.stringify(view);

export const sameView = (lastKey: string | undefined, view: unknown): boolean =>
  lastKey !== undefined && lastKey === viewKey(view);

/**
 * Draws each posted view unless it equals the last one drawn. A view is remembered only after its draw returns, so a
 * draw that throws is tried again on the next post instead of leaving the page broken until the view changes.
 */
export function redrawer(): (view: unknown, draw: () => void) => boolean {
  let last: string | undefined;
  return (view, draw) => {
    if (sameView(last, view)) return false;
    const key = viewKey(view);
    draw();
    last = key;
    return true;
  };
}
