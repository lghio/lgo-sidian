/** Return a CommonMark link or null. No relative URLs or executable schemes. */
export function externalMarkdownLink(rawUrl, rawLabel = '') {
  const input = rawUrl.trim();
  if (!/^https?:\/\//i.test(input) || /[\u0000-\u0020\u007f\\]/u.test(input)) return null;
  let url;
  try { url = new URL(input); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
  const label = (rawLabel.trim() || input).replace(/\s*\r?\n\s*/g, ' ')
    .replace(/[\\[\]*_`~<>&|]/g, '\\$&');
  const destination = url.href.replace(/[()<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll('&', '&amp;');
  return `[${label}](${destination})`;
}
