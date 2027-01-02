export const UTILITY_TABS = Object.freeze([
  { id: 'dashboard', labelKey: 'dashboardNavigator', buttonId: 'dashboardBtn', needsVault: true },
  { id: 'help', labelKey: 'helpTitle', buttonId: 'helpBtn' },
  { id: 'index', labelKey: 'indexTitle', buttonId: 'indexBtn' },
].map((tab) => Object.freeze({ ...tab, panelId: `${tab.id}-panel` })));

export function createUtilityTabs() {
  const opened = new Set();
  let active = null;
  let generation = 0;

  function leave() {
    if (active) generation += 1;
    active = null;
  }

  function close(tab) {
    if (opened.delete(tab) && active === tab) leave();
  }

  return {
    get active() { return active; },
    get generation() { return generation; },
    has: (tab) => opened.has(tab),
    entries: () => UTILITY_TABS.filter((tab) => opened.has(tab)),
    activate(tab) {
      opened.add(tab);
      active = tab;
      generation += 1;
    },
    leave,
    close,
    resetVault() {
      for (const tab of UTILITY_TABS) if (tab.needsVault) close(tab);
    },
  };
}
