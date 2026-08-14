// settings.js — 新建会话弹窗、设置弹窗、外观模式、主题网格

// ==================== 新建会话弹窗 ====================
const newSessionModalTemplate = $modalNewSession.cloneNode(true);
$modalNewSession.remove();
$modalNewSession = null;
let newSessionModalOpening = false;

function bindNewSessionModal(modal) {
  modal.querySelector('[data-close="modal-new-session"]').addEventListener('click', () => closeModal(modal));
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeModal(modal);
  });

  modal.querySelectorAll('.modal-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      modal.querySelectorAll('.modal-tab').forEach(item => item.classList.remove('active'));
      modal.querySelectorAll('.modal-tab-body').forEach(body => body.classList.add('hidden'));
      tab.classList.add('active');
      modal.querySelector(`#${tab.dataset.tab}`)?.classList.remove('hidden');
    });
  });

  modal.querySelectorAll('[data-ssh-auth]').forEach(button => {
    button.addEventListener('click', () => {
      modal.querySelectorAll('[data-ssh-auth]').forEach(item => item.classList.remove('active'));
      button.classList.add('active');
      const authType = button.dataset.sshAuth;
      modal.querySelector('#auth-password')?.classList.toggle('hidden', authType !== 'auth-password');
      modal.querySelector('#auth-key')?.classList.toggle('hidden', authType !== 'auth-key');
    });
  });

  modal.querySelector('#btn-create-terminal').addEventListener('click', createTerminalFromModal);
  modal.querySelector('#btn-create-ssh').addEventListener('click', createSshFromModal);
  modal.querySelector('#new-ssh-key').addEventListener('change', (event) => {
    modal.querySelector('#ssh-key-file-name').textContent = event.target.files[0]?.name || '';
  });
}

async function showNewSessionModal() {
  if (newSessionModalOpening) return;
  newSessionModalOpening = true;
  if ($modalNewSession) closeModal($modalNewSession);
  try {
    await preferencesSavePromise;
    await loadPreferencesFromServer();
    $modalNewSession = newSessionModalTemplate.cloneNode(true);
    $modalNewSession.querySelector('#new-session-prompt-style').value = defaultPromptStyle;
    bindNewSessionModal($modalNewSession);
    document.body.appendChild($modalNewSession);
    openModal($modalNewSession);
    $modalNewSession.querySelector('#new-session-name').focus();
  } finally {
    newSessionModalOpening = false;
  }
}

$btnNewSession.addEventListener('click', showNewSessionModal);

// 终端创建
function createTerminalFromModal() {
  const name = document.getElementById('new-session-name').value.trim();
  const initialCwd = document.getElementById('new-session-path').value.trim();
  const promptStyle = document.getElementById('new-session-prompt-style').value;
  const type = document.querySelector('input[name="session-type"]:checked').value;
  const persistent = type === 'persistent';
  createSession({
    type: 'terminal',
    name: name || undefined,
    persistent,
    initialCwd: initialCwd || undefined,
    promptStyle,
  });
  closeModal($modalNewSession);
}

// SSH 创建
async function createSshFromModal() {
  const name = document.getElementById('new-ssh-name').value.trim();
  const host = document.getElementById('new-ssh-host').value.trim();
  if (!host) { showToast('请输入主机地址', 'error'); return; }
  const port = parseInt(document.getElementById('new-ssh-port').value) || 22;
  const user = document.getElementById('new-ssh-user').value.trim();

  const activeAuth = document.querySelector('[data-ssh-auth].active')?.dataset.sshAuth || 'auth-password';
  const sshConfig = { host, port, user };

  if (activeAuth === 'auth-password') {
    sshConfig.auth = 'password';
    sshConfig.password = document.getElementById('new-ssh-pass').value;
  } else {
    sshConfig.auth = 'key';
    // 优先用文件内容，否则用 textarea 内容
    const keyFileEl = document.getElementById('new-ssh-key');
    if (keyFileEl.files.length > 0) {
      sshConfig.privateKey = await keyFileEl.files[0].text();
    } else {
      sshConfig.privateKey = document.getElementById('new-ssh-key-content').value.trim();
    }
    if (!sshConfig.privateKey) { showToast('请上传密钥文件或填写密钥内容', 'error'); return; }
    sshConfig.passphrase = document.getElementById('new-ssh-key-pass').value;
  }

  const id = createSession({
    type: 'ssh',
    name: name || `${user ? user + '@' : ''}${host}`,
    persistent: true,
    ssh: sshConfig,
  });
  closeModal($modalNewSession);
}

// ==================== 设置弹窗 ====================
$btnSettings.addEventListener('click', () => openModal($modalSettings));

function requestOrphanScan(action = 'scanOrphans') {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: action, sessionIds: Object.keys(sessions) }));
}

document.querySelector('[data-settings-tab="tab-settings-data"]')?.addEventListener('click', () => {
  document.getElementById('orphan-pty-count').textContent = '--';
  document.getElementById('orphan-history-count').textContent = '--';
  document.getElementById('btn-cleanup-orphans').disabled = true;
  requestOrphanScan();
});

document.getElementById('btn-cleanup-orphans')?.addEventListener('click', () => {
  const button = document.getElementById('btn-cleanup-orphans');
  button.disabled = true;
  button.textContent = '正在清理…';
  requestOrphanScan('cleanupOrphans');
});

// 字体大小
document.getElementById('font-decrease').addEventListener('click', () => setFontSize(fontSize - 1));
document.getElementById('font-increase').addEventListener('click', () => setFontSize(fontSize + 1));
document.getElementById('font-size-label').textContent = fontSize;

function setFontSize(size) {
  fontSize = Math.min(24, Math.max(10, size));
  localStorage.setItem('bt-font-size', fontSize);
  document.getElementById('font-size-label').textContent = fontSize;
  Object.entries(sessions).forEach(([id, s]) => {
    s.term.options.fontSize = fontSize;
  });
  // 延迟 fit + resize，确保浏览器完成字体渲染和布局计算
  setTimeout(() => {
    Object.entries(sessions).forEach(([id, s]) => {
      try { s.fitAddon.fit(); } catch (_) {}
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', sessionId: id, cols: s.term.cols, rows: s.term.rows }));
      }
    });
  }, 100);
}

// 光标样式自定义下拉框
function initCustomSelect(id, currentValue, onChange) {
  const selectEl = document.getElementById(id);
  if (!selectEl) return;
  const trigger = selectEl.querySelector('.custom-select-trigger');
  const options = selectEl.querySelectorAll('.custom-select-option');

  function setValue(value, text) {
    selectEl.dataset.value = value;
    trigger.textContent = text;
    options.forEach(opt => {
      opt.classList.toggle('selected', opt.dataset.value === value);
    });
    onChange(value);
  }

  // 初始化显示
  options.forEach(opt => {
    if (opt.dataset.value === currentValue) {
      trigger.textContent = opt.textContent;
      opt.classList.add('selected');
    }
  });

  // 点击 trigger 展开/收起
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    // 关闭其他下拉框
    document.querySelectorAll('.custom-select-options:not(.hidden)').forEach(el => {
      if (el !== selectEl.querySelector('.custom-select-options')) el.classList.add('hidden');
    });
    selectEl.querySelector('.custom-select-options').classList.toggle('hidden');
  });

  // 点击选项
  options.forEach(opt => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      setValue(opt.dataset.value, opt.textContent);
      selectEl.querySelector('.custom-select-options').classList.add('hidden');
    });
  });
}

function syncCustomSelectValue(id, value) {
  const selectEl = document.getElementById(id);
  if (!selectEl) return;
  const option = selectEl.querySelector(`.custom-select-option[data-value="${value}"]`);
  if (!option) return;
  selectEl.dataset.value = value;
  const trigger = selectEl.querySelector('.custom-select-trigger');
  if (trigger) trigger.textContent = option.textContent;
  selectEl.querySelectorAll('.custom-select-option').forEach(el => {
    el.classList.toggle('selected', el === option);
  });
}

// 点击空白处关闭所有下拉框
document.addEventListener('click', () => {
  document.querySelectorAll('.custom-select-options:not(.hidden)').forEach(el => el.classList.add('hidden'));
});

// 初始化自定义下拉框
initCustomSelect('cursor-style-select', cursorStyle, (value) => {
  cursorStyle = value;
  localStorage.setItem('bt-cursor-style', cursorStyle);
  Object.values(sessions).forEach(s => { if (s.term) s.term.options.cursorStyle = cursorStyle; });
});

initCustomSelect('scrollback-lines-select', String(scrollback), (value) => {
  scrollback = parseInt(value) || 10000;
  localStorage.setItem('bt-scrollback', scrollback);
  Object.values(sessions).forEach(s => { if (s.term) s.term.options.scrollback = scrollback; });
});

initCustomSelect('default-prompt-style-select', defaultPromptStyle, (value) => {
  defaultPromptStyle = value;
  const sessionPromptSelect = document.getElementById('new-session-prompt-style');
  if (sessionPromptSelect) sessionPromptSelect.value = defaultPromptStyle;
  savePreferencesToServer({ promptStyle: defaultPromptStyle });
});

// 背景图片草稿：选择图片和调整参数时只更新预览，点击应用后才写入服务端。
let pendingBgFile = null;
let pendingBgBlob = null;
let pendingBgObjUrl = null;
let draftBgOpacity = bgOpacity;
let draftBgBlur = bgBlur;
let draftBgPositionX = bgPositionX;
let draftBgPositionY = bgPositionY;

const $bgImageUpload = document.getElementById('bg-image-upload');
const $bgImageName = document.getElementById('bg-image-name');
const $bgUrlInput = document.getElementById('bg-url-input');
const $bgUrlPreview = document.getElementById('bg-url-preview');
const $bgPreviewBox = document.getElementById('bg-preview-box');
const $bgPreviewEmpty = document.getElementById('bg-preview-empty');
const $bgPreviewOverlay = document.getElementById('bg-preview-overlay');
const $bgSharedControls = document.getElementById('bg-shared-controls');
const $bgApply = document.getElementById('bg-apply');
const $bgDelete = document.getElementById('bg-delete');
const $bgOpacity = document.getElementById('bg-opacity');
const $bgBlur = document.getElementById('bg-blur');

function clearPendingBgImage() {
  pendingBgFile = null;
  pendingBgBlob = null;
  if (pendingBgObjUrl) URL.revokeObjectURL(pendingBgObjUrl);
  pendingBgObjUrl = null;
}

function setBgPreview(url, emptyText = '当前背景预览') {
  $bgPreviewBox.style.backgroundImage = url ? `url("${url}")` : '';
  $bgPreviewBox.dataset.hasImage = url ? 'true' : 'false';
  $bgPreviewEmpty.textContent = emptyText;
  $bgPreviewEmpty.classList.toggle('hidden', !!url);
  $bgPreviewOverlay.classList.toggle('hidden', !url);
}

function updateBgPreviewEffect() {
  $bgOpacity.value = draftBgOpacity;
  document.getElementById('bg-opacity-label').textContent = draftBgOpacity + '%';
  $bgBlur.value = draftBgBlur;
  document.getElementById('bg-blur-label').textContent = draftBgBlur + '%';
  $bgPreviewBox.style.setProperty('--preview-overlay-opacity', _overlayOpacity(draftBgOpacity));
  $bgPreviewBox.style.setProperty('--preview-overlay-blur', _overlayBlur(draftBgBlur));
  $bgPreviewBox.style.backgroundPosition = `${draftBgPositionX}% ${draftBgPositionY}%`;
}

function resetBackgroundDraft() {
  clearPendingBgImage();
  draftBgOpacity = bgOpacity;
  draftBgBlur = bgBlur;
  draftBgPositionX = bgPositionX;
  draftBgPositionY = bgPositionY;
  $bgImageUpload.value = '';
  $bgImageName.textContent = '未选择文件';
  $bgUrlInput.value = '';
  setBgPreview('/api/bg-image?v=' + Date.now());
  updateBgPreviewEffect();
}

$bgImageUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  clearPendingBgImage();
  pendingBgFile = file;
  pendingBgObjUrl = URL.createObjectURL(file);
  $bgImageName.textContent = file.name;
  setBgPreview(pendingBgObjUrl);
});

$bgUrlPreview.addEventListener('click', async () => {
  const url = $bgUrlInput.value.trim();
  if (!url) { showToast('请输入图片URL', 'error'); return; }
  setBgPreview('', '加载中...');
  try {
    const res = await fetch('/api/bg-image-proxy?url=' + encodeURIComponent(url));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    clearPendingBgImage();
    pendingBgBlob = await res.blob();
    pendingBgObjUrl = URL.createObjectURL(pendingBgBlob);
    setBgPreview(pendingBgObjUrl);
  } catch (err) {
    setBgPreview('/api/bg-image?v=' + Date.now());
    showToast('加载失败: ' + err.message, 'error');
  }
});

$bgOpacity.addEventListener('input', (e) => {
  draftBgOpacity = parseInt(e.target.value);
  updateBgPreviewEffect();
});

$bgBlur.addEventListener('input', (e) => {
  draftBgBlur = parseInt(e.target.value);
  updateBgPreviewEffect();
});

let bgDragStart = null;
$bgPreviewBox.addEventListener('pointerdown', (e) => {
  if ($bgPreviewBox.dataset.hasImage !== 'true') return;
  bgDragStart = { x: e.clientX, y: e.clientY, positionX: draftBgPositionX, positionY: draftBgPositionY };
  $bgPreviewBox.setPointerCapture(e.pointerId);
  $bgPreviewBox.classList.add('dragging');
});

$bgPreviewBox.addEventListener('pointermove', (e) => {
  if (!bgDragStart) return;
  const rect = $bgPreviewBox.getBoundingClientRect();
  draftBgPositionX = Math.round(Math.min(100, Math.max(0, bgDragStart.positionX - (e.clientX - bgDragStart.x) / rect.width * 100)));
  draftBgPositionY = Math.round(Math.min(100, Math.max(0, bgDragStart.positionY - (e.clientY - bgDragStart.y) / rect.height * 100)));
  updateBgPreviewEffect();
});

function stopBgPreviewDrag() {
  bgDragStart = null;
  $bgPreviewBox.classList.remove('dragging');
}

$bgPreviewBox.addEventListener('pointerup', stopBgPreviewDrag);
$bgPreviewBox.addEventListener('pointercancel', stopBgPreviewDrag);

$bgApply.addEventListener('click', async () => {
  try {
    const extByType = { 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
    const onlineExt = extByType[pendingBgBlob?.type] || 'jpg';
    const upload = pendingBgFile || (pendingBgBlob && new File([pendingBgBlob], 'bg-image.' + onlineExt, { type: pendingBgBlob.type || 'image/jpeg' }));
    if (upload) {
      const formData = new FormData();
      formData.append('file', upload);
      const res = await fetch('/api/bg-image', { method: 'POST', body: formData });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '上传失败');
    }
    bgOpacity = draftBgOpacity;
    bgBlur = draftBgBlur;
    bgPositionX = draftBgPositionX;
    bgPositionY = draftBgPositionY;
    localStorage.setItem('bt-opacity', bgOpacity);
    localStorage.setItem('bt-blur', bgBlur);
    localStorage.setItem('bt-bg-position-x', bgPositionX);
    localStorage.setItem('bt-bg-position-y', bgPositionY);
    _applyOverlayEffect();
    _refreshBgImage();
    resetBackgroundDraft();
    showToast('背景设置已应用', 'success');
  } catch (err) {
    showToast('应用失败: ' + err.message, 'error');
  }
});

$bgDelete.addEventListener('click', async () => {
  try {
    await fetch('/api/bg-image', { method: 'DELETE' });
    clearPendingBgImage();
    _refreshBgImage();
    setBgPreview('', '暂无背景图片');
    showToast('背景图已删除', 'success');
  } catch (err) {
    showToast('删除失败', 'error');
  }
});

// ==================== 外观模式切换（纯色/图片/在线）====================
function applyTerminalMode(mode) {
  terminalMode = mode;
  localStorage.setItem('bt-terminal-mode', mode);
  document.body.className = (mode === 'image' || mode === 'online') ? 'mode-image' : 'mode-solid';
  _applyOverlayEffect();
  document.querySelectorAll('.bg-mode-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  document.getElementById('image-mode-section').classList.toggle('hidden', mode !== 'image');
  document.getElementById('online-mode-section').classList.toggle('hidden', mode !== 'online');
  $bgSharedControls.classList.toggle('hidden', mode === 'solid');
  // 切换模式不刷新背景，只在点“应用”时才保存并刷新
}

// 背景模式切换按钮
document.querySelectorAll('.bg-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    if (mode) applyTerminalMode(mode);
  });
  if (btn.dataset.mode === terminalMode) btn.classList.add('active');
});


// ==================== 纯色模式主题网格 ====================
function buildThemeGrid(target, themes, activeId) {
  const grid = document.getElementById('theme-grid-' + target);
  if (!grid) return;
  grid.innerHTML = '';
  themes.forEach(t => {
    const c = t[target];
    const card = document.createElement('div');
    card.className = 'theme-card' + (t.id === activeId ? ' active' : '');
    card.dataset.themeId = t.id;
    card.dataset.themeMode = target;
    card.innerHTML = '<div class="theme-card-label">' + t.name + '</div>' +
      '<div class="theme-card-preview">' +
        '<div class="theme-swatch" style="background:' + c.bg + '"></div>' +
        '<div class="theme-swatch" style="background:' + c.surface + '"></div>' +
        '<div class="theme-swatch" style="background:' + c.text + '"></div>' +
        '<div class="theme-swatch" style="background:' + c.accent + '"></div>' +
      '</div>';
    card.addEventListener('click', () => {
      if (target === 'dark') {
        solidThemeDark = t.id;
        localStorage.setItem('bt-solid-theme-dark', solidThemeDark);
      } else {
        solidThemeLight = t.id;
        localStorage.setItem('bt-solid-theme-light', solidThemeLight);
      }
      currentTheme = target;
      localStorage.setItem('bt-theme', currentTheme);
      document.querySelectorAll('.theme-mode-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.target === target);
      });
      document.querySelectorAll('.theme-mode-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.target === target);
      });
      applyTheme(currentTheme);
      // 同步切换网格显示
      document.getElementById('theme-grid-dark').classList.toggle('hidden', target !== 'dark');
      document.getElementById('theme-grid-light').classList.toggle('hidden', target !== 'light');
    });
    grid.appendChild(card);
  });
}

function updateThemeGrid() {
  buildThemeGrid('dark', THEMES, solidThemeDark);
  buildThemeGrid('light', THEMES, solidThemeLight);
}

// 日/夜主题切换（设置页内按钮，点击直接切换主题）
document.querySelectorAll('.theme-mode-btn:not(.bg-mode-btn)').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.target;
    applyTheme(target);
    // 更新按钮选中状态
    document.querySelectorAll('.theme-mode-btn:not(.bg-mode-btn)').forEach(b => {
      b.classList.toggle('active', b.dataset.target === target);
    });
    // 切换主题网格显示
    document.getElementById('theme-grid-dark').classList.toggle('hidden', target !== 'dark');
    document.getElementById('theme-grid-light').classList.toggle('hidden', target !== 'light');
  });
});

// 日/夜主题按钮激活状态初始化
document.querySelectorAll('.theme-mode-btn:not(.bg-mode-btn)').forEach(b => {
  b.classList.toggle('active', b.dataset.target === currentTheme);
});

// 初始化主题网格
updateThemeGrid();
// 根据当前主题隐藏另一个网格
document.getElementById('theme-grid-dark').classList.toggle('hidden', currentTheme !== 'dark');
document.getElementById('theme-grid-light').classList.toggle('hidden', currentTheme !== 'light');

// 密码修改
document.getElementById('btn-change-password').addEventListener('click', async () => {
  const oldPwd = document.getElementById('pwd-old').value;
  const newPwd = document.getElementById('pwd-new').value;
  const confirmPwd = document.getElementById('pwd-confirm').value;
  const $err = document.getElementById('pwd-error');

  if (newPwd.length < 6) { $err.textContent = '新密码至少 6 位'; return; }
  if (newPwd !== confirmPwd) { $err.textContent = '两次密码不一致'; return; }

  $err.textContent = '';
  try {
    const res = await fetch('/api/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: oldPwd, password: newPwd }),
    });
    const data = await res.json();
    if (data.ok) {
      showToast('密码修改成功', 'success');
      document.getElementById('pwd-old').value = '';
      document.getElementById('pwd-new').value = '';
      document.getElementById('pwd-confirm').value = '';
    } else {
      $err.textContent = data.error || '密码错误';
    }
  } catch (e) {
    $err.textContent = e.message;
  }
});




// ==================== 设置弹窗打开时重置到第一页 ====================
function openSettingsModal() {
  resetBackgroundDraft();
  applyTerminalMode(terminalMode);
  // 重置到外观 tab
  document.querySelectorAll('[data-settings-tab]').forEach((b, i) => {
    b.classList.toggle('active', i === 0);
  });
  document.querySelectorAll('.settings-body').forEach((b, i) => {
    b.classList.toggle('hidden', i !== 0);
  });
  openModal($modalSettings);
}

$btnSettings.addEventListener('click', () => openSettingsModal());
