import { t } from './i18n.js';

export function initBacklinks({ panel, status, list, count, getBacklinks, onOpen }) {
  let generation = 0;
  let statusKey = '';

  function setStatus(key) {
    statusKey = key;
    status.textContent = key ? t(key) : '';
  }

  async function refresh(target, rootPath, isCurrent) {
    const token = ++generation;
    panel.hidden = !target;
    list.replaceChildren();
    if (count) count.textContent = '';
    if (!target) {
      setStatus('');
      return;
    }
    const accepts = () => token === generation && isCurrent();
    setStatus('backlinksLoading');
    try {
      const links = await getBacklinks(target, rootPath);
      if (!accepts()) return;
      if (count) count.textContent = `(${links.length})`;
      setStatus(links.length ? '' : 'backlinksEmpty');
      const doc = list.ownerDocument;
      for (const { source, line, alias } of links) {
        const item = doc.createElement('li');
        const button = doc.createElement('button');
        button.type = 'button';
        const lineText = doc.createElement('span');
        lineText.dataset.i18n = 'backlinkLine';
        lineText.textContent = t('backlinkLine');
        button.append(`${source} · `, lineText, ` ${line}${alias ? ` · ${alias}` : ''}`);
        button.addEventListener('click', () => { if (accepts()) void onOpen(source, line); });
        item.append(button);
        list.append(item);
      }
    } catch {
      if (accepts()) setStatus('backlinksError');
    }
  }

  return { refresh, refreshLanguage: () => setStatus(statusKey) };
}
