"""Edge regression: real diagram GETs on a disposable vault, synthetic watcher batches."""
import json
from pathlib import Path
from runpy import run_path
from urllib.parse import quote, urlsplit

from playwright.sync_api import expect, sync_playwright

SUPPORT = run_path(str(Path(__file__).with_name("excalidraw-browser.py")))
NAME = "Drawing 2024-01-02_03.04.05-.excalidraw"
URI = "/api/diagrams/" + quote(NAME)
NOTE = f"# Fixture\n\n![[{NAME}|Synthétique]]\n"


def drive(page, origin, token, vault):
    responses = []
    events = []
    deliver = False

    def route_request(route):
        url = route.request.url
        if not url.startswith(origin + "/"):
            route.abort()
        elif urlsplit(url).path == "/api/vault/events":
            # Deliver one unrelated note event only after the initial miss is visible.
            batch = []
            if deliver and not events:
                root = vault.as_posix()
                batch = [{"kind": "create", "path": "Other.md", "rootPath": root}]
                events.extend(batch)
            route.fulfill(json={"cursor": len(events), "events": batch, "resync": False})
        else:
            route.continue_()

    page.route("**/*", route_request)
    page.on("response", lambda r: responses.append(r.status) if r.url == origin + URI else None)
    page.add_init_script(
        f"if (location.origin === {json.dumps(origin)}) "
        f"localStorage.setItem('serverToken', {json.dumps(token)});"
    )
    page.goto(origin)
    page.locator(".note-item").filter(has_text="Fixture").click()
    page.locator('button[data-mode="live"]').click()
    missing = page.locator(".cm-editor figure.diagram-embed .hint")
    expect(missing).to_have_text("Diagramme introuvable à ce chemin.")
    assert responses and set(responses) == {404}, responses
    old_hint = missing.element_handle()
    (vault / "Other.md").write_text("# Synthetic update", encoding="utf-8")
    deliver = True
    expect(page.locator(".note-item").filter(has_text="Other")).to_be_visible(timeout=10000)
    page.wait_for_function("(hint) => !hint.isConnected", arg=old_hint)
    expect(missing).to_have_text("Diagramme introuvable à ce chemin.")
    assert events and responses == [404], responses
    expect(page.locator(".cm-editor figure.diagram-embed a")).to_have_attribute("href", "vault-diagram:" + quote(NAME))


if __name__ == "__main__":
    with SUPPORT["fixture"](NOTE) as (endpoint, token, vault), \
            SUPPORT["browser_site"](endpoint) as (origin, _), sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", args=["--no-first-run", "--no-proxy-server"])
        try:
            drive(browser.new_page(), origin, token, vault)
        finally:
            browser.close()
    print("Missing diagram: one 404, unchanged error after Live Preview reconciliation")
