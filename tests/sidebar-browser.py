"""Verify sidebar selection and scroll in Edge with a temporary HTTP vault."""
from base64 import b64decode
from contextlib import contextmanager
from json import dumps
from pathlib import Path
from runpy import run_path
import shutil
from tempfile import mkdtemp

from playwright.sync_api import expect, sync_playwright

harness = run_path(str(Path(__file__).with_name("excalidraw-browser.py")))
isolated_edge = run_path(str(Path(__file__).with_name("modules-browser.py")))["isolated_edge"]


@contextmanager
def temporary_profile():
    profile = Path(mkdtemp(prefix="lgo-sidian-sidebar-browser-"))
    try:
        yield profile
    finally:
        shutil.rmtree(profile, ignore_errors=True)
        if profile.exists():
            print("Windows retained part of the isolated Edge profile", flush=True)


with harness["fixture"]("First note\n") as (endpoint, token, vault):
    for index in range(40):
        folder = vault / f"Folder{index:02}"
        folder.mkdir()
        (folder / "Filler.md").write_text("Filler\n", encoding="utf-8")
    target_folder = vault / "ZZNested" / "Child"
    target_folder.mkdir(parents=True)
    (target_folder / "Reveal target.md").write_text(
        "# Target note\n\n| A | B |\n| --- | --- |\n| first | second | surplus |\n", encoding="utf-8"
    )
    image_folder = vault / "ZZPictures" / "Child"
    image_folder.mkdir(parents=True)
    (image_folder / "Sidebar-pixel.png").write_bytes(b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII="
    ))

    with harness["browser_site"](endpoint) as (origin, _), sync_playwright() as playwright, \
            temporary_profile() as profile:
        with isolated_edge(playwright, profile, "msedge") as browser:
            page = browser.new_page(viewport={"width": 1200, "height": 650})
            page.set_default_timeout(10000)
            page.route(lambda url: not url.startswith(origin + "/"), lambda route: route.abort())
            page.add_init_script(f"if (location.origin === {dumps(origin)}) "
                                 f"localStorage.setItem('serverToken', {dumps(token)});")
            page.goto(origin)
            sidebar = page.locator("#noteList")
            expect(sidebar.locator('[title="Fixture.md"]')).to_be_visible()
            expect(sidebar.locator('[title="ZZNested"]')).to_have_attribute("aria-expanded", "false")
            page.locator("#viewRecentBtn").click()
            page.locator("#noteFilter").fill("Fixture")
            page.keyboard.press("Control+p")
            page.locator("#switcherInput").fill("Reveal target")
            page.get_by_role("option").filter(has_text="Reveal target").click()

            def selected_in_view(path):
                selected = sidebar.locator(f'.note-item[title="{path}"]')
                expect(selected).to_have_attribute("aria-current", "true")
                expect(selected).to_be_in_viewport(ratio=1)
                assert selected.evaluate("""el => {
                    const row = el.getBoundingClientRect();
                    const list = el.closest('#noteList');
                    const top = list.getBoundingClientRect().top + list.clientTop;
                    return row.top >= top - 1 && row.bottom <= top + list.clientHeight + 1;
                }"""), "Selected row is clipped by the file list"
                return selected

            target = "ZZNested/Child/Reveal target.md"
            selected = selected_in_view(target)
            expect(page.locator("#viewFilesBtn")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("#noteFilter")).to_have_value("")
            for path in ("ZZNested", "ZZNested/Child"):
                expect(sidebar.locator(f'[title="{path}"]')).to_have_attribute("aria-expanded", "true")
            scroll = sidebar.evaluate("el => el.scrollTop")
            assert scroll > 0
            selected.click()
            expect(page.locator(".cm-content")).to_contain_text("Target note")
            selected_in_view(target)
            assert sidebar.evaluate("el => el.scrollTop") == scroll

            page.locator('button[data-mode="live"]').click()
            expect(page.locator(".lp-table tbody td")).to_have_text(["first", "second"])
            page.locator('button[data-mode="view"]').click()
            expect(page.locator("#preview table tbody td")).to_have_text(["first", "second"])

            page.locator("#noteFilter").fill(".png")
            page.keyboard.press("Control+Shift+f")
            page.locator("#searchInput").fill(".png Sidebar-pixel")
            page.locator("#searchResults button").filter(has_text="Sidebar-pixel").click()
            selected_in_view("ZZPictures/Child/Sidebar-pixel.png")
            expect(sidebar.locator('[title="ZZPictures/Child"]')).to_have_attribute("aria-expanded", "true")
            expect(page.locator("#noteFilter")).to_have_value(".png")
            expect(page.locator("#attachmentView")).to_be_visible()
            print("PASS: sidebar selection and scroll; matching table columns in Live Preview and Reading", flush=True)
            page.unroute_all(behavior="ignoreErrors")
