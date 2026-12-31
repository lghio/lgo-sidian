"""Chromium regression against a disposable anonymous HTTP fixture.

Build the frontend and native server as for excalidraw-browser.py first.
"""
import os
from pathlib import Path
from runpy import run_path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

SUPPORT = run_path(str(Path(__file__).with_name("excalidraw-browser.py")))
PREFERENCES = "/api/preferences"
EVENTS = "/api/vault/events"


def drive(page, origin, vault):
    preferences, polls, warnings, errors = [], [], [], []
    page.set_default_timeout(12000)

    def record(response):
        path = urlsplit(response.url).path
        if path == PREFERENCES:
            preferences.append((response.request.method, response.status))
        elif path == EVENTS:
            polls.append((urlsplit(response.url).query, response.status))

    page.route(lambda url: not url.startswith(origin + "/"), lambda route: route.abort())
    page.on("response", record)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: warnings.append(message.text) if message.type in ("warning", "error") else None)
    page.add_init_script("""if (window === window.top) {
      if (!localStorage.getItem('sidebarWidth')) localStorage.setItem('sidebarWidth', '310');
      window.unloadAttempts = 0;
      const add = window.addEventListener;
      window.addEventListener = function (type, ...args) {
        if (type === 'unload') window.unloadAttempts++;
        return add.call(this, type, ...args);
      };
    }""")
    (vault / "Dessin.excalidraw.md").write_text(SUPPORT["DRAWING_NOTE"], encoding="utf-8")
    (vault / "Fixture.md").write_text("# Fixture\n\n![[Dessin.excalidraw.md]]\n", encoding="utf-8")

    with page.expect_response(lambda r: r.url == origin + PREFERENCES) as prefs:
        document = page.goto(origin)
    assert document.headers.get("permissions-policy") == "unload=()"
    assert prefs.value.status == 403 and prefs.value.json() == {"error": "identity_required"}
    splitter = page.locator("#sidebarSplitter")
    expect(splitter).to_have_attribute("aria-valuenow", "310")
    splitter.press("ArrowRight")
    expect(splitter).not_to_have_attribute("aria-valuenow", "310")
    width = splitter.get_attribute("aria-valuenow")
    page.wait_for_function("(width) => localStorage.getItem('sidebarWidth') === width", arg=width)
    with page.expect_response(lambda r: r.url == origin + PREFERENCES):
        page.reload()
    expect(splitter).to_have_attribute("aria-valuenow", width)
    assert preferences == [("GET", 403), ("GET", 403)], preferences
    assert not list((vault.parent / "config").glob("*.json"))
    print("PASS: intentional preferences 403, local width persisted, no PUT", flush=True)

    page.locator(".note-item").filter(has_text="Fixture").click()
    page.locator('button[data-mode="view"]').click()
    expect(page.locator("#preview .note-embed.diagram-embed img")).to_be_visible(timeout=15000)
    assert page.evaluate("window.unloadAttempts") == 0
    print("PASS: PNG preview under unload=()", flush=True)
    page.locator(".note-item").filter(has_text="Dessin").click()
    expect(page.locator("#drawingHost canvas.interactive")).to_be_visible()
    assert page.evaluate("window.unloadAttempts") == 0, "Interactive SDK still registers unload"
    assert not any("unload is not allowed" in message for message in warnings), warnings
    assert not any("Vault event polling failed" in message for message in warnings), warnings
    print("PASS: interactive drawing under unload=(), no unload attempt", flush=True)

    with page.expect_response(lambda r: urlsplit(r.url).path == EVENTS and r.status == 503) as failed:
        page.route(lambda url: urlsplit(url).path == EVENTS,
                   lambda route: route.fulfill(status=503, json={"error": "fixture_unavailable"}), times=1)
    assert urlsplit(failed.value.url).query.startswith("since=")
    with page.expect_response(lambda r: r.url == failed.value.url and r.status == 200):
        (vault / "Other.md").write_text("# Synthetic watcher update\n", encoding="utf-8")
    expect(page.locator(".note-item").filter(has_text="Other")).to_be_visible()
    assert polls and sum("Vault event polling failed" in message for message in warnings) == 1, (polls, warnings)
    expect(page.locator("#drawingHost canvas.interactive")).to_be_visible()
    print("PASS: healthy polling beside 403; one injected 503, same cursor and real watcher recovery", flush=True)

    assert not errors, errors


if __name__ == "__main__":
    with SUPPORT["fixture"](authenticated=False) as (endpoint, _, vault), \
            SUPPORT["browser_site"](endpoint, forbid_unload=True) as (origin, _), sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL", "chromium"),
                                             args=["--no-proxy-server"])
        page = browser.new_page(viewport={"width": 1440, "height": 920})
        try:
            drive(page, origin, vault)
        finally:
            browser.close()
