"""Editor modes and top navigation TNR: npm run build; python -B tests/editor-modes-browser.py.

Playwright + headless Edge. Only Vite assets are served on loopback; all API
responses are mocked in a fresh context. No backend or vault is started.
"""
from argparse import ArgumentParser
from pathlib import Path
from runpy import run_path
from traceback import print_exc
from urllib.parse import quote, urlsplit

from playwright.sync_api import expect, sync_playwright


SUPPORT = run_path(str(Path(__file__).with_name("utility-tabs-browser.py")))
V4, MODULES = SUPPORT["V4"], SUPPORT["MODULES"]
MODES = ("edit", "live", "split", "view")
ICONS = ("pencil", "scan-eye", "columns-2", "book-open")
LABELS = {
    "fr": ("Modes de l’éditeur", ("Édition", "Édition en direct", "Édition + aperçu", "Lecture"),
           "Passer au mode suivant", "Aucun résultat."),
    "en": ("Editor modes", ("Edit", "Live preview", "Split preview", "View"),
           "Switch to next mode", "No matches."),
}
NAV_LABELS = {
    "fr": ("Exploration et indexation", "Dashboard Navigator", "Galerie", "Indexation"),
    "en": ("Navigation and indexing", "Dashboard Navigator", "Gallery", "Indexing"),
}
NAV_ACTIONS = (("dashboardBtn", "dashboard", "layout-dashboard"), ("galleryBtn", "gallery", "image"),
               ("indexBtn", "index", "database"))
OTHER_ACTIONS = (
    "openVaultBtn", "topNewExcalidrawBtn", "topNewDrawioBtn", "topImportDiagramBtn",
    "topNewNoteBtn", "searchBtn", "edit", "live", "split", "view",
    "languageSelect", "detailPanelBtn", "whatsNewBtn", "helpBtn", "aboutBtn", "updateBellBtn",
)
NOTES = {"Étoile.md": "# Étoile\n", "Projet QA.md": "# Projet QA\n"}
DATE = "2026-01-01T00:00:00Z"


class Fixture:
    def __init__(self, context, origin, with_vault=True):
        self.failures = []
        self.fallbacks = []
        self.replies = {
            ("GET", "/api/info"): {"version": V4["VERSION"]},
            ("GET", "/api/notes"): {
                "rootPath": SUPPORT["ROOT_A"],
                "notes": [{"relativePath": path, "name": path, "modifiedAt": DATE,
                           "sizeBytes": len(text.encode())} for path, text in NOTES.items()],
            },
            ("GET", "/api/vault/events"): {"cursor": 0, "events": []},
            ("GET", "/api/preferences"): {"sidebarWidth": 260},
            ("GET", "/api/bookmarks"): {"bookmarks": []},
            ("GET", "/api/attachments"): [],
            ("GET", "/api/file-styles"): {"version": 1, "items": {}, "rules": []},
            ("GET", "/api/vault/folders"): [""],
            ("GET", "/api/links/backlinks"): [],
            ("GET", "/api/links/outgoing"): [],
            ("GET", SUPPORT["INDEX"]): SUPPORT["ZERO"],
            ("GET", SUPPORT["OCR"]): SUPPORT["OCR_NONE"],
        }
        if with_vault:
            self.replies["GET", "/api/dashboard"] = {"folders": [], "files": []}
        for path, text in NOTES.items():
            self.replies["GET", "/api/notes/" + quote(path, safe="")] = {
                "relativePath": path, "modifiedAt": DATE, "revision": "qa", "content": text,
            }

        def intercept(route):
            req = route.request
            path = urlsplit(req.url).path
            if not req.url.startswith(origin + "/"):
                self.failures.append("External request blocked")
                route.abort()
            elif req.method == "GET" and (path in ("/", "/index.html", "/app-logo.svg", "/favicon.ico", "/theme-boot.js")
                                         or path.startswith("/assets/")):
                route.continue_()
            elif (req.method, path) == ("POST", "/api/render"):
                route.fulfill(json={"html": "<h1>Aperçu synthétique QA</h1>"})
            elif not with_vault and (req.method, path) == ("GET", "/api/notes"):
                route.fulfill(status=503, json={})
            elif (req.method, path) in self.replies:
                route.fulfill(json=self.replies[req.method, path])
            else:
                self.fallbacks.append((req.method, path))
                route.fulfill(status=404, json={})

        context.route("**/*", intercept)
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.failures.append(str(error)))
        self.page.goto(origin)
        expect(self.page.locator("#appVersion")).to_contain_text(
            V4["VERSION"], timeout=10000)

    def check(self):
        assert not self.failures and not self.fallbacks, (self.failures, self.fallbacks)


def icon(owner, name):
    svg = owner.locator("svg")
    expect(svg).to_have_count(1)
    expect(svg).to_be_visible()
    expect(svg).to_have_attribute("aria-hidden", "true")
    expect(svg).to_have_attribute("focusable", "false")
    assert f"lucide-{name}" in svg.get_attribute("class").split()
    return svg.inner_html()


def toolbar(page, language):
    title, names, _, _ = LABELS[language]
    group = page.get_by_role("group", name=title, exact=True).and_(page.locator(".mode-switch"))
    assert group.get_by_role("button").evaluate_all("(buttons) => buttons.map(b => b.dataset.mode)") == list(MODES)
    buttons = [group.get_by_role("button", name=name, exact=True) for name in names]
    shapes = [icon(button, name) for button, name in zip(buttons, ICONS)]
    assert len(set(shapes)) == 4
    return buttons, shapes


def active_mode(page, mode):
    expect(page.locator("body")).to_have_attribute("data-mode", mode)
    for candidate in MODES:
        expect(page.locator(f'.mode-switch button[data-mode="{candidate}"]')).to_have_attribute(
            "aria-pressed", str(candidate == mode).lower())
    for pane, visible in (("#editorPane", mode != "view"), ("#previewPane", mode in ("split", "view"))):
        if visible:
            expect(page.locator(pane)).to_be_visible()
        else:
            expect(page.locator(pane)).to_be_hidden()


def desktop(page, language):
    title, names, next_label, empty = LABELS[language]
    _, shapes = toolbar(page, language)
    V4["open_file"](page, "Étoile.md")
    field, dialog, listing = (page.locator(f"#switcher{id_}") for id_ in ("Input", "Dialog", "List"))
    group = listing.get_by_role("group", name=title, exact=True)
    cycle = listing.get_by_role("option").filter(has=page.get_by_text(next_label, exact=True))

    def open_palette():
        page.keyboard.press("Control+p")
        expect(field).to_be_focused()
        expect(field).to_have_value("")

    def selected(option):
        expect(option).to_have_attribute("aria-selected", "true")
        expect(field).to_have_attribute("aria-activedescendant", option.get_attribute("id"))
        expect(listing.locator('[aria-selected="true"]')).to_have_count(1)

    for index, mode in enumerate(MODES):
        open_palette()
        options = group.get_by_role("option")
        expect(options).to_have_count(4)
        expect(options.locator(".search-result-title")).to_have_text(names)
        assert [icon(options.nth(i), name) for i, name in enumerate(ICONS)] == shapes
        expect(group.get_by_role("option").filter(has=page.get_by_text(next_label, exact=True))).to_have_count(0)
        expect(cycle).to_have_count(1)
        expect(cycle.locator("svg")).to_have_count(0)
        selected(options.first)
        for _ in range(index):
            field.press("ArrowDown")
        selected(options.nth(index))
        field.press("Enter")
        expect(dialog).to_be_hidden()
        active_mode(page, mode)

    open_palette()
    for _ in MODES:
        field.press("ArrowDown")
    selected(cycle)
    field.press("ArrowUp")
    selected(group.get_by_role("option").last)
    field.press("ArrowDown")
    selected(cycle)
    field.press("Enter")
    expect(dialog).to_be_hidden()
    active_mode(page, "edit")
    for mode in ("live", "split", "view", "edit"):
        page.keyboard.press("Control+e")
        active_mode(page, mode)
        expect(dialog).to_be_hidden()

    open_palette()
    # Exact command matches rank first in either language, including after a
    # language switch, and keep the icon without the default section wrapper.
    for query in ("Édition en direct", "Live preview"):
        field.fill(query)
        expect(group).to_have_count(0)
        option = listing.get_by_role("option").first
        expect(option.locator(".search-result-title")).to_have_text(names[1])
        selected(option)
        assert icon(option, ICONS[1]) == shapes[1]
    field.fill("etoile")
    expect(listing.get_by_role("option").first.locator(".search-result-title")).to_have_text("Étoile")
    field.fill("zzzxxy")
    expect(listing.get_by_role("option")).to_have_count(0)
    expect(dialog.get_by_text(empty, exact=True)).to_be_visible()
    assert field.get_attribute("aria-activedescendant") is None
    field.fill("prjt")
    result = listing.get_by_role("option")
    expect(result.locator(".search-result-title")).to_have_text(["Projet QA"])
    selected(result)
    field.press("Enter")
    expect(dialog).to_be_hidden()
    expect(V4["tab"](page, "Projet QA.md")).to_have_attribute("aria-selected", "true")


def mobile_toolbar_bounds(page):
    # Check bounds and all visible top toolbar control pairs, including groups.
    overflow = page.locator(".topbar .toolbar").evaluate("""bar => {
      const bounds = node => node.getBoundingClientRect();
      const {left, right} = bounds(bar);
      const elements = [...bar.querySelectorAll('button, select, [role=group]')].filter(el => el.getClientRects().length);
      const identity = el => el.id || el.dataset.mode || el.className;
      const overlaps = (r, s) => Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5
        && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5;
      const bad = [];
      for (const [i, el] of elements.entries()) {
        const r = bounds(el), name = identity(el);
        if (r.left < Math.max(0, left) - 0.5 || r.right > Math.min(innerWidth, right) + 0.5
            || r.top < -0.5 || r.bottom > innerHeight + 0.5
            || el.scrollWidth > el.clientWidth + 1) bad.push(`${name}: overflow`);
        for (const other of elements.slice(i + 1)) {
          if (el.contains(other) || other.contains(el)) continue;
          if (overlaps(r, bounds(other))) bad.push(`${name} / ${identity(other)}: overlap`);
        }
        if (el.matches('.top-navigation-actions button')) {
          const contents = [...el.children].map(bounds);
          if (contents.some(s => s.left < r.left - 0.5 || s.right > r.right + 0.5
                              || s.top < r.top - 0.5 || s.bottom > r.bottom + 0.5))
            bad.push(`${name}: icon or label outside button`);
          if (overlaps(...contents)) bad.push(`${name}: icon / label overlap`);
        }
      }
      if (bar.scrollWidth > bar.clientWidth + 1) bad.push('toolbar: horizontal scroll');
      if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('page: horizontal scroll');
      return bad;
    }""")
    assert not overflow, overflow


def mobile(page, language):
    buttons, _ = toolbar(page, language)
    mobile_toolbar_bounds(page)
    for button, mode in zip(buttons, MODES):
        assert button.bounding_box()["height"] >= 44, mode
        expect(button).to_be_in_viewport()
        button.tap()
        active_mode(page, mode)


def navigation(page, language, with_vault, touch):
    title, *names = NAV_LABELS[language]
    group = page.get_by_role("group", name=title, exact=True).and_(page.locator(".top-navigation-actions"))
    expect(group).to_be_visible()
    assert group.get_by_role("button").evaluate_all("(buttons) => buttons.map(b => b.id)") == [
        button_id for button_id, _, _ in NAV_ACTIONS
    ]
    order = page.locator(".topbar .toolbar").locator("button, select").evaluate_all(
        "(controls) => controls.map(el => el.id || el.dataset.mode)")
    assert [action for action in order if action in OTHER_ACTIONS] == list(OTHER_ACTIONS), order
    buttons, shapes = {}, []
    for (button_id, panel, icon_name), name in zip(NAV_ACTIONS, names):
        button = group.get_by_role("button", name=name, exact=True)
        expect(button).to_have_id(button_id)
        expect(button).to_have_attribute("type", "button")
        expect(button).to_have_attribute("aria-controls", f"{panel}-panel")
        shapes.append(icon(button, icon_name))
        buttons[panel] = button
    assert shapes[0] != shapes[1]

    def active(panel=None):
        selected_tab = page.locator("#fileTabs").get_by_role("tab", selected=True)
        for key, button in buttons.items():
            expect(button).to_have_attribute("aria-pressed", str(key == panel).lower())
            view = page.locator(f"#{key}-panel")
            expect(view).to_have_attribute("role", "tabpanel")
            if key == panel:
                expect(view).to_be_visible()
                expect(selected_tab).to_have_attribute("aria-controls", f"{key}-panel")
            else:
                expect(view).to_be_hidden()

    if with_vault:
        expect(page.locator("#vaultName")).to_have_text(SUPPORT["ROOT_A"])
        expect(buttons["dashboard"]).to_be_enabled()
    else:
        expect(buttons["dashboard"]).to_be_disabled()
    expect(buttons["gallery"]).to_be_enabled()
    expect(buttons["index"]).to_be_enabled()
    active()
    if touch:
        mobile_toolbar_bounds(page)
        for button in buttons.values():
            assert button.bounding_box()["height"] >= 44
            expect(button).to_be_in_viewport()
    panels = ("dashboard", "gallery", "index", "dashboard") if with_vault else ("gallery", "index")
    for panel in panels:
        button = buttons[panel]
        if touch:
            button.tap()
        else:
            button.click()
        active(panel)
        if panel == "index":
            expect(page.locator("#index-panel")).to_have_attribute("data-state", "ready" if with_vault else "no-vault")
        if touch:
            mobile_toolbar_bounds(page)
    if not with_vault:
        expect(buttons["dashboard"]).to_be_disabled()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--channel", choices=("msedge", "chromium"), default="msedge")
    args = parser.parse_args()
    print(f"Bundle: {MODULES['current_bundle']()}", flush=True)
    failed = []
    with sync_playwright() as pw, V4["temporary_profile"]() as profile, MODULES["built_site"]() as origin:
        with MODULES["isolated_edge"](pw, profile, args.channel) as browser:
            for width in (1280, 320, 390):
                for language in LABELS:
                    for scenario in ("modes", "navigation with vault", "navigation without vault"):
                        case = f"{scenario}, {width}px {language.upper()}"
                        touch = width != 1280
                        with_vault = scenario != "navigation without vault"
                        try:
                            with browser.new_context(viewport={"width": width, "height": 640 if width == 320 else 844},
                                                     has_touch=touch, service_workers="block") as context:
                                fixture = Fixture(context, origin, with_vault=with_vault)
                                page = fixture.page
                                page.set_default_timeout(6000)
                                if language == "en":
                                    page.locator("#languageSelect").select_option("en")
                                if scenario != "modes":
                                    navigation(page, language, with_vault, touch)
                                elif touch:
                                    V4["open_file"](page, "Étoile.md")
                                    mobile(page, language)
                                else:
                                    desktop(page, language)
                                fixture.check()
                            print(f"PASS: {case}", flush=True)
                        except Exception:
                            failed.append(case)
                            print(f"FAIL: {case}", flush=True)
                            print_exc()
    if failed:
        raise SystemExit(f"Failed cases: {', '.join(failed)}")


if __name__ == "__main__":
    main()
