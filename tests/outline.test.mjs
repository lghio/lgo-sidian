import test from 'node:test';
import assert from 'node:assert/strict';
import { activeHeadingIndex, cleanHeadingText, extractHeadings, headingDepths, outlineKey } from '../src/js/outline.js';

const simplify = (headings) => headings.map(({ level, text, line }) => [level, text, line]);

test('extractHeadings lists ATX and setext headings with 0-based lines', () => {
  const text = '# Titre\n\nTexte\n\n## Section *une*\n\nSous-titre\n---\n\n###### Six ###\n';
  assert.deepEqual(simplify(extractHeadings(text)), [
    [1, 'Titre', 0],
    [2, 'Section une', 4],
    [2, 'Sous-titre', 6],
    [6, 'Six', 9],
  ]);
});

test('extractHeadings ignores headings in fenced, tilde and indented code blocks', () => {
  const text = [
    '# Avant',
    '```md',
    '# Pas un titre',
    '```',
    '~~~~',
    '## Toujours pas',
    '```',
    '## Encore du code',
    '~~~~',
    '',
    '    # Code indenté',
    '',
    '## Après',
  ].join('\n');
  assert.deepEqual(simplify(extractHeadings(text)), [[1, 'Avant', 0], [2, 'Après', 12]]);
});

test('extractHeadings skips the YAML frontmatter and keeps document line numbers', () => {
  const text = '---\ntitle: Note\n# commentaire: yaml\n---\n# Corps\n';
  assert.deepEqual(simplify(extractHeadings(text)), [[1, 'Corps', 4]]);
  // Frontmatter non fermé : rien n'est masqué ; le `---` final n'est pas un titre setext.
  assert.deepEqual(simplify(extractHeadings('---\n# Visible\n')), [[1, 'Visible', 1]]);
  // CRLF et BOM.
  assert.deepEqual(simplify(extractHeadings('\uFEFF---\r\na: 1\r\n---\r\n## Deux\r\n')), [[2, 'Deux', 3]]);
});

test('extractHeadings ignores quoted/list headings and hashes without space, keeps preview index', () => {
  const text = '#tag\n> # Citation\n- # Liste\n#\n# Vrai [[Note|alias]] `code` [lien](https://x.y)\n';
  const headings = extractHeadings(text);
  assert.deepEqual(simplify(headings), [[1, 'Vrai alias code lien', 4]]);
  assert.equal(headings[0].index, 1, 'empty heading on line 3 still counts for preview <hN> order');
});

test('cleanHeadingText keeps snake_case and plain text', () => {
  assert.equal(cleanHeadingText('**Gras** et _ital_ de snake_case_name'), 'Gras et ital de snake_case_name');
  assert.equal(cleanHeadingText('[[Dossier/Note]]'), 'Dossier/Note');
});

test('activeHeadingIndex, headingDepths and outlineKey', () => {
  const headings = extractHeadings('intro\n## A\ntext\n### B\n## C\n');
  assert.equal(activeHeadingIndex(headings, 0), -1);
  assert.equal(activeHeadingIndex(headings, 1), 0);
  assert.equal(activeHeadingIndex(headings, 2), 0);
  assert.equal(activeHeadingIndex(headings, 3), 1);
  assert.equal(activeHeadingIndex(headings, 99), 2);
  assert.deepEqual(headingDepths(headings), [0, 1, 0]);
  assert.equal(outlineKey(headings), '2:1:A\n3:3:B\n2:4:C');
  assert.deepEqual(extractHeadings(''), []);
});
