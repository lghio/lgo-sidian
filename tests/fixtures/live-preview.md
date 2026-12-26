---
title: Exemple de rendu Markdown
tags: [demo, markdown]
created: 2026-12-25
---

# Titre niveau 1

## Titre niveau 2

### Titre niveau 3

#### Titre niveau 4

##### Titre niveau 5

###### Titre niveau 6

## Texte et styles

Un paragraphe avec du **gras**, de l'*italique*, du ***gras italique***, du ~~barré~~ et du `code en ligne`.

Lien externe : [Site officiel](https://example.com) et lien interne : [[Bienvenue|ouvrir Bienvenue]].

> Une citation sur plusieurs lignes,
> avec un peu de *style* à l'intérieur.

---

## Listes

- Élément simple
- Élément avec **gras**
  - Sous-élément imbriqué
  - Autre sous-élément
- Dernier élément

1. Premier
2. Deuxième
3. Troisième

- [x] Tâche terminée
- [ ] Tâche à faire

## Tableau

| Mode | Ce que l'on voit | Raccourci |
| :--- | :--- | ---: |
| Édition | Markdown brut (`# Titre`) | `Ctrl+1` |
| Édition en direct | La ligne active en brut, le reste stylé | `Ctrl+2` |
| Édition + aperçu | Source à gauche, rendu à droite | `Ctrl+3` |
| Lecture | Rendu complet, non éditable | `Ctrl+4` |

## Bloc de code

```rust
fn main() {
    println!("Bonjour depuis LGO Sidian !");
}
```

[[



```markdown
# Ce titre ne sera pas rendu ici
 mais affiché comme du code
```

## Astuce Live Preview

Place le curseur sur `# Titre niveau 2` : tu vois les `#`. Descends d'une ligne : le titre s'affiche en grand et les `#` disparaissent. Essaie aussi avec `**gras**`, `> citation` et `[[Bienvenue]]`.
