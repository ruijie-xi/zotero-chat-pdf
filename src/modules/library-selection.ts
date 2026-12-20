/** Zotero 10 allows multiple selections. An ambiguous target grants no automatic access. */
export function librarySelection(pane: any) {
  const libraries = pane?.getSelectedLibraryIDs?.();
  const collections = pane?.getSelectedCollections?.();
  const collection = collections == null ? pane?.getSelectedCollection?.()
    : collections.length === 1 ? collections[0] : undefined;
  const libraryID = libraries == null ? pane?.getSelectedLibraryID?.() || collection?.libraryID
    : libraries.length === 1 ? libraries[0] : undefined;
  return { libraryID, collection: collection?.libraryID == null || collection.libraryID === libraryID ? collection : undefined };
}
