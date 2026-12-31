// Applique le thème mémorisé avant le premier rendu, pour éviter un flash clair.
// Script classique bloquant servi depuis l'origine de l'app (CSP script-src 'self',
// aucun script inline). Doit rester aligné sur THEME_SCHEMES de src/js/theme.js
// (vérifié par tests/themes.test.mjs).
(function () {
  var themes = ['light', 'dark', 'github-light', 'github-dark', 'nord', 'solarized-light', 'solarized-dark', 'dracula', 'alucard'];
  var theme = null;
  try { theme = window.localStorage.getItem('uiTheme'); } catch (e) { /* stockage indisponible */ }
  if (themes.indexOf(theme) < 0) {
    var dark = false;
    try { dark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { /* clair */ }
    theme = dark ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
