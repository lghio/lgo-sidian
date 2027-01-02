"""Chromium benchmark of before/after bundles against a disposable native HTTP vault.

Run: python -B tests/dashboard-v7-browser.py --before <dist> --after <dist>
Use --functional-only --after <dist> to replay just the browser assertions.
Build both bundles with Vite envDir:false, and build lgo-sidian-server with
--no-default-features --features server. No user vault or browser profile.
"""
import argparse
import asyncio
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import runpy
import secrets
import shutil
import socket
import statistics
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from playwright.async_api import async_playwright, expect
from playwright.async_api import Error as PlaywrightError

HERE = Path(__file__).resolve().parent
SERVE = runpy.run_path(str(HERE / "server-connection-browser.py"))["serve"]
SERVER = HERE.parent / "src-tauri/target/debug/lgo-sidian-server.exe"
COUNT = 8000
PANEL = "#dashboard-panel"
ROW = ".dashboard-quick .dashboard-open"
READY = f"{PANEL}:not([hidden]) .dashboard-screen:not([hidden]) {ROW}"


def populate(vault):
    for group in range(80):
        folder = vault / f"G{group:02}"
        folder.mkdir(parents=True)
        for i in range(100):
            if i < 75:
                path = folder / f"N{i:02}.md"
                path.write_text(f"---\nproject: G{group:02}\n---\n# Note\n\n#fixture [[N{(i + 1) % 75:02}]]\n",
                                encoding="utf-8")
            elif i < 90:
                path = folder / f"I{i:02}.svg"
                path.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', encoding="utf-8")
            else:
                path = folder / f"O{i:02}.txt"
                path.write_text("Fixture\n", encoding="utf-8")
            stamp = 1735689600 + group * 100 + i + (COUNT if i < 75 else 0)
            os.utime(path, (stamp, stamp))


@contextmanager
def fixture():
    with TemporaryDirectory(prefix="lgo-dashboard-v7-") as temp:
        root = Path(temp)
        populate(root / "vault")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        token = secrets.token_hex(32)
        env = {k: v for k, v in os.environ.items() if not k.startswith("LGO_SIDIAN_")}
        env.update(LGO_SIDIAN_VAULT=str(root / "vault"), LGO_SIDIAN_CONFIG_DIR=str(root / "config"),
                   LGO_SIDIAN_INDEX_DIR=str(root / "index"), LGO_SIDIAN_BIND=f"127.0.0.1:{port}",
                   LGO_SIDIAN_REQUIRE_AUTH="1", LGO_SIDIAN_TOKEN=token)
        # Windows locks the running executable. Cargo may rebuild the original
        # binary when it compiles the Rust integration test.
        fixture_executable = root / SERVER.name
        shutil.copyfile(SERVER, fixture_executable)
        with subprocess.Popen([fixture_executable], cwd=root, env=env, stdout=subprocess.DEVNULL) as process:
            try:
                for _ in range(240):
                    assert process.poll() is None, "fixture server exited"
                    try:
                        with urlopen(f"{url}/api/health", timeout=1) as response:
                            assert json.load(response)["status"] == "ok"
                        break
                    except OSError:
                        time.sleep(0.25)
                else:
                    raise RuntimeError("fixture server did not become healthy")
                yield url, token, root / "vault"
            finally:
                process.terminate()
                process.wait(timeout=10)


class BrowserFixture:
    def __init__(self, origin, backend, token, root):
        self.origin, self.backend, self.token = origin, backend, token
        self.root = root
        self.calls = []
        self.delay = 0
        self.polls = 0
        self.event = False
        self.failure = None
        self.poll_failure = False
        self.poll_errors = 0
        self.style_fixture = False
        self.hold = None
        self.errors = []
        self.payload_bytes = None

    async def route(self, route):
        try:
            await self.respond(route)
        except PlaywrightError as error:
            if self.closing or "Target closed" in str(error):
                return
            # Playwright's raw route errors include the fixture bearer header.
            self.errors.append(f"fixture route failed: {urlsplit(route.request.url).path}")
            try:
                await route.abort("failed")
            except PlaywrightError:
                pass

    async def respond(self, route):
        request = route.request
        if not request.url.startswith(self.origin + "/"):
            return await route.abort("blockedbyclient")
        path = urlsplit(request.url).path
        if not path.startswith("/api/"):
            return await route.continue_()
        suffix = request.url[len(self.origin):]
        if path == "/api/dashboard":
            self.calls.append(suffix)
            if self.hold is not None:
                gate, self.hold = self.hold, None
                await gate.wait()
            if self.failure == "network":
                return await route.abort("failed")
            if self.failure:
                return await route.fulfill(status=self.failure, json={"error": "private fixture error"})
            response = await route.fetch(url=self.backend + suffix, max_redirects=0)
            assert response.status == 200, f"Dashboard fixture status: {response.status}"
            if self.payload_bytes is None:
                body = await response.body()
                self.payload_bytes = len(body)
                assert len(json.loads(body)["files"]) == COUNT
            if self.delay:
                await asyncio.sleep(self.delay)
            return await route.fulfill(response=response)
        if path == "/api/file-styles" and self.style_fixture:
            return await route.fulfill(json={"version": 1, "rules": [
                {"kind": "tag", "target": "file", "pattern": "fixture", "icon": "book"}]})
        if path == "/api/vault/events":
            self.polls += 1
            if self.poll_failure:
                self.poll_errors += 1
                return await route.abort("failed")
            # Deterministic injection through the real Web transport; no extra
            # watcher events from writing disk during the benchmark.
            events = [{"kind": "update", "rootPath": self.root, "path": "G00/N00.md"}] if self.event else []
            self.event = False
            return await route.fulfill(json={"cursor": 1, "events": events})
        if path.startswith("/api/attachments/"):
            response = await route.fetch(url=self.backend + suffix, max_redirects=0)
            return await route.fulfill(response=response)
        # Keep unrelated sidebars/services out of the timing. Only the Dashboard
        # and its lazy thumbnails use the 8,000-file Rust-backed fixture here.
        responses = {
            "/api/info": {"version": "0.9.3"},
            "/api/notes": {"rootPath": self.root, "notes": []},
            "/api/preferences": {"sidebarWidth": 260},
            "/api/vault/folders": [""],
            "/api/bookmarks": {"bookmarks": []},
            "/api/attachments": [],
            "/api/file-styles": {"version": 1, "rules": []},
            "/api/ocr/status": {"engine": "none"},
        }
        if request.method == "GET" and path in responses:
            return await route.fulfill(json=responses[path])
        self.errors.append(f"unexpected route: {request.method} {path}")
        await route.abort("failed")

    async def launch(self, browser):
        self.closing = False
        self.context = await browser.new_context(locale="fr-FR")
        await self.context.route("**/*", self.route)
        await self.context.add_init_script(f"""localStorage.setItem('serverToken', {json.dumps(self.token)});
            const realNow = Date.now;
            window.qaAge = 0;
            Date.now = () => realNow() + window.qaAge;
            const json = Response.prototype.json;
            Response.prototype.json = async function (...args) {{
              const result = await json.apply(this, args);
              if (this.ok && new URL(this.url, location.href).pathname === '/api/dashboard') {{
                window.qaDashboardDelivered = true;
              }}
              return result;
            }};""")
        self.page = await self.context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))

    async def reload(self):
        await self.page.goto(self.origin, wait_until="domcontentloaded")
        await expect(self.page.locator("#dashboardBtn")).to_be_enabled(timeout=15000)
        # Wait for initial watcher resync to settle before measuring an opening.
        await self.page.wait_for_timeout(750)

    async def open(self, *, wait_updated=True):
        # Capture a click-to-usable and click-to-refresh DOM measurement inside
        # the renderer, independent of Playwright's command round trips.
        await self.page.evaluate("""({ready, panel, row}) => {
          const before = document.querySelector(panel + ' ' + row);
          const start = performance.now();
          window.qaDashboardDelivered = false;
          window.qaTiming = {};
          function observe() {
            const current = document.querySelector(ready);
            if (!current || !current.getClientRects().length || current.disabled) return;
            window.qaTiming.first ??= performance.now() - start;
            if (window.qaDashboardDelivered && current !== before) window.qaTiming.updated ??= performance.now() - start;
          }
          window.qaObserver?.disconnect();
          window.qaObserver = new MutationObserver(observe);
          window.qaObserver.observe(document.querySelector(panel), {subtree: true, childList: true, attributes: true});
          document.querySelector('#dashboardBtn').click();
          observe();
        }""", {"ready": READY, "panel": PANEL, "row": ROW})
        try:
            await self.page.wait_for_function("window.qaTiming.first !== undefined", timeout=60000)
        except PlaywrightError:
            state = await self.page.locator(f"{PANEL} > .dashboard-status").text_content()
            raise AssertionError(f"no visible row: {state!r}, calls={len(self.calls)}, errors={self.errors}") from None
        if wait_updated:
            await self.page.wait_for_function("window.qaTiming.updated !== undefined", timeout=15000)
        result = await self.page.evaluate("window.qaObserver.disconnect(); window.qaTiming")
        return result["first"], result.get("updated") if wait_updated else None

    async def hide(self):
        await self.page.locator("#helpBtn").click()
        await expect(self.page.locator(PANEL)).to_be_hidden()

    async def wait_for(self, predicate, label):
        for _ in range(200):
            if predicate():
                return
            await self.page.wait_for_timeout(50)
        raise AssertionError(f"{label}: polls={self.polls}, errors={self.errors}")


def summary(rows):
    def percentiles(values):
        values = sorted(values)
        return f"{statistics.median(values):.1f}/{values[math.ceil(len(values) * .95) - 1]:.1f}" if values else "n/a"
    return (f"first p50/p95={percentiles([r[0] for r in rows])} ms; "
            f"updated p50/p95={percentiles([r[1] for r in rows if r[1] is not None])} ms; "
            f"calls min/max={min(r[2] for r in rows)}/{max(r[2] for r in rows)}")


async def benchmark(app, repeats):
    cold, valid, stale = [], [], []
    for _ in range(repeats):
        await app.reload()
        start = len(app.calls)
        cold.append((*await app.open(), len(app.calls) - start))
        await app.hide()
        start = len(app.calls)
        first, _ = await app.open(wait_updated=False)
        await app.page.wait_for_timeout(100)
        # With 0 calls the already usable list is also the latest list.
        valid.append((first, first, len(app.calls) - start))
        await app.hide()
        app.event = True
        start = len(app.calls)
        await app.wait_for(lambda: not app.event, "expected a watcher poll")
        await app.page.wait_for_timeout(650)
        assert len(app.calls) == start, "hidden invalidation started a request"
        app.delay = 1
        stale.append((*await app.open(), len(app.calls) - start))
        app.delay = 0
    for name, rows, calls in [("cold", cold, 1), ("warm valid", valid, 0), ("warm stale +1s", stale, 1)]:
        print(f"{name}: n={len(rows)}; {summary(rows)}", flush=True)
        assert all(row[2] == calls for row in rows), (name, rows)
    print(f"real HTTP payload bytes={app.payload_bytes}", flush=True)
    assert not app.errors, app.errors


async def regressions(app):
    page = app.page
    load_status = page.locator(f"{PANEL} > .dashboard-status")
    await app.reload()
    await app.open()
    await app.hide()
    start = len(app.calls)
    await page.evaluate("window.qaAge = 31000")
    app.delay = 1
    first, updated = await app.open()
    assert first <= 200 < updated and len(app.calls) - start == 1
    print("TTL via Date.now offset, no hidden scan, background refresh: PASS", flush=True)

    app.delay = 0
    app.failure = 500
    await page.get_by_role("button", name="Actualiser", exact=True).click()
    await expect(load_status).to_contain_text("non actualisé")
    await expect(page.locator(READY).first).to_be_visible()
    app.failure = None
    app.poll_failure = True
    await app.wait_for(lambda: app.poll_errors > 0, "expected failed watcher poll")
    start = len(app.calls)
    app.poll_failure = False
    await expect(load_status).to_have_text("", timeout=10000)
    assert len(app.calls) - start == 1, "valid-cursor reconnect did not refresh"
    print("stale fallback + valid-cursor Web reconnect: PASS", flush=True)

    gate = asyncio.Event()
    app.hold = gate
    start = len(app.calls)
    await page.get_by_role("button", name="Actualiser", exact=True).click()
    await app.wait_for(lambda: app.hold is None, "expected held refresh")
    app.event = True
    await app.wait_for(lambda: not app.event, "expected watcher poll in flight")
    await page.wait_for_timeout(400)
    assert len(app.calls) - start == 1
    gate.set()
    await expect(load_status).to_have_text("", timeout=30000)
    assert len(app.calls) - start == 2
    print("one watcher invalidation during flight: exactly 2 calls: PASS", flush=True)

    app.failure = 403
    await page.get_by_role("button", name="Actualiser", exact=True).click()
    retry = page.get_by_role("button", name="Réessayer", exact=True)
    await expect(retry).to_be_visible()
    assert await page.locator(f"{PANEL} {ROW}").count() == 0, "access refusal left sensitive rows in DOM"
    app.failure = None
    await retry.click()
    await expect(page.locator(READY).first).to_be_visible(timeout=20000)
    print("403 DOM purge and explicit retry: PASS", flush=True)

    app.style_fixture = True
    start = len(app.calls)
    await app.reload()
    await expect(page.locator(PANEL)).to_be_hidden()
    await app.wait_for(lambda: len(app.calls) > start, "expected hidden file-style catalog call")
    hidden_calls = len(app.calls) - start
    await app.open()
    assert len(app.calls) - start > hidden_calls
    print(f"tag appearance rule: {hidden_calls} HTTP catalog call(s) hidden; "
          f"{len(app.calls) - start} total after first Dashboard open: PASS", flush=True)
    assert not app.errors, app.errors


async def run(args, origin, backend, token, root, after):
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch()
        print(f"Chromium {browser.version}; {'after' if after else 'before'}", flush=True)
        app = BrowserFixture(origin, backend, token, root)
        await app.launch(browser)
        try:
            if not args.functional_only:
                await benchmark(app, args.repeats)
            if after:
                await regressions(app)
        finally:
            app.closing = True
            await browser.close()


def rust_benchmark(vault):
    subprocess.run(["cargo", "test", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
                    "--no-default-features", "--features", "server", "--test", "dashboard_v7_fixture",
                    "--", "--ignored", "--nocapture"],
                   cwd=HERE.parent, env={**os.environ, "LGO_SIDIAN_DASHBOARD_BENCH_FIXTURE": str(vault)},
                   check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path)
    parser.add_argument("--after", type=Path)
    parser.add_argument("--repeats", type=int, default=30)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--functional-only", action="store_true")
    modes.add_argument("--rust-only", action="store_true")
    parser.add_argument("--rust", action="store_true", help="also measure the real Rust calculator in-process")
    args = parser.parse_args()
    if args.rust_only:
        with TemporaryDirectory(prefix="lgo-dashboard-v7-") as temp:
            vault = Path(temp) / "vault"
            populate(vault)
            rust_benchmark(vault)
        return
    if args.after is None:
        parser.error("--after required for Chromium")
    if not args.functional_only and (args.before is None or args.repeats < 1):
        parser.error("--before and positive --repeats required for before/after measurements")
    bundles = [(args.after, True)] if args.functional_only else [(args.before, False), (args.after, True)]
    for dist, _ in bundles:
        assert (dist / "index.html").is_file(), "missing isolated bundle"
    with fixture() as (backend, token, vault):
        with urlopen(Request(f"{backend}/api/notes", headers={"Authorization": f"Bearer {token}"}), timeout=60) as response:
            root = json.load(response)["rootPath"]
        assert Path(root).resolve() == vault.resolve(), "unexpected fixture root"
        for dist, after in bundles:
            with SERVE(dist) as origin:
                asyncio.run(run(args, origin, backend, token, root, after))
        if args.rust:
            rust_benchmark(vault)


if __name__ == "__main__":
    main()
