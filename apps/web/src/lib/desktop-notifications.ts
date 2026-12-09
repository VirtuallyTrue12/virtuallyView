const KEY = 'vv-desktop-notifications';

declare global {
  interface Window {
    /** The desktop app's bridge: its commands, and native notifications (shown only while its window is in the background). */
    VVDesktop?: { version: string; invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>; notify?(title: string, body: string, link: string): Promise<boolean> };
  }
}

export const desktopNotificationsEnabled = (): boolean => {
  try {
    // The desktop app shows them unless they were turned off; a browser needs permission first.
    if (window.VVDesktop) return localStorage.getItem(KEY) !== '0';
    return localStorage.getItem(KEY) === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  } catch { return false; }
};

/** Turn desktop pop-ups on or off for this device; asks the browser for permission when enabling. */
export async function setDesktopNotifications(on: boolean): Promise<boolean> {
  try {
    if (on && !window.VVDesktop) {
      if (typeof Notification === 'undefined') return false;
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') { localStorage.setItem(KEY, '0'); return false; }
    }
    localStorage.setItem(KEY, on ? '1' : '0');
    return on;
  } catch { /* storage or permission unavailable */ }
  return false;
}

export function showDesktopNotification(title: string, body: string, link: string): void {
  if (!desktopNotificationsEnabled()) return;
  if (window.VVDesktop?.notify) { window.VVDesktop.notify(title, body, link).catch(() => {}); return; }
  try {
    const n = new Notification(title, { body, icon: '/favicon.svg', tag: `vv-${title}` });
    n.onclick = () => { window.focus(); if (link) window.location.assign(link); };
  } catch { /* the browser blocked it */ }
}
