"""V7 browser TNR: python tests/utility-tabs-browser.py (after Vite + server build).

Use built assets, a fresh headless Edge profile, mocked HTTP for deterministic
index transitions, and separate authenticated native loopback fixtures for notes
and draw.io. Pass scenario names to run only those cases.
"""
from argparse import ArgumentParser
from datetime import datetime, timedelta, timezone
from pathlib import Path
from runpy import run_path
from traceback import print_exc
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


V4 = run_path(str(Path(__file__).with_name("v4-browser.py")))
MODULES = V4["MODULES"]
INDEX = "/api/index/status"
OCR = "/api/ocr/status"
REINDEX = "/api/reindex"
SEARCH = "/api/search"
ROOT_A, ROOT_B = "C:\\Fixture A é", "C:\\Fixture B &"
OCR_WINDOWS = {"engine": "windows", "languages": ["fr"], "maxFileMb": 25}
OCR_NONE = {"engine": "none", "reason": "ocr_engine_unavailable", "maxFileMb": 25}
ZERO = {
    "state": "ready", "markdown": 0, "recentFiles": [],
    "pdf": dict.fromkeys(("indexed", "completed", "pending", "failed", "ocrUnavailable", "ocrLimited"), 0),
    "images": dict.fromkeys(("indexed", "completed", "pending", "failed", "unavailable", "notApplicable"), 0),
}
AGGREGATES = {
    "state": "ready", "markdown": 1234, "recentFiles": ["Archives/Été & automne.pdf", "Note A.md"],
    "pdf": {"indexed": 8, "completed": 5, "pending": 2, "failed": 1, "ocrUnavailable": 1, "ocrLimited": 2},
    "images": {"indexed": 10, "completed": 2, "pending": 1, "failed": 2, "unavailable": 1, "notApplicable": 4},
}

# Hold an already received fetch response (not the browser's event loop).
# This exercises the actual transport and lets another vault finish first.
PROBE = """(() => {
  const native = window.fetch.bind(window);
  const qa = window.qaIndex = { next: {}, held: {}, requests: [] };
  window.fetch = async (input, init) => {
    const url = new URL(input, location.href);
    const path = url.pathname;
    const id = qa.next[path];
    if (id) delete qa.next[path];
    if (path === '/api/index/status') qa.requests.push([init.method, init.cache]);
    const response = await native(input, init);
    if (!id) return response;
    await new Promise(release => { qa.held[id] = { release }; });
    const parse = response.json.bind(response);
    response.json = async () => {
      try { return await parse(); }
      finally { qa.held[id].parsed = true; }
    };
    return response;
  };
})()"""


class MockApi:
    def __init__(self, page, origin, root):
        self.root = root
        self.index = (200, ZERO)
        self.ocr = OCR_WINDOWS
        self.calls = []
        self.errors = []
        self.external = []
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.route("**/*", self.route(origin))
        page.add_init_script(PROBE)

    def route(self, origin):
        def handle(route):
            req = route.request
            url = urlsplit(req.url)
            if not req.url.startswith(origin + "/"):
                self.external.append(url.hostname)
                route.abort()
                return
            if not url.path.startswith("/api/"):
                route.continue_()
                return
            path, method = url.path, req.method
            self.calls.append((method, path, parse_qs(url.query), req.post_data_json))
            code, value = {
                "/api/info": (200, {"version": V4["VERSION"]}),
                "/api/notes": (200, {"rootPath": self.root, "notes": []}) if self.root else (503, {}),
                "/api/vault/events": (200, {"cursor": 0, "events": []}),
                "/api/preferences": (200, {"sidebarWidth": 260}),
                "/api/bookmarks": (200, {"bookmarks": []}),
                "/api/attachments": (200, []),
                "/api/vault/folders": (200, [""]),
                INDEX: self.index,
                OCR: (200, self.ocr),
                REINDEX: (200, {"notesIndexed": 1}),
            }.get(path, (404, {}))
            route.fulfill(status=code, json=value)
        return handle

    def index_calls(self):
        return [(m, p, q, body) for m, p, q, body in self.calls if p in (INDEX, REINDEX, SEARCH)]


def get_index(root):
    return ("GET", INDEX, {"expectedRoot": [root]}, None)


def hold(page, **replies):
    page.evaluate("(replies) => Object.assign(qaIndex.next, replies)", replies)


def release(page, *ids):
    page.evaluate("(ids) => ids.forEach(id => qaIndex.held[id].release())", ids)
    page.wait_for_function("(ids) => ids.every(id => qaIndex.held[id]?.parsed)", arg=ids)
    # Let the transport and view consume the parsed promises before asserting
    # the absence of an update, not merely that the response was unblocked.
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def palette(page, label):
    page.keyboard.press("Control+p")
    field = page.locator("#switcherInput")
    expect(field).to_be_focused()
    field.fill(label)
    option = page.get_by_role("option").filter(has=page.get_by_text(label, exact=True))
    expect(option).to_have_count(1)
    expect(option).to_have_attribute("aria-selected", "true")
    field.press("Enter")
    expect(page.locator("#switcherDialog")).to_be_hidden()


def count_values(page, data, lang="fr"):
    values = {"markdown.indexed": data["markdown"]}
    values.update({f"{group}.{key}": count for group in ("pdf", "images") for key, count in data[group].items()})
    expect(page.locator("[data-index-count]")).to_have_count(len(values))
    for field, count in values.items():
        text = page.evaluate("([count, lang]) => new Intl.NumberFormat(lang).format(count)", [count, lang])
        expect(page.locator(f'[data-index-count="{field}"]')).to_be_visible()
        expect(page.locator(f'[data-index-count="{field}"]')).to_have_text(text)


def check_help_icon(page, label):
    help_button = page.get_by_role("button", name=label, exact=True).and_(page.locator("#helpBtn"))
    expect(help_button).to_have_attribute("title", label)
    expect(help_button).to_have_text("")
    icon = help_button.locator('svg[aria-hidden="true"]')
    expect(icon).to_be_visible()
    about_button = page.locator("#helpBtn + #aboutBtn")
    expect(about_button).to_be_visible()
    for pair in ((help_button, about_button), (icon, about_button.locator("svg"))):
        boxes = [element.bounding_box() for element in pair]
        assert all(box and 0 <= box["x"] < box["x"] + box["width"] <= page.viewport_size["width"] for box in boxes)
        assert (boxes[0]["width"], boxes[0]["height"]) == (boxes[1]["width"], boxes[1]["height"])
    return help_button


def offline_help(page, api):
    page.context.set_offline(True)
    help_tab, index_tab = page.locator("#file-tab-help"), page.locator("#file-tab-index")
    help_button = check_help_icon(page, "Aide")
    page.locator("#whatsNewBtn").focus()
    page.keyboard.press("Tab")
    expect(help_button).to_be_focused()
    page.keyboard.press("Tab")
    expect(page.locator("#aboutBtn")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(help_button).to_be_focused()
    page.keyboard.press("Enter")
    expect(help_button).to_have_attribute("aria-pressed", "true")
    help_panel = page.locator("#help-panel")
    expect(help_panel.locator("h2")).to_be_focused()
    expect(help_panel.locator("[data-help-shortcut=find-in-note]")).to_have_text("Ctrl+F")
    help_panel.locator('a[href="#helpModes"]').click()
    expect(help_panel.locator("#helpModes")).to_be_in_viewport()
    palette(page, "Aide")
    expect(help_tab).to_have_count(1)
    page.locator("#indexBtn").click()
    palette(page, "Indexation")
    expect(index_tab).to_have_count(1)
    expect(page.locator("#index-panel")).to_have_attribute("data-state", "no-vault")
    expect(page.locator("#indexStatus")).to_contain_text("Aucun vault ouvert")
    for button in ("#indexRefreshBtn", "#indexReindexBtn"):
        expect(page.locator(button)).to_have_attribute("aria-disabled", "true")

    page.locator("#languageSelect").select_option("en")
    check_help_icon(page, "Help")
    expect(page.locator("#indexStatus")).to_contain_text("No vault is open")
    expect(index_tab).to_have_accessible_name("Indexing")
    index_tab.press("ArrowRight")
    expect(help_tab).to_be_focused()
    expect(help_panel.locator("h2")).to_have_text("Help")
    help_tab.press("End")
    expect(index_tab).to_be_focused()
    index_tab.press("Home")
    expect(help_tab).to_be_focused()
    help_tab.press("ArrowLeft")
    expect(index_tab).to_be_focused()

    page.locator("#file-tab-close-help").press("Enter")
    expect(help_tab).to_have_count(0)
    expect(index_tab).to_have_attribute("aria-selected", "true")
    expect(index_tab).to_be_focused()
    palette(page, "Help")
    help_tab.press("Delete")
    expect(help_tab).to_have_count(0)
    expect(index_tab).to_be_focused()
    page.locator("#file-tab-close-index").click()
    expect(index_tab).to_have_count(0)
    expect(page.locator("#noteFilter")).to_be_focused()

    page.set_viewport_size({"width": 320, "height": 640})
    check_help_icon(page, "Help").click()
    expect(help_panel.locator("h2")).to_be_focused()
    assert api.index_calls() == []
    assert not [p for _, p, _, _ in api.calls if p == OCR]


def index_lifecycle(page, api):
    panel = page.locator("#index-panel")
    refresh = page.locator("#indexRefreshBtn")
    rebuild = page.locator("#indexReindexBtn")
    api.index = (503, {"error": "fixture_unavailable"})
    hold(page, **{INDEX: "error"})
    search = page.locator("#searchDialog")
    open_index = page.locator("#searchOpenIndexBtn")
    page.locator("#searchBtn").click()
    expect(open_index).to_have_text("Ouvrir l’indexation")
    open_index.click()
    expect(search).to_be_hidden()
    expect(panel.locator("h2")).to_be_focused()
    page.wait_for_function("qaIndex.held.error")
    expect(panel).to_have_attribute("data-state", "loading")
    expect(page.locator("#indexStatus")).to_contain_text("Chargement")
    release(page, "error")
    expect(panel).to_have_attribute("data-state", "error")
    expect(refresh).to_have_text("Réessayer")
    expect(page.locator("#indexCounts")).to_be_hidden()
    expect(page.locator("#indexRecent")).to_be_hidden()

    api.index = (200, {"state": "unavailable"})
    refresh.click()
    expect(panel).to_have_attribute("data-state", "unavailable")
    expect(page.locator("#indexCounts")).to_be_hidden()
    api.index = (200, ZERO)
    refresh.click()
    expect(panel).to_have_attribute("data-state", "ready")
    count_values(page, ZERO)
    expect(page.locator("#indexRecentMessage")).to_have_text("Aucune indexation récente enregistrée.")
    expect(page.locator("#indexOcrStatus")).to_contain_text("Windows (fr)")

    api.index, api.ocr = (200, AGGREGATES), OCR_NONE
    refresh.click()
    count_values(page, AGGREGATES)
    expect(page.locator("#indexRecentFiles li")).to_have_text(AGGREGATES["recentFiles"])
    expect(page.locator("#indexOcrStatus")).to_contain_text("Aucun moteur OCR")
    page.locator("#languageSelect").select_option("en")
    expect(page.locator("#indexStatus")).to_have_text("Index status is available.")
    expect(page.locator("#indexRecentTitle")).to_have_text("Recently indexed files")
    page.locator("#searchBtn").click()
    expect(open_index).to_have_text("Open indexing")
    open_index.click()
    expect(search).to_be_hidden()
    expect(panel.locator("h2")).to_be_focused()
    expect(page.locator("#indexOcrStatus")).to_contain_text("No OCR engine")
    count_values(page, AGGREGATES, "en")
    expected = [get_index(ROOT_A)] * 4
    assert api.index_calls() == expected

    hold(page, **{REINDEX: "rebuild"})
    rebuild.click()
    page.wait_for_function("qaIndex.held.rebuild")
    expect(panel).to_have_attribute("data-state", "reindexing")
    expect(refresh).to_have_attribute("aria-disabled", "true")
    expect(rebuild).to_have_attribute("aria-disabled", "true")
    expected.append(("POST", REINDEX, {}, {"expectedRoot": ROOT_A}))
    page.locator("#helpBtn").click()
    palette(page, "Indexing")
    expect(panel).to_have_attribute("data-state", "reindexing")
    assert api.index_calls() == expected
    api.index = (200, {**AGGREGATES, "markdown": 1235})
    release(page, "rebuild")
    expect(panel).to_have_attribute("data-state", "ready")
    count_values(page, api.index[1], "en")
    assert api.index_calls() == [*expected, get_index(ROOT_A)]
    assert page.evaluate("qaIndex.requests") == [["GET", "no-store"]] * 5


def stale_vault(page, api):
    api.index, api.ocr = (200, AGGREGATES), OCR_NONE
    hold(page, **{INDEX: "countsA", OCR: "ocrA"})
    page.locator("#indexBtn").click()
    page.wait_for_function("qaIndex.held.countsA && qaIndex.held.ocrA")
    api.root, api.index, api.ocr = ROOT_B, (200, {**ZERO, "markdown": 27, "recentFiles": ["Note B.md"]}), OCR_WINDOWS
    palette(page, "Charger le vault du serveur")
    expect(page.locator("#vaultName")).to_have_text(ROOT_B)
    expect(page.locator("#index-panel")).to_have_attribute("data-state", "ready")
    count_values(page, api.index[1])
    expect(page.locator("#indexRecentFiles li")).to_have_text(["Note B.md"])
    expect(page.locator("#indexOcrStatus")).to_contain_text("Windows (fr)")
    release(page, "countsA", "ocrA")
    count_values(page, api.index[1])
    expect(page.locator("#indexRecentFiles li")).to_have_text(["Note B.md"])
    expect(page.locator("#indexOcrStatus")).to_contain_text("Windows (fr)")
    assert api.index_calls() == [get_index(ROOT_A), get_index(ROOT_B)]


def note_workspace(page, vault, requests):
    V4["open_file"](page, "B.md")
    V4["open_file"](page, "A.md")
    V4["mode"](page, "split")
    back = page.locator('#editorView [data-nav="back"]')
    editor = page.locator(".cm-content")
    expect(back).to_be_enabled()
    page.locator("#detailCloseBtn").click()
    expect(page.locator("#detailPanel")).to_be_hidden()
    original = (vault / "A.md").read_bytes()

    def save(stage):
        with page.expect_response(lambda r: r.request.method == "PUT" and urlsplit(r.url).path == "/api/notes/A.md") as reply:
            page.keyboard.press("Control+s")
        response = reply.value
        assert response.status == 200, f"{stage}: PUT /api/notes/A.md → {response.status} {response.text()}"
        expect(page.locator("#saveStatus")).to_have_text("Enregistré")

    # Paused app time isolates the normal 800 ms debounce from the manual
    # save assertion; all editing and tab changes are real user events.
    now = datetime.now(timezone.utc)
    page.clock.install(time=now)
    page.clock.pause_at(now + timedelta(seconds=1))
    V4["select_start"](page)
    page.keyboard.insert_text("QA ")
    V4["select_start"](page, 3)
    page.locator("#helpBtn").click()
    page.locator("#indexBtn").click()
    expect(page.locator("#index-panel")).to_have_attribute("data-state", "ready")
    expect(back).to_be_disabled()
    page.locator("#file-tab-close-help").click()
    page.locator("#file-tab-close-index").click()
    expect(V4["tab"](page, "A.md")).to_be_focused()
    expect(page.locator("body")).to_have_attribute("data-mode", "split")
    expect(page.locator("#detailPanel")).to_be_hidden()
    expect(editor).to_contain_text("QA Alpha")
    expect(back).to_be_enabled()
    assert (vault / "A.md").read_bytes() == original
    assert ("PUT", "/api/notes/A.md") not in requests
    V4["item"](page, "A.md").click()
    assert V4["selection"](page) == "QA "
    save("draft")
    assert (vault / "A.md").read_bytes() == b"QA " + original
    page.keyboard.press("Control+z")
    save("undo")
    assert (vault / "A.md").read_bytes() == original
    back.click()
    expect(V4["tab"](page, "B.md")).to_have_attribute("aria-selected", "true")
    assert not [(m, p) for m, p in requests if p in (SEARCH, REINDEX)]


def diagram_guard(page, vault, requests):
    (vault / "schema.drawio").write_text(MODULES["DRAWING"], encoding="utf-8")
    (vault / "A.md").write_text("Note QA\n\n![[schema.drawio]]\n", encoding="utf-8")
    V4["open_file"](page, "A.md")
    V4["mode"](page, "edit")
    page.get_by_role("button", name="Modifier avec draw.io: schema.drawio", exact=True).click()
    canvas = page.locator("#drawioInlinePanel")
    close = canvas.locator("[data-drawio-close]")
    expect(canvas.locator("[data-drawio-save]")).to_be_enabled(timeout=15000)
    for open_utility in (lambda: page.locator("#helpBtn").click(), lambda: palette(page, "Indexation")):
        open_utility()
        expect(canvas).to_be_visible()
        expect(close).to_be_focused()
        expect(page.locator("#file-tab-help, #file-tab-index")).to_have_count(0)
        expect(page.locator("#toast")).to_contain_text("Fermez le canevas")
    assert not [p for _, p in requests if p in (INDEX, OCR, SEARCH, REINDEX)]
    close.click()
    expect(canvas).to_be_hidden()
    page.locator("#helpBtn").click()
    expect(page.locator("#help-panel")).to_be_visible()


class SandboxedFixtureBrowser:
    def __init__(self, browser):
        self.browser = browser

    def new_context(self, **options):
        # Playwright's "block" injects a serviceWorker getter access in every
        # frame, which throws inside draw.io's opaque sandbox. Keep the real
        # sandbox/CSP, loopback restrictions, and unfiltered pageerror assertions.
        return self.browser.new_context(**{**options, "service_workers": "allow"})


def run_mock(browser, origin, case):
    context = browser.new_context(viewport={"width": 1380, "height": 900}, service_workers="block")
    try:
        page = context.new_page()
        page.set_default_timeout(8000)
        mock = MockApi(page, origin, None if case is offline_help else ROOT_A)
        page.goto(origin)
        expect(page.locator("#appVersion")).to_contain_text(V4["VERSION"])
        expect(page.locator("#helpBtn")).to_be_enabled()
        if mock.root:
            expect(page.locator("#vaultName")).to_have_text(mock.root)
        case(page, mock)
        assert mock.errors == [], mock.errors
        assert mock.external == [], mock.external
    finally:
        context.close()


if __name__ == "__main__":
    cases = {case.__name__: case for case in (offline_help, index_lifecycle, stale_vault, note_workspace, diagram_guard)}
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("scenarios", nargs="*", metavar="SCENARIO", help=", ".join(cases))
    names = parser.parse_args().scenarios or list(cases)
    if unknown := set(names) - cases.keys():
        parser.error(f"unknown scenarios: {', '.join(sorted(unknown))}")
    print(f"V7 bundle: {MODULES['current_bundle']()}", flush=True)
    failed = []
    with sync_playwright() as pw, V4["temporary_profile"]() as profile, MODULES["built_site"]() as origin:
        with MODULES["isolated_edge"](pw, profile, "msedge") as browser:
            for name in names:
                case = cases[name]
                print(f"RUN: {name}", flush=True)
                try:
                    if case is diagram_guard:
                        assert V4["run_scenario"](SandboxedFixtureBrowser(browser), case), name
                    elif case is note_workspace:
                        assert V4["run_scenario"](browser, case), name
                    else:
                        run_mock(browser, origin, case)
                except Exception:
                    print_exc()
                    failed.append(name)
                else:
                    print(f"PASS: {name}", flush=True)
    print(f"V7 utility tabs: {len(names) - len(failed)}/{len(names)} passed; failures: {', '.join(failed) or 'none'}")
    raise SystemExit(bool(failed))
