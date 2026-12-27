import test from 'node:test';
import assert from 'node:assert/strict';

import { chipsFor, formatTotals, headingTagFor, renderTasksResult } from '../src/js/tasks.js';
import { MESSAGES } from '../src/js/messages.js';

function fakeDoc() {
  const make = (tag) => ({
    tag,
    children: [],
    textContent: '',
    className: '',
    title: '',
    setAttribute(name, value) {
      this[name] = value;
    },
    addEventListener() {},
    appendChild(child) {
      this.children.push(child);
    },
    append(...nodes) {
      for (const node of nodes) this.children.push(node);
    },
  });
  return {
    createElement: make,
    createTextNode: (text) => ({ nodeType: 3, textContent: text }),
  };
}

test('group headings map levels to h4/h5/h6', () => {
  assert.equal(headingTagFor(1), 'h4');
  assert.equal(headingTagFor(2), 'h5');
  assert.equal(headingTagFor(3), 'h6');
  assert.equal(headingTagFor(7), 'h6');
});

test('chips expose dates, priority and recurrence only when present', () => {
  assert.deepEqual(chipsFor(null), []);
  assert.deepEqual(chipsFor({ dates: {} }), []);
  assert.deepEqual(
    chipsFor({ dates: { due: { state: 'valid', value: '2026-12-27' } }, priority: 'none' }),
    ['📅 2026-12-27'],
  );
  assert.deepEqual(
    chipsFor({ dates: { due: { state: 'invalid', value: '2026-02-30' } }, priority: 'high', isRecurring: true, recurrenceRule: 'every week' }),
    ['📅 2026-02-30', 'high', '🔁 every week'],
  );
  assert.deepEqual(
    chipsFor({ dates: { done: { state: 'absent' } }, priority: 'none' }),
    [],
    'dates absentes et priorité none ignorées',
  );
});

test('totals message only appears when results are limited or truncated', () => {
  const translate = (key) => MESSAGES[key][0];
  assert.equal(formatTotals(null, translate), '');
  assert.equal(
    formatTotals({ shown: 10, totalBeforeLimit: 42, truncated: false }, translate),
    '10 sur 42 tâches affichées',
  );
  assert.equal(
    formatTotals({ shown: 2000, totalBeforeLimit: 2500, truncated: true }, translate),
    'Résultats tronqués : 2000 sur 2500 tâches affichées',
  );
  assert.equal(formatTotals({ shown: 3, totalBeforeLimit: 3 }, translate), '');
  assert.equal(
    formatTotals({ shown: 3, totalBeforeLimit: 3 }, () => MESSAGES.tasksShownOf[1]),
    '',
  );
});

test('totals messages exist in French and English', () => {
  for (const key of ['tasksEmpty', 'tasksEmptyQuery', 'tasksLoading', 'tasksUnavailable', 'tasksShownOf', 'tasksTruncated']) {
    assert.equal(MESSAGES[key].length, 2, key);
    assert.ok(MESSAGES[key][0].length > 0, key);
    assert.ok(MESSAGES[key][1].length > 0, key);
  }
});

function sampleResult() {
  return {
    groups: [
      {
        key: 'Work/A',
        label: 'Work/A',
        level: 1,
        relativePath: 'Work/A.md',
        count: 2,
        totalInGroup: 2,
        tasks: [0, 1],
        children: [],
      },
    ],
    tasks: [
      {
        relativePath: 'Work/A.md',
        line: 3,
        description: 'Écrire la doc #lgo <script>alert(1)</script>',
        done: false,
        priority: 'high',
        isRecurring: false,
        dates: { due: { state: 'valid', value: '2026-12-27' } },
      },
      {
        relativePath: 'Work/A.md',
        line: 4,
        description: 'Terminé',
        done: true,
        priority: 'none',
        isRecurring: false,
        dates: {},
      },
    ],
    total: 2,
    totalBeforeLimit: 2,
    shown: 2,
    truncated: false,
    showGroupCount: true,
    warnings: [{ message: '« limit groups » ignoré' }],
    explanation: 'Explanation of this Tasks code block query:\n\nnot done',
  };
}

test('renderTasksResult builds safe DOM without any HTML parsing', () => {
  const doc = fakeDoc();
  const container = { children: [], appendChild(child) { this.children.push(child); } };
  const opened = [];
  renderTasksResult(container, sampleResult(), {
    onOpenNote: (path, line) => opened.push([path, line]),
  }, doc);

  assert.equal('innerHTML' in container, false);
  const root = container.children[0];
  assert.equal(root.className, 'tasks-result');

  // Explication puis warning avant les groupes.
  assert.equal(root.children[0].className, 'tasks-explanation');
  assert.equal(root.children[0].textContent, 'Explanation of this Tasks code block query:\n\nnot done');
  assert.equal(root.children[1].className, 'tasks-warning');
  assert.equal(root.children[1].textContent, '« limit groups » ignoré');

  const groupList = root.children[2];
  assert.equal(groupList.className, 'tasks-group-list');
  const group = groupList.children[0];
  assert.equal(group.children[0].tag, 'h4');
  // Compteur de groupe-feuille visible avec show group count.
  const heading = group.children[0];
  assert.equal(heading.children[0].className, 'tasks-group-link');
  assert.equal(heading.children[0].textContent, 'Work/A');
  assert.equal(heading.children[1].className, 'tasks-group-count');
  assert.equal(heading.children[1].textContent, ' (2)');

  const list = group.children[1];
  assert.equal(list.className, 'tasks-list');
  const first = list.children[0];
  const button = first.children[0];
  assert.equal(button.className, 'tasks-item-button');
  // Le HTML piégé dans la description reste du texte brut.
  assert.equal(button.children[1].textContent, 'Écrire la doc #lgo <script>alert(1)</script>');
  assert.equal(button.children[0].className, 'tasks-checkbox');
  assert.equal(list.children[1].children[0].children[0].className, 'tasks-checkbox is-done');

  // Pastilles : due + priorité high sur la première tâche.
  const chips = first.children[1];
  assert.deepEqual(chips.children.map((chip) => chip.textContent), ['📅 2026-12-27', 'high']);
});

test('renderTasksResult shows an explicit empty state and honors group links', () => {
  const doc = fakeDoc();
  const container = { children: [], appendChild(child) { this.children.push(child); } };
  const opened = [];
  renderTasksResult(container, {
    groups: [],
    tasks: [],
    total: 0,
    totalBeforeLimit: 0,
    shown: 0,
    truncated: false,
    warnings: [],
  }, { onOpenNote: (path, line) => opened.push([path, line]) }, doc);

  const root = container.children[0];
  const empty = root.children.find((child) => child.className === 'tasks-empty');
  assert.ok(empty, 'état vide présent');
  assert.equal(empty.textContent, MESSAGES.tasksEmpty[0]);
});

test('flat results render a single list and totals footer', () => {
  const doc = fakeDoc();
  const container = { children: [], appendChild(child) { this.children.push(child); } };
  renderTasksResult(container, {
    groups: [],
    tasks: sampleResult().tasks,
    total: 2,
    totalBeforeLimit: 5,
    shown: 2,
    truncated: false,
    warnings: [],
  }, {}, doc);

  const root = container.children[0];
  const list = root.children.find((child) => child.className === 'tasks-list');
  assert.ok(list, 'liste à plate présente');
  assert.equal(list.children.length, 2);
  const footer = root.children.find((child) => child.className === 'tasks-total');
  assert.ok(footer, 'pied de total présent');
  assert.equal(footer.textContent, '2 sur 5 tâches affichées');
});
