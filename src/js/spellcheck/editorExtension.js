import { syntaxTree } from '@codemirror/language';
import { Facet, StateEffect } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { visibleSpellcheckParagraphs } from './markdown.js';

const activeLanguages = Facet.define({ combine: (values) => values[0] ?? [] });
const spellcheckClient = Facet.define({ combine: (values) => values[0] });
const displayResults = StateEffect.define();
const misspelling = Decoration.mark({ class: 'cm-spellcheck-error' });
const DEBOUNCE_MS = 140;
const theme = EditorView.baseTheme({
  '.cm-spellcheck-error': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationColor: 'var(--danger)',
    textUnderlineOffset: '0.16em',
  },
});

// A CodeMirror state switch recreates view plugins, not the editor. Keep the
// dictionaries hot across tabs, with one active request and at most one successor.
export function createSpellcheckClient() {
  let worker;
  let active;
  let queued;
  let serial = 0;
  let failed = false;

  function destroy() {
    worker?.terminate();
    worker = active = queued = undefined;
  }

  function fail() {
    const callbacks = [active, queued];
    failed = true;
    destroy();
    for (const request of callbacks) if (request && !request.cancelled) request.fail();
  }

  function start() {
    if (active || !queued) return;
    active = queued;
    queued = undefined;
    try {
      if (!worker) {
        worker = new Worker(new URL('./check.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
          const current = active;
          if (!current || data.id !== current.serial) return;
          active = undefined;
          if (!current.cancelled) current.receive({ ...data, id: current.payload.id });
          start();
        };
        worker.onerror = worker.onmessageerror = fail;
      }
      worker.postMessage({ ...active.payload, id: active.serial });
    } catch { fail(); }
  }

  return {
    requestsAvailable: () => !failed,
    request(payload, receive, onError) {
      const request = { serial: ++serial, payload, receive, fail: onError, cancelled: false };
      queued = request;
      start();
      return () => {
        request.cancelled = true;
        if (queued === request) queued = undefined;
      };
    },
    destroy,
  };
}

const checker = ViewPlugin.fromClass(class {
  decorations = Decoration.none;
  timer = null;
  cancelRequest = null;
  generation = 0;
  inFlight = null;
  failed = false;

  constructor(view) {
    this.view = view;
    this.schedule();
  }

  get active() {
    return this.view.inView && !this.view.state.readOnly && !this.failed;
  }

  update(update) {
    const active = this.active;
    if (active !== this.wasActive || update.docChanged || update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state) ||
        update.startState.facet(activeLanguages) !== update.state.facet(activeLanguages)) this.schedule();
    for (const { effects } of update.transactions) {
      for (const effect of effects) {
        if (effect.is(displayResults) && effect.value.id === this.generation && active) {
          this.decorations = Decoration.set(effect.value.marks.map(({ from, to }) => misspelling.range(from, to)), true);
        }
      }
    }
  }

  schedule() {
    this.wasActive = this.active;
    this.generation++;
    this.decorations = Decoration.none;
    clearTimeout(this.timer);
    this.timer = this.wasActive ? setTimeout(() => {
      this.timer = null;
      this.request();
    }, DEBOUNCE_MS) : null;
  }

  request() {
    if (!this.active || this.inFlight !== null) return;
    const paragraphs = visibleSpellcheckParagraphs(this.view.state, this.view.visibleRanges);
    if (!paragraphs.length) return;
    const client = this.view.state.facet(spellcheckClient);
    if (!client.requestsAvailable()) return;
    this.inFlight = this.generation;
    this.cancelRequest = client.request({
      id: this.inFlight,
      paragraphs,
      languages: this.view.state.facet(activeLanguages),
    }, (data) => {
      if (data.id !== this.inFlight) return;
      this.inFlight = this.cancelRequest = null;
      if (!data.marks) this.fail();
      else if (data.id === this.generation && this.active) this.view.dispatch({ effects: displayResults.of(data) });
      // If the debounce expired while the worker was busy, send only the newest viewport.
      else if (this.timer === null) this.request();
    }, () => this.fail());
  }

  fail() {
    if (this.failed) return;
    this.failed = true;
    this.destroy();
    console.warn('LGO Sidian: local spellcheck worker or dictionary unavailable.');
  }

  destroy() {
    clearTimeout(this.timer);
    this.cancelRequest?.();
    this.cancelRequest = this.inFlight = null;
  }
}, { decorations: (instance) => instance.decorations });

export function spellcheckExtension(languages, client) {
  return languages.length ? [activeLanguages.of(languages), spellcheckClient.of(client), checker, theme] : [];
}
