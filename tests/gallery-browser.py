"""Gallery Lot 1: built frontend, isolated headless Edge, synthetic HTTP only."""
from base64 import b64decode
import json
from pathlib import Path
from runpy import run_path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

UTILITY = run_path(str(Path(__file__).with_name("utility-tabs-browser.py")))
V4, MODULES = UTILITY["V4"], UTILITY["MODULES"]
ROOT_A, ROOT_B = UTILITY["ROOT_A"], UTILITY["ROOT_B"]
CATALOG = "/api/attachments"
OPEN_SERVER = "Charger le vault du serveur"
PNG = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=")
SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="5" height="7"><rect width="5" height="7" fill="red"/></svg>'
MIME = {"bmp": "image/bmp", "gif": "image/gif", "jpg": "image/jpeg", "jpeg": "image/jpeg",
        "png": "image/png", "svg": "image/svg+xml", "webp": "image/webp"}


def file(path, day=1, size=100):
    return {"relativePath": path, "name": path.split("/")[-1], "sizeBytes": size,
            "modifiedAt": f"2026-01-{day:02}T00:00:00Z"}


class Api(UTILITY["MockApi"]):
    def __init__(self, page, origin, root, files, code):
        self.files, self.code, self.images, self.moves = files, code, [], []
        self.catalog_reads = 0
        self.mutate_moves = False
        super().__init__(page, origin, root)
        page.add_init_script("""(() => {
          const fetch = window.fetch.bind(window);
          const qa = window.galleryQA = { held: {}, heldCatalog: [], holdCatalog: false,
            holdOriginal: false, urls: [], revoked: [], copied: [] };
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            writeText: async text => { qa.copied.push(text); },
          } });
          const { createObjectURL, revokeObjectURL } = URL;
          URL.createObjectURL = (blob) => {
            const url = createObjectURL.call(URL, blob);
            if (blob.type.startsWith('image/')) qa.urls.push(url);
            return url;
          };
          URL.revokeObjectURL = (url) => {
            qa.revoked.push(url);
            revokeObjectURL.call(URL, url);
          };
          window.fetch = async (input, init) => {
            if (qa.holdCatalog && new URL(input, location.href).pathname === '/api/attachments') {
              const response = await fetch(input, init);
              const bytes = await response.arrayBuffer();
              await new Promise(release => { qa.heldCatalog.push(release); });
              return new Response(bytes, {
                status: response.status, statusText: response.statusText, headers: response.headers,
              });
            }
            if (!qa.holdOriginal || !input.startsWith('/api/attachments/')) return fetch(input, init);
            qa.holdOriginal = false;
            // Buffer first, then delay independently of AbortSignal to simulate uncancellable IPC.
            const response = await fetch(input, { ...init, signal: undefined });
            const bytes = await response.arrayBuffer();
            await new Promise(release => { qa.held.original = release; });
            response.arrayBuffer = async () => bytes;
            return response;
          };
        })()""")

    def route(self, origin):
        fallback = super().route(origin)

        def handle(route):
            path = unquote(urlsplit(route.request.url).path)
            if path == CATALOG:
                self.catalog_reads += 1
                route.fulfill(status=self.code, json=self.files if self.code == 200 else {})
            elif path.startswith(CATALOG + "/"):
                name = path[len(CATALOG) + 1:]
                self.images.append(name)
                ext = name.lower().rsplit(".", 1)[-1]
                body = SVG if ext == "svg" else b"invalid image" if name == "broken.png" else PNG
                route.fulfill(body=body, content_type=MIME[ext])
            elif path == "/api/vault/folders":
                route.fulfill(json=["", "Moved"])
            elif path == "/api/vault/move-image":
                request = json.loads(route.request.post_data or "{}")
                self.moves.append(request)
                moved_path = f"{request['folder']}/{request['relativePath'].split('/')[-1]}"
                if self.mutate_moves:
                    self.files[:] = [
                        {**item, "relativePath": moved_path, "name": moved_path.split("/")[-1]}
                        if item["relativePath"] == request["relativePath"] else item
                        for item in self.files
                    ]
                route.fulfill(json={"relativePath": moved_path})
            else:
                fallback(route)
        return handle


def cards(page):
    return page.locator("#vaultGalleryGrid button")


def paths(page):
    return cards(page).evaluate_all("(items) => items.map(item => item.dataset.path)")


def view(page):
    page.locator("#galleryBtn").click()
    expect(page.locator("#gallery-panel h2")).to_be_focused()


def settle(page):
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def browse(page, api):
    expect(page.locator("#dashboardBtn + #galleryBtn")).to_be_visible()
    expect(page.locator("#sidebarTabs [data-view=images]")).to_have_count(0)
    assert api.images == []
    view(page)
    expect(page.locator("#vaultGalleryCount")).to_have_text("12 / 12 images")
    assert paths(page)[:3] == ["Été/Z.drawio.svg", "Été/Logo A.svg", "broken.png"]
    assert {"A.BMP", "B.gif", "c.JPEG", "d.jpg", "e.webp", "z.drawio.png"} <= set(paths(page))
    assert not {"readme.md", "paper.pdf", "source.drawio", "source.excalidraw"} & set(paths(page))
    sort = page.locator("#vaultGallerySort")
    sort.select_option("date-asc")
    assert paths(page)[-1] == "Été/Z.drawio.svg"
    sort.select_option("name-asc")
    assert paths(page)[0] == "A.BMP"
    sort.select_option("name-desc")
    assert paths(page)[-1] == "A.BMP"
    folder = page.locator("#vaultGalleryFolder")
    assert "Été" in folder.locator("option").all_text_contents()
    folder.select_option(label="Été")
    page.locator("#vaultGalleryFormat").select_option("svg")
    page.locator("#vaultGalleryFilter").fill("z.")
    assert paths(page) == ["Été/Z.drawio.svg"]
    folder.select_option("")
    page.locator("#vaultGalleryFormat").select_option("jpg")
    page.locator("#vaultGalleryFilter").fill("")
    assert set(paths(page)) == {"c.JPEG", "d.jpg"}, "JPG and JPEG share one filter"
    page.locator("#vaultGalleryFormat").select_option("all")
    sort.select_option("date-desc")
    size = page.locator("#vaultGallerySize")
    size.select_option("small")
    assert page.locator("#vaultGalleryGrid").get_attribute("data-size") == "small"
    size.select_option("large")
    assert page.locator("#vaultGalleryGrid").get_attribute("data-size") == "large"
    page.reload()
    expect(page.locator("#vaultName")).to_have_text(ROOT_A)
    view(page)
    sort = page.locator("#vaultGallerySort")
    size = page.locator("#vaultGallerySize")
    expect(sort).to_have_value("date-desc")
    expect(size).to_have_value("large")
    size.select_option("medium")
    filter_field = page.locator("#vaultGalleryFilter")
    filter_field.fill("missing")
    expect(page.locator("#vaultGalleryCount")).to_have_text("0 / 12 images")
    expect(page.locator("#vaultGalleryStatus")).to_have_text("Aucune image ne correspond.")
    filter_field.fill("eTE/")
    sort.select_option("date-desc")
    expect(page.locator("#vaultGalleryCount")).to_have_text("2 / 12 images")
    assert paths(page) == ["Été/Z.drawio.svg", "Été/Logo A.svg"]
    tile = cards(page).first
    expect(tile).to_contain_text("Été")
    expect(tile.locator("img")).to_be_visible()
    panel = page.locator("#gallery-panel")
    assert panel.evaluate("(el) => el.scrollWidth <= el.clientWidth")
    count_before = api.images.count("Été/Z.drawio.svg")
    tile.press("Enter")
    modal = page.locator("#vaultGalleryLightbox")
    expect(modal).to_be_visible()
    expect(modal.locator("img")).to_be_visible()
    assert api.images.count("Été/Z.drawio.svg") == count_before + 1
    expect(page.locator("#vaultGalleryPrevious")).to_have_attribute("aria-disabled", "true")
    page.keyboard.press("ArrowRight")
    expect(page.locator("#vaultGalleryLightboxTitle")).to_have_text("Été/Logo A.svg")
    expect(page.locator("#vaultGalleryNext")).to_have_attribute("aria-disabled", "true")
    expect(page.locator("#vaultGalleryPosition")).to_have_text("2 / 2")
    page.locator("#vaultGalleryPrevious").click()
    expect(modal.locator("img")).to_be_visible()
    assert modal.locator("img").evaluate("(img) => img.naturalWidth") == 5
    page.locator("#vaultGalleryZoom").click()
    expect(page.locator("#vaultGalleryZoom")).to_have_text("Ajuster à la fenêtre")
    expect(page.locator("#vaultGalleryOriginal")).to_have_class("vault-gallery-original is-zoomed")
    page.locator("#vaultGalleryZoom").click()
    expect(page.locator("#vaultGalleryZoom")).to_have_text("100 %")
    expect(page.locator("#vaultGalleryLightbox button:has-text('Delete')")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(modal).to_be_hidden()
    expect(tile).to_be_focused()
    retained_urls = cards(page).locator("img").evaluate_all("(items) => items.map(img => img.src)")
    page.locator("#helpBtn").click()
    expect(panel).to_be_hidden()
    assert not set(retained_urls).intersection(page.evaluate("galleryQA.revoked")), \
        "hiding the Gallery tab preserves its bounded thumbnail cache"
    page.locator("#languageSelect").select_option("en")
    UTILITY["palette"](page, "Gallery")
    expect(page.locator("#file-tab-gallery")).to_have_count(1)
    expect(filter_field).to_have_value("eTE/")
    expect(sort.locator("option:checked")).to_have_text("Newest first")
    expect(page.locator("#galleryBtn")).to_have_text("Gallery")
    expect(page.locator("#vaultGalleryLightbox")).to_be_hidden()
    page.set_viewport_size({"width": 320, "height": 850})
    expect(cards(page).first).to_be_visible()
    settle(page)
    assert panel.evaluate("(el) => el.scrollWidth <= el.clientWidth")
    filter_field.fill("")
    cards(page).filter(has_text="A.BMP").click()
    page.locator("#vaultGalleryCopyPath").click()
    assert page.evaluate("galleryQA.copied") == ["A.BMP"]
    expect(page.locator("#toast")).to_contain_text("A.BMP")
    cards(page).filter(has_text="d.jpg").click()
    page.locator("#vaultGalleryReveal").click()
    expect(page.locator("#sidebarTabs [data-view=files]")).to_have_attribute("aria-selected", "true")
    cards(page).filter(has_text="d.jpg").click()
    page.locator("#vaultGalleryMove").click()
    expect(page.locator("#moveDialog")).to_be_visible()
    expect(page.locator("#moveSource")).to_contain_text("d.jpg")
    page.locator("#moveInput").fill("Moved")
    page.locator("#moveSubmitBtn").click()
    expect(page.locator("#moveDialog")).to_be_hidden()
    assert api.moves == [{"relativePath": "d.jpg", "folder": "Moved"}]
    broken = cards(page).filter(has_text="broken.png")
    broken.click()
    expect(page.locator("#vaultGalleryImageStatus")).to_have_text("Could not display this image.")
    page.keyboard.press("Escape")
    expect(broken).to_be_focused()
    expect(cards(page)).to_have_count(12)
    settle(page)
    tail = cards(page).last
    assert tail.get_attribute("data-path") == "zz-large.png"
    tail.scroll_into_view_if_needed()
    bottom = panel.evaluate("(el) => el.scrollTop")
    assert bottom > 0 and "zz-large.png" not in api.images
    tail.click()
    expect(page.locator("#vaultGalleryLightbox")).to_be_visible()
    expect(page.locator("#vaultGalleryOriginal img")).to_be_visible()
    assert api.images.count("zz-large.png") == 1
    page.keyboard.press("Escape")
    expect(tail).to_be_focused()
    assert panel.evaluate("(el) => el.scrollTop") == bottom
    page.locator("#helpBtn").click()
    view(page)
    settle(page)
    assert panel.evaluate("(el) => el.scrollTop") == bottom, "returning to Gallery preserves the grid position"


def states(page, api):
    view(page)
    status = page.locator("#vaultGalleryStatus")
    expect(status).to_have_text("Ouvrez un coffre pour parcourir ses images.")
    api.root = ROOT_A
    page.evaluate("galleryQA.holdCatalog = true")
    UTILITY["palette"](page, OPEN_SERVER)
    page.wait_for_function("galleryQA.heldCatalog.length > 0")
    expect(status).to_have_text("Chargement des images…")
    page.evaluate("() => { galleryQA.holdCatalog = false; galleryQA.heldCatalog.splice(0).forEach(release => release()); }")
    api.root, api.files = ROOT_B, []
    UTILITY["palette"](page, OPEN_SERVER)
    expect(status).to_have_text("Aucune image dans ce coffre.")
    expect(page.locator("#vaultGalleryCount")).to_have_text("0 / 0 images")
    expect(cards(page)).to_have_count(0)
    api.root, api.code = ROOT_A, 500
    UTILITY["palette"](page, OPEN_SERVER)
    expect(status).to_have_text("Impossible de lister les pièces jointes.")
    expect(page.locator("#vaultGalleryCount")).to_be_hidden()


def late_original(page, api):
    view(page)
    expect(cards(page)).to_have_count(2)
    expect(cards(page).first.locator("img")).to_be_visible()
    expect(cards(page).last.locator("img")).to_be_visible()
    old_vault_thumbnail = cards(page).first.locator("img").get_attribute("src")
    page.evaluate("galleryQA.holdOriginal = true")
    cards(page).first.click()
    page.wait_for_function("() => typeof galleryQA.held.original === 'function'")
    page.keyboard.press("ArrowRight")
    expect(page.locator("#vaultGalleryOriginal img")).to_be_visible()
    current = page.locator("#vaultGalleryOriginal img").get_attribute("src")
    page.evaluate("galleryQA.held.original()")
    settle(page)
    expect(page.locator("#vaultGalleryOriginal img")).to_have_attribute("src", current)
    page.evaluate("delete galleryQA.held.original; galleryQA.holdOriginal = true")
    page.keyboard.press("ArrowLeft")
    page.wait_for_function("() => typeof galleryQA.held.original === 'function'")
    page.keyboard.press("Escape")
    api.root, api.files = ROOT_B, [file("only-B.svg")]
    UTILITY["palette"](page, OPEN_SERVER)
    expect(cards(page)).to_have_count(1)
    assert paths(page) == ["only-B.svg"]
    expect(cards(page).first.locator("img")).to_be_visible()
    assert cards(page).first.locator("img").get_attribute("src") != old_vault_thumbnail
    assert api.images.count("only-B.svg") == 1, "the new vault gets its own thumbnail read"
    page.evaluate("galleryQA.held.original()")
    settle(page)
    expect(page.locator("#vaultGalleryLightbox")).to_be_hidden()
    expect(page.locator("#vaultGalleryOriginal img")).to_have_count(0)
    assert page.evaluate("galleryQA.revoked").count(current) == 1


def cached_return_and_change(page, api):
    view(page)
    expect(cards(page)).to_have_count(2)
    for path in ("A.svg", "B.svg"):
        expect(cards(page).filter(has_text=path).locator("img")).to_be_visible()
    reads = {path: api.images.count(path) for path in ("A.svg", "B.svg")}
    assert reads == {"A.svg": 1, "B.svg": 1}
    old_url = cards(page).filter(has_text="A.svg").locator("img").get_attribute("src")

    page.locator("#helpBtn").click()
    view(page)
    assert cards(page).filter(has_text="A.svg").locator("img").get_attribute("src") == old_url
    assert api.images == ["A.svg", "B.svg"], "return uses retained blob URLs without another thumbnail read"

    page.locator("#helpBtn").click()
    api.files[0] = file("A.svg", day=2, size=101)
    view(page)
    image = cards(page).filter(has_text="A.svg").locator("img")
    expect(image).to_be_visible()
    page.wait_for_function(
        "url => galleryQA.revoked.includes(url)", arg=old_url,
    )
    page.wait_for_function("() => galleryQA.urls.length >= 3")
    assert api.images.count("A.svg") == 2
    assert api.images.count("B.svg") == 1, "unchanged entries keep their cached thumbnails"


def cached_return_rename_and_delete(page, api):
    view(page)
    expect(cards(page)).to_have_count(2)
    for path in ("A.svg", "B.svg"):
        expect(cards(page).filter(has_text=path).locator("img")).to_be_visible()
    reads = api.catalog_reads
    assert reads > 0
    old_a = cards(page).filter(has_text="A.svg").locator("img").get_attribute("src")
    old_b = cards(page).filter(has_text="B.svg").locator("img").get_attribute("src")
    assert api.images == ["A.svg", "B.svg"]

    # A renamed catalog entry must lose the old cache key and load its new path.
    page.locator("#helpBtn").click()
    api.files[0] = file("Renamed.svg")
    view(page)
    renamed = cards(page).filter(has_text="Renamed.svg")
    expect(renamed.locator("img")).to_be_visible()
    assert api.catalog_reads > reads, "return to Gallery refreshes the attachment catalog"
    assert cards(page).filter(has_text="A.svg").count() == 0
    page.wait_for_function("url => galleryQA.revoked.includes(url)", arg=old_a)
    assert api.images.count("Renamed.svg") == 1, "renamed path gets a fresh thumbnail read"
    assert cards(page).filter(has_text="B.svg").locator("img").get_attribute("src") == old_b
    reads = api.catalog_reads

    # Removing a catalog entry drops both its card and its cached object URL.
    page.locator("#helpBtn").click()
    api.files = [api.files[0]]
    view(page)
    expect(cards(page)).to_have_count(1)
    expect(cards(page).filter(has_text="Renamed.svg").locator("img")).to_be_visible()
    assert api.catalog_reads > reads, "delete is observed on the next catalog refresh"
    assert cards(page).filter(has_text="B.svg").count() == 0
    page.wait_for_function("url => galleryQA.revoked.includes(url)", arg=old_b)
    assert api.images.count("Renamed.svg") == 1, "unchanged renamed entry keeps its cached thumbnail"


def move_refresh_invalidates_cache(page, api):
    api.mutate_moves = True
    view(page)
    expect(cards(page)).to_have_count(3)
    for path in ("source.svg", "keep.svg", "other.svg"):
        expect(cards(page).filter(has_text=path).locator("img")).to_be_visible()
    old_source = cards(page).filter(has_text="source.svg").locator("img").get_attribute("src")
    keep_url = cards(page).filter(has_text="keep.svg").locator("img").get_attribute("src")
    assert all(api.images.count(path) == 1 for path in ("source.svg", "keep.svg", "other.svg"))

    cards(page).filter(has_text="source.svg").click()
    page.locator("#vaultGalleryMove").click()
    expect(page.locator("#moveDialog")).to_be_visible()
    page.locator("#moveInput").fill("Moved")
    page.locator("#moveSubmitBtn").click()
    expect(page.locator("#moveDialog")).to_be_hidden()
    assert api.moves == [{"relativePath": "source.svg", "folder": "Moved"}]
    assert [item["relativePath"] for item in api.files] == [
        "Moved/source.svg", "keep.svg", "other.svg",
    ], "the synthetic catalog reflects the completed move"

    reads = api.catalog_reads
    page.locator("#helpBtn").click()
    view(page)
    expect(cards(page)).to_have_count(3)
    expect(page.locator("#vaultGalleryGrid button[data-path='source.svg']")).to_have_count(0)
    expect(page.locator("#vaultGalleryGrid button[data-path='Moved/source.svg']")).to_be_visible()
    expect(page.locator("#vaultGalleryGrid button[data-path='Moved/source.svg'] img")).to_be_visible()
    assert api.catalog_reads > reads, "returning to Gallery refreshes the catalog after the move"
    page.wait_for_function("url => galleryQA.revoked.includes(url)", arg=old_source)
    assert api.images.count("Moved/source.svg") == 1, "the destination gets one fresh thumbnail read"
    assert page.locator("#vaultGalleryGrid button[data-path='keep.svg'] img").get_attribute("src") == keep_url
    assert api.images.count("keep.svg") == 1, "unchanged entries retain their cached thumbnails"


def stale_catalog_after_vault_switch(page, api):
    view(page)
    expect(page.locator("#vaultGalleryGrid button[data-path='A-only.svg']")).to_be_visible()
    page.locator("#helpBtn").click()

    page.evaluate("galleryQA.holdCatalog = true")
    view(page)
    page.wait_for_function("galleryQA.heldCatalog.length > 0")

    api.root, api.files = ROOT_B, [file("B-only.svg")]
    page.evaluate("galleryQA.holdCatalog = false")
    UTILITY["palette"](page, OPEN_SERVER)
    expect(page.locator("#vaultName")).to_have_text(ROOT_B)
    expect(page.locator("#vaultGalleryGrid button[data-path='B-only.svg']")).to_be_visible()
    expect(page.locator("#vaultGalleryGrid button[data-path='A-only.svg']")).to_have_count(0)

    page.evaluate("galleryQA.heldCatalog.splice(0).forEach(release => release())")
    settle(page)
    expect(page.locator("#vaultName")).to_have_text(ROOT_B)
    expect(page.locator("#vaultGalleryGrid button[data-path='B-only.svg']")).to_be_visible()
    expect(page.locator("#vaultGalleryGrid button[data-path='A-only.svg']")).to_have_count(0)
    expect(page.locator("#vaultGalleryCount")).to_have_text("1 / 1 images")


if __name__ == "__main__":
    files = [file("A.BMP"), file("B.gif"), file("c.JPEG"), file("d.jpg"), file("e.webp"),
             file("z.drawio.png"), file("Été/Z.drawio.svg", 8), file("Été/Logo A.svg", 7),
             file("broken.png", 6), file("readme.md"), file("paper.pdf"), file("source.drawio"),
             file("source.excalidraw"), file("more.png"), file("extra.svg"),
             file("zz-large.png", size=17 * 1024 * 1024)]
    cases = [(browse, ROOT_A, files), (states, None, [file("obsolete.svg")]),
             (late_original, ROOT_A, [file("A.svg"), file("B.svg")]),
             (cached_return_and_change, ROOT_A, [file("A.svg"), file("B.svg")]),
             (cached_return_rename_and_delete, ROOT_A, [file("A.svg"), file("B.svg")]),
             (move_refresh_invalidates_cache, ROOT_A, [file("source.svg"), file("keep.svg"), file("other.svg")]),
             (stale_catalog_after_vault_switch, ROOT_A, [file("A-only.svg")])]
    with sync_playwright() as pw, V4["temporary_profile"]() as profile, MODULES["built_site"]() as origin:
        with MODULES["isolated_edge"](pw, profile, "msedge") as browser:
            for case, root, data in cases:
                context = browser.new_context(viewport={"width": 1250, "height": 760}, service_workers="block")
                try:
                    page = context.new_page()
                    page.set_default_timeout(8000)
                    api = Api(page, origin, root, data, 200)
                    page.goto(origin)
                    if root:
                        expect(page.locator("#vaultName")).to_have_text(root)
                    case(page, api)
                    assert api.errors == [], api.errors
                    assert api.external == [], api.external
                    print(f"PASS: {case.__name__}", flush=True)
                finally:
                    context.close()
