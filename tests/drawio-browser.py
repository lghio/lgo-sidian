"""Optional Chromium TNR: python tests/drawio-browser.py (after npm run build).

Requires Python Playwright and Edge (or set PLAYWRIGHT_CHANNEL=chromium).
Serves built assets on an ephemeral
loopback port, mocks only fixture data in memory, and aborts all other traffic.
"""
from base64 import b64encode
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote, unquote, urlsplit
import json
import os
import traceback
import zlib

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "src-tauri/target/frontend-dist"
APP_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self'; "
    "object-src 'none'; base-uri 'self'; form-action 'self'"
)
FRAME_PATH = "/drawio/v33.0.9/frame.html"
EXTERNAL = "https://drawio-fixture.invalid"


class StaticFixture(SimpleHTTPRequestHandler):
    # Match the web deployment even when Windows maps .mjs to text/plain.
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

    def log_message(self, *_):
        pass

    def end_headers(self):
        if urlsplit(self.path).path == FRAME_PATH:
            self.send_header("Content-Security-Policy", "frame-ancestors 'self'; sandbox allow-scripts")
            self.send_header("X-Frame-Options", "SAMEORIGIN")
        else:
            self.send_header("Content-Security-Policy", APP_CSP)
            self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()


@contextmanager
def built_site():
    assert (DIST / FRAME_PATH.lstrip("/")).is_file(), "Run npm run build first"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticFixture, directory=DIST)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def graph(label, extra=""):
    return (
        '<mxGraphModel customGraph="keep"><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
        f'<object id="a" label="{label}" customerField="retain"><mxCell vertex="1" parent="1">'
        '<mxGeometry x="45" y="45" width="160" height="55" as="geometry"/></mxCell></object>'
        f'{extra}</root><!-- model annotation --></mxGraphModel>'
    )


compressor = zlib.compressobj(wbits=-15)
PAGE_2 = b64encode(
    compressor.compress(quote(graph("Second page"), safe="~!*'()-._").encode()) + compressor.flush()
).decode()
FIRST = graph("Original shape", (
    '<mxCell id="image" parent="1" vertex="1" '
    f'style="shape=image;image={EXTERNAL}/diagram.png;">'
    '<mxGeometry x="250" y="45" width="64" height="48" as="geometry"/></mxCell>'
))
DRAWIO = (
    '<!-- file annotation --><mxfile fixture="keep">'
    f'<!-- envelope annotation --><diagram id="first" name="First"><!-- page annotation -->{FIRST}</diagram>'
    f'<diagram id="second" name="Second">{PAGE_2}</diagram></mxfile>'
)
NOTE = (
    "---\nmeta: true\n![[not-a-diagram.drawio]]\n---\n\n"
    "# Test fixture\n\n![[sample.drawio|Diagram]]\n\n"
    "```\n![[hidden.drawio]]\n```\n\n![[legacy.excalidraw]]\n\n"
    + "\n".join("An unrelated line " + str(n) for n in range(180))
)


def drive(origin, page):
    notes = {
        "Fixture.md": {"relativePath": "Fixture.md", "name": "Fixture", "modifiedAt": "2026-01-01T00:00:00Z", "content": NOTE},
        "Other.md": {"relativePath": "Other.md", "name": "Other", "modifiedAt": "2026-01-01T00:00:01Z", "content": "Other document"},
    }
    diagrams = {
        "sample.drawio": {"relativePath": "sample.drawio", "revision": "fixture-1", "content": DRAWIO},
        "raw.drawio": {"relativePath": "raw.drawio", "revision": "fixture-raw", "content": graph("Raw shape")},
        "legacy.excalidraw": {"relativePath": "legacy.excalidraw", "revision": "fixture-1",
                            "content": '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}'},
    }
    traffic, writes, note_writes, errors, vault_reads = [], [], [], [], []

    def handle(route):
        request = route.request
        if not request.url.startswith(origin + "/"):
            traffic.append(request.url)
            return route.abort()
        path = unquote(urlsplit(request.url).path)
        if not path.startswith("/api/"):
            return route.continue_()
        args = request.post_data_json if request.post_data else {}
        data, status = {}, 200
        if path == "/api/info":
            data = {"version": "0.0.0-fixture"}
        elif path == "/api/preferences":
            data = {"sidebarWidth": 220}
        elif path == "/api/bookmarks":
            data = {"bookmarks": []}
        elif path == "/api/diagrams":
            data = [{"relativePath": key} for key in diagrams]
        elif path.startswith("/api/diagrams/"):
            name = path.rsplit("/", 1)[1]
            doc = diagrams[name]
            if request.method == "PUT":
                writes.append(args)
                if args["expectedRevision"] != doc["revision"]:
                    status, data = 409, {"error": "CONFLICT: fixture"}
                else:
                    doc.update(content=args["content"], revision=f"fixture-{len(writes) + 1}")
            if status == 200:
                data = doc
        elif path == "/api/notes":
            vault_reads.append(path)
            data = {"rootPath": "isolated-fixture", "notes": list(notes.values())}
        elif path.startswith("/api/notes/"):
            data = notes[path.rsplit("/", 1)[1]]
            if request.method == "PUT":
                note_writes.append(args)
                data.update(content=args["content"])
        elif path == "/api/links/backlinks":
            data = {"backlinks": []}
        elif path == "/api/links/outgoing":
            data = []
        elif path in ("/api/vault/folders", "/api/attachments"):
            data = []
        elif path == "/api/file-styles":
            data = {}
        elif path == "/api/ocr/status":
            data = {"engine": "none", "languages": [], "maxFileMb": 25,
                    "reason": "ocr_unsupported_platform"}
        elif path == "/api/render":
            data = {"html": "".join(
                f'<figure class="diagram-embed"><a href="vault-diagram:{name}">{name}</a></figure>'
                for name in diagrams if name in args["content"]
            )}
        elif path == "/api/vault/events":
            return route.abort()  # The stub has no events to long-poll.
        else:
            raise AssertionError(f"Unexpected fixture request: {path}")
        route.fulfill(status=status, content_type="application/json", body=json.dumps(data))

    page.route("**/*", handle)
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin)
    page.locator('.note-item').filter(has_text="Fixture").click()
    page.locator('[data-mode="split"]').click()
    preview = page.locator("#preview figure").filter(has_text="sample.drawio").locator("img")
    expect(preview).to_be_visible()
    original_preview = preview.get_attribute("src")
    page.locator('[data-mode="edit"]').click()
    expect(page.locator('.cm-line').filter(has_text='![[sample.drawio|Diagram]]')).to_be_visible()
    trigger = page.get_by_role("button", name="Modifier avec draw.io: sample.drawio")
    expect(page.locator(".drawio-inline-trigger")).to_have_count(1)
    expect(page.locator("iframe")).to_have_count(0)
    trigger.click()
    panel = page.locator("#drawioInlinePanel")
    frame_element = panel.locator("iframe")
    expect(frame_element).to_have_attribute("sandbox", "allow-scripts")
    expect(panel.locator("[data-drawio-save]")).to_be_enabled(timeout=25000)
    iframe = page.frame(url=lambda u: FRAME_PATH in u)
    assert iframe.evaluate("window.origin") == "null"
    assert iframe.evaluate("""() => { try { parent.document.body; return false; } catch { return true; } }""")
    assert iframe.evaluate("""() => { try { localStorage.getItem('vaultPath'); return false; } catch { return true; } }""")
    assert iframe.evaluate("typeof window.__TAURI_INTERNALS__") == "undefined"
    iframe.evaluate(f"""() => {{
      window.blocked = [];
      document.addEventListener('securitypolicyviolation', e => blocked.push(e.violatedDirective));
      new Image().src = '{EXTERNAL}/csp.png';
      fetch('{EXTERNAL}/csp').catch(() => {{}});
    }}""")
    iframe.wait_for_function("blocked.includes('img-src') && blocked.includes('connect-src')")
    assert not traffic, traffic
    panel.locator("[data-drawio-save]").click()
    expect(panel.locator("[data-drawio-status]")).to_have_text("Diagramme enregistré.")
    assert not writes, "opening and saving without any actual changes must not write"
    print("PASS: pinned runtime, opaque sandbox, CSP, and no-op save", flush=True)

    shape = iframe.get_by_text("Original shape", exact=True)
    shape.dblclick()
    editor = iframe.locator(".mxCellEditor")
    expect(editor).to_be_visible()
    editor.fill("Changed with Ctrl+S")
    editor.press("Control+s")
    expect(panel.locator("[data-drawio-status]")).to_have_text("Diagramme enregistré.")
    assert not note_writes, note_writes
    assert len(writes) == 1 and writes[0]["expectedRevision"] == "fixture-1", writes
    expect(frame_element).to_be_focused()
    saved = diagrams["sample.drawio"]["content"]
    for text in ("Changed with Ctrl+S", "file annotation", "envelope annotation", "page annotation",
                 "model annotation", 'fixture="keep"', 'customerField="retain"', 'customGraph="keep"', PAGE_2):
        assert text in saved, text
    print("PASS: Ctrl+S, focus, revision and round-trip annotations", flush=True)

    iframe.get_by_text("Changed with Ctrl+S", exact=True).dblclick()
    editor.fill("Unsaved draft")
    editor.press("Control+Enter")
    expect(editor).to_have_count(0)
    expect(panel.locator("[data-drawio-status]")).to_have_text("Diagramme modifié, non enregistré.")
    page.locator('[data-mode="live"]').click()
    page.locator(".cm-content").press("Control+Home")
    page.locator(".cm-content").press("Control+End")
    expect(panel.locator("[data-drawio-reveal]")).to_be_hidden()
    expect(frame_element).to_be_visible()
    area = page.locator("#editorView").bounding_box()
    box = panel.bounding_box()
    assert abs(box["y"] - area["y"]) < 2 and abs(box["height"] - area["height"]) < 2, (box, area)
    assert abs(box["width"] - area["width"]) < 2, (box, area)
    panel.locator("[data-drawio-fullscreen]").click()
    expect(panel.locator("[data-drawio-fullscreen]")).to_have_attribute("aria-pressed", "true")
    viewport = page.viewport_size
    page.wait_for_function("() => { const r = document.getElementById('drawioInlinePanel').getBoundingClientRect(); return r.left === 0 && r.top === 0; }")
    box = panel.bounding_box()
    assert abs(box["width"] - viewport["width"]) < 2 and abs(box["height"] - viewport["height"]) < 2, box
    panel.locator("[data-drawio-fullscreen]").press("Escape")
    expect(panel.locator("[data-drawio-fullscreen]")).to_have_attribute("aria-pressed", "false")
    assert iframe == page.frame(url=lambda u: FRAME_PATH in u), "iframe reloaded when cursor/mode/viewport changed"
    print("PASS: canvas fills the note area, full screen and Escape keep the draft", flush=True)
    expect(iframe.get_by_text("Unsaved draft", exact=True)).to_be_visible()
    page.locator('.note-item').filter(has_text="Other").click()
    expect(page.locator("#noteTitle")).to_have_text("Fixture.md")
    before_vault = len(vault_reads)
    page.evaluate("document.getElementById('openVaultBtn').click()")
    expect(page.locator("#toast")).to_contain_text("Fermez le canevas")
    assert len(vault_reads) == before_vault
    page.locator('[data-mode="split"]').click()
    expect(page.locator("body")).to_have_attribute("data-mode", "live")
    diagrams["sample.drawio"]["revision"] = "external-change"
    panel.locator("[data-drawio-save]").click()
    expect(panel.locator("[data-drawio-status]")).to_contain_text("Le fichier a changé")
    assert diagrams["sample.drawio"]["content"] == saved
    with page.expect_download() as downloaded:
        panel.locator("[data-drawio-copy]").click()
    assert "Unsaved draft" in downloaded.value.path().read_text(encoding="utf-8")
    panel.locator("[data-drawio-close]").click()
    expect(page.locator("#unsavedDialog")).to_be_visible()
    expect(iframe.get_by_text("Unsaved draft", exact=True)).to_be_visible()
    page.locator('#unsavedDialog [data-unsaved="discard"]').click()
    expect(panel).to_be_hidden()
    expect(page.locator(".cm-content")).to_be_focused()

    page.locator('[data-mode="split"]').click()
    expect(page.locator("#preview a[href='vault-diagram:sample.drawio']")).to_be_visible()
    expect(preview).to_be_visible()
    expect(preview).not_to_have_attribute("src", original_preview)
    expect(page.locator(".drawio-inline-trigger")).to_have_count(0)
    page.locator('[data-mode="view"]').click()
    expect(page.locator("#preview a[href='vault-diagram:sample.drawio']")).to_be_visible()
    page.locator("#preview a[href='vault-diagram:sample.drawio']").click()
    expect(page.locator("#diagramHost iframe")).to_be_visible(timeout=25000)
    expect(page.locator("#diagramExportNative")).to_be_enabled()
    page.locator("#diagramClose").click()
    expect(page.locator("#diagramDialog")).not_to_be_visible()
    page.locator("#viewDiagramsBtn").click()
    page.locator('.diagram-item[data-path="raw.drawio"]').click()
    expect(page.locator("#diagramSave")).to_be_enabled(timeout=25000)
    iframe = page.frame(url=lambda u: FRAME_PATH in u)
    iframe.get_by_text("Raw shape", exact=True).dblclick()
    editor = iframe.locator(".mxCellEditor")
    editor.fill("Raw shape edited")
    editor.press("Control+s")
    expect(page.locator("#diagramStatus")).to_have_text("Diagramme enregistré.")
    assert diagrams["raw.drawio"]["content"].startswith("<mxGraphModel")
    assert "Raw shape edited" in diagrams["raw.drawio"]["content"]
    page.locator("#diagramClose").click()
    expect(page.locator("#diagramDialog")).not_to_be_visible()
    page.locator('.diagram-item[data-path="legacy.excalidraw"]').click()
    expect(page.locator("#diagramHost .excalidraw-host")).to_be_visible(timeout=15000)
    assert not errors, errors
    assert not traffic, traffic
    print("PASS: official local editor, Edit/Live, draft and focus, save/409, XML annotations, Split/View, Excalidraw, sandbox/CSP")


if __name__ == "__main__":
    with built_site() as origin, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL", "msedge"),
                                             args=["--no-first-run", "--no-proxy-server"])
        page = browser.new_page(viewport={"width": 1440, "height": 920})
        try:
            drive(origin, page)
        except Exception:
            traceback.print_exc()
            raise
        finally:
            page.unroute_all(behavior="ignoreErrors")
            page.close(run_before_unload=False)
            browser.close()
