import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectedCollection, selectedLibraryID } from '../src/util/zotero-pane';

test('selected collection: Zotero 11 (several, old call throws) and Zotero 7–10 (one)', () => {
  const z11 = { getSelectedCollections: () => [{ id: 1 }, { id: 2 }], getSelectedCollection: () => { throw new Error('removed'); } };
  assert.equal(selectedCollection(z11).id, 1);
  assert.equal(selectedCollection({ getSelectedCollections: () => [] }), undefined);
  assert.equal(selectedCollection({ getSelectedCollection: () => ({ id: 3 }) }).id, 3);
  assert.equal(selectedCollection({ getSelectedCollection: () => false }), undefined);
  assert.equal(selectedCollection(undefined), undefined);
});

test('selected library: Zotero 11 (several, old call throws) and Zotero 7–10 (one)', () => {
  assert.equal(selectedLibraryID({ getSelectedLibraryIDs: () => [5, 6], getSelectedLibraryID: () => { throw new Error('removed'); } }), 5);
  assert.equal(selectedLibraryID({ getSelectedLibraryIDs: () => [] }), undefined);
  assert.equal(selectedLibraryID({ getSelectedLibraryID: () => 1 }), 1);
  assert.equal(selectedLibraryID({ getSelectedLibraryID: () => false }), undefined);
});
