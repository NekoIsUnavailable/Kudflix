const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { MpvController } = require('./mpvController.cjs');
const { probeMediaAudio, probeMediaDuration, probeTracks, findSubtitleFiles } = require('./mediaUtils.cjs');
const { LibraryWatcher } = require('./libraryWatcher.cjs');
const appIcon = require('./appIcon.cjs');
const { discordRpc } = require('./discordRpc.cjs');
const { searchOnline } = require('./onlineSearch.cjs');

const isDev = !app.isPackaged;

let mainWindow = null;
let playerSession = null;
const mpvController = new MpvController();

let currentIconVariant = 'default';

function applyAppIcon(variant) {
  currentIconVariant = variant;
  if (!mainWindow || mainWindow.isDestroyed()) return false;

  const image = appIcon.loadWindowIcon(variant);
  if (!image) {
    console.error('[icon] failed to load', appIcon.getIconPath(variant));
    return false;
  }

  mainWindow.setIcon(image);
  return true;
}

const libraryWatcher = new LibraryWatcher(
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('library-changed');
    }
  },
  (paths) => {
    if (mainWindow && !mainWindow.isDestroyed() && Array.isArray(paths) && paths.length > 0) {
      mainWindow.webContents.send('library-paths-removed', paths);
    }
  },
);

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/**
 * Playback happens inside mainWindow. The window is transparent, mpv draws into
 * it as a child HWND via --wid, and while playing the renderer hides the library
 * UI so Chromium paints transparent pixels over the video and opaque controls
 * on top of it. (An opaque window would overwrite the mpv child with grey.)
 */
function getVideoHwnd() {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Main window is not open');
  const handle = mainWindow.getNativeWindowHandle();
  return handle.length >= 8 ? handle.readBigInt64LE(0).toString() : String(handle.readInt32LE(0));
}

// Player fullscreen is our own borderless fullscreen: Electron's setFullScreen
// is unreliable for transparent windows on Windows (isFullScreen() goes stale,
// so toggling can't leave it, and bounds aren't restored). Covering the whole
// monitor with the focused frameless window also makes Windows hide the taskbar.
let playerFullscreen = false;
let preFullscreenPlacement = null;

function setPlayerFullscreen(fullscreen) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (fullscreen === playerFullscreen) return playerFullscreen;

  if (fullscreen) {
    const maximized = mainWindow.isMaximized();
    preFullscreenPlacement = { bounds: mainWindow.getNormalBounds(), maximized };
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    if (maximized) mainWindow.unmaximize();
    mainWindow.setBounds(display.bounds);
  } else {
    const placement = preFullscreenPlacement;
    preFullscreenPlacement = null;
    if (placement) {
      mainWindow.setBounds(placement.bounds);
      if (placement.maximized) mainWindow.maximize();
    }
  }

  playerFullscreen = fullscreen;
  mainWindow.focus();
  sendToRenderer('player-fullscreen', fullscreen);
  return fullscreen;
}

mpvController.onStateChange = (state) => {
  sendToRenderer('player-state', state);
  if (playerSession) {
    discordRpc.updatePlayback(playerSession, state);
  }
};

// Allow unmuted autoplay
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let exiting = false;
// Closing the window mid-playback first lets the player exit normally, so the
// final position and the watch-history entry get saved.
let closeAfterPlayerExit = false;
let allowClose = false;

function closeMainWindowNow() {
  allowClose = true;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
}

async function exitPlayer(payload) {
  if (exiting) return;
  exiting = true;
  try {
    playerSession = null;
    discordRpc.clear();
    await mpvController.close();
    if (mainWindow && !mainWindow.isDestroyed()) {
      setPlayerFullscreen(false);
      mainWindow.webContents.send('player-exited', payload ?? null);
    }
  } finally {
    exiting = false;
    // Give the renderer a moment to write progress/history before closing.
    if (closeAfterPlayerExit) setTimeout(closeMainWindowNow, 500);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 810,
    minWidth: 800,
    minHeight: 400,
    // Transparent so mpv's --wid child window shows through during playback.
    // Electron can't toggle this after creation, and transparent windows can't
    // use titleBarOverlay, so the caption buttons are drawn by the renderer.
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false // allow loading local files
    },
    icon: appIcon.loadWindowIcon(currentIconVariant) || appIcon.getIconPath('default'),
  });

  // Windows can reset the taskbar icon while the window is being shown
  mainWindow.once('ready-to-show', () => applyAppIcon(currentIconVariant));

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('maximize', () => sendToRenderer('window-maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('window-maximized', false));

  mainWindow.on('close', (event) => {
    if (playerSession && !allowClose) {
      event.preventDefault();
      if (closeAfterPlayerExit) return;
      closeAfterPlayerExit = true;
      sendToRenderer('player-request-exit');
      // Don't let a stuck renderer keep the window open.
      setTimeout(closeMainWindowNow, 3000);
      return;
    }
    stopWindowDrag();
    mpvController.close();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    libraryWatcher.stop();
  });
}

app.on('before-quit', () => {
  mpvController.close();
  libraryWatcher.stop();
});

app.whenReady().then(() => {
  currentIconVariant = appIcon.loadVariant(app);

  // Register custom protocol to load local video files
  protocol.registerFileProtocol('local', (request, callback) => {
    const url = request.url.replace('local://', '');
    try {
      return callback(decodeURIComponent(url));
    } catch (error) {
      console.error('Failed to register protocol', error);
    }
  });

  discordRpc.init();
  createWindow();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});

const { dialog, shell } = require('electron');

ipcMain.handle('save-text-file', async (event, payload = {}) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(parent ?? undefined, {
    defaultPath: payload.defaultPath || 'export.json',
    filters: Array.isArray(payload.filters) && payload.filters.length
      ? payload.filters
      : [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(result.filePath, String(payload.content ?? ''), 'utf8');
    return { ok: true, path: result.filePath };
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not save file' };
  }
});

// IPC Handler to select folder natively
ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// IPC Handler to select multiple folders
ipcMain.handle('select-folders', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'multiSelections']
  });
  if (result.canceled) return [];
  return result.filePaths;
});

function pickProfileImagePath() {
  return dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] }],
  });
}

function ensureAvatarsDir() {
  const avatarsDir = path.join(app.getPath('userData'), 'avatars');
  if (!fs.existsSync(avatarsDir)) {
    fs.mkdirSync(avatarsDir, { recursive: true });
  }
  return avatarsDir;
}

ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('pick-profile-image', async () => {
  const result = await pickProfileImagePath();
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('save-profile-image', async (_event, dataUrl) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  const match = dataUrl.match(/^data:image\/\w+;base64,(.+)$/);
  if (!match) return null;

  const avatarsDir = ensureAvatarsDir();
  const destPath = path.join(avatarsDir, `${Date.now()}.jpg`);
  fs.writeFileSync(destPath, Buffer.from(match[1], 'base64'));
  return `file:///${destPath.replace(/\\/g, '/')}`;
});

// IPC Handler to pick and cache a profile image in userData (legacy, no crop)
ipcMain.handle('cache-profile-image', async () => {
  const result = await pickProfileImagePath();
  if (result.canceled) return null;

  const sourcePath = result.filePaths[0];
  const avatarsDir = ensureAvatarsDir();
  const ext = path.extname(sourcePath).toLowerCase() || '.jpg';
  const destPath = path.join(avatarsDir, `${Date.now()}${ext}`);
  fs.copyFileSync(sourcePath, destPath);

  return `file:///${destPath.replace(/\\/g, '/')}`;
});

ipcMain.handle('select-wallpaper-image', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] }],
  });
  if (result.canceled) return null;

  const sourcePath = result.filePaths[0];
  const wallpapersDir = path.join(app.getPath('userData'), 'wallpapers');
  if (!fs.existsSync(wallpapersDir)) {
    fs.mkdirSync(wallpapersDir, { recursive: true });
  }

  const ext = path.extname(sourcePath).toLowerCase() || '.jpg';
  const destPath = path.join(wallpapersDir, `${Date.now()}${ext}`);
  fs.copyFileSync(sourcePath, destPath);

  return destPath;
});

ipcMain.handle('set-app-icon', async (_event, variant) => {
  const resolved = appIcon.normalizeVariant(variant);
  const windowIconOk = applyAppIcon(resolved);
  appIcon.saveVariant(app, resolved);

  const shortcutsUpdated = await appIcon.queueShortcutUpdate(app, resolved);

  return { ok: windowIconOk, shortcutsUpdated };
});

ipcMain.handle('get-app-icon-path', async (_event, variant) => {
  const iconPath = appIcon.getIconPath(appIcon.normalizeVariant(variant));
  if (!fs.existsSync(iconPath)) return null;
  return `file:///${iconPath.replace(/\\/g, '/')}`;
});

ipcMain.handle('update-library-watch', async (_event, folders) => {
  libraryWatcher.updateFolders(Array.isArray(folders) ? folders : []);
  return { ok: true };
});

ipcMain.handle('path-exists', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return fs.existsSync(path.resolve(filePath));
  } catch {
    return false;
  }
});

ipcMain.handle('show-in-explorer', async (_event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return { ok: false };
  try {
    const resolved = path.resolve(filePath);
    if (fs.existsSync(resolved)) {
      if (fs.statSync(resolved).isDirectory()) {
        await shell.openPath(resolved);
      } else {
        shell.showItemInFolder(resolved);
      }
      return { ok: true };
    }
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent)) {
      await shell.openPath(parent);
      return { ok: true };
    }
    return { ok: false };
  } catch (err) {
    console.error('show-in-explorer failed:', err);
    return { ok: false };
  }
});

async function walkDirAsync(dir, filelist = []) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const filepath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkDirAsync(filepath, filelist);
    } else {
      filelist.push(filepath);
    }
  }
  return filelist;
}

function isSeasonFolderName(segment) {
  if (!segment) return false;
  const s = segment.trim();
  const extras =
    /^(featurettes?|bonus(es)?|bonus\s*discs?|special(\s*features?)?|deleted\s*scenes?|behind\s*the\s*scenes|interviews?|trailers?|teasers?|shorts?|clips?|osts?|soundtracks?|galleries?|others?|misc(ellaneous)?|samples?|promos?|home\s*releases?)$/i.test(s);
  const endsWithSeason =
    !/s\d{1,2}\s*[-–—]\s*s\d{1,2}/i.test(s) &&
    /(?:^|[\s._-])(?:s\d{1,2}|season\s*\d{1,2})$/i.test(s);
  return (
    extras ||
    endsWithSeason ||
    /^(season\s*\d+|season\d+|s\d+|specials?|extras?|ovas?|part\s*\d+|cour\s*\d+)$/i.test(s) ||
    /^(season|s|series)\s*\d+/i.test(s)
  );
}

// IPC Handler to scan directory
ipcMain.handle('scan-directory', async (event, dirPath) => {
  try {
    const fullPath = path.resolve(dirPath);
    if (!fs.existsSync(fullPath)) return [];

    const allFiles = await walkDirAsync(fullPath);

    const mediaFiles = allFiles.filter(filepath => {
      const ext = path.extname(filepath).toLowerCase();
      return ['.mp4', '.mkv', '.avi', '.mov', '.webm'].includes(ext);
    });

    return mediaFiles.map(filepath => {
      const file = path.basename(filepath);
      const dir = path.dirname(filepath);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filepath).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      // Clean up pirate group tags like [AnimePahe], remove extension, and replace underscores with spaces
      let cleanName = file.replace(/\[.*?\]/g, '').trim(); // Remove brackets
      cleanName = path.basename(cleanName, path.extname(cleanName)); // Remove extension
      cleanName = cleanName.replace(/[_\.]+/g, ' ').trim(); // Replace underscores/dots with spaces
      // Sometimes it leaves leading hyphens like "- 01 1080p"
      cleanName = cleanName.replace(/^[-\s]+/, '');
      
      // Check for offline metadata/artwork
      const baseNoExt = path.basename(file, path.extname(file));
      const posterPath = path.join(dir, 'poster.jpg');
      const fanartPath = path.join(dir, 'fanart.jpg');
      const nfoPath = path.join(dir, `${baseNoExt}.nfo`);
      const movieNfoPath = path.join(dir, 'movie.nfo');
      
      const localPoster = fs.existsSync(posterPath) ? `file:///${posterPath.replace(/\\/g, '/')}` : null;
      const localFanart = fs.existsSync(fanartPath) ? `file:///${fanartPath.replace(/\\/g, '/')}` : null;
      
      let localNfoContent = null;
      if (fs.existsSync(nfoPath)) {
        localNfoContent = fs.readFileSync(nfoPath, 'utf8');
      } else if (fs.existsSync(movieNfoPath)) {
        localNfoContent = fs.readFileSync(movieNfoPath, 'utf8');
      }
      
      const scanRootName = path.basename(fullPath);
      const rel = path.relative(fullPath, filepath).replace(/\\/g, '/');
      const firstSegment = rel.includes('/') ? rel.split('/')[0] : '';
      const relativePath = !rel.includes('/') || isSeasonFolderName(firstSegment)
        ? `${scanRootName}/${rel}`
        : rel;

      return {
        name: cleanName || file, // Fallback to raw file if regex wipes it completely
        path: filepath,
        relativePath,
        folderName: dir !== fullPath ? path.basename(dir) : undefined,
        localPoster,
        localFanart,
        localNfoContent,
        mtimeMs,
      };
    });
  } catch (error) {
    console.error("Error scanning directory:", error);
    return [];
  }
});

ipcMain.handle('select-file', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Executables', extensions: ['exe'] }]
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('play-in-external-player', async (event, playerPath, videoPath) => {
  const { execFile } = require('child_process');
  
  // Custom arguments for VLC and PotPlayer to make them borderless/fullscreen
  let args = [videoPath];
  const playerLower = playerPath.toLowerCase();
  
  if (playerLower.includes('vlc.exe')) {
    args.push('--fullscreen', '--no-video-title-show', '--play-and-exit');
  } else if (playerLower.includes('potplayer')) {
    args.push('/fullscreen', '/close');
  }

  return new Promise((resolve, reject) => {
    execFile(playerPath, args, (error) => {
      if (error) {
        console.error('Failed to launch external player:', error);
        reject(error);
      } else {
        resolve();
      }
    });
  });
});

// Probe audio codec via ffprobe
ipcMain.handle('probe-media', async (event, videoPath) => {
  return probeMediaAudio(videoPath);
});

ipcMain.handle('probe-media-duration', async (event, videoPath) => {
  return probeMediaDuration(videoPath);
});

// Probe all audio and subtitle tracks
ipcMain.handle('probe-tracks', async (event, videoPath) => {
  return probeTracks(videoPath);
});

// Find external subtitle files matching a video
ipcMain.handle('find-subtitle-files', async (event, videoPath) => {
  return findSubtitleFiles(videoPath);
});

// Native subtitle file picker
ipcMain.handle('select-subtitle-file', async (event) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(parent, {
    properties: ['openFile'],
    filters: [{
      name: 'Subtitles',
      extensions: ['srt', 'vtt', 'ass', 'ssa', 'sub'],
    }],
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

// ---- Window controls (frameless transparent window) ----
ipcMain.handle('window-minimize', () => { mainWindow?.minimize(); });
ipcMain.handle('window-toggle-maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('window-close', () => { mainWindow?.close(); });

// Custom title-bar drag for the player strip. CSS app-region drag swallows mouse
// events (so the auto-hiding controls think the pointer went idle), ignores
// double-click on transparent windows, and moves a "maximized" transparent
// window without restoring it. Here the main process follows the cursor instead.
const DRAG_THRESHOLD = 4;
let windowDrag = null;

function stopWindowDrag() {
  if (!windowDrag) return;
  clearInterval(windowDrag.timer);
  windowDrag = null;
}

function stepWindowDrag() {
  if (!windowDrag || !mainWindow || mainWindow.isDestroyed()) return stopWindowDrag();
  if (Date.now() - windowDrag.startedAt > 60000) return stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const drag = windowDrag;
  if (!drag.moved) {
    if (Math.abs(cursor.x - drag.startCursor.x) < DRAG_THRESHOLD &&
        Math.abs(cursor.y - drag.startCursor.y) < DRAG_THRESHOLD) return;
    drag.moved = true;
    if (mainWindow.isMaximized()) {
      // Like Windows: restore to the normal size, keeping the cursor at the same
      // relative spot along the bar.
      const max = mainWindow.getBounds();
      const fraction = (drag.startCursor.x - max.x) / Math.max(1, max.width);
      mainWindow.unmaximize();
      const normal = mainWindow.getBounds();
      drag.offset = {
        x: Math.round(normal.width * fraction),
        y: Math.min(drag.startCursor.y - max.y, normal.height - 1),
      };
    }
  }
  mainWindow.setPosition(cursor.x - drag.offset.x, cursor.y - drag.offset.y);
}

ipcMain.handle('window-drag-start', () => {
  if (!mainWindow || mainWindow.isDestroyed() || playerFullscreen) return;
  stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  windowDrag = {
    startCursor: cursor,
    offset: { x: cursor.x - bounds.x, y: cursor.y - bounds.y },
    moved: false,
    timer: setInterval(stepWindowDrag, 1000 / 120),
    // Failsafe (see stepWindowDrag) in case the release is never reported.
    startedAt: Date.now(),
  };
});

ipcMain.handle('window-drag-end', () => {
  const drag = windowDrag;
  if (drag) stepWindowDrag();
  stopWindowDrag();
  if (!drag?.moved || !mainWindow || mainWindow.isDestroyed()) return;
  // Dropping at the top edge of a screen maximizes, like Aero Snap.
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  if (cursor.y <= display.bounds.y + 1) mainWindow.maximize();
});
ipcMain.handle('window-state', () => ({
  maximized: Boolean(mainWindow?.isMaximized()),
  fullscreen: playerFullscreen,
}));

// ---- Player ----
// Library UI: player-start / onPlayerExited / onPlayerRequestNext
// Player root (same window): player-get-session / player-open / player-command / player-exit / ...

ipcMain.handle('player-start', async (event, session) => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  playerSession = session;
  discordRpc.updatePlayback(session, mpvController.getState());
  sendToRenderer('player-session', session);
  return { ok: true };
});

ipcMain.handle('player-get-session', async () => playerSession);

ipcMain.handle('player-open', async (event, filePath, options) => {
  try {
    await mpvController.open(getVideoHwnd(), filePath, options || {});
    return { ok: true, state: mpvController.getState() };
  } catch (err) {
    console.error('[player-open]', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('player-command', async (event, action, value) => {
  try {
    await mpvController.run(action, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('player-toggle-fullscreen', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return setPlayerFullscreen(!playerFullscreen);
});

ipcMain.handle('player-set-fullscreen', async (event, fullscreen) => {
  return setPlayerFullscreen(Boolean(fullscreen));
});

ipcMain.handle('player-request-next', async (event, targetPath) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player-request-next', targetPath || playerSession?.path || null);
  }
  return { ok: true };
});

ipcMain.handle('player-request-prev', async (event, targetPath) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player-request-prev', targetPath || playerSession?.path || null);
  }
  return { ok: true };
});

ipcMain.handle('player-exit', async (event, payload) => {
  await exitPlayer(payload);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-enabled', (event, enabled) => {
  discordRpc.setEnabled(enabled);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-client-id', (event, clientId) => {
  discordRpc.setClientId(clientId);
  return { ok: true };
});

ipcMain.handle('discord-rpc-set-activity-style', (event, style) => {
  discordRpc.setActivityStyle(style);
  return { ok: true };
});

ipcMain.handle('online-search', async (_event, query) => {
  return searchOnline(query);
});
