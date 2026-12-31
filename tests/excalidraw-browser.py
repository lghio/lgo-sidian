"""Chromium TNR on a fresh native HTTP fixture; requires Python Playwright.

Run npm run build and cargo build --manifest-path src-tauri/Cargo.toml
--no-default-features --features server --bin lgo-sidian-server first.
Run python tests/excalidraw-browser.py for Obsidian Excalidraw notes
(`.excalidraw.md`), add --drawio for draw.io, or add --http for the HTTP-only TNR.
No existing app service, vault, token or browser profile is used.
"""
from contextlib import contextmanager
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from xml.etree import ElementTree
import argparse
import json
import os
import re
import secrets
import socket
import subprocess
import time
import zlib

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "src-tauri/target/debug" / ("lgo-sidian-server.exe" if os.name == "nt" else "lgo-sidian-server")
STATIC = run_path(str(ROOT / "tests/drawio-browser.py"))
NOTE = "BEFORE SELECT AFTER\n\nTail intact\n"
urlopen = build_opener(ProxyHandler({})).open


def eventually(check, message, pulse=lambda: time.sleep(0.05)):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if result := check():
            return result
        pulse()
    raise AssertionError(message)


@contextmanager
def fixture(note=None, *, authenticated=True):
    assert SERVER.is_file(), "Build the native HTTP fixture server first"
    with TemporaryDirectory(prefix="lgo-sidian-http-") as directory:
        root = Path(directory).resolve()
        vault = root / "vault"
        vault.mkdir()
        if note is not None:
            (vault / "Fixture.md").write_bytes(note.encode())
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            bind = f"127.0.0.1:{sock.getsockname()[1]}"
        endpoint = f"http://{bind}"
        token = secrets.token_hex(24) if authenticated else None
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("LGO_SIDIAN_")}
        env.update(LGO_SIDIAN_BIND=bind, LGO_SIDIAN_VAULT=str(vault),
                   LGO_SIDIAN_CONFIG_DIR=str(root / "config"), LGO_SIDIAN_INDEX_DIR=str(root / "index"))
        if token:
            env.update(LGO_SIDIAN_TOKEN=token, LGO_SIDIAN_REQUIRE_AUTH="1")
        with subprocess.Popen([str(SERVER)], env=env, stdout=subprocess.DEVNULL) as process:
            try:
                def verify_vault():
                    assert process.poll() is None, "Fixture server exited"
                    try:
                        unauthenticated = Request(f"{endpoint}/api/health")
                        with urlopen(unauthenticated, timeout=1) as response:
                            assert json.load(response)["status"] == "ok"
                        headers = {"Authorization": f"Bearer {token}"} if token else {}
                        req = Request(f"{endpoint}/api/notes", headers=headers)
                        with urlopen(req, timeout=1) as response:
                            return Path(json.load(response)["rootPath"]).resolve() == vault
                    except OSError:
                        return False

                eventually(verify_vault, "Could not verify the fresh fixture vault via /api/notes")
                yield endpoint, token, vault
            finally:
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=10)


@contextmanager
def browser_site(endpoint, *, forbid_unload=False):
    creates = []

    class Site(STATIC["StaticFixture"]):
        def end_headers(self):
            if forbid_unload and not self.path.startswith("/api/"):
                self.send_header("Permissions-Policy", "unload=()")
            super().end_headers()

        def do_GET(self):
            if self.path.startswith("/api/"):
                self.proxy()
            else:
                try:
                    super().do_GET()
                except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                    pass  # Reload can cancel a static asset download.

        def proxy(self):
            if not self.path.startswith("/api/"):
                return self.send_error(404)
            headers = {key: self.headers[key] for key in ("Authorization", "Content-Type") if key in self.headers}
            length = int(self.headers.get("Content-Length", 0))
            request = Request(endpoint + self.path, data=self.rfile.read(length) if length else None,
                              headers=headers, method=self.command)
            try:
                response = urlopen(request, timeout=5)
            except HTTPError as error:
                response = error
            with response:
                body = response.read()
                if self.command == "POST" and self.path == "/api/diagrams" and response.status == 201:
                    creates.append(json.loads(body)["relativePath"])
                self.send_response(response.status)
                self.send_header("Content-Type", response.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                    pass  # The browser can cancel in-flight reads during reload.

        do_POST = do_PUT = proxy

    dist = STATIC["DIST"]
    assert (dist / "index.html").is_file(), "Run npm run build first"
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Site, directory=dist)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", creates
        finally:
            server.shutdown()
            thread.join()


def drive(page, origin, token, vault, creates, format):
    errors, external = [], []

    def handle(route):
        external.append(urlsplit(route.request.url).hostname)
        route.abort()

    page.route(lambda url: not url.startswith(origin + "/"), handle)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(
        f"if (window === window.top && location.origin === {json.dumps(origin)}) "
        f"localStorage.setItem('serverToken', {json.dumps(token)});"
    )
    page.set_default_timeout(12000)
    mode = lambda name: page.locator(f'button[data-mode="{name}"]')
    drawio = format == "drawio"
    label = "draw.io" if drawio else "Excalidraw"
    toolbar = page.locator("#newDrawioBtn" if drawio else "#newExcalidrawBtn")
    edit = page.locator(".cm-content")
    panel = page.locator("#drawioInlinePanel")
    save_inline = panel.locator("[data-drawio-save]")
    close_inline = panel.locator("[data-drawio-close]")
    dialog = page.locator("#diagramDialog")
    note = vault / "Fixture.md"

    def open_note():
        page.locator(".note-item").filter(has_text="Fixture").click()

    def inline_ready():
        expect(panel).to_be_visible(timeout=15000)
        expect(save_inline).to_be_enabled(timeout=15000)

    def dialog_ready():
        expect(dialog).to_be_visible(timeout=15000)
        if drawio:
            expect(dialog.locator("#diagramHost iframe")).to_be_visible(timeout=25000)
            expect(dialog.locator("#diagramSave")).to_be_enabled(timeout=25000)
        else:
            expect(dialog.locator("canvas.interactive")).to_be_visible(timeout=15000)
        expect(dialog.locator("#diagramClose")).to_be_enabled(timeout=15000)

    def drawio_frame():
        expect(panel.locator("iframe")).to_be_visible()
        expect(panel.locator("iframe")).to_have_attribute("sandbox", "allow-scripts")
        return panel.frame_locator("iframe")

    def edit_drawio_label(old, new):
        frame = drawio_frame()
        if old is None:
            # Double-click the blank canvas to show draw.io's quick insert palette.
            canvas = frame.locator(".geDiagramContainer")
            canvas.dblclick(position={"x": 170, "y": 130})
            canvas.get_by_role("button", name="Rectangle", exact=True).first.click()
            page.keyboard.press("F2")
            editor = canvas.get_by_role("textbox", name="Modifier le texte", exact=True)
        else:
            frame.get_by_text(old, exact=True).dblclick()
            editor = frame.locator(".mxCellEditor")
        expect(editor).to_be_visible()
        editor.fill(new)
        page.keyboard.press("Control+Enter")
        expect(frame.get_by_text(new, exact=True)).to_be_visible()

    def draw_rectangle():
        canvas = panel.locator("canvas.interactive")
        expect(canvas).to_be_visible(timeout=12000)
        box = canvas.bounding_box()
        assert box and box["width"] > 180 and box["height"] > 140, box
        x, y = box["x"] + box["width"] * .58, box["y"] + box["height"] * .52
        page.mouse.click(x - 15, y - 15)
        page.keyboard.press("2")
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 95, y + 65, steps=8)
        page.mouse.up()

    def objects(path):
        content = (vault / path).read_text(encoding="utf-8")
        if drawio:
            document = ElementTree.fromstring(content)
            assert document.tag == "mxfile" and document.find("./diagram/mxGraphModel/root") is not None
            return [cell.get("value") for cell in document.iter("mxCell") if cell.get("vertex") == "1"]
        return json.loads(content)["elements"]

    def await_note(check, reason):
        try:
            eventually(lambda: check(note.read_bytes().decode()), reason, lambda: page.wait_for_timeout(50))
        except AssertionError as error:
            status = page.locator("#saveStatus").text_content()
            toast = page.locator("#toast").text_content()
            raise AssertionError(f"{error}; status={status!r}; toast={toast!r}; "
                                 f"note={note.read_bytes().decode()!r}; created={creates!r}") from None

    page.goto(origin)
    expect(toolbar).to_be_disabled()
    open_note()
    mode("edit").click()
    expect(toolbar).to_be_enabled()
    edit.press("Control+Home")
    for _ in range(len("BEFORE ")):
        edit.press("ArrowRight")
    for _ in "SELECT":
        edit.press("Shift+ArrowRight")
    assert page.evaluate("window.getSelection().toString()") == "SELECT"
    page.locator("#diagramMenuBtn").click()
    toolbar.click()
    inline_ready()
    path, = creates
    expected_note = f"BEFORE SELECT\n\n![[{path}]]\n\n AFTER\n\nTail intact\n"
    assert Path(path).suffix == f".{format}"
    assert not objects(path)
    if drawio:
        edit_drawio_label(None, "Drawio first save")
    else:
        draw_rectangle()
    save_inline.click()
    expect(panel.locator("[data-drawio-status]")).to_have_text("Diagramme enregistré.", timeout=10000)
    saved = objects(path)
    if drawio:
        assert saved == ["Drawio first save"], saved
    else:
        assert len(saved) == 1 and saved[0]["type"] == "rectangle", saved
    close_inline.click()
    expect(panel).to_be_hidden()
    await_note(lambda content: content == expected_note,
               "Markdown save did not preserve the selection and surrounding text at the active cursor")
    print(f"PASS [{label}]: Edit toolbar, exact standalone Markdown at selection head, inline edit and native file save", flush=True)

    page.reload(wait_until="domcontentloaded", timeout=12000)
    open_note()
    mode("edit").click()
    body_trigger = page.get_by_role("button", name=f"Modifier avec {label}: {path}", exact=True)
    body_trigger.click()
    inline_ready()
    # Editing the restored shape in draw.io, or adding a second Excalidraw shape,
    # proves that the shape saved before reload was restored to the editor.
    if drawio:
        edit_drawio_label("Drawio first save", "Drawio after reload")
    else:
        draw_rectangle()
    save_inline.click()
    expect(panel.locator("[data-drawio-status]")).to_have_text("Diagramme enregistré.", timeout=10000)
    if drawio:
        assert objects(path) == ["Drawio after reload"], objects(path)
    else:
        assert len(objects(path)) == 2, "Reopening did not preserve the original element"
    assert len(creates) == 1
    close_inline.click()
    expect(panel).to_be_hidden()
    print(f"PASS [{label}]: reload and Edit body reopen retain the existing shape when editing again", flush=True)

    mode("live").click()
    body_trigger.click()
    inline_ready()
    if drawio:
        expect(drawio_frame().get_by_text("Drawio after reload", exact=True)).to_be_visible()
    assert len(creates) == 1
    close_inline.click()
    expect(panel).to_be_hidden()
    edit.press("Control+End")
    page.locator("#diagramMenuBtn").click()
    toolbar.click()
    inline_ready()
    assert len(creates) == 2 and not objects(creates[-1])
    expect(panel.locator("[data-drawio-title]")).to_have_text(creates[-1])
    close_inline.click()
    expect(panel).to_be_hidden()
    await_note(lambda content: f"![[{creates[-1]}]]" in content.splitlines(), "Live embed not persisted")
    print(f"PASS [{label}]: Live Preview body reopen and toolbar creation both inline", flush=True)

    mode("split").click()
    edit.press("Control+End")
    page.locator("#diagramMenuBtn").click()
    toolbar.click()
    dialog_ready()
    assert len(creates) == 3 and not objects(creates[-1])
    expect(dialog.locator("#diagramCurrentPath")).to_have_text(creates[-1])
    expect(panel).to_be_hidden()
    dialog.locator("#diagramClose").click()
    expect(dialog).to_be_hidden()
    await_note(lambda content: all(f"![[{path}]]" in content.splitlines() for path in creates),
               "Not all three toolbar creations persisted as standalone Markdown lines")
    markdown_before_reopen = note.read_bytes()
    for current in ("split", "view"):
        mode(current).click()
        if current == "view":
            expect(toolbar).to_be_hidden()
            toolbar.evaluate("(button) => button.click()")  # Guard, even without the CSS restriction.
        expect(page.locator("#preview figure").filter(has_text=path).locator("img")).to_be_visible()
        page.locator('#preview a[href^="vault-diagram:"]').filter(has_text=path).click()
        dialog_ready()
        expect(dialog.locator("#diagramCurrentPath")).to_have_text(path)
        if drawio:
            expect(dialog.frame_locator("iframe").get_by_text("Drawio after reload", exact=True)).to_be_visible()
        expect(panel).to_be_hidden()
        assert len(creates) == 3
        dialog.locator("#diagramClose").click()
        expect(dialog).to_be_hidden()
        assert page.locator("body").get_attribute("data-mode") == current
    assert sorted(p.name for p in vault.glob(f"*.{format}")) == sorted(creates)
    assert note.read_bytes() == markdown_before_reopen, "Reopening an existing diagram changed its note"
    assert not errors, errors
    assert not external, external
    print(f"PASS [{label}]: Split toolbar opens Diagrammes; Split/View preview title reopens; View toolbar cannot create", flush=True)


def png_bytes(width, height):
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * width for _ in range(height))
    chunk = lambda kind, data: (len(data).to_bytes(4, "big") + kind + data +
                                zlib.crc32(kind + data).to_bytes(4, "big"))
    header = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 2, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


LINKED_SCENE = {"type": "excalidraw", "version": 2, "source": "tnr", "appState": {}, "files": {}, "elements": [
    {"id": "lnk", "type": "text", "x": 100, "y": 100, "width": 120, "height": 25, "text": "Go to Cible",
     "originalText": "Go to Cible", "fontSize": 20, "fontFamily": 1, "textAlign": "left", "verticalAlign": "top",
     "version": 1, "versionNonce": 1, "seed": 1, "link": "[[Cible]]"}]}
DRAWING_NOTE = ("---\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n---\nHead kept\n\n# Excalidraw Data\n"
                "## Text Elements\nGo to Cible ^lnk\n\n## Element Links\nlnk: [[Cible]]\n\n%%\n## Drawing\n```json\n"
                + json.dumps(LINKED_SCENE) + "\n```\n%%\n")


def drive_drawing_note(page, origin, token, vault):
    """Obsidian `.excalidraw.md` notes: full-tab drawing, sync, links, drops, export and creation."""
    errors, external = [], []

    def handle(route):
        external.append(urlsplit(route.request.url).hostname)
        route.abort()

    page.route(lambda url: not url.startswith(origin + "/"), handle)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(
        f"if (window === window.top && location.origin === {json.dumps(origin)}) "
        f"localStorage.setItem('serverToken', {json.dumps(token)});"
    )
    page.set_default_timeout(15000)
    drawing = vault / "Dessin.excalidraw.md"
    drawing.write_text(DRAWING_NOTE, encoding="utf-8")
    (vault / "Cible.md").write_text("# Cible\n", encoding="utf-8")
    (vault / "pic.png").write_bytes(png_bytes(40, 30))
    view = page.locator("#editorView")
    canvas = page.locator("#drawingHost canvas.interactive")
    toggle = page.locator("#drawingToggleBtn")
    tabs = page.locator("#fileTabs [role=tab]")

    def open_drawing():
        page.locator(".note-item").filter(has_text="Dessin").click()
        expect(view).to_have_class(re.compile(r"\bdrawing-active\b"))
        expect(canvas).to_be_visible()
        expect(toggle).to_be_visible()
        return canvas.bounding_box()

    def saved(check, message):
        eventually(lambda: check(drawing.read_text(encoding="utf-8")), message, lambda: page.wait_for_timeout(100))

    page.goto(origin)
    box = open_drawing()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    # The link icon sits at the top-right corner of the centred text element.
    page.mouse.move(cx + 68, cy - 33)
    page.mouse.click(cx + 68, cy - 33)
    expect(page.locator("#noteTitle")).to_have_text("Cible.md")
    expect(view).not_to_have_class(re.compile(r"\bdrawing-active\b"))
    expect(toggle).to_be_hidden()
    print("PASS [Excalidraw note]: drawing opens full tab; [[wiki]] element link opens its note", flush=True)

    box = open_drawing()
    x, y = box["x"] + box["width"] * .6, box["y"] + box["height"] * .6
    page.mouse.click(box["x"] + 40, box["y"] + box["height"] - 40)
    page.keyboard.press("2")
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 90, y + 60, steps=8)
    page.mouse.up()
    saved(lambda text: '"rectangle"' in text, "Drawing change not written back to the note")
    text = drawing.read_text(encoding="utf-8")
    assert text.startswith("---\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n---\nHead kept\n\n\n# Excalidraw Data\n"), text
    assert "Go to Cible ^lnk" in text and "lnk: [[Cible]]" in text, text
    assert '"files": {}' in text and text.endswith("```\n%%\n"), text
    png = vault / "Dessin.excalidraw.png"
    eventually(lambda: png.is_file() and png.read_bytes().startswith(b"\x89PNG"),
               "PNG export missing", lambda: page.wait_for_timeout(100))
    print("PASS [Excalidraw note]: edits saved in plugin format, user head kept, sibling PNG exported", flush=True)

    def drop(path, dx, dy):
        page.evaluate("""([path, x, y]) => {
          const target = document.querySelector('#drawingHost canvas.interactive');
          const data = new DataTransfer();
          data.setData('application/x-lgo-sidian-path', path);
          data.setData('text/plain', `[[${path}]]`);
          for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type,
            { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        }""", [path, box["x"] + dx, box["y"] + dy])

    drop("Cible.md", box["width"] * .45, box["height"] * .3)
    saved(lambda text: re.search(r"^Cible \^\S+$", text, re.M) and text.count(": [[Cible]]") == 2,
          "Dropped note is not a linked text element")
    drop("pic.png", box["width"] * .35, box["height"] * .7)
    saved(lambda text: re.search(r"## Embedded Files\n[0-9a-f]{40}: \[\[pic\.png\]\]\n", text),
          "Dropped image is not an embedded vault file")
    assert '"image"' in drawing.read_text(encoding="utf-8")
    print("PASS [Excalidraw note]: explorer drops add a [[note]] link and an embedded vault image", flush=True)

    toggle.click()
    expect(view).not_to_have_class(re.compile(r"\bdrawing-active\b"))
    expect(page.locator(".cm-content")).to_contain_text("Excalidraw Data")
    toggle.click()
    expect(canvas).to_be_visible()
    expect(page.locator("#drawingHost canvas.excalidraw__canvas").first).to_be_visible()
    print("PASS [Excalidraw note]: Markdown/drawing toggle", flush=True)

    page.locator(".note-item").filter(has_text="Fixture").click()
    expect(view).not_to_have_class(re.compile(r"\bdrawing-active\b"))
    page.locator('button[data-mode="edit"]').click()
    page.locator(".cm-content").press("Control+End")
    page.locator("#diagramMenuBtn").click()
    page.locator("#newExcalidrawBtn").click()
    created = eventually(lambda: [path for path in vault.glob("Drawing *.excalidraw.md")], "No drawing note created")
    expect(tabs).to_have_count(2)
    expect(canvas).to_be_visible()
    assert len(created) == 1, created
    assert created[0].read_text(encoding="utf-8").startswith("---\n\nexcalidraw-plugin: parsed\n")
    embed = f"![[{created[0].name}]]"
    eventually(lambda: embed in (vault / "Fixture.md").read_text(encoding="utf-8").splitlines(),
               "New drawing not embedded in the source note", lambda: page.wait_for_timeout(100))
    assert not list(vault.glob("*.excalidraw")), "Toolbar still creates native .excalidraw files"
    tabs.first.click()
    expect(view).not_to_have_class(re.compile(r"\bdrawing-active\b"))
    expect(page.locator(".cm-content")).to_contain_text(embed)
    expect(page.locator(".diagram-inline-trigger")).to_have_count(0)
    assert not errors, errors
    assert not external, external
    print("PASS [Excalidraw note]: toolbar creates an embedded .excalidraw.md drawing in a new tab", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    surface = parser.add_mutually_exclusive_group()
    surface.add_argument("--drawio", action="store_true")
    surface.add_argument("--http", action="store_true")
    args = parser.parse_args()
    if args.http:
        with fixture() as (endpoint, token, vault):
            subprocess.run(
                ["node", "--test", "tests/api.test.mjs"], cwd=ROOT, check=True,
                env={**os.environ, "LGO_SIDIAN_TEST_URL": endpoint, "LGO_SIDIAN_TEST_TOKEN": token,
                     "LGO_SIDIAN_TEST_VAULT": str(vault)},
            )
    else:
        with sync_playwright() as playwright, fixture(NOTE) as (endpoint, token, vault), \
                browser_site(endpoint) as (origin, creates):
            browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chromium"),
                                                 args=["--no-proxy-server"])
            page = browser.new_page(viewport={"width": 1440, "height": 920})
            try:
                if args.drawio:
                    drive(page, origin, token, vault, creates, "drawio")
                else:
                    drive_drawing_note(page, origin, token, vault)
            finally:
                page.unroute_all(behavior="ignoreErrors")
                page.close(run_before_unload=False)
                browser.close()
