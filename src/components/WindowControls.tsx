import { useEffect, useRef, useState } from 'react';

/** Height of the caption strip; matches the old native titleBarOverlay. */
export const WINDOW_CONTROLS_HEIGHT = 32;

const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;

/**
 * Title-bar strip that moves the window without CSS app-region drag, so it
 * still gets normal mouse events (hover keeps the player controls up),
 * double-click toggles maximize, and dragging a maximized window restores it.
 */
export function WindowDragBar({
  className = '',
  style,
  onDraggingChange,
  children,
}: {
  className?: string;
  style?: React.CSSProperties;
  onDraggingChange?: (dragging: boolean) => void;
  children?: React.ReactNode;
}) {
  const api = window.electronAPI;
  const dragging = useRef(false);

  const end = () => {
    if (!dragging.current) return;
    dragging.current = false;
    onDraggingChange?.(false);
    api?.windowDragEnd?.();
  };

  useEffect(() => () => end(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className={className}
      style={{ ...noDrag, ...style }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !api?.windowDragStart) return;
        // Let the caption buttons handle their own clicks.
        if ((e.target as HTMLElement).closest('button')) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        onDraggingChange?.(true);
        api.windowDragStart();
      }}
      onPointerUp={end}
      onLostPointerCapture={end}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('button')) return;
        api?.windowToggleMaximize?.();
      }}
    >
      {children}
    </div>
  );
}

/**
 * Minimize / maximize / close buttons. The main window is frameless and
 * transparent (so mpv can draw into it), which rules out the native
 * titleBarOverlay, so the renderer draws them.
 */
export function WindowControls({ className = '' }: { className?: string }) {
  const api = window.electronAPI;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!api?.windowState) return;
    api.windowState().then((s) => setMaximized(s.maximized)).catch(() => {});
    return api.onWindowMaximized(setMaximized);
  }, [api]);

  if (!api?.windowMinimize) return null;

  const btn =
    'w-[46px] h-full flex items-center justify-center text-white/90 transition-colors duration-100';

  return (
    <div
      className={`flex items-stretch select-none ${className}`}
      style={{ ...noDrag, height: WINDOW_CONTROLS_HEIGHT }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button aria-label="Minimize" className={`${btn} hover:bg-white/10`} onClick={() => api.windowMinimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        aria-label={maximized ? 'Restore' : 'Maximize'}
        className={`${btn} hover:bg-white/10`}
        onClick={() => api.windowToggleMaximize().then(setMaximized)}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1">
            <path d="M2.5 0.5h7v7" />
            <rect x="0.5" y="2.5" width="7" height="7" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1">
            <rect x="0.5" y="0.5" width="9" height="9" />
          </svg>
        )}
      </button>
      <button aria-label="Close" className={`${btn} hover:bg-[#c42b1c] hover:text-white`} onClick={() => api.windowClose()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
