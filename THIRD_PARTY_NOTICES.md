# Notices de tierce partie

Ce projet réutilise la sémantique, les expressions régulières et des cas de
test du projet **Obsidian Tasks** pour son mécanisme de requêtes de tâches
(`core/tasks/`, blocs ` ```tasks `, `PLAN/tasks.md`). Aucun code source
TypeScript n'est inclus dans les binaires : la correspondance de comportement
(extraction des signifiants, registre de statuts, barème d'urgence, ordres de
tri et de groupement par défaut, sémantique des filtres) a été réimplémentée
en Rust en s'appuyant sur le code publié comme référence d'implémentation,
et des scénarios de test en sont dérivés.

Les notices de licence et d'attribution originales sont reproduites ci-dessous
conformément à la licence MIT d'Obsidian Tasks.

---

Obsidian Tasks — https://github.com/obsidian-tasks-group/obsidian-tasks

Copyright 2021 Clare Macrae, Ilyas Landikov, Martin Schenck

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
