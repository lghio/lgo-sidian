"""After npm run build: python tests/diagram-grid-browser.py (Playwright Chromium).

Serves only built frontend assets on an ephemeral loopback port. All API traffic
is intercepted with synthetic data; no filesystem vault or server config is used.
"""
import json
import re
from argparse import ArgumentParser
from collections import Counter
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "src-tauri" / "target" / "frontend-dist"
DRAW = "Fixtures/01 Flow.drawio.svg"
SKETCH = "Fixtures/02 Sketch.excalidraw"
PREVIEW = SKETCH + ".svg"
NATIVE = "Fixtures/03 Native.drawio"
MERMAID = "Fixtures/04 Mermaid.md"
STAMP = "2026-01-01T00:00:00Z"
NOTE = {"relativePath": MERMAID, "name": "04 Mermaid", "modifiedAt": STAMP,
        "content": "# Fixture\n\n```MeRmAiD\nflowchart LR\nA[Fixture start] --> B[Fixture end]\n```\n"}
PREFS = {"diagramView.layout": "list", "diagramView.sort": "date",
         "diagramView.reverseSort": "true",
         "diagramView.families": '["mermaid","drawio","excalidraw"]'}


def svg(width, fill):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="40">'
            f'<rect width="{width}" height="40" fill="{fill}"/></svg>')


IMAGES = {DRAW: svg(64, "navy"), PREVIEW: svg(72, "teal")}
ATTACHMENTS = [{"relativePath": path, "name": Path(path).name, "modifiedAt": STAMP,
                "sizeBytes": len(image)} for path, image in IMAGES.items()]
CATALOG = [
    {"relativePath": path, "kind": kind, "modifiedAt": STAMP}
    for path, kind in [(DRAW, "drawioSvg"), (SKETCH, "excalidraw"), (NATIVE, "drawio")]
] + [{"relativePath": MERMAID, "kind": "mermaid", "modifiedAt": STAMP,
      "mermaidBlocks": 1, "mermaidLine": 3}]


class Assets(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        # Never serve an API route or expose a directory listing.
        path = urlsplit(self.path).path
        if path == "/":
            self.path = "/index.html"
        elif path.startswith("/api/") or not Path(self.translate_path(path)).is_file():
            return self.send_error(404)
        super().do_GET()


class Fixture:
    def __init__(self, context, origin):
        self.pending_inventory = []
        self.inventory_released = False
        self.binary_reads = Counter()
        self.catalog_reads = 0
        self.mermaid_reads = 0
        self.unexpected = []
        self.external = []
        self.errors = []

        def intercept(route):
            request = route.request
            url = urlsplit(request.url)
            path = unquote(url.path)
            if f"{url.scheme}://{url.netloc}" != origin:
                self.external.append(url.hostname)
                return route.abort()
            if not path.startswith("/api/"):
                return route.continue_()
            if request.method == "GET":
                if path == "/api/attachments":
                    self.pending_inventory.append(route)  # Release only once Grille is visible.
                    return
                if path == "/api/vault/events":
                    return route.abort()  # No watcher events in this scenario.
                if path.startswith("/api/attachments/"):
                    image = path.removeprefix("/api/attachments/")
                    self.binary_reads[image] += 1
                    if image in IMAGES:
                        return route.fulfill(body=IMAGES[image], content_type="image/svg+xml")
                if path == "/api/diagrams":
                    self.catalog_reads += 1
                if path == "/api/notes/" + MERMAID:
                    self.mermaid_reads += 1
                data = {
                    "/api/info": {"version": "0.0.0-fixture"},
                    "/api/index/status": {"state": "ready", "markdown": 1},
                    "/api/preferences": {"sidebarWidth": 300},
                    "/api/notes": {"rootPath": "synthetic-grid-vault", "notes": [NOTE]},
                    "/api/notes/" + MERMAID: NOTE,
                    "/api/bookmarks": {"bookmarks": []},
                    "/api/file-styles": {},
                    "/api/vault/folders": ["Fixtures"],
                    "/api/diagrams": CATALOG,
                }.get(path)
                if data is not None:
                    return route.fulfill(json=data)
            self.unexpected.append((request.method, path))
            return route.fulfill(status=404, json={})

        context.route("**/*", intercept)
        context.route_web_socket("**/*", lambda ws: ws.close())
        context.add_init_script(
            f"if (location.origin === {json.dumps(origin)}) "
            f"for (const [k,v] of Object.entries({json.dumps(PREFS)})) localStorage.setItem(k,v);"
        )
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))


def layout(page, name, click=True):
    button = page.locator(f'#diagramLayout [data-layout="{name}"]')
    if click:
        button.click()
    expect(button).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#noteList")).to_have_attribute("data-layout", name)
    expect(page.locator("#noteList .diagram-item:visible")).to_have_count(len(CATALOG))
    expect(page.locator('#diagramSort [data-sort="date"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator('#diagramFamilies [aria-pressed="true"]')).to_have_count(3)
    actual = page.evaluate("(keys) => Object.fromEntries(keys.map(k => [k, localStorage.getItem(k)]))",
                           list(PREFS))
    assert actual == {**PREFS, "diagramView.layout": name}, actual


def thumb(page, path):
    return page.locator(f'#noteList .diagram-item[data-path="{path}"] .diagram-thumb')


def fallback(page, path, family):
    host = thumb(page, path)
    expect(host).to_have_attribute("data-state", "fallback")
    expect(host.locator(f'.diagram-thumb-icon[data-family="{family}"]')).to_be_visible()
    expect(host.locator("img")).to_have_count(0)


def decoded(page, path, width=None):
    image = thumb(page, path).locator("img")
    expect(image, f"{path}: thumbnail image element").to_be_visible()
    expect(image).to_have_attribute("src", re.compile(r"^blob:"))
    src, natural_width, natural_height = image.evaluate(
        "async img => { await img.decode(); return [img.currentSrc, img.naturalWidth, img.naturalHeight]; }"
    )
    assert natural_width > 0 and natural_height > 0, (path, natural_width, natural_height)
    if width is not None:
        assert (natural_width, natural_height) == (width, 40), (path, natural_width, natural_height)
    return src


def clipped_thumbnails(page):
    # A nonempty <img> box (and even Playwright to_be_visible) can still be
    # completely clipped by the thumbnail host. Check the real intersection.
    previews = page.locator("#noteList .diagram-thumb > :is(img, .diagram-thumb-icon)")
    expect(previews).to_have_count(len(CATALOG))
    return previews.evaluate_all(
        """nodes => new Promise(resolve => {
          const clipped = [];
          let remaining = nodes.length;
          if (!remaining) return resolve(clipped);
          const observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
              const el = entry.target;
              if (!entry.intersectionRect.width || !entry.intersectionRect.height) {
                clipped.push({ path: el.closest('.diagram-item').dataset.path,
                  hostHeight: el.parentElement.getBoundingClientRect().height,
                  visibleHeight: entry.intersectionRect.height });
              }
              observer.unobserve(el);
            }
            remaining -= entries.length;
            if (!remaining) resolve(clipped);
          });
          nodes.forEach(node => observer.observe(node));
        })"""
    )


def compact(fixture, name, reads, mermaid_reads, click=True):
    page = fixture.page
    layout(page, name, click)
    if name == "tree":
        expect(page.locator("#noteList .diagram-folder-head")).to_have_attribute("aria-expanded", "true")
    expect(page.locator("#noteList :is(.diagram-thumb, img)")).to_have_count(0)
    expect(page.locator("#noteList .diagram-icon:visible")).to_have_count(len(CATALOG))
    # Give the real IntersectionObserver a rendering opportunity before checking reads.
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    assert fixture.binary_reads == reads, (name, fixture.binary_reads)
    assert fixture.mermaid_reads == mermaid_reads, (name, fixture.mermaid_reads)


def drive(fixture, origin):
    page = fixture.page
    page.goto(origin, wait_until="domcontentloaded")
    expect(page.locator("#vaultName")).to_have_text("synthetic-grid-vault")
    page.locator('#sidebarTabs [data-view="diagrams"]').click()
    compact(fixture, "list", Counter(), 0, click=False)
    compact(fixture, "tree", Counter(), 0)
    assert fixture.catalog_reads == 1 and len(fixture.pending_inventory) == 1
    print("Cold Liste/Arbre: catalog visible, no thumbnail or Mermaid reads", flush=True)

    layout(page, "gallery")
    initial_draw = decoded(page, DRAW, 64)
    fallback(page, SKETCH, "excalidraw")
    fallback(page, NATIVE, "drawio")
    assert fixture.binary_reads == Counter({DRAW: 1}), fixture.binary_reads
    print("Grille before inventory: decoded self draw.io; companion not yet known", flush=True)

    fixture.pending_inventory[0].fulfill(json=ATTACHMENTS)
    fixture.inventory_released = True
    sketch = decoded(page, SKETCH, 72)  # No user action or catalog refresh.
    assert decoded(page, DRAW, 64) == initial_draw
    fallback(page, NATIVE, "drawio")
    print("Late inventory: decoded Excalidraw companion; cached draw.io still visible", flush=True)

    mermaid = decoded(page, MERMAID)
    svg_text = page.evaluate("async url => (await fetch(url)).text()", mermaid)
    assert "Fixture start" in svg_text and "Fixture end" in svg_text
    print("Mixed-case Mermaid fence: bundled renderer produced a decoded SVG", flush=True)
    clipped = {"late inventory": clipped_thumbnails(page)}

    reads = Counter({DRAW: 1, PREVIEW: 1})
    for name in ("list", "tree"):
        compact(fixture, name, reads, 1)
        layout(page, "gallery")
        assert decoded(page, DRAW, 64) == initial_draw
        assert decoded(page, SKETCH, 72) == sketch
        assert decoded(page, MERMAID) == mermaid
        fallback(page, NATIVE, "drawio")
        assert fixture.binary_reads == reads, fixture.binary_reads
        assert fixture.mermaid_reads == 1
        clipped[f"return from {name}"] = clipped_thumbnails(page)

    assert len(fixture.pending_inventory) == fixture.catalog_reads == 1
    assert not (fixture.errors or fixture.unexpected or fixture.external), (
        fixture.errors, fixture.unexpected, fixture.external)
    print("Liste/Arbre round trips: same decoded blobs, no repeat reads, preferences retained")
    assert not any(clipped.values()), f"Thumbnails clipped in Grille: {clipped}"
    print("Grille: all decoded images and the native fallback icon intersect the viewport")


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DIST, help="directory of a Vite production build")
    dist = parser.parse_args().dist.resolve()
    if not (dist / "index.html").is_file():
        parser.error(f"Build not found: {dist}")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Assets, directory=str(dist))) as server:
        origin = f"http://127.0.0.1:{server.server_port}"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(args=[
                    "--no-proxy-server", "--disable-background-networking",
                    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                ])
                try:
                    context = browser.new_context(service_workers="block", viewport={"width": 1440, "height": 1100})
                    fixture = Fixture(context, origin)
                    try:
                        drive(fixture, origin)
                    finally:
                        for held in fixture.pending_inventory[int(fixture.inventory_released):]:
                            held.abort()
                finally:
                    browser.close()
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
