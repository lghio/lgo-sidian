"""Edge smoke test for direct Markdown previews, independent of hooks in main.js.

Run python tests/excalidraw-markdown-browser.py with Playwright, Edge, Node and
the existing lgo-sidian-server test binary. The bundle, browser profile, token
and HTTP vault are isolated; .env loading and external browser requests are disabled.
"""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import re
import subprocess

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SUPPORT = run_path(str(ROOT / "tests/excalidraw-browser.py"))
BUILD = """
import {build} from 'vite';
import config from './vite.config.js';
await build({
  ...config, configFile: false, envFile: false, root: '.', publicDir: false, logLevel: 'error',
  plugins: config.plugins.filter(({name}) => name === 'lgo-local-excalidraw-fonts'),
  build: {
    outDir: process.argv[1], emptyOutDir: true,
    rollupOptions: { input: 'tests/fixtures/excalidraw-note-preview.html' },
  },
});
"""


def drive(page, origin, endpoint, token):
    errors = []
    external = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route_request(route):
        url = route.request.url
        if not url.startswith(origin + "/"):
            external.append(url)
            route.abort()
        elif url == origin + "/api/render" and route.request.method == "POST":
            # Only the renderer of the isolated synthetic HTTP server is exposed.
            response = route.fetch(url=endpoint + "/api/render")
            route.fulfill(response=response)
        else:
            route.continue_()

    page.route("**/*", route_request)
    page.add_init_script(f"localStorage.setItem('serverToken', {json.dumps(token)});")
    page.goto(origin + "/tests/fixtures/excalidraw-note-preview.html")
    page.wait_for_function("window.fixture !== undefined")
    preview = page.locator("#fixturePreview")
    editor = page.locator("#fixtureEditor")
    def show(mode, note="compressed"):
        page.evaluate("([mode, note]) => fixture.show(mode, note)", [mode, note])

    def png(root):
        image = root.locator("figure.diagram-embed img")
        expect(image).to_be_visible(timeout=12000)
        expect(image).to_have_attribute("src", re.compile(r"^data:image/png;base64,"))
        assert image.evaluate("async el => { await el.decode(); return el.naturalWidth > 100 && el.naturalHeight > 70; }")

    show("view")
    png(preview)
    expect(preview.locator("strong")).to_have_text("avant")
    expect(preview.locator("em")).to_have_text("après")
    expect(preview.locator("code.language-json")).to_have_text('{"exemple":true}')
    expect(preview).not_to_contain_text("N4Ig")
    expect(preview).not_to_contain_text("%%")

    show("split")
    png(preview)
    expect(editor.locator(".cm-content")).to_contain_text("N4Ig")
    source = page.evaluate("fixture.source()")
    assert "language-compressed-json" in page.evaluate("fixture.renderSource()")

    show("live")
    png(editor)
    editor.locator("figure.diagram-embed img").click()
    expect(editor.locator("figure.diagram-embed")).to_have_count(0)
    page.evaluate("fixture.moveTo('N4Ig')")
    expect(editor.locator("figure.diagram-embed")).to_have_count(0)
    expect(editor.locator(".cm-content")).to_contain_text("N4Ig")
    page.keyboard.type("X")
    assert "XN4Ig" in page.evaluate("fixture.source()")
    page.keyboard.press("Control+z")
    assert page.evaluate("fixture.source()") == source
    page.evaluate("fixture.moveTo('Texte *après*')")
    png(editor)
    show("edit")
    expect(editor.locator("figure.diagram-embed")).to_have_count(0)
    expect(editor.locator(".cm-content")).to_contain_text("N4Ig")
    assert page.evaluate("fixture.source()") == source

    show("view", "json")
    png(preview)
    show("view", "invalid")
    expect(preview.locator("figure.diagram-embed .hint")).to_have_text("Aperçu indisponible.")
    expect(preview.locator("img")).to_have_count(0)
    show("live", "invalid")
    page.evaluate("fixture.moveTo('Texte *après*')")
    expect(editor.locator("figure.diagram-embed .hint")).to_have_text("Aperçu indisponible.")
    show("view", "ordinary")
    expect(preview.locator("code.language-compressed-json")).to_contain_text("N4Ig")
    expect(preview.locator("figure.diagram-embed")).to_have_count(0)
    assert errors == [], errors
    assert external == [], external


if __name__ == "__main__":
    with TemporaryDirectory(prefix="lgo-excalidraw-markdown-dist-") as dist:
        subprocess.run(["node", "--input-type=module", "-e", BUILD, dist], cwd=ROOT, check=True, timeout=120)
        handler = partial(SUPPORT["STATIC"]["StaticFixture"], directory=dist)
        with SUPPORT["fixture"]("# Synthetic renderer fixture") as (endpoint, token, _), \
                ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                browser = playwright.chromium.launch(channel="msedge", args=["--no-first-run", "--no-proxy-server"])
                try:
                    drive(browser.new_page(), f"http://127.0.0.1:{server.server_port}", endpoint, token)
                finally:
                    browser.close()
            finally:
                server.shutdown()
                thread.join()
    print("Excalidraw Markdown: Edge synthetic smoke passed")
