// Images du vault dans l'aperçu (Lecture/Split) et le Live Preview.
// Le renderer Rust émet `<img data-vault-asset="chemin" …>` sans `src` ; les octets sont
// lus via readAttachment (invoke Tauri / GET authentifié) puis affichés en URL blob,
// révoquées quand le conteneur est réhydraté ou détruit. Aucun chargement distant.

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp)$/i;
const MAX_IMAGE_SIZE = 10000;
const MAX_CONCURRENT_LOADS = 4;

/** Syntaxe de taille Obsidian : `300` (largeur) ou `300x200` → `{ width, height? }`. */
export function parseImageSize(text) {
  const match = /^\s*(\d{1,5})(?:\s*[xX]\s*(\d{1,5}))?\s*$/.exec(String(text ?? ''));
  if (!match) return null;
  const width = Number(match[1]);
  const height = match[2] === undefined ? undefined : Number(match[2]);
  const valid = (n) => n >= 1 && n <= MAX_IMAGE_SIZE;
  if (!valid(width) || (height !== undefined && !valid(height))) return null;
  return height === undefined ? { width } : { width, height };
}

/**
 * Ligne isolée d'image : `![[img.png|alt|300]]` ou `![alt|300](relatif.png)` (pas d'URL
 * à schéma). Retourne `{ target, alt, width?, height? }` ou `null`. Comme pour les notes
 * intégrées, 4 espaces / une tabulation en tête = code indenté.
 */
export function parseImageEmbed(line) {
  const text = String(line ?? '');
  if (!/^ {0,3}!/.test(text)) return null;
  const trimmed = text.trim();
  let target, label;
  const wiki = /^!\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]*))?\]\]$/.exec(trimmed);
  if (wiki) {
    target = wiki[1].split('#')[0].trim();
    label = wiki[2];
  } else {
    const markdown = /^!\[([^\[\]\r\n]*)\]\(([^()\s]+)\)$/.exec(trimmed);
    if (!markdown || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(markdown[2]) || markdown[2].startsWith('/')) return null;
    target = markdown[2].split('#')[0];
    label = markdown[1];
  }
  if (!target || !IMAGE.test(target)) return null;
  let alt = label?.trim() || undefined;
  let size = alt ? parseImageSize(alt) : null;
  if (size) alt = undefined;
  else if (alt?.includes('|')) {
    const cut = alt.lastIndexOf('|');
    size = parseImageSize(alt.slice(cut + 1));
    if (size) alt = alt.slice(0, cut).trim() || undefined;
  }
  return { target, alt: alt ?? target.split('/').at(-1), ...(size ?? {}) };
}

export function isBlockImageEmbed(line) {
  return parseImageEmbed(line) !== null;
}

/** Révoque les URL blob des images d'un conteneur (réhydraté, remplacé ou détruit). */
export function releaseVaultImages(root) {
  if (!root) return;
  for (const url of root.__vaultImageUrls ?? []) URL.revokeObjectURL(url);
  root.__vaultImageUrls = [];
  root.__vaultImageToken = (root.__vaultImageToken || 0) + 1;
  root.__vaultImageObserver?.disconnect();
  root.__vaultImageObserver = undefined;
}

/**
 * `read(path)` → `{ type, bytes }` (readAttachment) est injecté. Un seul hydrateur borne
 * les lectures concurrentes ; `isCurrent()` écarte les résultats d'une note/vault quittés.
 * Chargement paresseux : seules les images proches de la zone visible sont lues.
 */
export function createVaultImageHydrator({ read, isCurrent: defaultIsCurrent = () => true }) {
  const queue = [];
  let running = 0;

  function pump() {
    while (running < MAX_CONCURRENT_LOADS && queue.length) {
      const job = queue.shift();
      if (!job.valid()) continue;
      running += 1;
      void load(job).finally(() => {
        running -= 1;
        pump();
      });
    }
  }

  async function load({ root, img, valid, onLoad }) {
    try {
      const { type, bytes } = await read(img.dataset.vaultAsset);
      if (!valid()) return;
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      root.__vaultImageUrls.push(url);
      img.addEventListener('load', () => onLoad?.(), { once: true });
      img.src = url;
      img.classList.remove('is-loading');
    } catch {
      if (!valid()) return;
      img.classList.remove('is-loading');
      img.classList.add('is-broken');
      onLoad?.();
    }
  }

  function hydrate(root, isCurrent = defaultIsCurrent, onLoad) {
    if (!root) return;
    releaseVaultImages(root);
    const images = [...root.querySelectorAll('img[data-vault-asset]')];
    if (!images.length) return;
    const token = root.__vaultImageToken;
    const valid = () => root.__vaultImageToken === token && isCurrent();
    const enqueue = (img) => {
      if (img.__vaultImageQueued) return;
      img.__vaultImageQueued = true;
      queue.push({ root, img, valid, onLoad });
      pump();
    };
    for (const img of images) {
      img.__vaultImageQueued = false;
      img.classList.add('is-loading');
    }
    const Observer = (root.ownerDocument || document).defaultView?.IntersectionObserver;
    if (typeof Observer !== 'function') {
      images.forEach(enqueue);
      return;
    }
    const observer = new Observer((records) => {
      for (const record of records) {
        if (!record.isIntersecting) continue;
        observer.unobserve(record.target);
        enqueue(record.target);
      }
    }, { rootMargin: '600px 0px' });
    root.__vaultImageObserver = observer;
    images.forEach((img) => observer.observe(img));
  }

  return { hydrate, release: releaseVaultImages };
}
