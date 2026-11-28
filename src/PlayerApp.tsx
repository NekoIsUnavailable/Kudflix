import { useEffect, useState } from 'react';
import { VideoPlayer } from './components/VideoPlayer';
import { WindowControls } from './components/WindowControls';
import { loadSettings } from './utils/settings';

/**
 * Second React root in the main window, outside StrictMode (double-mounting
 * would spawn mpv twice). It owns the caption buttons and, while a session is
 * active, the player controls drawn over mpv's video.
 *
 * While playing, `html.playing` hides the library root and makes the page
 * background transparent so mpv's child window shows through.
 */
export default function PlayerApp() {
  const [session, setSession] = useState<PlayerSession | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [uiScale, setUiScale] = useState(() => loadSettings().uiScale);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.playerGetSession) return;
    api.playerGetSession().then((s) => { if (s) setSession(s); });
    api.windowState?.().then((s) => setIsFullscreen(s.fullscreen)).catch(() => {});
    const offSession = api.onPlayerSession(setSession);
    const offExited = api.onPlayerExited(() => setSession(null));
    const offFullscreen = api.onPlayerFullscreen(setIsFullscreen);
    return () => {
      offSession();
      offExited();
      offFullscreen();
    };
  }, []);

  useEffect(() => {
    const playing = Boolean(session);
    document.documentElement.classList.toggle('playing', playing);
    // Keep keystrokes away from whatever library control had focus (e.g. the
    // search box), so they reach the player's keyboard shortcuts.
    if (playing && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, [session]);

  // Window title (taskbar, Alt+Tab) shows what's playing.
  useEffect(() => {
    if (!session) return;
    const previous = document.title;
    const app = session.appName?.trim() || previous;
    document.title = session.title ? `${session.title} - ${app}` : app;
    return () => { document.title = previous; };
  }, [session]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'netflix_settings' || e.key === null) {
        setUiScale(loadSettings().uiScale);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  if (!session) {
    return isFullscreen ? null : <WindowControls className="fixed top-0 right-0 z-[2147483647]" />;
  }
  return (
    <div className="fixed inset-0 z-[2147483646]">
      <div style={{ zoom: uiScale }}>
        <VideoPlayer key={session.path} session={session} />
      </div>
    </div>
  );
}
