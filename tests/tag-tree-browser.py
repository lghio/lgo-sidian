"""Vue Tags isolée (python tests/tag-tree-browser.py, Playwright + Chromium).

Les routes de la fixture sont interceptées dans le navigateur : ni serveur
applicatif, ni transport réel, ni vault sur disque.
"""
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://tags.test"
ASSETS = {
    "/src/js/" + name: "text/javascript"
    for name in ("tagTreeView.js", "tagTree.js", "i18n.js", "messages.js", "utils.js")
}
ASSETS.update({"/src/css/" + name: "text/css" for name in ("style.css", "themes.css", "tagTreeView.css")})

FIXTURE = """
<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/src/css/style.css">
<link rel="stylesheet" href="/src/css/tagTreeView.css">
<aside class="sidebar" style="width: 150px; height: 100%">
  <input id="filter" aria-label="Filtre">
  <ul id="list" class="note-list"></ul>
</aside>
<script type="module">
  import {createTagTreeView} from '/src/js/tagTreeView.js';
  import {setLanguage} from '/src/js/i18n.js';

  const filter = document.querySelector('#filter');
  const list = document.querySelector('#list');
  const node = (id, children = []) => ({id, label: id, tag: id, children});
  const note = (name, tags) => ({relativePath: `Synthetic/${name}.md`, name, tags,
    markdown: `# ${name}\\n\\n${tags.map(tag => '#' + tag).join(' ')}\\n`});

  window.setup = (large = false) => {
    let root = 'synthetic-a';
    const records = [
      note('parent-only', ['parent']),
      note('shared', ['parent', 'child']),
      note('needle-child', ['child']),
      note('needle-grandchild', ['grandchild']),
    ];
    const fillers = large ? Array.from({length: 496}, (_, i) => node(`filler-${i}`)) : [];
    if (large) for (let i = 0; i < 1498; i++) records.push(note(`parent-${i}`, ['parent']));
    if (large) for (const {id} of fillers) records.push(note(id, [id]));
    const fixtures = new Map([
      ['synthetic-a', {nodes: [node('parent', [node('child', [node('grandchild')]), ...fillers]), node('other')], records}],
      ['synthetic-b', {nodes: [node('replacement')], records: [note('replacement', ['replacement'])]}],
    ]);
    function resolved(root) {
      const {nodes, records} = fixtures.get(root);
      function resolve(nodes) {
        return nodes.map(n => {
          const required = n.tag.split(',');
          const notes = records.filter(record => required.every(tag => record.tags.includes(tag)))
            .map(({relativePath, name}) => ({relativePath, name}));
          return {...n, count: notes.length, notes, children: resolve(n.children)};
        });
      }
      return {version: 1, nodes: resolve(nodes)};
    }

    const tree = [], tags = [], saves = [], errors = [];
    const load = (queue, root) => new Promise((resolve, reject) => queue.push({root, resolve, reject}));
    let renderedNotes = 0;
    const render = () => view.render(list, filter.value);
    const view = createTagTreeView({
      getRoot: () => root, isLocked: () => false,
      getTagTree: root => load(tree, root), listTags: root => load(tags, root),
      saveTagTree: async (config, root) => {
        saves.push({config, root});
        fixtures.get(root).nodes = config.nodes;
        return resolved(root);
      },
      renderNote: ({relativePath, name}) => {
        renderedNotes++;
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'note-item';
        button.title = relativePath;
        button.textContent = name;
        li.appendChild(button);
        return li;
      },
      requestRender: render,
      onError: message => errors.push(message),
    });
    filter.addEventListener('input', render);
    window.fixture = {
      notes: () => records, saves, errors, counts: () => ({renderedNotes, tree: tree.length, tags: tags.length}),
      render, invalidateHidden: () => view.invalidate(false),
      switchRoot: (next) => { root = next; view.reset(); render(); },
      language: (lang) => { setLanguage(lang); render(); },
      release: async (kind, index, value) => {
        const req = (kind === 'tree' ? tree : tags)[index];
        if (typeof value === 'string') req.reject(new Error(value));
        else req.resolve(kind === 'tree' ? resolved(req.root) : value);
        // Attendre la publication (ou l'abandon) et non un délai arbitraire.
        await new Promise(requestAnimationFrame);
      },
    };
    render();
  };
</script>
"""


def new_fixture(context, large=False):
    page = context.new_page()
    page.set_default_timeout(5000)
    errors = []
    requests = []

    def serve(route):
        url = urlsplit(route.request.url)
        if f"{url.scheme}://{url.netloc}" == ORIGIN and route.request.method == "GET":
            if url.path == "/":
                route.fulfill(content_type="text/html; charset=utf-8", body=FIXTURE)
                return
            if url.path in ASSETS:
                route.fulfill(content_type=ASSETS[url.path], path=str(ROOT / url.path[1:]))
                return
            if url.path == "/favicon.ico":
                route.fulfill(status=204)
                return
        requests.append(route.request.url)
        route.abort()

    page.route("**/*", serve)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(ORIGIN)
    page.evaluate("(large) => setup(large)", large)
    page.wait_for_function("fixture.counts().tree === 1 && fixture.counts().tags === 1")
    return page, errors, requests


def release(page, kind, index, payload=None):
    page.evaluate("(args) => fixture.release(...args)", [kind, index, payload])


def focus_key(page, key):
    return page.locator(f'[data-focus-key="{key}"]')


def options(page):
    return page.locator("#tagTreeTagOptions option").evaluate_all("(els) => els.map(el => el.value)")


def lazy_tree_and_delayed_suggestions(page):
    release(page, "tree", 0)
    parent, child = (focus_key(page, f"{id}:toggle") for id in ("parent", "child"))
    nodes, notes, groups = (page.locator(css) for css in (".tag-node", ".note-item", ".tree-group"))
    expect(parent).to_have_attribute("aria-expanded", "false")
    expect(nodes).to_have_count(2)
    expect(groups).to_have_count(0)
    assert page.evaluate("fixture.counts().renderedNotes") == 0

    parent.press("Enter")
    expect(parent).to_be_focused()
    expect(nodes).to_have_count(499)
    expect(child).to_have_attribute("aria-expanded", "false")
    expect(notes).to_have_count(1500)
    assert page.evaluate("fixture.counts().renderedNotes") == 1500
    child.press("Space")
    expect(child).to_be_focused()
    expect(notes).to_have_count(1502)
    parent.press("Enter")
    expect(groups).to_have_count(0)
    expect(nodes).to_have_count(2)

    search = page.locator("#filter")
    search.fill("needle")
    expect(search).to_be_focused()
    expect(nodes).to_have_count(3)
    expect(notes).to_have_text(["needle-grandchild", "needle-child"])
    parent.press("Enter")
    page.evaluate("fixture.render()")
    expect(nodes).to_have_count(1)
    expect(parent).to_be_focused()
    parent.press("Enter")
    search.clear()
    expect(parent).to_have_attribute("aria-expanded", "false")
    assert page.evaluate("JSON.parse(localStorage.getItem('tagTreeOpen'))") == ["child"]
    parent.press("Enter")
    expect(child).to_have_attribute("aria-expanded", "true")
    expect(notes).to_have_count(1502)

    add = focus_key(page, "tag-tree:add")
    add.fill("#manuel")
    add.evaluate("el => { window.draftInput = el; el.setSelectionRange(1, 4); }")
    before = page.evaluate("fixture.counts().renderedNotes")
    release(page, "tags", 0, [{"tag": "suggested", "count": 2}])
    assert options(page) == ["#suggested"]
    expect(add).to_be_focused()
    expect(add).to_have_value("#manuel")
    assert add.evaluate("el => [el === window.draftInput, el.selectionStart, el.selectionEnd]") == [True, 1, 4]
    assert page.evaluate("fixture.counts().renderedNotes") == before


def errors_and_stale_suggestions(page):
    release(page, "tree", 0, "tag_tree_corrupt")
    expect(page.get_by_role("alert")).to_contain_text("est illisible")
    page.get_by_role("button", name="Réessayer").click()
    release(page, "tree", 1)
    add = focus_key(page, "tag-tree:add")
    add.fill("#manuel")
    # L'ajout reste disponible alors que les suggestions ne sont pas arrivées.
    add.press("Enter")
    expect(page.locator(".tree-folder[title='#manuel']")).to_be_visible()
    release(page, "tags", 1, "tags_unavailable")
    expect(page.get_by_role("status")).to_contain_text("Vous pouvez saisir un tag manuellement.")
    expect(add).to_be_enabled()
    release(page, "tags", 0, [{"tag": "obsolete", "count": 1}])
    assert not options(page)
    page.evaluate("fixture.language('en')")
    expect(page.get_by_role("status")).to_contain_text("You can enter a tag manually.")
    add.fill("#still-editable")
    add.press("Enter")
    expect(page.locator(".tree-folder[title='#still-editable']")).to_be_visible()


def hidden_refresh_and_vault_switch(page):
    release(page, "tree", 0)
    page.evaluate("fixture.invalidateHidden()")
    release(page, "tags", 0, [{"tag": "invalidated-hidden", "count": 1}])
    assert not options(page)
    page.evaluate("fixture.render()")
    page.evaluate("fixture.switchRoot('synthetic-b')")
    release(page, "tags", 2, [{"tag": "replacement", "count": 1}])
    release(page, "tree", 2)
    release(page, "tags", 1, "tags_unavailable")
    release(page, "tree", 1, "tag_tree_corrupt")
    expect(focus_key(page, "replacement:toggle")).to_be_visible()
    expect(focus_key(page, "parent:toggle")).to_have_count(0)
    expect(page.get_by_role("alert")).to_have_count(0)
    expect(page.get_by_role("status")).to_be_empty()
    assert options(page) == ["#replacement"]


def add_tag_intersection(page, tags):
    release(page, "tree", 0)
    release(page, "tags", 0, [{"tag": "parent", "count": 2}, {"tag": "child", "count": 2}])
    entry = page.locator(".tree-folder[title='#parent, #child']")
    expect(entry).to_have_count(0)
    field = focus_key(page, "tag-tree:add")
    add_button = page.get_by_role("button", name="Ajouter", exact=True)
    field.fill("#parent,")
    add_button.click()
    (error,) = page.evaluate("fixture.errors.splice(0)")
    assert "espaces ou des virgules" in error
    assert page.evaluate("fixture.saves.length") == 0
    field.fill(tags)
    assert tags in options(page)
    add_button.click()
    expect(entry.locator(".tree-label")).to_have_text("#parent, #child")
    expect(entry.locator(".tree-count")).to_have_text("1")
    expect(page.locator(".note-item")).to_have_text(["shared"])
    assert page.evaluate("fixture.saves[0].config.nodes.at(-1).tag") == "parent,child"
    page.evaluate("fixture.invalidateHidden(); fixture.render()")
    page.wait_for_function("fixture.counts().tree === 2")
    release(page, "tree", 1)
    expect(entry).to_have_attribute("aria-expanded", "true")
    expect(page.locator(".note-item")).to_have_text(["shared"])


def remove_from_view(page, touch=False):
    release(page, "tree", 0)
    original_notes = page.evaluate("fixture.notes()")
    search = page.locator("#filter")
    search.fill("needle")
    more = page.get_by_role("button", name="Actions du nœud : parent", exact=True)
    remove = page.get_by_role("button", name="Retirer de la vue : parent", exact=True)
    expect(more).to_be_visible()
    if touch:
        more.tap()
        expect(remove).to_be_visible()
        remove.tap()
    else:
        focus_key(page, "parent:toggle").focus()
        page.keyboard.press("Tab")
        expect(more).to_be_focused()
        page.keyboard.press("Enter")
        expect(more).to_have_attribute("aria-expanded", "true")
        page.keyboard.press("Tab")
        page.keyboard.press("Escape")
        expect(more).to_be_focused()
        expect(more).to_have_attribute("aria-expanded", "false")
        assert page.evaluate("fixture.saves") == []
        page.keyboard.press("Enter")
        for _ in range(3):
            page.keyboard.press("Tab")
        expect(remove).to_be_focused()
        page.keyboard.press("Enter")

    expect(focus_key(page, "parent:toggle")).to_have_count(0)
    child = focus_key(page, "child:toggle")
    expect(child).to_be_visible()
    if not touch:
        expect(child).to_be_focused()
    expect(search).to_have_value("needle")
    expect(page.locator(".note-item")).to_have_text(["needle-grandchild", "needle-child"])
    assert page.evaluate("fixture.notes()") == original_notes
    assert page.evaluate("fixture.saves") == [{
        "root": "synthetic-a",
        "config": {"version": 1, "nodes": [
            {"id": "child", "label": "child", "tag": "child", "children": [
                {"id": "grandchild", "label": "grandchild", "tag": "grandchild", "children": []},
            ]},
            {"id": "other", "label": "other", "tag": "other", "children": []},
        ]},
    }]
    search.clear()
    expect(child).to_have_attribute("aria-expanded", "false")
    if touch:
        child.tap()
    else:
        child.press("Enter")
    expect(page.locator(".note-item")).to_have_text(["shared", "needle-child"])


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=[
            "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND",
        ], timeout=15000)
        scenarios = [
            (lazy_tree_and_delayed_suggestions, {"large": True}, {}),
            (errors_and_stale_suggestions, {}, {}),
            (hidden_refresh_and_vault_switch, {}, {}),
            (lambda page: add_tag_intersection(page, "#parent, #child"), {}, {}),
            (lambda page: add_tag_intersection(page, "parent child"), {}, {}),
            (lambda page: add_tag_intersection(page, "parent, child"), {}, {}),
            (remove_from_view, {}, {}),
            (lambda page: remove_from_view(page, touch=True), {}, {"has_touch": True, "is_mobile": True}),
        ]
        for scenario, fixture_options, context_options in scenarios:
            with browser.new_context(**context_options) as context:
                page, errors, requests = new_fixture(context, **fixture_options)
                scenario(page)
                assert not errors, errors
                assert not requests, requests
                assert page.evaluate("fixture.errors") == []
        browser.close()
    print("PASS : arbre de 500 nœuds, filtre, réponses tardives, trois saisies multi-tags, retrait clavier/tactile")
