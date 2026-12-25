let toastTimer = null;

export function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

export function formatDate(rfc3339) {
  if (!rfc3339) return '';
  const d = new Date(rfc3339);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

export function decodeWikiTarget(href) {
  if (!href.startsWith('vault-note:')) return null;
  try {
    return decodeURIComponent(href.slice('vault-note:'.length));
  } catch {
    return href.slice('vault-note:'.length);
  }
}
