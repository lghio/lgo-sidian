// Liens sortants et mentions non liées (volets inspirés d’Obsidian, sous les liens entrants).
import { t } from './i18n.js';

/** Libellé d’un lien sortant : nom de la note résolue (sans `.md`), sinon la cible écrite. */
export function outgoingLabel({ target, path, kind }) {
  if (!path) return target;
  const name = path.split('/').pop();
  return kind === 'note' ? name.replace(/\.md$/i, '') : name;
}

/** Extrait autour d’une mention : `snippetStart` est en unités UTF-16 (index JS). */
export function mentionParts({ snippet, snippetStart, text }) {
  const start = Math.max(0, Math.min(snippetStart, snippet.length));
  const end = Math.min(snippet.length, start + text.length);
  return { before: snippet.slice(0, start), match: snippet.slice(start, end), after: snippet.slice(end) };
}

/** Regroupe les mentions par note source en conservant l’ordre du cœur. */
export function groupMentions(mentions) {
  const groups = new Map();
  for (const mention of mentions) {
    if (!groups.has(mention.source)) groups.set(mention.source, []);
    groups.get(mention.source).push(mention);
  }
  return [...groups].map(([source, items]) => ({ source, items }));
}

function createPane({ status, list, count }) {
  let generation = 0;
  let statusKey = '';
  const setStatus = (key) => {
    statusKey = key;
    status.textContent = key ? t(key) : '';
  };
  const setCount = (value) => { if (count) count.textContent = value === undefined ? '' : `(${value})`; };
  return {
    begin(isCurrent) {
      const token = ++generation;
      list.replaceChildren();
      setCount();
      return () => token === generation && isCurrent();
    },
    setStatus,
    setCount,
    refreshLanguage: () => setStatus(statusKey),
  };
}

export function initOutgoingLinks({ status, list, count, getOutgoing, onOpen }) {
  const pane = createPane({ status, list, count });

  async function refresh(source, rootPath, isCurrent = () => true) {
    const accepts = pane.begin(isCurrent);
    if (!source) return void pane.setStatus('');
    pane.setStatus('outgoingLoading');
    try {
      const links = await getOutgoing(source, rootPath);
      if (!accepts()) return;
      pane.setCount(links.length);
      pane.setStatus(links.length ? '' : 'outgoingEmpty');
      const doc = list.ownerDocument;
      for (const link of links) {
        const item = doc.createElement('li');
        const label = outgoingLabel(link);
        const suffix = link.count > 1 ? ` ×${link.count}` : '';
        if (link.path) {
          const button = doc.createElement('button');
          button.type = 'button';
          button.title = link.path;
          button.append(label + suffix);
          button.addEventListener('click', (event) => {
            if (accepts()) void onOpen(link, { newTab: Boolean(event.ctrlKey || event.metaKey) });
          });
          item.append(button);
        } else {
          const span = doc.createElement('span');
          span.className = 'link-unresolved';
          span.title = t('outgoingUnresolved');
          span.append(label + suffix);
          item.append(span);
        }
        list.append(item);
      }
    } catch {
      if (accepts()) pane.setStatus('outgoingError');
    }
  }

  return { refresh, refreshLanguage: pane.refreshLanguage };
}

/**
 * Mentions non liées : calculées seulement quand la section est dépliée
 * (balayage du vault), comme Obsidian. `onLink(mention, target)` → booléen.
 */
export function initUnlinkedMentions({ section, status, list, count, getMentions, onOpen, onLink }) {
  const pane = createPane({ status, list, count });
  let request = null;

  async function load() {
    const { target, rootPath, isCurrent } = request;
    const accepts = pane.begin(isCurrent);
    pane.setStatus('mentionsLoading');
    try {
      const { mentions, truncated } = await getMentions(target, rootPath);
      if (!accepts()) return;
      pane.setCount(truncated ? `${mentions.length}+` : mentions.length);
      pane.setStatus(!mentions.length ? 'mentionsEmpty' : truncated ? 'mentionsTruncated' : '');
      const doc = list.ownerDocument;
      for (const { source, items } of groupMentions(mentions)) {
        const group = doc.createElement('li');
        const heading = doc.createElement('button');
        heading.type = 'button';
        heading.className = 'mention-source';
        heading.append(source);
        heading.addEventListener('click', () => { if (accepts()) void onOpen(source, items[0].line); });
        const entries = doc.createElement('ul');
        for (const mention of items) {
          const entry = doc.createElement('li');
          entry.className = 'mention-item';
          const open = doc.createElement('button');
          open.type = 'button';
          open.className = 'mention-snippet';
          const { before, match, after } = mentionParts(mention);
          const mark = doc.createElement('mark');
          mark.append(match);
          open.append(before, mark, after);
          open.title = `${t('backlinkLine')} ${mention.line}`;
          open.addEventListener('click', () => { if (accepts()) void onOpen(source, mention.line); });
          const link = doc.createElement('button');
          link.type = 'button';
          link.className = 'btn mention-link';
          link.dataset.label = `${mention.text} (${source}, {line} ${mention.line})`;
          labelLinkButton(link);
          link.addEventListener('click', async () => {
            if (!accepts() || link.disabled) return;
            link.disabled = true;
            try {
              if (!await onLink(mention, target)) link.disabled = false;
            } catch {
              link.disabled = false;
            }
          });
          entry.append(open, link);
          entries.append(entry);
        }
        group.append(heading, entries);
        list.append(group);
      }
    } catch {
      if (accepts()) pane.setStatus('mentionsError');
    }
  }

  function refresh(target, rootPath, isCurrent = () => true) {
    request = target ? { target, rootPath, isCurrent } : null;
    if (!request) {
      pane.begin(() => false);
      pane.setStatus('');
      return Promise.resolve();
    }
    if (!section.open) {
      // Résultats périmés effacés ; recalcul à l’ouverture de la section.
      pane.begin(() => false);
      pane.setStatus('');
      return Promise.resolve();
    }
    return load();
  }

  section.addEventListener('toggle', () => {
    if (section.open && request) void load();
  });

  return {
    refresh,
    refreshLanguage() {
      pane.refreshLanguage();
      list.querySelectorAll('.mention-link').forEach(labelLinkButton);
    },
  };
}

function labelLinkButton(button) {
  button.textContent = t('mentionLink');
  button.setAttribute('aria-label',
    `${t('mentionLink')} : ${button.dataset.label.replace('{line}', t('backlinkLine'))}`);
}
