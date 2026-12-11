// MV3 service worker：点击工具栏图标时打开独立标签页查看器
const VIEWER_URL = chrome.runtime.getURL('viewer.html');

chrome.action.onClicked.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: VIEWER_URL });
  if (tabs.length > 0 && tabs[0].id !== undefined) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId !== undefined) {
      await chrome.windows.update(tabs[0].windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url: VIEWER_URL });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
});

const DEFAULT_SETTINGS = {
  thresholdMB: 50,
  tailLines: 10,
  encoding: 'utf-8',
  caseSensitive: false,
  multiline: false,
  dotAll: false,
  literal: false,
};
