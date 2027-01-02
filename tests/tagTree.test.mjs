import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNode, canIndent, collectIds, countNodes, errorCode, errorKey, filterTagTree, indentNode,
  MAX_TREE_DEPTH, moveNode, newNodeId, normalizeLabel, normalizeTag, normalizeTagQuery, outdentNode, removeNode,
  renameNode, toConfig,
} from '../src/js/tagTree.js';

const n = (id, children = []) => ({ id, label: id.toUpperCase(), tag: id, children });
const ids = (nodes) => nodes.map((node) => (node.children.length ? [node.id, ids(node.children)] : node.id));

test('normalizeTag: # optionnel, minuscules, caractères interdits du cœur', () => {
  assert.equal(normalizeTag(' #Orga/RH '), 'orga/rh');
  assert.equal(normalizeTag('Codir'), 'codir');
  assert.equal(normalizeTag('#Été-2026_x'), 'été-2026_x');
  for (const invalid of ['', '#', '  ', 'a b', 'a,b', '##a', 'a#b', 'a.b', 'x'.repeat(201)]) {
    assert.equal(normalizeTag(invalid), '', JSON.stringify(invalid));
  }
});

test('une combinaison de tags déduplique sans accepter des éléments manquants ou invalides', () => {
  for (const input of ['#p1, #lgo', 'p1 lgo', 'p1, lgo', '  #P1 , Lgo #p1  ']) {
    assert.equal(normalizeTagQuery(input), 'p1,lgo', input);
  }
  for (const invalid of ['p1,', ',p1', 'p1,,lgo', 'p1, #', 'p1, invalide?', `a,${'b'.repeat(199)}`]) {
    assert.equal(normalizeTagQuery(invalid), '', invalid);
  }
});

test('normalizeLabel rogne et refuse vide, trop long ou caractères de contrôle', () => {
  assert.equal(normalizeLabel('  Orga  '), 'Orga');
  assert.equal(normalizeLabel('   '), '');
  assert.equal(normalizeLabel('a\tb'), '');
  assert.equal(normalizeLabel('x'.repeat(121)), '');
});

test('addNode / renameNode / removeNode (enfants promus, sans effet = même référence)', () => {
  let tree = addNode([], { id: 'a', label: 'A', tag: 'a' });
  tree = addNode(tree, { id: 'b', label: 'B', tag: 'b' }, 'a');
  tree = addNode(tree, { id: 'c', label: 'C', tag: 'c' });
  assert.deepEqual(ids(tree), [['a', ['b']], 'c']);
  assert.equal(addNode(tree, { id: 'x', label: 'X', tag: 'x' }, 'absent'), tree);

  const renamed = renameNode(tree, 'b', '  Bravo ');
  assert.equal(renamed[0].children[0].label, 'Bravo');
  assert.equal(tree[0].children[0].label, 'B', 'immutabilité');
  assert.equal(renameNode(renamed, 'b', 'Bravo'), renamed);
  assert.equal(renameNode(renamed, 'b', '  '), renamed);

  assert.deepEqual(ids(removeNode(tree, 'a')), ['b', 'c']);
  assert.deepEqual(ids(removeNode(tree, 'b')), ['a', 'c']);
  assert.equal(removeNode(tree, 'absent'), tree);
});

test('moveNode reste parmi les frères et borne les extrémités', () => {
  const tree = [n('a'), n('b', [n('b1'), n('b2')]), n('c')];
  assert.deepEqual(ids(moveNode(tree, 'c', -1)), ['a', 'c', ['b', ['b1', 'b2']]]);
  assert.deepEqual(ids(moveNode(tree, 'b1', 1)), ['a', ['b', ['b2', 'b1']], 'c']);
  assert.equal(moveNode(tree, 'a', -1), tree);
  assert.equal(moveNode(tree, 'b2', 1), tree);
});

test('indentNode / outdentNode avec profondeur maximale', () => {
  const tree = [n('a'), n('b', [n('b1')]), n('c')];
  assert.equal(canIndent(tree, 'a'), false);
  assert.deepEqual(ids(indentNode(tree, 'b')), [['a', [['b', ['b1']]]], 'c']);
  assert.deepEqual(ids(indentNode(tree, 'c')), ['a', ['b', ['b1', 'c']]]);
  assert.equal(indentNode(tree, 'a'), tree);
  assert.deepEqual(ids(outdentNode(tree, 'b1')), ['a', 'b', 'b1', 'c']);
  assert.equal(outdentNode(tree, 'a'), tree);

  // Chaîne à la profondeur maximale : impossible d'imbriquer davantage.
  let deep = [n('root')];
  let parent = 'root';
  for (let depth = 2; depth <= MAX_TREE_DEPTH; depth++) {
    deep = addNode(deep, { id: `d${depth}`, label: 'D', tag: 'd' }, parent);
    parent = `d${depth}`;
  }
  assert.equal(addNode(deep, { id: 'trop', label: 'T', tag: 't' }, parent), deep);
  const withSibling = [n('first'), ...deep];
  assert.equal(canIndent(withSibling, 'root'), false);
  assert.equal(indentNode(withSibling, 'root'), withSibling);
});

test('ids, comptes, configuration et filtre de la barre latérale', () => {
  const resolved = [{
    id: 'orga', label: 'Orga', tag: 'orga', count: 2,
    notes: [{ relativePath: 'Work/Alpha.md', name: 'Alpha' }, { relativePath: 'Beta.md', name: 'Beta' }],
    children: [{ id: 'codir', label: 'Codir', tag: 'orga/codir', count: 1,
      notes: [{ relativePath: 'Codir/Gamma.md', name: 'Gamma' }], children: [] }],
  }];
  assert.deepEqual([...collectIds(resolved)], ['orga', 'codir']);
  assert.equal(countNodes(resolved), 2);
  assert.deepEqual(toConfig(resolved), {
    version: 1,
    nodes: [{ id: 'orga', label: 'Orga', tag: 'orga', children: [
      { id: 'codir', label: 'Codir', tag: 'orga/codir', children: [] }] }],
  });
  assert.equal(filterTagTree(resolved, '  '), resolved);
  // Correspondance de libellé : toutes les notes du nœud restent.
  assert.equal(filterTagTree(resolved, 'orga')[0].notes.length, 2);
  // Chemin de note : seules les notes qui correspondent, ancêtres conservés.
  const byPath = filterTagTree(resolved, 'gamma');
  assert.equal(byPath[0].notes.length, 0);
  assert.equal(byPath[0].children[0].notes[0].name, 'Gamma');
  assert.deepEqual(filterTagTree(resolved, 'introuvable'), []);
  assert.equal(filterTagTree(resolved, '#codir')[0].children.length, 1);

  const id = newNodeId(new Set(['x']));
  assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
});

test('codes d’erreur stables depuis Tauri (chaîne) ou HTTP (err.code)', () => {
  assert.equal(errorCode('tag_tree_corrupt'), 'tag_tree_corrupt');
  assert.equal(errorCode(Object.assign(new Error('x'), { code: 'invalid_tag_tree' })), 'invalid_tag_tree');
  assert.equal(errorKey('tag_tree_corrupt'), 'tagTreeCorrupt');
  assert.equal(errorKey(new Error('réseau')), 'tagTreeUnavailable');
});
