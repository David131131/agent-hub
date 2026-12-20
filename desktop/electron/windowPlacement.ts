import { screen, type BrowserWindow } from 'electron';
import { type DesktopStore, visibleBounds, type Rect } from './desktopStore.js';

export function onScreen(saved?: Rect) {
  return visibleBounds(
    saved,
    screen.getAllDisplays().map((d) => d.workArea),
    screen.getPrimaryDisplay().workArea,
  );
}

export function trackWindow(win: BrowserWindow, store: DesktopStore) {
  const restore = store.placement;
  let normal = onScreen(restore?.bounds);
  let fullscreen = !!restore?.fullscreen;
  let maximized = !!restore?.maximized;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    clearTimeout(timer);
    if (win.isDestroyed()) return;
    if (!fullscreen && !win.isFullScreen() && !win.isMinimized()) {
      maximized = win.isMaximized();
      if (!maximized) normal = win.getNormalBounds();
    }
    store.remember({ bounds: normal, fullscreen, maximized });
  }
  function changed() {
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  }
  function adjust() {
    if (win.isDestroyed()) return;
    const b = onScreen(normal);
    const output = screen.getDisplayMatching(b).workArea;
    win.setMinimumSize(Math.min(output.width, 980), Math.min(output.height, 640));
    if (!fullscreen && !win.isFullScreen() && !win.isMaximized() && !win.isMinimized()) {
      const next = onScreen(win.getBounds());
      win.setBounds(next);
      normal = next;
    } else normal = b;
    changed();
  }
  win.on('move', changed);
  win.on('resize', changed);
  win.on('maximize', changed);
  win.on('unmaximize', changed);
  win.on('restore', adjust);
  win.on('show', adjust);
  win.on('enter-full-screen', () => {
    fullscreen = true;
    save();
  });
  win.on('leave-full-screen', () => {
    fullscreen = false;
    adjust();
  });
  win.on('close', save);
  screen.on('display-removed', adjust);
  screen.on('display-metrics-changed', adjust);
  win.on('closed', () => {
    clearTimeout(timer);
    screen.off('display-removed', adjust);
    screen.off('display-metrics-changed', adjust);
  });
  if (maximized) win.maximize();
  if (fullscreen) win.setFullScreen(true);
  return save;
}
