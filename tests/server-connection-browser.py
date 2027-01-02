"""Server connection TNR on built Vite assets, with no native or HTTP backend.

Run: python tests/server-connection-browser.py --dist <absolute-temp-dist> [scenario ...]
Build with Vite's Node API, envDir:false and a new lgo-server-connection-*/dist
under the system temp directory. Requires Python Playwright with its Chromium
runtime already installed. No browser profile is reused.
"""
import argparse
import json
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import gettempdir
from threading import Thread
from traceback import print_exc
from typing import Callable, NamedTuple
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


OLD, NEW = "qa-fixture-old", "qa-fixture-new"
ROOT = "C:/QA-in-memory-fixture"
NOTE = "Fixture.md"
NOTE_API = f"/api/notes/{NOTE}"
DATE = "2026-01-01T00:00:00Z"
WIDTH = {OLD: 318, NEW: 397}
ORIGINAL = {OLD: "# Ancienne identité\n\nTexte initial.\n", NEW: "# Nouvelle identité\n\nTexte distinct.\n"}
DRAFT = "---\ntitle: Brouillon éphémère\n---\n\n# Titre\n\n- **Garder** [[Fixture]]\n"
REJECTED = {"error": "qa-private-response qa-bogus-token", "code": "qa-unauthorized"}
ACCESS_HELP = (
    "Le serveur a refusé la demande faute de token valide. Ouvrez Paramètres → Connexion serveur "
    "et demandez un token valide à l’administrateur si nécessaire."
)
SAVE_HELP = (
    "Le serveur a refusé l’enregistrement faute de token valide. Le brouillon n’a pas été enregistré et "
    "reste dans cet onglet. Ouvrez Paramètres → Connexion serveur et demandez un token valide à "
    "l’administrateur si nécessaire."
)
SAVE_HELP_EN = (
    "The server rejected the save because it did not receive a valid token. Your draft was not saved and "
    "remains in this tab. Open Settings → Server connection and ask your administrator for a valid token if needed."
)
BLOCKED = "Le token n’a pas été modifié. Terminez l’action en cours ou résolvez l’échec d’enregistrement, puis réessayez."
STORAGE_ERROR = "Le navigateur a refusé le stockage local. Le token n’a pas été modifié."
CONFLICT = "Conflit : fichier modifié ailleurs"
FORBIDDEN = "Le serveur n’autorise pas l’enregistrement de cette note. Le brouillon reste dans cet onglet."
SAVE_FAILED = "Impossible d’enregistrer la note. Le brouillon reste dans cet onglet ; réessayez."
ERRORS = {
    401: REJECTED,
    403: {"error": "qa-fixture-forbidden", "code": "forbidden"},
    409: {"error": "CONFLICT: qa-fixture-modified"},
}
TAB, PANEL = "settingsTabServerConnection", "settingsPanelServerConnection"
INPUT, APPLY = "tokenInput", "serverTokenApply"
AUTH, APPLY_STATUS = "serverConnectionAuthStatus", "serverTokenApplyStatus"
DIALOG, DRAFT_BOX = "serverTokenDraftDialog", "serverTokenDraft"
CONFIRM, CONTINUE = "serverTokenDraftConfirmed", "serverTokenDraftContinue"

# Run before the app in each document. Seed only once, then observe the actual
# cache at boot (a later preferences response could mask failure to invalidate).
BOOT = """({ origin, token, deny }) => {
  if (window !== window.top || location.origin !== origin) return;
  const loads = Number(sessionStorage.getItem('qa-loads') || 0) + 1;
  sessionStorage.setItem('qa-loads', loads);
  if (loads === 1 && token) localStorage.setItem('serverToken', token);
  window.qaBoot = { loads, token: localStorage.getItem('serverToken'),
    width: localStorage.getItem('sidebarWidth') };
  if (deny) {
    const [method, key] = deny;
    const native = Storage.prototype[method];
    Storage.prototype[method] = function (name, ...args) {
      if (this === localStorage && name === key) throw new DOMException('QA fixture denial', 'SecurityError');
      return native.call(this, name, ...args);
    };
  }
}"""

IPC = """(() => {
  const replies = {
    get_app_info: { version: '0.0.0-fixture' },
    load_preferences_cmd: { sidebarWidth: 260 },
    get_ocr_status_cmd: { engine: 'none' },
    set_menu_state_cmd: null,
    'plugin:event|listen': 1,
    'plugin:event|unlisten': null,
    'plugin:updater|check': null,
  };
  let callback = 0;
  const calls = window.qaIpc = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++callback,
    invoke: async (name) => {
      calls.push(name);
      if (!Object.hasOwn(replies, name)) throw new Error('Unmocked IPC command: ' + name);
      return replies[name];
    },
  };
  window.qaUnknownIpc = () => calls.filter(name => !Object.hasOwn(replies, name));
})()"""


class StaticOnly(SimpleHTTPRequestHandler):
    """Even a missed browser route cannot reach an API or serve outside dist."""
    def send_head(self):
        path = urlsplit(self.path).path
        root = Path(self.directory)
        candidate = Path(self.translate_path("/index.html" if path == "/" else self.path)).resolve()
        if (path == "/api" or path.startswith("/api/") or not candidate.is_relative_to(root)
                or not candidate.is_file()
                or any(part.startswith(".") for part in candidate.relative_to(root).parts)):
            self.send_error(404)
            return None
        return super().send_head()

    def log_message(self, *_):
        pass

    def do_GET(self):
        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # A reload can cancel static requests.


@contextmanager
def serve(dist):
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticOnly, directory=str(dist))) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


class Call(NamedTuple):
    method: str
    path: str
    bearer: str
    body: dict | None


class MockApi:
    def __init__(self, context, origin, tauri):
        self.origin = origin
        self.tauri = tauri
        self.calls = []
        self.unexpected = []
        self.content = ORIGINAL.copy()
        self.reject_note_read = False
        self.put_status = 200
        self.hold_next_put = False
        self.held = None
        context.route("**/*", self.route)
        context.route_web_socket("**/*", self.block_ws)

    def block_ws(self, ws):
        self.unexpected.append("WebSocket request")
        ws.close()

    def route(self, route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(self.origin + "/"):
            self.unexpected.append(f"external request ({urlsplit(req.url).hostname})")
            return route.abort("blockedbyclient")
        if path != "/api" and not path.startswith("/api/"):
            return route.continue_()
        call = Call(req.method, path, req.headers.get("authorization", ""), req.post_data_json)
        self.calls.append(call)
        if self.tauri:
            self.unexpected.append(f"HTTP in Tauri: {call.method} {path}")
            return route.abort("blockedbyclient")
        identity = call.bearer.removeprefix("Bearer ")
        if not call.bearer.startswith("Bearer ") or identity not in ORIGINAL:
            return route.fulfill(status=401, json=REJECTED)
        if self.reject_note_read and (call.method, path) == ("GET", NOTE_API):
            return route.fulfill(status=401, json=REJECTED)
        if (call.method, path) == ("PUT", NOTE_API):
            if self.hold_next_put:
                self.hold_next_put = False
                self.held = (route, identity, call.body)
                return
            return self.respond_put(route, identity, call.body)
        responses = {
            "/api/info": {"version": "0.0.0-fixture"},
            "/api/notes": {"rootPath": ROOT, "notes": [{
                "relativePath": NOTE, "name": "Fixture", "modifiedAt": DATE, "sizeBytes": 40,
            }]},
            NOTE_API: self.note(identity),
            "/api/preferences": {"sidebarWidth": WIDTH[identity]},
            "/api/vault/events": {"cursor": 0, "events": []},
            "/api/vault/folders": [""],
            "/api/bookmarks": {"bookmarks": []},
            "/api/attachments": [],
            "/api/file-styles": {"version": 1, "files": {}, "folders": {}, "rules": []},
            "/api/links/backlinks": [],
            "/api/links/outgoing": [],
            "/api/links/mentions": [],
            "/api/ocr/status": {"engine": "none"},
        }
        if call.method == "GET" and path in responses:
            return route.fulfill(json=responses[path])
        self.unexpected.append(f"unmocked request: {call.method} {path}")
        return route.fulfill(status=404, json={"error": "unmocked fixture request"})

    def note(self, identity):
        revision = "qa-original" if self.content[identity] == ORIGINAL[identity] else "qa-saved"
        return {"relativePath": NOTE, "content": self.content[identity], "modifiedAt": DATE, "revision": revision}

    def respond_put(self, route, identity, body):
        if self.put_status == "network":
            return route.abort("failed")
        if self.put_status != 200:
            return route.fulfill(status=self.put_status, json=ERRORS[self.put_status])
        self.content[identity] = body["content"]
        return route.fulfill(json=self.note(identity))

    def release_put(self):
        assert self.held is not None, "No PUT reached the fixture response gate"
        held, self.held = self.held, None
        self.respond_put(*held)

    def assert_puts(self, *drafts):
        actual = [call for call in self.calls if call.method == "PUT"]
        expected = [Call("PUT", NOTE_API, f"Bearer {OLD}", {
            "content": draft, "expectedModifiedAt": DATE, "expectedRevision": "qa-original", "expectedRoot": ROOT,
        }) for draft in drafts]
        assert actual == expected, f"Unexpected PUTs (only the old identity may save): {actual!r}"


class App:
    def __init__(self, context, origin, *, token=OLD, deny=None, tauri=False):
        self.api = MockApi(context, origin, tauri)
        self.errors = []
        self.warnings = []
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("console", lambda msg: self.warnings.append(msg.text) if msg.type == "warning" else None)
        self.page.set_default_timeout(6000)
        self.page.clock.install()
        options = json.dumps({"origin": origin, "token": token, "deny": deny})
        self.page.add_init_script(f"({BOOT})({options})")
        if tauri:
            self.page.add_init_script(IPC)
        self.page.goto(origin, wait_until="domcontentloaded")

    def el(self, id_):
        return self.page.locator(f"#{id_}")

    def settings(self, *, connection=True):
        self.el("settingsBtn").click()
        expect(self.el("settings-panel")).to_be_visible()
        if connection:
            self.el(TAB).click()
            expect(self.el(TAB)).to_have_attribute("aria-selected", "true")
            expect(self.el(PANEL)).to_be_visible()

    @property
    def editor(self):
        return self.page.locator("#editorView .cm-content")

    def open_note(self, identity=OLD):
        self.page.locator(f'.note-item[title="{NOTE}"]').click()
        self.page.locator('button[data-mode="edit"]').click()
        self.assert_markdown(ORIGINAL[identity])

    def assert_markdown(self, content):
        expect(self.editor).to_be_visible()
        # CodeMirror renders one node per line; reconstruct exact Markdown including blank lines.
        lines = self.editor.locator(".cm-line")
        expect(lines).to_have_count(len(content.split("\n")))
        actual = lines.evaluate_all("lines => lines.map(e => e.textContent).join('\\n')")
        assert actual == content, f"Markdown changed: expected {content!r}, got {actual!r}"

    def edit(self, content=DRAFT):
        self.editor.press("Control+a")
        self.page.keyboard.insert_text(content)
        self.assert_markdown(content)

    def run_autosave(self):
        self.page.clock.run_for(850)

    def propose_token(self):
        self.el(INPUT).fill(NEW)
        self.el(APPLY).click()

    def draft_dialog(self):
        expect(self.el(DIALOG)).to_be_visible()
        expect(self.el(DRAFT_BOX)).to_have_value(DRAFT)
        expect(self.el(DRAFT_BOX)).to_have_attribute("readonly", "")
        expect(self.el(CONFIRM)).not_to_be_checked()
        expect(self.el(CONTINUE)).to_be_disabled()

    def assert_width(self, identity):
        expect(self.el("sidebarSplitter")).to_have_attribute("aria-valuenow", str(WIDTH[identity]))
        assert self.page.evaluate("localStorage.getItem('sidebarWidth')") == str(WIDTH[identity])

    def assert_reloaded(self):
        self.page.wait_for_function("window.qaBoot?.loads === 2")
        assert self.page.evaluate("window.qaBoot") == {"loads": 2, "token": NEW, "width": None}
        self.assert_width(NEW)
        self.open_note(NEW)
        self.assert_poll_identity(NEW)

    def assert_poll_identity(self, identity):
        # Advance beyond the autosave delay instead of sleeping. A real mock
        # poll marks progress while the request log guards against stray PUTs.
        with self.page.expect_request(lambda r: urlsplit(r.url).path == "/api/vault/events") as poll:
            self.page.clock.run_for(1800)
        assert poll.value.headers.get("authorization") == f"Bearer {identity}"

    def assert_no_change(self, token=OLD):
        assert self.page.evaluate("window.qaBoot.loads") == 1, "Unexpected reload"
        assert self.page.evaluate("localStorage.getItem('serverToken')") == token, "Identity changed"

    def close_settings(self):
        self.el("file-tab-close-settings").click()
        expect(self.el("settings-panel")).to_be_hidden()

    def assert_no_auth_echo(self):
        text = self.page.locator("body").inner_text()
        for marker in (REJECTED["error"], "qa-bogus-token", "qa-unauthorized", OLD, NEW):
            assert marker not in text, f"Fixture auth data shown as UI text: {marker}"


def settings_search(app):
    app.settings(connection=False)
    for language, tab_label, field_label, button_label, query, empty in (
        ("fr", "Connexion serveur", "Token serveur", "Appliquer le token", " TOKEN serveUr ", "Aucun paramètre ne correspond."),
        ("en", "Server connection", "Server token", "Apply token", " SERVER toKen ", "No matching setting."),
    ):
        app.el("languageSelect").select_option(language)
        expect(app.el(TAB)).to_have_accessible_name(tab_label)
        app.el("settingsSearch").fill(query)
        expect(app.el(PANEL)).to_be_visible()
        expect(app.el("tokenField")).to_be_visible()
        expect(app.el(INPUT)).to_have_accessible_name(field_label)
        expect(app.el(INPUT)).to_have_attribute("type", "password")
        expect(app.el(APPLY)).to_have_text(button_label)
        app.el("settingsSearch").fill("qa-unmatched-settings-query")
        expect(app.el("settingsSearchStatus")).to_have_text(empty)
        expect(app.el(PANEL)).to_be_hidden()
        app.el("settingsSearch").press("Escape")
    app.el("settingsTabModules").press("End")
    expect(app.el(TAB)).to_be_focused()
    expect(app.el(PANEL)).to_be_visible()
    app.assert_no_change()
    app.api.assert_puts()


def tauri_settings(app):
    for id_ in (TAB, PANEL, "tokenField", INPUT, APPLY, "welcomeServerAuth", AUTH, DIALOG, DRAFT_BOX, CONFIRM, CONTINUE):
        expect(app.el(id_)).to_have_count(0)
    app.settings(connection=False)
    app.el("settingsSearch").fill("token serveur")
    expect(app.el("settingsSearchStatus")).to_have_text("Aucun paramètre ne correspond.")
    app.el("settingsSearch").press("Escape")
    app.page.locator('[data-settings-tab="appearance"]').press("End")
    expect(app.el("settingsTabModules")).to_be_focused()
    app.page.wait_for_function("qaIpc.includes('get_ocr_status_cmd') && qaIpc.includes('plugin:updater|check')")
    assert {"get_app_info", "load_preferences_cmd"}.issubset(app.page.evaluate("qaIpc"))
    assert app.page.evaluate("qaUnknownIpc()") == []
    assert app.api.calls == []


def startup_401(app):
    expect(app.el("welcomeServerAuth").get_by_role("status")).to_have_text(ACCESS_HELP)
    expect(app.el("welcomeServerAuth")).to_be_visible()
    expect(app.el("toast")).to_have_text(ACCESS_HELP)
    assert [call.bearer for call in app.api.calls if call.path == "/api/notes"] == [""]
    app.assert_no_change(None)
    app.assert_no_auth_echo()
    with app.page.expect_response(lambda r: urlsplit(r.url).path == "/api/notes" and r.status == 401):
        app.el("welcomeOpenBtn").click()
    app.el("welcomeServerSettings").click()
    expect(app.el(TAB)).to_have_attribute("aria-selected", "true")
    expect(app.el(AUTH)).to_be_visible()
    expect(app.el(AUTH)).to_have_text(ACCESS_HELP)
    expect(app.el(INPUT)).to_have_value("")
    app.propose_token()
    app.assert_reloaded()
    expect(app.el("welcomeServerAuth")).to_be_hidden()
    assert any(call.path == "/api/notes" and call.bearer == f"Bearer {NEW}" for call in app.api.calls)
    app.api.assert_puts()


def rejected_draft(app):
    app.api.put_status = 401
    app.open_note()
    app.assert_width(OLD)
    app.edit()
    app.run_autosave()
    expect(app.el("saveStatus")).to_have_text("Brouillon non enregistré : token refusé.")
    expect(app.el("toast")).to_have_text(SAVE_HELP)
    app.assert_markdown(DRAFT)
    app.settings()
    expect(app.el(AUTH)).to_be_visible()
    expect(app.el(AUTH)).to_have_text(SAVE_HELP)
    app.assert_no_auth_echo()
    app.api.assert_puts(DRAFT)


def note_access_401(app):
    app.api.reject_note_read = True
    app.page.locator(f'.note-item[title="{NOTE}"]').click()
    expect(app.el("toast")).to_have_text(ACCESS_HELP)
    expect(app.editor).not_to_be_editable()
    app.settings()
    expect(app.el(AUTH)).to_have_text(ACCESS_HELP)
    app.assert_no_auth_echo()
    app.assert_no_change()
    app.api.assert_puts()


def recovery_401(app):
    rejected_draft(app)
    app.el("languageSelect").select_option("en")
    expect(app.el(AUTH)).to_have_text(SAVE_HELP_EN)
    app.el("languageSelect").select_option("fr")
    app.propose_token()
    app.draft_dialog()
    app.el(CONFIRM).check()
    app.page.keyboard.press("Escape")
    expect(app.el(DIALOG)).to_be_hidden()
    expect(app.el(DRAFT_BOX)).to_have_value("")
    expect(app.el(INPUT)).to_have_value(OLD)
    app.assert_no_change()
    app.assert_width(OLD)
    app.close_settings()
    app.assert_markdown(DRAFT)
    app.assert_poll_identity(OLD)
    app.settings()
    app.propose_token()
    app.draft_dialog()
    app.el(CONFIRM).check()
    expect(app.el(CONTINUE)).to_be_enabled()
    app.el(CONTINUE).click()
    app.assert_reloaded()
    app.api.assert_puts(DRAFT, DRAFT, DRAFT)
    assert app.api.content == ORIGINAL


def normal_switch(app, *, already_saving):
    app.open_note()
    app.assert_width(OLD)
    app.api.hold_next_put = True
    if not already_saving:
        # Stop the autosave clock so that Apply, not the idle timer, initiates this PUT.
        app.page.clock.pause_at(app.page.evaluate("Date.now()") + 5000)
    app.edit()
    if already_saving:
        app.run_autosave()
        expect(app.el("saveStatus")).to_have_text("Enregistrement…")
    app.settings()
    if not already_saving:
        app.api.assert_puts()
    app.propose_token()
    expect(app.el(APPLY)).to_be_disabled()
    expect(app.el("saveStatus")).to_have_text("Enregistrement…")
    expect(app.el(DIALOG)).to_be_hidden()
    app.assert_no_change()
    app.assert_width(OLD)
    app.api.assert_puts(DRAFT)
    app.api.release_put()
    app.assert_reloaded()
    app.api.assert_puts(DRAFT)
    assert app.api.content == {OLD: DRAFT, NEW: ORIGINAL[NEW]}


def stale_inflight_401(app):
    app.open_note()
    app.api.hold_next_put = True
    app.api.put_status = 401
    app.edit()
    app.run_autosave()
    expect(app.el("saveStatus")).to_have_text("Enregistrement…")
    updated = DRAFT + "\nAjout après le départ du PUT.\n"
    app.edit(updated)
    app.settings()
    app.propose_token()
    expect(app.el(APPLY)).to_be_disabled()
    app.api.release_put()
    expect(app.el(APPLY_STATUS)).to_have_text(BLOCKED)
    expect(app.el(DIALOG)).to_be_hidden()
    app.assert_no_change()
    app.close_settings()
    app.assert_markdown(updated)
    app.api.assert_puts(DRAFT)


def storage_refused(app):
    rejected_draft(app)
    app.propose_token()
    app.draft_dialog()
    app.el(CONFIRM).check()
    app.el(CONTINUE).click()
    expect(app.el(APPLY_STATUS)).to_have_text(STORAGE_ERROR)
    expect(app.el(APPLY)).to_be_enabled()
    expect(app.el(DRAFT_BOX)).to_have_value("")
    app.assert_no_change()
    app.close_settings()
    app.assert_markdown(DRAFT)
    app.assert_poll_identity(OLD)
    app.api.assert_puts(DRAFT, DRAFT)
    assert app.api.content == ORIGINAL


def non_auth_save_error(app, status, feedback):
    app.api.put_status = status
    app.open_note()
    app.edit()
    app.run_autosave()
    expect(app.el("toast")).to_be_visible()
    toast, badge = app.el("toast").inner_text(), app.el("saveStatus").inner_text()
    app.settings()
    expect(app.el(AUTH)).to_be_hidden()
    app.propose_token()
    expect(app.el(APPLY_STATUS)).to_have_text(BLOCKED)
    expect(app.el(AUTH)).to_be_hidden()
    expect(app.el(DIALOG)).to_be_hidden()
    app.assert_no_change()
    app.assert_width(OLD)
    app.close_settings()
    app.assert_markdown(DRAFT)
    app.assert_poll_identity(OLD)
    app.api.assert_puts(DRAFT, DRAFT)
    assert app.api.content == ORIGINAL
    # Check the diagnosis last: an incorrect label must not hide a draft/identity failure.
    assert toast == feedback and badge == (CONFLICT if status == 409 else "Modifications non enregistrées"), (
        f"Incorrect save feedback for {status}: toast={toast!r}, badge={badge!r}"
    )


class Scenario(NamedTuple):
    run: Callable[[App], None]
    token: str | None = OLD
    deny: tuple[str, str] | None = None
    tauri: bool = False


SCENARIOS = {
    "settings-fr-en-search": Scenario(settings_search),
    "tauri-ipc-only": Scenario(tauri_settings, token=None, tauri=True),
    "startup-401-manual-reconnect": Scenario(startup_401, token=None),
    "note-read-401": Scenario(note_access_401),
    "save-401-escape-and-recovery": Scenario(recovery_401),
    "normal-switch-saves-before-reload": Scenario(partial(normal_switch, already_saving=False)),
    "normal-switch-save-in-flight": Scenario(partial(normal_switch, already_saving=True)),
    "stale-401-in-flight": Scenario(stale_inflight_401),
    "storage-refuses-cache-removal": Scenario(storage_refused, deny=("removeItem", "sidebarWidth")),
    "storage-refuses-token-write": Scenario(storage_refused, deny=("setItem", "serverToken")),
    "save-403": Scenario(partial(non_auth_save_error, status=403, feedback=FORBIDDEN)),
    "save-409": Scenario(partial(non_auth_save_error, status=409, feedback=CONFLICT)),
    "save-network": Scenario(partial(non_auth_save_error, status="network", feedback=SAVE_FAILED)),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("scenarios", nargs="*", metavar="SCENARIO", help=", ".join(SCENARIOS))
    args = parser.parse_args()
    scenarios = args.scenarios or list(SCENARIOS)
    for name in scenarios:
        if name not in SCENARIOS:
            parser.error(f"unknown scenario: {name}")
    dist = args.dist.resolve()
    if (not args.dist.is_absolute() or dist.name != "dist" or dist.parent.parent != Path(gettempdir()).resolve()
            or not dist.parent.name.startswith("lgo-server-connection-") or not (dist / "index.html").is_file()):
        parser.error("--dist must be a dedicated lgo-server-connection-*/dist build in the system temp directory")

    failed, warnings = 0, 0
    with serve(dist) as origin, sync_playwright() as pw, pw.chromium.launch(args=[
        "--no-proxy-server", "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ]) as browser:
        print(f"Chromium {browser.version} headless", flush=True)
        for name in scenarios:
            scenario = SCENARIOS[name]
            context = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 900})
            app = None
            try:
                app = App(context, origin, token=scenario.token, deny=scenario.deny, tauri=scenario.tauri)
                scenario.run(app)
                assert not app.api.unexpected, app.api.unexpected
                assert not app.errors, app.errors
                print(f"PASS {name}", flush=True)
            except Exception:
                failed += 1
                print(f"FAIL {name}", flush=True)
                print_exc()
                if app:
                    for problem in (*app.api.unexpected, *app.errors):
                        print(f"  Fixture/browser error: {problem}", flush=True)
            finally:
                if app:
                    warnings += len(app.warnings)
                    for warning in app.warnings:
                        print(f"  Browser warning: {warning}", flush=True)
                context.close()
    print(f"Browser: {len(scenarios) - failed}/{len(scenarios)} passed; {failed} failed; "
          f"0 skipped; {warnings} console warnings.", flush=True)
    return bool(failed)


if __name__ == "__main__":
    raise SystemExit(main())
