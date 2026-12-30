import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WHATS_NEW } from '../src/js/whatsNew.js';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const compare = (a, b) => {
  const left = SEMVER.exec(a).slice(1).map(Number);
  const right = SEMVER.exec(b).slice(1).map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
};

test('whatsNew entries are well-formed bilingual user notes', () => {
  assert.ok(Array.isArray(WHATS_NEW) && WHATS_NEW.length > 0);
  for (const entry of WHATS_NEW) {
    assert.ok(entry.version === 'unreleased' || SEMVER.test(entry.version), entry.version);
    if (entry.date !== undefined) assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/, entry.version);
    if (entry.version !== 'unreleased') assert.ok(entry.date, `${entry.version} has a date`);
    assert.ok(Array.isArray(entry.items) && entry.items.length > 0, entry.version);
    for (const item of entry.items) {
      for (const language of ['fr', 'en']) {
        assert.equal(typeof item[language], 'string', `${entry.version} ${language}`);
        assert.ok(item[language].trim().length > 0, `${entry.version} ${language}`);
        assert.ok(!item[language].includes('\n'), 'one line per feature');
      }
    }
  }
});

test('whatsNew versions are unique and newest first, with unreleased on top', () => {
  const versions = WHATS_NEW.map((entry) => entry.version);
  assert.equal(new Set(versions).size, versions.length);
  assert.ok(versions.indexOf('unreleased') <= 0, 'unreleased can only be the first entry');
  const released = versions.filter((version) => version !== 'unreleased');
  for (let index = 1; index < released.length; index += 1) {
    assert.ok(compare(released[index - 1], released[index]) > 0, `${released[index - 1]} > ${released[index]}`);
  }
  const dates = WHATS_NEW.filter((entry) => entry.date).map((entry) => entry.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('the package.json version has release notes', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(WHATS_NEW.some((entry) => entry.version === version), version);
});
