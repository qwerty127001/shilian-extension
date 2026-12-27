import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackgroundEvent, PortClientMessage } from '../shared/types';

export type ToastTone = 'success' | 'error' | 'info';
export type Notify = (message: string, tone?: ToastTone) => void;

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

export function useToasts(): {
  toasts: ToastItem[];
  notify: Notify;
  dismissToast: (id: number) => void;
} {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer != null) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((previous) => previous.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback<Notify>(
    (message, tone = 'info') => {
      const id = nextIdRef.current++;
      const item: ToastItem = { id, message, tone };
      setToasts((previous) => [...previous.slice(-2), item]);
      const timer = window.setTimeout(
        () => {
          timersRef.current.delete(id);
          setToasts((previous) => previous.filter((entry) => entry.id !== id));
        },
        tone === 'error' ? 5200 : 3200,
      );
      timersRef.current.set(id, timer);
    },
    [],
  );

  useEffect(
    () => () => {
      for (const timer of timersRef.current.values()) window.clearTimeout(timer);
      timersRef.current.clear();
    },
    [],
  );

  return { toasts, notify, dismissToast };
}

/** A ticking clock that only runs when a caller needs a live countdown. */
export function useNow(intervalMs = 1000, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      setNow(Date.now());
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

/** Tracks whether the extension UI should use the compact top navigation. */
export function useCompactLayout(): boolean {
  const getMatches = useCallback((): boolean => {
    if (typeof window === 'undefined') return false;
    if (document.body.dataset.page === 'popup') return true;
    return window.matchMedia('(max-width: 900px)').matches;
  }, []);
  const [compact, setCompact] = useState(getMatches);

  useEffect(() => {
    setCompact(getMatches());
    const query = window.matchMedia('(max-width: 900px)');
    const update = (): void => setCompact(getMatches());
    query.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => {
      query.removeEventListener('change', update);
      window.removeEventListener('resize', update);
    };
  }, [getMatches]);

  return compact;
}

export interface WatchOptions {
  onEvent: (event: BackgroundEvent) => void;
  onConnectionChange: (connected: boolean) => void;
}

/**
 * Keep a port open to the service worker, WATCH the current target and reconnect
 * with backoff. Callbacks are read through refs so re-renders never reconnect.
 */
export function useBackgroundWatch(tabId: number | null, options: WatchOptions): void {
  const onEventRef = useRef(options.onEvent);
  const onConnectionRef = useRef(options.onConnectionChange);
  const tabIdRef = useRef(tabId);
  const portRef = useRef<chrome.runtime.Port | null>(null);
  onEventRef.current = options.onEvent;
  onConnectionRef.current = options.onConnectionChange;
  tabIdRef.current = tabId;

  useEffect(() => {
    let disposed = false;
    let timer: number | null = null;
    let attempt = 0;

    function sendWatch(): void {
      const port = portRef.current;
      if (!port) return;
      const message: PortClientMessage = { type: 'WATCH', tabId: tabIdRef.current };
      try {
        port.postMessage(message);
      } catch {
        // The disconnect handler will reconnect.
      }
    }

    function handleMessage(message: unknown): void {
      if (!message || typeof message !== 'object') return;
      const event = message as BackgroundEvent;
      if (event.type === 'TAB_CHANGED' || event.type === 'TABS_CHANGED' || event.type === 'PARSE_CHANGED') {
        onEventRef.current(event);
      }
    }

    function scheduleReconnect(): void {
      if (disposed || timer != null) return;
      const delay = Math.min(500 * Math.pow(2, Math.min(attempt, 4)), 5000);
      attempt += 1;
      timer = window.setTimeout(() => {
        timer = null;
        connect();
      }, delay);
    }

    function handleDisconnect(port: chrome.runtime.Port): void {
      port.onMessage.removeListener(handleMessage);
      port.onDisconnect.removeListener(handleDisconnect);
      if (portRef.current === port) portRef.current = null;
      if (disposed) return;
      onConnectionRef.current(false);
      scheduleReconnect();
    }

    function connect(): void {
      if (disposed) return;
      const runtime = typeof chrome !== 'undefined' ? chrome.runtime : undefined;
      if (!runtime?.connect) {
        onConnectionRef.current(false);
        return;
      }
      let port: chrome.runtime.Port;
      try {
        port = runtime.connect({ name: 'shilian-ui' });
      } catch {
        onConnectionRef.current(false);
        scheduleReconnect();
        return;
      }
      if (disposed) {
        try {
          port.disconnect();
        } catch {
          // Ignore an already-closed port during unmount.
        }
        return;
      }
      portRef.current = port;
      attempt = 0;
      port.onMessage.addListener(handleMessage);
      port.onDisconnect.addListener(handleDisconnect);
      onConnectionRef.current(true);
      sendWatch();
    }

    connect();

    return () => {
      disposed = true;
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const port = portRef.current;
      portRef.current = null;
      if (port) {
        port.onMessage.removeListener(handleMessage);
        port.onDisconnect.removeListener(handleDisconnect);
        try {
          port.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    };
  }, []);

  // Whenever the selected target changes, retarget the existing watch port.
  useEffect(() => {
    const port = portRef.current;
    if (!port) return;
    const message: PortClientMessage = { type: 'WATCH', tabId };
    try {
      port.postMessage(message);
    } catch {
      // Reconnect logic takes over if the port has gone away.
    }
  }, [tabId]);
}

/** Modal/drawer keyboard behavior: Esc close, focus trap and focus restoration. */
export function useDialog<T extends HTMLElement>(onClose: () => void) {
  const dialogRef = useRef<T | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = dialogRef.current;
    const selector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');

    const getFocusable = (): HTMLElement[] => {
      if (!node) return [];
      return Array.from(node.querySelectorAll<HTMLElement>(selector)).filter(
        (element) =>
          !element.hasAttribute('disabled') &&
          element.getAttribute('aria-hidden') !== 'true' &&
          (element.offsetWidth > 0 || element.offsetHeight > 0),
      );
    };

    const frame = window.requestAnimationFrame(() => {
      if (!node) return;
      if (node.contains(document.activeElement)) return;
      const preferred = node.querySelector<HTMLElement>('[data-autofocus]');
      (preferred ?? getFocusable()[0] ?? node).focus({ preventScroll: true });
    });

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !node.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous && document.contains(previous)) {
        try {
          previous.focus({ preventScroll: true });
        } catch {
          // The original trigger may have disappeared after a state update.
        }
      }
    };
  }, []);

  return dialogRef;
}
