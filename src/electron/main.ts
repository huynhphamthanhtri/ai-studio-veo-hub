import electron from 'electron';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SERVER_BASE_URL,
  SERVER_HOST,
  SERVER_PORT,
  loadSettings
} from '../core/config.js';
import { startHubServer, type HubServerInstance } from '../server/app.js';

const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, nativeImage } = electron;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PRELOAD_PATH = path.resolve(__dirname, '../../electron/preload.cjs');

// Minimal 16x16 cyan studio icon (no external .ico dependency)
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWUlEQVR4nGNgGHbgPxL+TwyG00mR/8P4iAkwNDSwMDw2NjZiZGBgYGBhYGBgYWFhYWBhYGBhYWFiYGBgYGFhYWBgYGZhYWBkYGBgYmFhYGBgYGFhYGBkAIHMB+j8x+f2AAAAAElFTkSuQmCC';

let mainWindow: electron.BrowserWindow | null = null;
let tray: electron.Tray | null = null;
let hubInstance: HubServerInstance | null = null;
let isQuitting = false;

async function isExternalHubRunning(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1000);
    const res = await fetch(`${SERVER_BASE_URL}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureHubStarted(): Promise<string> {
  if (await isExternalHubRunning()) {
    return SERVER_BASE_URL;
  }
  if (!hubInstance) {
    hubInstance = await startHubServer({ port: SERVER_PORT, host: SERVER_HOST });
  }
  return hubInstance.baseUrl;
}

function createMainWindow(targetUrl: string): electron.BrowserWindow {
  const win = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    title: 'AI Studio Veo Hub — Desktop Studio',
    backgroundColor: '#0e1014',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.loadURL(targetUrl).catch((err) => {
    console.error('[Electron] Failed to load Hub UI:', err);
  });

  win.on('close', (event) => {
    const settings = loadSettings();
    if (!isQuitting && settings.minimizeToTray && tray) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function setupTray(targetUrl: string): void {
  if (tray) return;
  try {
    const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
    tray = new Tray(icon);
    tray.setToolTip('AI Studio Veo Hub (MCP & Extension Ready)');
    const menu = Menu.buildFromTemplate([
      {
        label: 'Mở AI Studio Veo Hub',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            mainWindow = createMainWindow(targetUrl);
          }
        }
      },
      {
        label: 'Mở thư mục Output MP4',
        click: () => {
          const outDir = loadSettings().outputDir;
          shell.openPath(outDir).catch(() => {});
        }
      },
      { type: 'separator' },
      {
        label: 'Thoát hoàn toàn',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
    tray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      } else {
        mainWindow = createMainWindow(targetUrl);
      }
    });
  } catch {
    // Tray optional on unsupported environments
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('desktop:show-in-folder', (_ev, filePath: string) => {
    if (!filePath || !existsSync(filePath)) return false;
    shell.showItemInFolder(path.resolve(filePath));
    return true;
  });

  ipcMain.handle('desktop:open-folder', async (_ev, folderPath?: string) => {
    const target = folderPath ? path.resolve(folderPath) : loadSettings().outputDir;
    await shell.openPath(target);
    return true;
  });

  ipcMain.handle('desktop:pick-folder', async (_ev, currentDir?: string) => {
    const result = await dialog.showOpenDialog(mainWindow || undefined!, {
      title: 'Chọn thư mục lưu video Output (.mp4)',
      defaultPath: currentDir || loadSettings().outputDir,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('desktop:open-external', async (_ev, url: string) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle('desktop:app-info', () => {
    return {
      isElectron: true,
      version: app.getVersion(),
      platform: process.platform,
      hubUrl: hubInstance?.baseUrl || SERVER_BASE_URL
    };
  });

  ipcMain.handle('desktop:relaunch-app', () => {
    isQuitting = true;
    app.relaunch();
    app.quit();
    return true;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    const hubUrl = await ensureHubStarted();
    setupTray(hubUrl);
    mainWindow = createMainWindow(hubUrl);
  });

  app.on('window-all-closed', () => {
    const settings = loadSettings();
    if (isQuitting || !settings.minimizeToTray) {
      app.quit();
    }
  });

  app.on('before-quit', async (event) => {
    if (hubInstance) {
      event.preventDefault();
      const inst = hubInstance;
      hubInstance = null;
      isQuitting = true;
      await inst.close().catch(() => {});
      app.exit(0);
    }
  });
}
