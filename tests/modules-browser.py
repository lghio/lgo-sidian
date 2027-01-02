"""Optional Edge TNR: python tests/modules-browser.py (Python Playwright + existing builds).

Uses the current frontend-dist and debug server, without compiling either.
PLAYWRIGHT_CHANNEL=chromium uses Playwright Chromium instead of installed Edge.
No native clipboard writes; the browser mock consumes the ClipboardItem.
"""
from base64 import b64decode
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import mkdtemp
from threading import Thread
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import time

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "src-tauri/target/frontend-dist"
SERVER = ROOT / "src-tauri/target/debug" / ("lgo-sidian-server.exe" if os.name == "nt" else "lgo-sidian-server")
MODULES = ("tables", "galleries", "tasks", "diagrams", "copy-html")
SELECTED = """---
qa_metadata: omitted
---
# Copie synthétique

Texte **gras**, ~~rayé~~ et [[Cible|Alias de copie]].

![[Images/pixel.png|Pixel HTML]]

<em data-qa="raw">HTML brut synthétique</em>
"""
TABLE = "| Étiquette | Valeur |\n| :--- | ---: |\n| gauche\\|droite | [[Cible|Alias tableau]] |\n| =42 | un, \"deux\" |"
NOTE = SELECTED + "\n" + TABLE + """

```img-gallery
path: Images
```

```tasks
not done
```

- [ ] Tâche synthétique QA

![[schema.drawio|Schéma synthétique]]
"""
CSV = 'Étiquette,Valeur\r\ngauche|droite,[[Cible|Alias tableau]]\r\n\'=42,"un, ""deux"""'
PIXEL = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=")
DRAWING = (
    '<mxfile><diagram id="qa" name="QA"><mxGraphModel><root><mxCell id="0"/>'
    '<mxCell id="1" parent="0"/><mxCell id="2" value="QA" vertex="1" parent="1">'
    '<mxGeometry x="10" y="10" width="100" height="30" as="geometry"/></mxCell>'
    '</root></mxGraphModel></diagram></mxfile>'
)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def current_bundle():
    sources = [ROOT / "src/index.html", *ROOT.glob("src/js/**/*.js"), *ROOT.glob("src/css/**/*.css")]
    newest = max(path.stat().st_mtime_ns for path in sources)
    index = DIST / "index.html"
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if index.is_file() and index.stat().st_mtime_ns >= newest:
            match = re.search(r'<script[^>]+src="(/assets/[^"]+\.js)"', index.read_text(encoding="utf-8"))
            if match:
                bundle = DIST / match[1].lstrip("/")
                if bundle.is_file() and bundle.stat().st_mtime_ns >= newest:
                    return bundle.name
        time.sleep(0.25)
    raise RuntimeError("No current frontend-dist bundle after 45 seconds; this test does not build it")


@contextmanager
def fixture(root):
    assert SERVER.is_file(), "Missing existing debug HTTP server"
    vault = root / "vault"
    (vault / "Images").mkdir(parents=True)
    note = vault / "Scenario.md"
    note.write_bytes(NOTE.encode())
    (vault / "Cible.md").write_bytes(b"# Cible QA\n")
    (vault / "Images/pixel.png").write_bytes(PIXEL)
    (vault / "schema.drawio").write_bytes(DRAWING.encode())
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    endpoint = f"http://{address}"
    token = secrets.token_hex(24)
    system_keys = ("SYSTEMROOT", "WINDIR", "PATH", "PATHEXT", "SYSTEMDRIVE")
    env = {key: os.environ[key] for key in system_keys if key in os.environ}
    env.update(TEMP=str(root), TMP=str(root), TMPDIR=str(root),
               LGO_SIDIAN_BIND=address, LGO_SIDIAN_VAULT=str(vault),
               LGO_SIDIAN_CONFIG_DIR=str(root / "config"), LGO_SIDIAN_INDEX_DIR=str(root / "index"),
               LGO_SIDIAN_TOKEN=token, LGO_SIDIAN_REQUIRE_AUTH="1")
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with subprocess.Popen([str(SERVER)], cwd=root, env=env,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                assert process.poll() is None, f"Fixture server exited ({process.returncode})"
                try:
                    with opener.open(endpoint + "/api/health", timeout=1) as response:
                        health = json.load(response)
                    req = Request(endpoint + "/api/notes", headers={"Authorization": f"Bearer {token}"})
                    with opener.open(req, timeout=1) as response:
                        info = json.load(response)
                    assert health["status"] == "ok" and Path(info["rootPath"]).resolve() == vault
                    assert {item["relativePath"] for item in info["notes"]} == {"Scenario.md", "Cible.md"}
                    print(f"Fixture: HTTP {health.get('version', '?')}, PID {process.pid}; isolated vault verified", flush=True)
                    break
                except OSError:
                    time.sleep(0.05)
            else:
                raise RuntimeError("Could not verify the isolated fixture server")
            yield endpoint, token, note
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)
            print(f"Fixture server PID {process.pid} stopped", flush=True)


class StaticSite(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        path = Path(self.translate_path(self.path)).resolve()
        if path != DIST and (not path.is_relative_to(DIST) or not path.is_file()):
            return self.send_error(404)
        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass


@contextmanager
def built_site():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticSite, directory=DIST)) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def isolated_edge(pw, root, channel):
    # Own the Edge PID and profile explicitly. The standard Playwright
    # launch/close path can hang in this Windows environment after Edge exits.
    if channel == "chromium":
        exe = Path(pw.chromium.executable_path)
    elif channel == "msedge":
        install_dirs = [Path(os.environ[key]) for key in ("ProgramFiles(x86)", "ProgramFiles") if key in os.environ]
        exe = next((base / "Microsoft/Edge/Application/msedge.exe" for base in install_dirs
                    if (base / "Microsoft/Edge/Application/msedge.exe").is_file()),
                   Path(shutil.which("msedge") or "msedge.exe"))
    else:
        raise ValueError("PLAYWRIGHT_CHANNEL must be msedge or chromium")
    assert exe.is_file(), f"Browser executable missing ({channel})"
    profile = root / "edge-profile"
    args = [
        str(exe), f"--user-data-dir={profile}", "--headless=new", "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0", "--disable-background-networking", "--disable-component-update",
        "--disable-sync", "--no-first-run", "--no-proxy-server", "--no-startup-window",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ]
    with subprocess.Popen(args, cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        browser = None
        try:
            port_file = profile / "DevToolsActivePort"
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                assert process.poll() is None, f"Headless browser exited ({process.returncode})"
                if port_file.is_file():
                    lines = port_file.read_text(encoding="ascii").splitlines()
                    if len(lines) == 2 and lines[0].isdigit():
                        browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{lines[0]}", timeout=9000)
                        break
                time.sleep(0.05)
            assert browser is not None, "Browser did not start its loopback DevTools port"
            print(f"{channel} {browser.version} headless PID {process.pid}", flush=True)
            yield browser
        finally:
            if browser and browser.is_connected():
                try:
                    browser.new_browser_cdp_session().send("Browser.close")
                except Exception:
                    if process.poll() is None:
                        process.terminate()
                finally:
                    browser.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=8)
            print(f"Browser PID {process.pid} stopped", flush=True)


INSTRUMENTATION = """(() => {
  const fetchNative = window.fetch.bind(window);
  const hold = ['/api/gallery', '/api/tasks/query'];
  const delayed = window.qaDelayed = {};
  if (!sessionStorage.getItem('qaReplied')) {
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      const response = await fetchNative(input, init);
      if (hold.includes(path) && !delayed[path]) {
        await new Promise(resolve => {
          delayed[path] = { release: resolve, status: response.status, parsed: false };
        });
        const parse = response.json.bind(response);
        response.json = async () => {
          const result = await parse();
          delayed[path].parsed = true;
          return result;
        };
      }
      return response;
    };
  }
  const nativeItem = window.ClipboardItem;
  const clip = navigator.clipboard;
  const qa = window.qaClipboard = { writes: [], deny: false, kind: 'native' };
  Object.defineProperty(clip, 'write', { value: function(items) {
    const e = window.event;
    const attempt = {
      active: navigator.userActivation.isActive, trusted: e?.isTrusted, event: e?.type,
      sameReceiver: this === clip, count: items.length, native: !!nativeItem && items[0] instanceof nativeItem,
      types: items[0].types.slice(),
    };
    qa.writes.push(attempt);
    if (qa.deny) return Promise.reject(new DOMException('QA denies write', 'NotAllowedError'));
    return Promise.all(attempt.types.map(async type => {
      const blob = await items[0].getType(type);
      return [type, { type: blob.type, blob: blob instanceof Blob, text: await blob.text() }];
    })).then(parts => { attempt.parts = Object.fromEntries(parts); },
      error => { attempt.error = String(error); throw error; });
  }});
  (async () => {
    try {
      const data = Object.fromEntries(['text/html', 'text/plain'].map(type =>
        [type, Promise.resolve(new Blob(['probe'], { type }))]));
      const probe = new nativeItem(data);
      for (const type of Object.keys(data)) {
        const blob = await probe.getType(type);
        if (!(blob instanceof Blob) || blob.type !== type || await blob.text() !== 'probe') {
          throw new Error('native ClipboardItem did not expose the original Blob');
        }
      }
    } catch (error) {
      qa.kind = 'constructor spy';
      qa.nativeProbeError = String(error);
      window.ClipboardItem = class {
        constructor(formats) { this.formats = formats; this.types = Object.keys(formats); }
        getType(type) { return Promise.resolve(this.formats[type]); }
      };
    } finally { qa.ready = true; }
  })();
})()"""

CM = """(() => {
  const content = document.querySelector('.cm-content');
  return content.cmTile?.root?.view ?? content.cmView?.view;
})()"""


def drive(context, origin, endpoint, token, note):
    api, blocked, errors = [], [], []
    delayed_paths = {"/api/gallery", "/api/tasks/query"}
    original = note.read_bytes(), note.stat().st_mtime_ns
    opener = build_opener(ProxyHandler({}), NoRedirect())
    page = context.new_page()
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: errors.append(str(error)))

    def handle(route):
        req = route.request
        if not req.url.startswith(origin + "/"):
            # The Rust renderer emits a custom desktop asset scheme here. It
            # is checked in the clipboard HTML, never sent to any network.
            if req.url != "vault-asset:Images/pixel.png":
                blocked.append(urlsplit(req.url).scheme)
            return route.abort()
        suffix = req.url[len(origin):]
        path = urlsplit(suffix).path
        if not path.startswith("/api/"):
            return route.continue_()
        api.append((req.method, path, req.post_data_json if req.post_data else None))
        if path == "/api/vault/events":
            return route.fulfill(status=503)  # Not testing long-poll; avoid a pending fixture request.
        headers = {"Authorization": f"Bearer {token}"}
        if content_type := req.headers.get("content-type"):
            headers["Content-Type"] = content_type
        outgoing = Request(endpoint + suffix, data=req.post_data_buffer, headers=headers, method=req.method)
        try:
            response = opener.open(outgoing, timeout=8)
        except HTTPError as error:
            response = error
        with response:
            route.fulfill(status=response.status, content_type=response.headers.get_content_type(),
                          body=response.read())

    context.route("**/*", handle)
    context.add_init_script(
        f"if (window === window.top && location.origin === {json.dumps(origin)}) {{ {INSTRUMENTATION}; }}"
    )
    mode = lambda name: page.locator(f'button[data-mode="{name}"]')
    checkbox = lambda name: page.locator(f'[data-builtin-module="{name}"]')
    editor = page.locator(".cm-content")
    table = page.locator("#preview table")
    gallery = page.locator("#preview .img-gallery img")
    tasks = page.locator("#preview .tasks-result")
    diagram = page.locator("#preview figure.diagram-embed")
    diagram_link, diagram_img = diagram.locator("a"), diagram.locator("img")
    toast = page.locator("#toast")
    switcher = page.locator("#switcherInput")

    def open_note():
        page.locator(".note-item").filter(has_text="Scenario").click()
        expect(page.locator("#noteTitle")).to_have_text("Scenario.md")

    def settings():
        page.locator("#settingsBtn").click()
        tab = page.get_by_role("tab", name="Modules intégrés")
        tab.click()
        expect(tab).to_have_attribute("aria-selected", "true")

    def raw_blocks():
        expect(page.locator("#preview pre > code.language-img-gallery")).to_have_text("path: Images")
        expect(page.locator("#preview pre > code.language-tasks")).to_have_text("not done")
        expect(page.locator("#preview .img-gallery-block, #preview .tasks-block")).to_have_count(0)

    def read_editor():
        return page.evaluate(f"() => ({CM}).state.doc.toString()")

    def select(start, end):
        # Set only the CodeMirror selection at deterministic offsets; actual
        # commands below run through trusted Playwright keyboard/mouse events.
        page.evaluate(f"""([a, b]) => {{
          const view = {CM};
          view.focus();
          view.dispatch({{ selection: {{ anchor: a, head: b }}, scrollIntoView: true }});
        }}""", [start, end])
        expect(editor).to_be_focused()

    def palette(query):
        page.keyboard.press("Control+p")
        expect(switcher).to_be_focused()
        switcher.fill(query)
        return page.get_by_role("option").filter(has_text=query)

    def counts(paths):
        return sum(path in paths for _, path, _ in api)

    def untouched(stage):
        assert read_editor() == NOTE, f"{stage}: editor changed"
        assert (note.read_bytes(), note.stat().st_mtime_ns) == original, f"{stage}: on-disk note changed"
        assert not [(m, p) for m, p, _ in api if m in ("PUT", "DELETE")
                    or (m == "POST" and p.startswith(("/api/notes", "/api/diagrams")))], stage

    def diagram_preview():
        expect(diagram_img).to_be_visible(timeout=20000)
        page.wait_for_function(
            """() => document.querySelector('#preview figure.diagram-embed img')?.naturalWidth > 0"""
        )
        return diagram_img.get_attribute("src")

    page.goto(origin)
    mode("edit").click()
    open_note()
    mode("split").click()
    expect(page.locator("body")).to_have_attribute("data-mode", "split")
    expect(table.locator("tbody tr").first.locator("td")).to_have_text(["gauche|droite", "Alias tableau"])
    expect(table.get_by_role("link", name="Alias tableau")).to_have_attribute("href", "vault-note:Cible.md")
    expect(page.locator("#preview .img-gallery-status")).to_be_visible()
    expect(page.locator("#preview .tasks-loading")).to_be_visible()
    png = diagram_preview()
    assert png.startswith("data:image/png;base64,")

    settings()
    for module in MODULES:
        expect(checkbox(module)).to_be_checked()
        checkbox(module).uncheck()
    page.locator("#file-tab-close-settings").click()
    raw_blocks()
    expect(page.locator("#tableToolsBtn")).to_be_hidden()
    expect(page.locator("#simpleTableBtn")).to_be_enabled()
    expect(page.locator("#viewDiagramsBtn, #diagramViewBar, #newDrawioBtn, #newExcalidrawBtn").filter(visible=True)).to_have_count(0)
    expect(diagram_link).to_have_attribute("aria-disabled", "true")
    expect(diagram_link).to_have_attribute("tabindex", "-1")
    assert diagram_preview() == png
    diagram_requests = counts({"/api/diagrams", "/api/diagrams/schema.drawio"})
    # Dispatch to the disabled link too, to check its handler, not just CSS.
    diagram_link.dispatch_event("click")
    expect(page.locator("#diagramDialog[open], #drawioInlinePanel:not([hidden])")).to_have_count(0)
    assert counts({"/api/diagrams", "/api/diagrams/schema.drawio"}) == diagram_requests
    expect(palette("Diagrammes")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(palette("Copier en HTML")).to_have_count(0)
    page.keyboard.press("Escape")

    pending = page.evaluate("Object.fromEntries(Object.entries(qaDelayed).map(([path, x]) => [path, x.status]))")
    assert pending == {path: 200 for path in delayed_paths}, pending
    page.evaluate("""() => {
      sessionStorage.setItem('qaReplied', 'yes');
      Object.values(qaDelayed).forEach(item => item.release());
    }""")
    page.wait_for_function("Object.values(qaDelayed).every(item => item.parsed)")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    hold_counts = counts(delayed_paths)
    assert hold_counts == len(delayed_paths), "Disabled modules made another request"
    raw_blocks()
    page.reload()
    settings()
    for module in MODULES:
        expect(checkbox(module)).not_to_be_checked()
    page.locator("#file-tab-close-settings").click()
    open_note()
    raw_blocks()
    assert diagram_preview() == png, "Reload with diagram editing disabled lost the preview"
    assert counts(delayed_paths) == hold_counts
    assert counts({"/api/diagrams"}) == 0
    # `![[Images/pixel.png]]` is a core image embed (not the galleries module): it still renders.
    page.wait_for_function(
        "() => document.querySelector('#preview img.vault-image[data-vault-asset=\"Images/pixel.png\"]')?.naturalWidth === 1")
    page.locator("#galleryBtn").click()
    expect(page.locator("#vaultGalleryGrid button[data-path='Images/pixel.png'] img")).to_be_visible()
    page.locator("#vaultGalleryGrid button[data-path='Images/pixel.png']").click()
    expect(page.locator("#vaultGalleryOriginal img")).to_be_visible()
    expect(page.locator("#galleryLightbox")).to_be_hidden()
    page.keyboard.press("Escape")
    page.locator("#file-tab-close-gallery").click()
    raw_blocks()
    assert counts(delayed_paths) == hold_counts
    print("PASS: Vault Gallery works with Markdown galleries disabled and returns to the note", flush=True)
    mode("edit").click()
    expect(page.locator(".drawio-inline-trigger")).to_have_count(0)
    mode("live").click()
    expect(page.locator("#cmHost .lp-codeblock").filter(has_text="path: Images")).to_be_visible()
    expect(page.locator("#cmHost .lp-codeblock").filter(has_text="not done")).to_be_visible()
    expect(page.locator("#cmHost .lp-table")).to_be_visible()
    assert counts(delayed_paths) == hold_counts
    mode("split").click()
    raw_blocks()
    untouched("disable and reload")
    print("PASS: module defaults/off persistence, raw blocks, delayed real responses ignored, diagram preview preserved", flush=True)

    settings()
    for module in MODULES:
        checkbox(module).check()
    page.locator("#file-tab-close-settings").click()
    expect(tasks).to_contain_text("Tâche synthétique QA")
    expect(gallery).to_be_visible()
    page.reload()
    settings()
    for module in MODULES:
        expect(checkbox(module)).to_be_checked()
    page.locator("#file-tab-close-settings").click()
    open_note()
    expect(tasks).to_contain_text("Tâche synthétique QA")
    expect(gallery).to_be_visible()
    page.wait_for_function("() => document.querySelector('#preview .img-gallery img')?.naturalWidth === 1")
    gallery.click()
    expect(page.locator("#galleryLightbox")).to_be_visible()
    expect(page.locator("#vaultGalleryLightbox")).to_be_hidden()
    page.keyboard.press("Escape")
    expect(page.locator("#galleryLightbox")).to_be_hidden()
    expect(page.locator("#tableToolsBtn")).to_be_enabled()
    expect(page.locator("#viewDiagramsBtn")).to_be_visible()
    expect(diagram_link).not_to_have_attribute("aria-disabled", "true")
    assert diagram_preview() == png
    assert all(counts({path}) >= 3 for path in delayed_paths)
    assert counts({"/api/attachments/Images/pixel.png"}) > 0
    mode("edit").click()
    # Keep an inline session open at the read boundary without initializing the
    # embedded canvas. The toggle must reject every open session, not just
    # those with a draft whose contents could be serialized.
    page.evaluate("""() => {
      const request = window.fetch;
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path === '/api/diagrams/schema.drawio') {
          window.fetch = request;
          return new Promise(resolve => {
            window.qaFinishDiagramRead = () => resolve(new Response('{}', { status: 503 }));
          });
        }
        return request(input, init);
      };
    }""")
    page.locator(".drawio-inline-trigger button").click()
    expect(page.locator("#drawioInlinePanel")).to_be_visible()
    # Settings is a workspace tab: an open canvas keeps the focus, like every other tab.
    page.locator("#settingsBtn").click()
    expect(page.locator("#settings-panel")).to_be_hidden()
    expect(page.locator("#toast")).to_contain_text("Fermez le canevas")
    expect(page.locator("#file-tab-settings")).to_have_count(0)
    page.locator("[data-drawio-close]").click()
    page.evaluate("qaFinishDiagramRead()")
    expect(page.locator("#drawioInlinePanel")).to_be_hidden()
    mode("split").click()
    expect(table).to_be_visible()
    untouched("re-enable and reload")
    print("PASS: module re-enable persistence; Tasks and gallery restored; open diagram session guard", flush=True)

    page.wait_for_function("qaClipboard.ready === true")
    clipboard_kind = page.evaluate("qaClipboard.kind")
    if clipboard_kind != "native":
        print("LIMIT: constructor spy; " + page.evaluate("qaClipboard.nativeProbeError"), flush=True)
    select(0, 0)
    renders = counts({"/api/render"})
    expect(palette("Copier en HTML")).to_be_visible()
    switcher.press("Enter")
    expect(toast).to_contain_text("Sélectionnez du texte Markdown")
    assert page.evaluate("qaClipboard.writes.length") == 0 and counts({"/api/render"}) == renders

    select(0, len(SELECTED))
    expect(palette("Copier en HTML")).to_be_visible()
    with page.expect_response(lambda r: urlsplit(r.url).path == "/api/render"
                              and r.request.post_data_json["content"] == SELECTED) as response:
        switcher.press("Enter")
    expect(toast).to_have_text("Sélection copiée en HTML.")
    assert response.value.ok
    assert response.value.request.post_data_json == {"content": SELECTED, "sourcePath": "Scenario.md"}
    rendered = response.value.json()["html"]
    attempt = page.evaluate("qaClipboard.writes[0]")
    assert attempt["count"] == 1 and attempt["sameReceiver"]
    assert attempt["native"] == (clipboard_kind == "native")
    assert attempt["active"] and attempt["trusted"] and attempt["event"] == "keydown", attempt
    assert sorted(attempt["types"]) == ["text/html", "text/plain"]
    assert attempt["parts"] == {
        "text/html": {"type": "text/html", "blob": True, "text": rendered},
        "text/plain": {"type": "text/plain", "blob": True, "text": SELECTED},
    }
    media = page.evaluate("""html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const img = doc.querySelector('img');
      return [doc.querySelector('h1')?.textContent, doc.querySelector('strong')?.textContent,
              doc.querySelector('del')?.textContent, doc.querySelector('a')?.getAttribute('href'),
              img?.dataset.vaultAsset, img?.alt];
    }""", rendered)
    assert media == ["Copie synthétique", "gras", "rayé", "vault-note:Cible.md", "Images/pixel.png", "Pixel HTML"]
    assert all(value not in rendered for value in ("qa_metadata", "Alias tableau", 'data-qa="raw"'))

    page.evaluate("qaClipboard.deny = true")
    select(0, len(SELECTED))
    renders = counts({"/api/render"})
    palette("Copier en HTML").click()
    expect(toast).to_have_text("L’accès au presse-papiers a été refusé.")
    assert page.evaluate("qaClipboard.writes.length") == 2 and counts({"/api/render"}) == renders
    denied = page.evaluate("qaClipboard.writes[1]")
    assert denied["active"] and denied["trusted"] and denied["event"] == "click", denied
    mode("view").click()
    expect(palette("Copier en HTML")).to_have_count(0)
    page.keyboard.press("Escape")
    mode("split").click()
    expect(table).to_be_visible()
    untouched("copy")
    print(f"PASS: copy ({clipboard_kind}), trusted gesture, getType blobs/Comrak/media, empty/refused, no note writes", flush=True)

    # Read-only export, then genuine table keystrokes with undo.
    pos = NOTE.index('un, "deux"')
    select(pos, pos)
    page.locator("#tableToolsBtn").click()
    expect(page.locator("#tableToolbar")).to_be_visible()
    expect(page.locator('#tableToolbar [data-table-action="add-row"]')).to_be_visible()
    page.locator("#tableToolbar [data-table-more]").click()
    expect(page.locator("#tableCommand")).to_have_value("format")
    page.locator("#tableCommand").select_option("export-csv")
    with page.expect_download() as downloaded:
        page.locator('#tableForm button[type="submit"]').click()
    download = downloaded.value
    assert download.suggested_filename == "table.csv"
    assert download.path().read_bytes() == CSV.encode()
    page.locator("#tableCloseBtn").click()
    untouched("CSV")

    select(pos, pos)
    editor.press("Tab")
    edited = read_editor()
    assert edited != NOTE, "Tab did not edit the table"
    expect(table.locator("tbody tr")).to_have_count(3)
    expect(table.locator("tbody tr").last.locator("td")).to_have_text(["", ""])
    expect(table.locator("tbody tr").first.locator("td")).to_have_text(["gauche|droite", "Alias tableau"])
    assert r"gauche\|droite" in edited and "[[Cible|Alias tableau]]" in edited
    caret = page.evaluate(f"""() => {{
      const view = {CM}, head = view.state.selection.main.head, line = view.state.doc.lineAt(head);
      return [line.text, head - line.from];
    }}""")
    assert re.fullmatch(r"\| +\| +\|", caret[0]) and caret[1] == 2, caret
    editor.press("Control+z")
    assert read_editor() == NOTE, "single undo must recover all original Markdown"
    expect(table.locator("tbody tr")).to_have_count(2)
    assert not errors, errors
    assert not blocked, blocked
    print("PASS: Split GFM, real CSV download (exact bytes), Tab appends a row, one-step undo", flush=True)


def main():
    bundle = current_bundle()
    root = Path(mkdtemp(prefix="lgo-sidian-modules-")).resolve()
    try:
        with fixture(root) as (endpoint, token, note), built_site() as origin, sync_playwright() as pw:
            channel = os.environ.get("PLAYWRIGHT_CHANNEL", "msedge")
            print(f"Bundle {bundle}", flush=True)
            with isolated_edge(pw, root, channel) as browser:
                context = browser.new_context(accept_downloads=True, service_workers="block",
                                              viewport={"width": 1500, "height": 1050})
                try:
                    drive(context, origin, endpoint, token, note)
                finally:
                    context.unroute_all(behavior="ignoreErrors")
                    context.close()
    finally:
        # Clear fixture data independently even if Windows retains a browser lock.
        for name in ("vault", "config", "index"):
            path = root / name
            if path.exists():
                shutil.rmtree(path)
        shutil.rmtree(root, ignore_errors=True)
        if root.exists():
            print(f"ENV: Windows retained part of isolated browser profile at {root}", flush=True)


if __name__ == "__main__":
    main()
