// The sidebar redraws only when the posted view differs from the last one drawn: a redraw replaces the rows, which
// can swallow a click in progress and clear a text selection, and the extension re-posts every few seconds.

export const viewKey = (view: unknown): string => JSON.stringify(view);

export const sameView = (lastKey: string | undefined, view: unknown): boolean =>
  lastKey !== undefined && lastKey === viewKey(view);
