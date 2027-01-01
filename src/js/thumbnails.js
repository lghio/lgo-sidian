// Miniatures paresseuses partagées (vue latérale « Diagrammes », Dashboard) :
// IntersectionObserver + file séquentielle limitée aux vignettes encore visibles,
// cache d'URL blob (révoquées à l'élagage / au changement de vault) et icône de
// repli si la lecture ou le décodage échoue. Aucune lecture tant qu'une vignette
// n'approche pas de la zone visible : rien n'est lu au chargement du Dashboard.

/** Au-delà, pas de lecture pour une vignette (icône de repli) : protège la mémoire. */
export const THUMBNAIL_MAX_BYTES = 16 * 1024 * 1024;

/** Images lisibles par readAttachment (attachments.js) et décodables par le WebView ; les autres gardent l'icône. */
export const THUMBNAIL_IMAGE_EXTENSIONS = Object.freeze(['bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp']);

/** Clé de cache : chemin + date + taille → une modification invalide la vignette. */
export function thumbnailKey({ relativePath, modifiedAt = '', sizeBytes = '' }) {
  return `${relativePath}\u0000${modifiedAt ?? ''}\u0000${sizeBytes ?? ''}`;
}

/** Une pièce jointe image lisible et raisonnable ? (kind attachment, extension décodable, taille bornée). */
export function canThumbnail(file, maxBytes = THUMBNAIL_MAX_BYTES) {
  if (!file || file.kind !== 'attachment' || typeof file.relativePath !== 'string') return false;
  const dot = file.relativePath.lastIndexOf('.');
  const extension = dot > 0 ? file.relativePath.slice(dot + 1).toLowerCase() : '';
  if (!THUMBNAIL_IMAGE_EXTENSIONS.includes(extension)) return false;
  return !(Number.isFinite(file.sizeBytes) && file.sizeBytes > maxBytes);
}

/**
 * `load(source)` → Blob | null (source : { key, … } fourni à `attach`).
 * `getScope()` (ex. racine du vault) : un résultat arrivé après un changement est jeté.
 */
export function createThumbnailLoader({
  load, getScope = () => '', observerRoot = null, rootMargin = '160px', maxEntries = 400,
  doc = globalThis.document, urls = globalThis.URL, Observer = globalThis.IntersectionObserver,
}) {
  const cache = new Map(); // key → { url } | { failed: true }
  const visible = new Set();
  const queue = [];
  let pumping = false;
  let generation = 0;
  const observer = typeof Observer === 'function'
    ? new Observer((records) => {
      for (const record of records) {
        if (record.isIntersecting) {
          visible.add(record.target);
          enqueue(record.target);
        } else visible.delete(record.target);
      }
    }, { root: observerRoot, rootMargin })
    : null;

  function drop(key) {
    const cached = cache.get(key);
    if (cached?.url) urls.revokeObjectURL(cached.url);
    cache.delete(key);
  }

  function remember(key, cached) {
    drop(key);
    cache.set(key, cached);
    // Les plus anciennes d'abord (ordre d'insertion de Map).
    while (cache.size > maxEntries) drop(cache.keys().next().value);
  }

  function enqueue(host) {
    if (!host.isConnected || host.dataset.state !== 'pending' || queue.includes(host)) return;
    queue.push(host);
    void pump();
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const host = queue.shift();
        if (!host.isConnected || !visible.has(host) || host.dataset.state !== 'pending') continue;
        await loadHost(host);
      }
    } finally {
      pumping = false;
    }
  }

  async function loadHost(host) {
    const { source } = host;
    const scope = getScope();
    const mine = generation;
    let cached = cache.get(source.key);
    if (!cached) {
      try {
        const blob = await load(source);
        cached = blob ? { url: urls.createObjectURL(blob) } : { failed: true };
      } catch {
        cached = { failed: true };
      }
      if (mine !== generation || scope !== getScope()) {
        if (cached.url) urls.revokeObjectURL(cached.url);
        return;
      }
      remember(source.key, cached);
    }
    paint(host, cached);
  }

  function paint(host, cached) {
    if (!host.isConnected) return;
    host.dataset.state = cached.url ? 'ready' : 'fallback';
    if (!cached.url) return;
    const fallback = [...(host.childNodes ?? host.children ?? [])];
    const img = doc.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.draggable = false;
    // Format non décodable ou fichier corrompu : retour à l'icône, plus de nouvel essai.
    img.addEventListener('error', () => {
      if (cache.get(host.source?.key) === cached) remember(host.source.key, { failed: true });
      host.dataset.state = 'fallback';
      host.replaceChildren(...fallback);
    }, { once: true });
    img.src = cached.url;
    host.replaceChildren(img);
  }

  /** Prépare `host` (contenant déjà l'icône de repli) pour `source` ; `null`/type icon = repli. */
  function attach(host, source) {
    host.source = source;
    host.dataset.thumb = '';
    if (!source || source.type === 'icon') host.dataset.state = 'fallback';
    else if (cache.has(source.key)) paint(host, cache.get(source.key));
    else {
      host.dataset.state = 'pending';
      if (observer) observer.observe(host);
      else { visible.add(host); enqueue(host); }
    }
    return host;
  }

  /** Conteneur re-rendu ou masqué : plus d'observation ni de lecture en attente. */
  function detach(container) {
    for (const host of container?.querySelectorAll?.('[data-thumb]') ?? []) observer?.unobserve(host);
    visible.clear();
    queue.length = 0;
  }

  /** Garde seulement les clés encore présentes (catalogue relu). */
  function prune(liveKeys) {
    const live = liveKeys instanceof Set ? liveKeys : new Set(liveKeys);
    for (const key of [...cache.keys()]) if (!live.has(key)) drop(key);
  }

  /** Changement de vault : tout est jeté, y compris les lectures en vol. */
  function reset() {
    generation += 1;
    visible.clear();
    queue.length = 0;
    for (const key of [...cache.keys()]) drop(key);
  }

  return { attach, detach, prune, reset, has: (key) => cache.has(key), get size() { return cache.size; } };
}
