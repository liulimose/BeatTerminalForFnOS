import { TrimApp } from './lib/trim-web-app.js';

const sdk = new TrimApp();

async function pickSessionDirectory() {
  const pickButton = document.getElementById('btn-pick-session-path');
  const pathInput = document.getElementById('new-session-path');
  if (!pickButton || !pathInput) return;
  pickButton.disabled = true;
  try {
    await sdk.ready();
    if (sdk.isStandaloneWeb) {
      window.showToast?.('请从 fnOS 桌面打开 Best Terminal 后使用目录选择', 'info', 4500);
      return;
    }
    const result = await sdk.pickUserFile({
      directory: true,
      title: '选择终端启动目录',
      okText: '使用此目录',
      sidebarGroup: ['myFiles', 'otherShare', 'favorites'],
    });
    if (result?.code === 0 && Array.isArray(result.data) && result.data[0]) {
      pathInput.value = result.data[0];
      pathInput.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (result && result.code !== 0) {
      window.showToast?.(result.msg || '未能选择目录', 'error');
    }
  } catch (err) {
    console.error('[fnOS] pick directory failed:', err);
    window.showToast?.('目录选择器调用失败，请检查 fnOS 版本和应用权限', 'error', 4500);
  } finally {
    pickButton.disabled = false;
  }
}

document.addEventListener('click', (event) => {
  if (event.target.closest('#btn-pick-session-path')) pickSessionDirectory();
});
