/** Absolute path of a vault entry, using the separator style of the vault root. */
export function absoluteVaultPath(root, relativePath) {
  if (!root) return '';
  const base = root.replace(/^\\\\\?\\(?!UNC\\)/, '').replace(/[\\/]+$/, '');
  const separator = /^[A-Za-z]:|^\\\\/.test(base) || (base.includes('\\') && !base.includes('/')) ? '\\' : '/';
  if (!relativePath) return base;
  return `${base}${separator}${relativePath.split('/').join(separator)}`;
}

/** Writes plain text to the clipboard, with a fallback for non-secure web contexts. */
export async function copyText(text, { navigator: nav = globalThis.navigator, document: doc = globalThis.document } = {}) {
  try {
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch { /* Fall back below (HTTP on the LAN has no async clipboard). */ }
  if (!doc?.body) return false;
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  doc.body.append(area);
  area.select();
  try {
    return doc.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
