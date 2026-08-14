// i18n.js — 主题系统

// ==================== 主题 ====================
function applyTheme(theme) {
  currentTheme = theme;
  localStorage.setItem('bt-theme', theme);

  const themeId = theme === 'light' ? solidThemeLight : solidThemeDark;
  const t = THEMES.find(th => th.id === themeId) || THEMES[0];
  const c = theme === 'light' ? t.light : t.dark;
  const root = document.documentElement;
  root.style.setProperty('--bg', c.bg);
  root.style.setProperty('--surface', c.surface);
  root.style.setProperty('--surface2', c.surface2);
  root.style.setProperty('--border', c.border);
  root.style.setProperty('--text', c.text);
  root.style.setProperty('--text-dim', c.textDim);
  root.style.setProperty('--accent', c.accent);
  root.style.setProperty('--accent-hover', c.accentHover);
  root.style.setProperty('--tab-active-bg', c.tabActiveBg);
  root.style.setProperty('--tab-active-border', c.tabActiveBorder);
  root.style.setProperty('--input-bg', c.inputBg);
  root.style.setProperty('--input-border', c.inputBorder);
  root.style.setProperty('--shadow', c.shadow);

  root.style.setProperty('--overlay-color', c.bg);

  _applyOverlayEffect();
  _applyBgPosition();

  document.body.className = (terminalMode === 'image' || terminalMode === 'online') ? 'mode-image' : 'mode-solid';
  if (_effectiveBgImage()) {
    document.body.style.setProperty('--bg-img', `url(${_effectiveBgImage()}?v=${Date.now()})`);
  } else {
    document.body.style.removeProperty('--bg-img');
  }

  savePreferencesToServer({ theme });
  $btnTheme.textContent = theme === 'light' ? '🌙' : '☀️';
  Object.values(sessions).forEach(s => {
    if (s.term) s.term.options.theme = getTermTheme();
  });
  updateThemeGrid();
}

function getTermTheme() {
  const themeId = currentTheme === 'light' ? solidThemeLight : solidThemeDark;
  const t = THEMES.find(th => th.id === themeId) || THEMES[0];
  const c = currentTheme === 'light' ? t.light : t.dark;
  return {
    background: 'transparent',
    foreground: c.text,
    cursor: c.text,
    selectionBackground: currentTheme === 'light' ? 'rgba(9,105,218,.3)' : 'rgba(88,166,255,.3)',
  };
}
