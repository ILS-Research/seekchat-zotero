/**
 * The collection selected in the Zotero pane, or undefined. Zotero 11 selects several collections and throws on the
 * old getSelectedCollection(); Zotero 7–10 only have that one. With several selected, the first counts.
 */
export function selectedCollection(pane: any): any {
  if (!pane) return undefined;
  if (typeof pane.getSelectedCollections === 'function') return pane.getSelectedCollections()?.[0] || undefined;
  return pane.getSelectedCollection?.() || undefined;
}

/** The library selected in the Zotero pane, or undefined. Zotero 11: getSelectedLibraryIDs() (first counts). */
export function selectedLibraryID(pane: any): number | undefined {
  if (!pane) return undefined;
  if (typeof pane.getSelectedLibraryIDs === 'function') return pane.getSelectedLibraryIDs()?.[0] ?? undefined;
  const id = pane.getSelectedLibraryID?.();
  return typeof id === 'number' ? id : undefined;
}
