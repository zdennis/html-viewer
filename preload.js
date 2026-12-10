'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getUrl() {
    return ipcRenderer.invoke('get-url');
  },

  shrinkWindow(bounds) {
    return ipcRenderer.invoke('window-shrink', bounds);
  },

  expandWindow(bounds) {
    return ipcRenderer.invoke('window-expand', bounds);
  },

  getRecentFiles() {
    return ipcRenderer.invoke('get-recent-files');
  },

  resizeToContent(contentHeight) {
    return ipcRenderer.invoke('resize-to-content', { contentHeight });
  },

  renderMarkdown(filePath) {
    return ipcRenderer.invoke('render-markdown', { filePath });
  },

  copyToClipboard(text) {
    return ipcRenderer.invoke('copy-to-clipboard', { text });
  },

  showContextMenu(params) {
    return ipcRenderer.invoke('show-context-menu', params);
  },

  navBack() {
    return ipcRenderer.invoke('nav-back');
  },

  navForward() {
    return ipcRenderer.invoke('nav-forward');
  },

  getNavHistory() {
    return ipcRenderer.invoke('get-nav-history');
  },

  navJump(index) {
    return ipcRenderer.invoke('nav-jump', { index });
  },

  onNavState(callback) {
    ipcRenderer.on('nav-state', (event, state) => callback(state));
  },

  onLoadUrl(callback) {
    ipcRenderer.on('load-url', (event, urlValue) => callback(urlValue));
  },

  onAccumulateUrl(callback) {
    ipcRenderer.on('accumulate-url', (event, entry) => callback(entry));
  },

  onAccumulateMode(callback) {
    ipcRenderer.on('accumulate-mode', (event, state) => callback(state || {}));
  },

  onReplaceMode(callback) {
    ipcRenderer.on('replace-mode', () => callback());
  },

  accumulateRemove(id) {
    return ipcRenderer.invoke('accumulate-remove', { id });
  },

  accumulateClear() {
    return ipcRenderer.invoke('accumulate-clear');
  },

  onToggleGrid(callback) {
    ipcRenderer.on('toggle-grid', () => callback());
  },

  onZoom(callback) {
    ipcRenderer.on('zoom', (event, direction) => callback(direction));
  },

  onReload(callback) {
    ipcRenderer.on('reload-webview', (event, data) => callback(data || {}));
  },
});
