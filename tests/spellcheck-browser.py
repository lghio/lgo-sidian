"""Optional offline check: python tests/spellcheck-browser.py (Playwright Chromium).

Builds only the synthetic editor fixture; no application server, vault or .env.
PLAYWRIGHT_CHANNEL=msedge can use installed Edge instead.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
import os
import subprocess

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = "/tests/fixtures/spellcheck-browser.html"
BUILD = """
import {build} from 'vite';
await build({
  configFile: false, envDir: false, publicDir: false, logLevel: 'error',
  build: {outDir: process.argv[1], rollupOptions: {
    input: 'tests/fixtures/spellcheck-browser.html',
    external: /^@excalidraw\\/excalidraw/,
  }},
});
"""


def check(dist):
    assets = {}
    for locale in ("en", "fr"):
        for extension in ("aff", "dic"):
            source = (ROOT / f"node_modules/dictionary-{locale}/index.{extension}").read_bytes()
            copies = [path for path in dist.glob(f"assets/*.{extension}") if path.read_bytes() == source]
            assert len(copies) == 1, (locale, extension, copies)
            assets["/assets/" + copies[0].name] = locale

    requests = []
    french_requested = Event()
    release_french = Event()

    class FixtureServer(SimpleHTTPRequestHandler):
        def do_GET(self):
            requests.append(self.path)
            if assets.get(self.path) == "fr":
                french_requested.set()
                release_french.wait(10)
            if self.path == "/favicon.ico":
                self.send_response(204)
                self.end_headers()
                return
            super().do_GET()

        def end_headers(self):
            self.send_header("Content-Security-Policy", (
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'"
            ))
            self.send_header("X-Content-Type-Options", "nosniff")
            super().end_headers()

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), partial(FixtureServer, directory=dist)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        endpoint = f"http://127.0.0.1:{server.server_port}"
        try:
            with sync_playwright() as playwright:
                channel = os.environ.get("PLAYWRIGHT_CHANNEL", "chromium")
                browser = playwright.chromium.launch(channel=channel, timeout=15000)
                context = browser.new_context()
                page = context.new_page()
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("console", lambda msg: errors.append(msg.text) if msg.type in ("error", "warning") else None)
                page.goto(endpoint + FIXTURE)
                expect(page.locator(".cm-content")).to_have_attribute("spellcheck", "false")
                page.wait_for_timeout(350)
                assert not any(path in assets or "check.worker" in path for path in requests), requests

                note = "Bonjour les élèves. The teacher is writting.\n\n```text\nignoredd\n```\n\n`codee`"
                page.evaluate("""text => {
                    const {editor} = window.spellcheckFixture;
                    editor.setSpellcheckLanguages(['en']);
                    editor.setValue(text);
                }""", note)
                marks = page.locator(".cm-spellcheck-error")
                expect(marks).to_have_text(["Bonjour", "les", "élèves", "writting"], timeout=20000)
                assert sorted(assets[path] for path in requests if path in assets) == ["en", "en"], requests

                page.evaluate("window.spellcheckFixture.editor.setSpellcheckLanguages(['fr', 'en'])")
                assert french_requested.wait(5), "French assets were not requested"
                page.evaluate("window.spellcheckFixture.editor.setValue('Une orthograffe.')")
                release_french.set()
                expect(marks).to_have_text(["orthograffe"], timeout=20000)
                page.evaluate("text => window.spellcheckFixture.editor.setValue(text)", note)
                expect(marks).to_have_text(["writting"], timeout=20000)
                assert marks.evaluate("(el) => getComputedStyle(el).textDecorationStyle") == "wavy"
                assert sorted(assets[path] for path in requests if path in assets) == ["en", "en", "fr", "fr"], requests
                assert len([path for path in requests if "check.worker" in path]) == 1, requests
                assert page.evaluate("window.spellcheckFixture.editor.getValue()") == note
                assert page.evaluate("window.spellcheckFixture.edits()") == 0

                page.evaluate("window.spellcheckFixture.editor.setLivePreview(true)")
                expect(marks).to_have_text(["writting"])
                page.evaluate("window.spellcheckFixture.editor.setReadOnly(true)")
                expect(marks).to_have_count(0)
                page.evaluate("window.spellcheckFixture.editor.setReadOnly(false)")
                expect(marks).to_have_text(["writting"])
                menu = page.locator(".spell-menu")
                marks.first.click(button="right")
                expect(menu.get_by_role("menuitem").first).to_have_text("writing", timeout=20000)
                assert menu.get_by_role("menuitem").count() <= 3
                page.keyboard.press("Escape")
                expect(menu).to_have_count(0)
                assert page.evaluate("window.spellcheckFixture.editor.getValue()") == note
                marks.first.click()
                page.keyboard.press("Shift+F10")
                choice = menu.get_by_role("menuitem", name="writing", exact=True)
                expect(choice).to_be_focused(timeout=20000)
                page.keyboard.press("Enter")
                expect(menu).to_have_count(0)
                assert "The teacher is writing." in page.evaluate("window.spellcheckFixture.editor.getValue()")
                page.keyboard.press("Control+z")
                page.wait_for_function("text => window.spellcheckFixture.editor.getValue() === text", arg=note)
                expect(marks).to_have_text(["writting"])
                page.evaluate("window.spellcheckFixture.editor.setReadOnly(true)")
                expect(marks).to_have_count(0)
                page.locator(".cm-content").click(button="right")
                expect(menu).to_have_count(0)
                page.evaluate("window.spellcheckFixture.editor.setReadOnly(false)")
                print("PASS: suggestions au clic droit et Maj+F10, Échap sans modification, remplacement annulable", flush=True)
                page.evaluate("window.spellcheckFixture.editor.setSpellcheckLanguages([])")
                expect(marks).to_have_count(0)
                expect(page.locator(".cm-content")).to_have_attribute("spellcheck", "false")
                assert not errors, errors
                context.close()
                browser.close()
        finally:
            release_french.set()
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="lgo-spellcheck-fixture-") as directory:
        dist = Path(directory)
        subprocess.run(["node", "--input-type=module", "-e", BUILD, str(dist)], check=True, cwd=ROOT)
        check(dist)
    print("PASS: CSP locale, worker à la demande, changements FR/EN, Live Preview et Markdown intact")
