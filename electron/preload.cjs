const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('electronAPI', {
  scanDirectory: (dirPath) => ipcRenderer.invoke('scan-directory', dirPath),
  setAppIcon: (variant) => ipcRenderer.invoke('set-app-icon', variant),
  getAppIconPath: (variant) => ipcRenderer.invoke('get-app-icon-path', variant),
  updateLibraryWatch: (folders) => ipcRenderer.invoke('update-library-watch', folders),
  onLibraryChanged: (callback) => subscribe('library-changed', callback),
  onLibraryPathsRemoved: (callback) => subscribe('library-paths-removed', callback),
  pathExists: (filePath) => ipcRenderer.invoke('path-exists', filePath),
  showInExplorer: (filePath) => ipcRenderer.invoke('show-in-explorer', filePath),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectFolders: () => ipcRenderer.invoke('select-folders'),
  selectFile: () => ipcRenderer.invoke('select-file'),
  cacheProfileImage: () => ipcRenderer.invoke('cache-profile-image'),
  pickProfileImage: () => ipcRenderer.invoke('pick-profile-image'),
  saveProfileImage: (dataUrl) => ipcRenderer.invoke('save-profile-image', dataUrl),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  selectWallpaperImage: () => ipcRenderer.invoke('select-wallpaper-image'),
  playInExternalPlayer: (playerPath, videoPath) => ipcRenderer.invoke('play-in-external-player', playerPath, videoPath),
  probeMedia: (videoPath) => ipcRenderer.invoke('probe-media', videoPath),
  probeMediaDuration: (videoPath) => ipcRenderer.invoke('probe-media-duration', videoPath),
  probeTracks: (videoPath) => ipcRenderer.invoke('probe-tracks', videoPath),
  findSubtitleFiles: (videoPath) => ipcRenderer.invoke('find-subtitle-files', videoPath),
  selectSubtitleFile: () => ipcRenderer.invoke('select-subtitle-file'),
  saveTextFile: (payload) => ipcRenderer.invoke('save-text-file', payload),
  setDiscordRpcEnabled: (enabled) => ipcRenderer.invoke('discord-rpc-set-enabled', enabled),
  setDiscordRpcClientId: (id) => ipcRenderer.invoke('discord-rpc-set-client-id', id),
  setDiscordRpcActivityStyle: (style) => ipcRenderer.invoke('discord-rpc-set-activity-style', style),
  searchOnline: (query) => ipcRenderer.invoke('online-search', query),

  // Window controls (the window is frameless and transparent)
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window-toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  windowState: () => ipcRenderer.invoke('window-state'),
  onWindowMaximized: (callback) => subscribe('window-maximized', callback),
  windowDragStart: () => ipcRenderer.invoke('window-drag-start'),
  windowDragEnd: () => ipcRenderer.invoke('window-drag-end'),

  // Library UI
  playerStart: (session) => ipcRenderer.invoke('player-start', session),
  onPlayerExited: (callback) => subscribe('player-exited', callback),
  onPlayerRequestNext: (callback) => subscribe('player-request-next', callback),
  onPlayerRequestPrev: (callback) => subscribe('player-request-prev', callback),

  // Player root (same window)
  playerGetSession: () => ipcRenderer.invoke('player-get-session'),
  onPlayerSession: (callback) => subscribe('player-session', callback),
  playerOpen: (filePath, options) => ipcRenderer.invoke('player-open', filePath, options),
  playerCommand: (action, value) => ipcRenderer.invoke('player-command', action, value),
  playerToggleFullscreen: () => ipcRenderer.invoke('player-toggle-fullscreen'),
  playerSetFullscreen: (fullscreen) => ipcRenderer.invoke('player-set-fullscreen', fullscreen),
  playerRequestNext: (targetPath) => ipcRenderer.invoke('player-request-next', targetPath),
  playerRequestPrev: (targetPath) => ipcRenderer.invoke('player-request-prev', targetPath),
  playerExit: (payload) => ipcRenderer.invoke('player-exit', payload),
  onPlayerState: (callback) => subscribe('player-state', callback),
  onPlayerFullscreen: (callback) => subscribe('player-fullscreen', callback),
  onPlayerRequestExit: (callback) => subscribe('player-request-exit', callback),
});
