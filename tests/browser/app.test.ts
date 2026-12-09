/**
 * Browser tests: a real server (empty data folder, no media services) driven by Chromium.
 * Needs the web app built first (npm run build) and Playwright's Chromium
 * (npx playwright install chromium).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeZip } from '../unit/fixtures/books-zip.js';

const root = process.cwd();
let server: ChildProcess;
let base = '';
let dataDir = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];

const freePort = () => new Promise<number>(res => {
  const s = createServer();
  s.listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => res(port)); });
});

async function waitFor(url: string) {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('server did not start');
}

beforeAll(async () => {
  if (!existsSync(resolve(root, 'apps/web/dist/index.html'))) throw new Error('Run "npm run build" first.');
  dataDir = mkdtempSync(join(tmpdir(), 'vv-browser-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(resolve(root, 'node_modules/.bin/tsx'), ['src/index.ts'], {
    cwd: resolve(root, 'apps/server'),
    env: { ...process.env, PORT: String(port), VV_DATA_DIR: dataDir, VV_NO_RESTART: '1', NODE_ENV: 'production' },
    stdio: 'ignore',
    // Its own process group: tsx runs the server as a child, and killing only tsx would leave that running.
    detached: true
  });
  await waitFor(`${base}/api/health`);
  browser = await chromium.launch();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await noFonts(ctx);
  // The test server has several profiles; "Who's watching?" counts as answered unless a test clears this.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('vv-profile-picked', '1'); } catch { /* sandboxed frames (the video embed) have no storage */ } });
  page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
}, 120_000);

afterAll(async () => {
  await browser?.close();
  if (server?.pid) try { process.kill(-server.pid, 'SIGKILL'); } catch { /* already gone */ }
  rmSync(dataDir, { recursive: true, force: true });
});

// The web fonts come from Google: without them the tests do not depend on the internet (a hanging font request held every page's load).
const noFonts = (c: BrowserContext) => c.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, r => r.abort());

const signIn = async (user: string, pass: string) => {
  await page.goto(base + '/');
  await page.locator('input').first().fill(user);
  await page.locator('input[type=password]').first().fill(pass);
  await page.getByRole('button', { name: /^sign in$/i }).last().click();
  await page.waitForSelector('.user-menu-button');
};

describe('first run and accounts', () => {
  it('creates the administrator on first visit', async () => {
    await page.goto(base + '/');
    await page.getByText(/create administrator|set up your server/i).first().waitFor();
    await page.locator('input').first().fill('owner');
    const pw = page.locator('input[type=password]');
    await pw.nth(0).fill('ownerpass');
    await pw.nth(1).fill('ownerpass');
    await page.getByRole('button', { name: /create administrator/i }).click();
    await page.waitForSelector('.user-menu-button, .onboarding, [class*=onboard]', { timeout: 20_000 });
    await ctx.request.post(`${base}/api/onboarding`, { data: { complete: true } });
    await page.goto(base + '/');
    await page.waitForSelector('.user-menu-button');
    expect(await page.locator('.user-menu-button').getAttribute('title')).toMatch(/owner/);
  });

  it('shows the setup checklist while nothing is connected', async () => {
    await page.goto(base + '/');
    await page.getByText('Finish setting up').waitFor();
    expect(await page.getByText('Places to search').isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Set up for me' }).isVisible()).toBe(true);
  });

  it('the More menu closes on outside click, Escape and on choosing a page', async () => {
    await page.goto(base + '/movies');
    const more = page.getByRole('button', { name: /^More/ });
    const menu = page.getByRole('menu');

    await more.click();
    await menu.waitFor();
    await page.mouse.click(640, 600);
    await menu.waitFor({ state: 'detached' });

    await more.click();
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });

    await more.click();
    await page.getByRole('menuitem', { name: 'Themes' }).click();
    await page.waitForURL(/\/themes$/);
    expect(await menu.count()).toBe(0);
    await page.locator('.nav-more-button.active').waitFor({ timeout: 3000 });
  });

  it('explains a too-short username in plain words', async () => {
    await page.goto(base + '/settings?cat=users');
    await page.getByText('Add an account').waitFor();
    await page.getByPlaceholder('Username').fill('ab');
    await page.getByPlaceholder('At least 4 characters').last().fill('abcd');
    await page.getByRole('button', { name: /create account/i }).click();
    await page.getByText(/username must be at least 3 characters/i).waitFor();
  });

  it('changes the password, signs out and signs back in with the new one', async () => {
    await page.goto(base + '/account');
    await page.getByLabel('Current password').fill('ownerpass');
    await page.getByLabel('New password').fill('newerpass');
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText(/password changed/i).waitFor();
    await page.locator('.user-menu-button').click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await page.waitForSelector('input[type=password]');
    expect((await ctx.request.get(`${base}/api/movies`)).status()).toBe(401);
    await signIn('owner', 'newerpass');
  });
});

describe('appearance', () => {
  it('applies a theme instantly and keeps it after a reload', async () => {
    await page.goto(base + '/themes');
    await page.locator('.theme-tile', { has: page.getByRole('heading', { name: 'Synthwave', exact: true }) }).getByRole('button', { name: /^Use/ }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'cyberpunk');
    await page.reload();
    await page.waitForSelector('.theme-tile');
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('cyberpunk');
    await page.locator('.theme-tile').filter({ has: page.getByRole('heading', { name: 'Default', exact: true }) }).getByRole('button', { name: /^Use/ }).click();
  });

  it('saves a created theme and removes it again', async () => {
    await page.goto(base + '/themes/create');
    await page.getByLabel(/^Name/).fill('browser-test');
    await page.getByRole('button', { name: 'Save theme' }).click();
    await page.waitForURL('**/themes');
    await page.locator('.theme-tile', { hasText: 'browser-test' }).waitFor();
    await page.locator('.theme-tile', { hasText: 'browser-test' }).getByRole('button', { name: 'Remove' }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll('.theme-tile')].some(t => t.textContent?.includes('browser-test')));
  });
});

describe('Apple TV style theme', () => {
  it('lays the app out with a sidebar on wide screens, and a top bar again on narrow ones', async () => {
    await page.goto(base + '/');
    await page.evaluate(() => localStorage.setItem('vv-appearance', JSON.stringify({ mode: 'dark', dark: 'apple-tv-style', light: 'light' })));
    await page.setViewportSize({ width: 1366, height: 860 });
    await page.reload();
    await page.waitForSelector('.sidebar');
    expect(await page.locator('nav.nav').count()).toBe(0);
    await page.locator('.sidebar .side-link', { hasText: 'Movies' }).click();
    await page.waitForURL(/\/movies$/);
    await page.locator('.sidebar .side-link.active', { hasText: 'Movies' }).waitFor();
    expect(await page.locator('.sidebar .side-link.active').count()).toBe(1);
    // The page moves over for the sidebar instead of sliding under it.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.setViewportSize({ width: 800, height: 860 });
    await page.waitForSelector('nav.nav');
    expect(await page.locator('.sidebar').count()).toBe(0);
    await page.evaluate(() => localStorage.removeItem('vv-appearance'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
  });
});

describe('notifications and backup', () => {
  it('rings the bell when someone signs up and clears it when read', async () => {
    await ctx.request.post(`${base}/api/server-settings`, { data: { allowSignup: true } });
    const other = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'guest1', password: 'guestpass' }) });
    expect(other.status).toBe(200);
    await ctx.request.post(`${base}/api/server-settings`, { data: { allowSignup: false } });
    await page.goto(base + '/');
    await page.waitForSelector('.nb-count', { timeout: 30_000 });
    await page.locator('.nb-button').click();
    await page.getByText('guest1 created an account').waitFor();
    // A notice is a link: it opens the page it is about.
    expect(await page.locator('.nb-section-title', { hasText: 'New' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Mark all read' }).click();
    await page.waitForSelector('.nb-count', { state: 'detached' });
    await page.getByText('guest1 created an account').click();
    await page.waitForURL(/\/settings\?cat=users/);
  });

  it('starts a missing-content search for every service from Settings > Library', async () => {
    await page.goto(base + '/settings?cat=library');
    await page.getByRole('button', { name: 'Search everything missing now' }).click();
    await page.getByText(/Radarr, Sonarr and Lidarr are each searching everything they still have missing/).waitFor();
    expect(errors).toEqual([]);
  });

  it('creates a backup you can download', async () => {
    await page.goto(base + '/settings?cat=backup');
    await page.getByRole('button', { name: 'Back up now' }).click();
    await page.getByRole('link', { name: 'Download' }).first().waitFor();
    const href = await page.getByRole('link', { name: 'Download' }).first().getAttribute('href');
    const res = await ctx.request.get(base + href!);
    expect(res.status()).toBe(200);
    expect((await res.body()).length).toBeGreaterThan(200);
  });

  it('in the desktop app, new bell items become native notifications (not on first load, never twice) and the account menu can switch server', async () => {
    await page.locator('.user-menu-button').click();
    expect(await page.getByRole('menuitem', { name: 'Switch server' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    const app = await ctx.newPage();
    await app.addInitScript(() => {
      const w = window as unknown as { VVDesktop: unknown; __calls: unknown[][] };
      w.__calls = [];
      w.VVDesktop = {
        version: 'test',
        invoke: (cmd: string, args?: unknown) => { w.__calls.push([cmd, args]); return Promise.resolve(null); },
        notify: (title: string, body: string, link: string) => { w.__calls.push(['notify', title, body, link]); return Promise.resolve(true); }
      };
    });
    const firstLoad = app.waitForResponse(r => r.url().endsWith('/api/notifications'));
    await app.goto(base + '/');
    await firstLoad;
    await app.waitForTimeout(500);
    const calls = () => app.evaluate(() => (window as unknown as { __calls: unknown[][] }).__calls);
    // Unread items already there (earlier backups) are not announced.
    expect(await calls()).toEqual([]);
    await ctx.request.post(`${base}/api/backup`);
    await app.evaluate(() => window.dispatchEvent(new Event('vv-refresh')));
    await app.waitForFunction(() => (window as unknown as { __calls: unknown[][] }).__calls.length === 1);
    expect((await calls())[0]).toEqual(['notify', 'Backup created', expect.stringMatching(/^virtuallyview-.*\.tar\.gz$/), '/settings?cat=backup']);
    await app.evaluate(() => window.dispatchEvent(new Event('vv-refresh')));
    await app.waitForTimeout(1500);
    expect((await calls()).length).toBe(1);
    await app.locator('.user-menu-button').click();
    await app.getByRole('menuitem', { name: 'Switch server' }).click();
    expect((await calls())[1]?.[0]).toBe('disconnect');
    await app.close();
  });
});

describe('video conversion hardware', () => {
  it('tells the administrator which chip converts video and where HDR is tone mapped', async () => {
    await page.route('**/api/system/video', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ converter: 'Intel graphics (VA-API)', tonemap: 'gpu' }) }));
    await page.goto(base + '/settings?cat=server');
    await page.getByTestId('video-hardware').getByText('Video conversion: Intel graphics (VA-API). HDR tone mapping: on the graphics chip.').waitFor();
    await page.unroute('**/api/system/video');
    expect(errors).toEqual([]);
  });
});

describe('connect other devices', () => {
  it('offers the desktop app next to the TV app', async () => {
    await page.goto(base + '/settings?cat=network');
    // The TV needs the whole address typed in, not only the path.
    expect(await page.getByRole('link', { name: '/download/virtuallyview-tv.apk' }).textContent()).toMatch(/^https?:\/\/.+:\d+\/download\/virtuallyview-tv\.apk$/);
    expect(await page.getByRole('link', { name: 'the latest release' }).getAttribute('href')).toBe('https://github.com/VirtuallyTrue12/virtuallyView/releases/latest');
    expect(errors).toEqual([]);
  });
});

describe('empty library pages', () => {
  it('render without errors and without a wall of nothing', async () => {
    for (const path of ['/movies', '/series', '/music', '/requests', '/downloads', '/search']) {
      await page.goto(base + path);
      await page.waitForSelector('main');
      expect((await page.locator('main').innerText()).length).toBeGreaterThan(20);
    }
    expect(errors).toEqual([]);
  });
});

describe('media folder', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('shows the real host path with a copy button, and explains when there is none to show', async () => {
    await page.route('**/api/library/folders?kind=movies', r => r.fulfill(json({ kind: 'movies', hostPath: '/home/you/Videos/Movies', extraFolders: [] })));
    await page.goto(base + '/movies');
    await page.getByRole('button', { name: 'Media folder' }).click();
    await page.getByRole('dialog', { name: 'Media folder' }).waitFor();
    await page.getByText('/home/you/Videos/Movies').waitFor();
    await page.getByRole('button', { name: 'Copy' }).click();
    await page.getByRole('button', { name: 'Copied' }).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('/home/you/Videos/Movies');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByText('Could not reach the open-folder helper').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    await page.unroute('**/api/library/folders?kind=movies');
    await page.route('**/api/library/folders?kind=movies', r => r.fulfill(json({ kind: 'movies', hostPath: null, extraFolders: [] })));
    await page.getByRole('button', { name: 'Media folder' }).click();
    await page.getByText('Docker-managed storage').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('pull subtitles', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('searches from the player menu, and an expired session during the pull returns to sign-in', async () => {
    await page.route('**/api/movies/radarr-501', r => r.fulfill(json({ id: 'radarr-501', title: 'Test Reel', status: 'available' })));
    await page.route('**/api/stream/radarr-501/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 100 })));
    await page.route('**/api/progress/movie/radarr-501', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-501/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/movies/radarr-501/subtitles/search', r => r.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'Not signed in.' }) }));

    await page.goto(base + '/movies/radarr-501/play');
    await page.waitForSelector('.vp-heading');
    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByText('No subtitle files found for this title').waitFor();
    await page.getByRole('menuitem', { name: 'Pull subtitles' }).click();
    // A 401 here must trip the same global session-expired flow every other mutating call gets,
    // not just show a dead-end error inside the player menu.
    await page.getByText('Your session expired. Please sign in again.').waitFor();
    expect(errors).toEqual([]);

    // The real session cookie was never touched (only this test's mocked route returned 401), so a
    // plain reload picks it back up - leaves a clean, signed-in state for whatever runs next.
    await page.reload();
    await page.waitForSelector('.vp');
  });

  it('a slow pull that is still running when the viewer skips to the next episode cannot land on it', async () => {
    const episode = (id: string, n: number) => ({ id, seriesId: 'sonarr-501', seasonNumber: 1, episodeNumber: n, title: `Ep ${n}`, hasFile: true });
    await page.route('**/api/series/sonarr-501', r => r.fulfill(json({ id: 'sonarr-501', title: 'Test Show', status: 'available' })));
    await page.route('**/api/series/sonarr-501/episodes', r => r.fulfill(json({ episodes: [episode('ep-501a', 1), episode('ep-501b', 2)] })));
    for (const id of ['ep-501a', 'ep-501b']) {
      await page.route(`**/api/stream/episode/${id}/info`, r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 100, container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', reason: null })));
      await page.route(`**/api/progress/episode/${id}`, r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
      await page.route(`**/api/stream/episode/${id}/subtitles`, r => r.fulfill(json({ subtitles: [] })));
    }
    // Episode 1's search never resolves on its own in this test - it only answers once released below,
    // simulating a search still in flight when the viewer has already moved on.
    let releaseEp1: (() => void) | null = null;
    const ep1Held = new Promise<void>(resolve => { releaseEp1 = resolve; });
    await page.route('**/api/series/sonarr-501/episodes/ep-501a/subtitles/search', async r => {
      await ep1Held;
      await r.fulfill(json({ success: false, message: 'STALE EPISODE 1 RESULT' }));
    });

    await page.goto(base + '/series/sonarr-501/watch/ep-501a');
    await page.waitForSelector('.vp-heading');
    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pull subtitles' }).click();
    await page.getByText('Pulling subtitles...').waitFor();

    await page.getByRole('button', { name: 'Next episode' }).click();
    await page.waitForFunction(() => document.querySelector('.vp-heading-sub')?.textContent?.includes('Ep 2'));
    // Now let episode 1's long-overdue answer land, after the viewer is already on episode 2.
    releaseEp1?.();
    await page.waitForTimeout(300);

    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByText('No subtitle files found for this title').waitFor();
    expect(await page.locator('.vp-menu').innerText()).not.toContain('STALE EPISODE 1 RESULT');
    expect(errors).toEqual([]);
  });

  it('the next episode plays in the same player, so full screen stays on, and progress lands on the right episode', async () => {
    const video = readFileSync(resolve(root, 'tests/browser/fixtures/tiny-20s.webm'));
    const episode = (id: string, n: number) => ({ id, seriesId: 'sonarr-502', seasonNumber: 1, episodeNumber: n, title: `Ep ${n}`, hasFile: true });
    const saved: string[] = [];
    await page.route('**/api/series/sonarr-502', r => r.fulfill(json({ id: 'sonarr-502', title: 'Binge Show', status: 'available' })));
    await page.route('**/api/series/sonarr-502/episodes', r => r.fulfill(json({ episodes: [episode('ep-502a', 1), episode('ep-502b', 2)] })));
    for (const id of ['ep-502a', 'ep-502b']) {
      await page.route(`**/api/stream/episode/${id}/info`, async r => { if (id === 'ep-502b') await new Promise(res => setTimeout(res, 600)); await r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 20, container: 'webm', videoCodec: 'vp9', audioCodec: null, reason: null })); });
      await page.route(`**/api/progress/episode/${id}`, r => { if (r.request().method() !== 'GET') { saved.push(id); return r.fulfill(json({ ok: true })); } return r.fulfill(json({ percent: 0, positionSeconds: 0 })); });
      await page.route(`**/api/stream/episode/${id}/subtitles`, r => r.fulfill(json({ subtitles: [] })));
      await page.route(`**/api/stream/episode/${id}/trickplay`, r => r.fulfill(json({ state: 'unavailable' })));
      await page.route(`**/api/stream/episode/${id}`, r => {
        const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
        const start = m ? Number(m[1]) : 0, end = m?.[2] ? Number(m[2]) : video.length - 1;
        return r.fulfill({ status: m ? 206 : 200, contentType: 'video/webm', headers: { 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${video.length}` } : {}) }, body: video.subarray(start, end + 1) });
      });
    }
    await page.goto(base + '/series/sonarr-502/watch/ep-502a');
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    await page.evaluate(() => { (document.querySelector('.vp') as HTMLElement & { mark?: boolean }).mark = true; });
    await page.getByRole('button', { name: 'Fullscreen' }).click();
    await page.waitForFunction(() => document.fullscreenElement?.classList.contains('vp'));
    saved.length = 0;
    await page.getByRole('button', { name: 'Next episode' }).click();
    await page.waitForFunction(() => document.querySelector('.vp-heading-sub')?.textContent?.includes('Ep 2'));
    await page.waitForFunction(() => /ep-502b$/.test(document.querySelector('video')?.getAttribute('src') ?? ''));
    expect(await page.evaluate(() => !!(document.fullscreenElement as (Element & { mark?: boolean }) | null)?.mark)).toBe(true);
    // While episode 2 was loading, episode 1's last moments were never saved as episode 2's place.
    expect(saved.filter(id => id === 'ep-502b').length).toBe(0);
    await page.evaluate(() => document.exitFullscreen());
    expect(errors).toEqual([]);
  });
});

describe('skip intro', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('shows Skip intro inside the detected intro and jumps past its end', async () => {
    const video = readFileSync(resolve(root, 'tests/browser/fixtures/tiny-20s.webm'));
    await page.route('**/api/movies/radarr-530', r => r.fulfill(json({ id: 'radarr-530', title: 'Skip Test', status: 'available' })));
    await page.route('**/api/stream/radarr-530/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 20, container: 'webm', videoCodec: 'vp9', audioCodec: null, reason: null, segments: { intro: { start: 0, end: 12 } } })));
    await page.route('**/api/progress/movie/radarr-530', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-530/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/stream/radarr-530/trickplay', r => r.fulfill(json({ state: 'unavailable' })));
    await page.route('**/api/stream/radarr-530', r => {
      // Answer byte ranges like the real server, so the browser can seek in the clip.
      const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
      const start = m ? Number(m[1]) : 0, end = m?.[2] ? Number(m[2]) : video.length - 1;
      return r.fulfill({ status: m ? 206 : 200, contentType: 'video/webm', headers: { 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${video.length}` } : {}) }, body: video.subarray(start, end + 1) });
    });

    await page.goto(base + '/movies/radarr-530/play');
    const skip = page.getByRole('button', { name: 'Skip intro' });
    await skip.waitFor();
    await skip.click();
    await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) >= 11.9);
    await skip.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });
});

describe('watch together', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // Two browser windows (two contexts), the real party API, a mocked film.
  const mockFilm = async (p: Page) => {
    const video = readFileSync(resolve(root, 'tests/browser/fixtures/tiny-20s.webm'));
    await p.route('**/api/movies/radarr-540', r => r.fulfill(json({ id: 'radarr-540', title: 'Party Film', status: 'available' })));
    await p.route('**/api/stream/radarr-540/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 20, container: 'webm', videoCodec: 'vp9', audioCodec: null, reason: null })));
    await p.route('**/api/progress/movie/radarr-540', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await p.route('**/api/stream/radarr-540/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await p.route('**/api/stream/radarr-540/trickplay', r => r.fulfill(json({ state: 'unavailable' })));
    await p.route('**/api/stream/radarr-540', r => {
      const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
      const start = m ? Number(m[1]) : 0, end = m?.[2] ? Number(m[2]) : video.length - 1;
      return r.fulfill({ status: m ? 206 : 200, contentType: 'video/webm', headers: { 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${video.length}` } : {}) }, body: video.subarray(start, end + 1) });
    });
  };
  const ready = (p: Page) => p.waitForFunction(() => { const v = document.querySelector('video'); return !!v && v.readyState >= 3; });

  it('on a TV the remote starts on the player, with the picture in full, not on a button under it', async () => {
    await mockFilm(page);
    try {
      await page.goto(base + '/');
      await page.evaluate(() => { document.documentElement.classList.add('tv'); (document.activeElement as HTMLElement | null)?.blur(); history.pushState({}, '', '/movies/radarr-540/play'); dispatchEvent(new PopStateEvent('popstate')); });
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-dpad') === 'own', undefined, { timeout: 8000 });
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    } finally {
      await page.evaluate(() => document.documentElement.classList.remove('tv'));
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  it('on a TV the remote pauses with OK, reaches the subtitles menu with the arrows, and Back closes it', async () => {
    await mockFilm(page);
    const label = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    try {
      await page.goto(base + '/');
      await page.evaluate(() => { document.documentElement.classList.add('tv'); (document.activeElement as HTMLElement | null)?.blur(); history.pushState({}, '', '/movies/radarr-540/play'); dispatchEvent(new PopStateEvent('popstate')); });
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-dpad') === 'own', undefined, { timeout: 8000 });
      await ready(page);
      await page.evaluate(() => void document.querySelector('video')!.play());
      await page.waitForFunction(() => !document.querySelector('video')!.paused);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('video')!.paused && document.querySelector('.vp-btn--main')?.getAttribute('aria-label') === 'Play');
      // Down brings the buttons; right walks along them, past the volume slider, to Subtitles.
      await page.keyboard.press('ArrowDown');
      expect(await label()).toBe('Play');
      for (let i = 0; i < 8 && (await label()) !== 'Subtitles'; i++) await page.keyboard.press('ArrowRight');
      expect(await label()).toBe('Subtitles');
      expect(await page.evaluate(() => document.querySelector('video')!.volume)).toBe(1);
      await page.keyboard.press('Enter');
      await page.locator('.vp-menu').waitFor();
      await page.keyboard.press('ArrowUp');
      expect(await page.evaluate(() => !!document.activeElement?.closest('.vp-menu'))).toBe(true);
      await page.keyboard.press('Escape');
      await page.locator('.vp-menu').waitFor({ state: 'detached' });
      expect(await label()).toBe('Subtitles');
      expect(page.url()).toContain('/movies/radarr-540/play');
    } finally {
      await page.evaluate(() => document.documentElement.classList.remove('tv'));
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  it('shares pause and seeking both ways and shows chat to both people', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: await ctx.storageState() });
    await noFonts(ctx2);
    try {
      await ctx2.addInitScript(() => { try { sessionStorage.setItem('vv-profile-picked', '1'); } catch { /* no storage */ } });
      const other = await ctx2.newPage();
      await mockFilm(page);
      await mockFilm(other);

      await page.goto(base + '/movies/radarr-540/play');
      await page.getByRole('button', { name: 'Watch together' }).click();
      await page.waitForURL(/party=[0-9A-F]{6}/);
      const code = /party=([0-9A-F]{6})/.exec(page.url())![1]!;
      await page.getByText('Copy invite link').waitFor();

      await other.goto(base + `/party/${code}`);
      await other.waitForURL(/\/movies\/radarr-540\/play\?party=/);
      await ready(page);
      await ready(other);

      // Host pauses: the other window pauses too.
      await page.evaluate(() => void document.querySelector('video')!.play());
      await other.waitForFunction(() => document.querySelector('video')!.paused === false);
      await page.evaluate(() => document.querySelector('video')!.pause());
      await other.waitForFunction(() => document.querySelector('video')!.paused === true);

      // The member seeks: the host follows. (A person acts a moment after the last change arrives; right after it counts as an echo.)
      await other.waitForTimeout(900);
      await other.locator('.vp-center-btn[aria-label="Back 10 seconds"]').click();
      await page.waitForFunction(() => Math.abs(document.querySelector('video')!.currentTime - 10) < 1.5);

      // Chat reaches both.
      await page.getByRole('button', { name: 'Chat' }).click();
      await other.getByRole('button', { name: 'Chat' }).click();
      await other.getByLabel('Message').fill('hello <b>there</b>');
      await other.getByRole('button', { name: 'Send' }).click();
      await page.getByText('hello <b>there</b>').waitFor();
      await other.getByText('hello <b>there</b>').waitFor();
      expect(await page.locator('.wt-chat-list b').count()).toBe(0);
    } finally {
      await ctx2.close();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});

describe('plays what the browser actually can, not just what the file name predicts', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('retries through the server conversion when a file predicted compatible fails to decode anyway', async () => {
    await page.route('**/api/movies/radarr-502', r => r.fulfill(json({ id: 'radarr-502', title: 'Bad Container', status: 'available' })));
    // Codec names say this should direct-play; the bytes below say otherwise, same as a real file
    // whose container is subtly broken in a way ffprobe's codec check can't see.
    await page.route('**/api/stream/radarr-502/info', r => r.fulfill(json({ playable: true, transcodingAvailable: true, durationSeconds: 100, container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', reason: null })));
    await page.route('**/api/progress/movie/radarr-502', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-502/subtitles', r => r.fulfill(json({ subtitles: [] })));
    let transcodeRequested = false;
    await page.route('**/api/stream/radarr-502', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: 'not actually a video' }));
    await page.route('**/api/stream/radarr-502/transcode**', r => { transcodeRequested = true; return r.fulfill({ status: 200, contentType: 'video/mp4', body: 'still not real video - this test only checks that the retry happened' }); });

    await page.goto(base + '/movies/radarr-502/play');
    await page.waitForSelector('.vp-heading');
    // The element's own src moving to the transcode URL, by itself, with nothing clicked, is the
    // retry this fix adds - both responses above are deliberately undecodable either way.
    await page.waitForFunction(() => document.querySelector('video')?.src.includes('/transcode'), { timeout: 15_000 });
    expect(transcodeRequested).toBe(true);
    expect(errors).toEqual([]);
  });

  it('light mode starts the 720p copy at the resume point, not at the beginning', async () => {
    await page.route('**/api/movies/radarr-504', r => r.fulfill(json({ id: 'radarr-504', title: 'Light Resume', status: 'available' })));
    await page.route('**/api/stream/radarr-504/info**', r => r.fulfill(json({ playable: true, transcodingAvailable: true, durationSeconds: 7000, container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', height: 1080, reason: null })));
    await page.route('**/api/progress/movie/radarr-504', r => r.fulfill(json({ percent: 10, positionSeconds: 600 })));
    await page.route('**/api/stream/radarr-504/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/stream/radarr-504', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: 'not a video' }));
    const converted: string[] = [];
    await page.route('**/api/stream/radarr-504/transcode**', r => { converted.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'video/mp4', body: 'not a video either' }); });
    await page.evaluate(() => localStorage.setItem('vv-lite', 'on'));
    try {
      await page.goto(base + '/movies/radarr-504/play');
      await page.waitForSelector('.vp-heading');
      await expect.poll(() => converted.length, { timeout: 15_000 }).toBeGreaterThan(0);
      const first = new URL(converted[0]!).searchParams;
      expect([first.get('start'), first.get('height')]).toEqual(['600', '720']);
    } finally {
      await page.evaluate(() => localStorage.removeItem('vv-lite'));
    }
  });

  it('stays paused here while it plays on a TV, until "Watch here instead" takes it back', async () => {
    await page.route('**/api/movies/radarr-503', r => r.fulfill(json({ id: 'radarr-503', title: 'On The TV', status: 'available' })));
    await page.route('**/api/stream/radarr-503/info', r => r.fulfill(json({ playable: true, transcodingAvailable: true, durationSeconds: 100, container: 'mp4', videoCodec: 'h264', audioCodec: 'aac', reason: null })));
    await page.route('**/api/progress/movie/radarr-503', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-503/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/stream/radarr-503**', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: '' }));
    await page.route('**/api/cast/devices**', r => r.fulfill(json({ devices: [{ id: 'tv1', name: 'Living Room TV' }] })));
    await page.route('**/api/cast/play', r => r.fulfill(json({ ok: true, message: 'Playing on Living Room TV.' })));
    let stopped = false;
    await page.route('**/api/cast/stop', r => { stopped = true; return r.fulfill(json({ ok: true, position: 61 })); });
    await page.route('**/api/cast/active', r => r.fulfill(json({ sessions: [] })));
    await page.route('**/api/cast/status**', r => r.fulfill(json({ state: 'PLAYING', position: 60, duration: 100 })));
    const controls: string[] = [];
    await page.route('**/api/cast/control', r => { controls.push(r.request().postData() ?? ''); return r.fulfill(json({ ok: true })); });

    await page.goto(base + '/movies/radarr-503/play');
    await page.waitForSelector('.vp-heading');
    await page.click('[aria-label="Cast to a TV"]', { force: true });
    await page.click('text=Living Room TV');
    await page.waitForSelector('.vp-ontv');
    expect(await page.textContent('.vp-ontv')).toContain('Playing on Living Room TV');
    // Anything that tries to start it here again (auto-resume, a reload of the stream) is held back.
    await page.evaluate(() => { void document.querySelector('video')!.play().catch(() => undefined); });
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.querySelector('video')!.paused)).toBe(true);
    // The remote follows the TV's own clock, and its buttons drive the TV.
    await page.waitForFunction(() => document.querySelector('.cast-remote-bar')?.textContent?.includes('1:00'));
    await page.click('.cast-remote >> text=Pause');
    await page.waitForFunction(() => document.querySelector('.cast-remote')?.textContent?.includes('Play'));
    expect(controls.some(c => c.includes('"pause"'))).toBe(true);
    await page.click('text=Watch here instead');
    await page.waitForFunction(() => !document.querySelector('.vp-ontv'));
    expect(stopped).toBe(true);
  });

  it('sends picture subtitles to the TV, and subtitles picked while it plays there go to the TV too', async () => {
    // A Blu-ray rip whose only subtitles are pictures (VobSub): the browser plays the conversion.
    // Playwright tries the newest route first, so the catch-all for the video goes in before the specific ones.
    await page.route('**/api/stream/radarr-504/**', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: '' }));
    await page.route('**/api/movies/radarr-504', r => r.fulfill(json({ id: 'radarr-504', title: 'Picture Subs', status: 'available' })));
    await page.route('**/api/stream/radarr-504/info**', r => r.fulfill(json({ playable: false, transcodingAvailable: true, durationSeconds: 100, container: 'mkv', videoCodec: 'hevc', audioCodec: 'aac', reason: 'hevc',
      subtitleStreams: [{ index: 0, language: 'eng', text: false }, { index: 1, language: 'fre', text: false }] })));
    await page.route('**/api/progress/movie/radarr-504', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-504/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/cast/devices**', r => r.fulfill(json({ devices: [{ id: 'tv1', name: 'Living Room TV' }] })));
    const plays: Array<Record<string, unknown>> = [];
    await page.route('**/api/cast/play', r => { plays.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(json({ ok: true, message: 'Playing on Living Room TV.' })); });
    await page.route('**/api/cast/active', r => r.fulfill(json({ sessions: [] })));
    await page.route('**/api/cast/status**', r => r.fulfill(json({ state: 'PLAYING', position: 42, duration: 100 })));
    await page.route('**/api/cast/stop', r => r.fulfill(json({ ok: true, position: 42 })));

    await page.goto(base + '/movies/radarr-504/play');
    await page.waitForSelector('.vp-heading');
    await page.click('[aria-label="Subtitles"]', { force: true });
    await page.click('.vp-menu >> text=English', { force: true });
    await page.click('[aria-label="Cast to a TV"]', { force: true });
    await page.click('text=Living Room TV');
    await page.waitForSelector('.vp-ontv');
    expect(plays[0]?.burn).toBe(0);
    // While it plays on the TV: a different subtitle is sent there, from the TV's own position.
    await page.waitForFunction(() => document.querySelector('.cast-remote-bar')?.textContent?.includes('0:42'));
    await page.click('[aria-label="Subtitles"]', { force: true });
    await page.click('.vp-menu >> text=French', { force: true });
    await expect.poll(() => plays.length).toBe(2);
    expect(plays[1]).toMatchObject({ burn: 1, start: 42 });
    await page.click('text=Stop on TV', { force: true });
  });

  it('hands a film to the desktop app with its subtitles, even when the list arrives last', async () => {
    const p = await ctx.newPage();
    // The desktop app's bridge, as its init script defines it when mpv is installed.
    await p.addInitScript(() => {
      (window as unknown as { VVNative: unknown }).VVNative = { kind: 'desktop', play: (j: string) => { (window as unknown as { played: string }).played = j; } };
    });
    await p.route('**/api/movies/radarr-505', r => r.fulfill(json({ id: 'radarr-505', title: 'In mpv', year: 2020, status: 'available' })));
    await p.route('**/api/stream/radarr-505/info', r => r.fulfill(json({ playable: true, transcodingAvailable: true, durationSeconds: 100, container: 'mkv', videoCodec: 'hevc', audioCodec: 'eac3', reason: null })));
    await p.route('**/api/progress/movie/radarr-505', r => r.fulfill(json({ percent: 20, positionSeconds: 20 })));
    await p.route('**/api/stream/radarr-505/subtitles', async r => { await new Promise(d => setTimeout(d, 800)); await r.fulfill(json({ subtitles: [{ src: '/api/stream/radarr-505/subtitle/en.srt', label: 'English', srclang: 'en' }] })); });
    await p.route('**/api/stream-token', r => r.fulfill(json({ token: 't' })));
    await p.goto(base + '/movies/radarr-505/play');
    await p.waitForFunction(() => !!(window as unknown as { played?: string }).played, undefined, { timeout: 15_000 });
    const sent = JSON.parse(await p.evaluate(() => (window as unknown as { played: string }).played));
    expect(sent).toMatchObject({ title: 'In mpv', subtitle: '2020', startSeconds: 20, transcodeOffset: 20, mediaType: 'movie', mediaId: 'radarr-505', returnPath: '/movies/radarr-505' });
    expect(sent.subtitles).toEqual([{ url: `${base}/api/stream/radarr-505/subtitle/en.srt?st=t`, label: 'English', lang: 'en' }]);
    await expect.poll(() => p.locator('.player-intro-sub').textContent()).toContain('its own window');
    await p.close();
  });
});

describe('refresh button', () => {
  it('sits in the top bar of every page, reloads the page you are on, and is absent while playing', async () => {
    for (const path of ['/', '/movies', '/requests', '/settings', '/wiki']) {
      await page.goto(base + path);
      await page.waitForSelector('.refresh-button');
    }
    // It asks the server to refresh, and the page fetches its data again.
    await page.goto(base + '/requests');
    await page.waitForSelector('.refresh-button');
    const seen: string[] = [];
    page.on('request', r => { if (/\/api\/(refresh|requests)(\?|$)/.test(r.url())) seen.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    await page.locator('.refresh-button').click();
    await page.waitForSelector('.refresh-button:not(.is-busy)');
    expect(seen).toContain('POST /api/refresh');
    expect(seen).toContain('GET /api/requests');
    // Playback pages have no button: reloading would stop the video.
    await page.goto(base + '/movies/radarr-1/play');
    await page.waitForSelector('main, .app');
    expect(await page.locator('.refresh-button').count()).toBe(0);
    expect(errors).toEqual([]);
  });
});

describe('concerts and videos', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('shows Concerts and Videos on the artist page and opens the player', async () => {
    await page.route('**/api/artists/lidarr-9', r => r.fulfill(json({ id: 'lidarr-9', title: 'Scorpions', type: 'artist', status: 'missing', genres: ['Rock'] })));
    await page.route('**/api/artists/lidarr-9/albums', r => r.fulfill(json({ artistId: 'lidarr-9', albums: [] })));
    await page.route('**/api/artists/lidarr-9/covers', r => r.fulfill(json({ candidates: [], chosen: null })));
    await page.route('**/api/artists/lidarr-9/videos', r => r.fulfill(json({
      concerts: [{ id: 'musicvideo-9~Q29uY2VydHMvYS5ta3Y', title: 'Live in Berlin', kind: 'Concerts', sizeBytes: 3_800_000_000, folder: '' }],
      videos: [{ id: 'musicvideo-9~VmlkZW9zL2IubXA0', title: 'Wind of Change', kind: 'Videos', sizeBytes: 90_000_000, folder: '' }]
    })));
    await page.goto(base + '/music/lidarr-9');
    await page.waitForSelector('.mv-card');
    expect(await page.locator('section[aria-label="Concerts"] .mv-card-title').innerText()).toBe('Live in Berlin');
    expect(await page.locator('section[aria-label="Videos"] .mv-card-title').innerText()).toBe('Wind of Change');
    expect(await page.locator('section[aria-label="Concerts"] .mv-card-sub').innerText()).toBe('3.8 GB');

    await page.route('**/api/stream/musicvideo-9~Q29uY2VydHMvYS5ta3Y/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 100 })));
    await page.route('**/api/progress/**', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.locator('section[aria-label="Concerts"] .mv-card').click();
    await page.waitForURL(/\/music\/lidarr-9\/watch\//);
    await page.waitForSelector('.player-title');
    expect(await page.locator('.player-title').innerText()).toBe('Live in Berlin');
  });

  it('asks an administrator which artist a download belongs to', async () => {
    let filed: unknown = null;
    let pending = [{ hash: 'c'.repeat(40), name: 'Rock Concert 2019 1080p', status: 'needs_artist', kind: 'Concerts', artistId: null, artistName: null, message: 'x', updatedAt: '' }];
    await page.route('**/api/music-videos/pending', r => r.fulfill(json({ jobs: pending })));
    await page.route('**/api/music-videos/file', async r => { filed = r.request().postDataJSON(); pending = []; await r.fulfill(json({ ok: true, message: 'Filed under Kiss / Concerts (new artist added to the library).', artistId: 4 })); });
    await page.goto(base + '/music');
    await page.waitForSelector('.mv-pending-row');
    await page.locator('.mv-pending-row input').fill('Kiss');
    await page.locator('.mv-pending-row button').click();
    await page.waitForSelector('.mv-pending-note');
    expect(filed).toMatchObject({ hash: 'c'.repeat(40), artist: 'Kiss', kind: 'Concerts' });
    expect(await page.locator('.mv-pending-note').innerText()).toMatch(/Filed under Kiss/);
    expect(errors).toEqual([]);
  });
});

describe('pick a release by hand', () => {
  it('searches with your own words from a request that found nothing, and starts the one you choose', async () => {
    const now = new Date().toISOString();
    await page.route(/\/api\/requests(\?.*)?$/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{
      id: 'request-9', title: 'Linkin Park - Live at Rock am Ring', year: 2004, status: 'searching', service: 'radarr', mediaType: 'movie',
      message: 'Nothing found yet', createdAt: now, updatedAt: now
    }], total: 1 }) }));
    let searched = '';
    let grabbed: unknown = null;
    await page.route('**/api/releases/search**', r => { searched = new URL(r.request().url()).searchParams.get('q') ?? ''; return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ query: searched, releases: [
      { id: 'magnet:?xt=urn:btih:2', title: 'Linkin Park - Rock Am Ring 2004', cleanTitle: 'Linkin Park - Rock Am Ring 2004', indexer: 'The Pirate Bay', sizeBytes: 976_000_000, seeders: 9, ageDays: 400, quality: '', filesUnder: 'Concerts' }
    ], skipped: ['Internet Archive'] }) }); });
    await page.route('**/api/releases/grab', r => { grabbed = r.request().postDataJSON(); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, message: "Downloading. It will be filed under the artist's Concerts when it finishes.", filesUnder: 'Concerts' }) }); });
    await page.goto(base + '/requests');
    await page.getByRole('button', { name: 'More for Linkin Park - Live at Rock am Ring' }).click();
    await page.getByRole('menuitem', { name: /Pick a release by hand/ }).click();
    await page.getByRole('button', { name: 'Find a release myself' }).click();
    await page.getByLabel('Search words').fill('Linkin Park Rock am Ring 2004');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForSelector('.release-row');
    expect(searched).toBe('Linkin Park Rock am Ring 2004');
    expect(await page.locator('.release-row-meta').innerText()).toMatch(/9 seeders.*files under artist \/ Concerts/);
    expect(await page.getByText('Internet Archive', { exact: false }).innerText()).toMatch(/Skipped one unusually slow source.*Internet Archive/);
    await page.locator('.release-row').getByRole('button', { name: 'Download' }).click();
    await page.waitForSelector('.release-picker-note');
    expect(grabbed).toEqual({ id: 'magnet:?xt=urn:btih:2', fileAs: 'auto' });
    expect(await page.locator('.release-picker-note').innerText()).toMatch(/filed under the artist/);
    expect(errors).toEqual([]);
  });
});

/** The one search box streams one JSON line per source; this answers it with the sources given (others fail quietly). */
function streamedSearch(sources: Record<string, unknown>) {
  return { status: 200, contentType: 'application/x-ndjson', body: Object.entries(sources).map(([source, data]) => JSON.stringify({ source, ok: true, data })).join('\n') + '\n' };
}

describe('request quality does not carry over between unrelated requests', () => {
  it('applies a chosen quality to the request it was made for, then starts the next one back at the default', async () => {
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/api/quality-profiles**', r => r.fulfill(json({ profiles: [{ id: 1, name: 'Any' }, { id: 3, name: 'Standard' }, { id: 2, name: 'Lossless' }], defaultName: 'Standard' })));
    const posted: Array<Record<string, unknown>> = [];
    await page.route('**/api/requests', r => {
      const body = r.request().postDataJSON();
      posted.push(body);
      return r.fulfill(json({ ok: true, message: `Requested "${body.title}".`, request: { id: `request-${posted.length}`, title: body.title, status: 'searching' } }));
    });

    await page.route('**/api/search/everything**', r => {
      const q = new URL(r.request().url()).searchParams.get('q') ?? '';
      const title = q === 'metallica' ? 'Metallica' : 'Juice WRLD';
      return r.fulfill(streamedSearch({ request: { movies: [], series: [], artists: [{ provider: 'musicbrainz', providerId: q, title, type: 'artist' }], tracks: [] } }));
    });

    await page.goto(base + '/search?q=metallica');
    await page.getByRole('radio', { name: /Available to request/ }).click();
    await page.locator('.result-card').getByText('Metallica').waitFor();
    await page.getByLabel('Download quality').selectOption('Lossless');
    await page.locator('.result-card').getByRole('button', { name: 'Add to Music', exact: true }).click();
    await page.getByText('Requested "Metallica".').waitFor();
    expect(posted).toEqual([{ title: 'Metallica', mediaType: 'artist', selectedProviderId: 'metallica', qualityProfile: 'Lossless' }]);
    // The dropdown itself resets back to Default once the request completes.
    expect(await page.getByLabel('Download quality').inputValue()).toBe('');

    // A second, unrelated artist request must not inherit Metallica's Lossless choice.
    await page.getByPlaceholder(/Search movies/i).fill('juice wrld');
    await page.keyboard.press('Enter');
    await page.getByRole('radio', { name: /Available to request/ }).click();
    await page.locator('.result-card').getByText('Juice WRLD').waitFor();
    expect(await page.getByLabel('Download quality').inputValue()).toBe('');
    await page.locator('.result-card').getByRole('button', { name: 'Add to Music', exact: true }).click();
    await page.getByText('Requested "Juice WRLD".').waitFor();
    expect(posted[1]).toEqual({ title: 'Juice WRLD', mediaType: 'artist', selectedProviderId: 'juice wrld' });
    expect(errors).toEqual([]);
  });
});

describe('upgrade music quality', () => {
  it('tells the person it takes time, then moves the artist to Best available and searches', async () => {
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/api/artists/lidarr-3', r => r.fulfill(json({ id: 'lidarr-3', title: 'Queen', type: 'artist', status: 'available', trackFileCount: 12, totalTrackCount: 12, albumCount: 1 })));
    await page.route('**/api/artists/lidarr-3/albums', r => r.fulfill(json({ artistId: 'lidarr-3', albums: [] })));
    await page.route('**/api/artists/lidarr-3/covers', r => r.fulfill(json({ candidates: [], chosen: null })));
    await page.route('**/api/artists/lidarr-3/videos', r => r.fulfill(json({ concerts: [], videos: [] })));
    await page.route('**/api/quality/artist/lidarr-3', async r => {
      if (r.request().method() === 'GET') return r.fulfill(json({ profiles: [{ id: 1, name: 'Any' }, { id: 3, name: 'Standard' }, { id: 4, name: 'Best available' }], current: 3 }));
      posted = r.request().postDataJSON();
      return r.fulfill(json({ success: true, message: 'Quality updated. Searching for a release in that quality.' }));
    });
    let posted: unknown = null;
    await page.goto(base + '/music/lidarr-3');
    await page.getByRole('button', { name: 'More for this artist' }).click();
    await page.getByRole('menuitem', { name: 'Upgrade quality' }).click();
    // "Not now" closes the dialog instead of leaving a lone "Upgrade quality" button in it.
    await page.getByRole('button', { name: 'Not now' }).click();
    await page.locator('.upgrade-quality').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'More for this artist' }).click();
    await page.getByRole('menuitem', { name: 'Upgrade quality' }).click();
    expect(await page.locator('.upgrade-quality-confirm').innerText()).toMatch(/can take some time/i);
    await page.getByRole('button', { name: 'Start upgrade' }).click();
    await page.waitForSelector('.upgrade-quality .notice--ok');
    expect(posted).toEqual({ profileId: 4, search: true });
    expect(await page.locator('.upgrade-quality .notice--ok').innerText()).toMatch(/take a while/i);
    expect(errors).toEqual([]);
  });
});

describe('music player', () => {
  const shots = process.env.VV_SHOTS;
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  /** 40 seconds of quiet audio: small, and it lets the browser really play and seek. */
  const wav = (() => {
    const rate = 8000, seconds = 40, data = Buffer.alloc(rate * seconds, 128);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  })();
  const cover = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c0392b"/><stop offset="1" stop-color="#2c3e50"/></linearGradient></defs><rect width="500" height="500" fill="url(#g)"/><circle cx="250" cy="250" r="120" fill="#e67e22" opacity=".8"/></svg>';

  it('plays, shows a smooth progress bar you can drag, and opens a full Now Playing view with queue and controls', async () => {
    await page.route('**/api/albums/album-7', r => r.fulfill(json({
      album: { id: 7, title: 'Meteora', artistTitle: 'Linkin Park', artwork: { cover: '/test-cover.svg' }, releaseDate: '2003-03-25' },
      tracks: [1, 2, 3].map(n => ({ id: n, title: ['Foreword', 'Don\'t Stay', 'Somewhere I Belong'][n - 1], albumId: 7, trackNumber: String(n), durationMs: 40_000, hasFile: true, quality: 'FLAC' }))
    })));
    await page.route('**/test-cover.svg', r => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: cover }));
    await page.route('**/api/music/stream/*', async r => {
      const range = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
      if (!range) return r.fulfill({ status: 200, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' }, body: wav });
      const start = Number(range[1]), end = range[2] ? Number(range[2]) : wav.length - 1;
      return r.fulfill({ status: 206, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${wav.length}` }, body: wav.subarray(start, end + 1) });
    });
    await page.route('**/api/lyrics**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));

    await page.goto(base + '/albums/album-7');
    await page.locator('.album-track-row').first().waitFor();
    // An album is part of Music: the top bar says so.
    expect(await page.locator('.nav-links .nav-link.active').innerText()).toBe('Music');
    await page.getByRole('button', { name: /play album|play all|play/i }).first().click();
    await page.waitForSelector('.mp .mp-play');
    // Focus moved by a remote or the keyboard stops above the bar, not behind it.
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) >= innerHeight - document.querySelector('.mp')!.getBoundingClientRect().top);
    if (shots) await page.screenshot({ path: `${shots}/player-mini.png` });

    // The bar moves on its own, without waiting for a page update.
    const now = () => page.locator('.mp-center .seek-track').getAttribute('aria-valuenow').then(Number);
    await page.waitForFunction(() => Number(document.querySelector('.mp-center .seek-track')?.getAttribute('aria-valuenow')) >= 1, null, { timeout: 15_000 });
    expect(await now()).toBeGreaterThanOrEqual(1);
    const p1 = await page.locator('.mp-center .seek').evaluate(el => Number(getComputedStyle(el).getPropertyValue('--p')));
    expect(p1).toBeGreaterThan(0);

    // Clicking the bar seeks; the readout follows.
    const box = (await page.locator('.mp-center .seek-track').boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    await page.waitForFunction(() => Number(document.querySelector('.mp-center .seek-track')?.getAttribute('aria-valuenow')) >= 28);
    expect(await page.locator('.mp-center .seek-track').getAttribute('aria-valuetext')).toMatch(/^0:\d\d of 0:40$/);

    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await page.waitForTimeout(250);
    if (shots) await page.screenshot({ path: `${shots}/player-mini-hover.png`, clip: { x: 300, y: 700, width: 700, height: 100 } });

    // Keyboard: arrows nudge by five seconds.
    await page.locator('.mp-center .seek-track').focus();
    const before = await now();
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(b => Number(document.querySelector('.mp-center .seek-track')?.getAttribute('aria-valuenow')) < b, before);

    // Pause and play.
    await page.getByRole('button', { name: 'Pause' }).first().click();
    await page.getByRole('button', { name: 'Play', exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Play', exact: true }).first().click();

    // Open the full view.
    await page.locator('.mp-now').click();
    await page.waitForSelector('.np.is-open');
    await page.waitForTimeout(450);
    expect(await page.locator('.np-title').innerText()).toBe('Foreword');
    expect(await page.locator('.mp-queue-row').count()).toBe(3);
    if (shots) await page.screenshot({ path: `${shots}/player-now-playing.png` });

    // Repeat cycles through its three states; shuffle toggles.
    const repeat = page.locator('.np .mp-transport .mp-icon').last();
    expect(await repeat.getAttribute('aria-label')).toBe('Repeat: off');
    await repeat.click(); expect(await repeat.getAttribute('aria-label')).toBe('Repeat: all tracks');
    await repeat.click(); expect(await repeat.getAttribute('aria-label')).toBe('Repeat: this track');
    await repeat.click(); expect(await repeat.getAttribute('aria-label')).toBe('Repeat: off');

    // Jump to the third track from the queue, then take one out.
    await page.locator('.mp-queue-row').nth(2).locator('.mp-queue-main').click();
    await page.waitForFunction(() => document.querySelector('.np-title')?.textContent === 'Somewhere I Belong');
    await page.locator('.mp-queue-row').nth(1).hover();
    await page.getByRole('button', { name: /Remove Don't Stay/ }).click();
    expect(await page.locator('.mp-queue-row').count()).toBe(2);

    // The other tabs.
    await page.getByRole('tab', { name: 'Equalizer' }).click();
    await page.waitForSelector('.eq2');
    expect(await page.locator('.eq2-band').count()).toBe(11); // preamp + ten bands
    await page.getByRole('radio', { name: 'Rock' }).click();
    expect(await page.locator('.eq2-band').nth(1).locator('.eq2-gain').textContent()).toBe('+5 dB');
    await page.getByRole('tab', { name: 'Mix' }).click();
    await page.getByLabel('Crossfade seconds').waitFor();
    // A tab opens at its top, not at the scroll the previous tab (often the lyrics) left behind.
    await page.getByRole('tab', { name: 'Visuals' }).click();
    await page.locator('.np-panel-body').evaluate(el => { el.scrollTop = 400; });
    expect(await page.locator('.np-panel-body').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await page.getByRole('tab', { name: 'Equalizer' }).click();
    await page.waitForSelector('.eq2');
    expect(await page.locator('.np-panel-body').evaluate(el => el.scrollTop)).toBe(0);
    await page.getByRole('tab', { name: 'Lyrics' }).click();
    await page.getByText('No lyrics found for this track.').waitFor();
    if (shots) await page.screenshot({ path: `${shots}/player-lyrics.png` });

    // Escape closes it and playback carries on.
    await page.keyboard.press('Escape');
    await page.waitForSelector('.np:not(.is-open)');
    expect(await page.locator('.mp-play').first().getAttribute('aria-label')).toBe('Pause');

    // A phone: the bar shrinks to what matters and the view stacks.
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForTimeout(200);
    if (shots) await page.screenshot({ path: `${shots}/player-mini-phone.png` });
    await page.locator('.mp-now').click();
    await page.waitForSelector('.np.is-open');
    await page.waitForTimeout(450);
    if (shots) await page.screenshot({ path: `${shots}/player-now-playing-phone.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(errors).toEqual([]);
  }, 90_000);

  it('saving a track far down an album brings the playlist picker into view and focus', async () => {
    await page.route('**/api/albums/album-8', r => r.fulfill(json({
      album: { id: 8, title: 'Long Player', artistTitle: 'Linkin Park', artwork: {}, releaseDate: '2003-03-25' },
      tracks: Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, title: `Song ${i + 1}`, albumId: 8, trackNumber: String(i + 1), durationMs: 40_000, hasFile: true }))
    })));
    await page.route('**/api/playlists', r => r.request().method() === 'GET' ? r.fulfill(json([])) : r.continue());
    await page.goto(base + '/albums/album-8');
    const save = page.getByRole('button', { name: 'Save Song 30 to a playlist', exact: true });
    await save.scrollIntoViewIfNeeded();
    await save.click();
    await page.getByText('No playlists yet. Create one below.').waitFor();
    expect(await page.evaluate(() => document.activeElement?.classList.contains('playlist-picker'))).toBe(true);
    const box = (await page.getByRole('region', { name: 'Save to playlist' }).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeLessThan(800);
    await page.unroute('**/api/albums/album-8');
    await page.unroute('**/api/playlists');
  });

  it('on a TV, Back closes Now Playing without also leaving the page, and the remote moves inside it', async () => {
    await page.route('**/api/albums/album-9', r => r.fulfill(json({
      album: { id: 9, title: 'Hybrid Theory', artistTitle: 'Linkin Park', artwork: {}, releaseDate: '2000-10-24' },
      tracks: [1, 2].map(n => ({ id: 200 + n, title: `Track ${n}`, albumId: 9, trackNumber: String(n), durationMs: 40_000, hasFile: true }))
    })));
    await page.route('**/api/music/stream/*', r => r.fulfill({ status: 200, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' }, body: wav }));
    await page.goto(base + '/albums/album-9');
    await page.getByRole('button', { name: /play album/i }).click();
    await page.waitForSelector('.mp .mp-play');
    await page.evaluate(() => document.documentElement.classList.add('tv'));
    await page.locator('.mp-now').click();
    await page.waitForSelector('.np.is-open');
    await page.locator('.np').focus();
    await page.keyboard.press('ArrowUp');
    expect(await page.evaluate(() => { const np = document.querySelector('.np')!; return np !== document.activeElement && np.contains(document.activeElement); })).toBe(true);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.np:not(.is-open)');
    await page.waitForTimeout(300);
    expect(new URL(page.url()).pathname).toBe('/albums/album-9');
    await page.evaluate(() => document.documentElement.classList.remove('tv'));
    await page.unroute('**/api/albums/album-9');
  });
});

describe('concerts from YouTube', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const result = { id: '9PSo4PjbDbs', title: 'Linkin Park - Rock am Ring 2004 (Full Show)', channel: 'Phoenix LPLive220', durationSeconds: 4262, views: 1_921_185, thumbnail: '/thumb.jpg', artistGuess: 'Linkin Park', kind: 'Concerts' };

  it('finds a concert on YouTube from the artist page and shows the download until it is done', async () => {
    await page.route('**/thumb.jpg', r => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' }));
    await page.route('**/api/artists/lidarr-4', r => r.fulfill(json({ id: 'lidarr-4', title: 'Linkin Park', type: 'artist', status: 'available', trackFileCount: 5, totalTrackCount: 5, albumCount: 1 })));
    await page.route('**/api/artists/lidarr-4/albums', r => r.fulfill(json({ artistId: 'lidarr-4', albums: [] })));
    await page.route('**/api/artists/lidarr-4/covers', r => r.fulfill(json({ candidates: [], chosen: null })));
    let videosCalls = 0;
    await page.route('**/api/artists/lidarr-4/videos', r => { videosCalls++; return r.fulfill(json({ concerts: [], videos: [] })); });
    await page.route('**/api/youtube/status', r => r.fulfill(json({ available: true })));
    let searched = '';
    await page.route('**/api/youtube/search**', r => { searched = new URL(r.request().url()).searchParams.get('q') ?? ''; return r.fulfill(json({ query: searched, results: [result] })); });
    let posted: unknown = null;
    await page.route('**/api/youtube/download', r => { posted = r.request().postDataJSON(); return r.fulfill(json({ ok: true, message: 'Downloading. It will appear under Linkin Park / Concerts.', artistId: 4, artistName: 'Linkin Park', kind: 'Concerts' })); });
    let phase = 0;
    await page.route('**/api/youtube/jobs', r => {
      const status = phase === 0 ? 'queued' : phase === 1 ? 'downloading' : 'done';
      return r.fulfill(json({ jobs: phase === 0 && !posted ? [] : [{ id: 'j1', videoId: result.id, title: result.title, dir: '/media/music/Linkin Park/Concerts', status, percent: status === 'done' ? 100 : 40, speed: '1.2MiB/s', eta: '00:30' }] }));
    });

    await page.goto(base + '/music/lidarr-4');
    await page.getByRole('button', { name: 'More for this artist' }).click();
    await page.getByRole('menuitem', { name: 'Find concerts on YouTube' }).click();
    await page.getByLabel('Search YouTube').waitFor();
    expect(await page.getByLabel('Search YouTube').inputValue()).toBe('Linkin Park live concert');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForSelector('.yt-row');
    expect(searched).toBe('Linkin Park live concert');
    expect(await page.locator('.yt-row .release-row-meta').innerText()).toMatch(/1:11:02.*1\.9M views.*concert/);

    await page.locator('.yt-row').getByRole('button', { name: 'Save' }).click();
    await page.waitForSelector('.yt-job');
    expect(posted).toEqual({ id: '9PSo4PjbDbs', title: result.title, artist: 'Linkin Park', kind: 'Concerts' });
    const before = videosCalls;
    phase = 1;
    await page.waitForFunction(() => /40%/.test(document.querySelector('.yt-job-state')?.textContent ?? ''), null, { timeout: 8000 });
    phase = 2;
    // When it finishes the artist's Concerts list is loaded again.
    await page.waitForFunction(() => /Done/.test(document.querySelector('.yt-job-state')?.textContent ?? ''), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    expect(videosCalls).toBeGreaterThan(before);
    expect(errors).toEqual([]);
  });

  it('says how to turn it on when the YouTube service is off', async () => {
    await page.unroute('**/api/youtube/status');
    await page.route('**/api/youtube/status', r => r.fulfill(json({ available: false })));
    await page.goto(base + '/music/lidarr-4');
    await page.getByRole('button', { name: 'More for this artist' }).click();
    await page.getByRole('menuitem', { name: 'Find concerts on YouTube' }).click();
    await page.getByText('docker compose --profile youtube up -d').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('search, requests and downloads agree', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('search marks what is already requested and links to the request instead of offering it again', async () => {
    await page.route('**/api/search/everything**', r => r.fulfill(streamedSearch({ request: {
      series: [], artists: [], tracks: [],
      movies: [
        { provider: 'tmdb', providerId: '1', title: 'Dune', year: 2021, type: 'movie', requestId: 'request-1', requestStatus: 'downloading' },
        { provider: 'tmdb', providerId: '2', title: 'Dune', year: 1984, type: 'movie' }
      ]
    } })));
    await page.goto(base + '/search?q=dune');
    await page.waitForSelector('.result-card');
    const cards = page.locator('.result-card');
    expect(await cards.nth(0).getByRole('link', { name: 'Requested · downloading' }).count()).toBe(1);
    expect(await cards.nth(0).getByRole('button', { name: 'Request', exact: true }).count()).toBe(0);
    expect(await cards.nth(1).getByRole('button', { name: 'Request', exact: true }).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('a stalled download is called stalled and offers another release', async () => {
    await page.route(/\/api\/downloads(\?.*)?$/, r => r.fulfill(json([
      { id: 'queue-radarr-1', title: 'I Am Legend 2007 Theatrical', progress: 0, status: 'stalled', message: 'The download is stalled with no connections', sourceClient: 'qbittorrent', reportedBy: ['qbittorrent', 'radarr'], mediaType: 'movie', mediaId: 'radarr-1', actions: ['pause', 'remove'] },
      { id: 'queue-qbittorrent-2', title: 'How I Met Your Mother S07', progress: 100, status: 'completed', sourceClient: 'qbittorrent', mediaType: 'series', mediaId: 'sonarr-1', actions: ['remove'] }
    ])));
    await page.goto(base + '/downloads');
    await page.getByText('I Am Legend 2007 Theatrical').waitFor();
    expect(await page.getByRole('button', { name: 'Try another release' }).count()).toBe(1);
    expect(await page.locator('.rq-line').first().innerText()).toMatch(/Nobody is sharing this file/);
    // A finished season pack links to its series.
    await page.getByRole('radio', { name: /Completed/ }).click();
    expect(await page.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/series/sonarr-1');
    expect(errors).toEqual([]);
  });
});

describe('artist page and music page layout', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const artist = { id: 'lidarr-6', title: 'Linkin Park', type: 'artist', status: 'available', trackFileCount: 39, totalTrackCount: 107, albumCount: 5, genres: ['Rock', 'Nu Metal'], overview: 'Linkin Park is an American rock band from Agoura Hills, California. Formed in 1996, the band rose to international fame with their debut album Hybrid Theory, released in 2000. '.repeat(3) };

  it('keeps the page calm: Play and My List up front, the rest in a menu, members below', async () => {
    await page.route('**/api/artists/lidarr-6', r => r.fulfill(json(artist)));
    await page.route('**/api/artists/lidarr-6/albums', r => r.fulfill(json({ artistId: 'lidarr-6', albums: [] })));
    await page.route('**/api/artists/lidarr-6/videos', r => r.fulfill(json({ concerts: [], videos: [] })));
    await page.route('**/api/artists/lidarr-6/members', r => r.fulfill(json({ kind: 'band', members: [
      { name: 'Mike Shinoda', role: 'guitar', years: '1996–present', current: true, photo: '' },
      { name: 'Chester Bennington', role: 'lead vocals', years: '1996–2017', current: false, photo: '' }
    ] })));
    let coversCalls = 0;
    await page.route('**/api/artists/lidarr-6/covers', r => { coversCalls++; return r.fulfill(json({ candidates: [{ url: 'https://x/logo.png', preview: '/l.svg', source: 'lidarr', label: 'Logo', kind: 'logo' }], chosen: null })); });
    await page.route('**/api/artists/lidarr-6/covers/more', r => r.fulfill(json({ artistId: 'lidarr-6', added: 2, chosen: null, candidates: [
      { url: 'https://x/logo.png', preview: '/l.svg', source: 'lidarr', label: 'Logo', kind: 'logo' },
      { url: 'https://x/p.jpg', preview: '/p.svg', source: 'deezer', label: 'Deezer photo', kind: 'artist' },
      { url: 'https://x/g.jpg', preview: '/g.svg', source: 'wikimedia', label: 'Group photo', kind: 'group' },
      { url: 'https://x/album.jpg', preview: '/a.svg', source: 'itunes', label: 'An album', kind: 'album' }
    ] })));
    for (const f of ['l', 'p', 'g', 'a']) await page.route(`**/${f}.svg`, r => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }));

    await page.goto(base + '/music/lidarr-6');
    await page.getByRole('heading', { name: 'Linkin Park', level: 1 }).waitFor();
    // Up front: the two things people come to do, plus the menu. Not a row of seven buttons.
    expect(await page.locator('.ah-actions > .btn, .ah-actions .more-trigger').count()).toBeLessThanOrEqual(3);
    expect(await page.getByRole('button', { name: /Play mix/ }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Upgrade quality' }).count()).toBe(0);
    expect(await page.locator('.title-quality').count()).toBe(0);
    // The long biography is folded until asked for.
    expect(await page.locator('.ah-bio p.is-clamped').count()).toBe(1);
    await page.getByRole('button', { name: 'Read more' }).click();
    expect(await page.locator('.ah-bio p.is-clamped').count()).toBe(0);
    if (process.env.VV_SHOTS) await page.screenshot({ path: `${process.env.VV_SHOTS}/artist-desktop.png`, fullPage: true });
    // Band members: current first, former under their own heading.
    await page.getByRole('heading', { name: 'Band members' }).waitFor();
    expect(await page.locator('.people-section .person-name').allInnerTexts()).toEqual(['Mike Shinoda', 'Chester Bennington']);
    expect(await page.getByRole('heading', { name: 'Former members' }).count()).toBe(1);

    // The menu, keyboard-reachable, then artwork in its own dialog without album covers.
    await page.getByRole('button', { name: 'More for this artist' }).click();
    expect(await page.getByRole('menuitem').count()).toBeGreaterThanOrEqual(4);
    await page.getByRole('menuitem', { name: /Change artwork/ }).click();
    await page.getByRole('dialog', { name: 'Artwork' }).waitFor();
    await page.getByRole('button', { name: 'Use Group photo' }).waitFor();
    if (process.env.VV_SHOTS) await page.screenshot({ path: `${process.env.VV_SHOTS}/artist-artwork.png` });
    expect(await page.getByRole('heading', { name: 'Logos' }).count()).toBe(1);
    expect(await page.getByRole('heading', { name: 'Band and group photos' }).count()).toBe(1);
    expect(await page.getByText('An album', { exact: true }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(200);
    if (process.env.VV_SHOTS) await page.screenshot({ path: `${process.env.VV_SHOTS}/artist-phone.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(errors).toEqual([]);
  });

  it('the music page puts the release radar first', async () => {
    const card = (id: string, title: string, reason: string, href: string) => ({ id, type: 'artist', title, artwork: {}, href, reason });
    await page.route('**/api/artists', r => r.request().method() === 'GET' ? r.fulfill(json([artist])) : r.continue());
    await page.route('**/api/artists/shelves', r => r.fulfill(json({ shelves: [{ id: 'release-radar', title: 'Release radar', kind: 'list', items: [
      card('radar:lp:Papercuts', 'Papercuts', 'New from Linkin Park\nDec 1', '/albums/12'), card('radar:dp:Redux', 'Homework Redux', 'Daft Punk · Out on Dec 12\nLike Justice', '/discover/artist/27?release=Homework%20Redux')
    ] }] })));
    await page.goto(base + '/music');
    await page.getByRole('heading', { name: 'Release radar' }).waitFor();
    expect(await page.locator('.rail-title').first().innerText()).toBe('Release radar');
    await page.getByText('Like Justice').waitFor();
    await page.getByText('New from Linkin Park').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('link', { name: 'View Papercuts' }).click();
    await page.waitForURL('**/albums/12');
  });

  it('the music page opens with a clear header, a playlist row and Add artist in a dialog', async () => {
    await page.route('**/api/artists', r => r.request().method() === 'GET' ? r.fulfill(json([artist])) : r.continue());
    await page.route('**/api/playlists', r => r.request().method() === 'GET' ? r.fulfill(json([{ id: 'p1', name: 'Road trip', tracks: [{ trackId: '1', title: 'x' }], createdAt: '', updatedAt: '' }])) : r.continue());
    await page.goto(base + '/music');
    await page.getByRole('heading', { name: 'Music', level: 1 }).waitFor();
    await page.getByRole('link', { name: /Road trip/ }).waitFor();
    if (process.env.VV_SHOTS) await page.screenshot({ path: `${process.env.VV_SHOTS}/music-page.png` });
    // No big form up top any more.
    expect(await page.getByLabel('Artist name').count()).toBe(0);
    await page.getByRole('button', { name: 'Add artist' }).click();
    await page.getByRole('dialog', { name: 'Add an artist' }).waitFor();
    if (process.env.VV_SHOTS) await page.screenshot({ path: `${process.env.VV_SHOTS}/add-artist.png` });
    await page.getByLabel('Artist name').fill('Queen');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    // A new playlist opens inline.
    await page.getByRole('button', { name: 'New playlist' }).click();
    await page.getByLabel('New playlist name').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('phones, band members and troubleshooting', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('shows a bottom tab bar on a phone with the rest under More, and none on a desktop', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base + '/movies');
    await page.getByRole('heading', { name: 'Movies', level: 1 }).waitFor();
    expect(await page.locator('nav.tabs').isVisible()).toBe(false);

    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(150);
    const bar = page.getByRole('navigation', { name: 'Main' });
    await bar.waitFor();
    expect(await bar.getByRole('link').allInnerTexts()).toEqual(['Home', 'Movies', 'TV shows', 'Music']);
    await bar.getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await sheet.waitFor();
    await sheet.getByRole('link', { name: 'Downloads' }).click();
    await page.getByRole('heading', { name: 'Downloads', level: 1 }).waitFor();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    // Nothing on the page is wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(errors).toEqual([]);
  });

  it('shows personal shelves above the Movies grid and hides them while filtering', async () => {
    const film = (n: number) => ({ id: `radarr-${n}`, title: `Film ${String(n).padStart(2, '0')}`, type: 'movie', status: 'available', genres: ['Drama'], year: 2000 + n, watchProgress: 0 });
    const films = Array.from({ length: 14 }, (_, i) => film(i + 1));
    await page.route('**/api/movies', r => r.fulfill(json(films)));
    await page.route('**/api/movies/shelves', r => r.fulfill(json({ shelves: [
      { id: 'for-you', title: 'For you', kind: 'forYou', items: [films[3], films[4]] },
      { id: 'because-radarr-1', title: 'Because you watched Film 01', kind: 'because', items: [films[5]] }
    ] })));
    await page.goto(base + '/movies');
    await page.getByRole('heading', { name: 'For you', level: 2 }).waitFor();
    await page.getByRole('heading', { name: 'Because you watched Film 01', level: 2 }).waitFor();
    await page.getByRole('heading', { name: 'All movies', level: 2 }).waitFor();
    await page.getByRole('searchbox', { name: 'Filter this library' }).fill('Film 07');
    await page.getByRole('heading', { name: 'For you', level: 2 }).waitFor({ state: 'detached' });
    await page.unroute('**/api/movies/shelves');
    await page.unroute('**/api/movies');
    expect(errors).toEqual([]);
  });

  it('lets people show only current or former members, and edit the list', async () => {
    await page.route('**/api/artists/lidarr-7', r => r.fulfill(json({ id: 'lidarr-7', title: 'Pink Floyd', type: 'artist', status: 'available', trackFileCount: 1, totalTrackCount: 1, albumCount: 1, genres: [], overview: '' })));
    await page.route('**/api/artists/lidarr-7/albums', r => r.fulfill(json({ artistId: 'lidarr-7', albums: [] })));
    await page.route('**/api/artists/lidarr-7/videos', r => r.fulfill(json({ concerts: [], videos: [] })));
    await page.route('**/api/artists/lidarr-7/members', r => r.fulfill(json({ kind: 'band', removed: [], members: [
      { name: 'David Gilmour', role: 'guitar', years: '1968–2015', current: true, photo: '' },
      { name: 'Syd Barrett', role: 'vocals', years: '1965–1968', current: false, photo: '' }
    ] })));
    await page.goto(base + '/music/lidarr-7');
    await page.getByRole('heading', { name: 'Band members' }).waitFor();
    const names = () => page.locator('.people-section .person-name').allInnerTexts();
    expect(await names()).toEqual(['David Gilmour', 'Syd Barrett']);
    await page.getByRole('radio', { name: /Former/ }).click();
    expect(await names()).toEqual(['Syd Barrett']);
    await page.getByRole('radio', { name: /Current/ }).click();
    expect(await names()).toEqual(['David Gilmour']);
    // Remembered after a reload.
    await page.reload();
    await page.getByRole('heading', { name: 'Band members' }).waitFor();
    expect(await names()).toEqual(['David Gilmour']);
    await page.getByRole('radio', { name: /Everyone/ }).click();
    await page.getByRole('button', { name: /Edit/ }).click();
    await page.getByLabel('New member name').waitFor();
    expect(errors).toEqual([]);
  });

  it('troubleshooting on the Apps page names the problem, what to try, and a restart', async () => {
    let restarted = '';
    await page.route('**/api/troubleshoot', r => r.fulfill(json({ checkedAt: new Date().toISOString(), checks: [
      { id: 'flare', area: 'Search', label: 'Cloudflare helper for search sources', status: 'fail', detail: 'The Cloudflare helper is not running.', fixes: ['Start it from the Apps page.'], restart: 'flaresolverr' },
      { id: 'net', area: 'Internet', label: 'Internet', status: 'ok', detail: 'Reachable.', fixes: [] }
    ] })));
    await page.route('**/api/troubleshoot/restart', r => { restarted = r.request().postData() ?? ''; return r.fulfill(json({ message: 'Restarted.' })); });
    await page.goto(base + '/apps');
    await page.getByRole('heading', { name: 'Troubleshooting' }).waitFor();
    await page.getByText('1 thing needs attention.').waitFor();
    await page.getByText('Start it from the Apps page.').waitFor();
    await page.getByRole('button', { name: 'Restart flaresolverr' }).click();
    await page.getByText('Restarted.').waitFor();
    expect(restarted).toContain('flaresolverr');
    await page.getByRole('button', { name: /Show what is fine/ }).click();
    await page.getByText('Reachable.').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('settings, photos, live tv and requests', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#446"/></svg>';

  it('settings opens on a guided overview, finds a setting by search, and keeps old links working', async () => {
    await page.goto(base + '/settings');
    await page.getByRole('heading', { name: 'What do you want to do?' }).waitFor();
    expect(await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button').count()).toBeGreaterThanOrEqual(10);
    await page.getByLabel('Find a setting').fill('backup');
    await page.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /Back up or restore/ }).click();
    await page.getByRole('heading', { name: 'Backup and restore', level: 2 }).waitFor();
    // Links from before the makeover still land in the right place.
    await page.goto(base + '/settings?cat=users');
    await page.getByRole('heading', { name: 'People and requests', level: 2 }).waitFor();
    expect(errors).toEqual([]);
  });

  it('photos: timeline, viewer with favorite and keys, and adding to a new album', async () => {
    const items = ['a.jpg', 'Trip/b.jpg', 'Trip/c.jpg'].map((path, i) => ({ path, name: path.split('/').pop(), size: 2_000_000, modified: Date.UTC(2026, 8, 20 - i) }));
    const favPosts: unknown[] = [];
    const albumPosts: unknown[] = [];
    await page.route('**/api/photos/all', r => r.fulfill(json({ items, truncated: false })));
    await page.route('**/api/photos/favorites', r => r.fulfill(json({ paths: [] })));
    await page.route('**/api/photos/favorite', r => { favPosts.push(r.request().postDataJSON()); return r.fulfill(json({ ok: true })); });
    await page.route('**/api/photos/thumb**', r => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg }));
    await page.route('**/api/photos/file**', r => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg }));
    await page.route('**/api/photo-albums', r => { if (r.request().method() === 'POST') { albumPosts.push(r.request().postDataJSON()); return r.fulfill(json({ id: 'al1', name: 'Trip', count: 2, cover: 'a.jpg', updatedAt: '' })); } return r.fulfill(json({ albums: [] })); });
    await page.goto(base + '/photos');
    await page.getByRole('heading', { name: 'September 2026' }).waitFor();
    expect(await page.locator('.ph-tile').count()).toBe(3);

    await page.getByRole('button', { name: 'Open a.jpg' }).click();
    const viewer = page.getByRole('dialog', { name: 'Photo viewer' });
    await viewer.getByText('1 of 3').waitFor();
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('2 of 3').waitFor();
    await page.keyboard.press('f');
    await page.waitForTimeout(150);
    expect(favPosts).toEqual([{ path: 'Trip/b.jpg', favorite: true }]);
    expect(await viewer.getByRole('link', { name: 'Download the original' }).getAttribute('href')).toContain('download=1');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });

    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.getByRole('button', { name: 'Select a.jpg' }).click();
    await page.getByRole('button', { name: 'Select Trip/b.jpg'.split('/').pop()! }).click();
    await page.getByRole('button', { name: /Add to album/ }).click();
    await page.getByLabel('New album name').fill('Trip');
    await page.getByRole('button', { name: 'Create and add' }).click();
    await page.getByText('Added 2 photos to "Trip".').waitFor();
    expect(albumPosts).toEqual([{ name: 'Trip', paths: ['a.jpg', 'Trip/b.jpg'] }]);
    expect(errors).toEqual([]);
  });

  it('live tv: favorites first, a guide grid, and a heart that remembers', async () => {
    const now = Date.now();
    const channels = [
      { id: '000000000001', name: 'News One', group: 'News', playlist: 'p', guide: true },
      { id: '000000000002', name: 'Sport Two', group: 'Sports', playlist: 'p', guide: true },
      { id: '000000000003', name: 'Kids Three', group: 'Kids', playlist: 'p' }
    ];
    const hearts: unknown[] = [];
    await page.route('**/api/live/playlists', r => r.request().method() === 'GET' ? r.fulfill(json({ playlists: [{ id: 'p', name: 'Test', url: 'http://x/list.m3u' }] })) : r.continue());
    await page.route('**/api/live/channels', r => r.fulfill(json({ channels, problems: [] })));
    await page.route('**/api/live/me', r => r.fulfill(json({ favorites: ['000000000002'], recent: [], dead: ['000000000003'] })));
    await page.route('**/api/live/recordings', r => r.fulfill(json({ recordings: [] })));
    await page.route('**/api/live/guide**', r => r.fulfill(json({ ready: true, now, programmes: {
      '000000000001': [{ start: now - 600_000, stop: now + 1_800_000, title: 'Evening Bulletin' }, { start: now + 1_800_000, stop: now + 5_400_000, title: 'Panel Show' }],
      '000000000002': [{ start: now - 600_000, stop: now + 3_000_000, title: 'League Match' }]
    } })));
    await page.route('**/api/live/favorite', r => { hearts.push(r.request().postDataJSON()); return r.fulfill(json({ ok: true })); });
    await page.route('**/api/live/stream/**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"offline in a test"}' }));
    await page.goto(base + '/live');
    // Favorites are the first view when there are any.
    await page.getByRole('button', { name: 'Watch Sport Two' }).waitFor();
    expect(await page.locator('.lv-row').count()).toBe(1);
    await page.getByRole('radio', { name: /All channels/ }).click();
    // The offline channel is hidden until asked for.
    await page.getByRole('button', { name: 'Watch News One' }).waitFor();
    expect(await page.locator('.lv-row').count()).toBe(2);
    await page.getByText('Evening Bulletin').waitFor();
    await page.getByRole('button', { name: 'Favorite News One' }).click();
    await page.waitForTimeout(120);
    expect(hearts).toEqual([{ channelId: '000000000001', favorite: true }]);
    await page.getByRole('radio', { name: 'Guide' }).click();
    await page.getByRole('table', { name: 'Program guide' }).waitFor();
    expect(await page.locator('.gg-prog').count()).toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: /Evening Bulletin/ }).click();
    // The main button has focus, so a TV remote's OK watches at once.
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Watch now');
    await page.getByRole('button', { name: 'Watch now' }).click();
    await page.getByRole('region', { name: 'Playing News One' }).waitFor();
    // Full screen: the picture alone, the channel shown for a moment, and down changes channel.
    await page.getByRole('button', { name: 'Full screen' }).click();
    await page.waitForFunction(() => document.fullscreenElement?.classList.contains('lv-screen'));
    expect(await page.locator('.lv-osd').innerText()).toContain('News One');
    // (Earlier tests played radio, so its closed now-playing sheet is on the page: it must not swallow the keys.)
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('.lv-player')?.getAttribute('aria-label') !== 'Playing News One');
    const playing = (await page.locator('.lv-player').getAttribute('aria-label'))!.replace('Playing ', '');
    expect(await page.locator('.lv-osd').innerText()).toContain(playing);
    expect(await page.evaluate(() => document.fullscreenElement?.classList.contains('lv-screen'))).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    expect(errors).toEqual([]);
  });

  it('requests: one card per request with its step, what needs attention, and the right action', async () => {
    const now = new Date().toISOString();
    await page.route(/\/api\/requests(\?.*)?$/, r => r.fulfill(json({ items: [
      { id: 'r1', title: 'Dune: Part Two', year: 2024, status: 'downloading', service: 'radarr', mediaType: 'movie', progress: 40, download: { count: 1, progress: 40, status: 'downloading', speed: '4 MB/s', eta: '10m' }, createdAt: now, updatedAt: now },
      { id: 'r2', title: 'Chandni', year: 1989, status: 'failed', message: 'No release matched.', service: 'radarr', mediaType: 'movie', createdAt: now, updatedAt: now },
      { id: 'r3', title: 'Pink Floyd', status: 'available', providerId: 'lidarr-7', service: 'lidarr', mediaType: 'artist', createdAt: now, updatedAt: now }
    ], total: 3 })));
    await page.goto(base + '/requests');
    await page.getByRole('article', { name: 'Dune: Part Two' }).waitFor();
    expect(await page.getByRole('list', { name: /Step 3 of 5: Downloading/ }).count()).toBe(1);
    await page.getByRole('radio', { name: /Needs attention/ }).click();
    expect(await page.getByRole('article').count()).toBe(1);
    expect(await page.getByRole('article', { name: 'Chandni' }).getByRole('button', { name: 'Choose match' }).count()).toBe(1);
    await page.getByRole('radio', { name: /Finished/ }).click();
    expect(await page.getByRole('article', { name: 'Pink Floyd' }).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/music/lidarr-7');
    expect(errors).toEqual([]);
  });
});

describe('stuck downloads, menus and the theme creator', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('an open tab is told when the server has been updated, and reloads with one click', async () => {
    let build = 'aaaaaaaaaaaa';
    await page.route('**/api/health', r => r.fulfill(json({ status: 'ok', version: '0.2.0', build })));
    await page.goto(base + '/movies');
    await page.getByRole('heading', { name: 'Movies', level: 1 }).waitFor();
    expect(await page.getByText('A new version of virtuallyView is ready.').count()).toBe(0);
    // The server is updated while the tab stays open; coming back to the tab notices.
    build = 'bbbbbbbbbbbb';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('A new version of virtuallyView is ready.').waitFor();
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload' }).click()]);
    await page.unroute('**/api/health');
    expect(errors).toEqual([]);
  });

  it('a three-dots menu is drawn above the page, never cut off, and opens upward when the row is at the bottom', async () => {
    const now = new Date().toISOString();
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, title: `Title ${i}`, year: 2000 + i, status: 'failed', message: 'No release matched.', service: 'radarr', mediaType: 'movie', createdAt: now, updatedAt: now }));
    await page.route(/\/api\/requests(\?.*)?$/, r => r.fulfill(json({ items, total: items.length })));
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto(base + '/requests');
    const last = page.getByRole('button', { name: 'More for Title 7' });
    await last.scrollIntoViewIfNeeded();
    // Put the last row right at the bottom edge of the window.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await last.click();
    const menu = page.locator('body > .more-menu');
    await menu.waitFor();
    const box = (await menu.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
    const trigger = (await last.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    // The dots sit in the middle of their round button.
    const dot = await last.locator('svg').boundingBox();
    expect(Math.abs((dot!.x + dot!.width / 2) - (trigger.x + trigger.width / 2))).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(errors).toEqual([]);
  });

  it('explains a stuck download in plain words, says when it is replaced, and can fix it now', async () => {
    const soon = new Date(Date.now() + 25 * 60_000).toISOString();
    let repaired = 0;
    await page.route(/\/api\/downloads(\?.*)?$/, r => r.fulfill(json([
      { id: 'queue-radarr-7', title: 'I Am Legend 2007 Remux', progress: 0, status: 'stalled', message: 'The download is stalled with no connections', sourceClient: 'radarr', mediaType: 'movie', actions: ['remove'] }
    ])));
    await page.route('**/api/downloads/doctor', r => r.fulfill(json({ entries: [{ id: 'queue-radarr-7', title: 'I Am Legend 2007 Remux', kind: 'stalled', since: new Date().toISOString(), fixAt: soon, gaveUp: false, needsYou: null }] })));
    await page.route('**/api/downloads/repair', r => { repaired++; return r.fulfill(json({ fixed: ['I Am Legend 2007 Remux'], skippedBecauseOffline: false, needsYou: [], gaveUp: [], waiting: 0, message: 'Replaced 1: a new search has started for each.' })); });
    await page.goto(base + '/downloads');
    await page.getByText(/Nobody is sharing this file right now\. It is replaced automatically in about/).waitFor();
    expect(await page.getByText('stalled with no connections').count()).toBe(0);
    await page.getByRole('button', { name: /Fix 1 stuck now/ }).click();
    await page.getByText('Replaced 1: a new search has started for each.').waitFor();
    expect(repaired).toBe(1);
    expect(errors).toEqual([]);
  });

  it('the three-dots menu stays on screen on a phone', async () => {
    const now = new Date().toISOString();
    await page.route(/\/api\/requests(\?.*)?$/, r => r.fulfill(json({ items: [{ id: 'r1', title: 'Chandni', year: 1989, status: 'failed', message: 'No release matched.', service: 'radarr', mediaType: 'movie', createdAt: now, updatedAt: now }], total: 1 })));
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(base + '/requests');
    await page.getByRole('button', { name: 'More for Chandni' }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(errors).toEqual([]);
  });

  it('the theme creator shows a live copy of the app and can paint the whole app', async () => {
    await page.goto(base + '/themes/create');
    const scene = page.getByRole('img', { name: /Live preview of the My theme theme/ });
    await scene.waitFor();
    await page.getByLabel('Accent', { exact: true }).fill('#ff0000');
    const accent = () => scene.evaluate(el => getComputedStyle(el).getPropertyValue('--color-accent').trim());
    expect(await accent()).toBe('#ff0000');
    await page.getByLabel('Name', { exact: true }).fill('Ruby');
    await page.getByRole('img', { name: /Live preview of the Ruby theme/ }).waitFor();
    await page.getByRole('switch', { name: 'Preview on the whole app' }).click();
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--color-accent').trim() === '#ff0000');
    await page.getByRole('switch', { name: 'Preview on the whole app' }).click();
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--color-accent').trim() !== '#ff0000');
    expect(errors).toEqual([]);
  });
});

describe('radio, one-press repair and live highlights', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // Radio tests: the server's /api/radio routes are mocked; the audio is a short silent WAV so playback really starts.
  const silentWav = () => {
    const rate = 8000, seconds = 60, data = Buffer.alloc(rate * seconds, 128);
    const head = Buffer.alloc(44);
    head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28);
    head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
    return Buffer.concat([head, data]);
  };
  const radioStation = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `6b36ba4f-6d29-4272-b3c0-9aeeb64e${String(n).padStart(4, '0')}`, name: `Test FM ${n}`, country: 'India', countryCode: 'IN', state: 'Delhi', language: 'hindi',
    tags: ['news'], topics: ['news'], codec: 'MP3', bitrate: 128, votes: 5, logo: false, kind: 'live', health: 'ok', ...extra
  });
  const mockRadio = async (home: Record<string, unknown>, opts: { live?: number } = {}) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const seen: string[] = [];
    await page.route('**/api/radio/countries', r => r.fulfill(json({ countries: [{ name: 'India', code: 'IN', stations: 900 }, { name: 'Norway', code: 'NO', stations: 300 }] })));
    await page.route('**/api/radio/regions**', r => r.fulfill(json({ regions: [{ name: 'Delhi', code: 'Delhi', stations: 6 }] })));
    await page.route('**/api/radio/me', r => r.fulfill(json({ favorites: [], recent: [] })));
    await page.route('**/api/radio/home**', r => { seen.push(new URL(r.request().url()).search); return r.fulfill(json(home)); });
    await page.route('**/api/radio/favorite', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/radio/played', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/radio/now/**', r => r.fulfill(json({ title: 'Artist - Song', artist: 'Artist', song: 'Song' })));
    await page.route('**/api/radio/live/**', r => { seen.push(new URL(r.request().url()).pathname); return r.fulfill({ status: opts.live ?? 503, contentType: 'application/json', body: '{"message":"The rewind buffer is busy. The station plays live instead."}' }); });
    await page.route('**/api/radio/stream/**', r => { seen.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() }); });
    return seen;
  };
  const rowOf = (n: number, count: number) => Array.from({ length: count }, (_, i) => radioStation(n + i));

  it('radio: rows by topic, hidden stations behind Show all, favorite hearts', async () => {
    const dead = radioStation(99, { health: 'dead' });
    const hearts: unknown[] = [];
    const seen = await mockRadio({ featured: rowOf(1, 3), hidden: 2, rows: [{ id: 'news', title: 'News', stations: rowOf(10, 4) }, { id: 'lang-hindi', title: 'Hindi', stations: rowOf(20, 3) }, { id: 'devotional', title: 'Devotional', stations: rowOf(30, 2) }] });
    await page.route('**/api/radio/home?*all=1*', r => { seen.push('all'); return r.fulfill(json({ featured: [], hidden: 0, rows: [{ id: 'news', title: 'News', stations: [...rowOf(10, 3), dead] }] })); });
    await page.route('**/api/radio/favorite', r => { hearts.push(r.request().postDataJSON()); return r.fulfill(json({ ok: true })); });
    await page.goto(base + '/radio');
    await page.getByRole('heading', { name: 'Radio', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'On air now' }).waitFor();
    await page.getByRole('heading', { name: 'News', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Hindi', exact: true }).waitFor();
    // Each row title sits above its stations (another page's style once pushed it to the side).
    const [title, track] = await Promise.all(['.rd-row-title', '.rd-row-track'].map(s => page.locator(s).first().boundingBox()));
    expect(title!.y + title!.height).toBeLessThanOrEqual(track!.y + 1);
    // A two-station row is folded into one tidy row instead of showing alone.
    expect(await page.getByRole('heading', { name: 'Devotional' }).count()).toBe(0);
    await page.getByRole('heading', { name: 'More to explore' }).waitFor();
    await page.getByRole('button', { name: 'Play Test FM 1', exact: true }).first().waitFor();
    await page.getByText(/^News · Hindi$/).first().waitFor();
    await page.getByText('2 not answering.').waitFor();
    await page.getByRole('button', { name: 'Add Test FM 1 to favorites' }).first().click();
    await page.waitForTimeout(150);
    expect(hearts).toEqual([{ id: radioStation(1).id, favorite: true }]);
    await page.getByRole('button', { name: 'Show all' }).click();
    await page.getByText('Not answering', { exact: true }).waitFor();
    expect(seen).toContain('all');
    await page.getByRole('button', { name: 'Hide them' }).waitFor();
    expect(errors).toEqual([]);
  });

  it('radio: tries the rewind buffer first, falls back to the plain stream, pauses for real', async () => {
    const seen = await mockRadio({ featured: rowOf(1, 3), hidden: 0, rows: [{ id: 'news', title: 'News', stations: rowOf(10, 3) }] });
    await page.goto(base + '/radio');
    await page.getByRole('button', { name: 'Play Test FM 1', exact: true }).first().click();
    const bar = page.getByRole('region', { name: 'Radio player' });
    await bar.waitFor();
    // The buffer answers 503 (all slots busy): the plain stream takes over, and rewind is not offered.
    await page.waitForFunction(() => performance.getEntriesByType('resource').some(e => e.name.includes('/api/radio/stream/')), undefined, { timeout: 30_000 });
    expect(seen.some(p => p.endsWith('/index.m3u8'))).toBe(true);
    await bar.getByText('Song', { exact: true }).waitFor();
    await bar.getByText('Artist · Test FM 1').waitFor();
    await bar.getByRole('button', { name: 'Pause radio' }).waitFor();
    await bar.getByRole('button', { name: 'Open Now Playing' }).first().click();
    const nowPlaying = page.getByRole('dialog', { name: 'Now playing' });
    await nowPlaying.getByText('LIVE').waitFor();
    expect(await nowPlaying.getByRole('button', { name: 'Back 30 seconds' }).count()).toBe(0);
    await nowPlaying.getByRole('button', { name: 'Pause radio' }).click();
    await nowPlaying.getByRole('button', { name: 'Play radio' }).waitFor();
    expect(await page.evaluate(() => (document.querySelector('audio') as HTMLAudioElement).paused)).toBe(true);
    // Back closes the sheet; the bar stays through page changes until it is closed.
    await nowPlaying.getByRole('button', { name: 'Close', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.np')?.getAttribute('aria-hidden') === 'true');
    await page.getByRole('link', { name: 'Movies' }).first().click();
    await bar.waitFor();
    await bar.getByRole('button', { name: 'Close radio' }).click();
    await bar.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });

  it('radio: record posts the request and the Recordings list shows it; the wake alarm is saved', async () => {
    await mockRadio({ featured: rowOf(1, 3), hidden: 0, rows: [{ id: 'news', title: 'News', stations: rowOf(10, 3) }] });
    const posted: unknown[] = [];
    const item = { id: 'rec1', stationId: radioStation(1).id, station: 'Test FM 1', title: 'Test FM 1 2026-11-13 07:00', startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 1800_000).toISOString(), state: 'recording', sizeBytes: 0 };
    let created = false;
    await page.route('**/api/radio/recordings', r => r.fulfill(json({ recordings: created ? [item] : [] })));
    await page.route('**/api/radio/record', r => { posted.push(r.request().postDataJSON()); created = true; return r.fulfill(json(item)); });
    await page.goto(base + '/radio');
    await page.getByRole('button', { name: 'Play Test FM 1', exact: true }).first().click();
    await page.getByRole('region', { name: 'Radio player' }).getByRole('button', { name: 'Open Now Playing' }).first().click();
    const nowPlaying = page.getByRole('dialog', { name: 'Now playing' });
    await nowPlaying.getByLabel('Record this station').selectOption('30');
    await page.waitForFunction(() => document.body.innerText.includes('Recording Test FM 1 for 30 minutes.'));
    expect(posted).toEqual([{ id: radioStation(1).id, minutes: 30 }]);
    await nowPlaying.getByRole('button', { name: 'Close', exact: true }).click();
    const list = page.getByRole('region', { name: 'Recordings' });
    await list.getByText('Test FM 1 2026-11-13 07:00').waitFor();
    await list.getByText(/^Recording until/).waitFor();
    await list.getByRole('button', { name: /^Stop recording/ }).waitFor();
    // The wake alarm: a time and a station, kept in this browser, shown while it waits.
    await page.getByLabel('Alarm time').fill('07:00');
    await page.getByRole('button', { name: 'Set alarm' }).click();
    await page.getByText('Alarm 7:00 · Test FM 1').first().waitFor();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('vv-radio-alarm') ?? 'null')?.time)).toBe('07:00');
    await page.getByRole('button', { name: 'Clear alarm' }).click();
    expect(await page.evaluate(() => localStorage.getItem('vv-radio-alarm'))).toBeNull();
    expect(errors).toEqual([]);
  });

  it('fix everything: one press shows each step and, when the server itself is needed, the one command', async () => {
    let started = 0;
    const steps = [
      { id: 'look', label: 'Looking at everything', status: 'ok', message: '2 things found.' },
      { id: 'helper', label: 'Checking the repair helper', status: 'needs-host', message: 'The helper is not running.' },
      { id: 'verify', label: 'Checking again', status: 'needs-host', message: '2 things still need you (listed below).' }
    ];
    const done = { id: 'j1', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), steps, before: 2, after: 2, hostCommand: './scripts/repair.sh' };
    await page.route('**/api/troubleshoot/fix', r => {
      if (r.request().method() === 'POST') { started++; return r.fulfill(json({ ...done, finishedAt: undefined, steps: [steps[0]] })); }
      return r.fulfill(json({ job: started ? done : null }));
    });
    await page.route('**/api/troubleshoot', r => r.fulfill(json({ checkedAt: new Date().toISOString(), checks: [], summary: { ok: 0, warn: 0, fail: 0 } })));
    await page.goto(base + '/settings?s=health');
    await page.getByRole('button', { name: 'Fix everything' }).click();
    await page.getByText('Checking the repair helper').waitFor({ timeout: 10_000 });
    await page.getByText('./scripts/repair.sh').waitFor();
    await page.getByRole('button', { name: 'Fix again' }).waitFor();
    expect(started).toBe(1);
    expect(errors).toEqual([]);
  });

  it('live tv highlights: a live match shows the channel of yours that carries it, and pressing it plays', async () => {
    const now = Date.now();
    await page.route('**/api/live/playlists', r => r.request().method() === 'GET' ? r.fulfill(json({ playlists: [{ id: 'p', name: 'Test', url: 'http://x/list.m3u' }] })) : r.continue());
    await page.route('**/api/live/channels', r => r.fulfill(json({ channels: [{ id: '000000000001', name: 'Sky Sports F1', group: 'Sports', playlist: 'p' }], problems: [] })));
    await page.route('**/api/live/me', r => r.fulfill(json({ favorites: [], recent: [], dead: [] })));
    await page.route('**/api/live/highlights**', r => r.fulfill(json({ highlights: [], now })));
    await page.route('**/api/live/recordings', r => r.fulfill(json({ recordings: [] })));
    await page.route('**/api/live/highlights**', r => r.fulfill(json({ now, highlights: [
      { id: 'e1', title: 'Azerbaijan Grand Prix', sport: 'Motorsport', league: 'Formula 1', start: now - 600_000, end: now + 5_400_000, live: true, channels: [{ id: '000000000001', name: 'Sky Sports F1' }], elsewhere: [], score: 20 },
      { id: 'e2', title: 'Real Madrid vs Barcelona', sport: 'Soccer', league: 'La Liga', start: now + 7_200_000, end: now + 14_400_000, live: false, channels: [], elsewhere: ['DAZN'], score: 15 }
    ] })));
    await page.route('**/api/live/guide**', r => r.fulfill(json({ ready: true, now, programmes: {} })));
    await page.route('**/api/live/stream/**', r => r.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"offline in a test"}' }));
    await page.goto(base + '/live?v=channels');
    const panel = page.getByRole('region', { name: 'Highlights' });
    await panel.getByText('Azerbaijan Grand Prix').waitFor();
    await panel.getByText('Live now').waitFor();
    await panel.getByText(/On DAZN/).waitFor();
    await panel.getByRole('button', { name: 'Watch Azerbaijan Grand Prix on Sky Sports F1' }).click();
    await page.getByRole('region', { name: 'Playing Sky Sports F1' }).waitFor();
    expect(errors).toEqual([]);
  });

  it('live tv browse: India and category chips filter, dead channels hide until asked for, Space finds NASA', async () => {
    await page.route('**/api/live/playlists', r => r.request().method() === 'GET' ? r.fulfill(json({ playlists: [{ id: 'p', name: 'Test', url: 'http://x/list.m3u' }] })) : r.continue());
    await page.route('**/api/live/channels', r => r.fulfill(json({ channels: [
      { id: '000000000001', name: 'Aaj Tak', group: 'News', playlist: 'p', country: 'in', working: true, logo: 'http://127.0.0.1:9/missing.png' },
      { id: '000000000002', name: 'Kids Toons', group: 'Kids', playlist: 'p', country: 'us' },
      { id: '000000000003', name: 'Broken News', group: 'News', playlist: 'p', country: 'in' },
      { id: '000000000004', name: 'NASA TV', group: 'Science', playlist: 'p', country: 'us' }
    ], problems: [] })));
    await page.route('**/api/live/me', r => r.fulfill(json({ favorites: [], recent: [], dead: ['000000000003'] })));
    await page.route('**/api/live/highlights**', r => r.fulfill(json({ highlights: [], now: Date.now() })));
    await page.route('**/api/live/recordings', r => r.fulfill(json({ recordings: [] })));
    await page.route('**/api/live/guide**', r => r.fulfill(json({ ready: true, now: Date.now(), programmes: {} })));
    await page.goto(base + '/live?v=channels');
    const list = page.locator('.lv-list');
    await list.getByRole('button', { name: 'Watch Aaj Tak' }).waitFor();
    expect(await list.getByRole('button', { name: 'Watch Broken News' }).count()).toBe(0);
    await list.getByRole('img', { name: 'Working' }).waitFor();
    // The logo failed to load: the first letter shows instead.
    await list.locator('.lv-logo', { hasText: 'A' }).first().waitFor();
    await page.getByRole('tab', { name: 'India' }).click();
    expect(await list.getByRole('button', { name: 'Watch Kids Toons' }).count()).toBe(0);
    await list.getByRole('button', { name: 'Watch Aaj Tak' }).waitFor();
    await page.getByRole('switch', { name: 'Show channels that may not work' }).click();
    await list.getByRole('button', { name: 'Watch Broken News' }).waitFor();
    await page.getByRole('tab', { name: 'Everywhere' }).click();
    await page.getByRole('tab', { name: 'Kids', exact: true }).click();
    await list.getByRole('button', { name: 'Watch Kids Toons' }).waitFor();
    expect(await list.getByRole('button', { name: 'Watch Aaj Tak' }).count()).toBe(0);
    await page.getByRole('tab', { name: 'All', exact: true }).click();
    await page.getByRole('tab', { name: 'Space' }).click();
    await list.getByRole('button', { name: 'Watch NASA TV' }).waitFor();
    expect(errors).toEqual([]);
  });
});

describe('Videos (Invidious)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const video = { id: 'dQw4w9WgXcQ', title: 'A great video about virtuallyView', channel: 'A Channel', channelId: 'UC' + 'a'.repeat(22), durationSeconds: 213, views: 12_345, published: '2026-11-01T00:00:00Z' };
  const details = { ...video, likes: 10, hasStream: false, captions: [], chapters: [], related: [] };
  const state = (over: Record<string, unknown> = {}) => ({ position: 0, later: false, saved: null, video: null, subscribed: false, ...over });
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('says how to turn it on when the video service is off, and keeps local history reachable anyway', async () => {
    await page.route('**/api/videos/status', r => r.fulfill(json({ available: false })));
    await page.route('**/api/videos/history/me', r => r.fulfill(json({ history: [{ ...video, title: 'Watched earlier' }] })));
    await page.goto(base + '/videos');
    await page.getByText('Not turned on yet').waitFor();
    await page.getByText(/docker compose --profile invidious up -d/).waitFor();
    await page.getByRole('region', { name: 'History' }).getByRole('link', { name: 'Play Watched earlier' }).waitFor();
    expect(errors).toEqual([]);
  });

  it('searches, plays a video in an embedded player, and keeps it in history until removed', async () => {
    let history = [] as typeof video[];
    const watched: string[] = [];
    await page.route('**/api/videos/status', r => r.fulfill(json({ available: true })));
    await page.route('**/api/videos/search**', r => r.fulfill(json({ videos: [video] })));
    await page.route('**/api/videos/history/me', r => r.fulfill(json({ history })));
    await page.route(`**/api/videos/${video.id}`, r => r.fulfill(json({ video: details, embed: `http://invidious.local/embed/${video.id}?local=true`, stream: null, subscribed: false, library: null })));
    await page.route(`**/api/videos/${video.id}/state`, r => r.fulfill(json(state())));
    await page.route('**/api/videos/history/watched', r => { watched.push(r.request().postDataJSON().id); history = [video]; return r.fulfill(json({ ok: true })); });
    await page.route(`**/api/videos/history/${video.id}`, r => { history = []; return r.fulfill(json({ ok: true })); });
    await page.route('**/api/videos/*/thumbnail', r => r.fulfill({ status: 404 }));
    await page.goto(base + '/videos');
    await page.getByPlaceholder('Search YouTube').fill('virtuallyview');
    await page.getByRole('link', { name: `Play ${video.title}` }).click();
    // Its own page (a real, linkable URL), not a popup over the search results.
    await page.waitForURL(`**/videos/watch/${video.id}`);
    expect(await page.locator('.vd-player iframe').getAttribute('src')).toBe(`http://invidious.local/embed/${video.id}?local=true`);
    await page.waitForTimeout(150);
    expect(watched).toEqual([video.id]);
    await page.getByRole('button', { name: 'Back to Videos' }).click();
    await page.getByPlaceholder('Search YouTube').fill('');
    const rail = page.getByRole('region', { name: 'History' });
    await rail.getByRole('link', { name: `Play ${video.title}` }).waitFor();
    await rail.getByRole('button', { name: `Remove ${video.title} from history` }).click();
    await page.getByText('Videos you play are kept here').waitFor();
    expect(errors).toEqual([]);
  });

  it('subscribes to a channel from search, and its new uploads show up in the Subscriptions rail', async () => {
    const channel = { id: video.channelId, name: 'A Channel', subscribers: 12_000 };
    let subscribed = false;
    await page.route('**/api/videos/status', r => r.fulfill(json({ available: true })));
    await page.route('**/api/videos/search**', r => r.fulfill(json(r.request().url().includes('type=channel') ? { channels: [channel] } : { videos: [] })));
    await page.route('**/api/videos/subscriptions', r => {
      if (r.request().method() === 'POST') { expect(r.request().postDataJSON()).toEqual({ id: channel.id }); subscribed = true; return r.fulfill(json({ ok: true, channel })); }
      return r.fulfill(json({ channels: subscribed ? [channel] : [] }));
    });
    await page.route('**/api/videos/feed', r => r.fulfill(json(subscribed ? { videos: [{ ...video, title: 'Brand new upload' }], failed: 0, channels: 1 } : { videos: [], failed: 0, channels: 0 })));
    await page.route('**/api/videos/*/thumbnail', r => r.fulfill({ status: 404 }));
    await page.goto(base + '/videos');
    await page.getByText('Subscribe to channels to see their new videos here.').waitFor();
    await page.getByPlaceholder('Search YouTube').fill('a channel');
    await page.getByRole('radio', { name: 'Channels' }).click();
    await page.getByRole('button', { name: 'Subscribe to A Channel' }).click();
    await page.getByRole('button', { name: 'Unsubscribe from A Channel' }).waitFor();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.getByRole('region', { name: 'Subscriptions' }).getByRole('link', { name: 'Play Brand new upload' }).waitFor();
    await page.getByRole('region', { name: 'Your channels' }).getByRole('link', { name: /A Channel/ }).waitFor();
    expect(errors).toEqual([]);
  });

  it('saves a video to the library with progress, plays the saved copy, and deleting it removes it', async () => {
    let saved: Record<string, unknown> | null = null;
    let polls = 0;
    let deleted = false;
    await page.route('**/api/videos/status', r => r.fulfill(json({ available: true })));
    await page.route(`**/api/videos/${video.id}`, r => r.fulfill(json({ video: details, embed: `http://invidious.local/embed/${video.id}?local=true`, stream: null, subscribed: false, library: { id: 'radarr-1', title: 'Film', href: '/movies/radarr-1' } })));
    await page.route(`**/api/videos/${video.id}/state`, r => {
      if (saved && saved.status === 'downloading' && ++polls > 0) saved = { status: 'ready', percent: 100, sizeBytes: 1000 };
      return r.fulfill(json(state({ saved })));
    });
    await page.route('**/api/videos/history/watched', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/videos/progress', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/videos/saved', r => {
      if (r.request().method() === 'POST') { saved = { status: 'downloading', percent: 40 }; return r.fulfill(json({ ok: true, saved })); }
      return r.fulfill(json({ videos: saved ? [{ ...video, saved }] : [] }));
    });
    await page.route(`**/api/videos/saved/${video.id}`, r => { deleted = true; saved = null; return r.fulfill(json({ ok: true, removedFile: true })); });
    await page.route(`**/api/videos/saved/${video.id}/file`, r => r.fulfill({ status: 404 }));
    await page.route('**/api/videos/*/thumbnail', r => r.fulfill({ status: 404 }));
    await page.goto(base + `/videos/watch/${video.id}`);
    // A link to the film the video is about.
    expect(await page.getByRole('link', { name: 'In your library' }).getAttribute('href')).toBe('/movies/radarr-1');
    await page.getByRole('button', { name: 'Save to library' }).click();
    await page.getByRole('button', { name: /Stop saving/ }).waitFor();
    await page.getByRole('button', { name: 'Delete saved copy' }).waitFor({ timeout: 8000 });
    await page.reload();
    await page.waitForFunction(id => document.querySelector('.vd-player video')?.getAttribute('src') === `/api/videos/saved/${id}/file`, video.id);
    await page.getByText('Playing your saved copy').waitFor();
    await page.goto(base + '/videos');
    await page.getByRole('region', { name: 'Saved' }).getByRole('link', { name: `Play ${video.title}` }).waitFor();
    page.once('dialog', d => void d.accept());
    await page.getByRole('region', { name: 'Saved' }).getByRole('button', { name: `Remove ${video.title} from Saved` }).click();
    await page.getByRole('region', { name: 'Saved' }).waitFor({ state: 'detached' });
    expect(deleted).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe('Videos in HD', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const video = { id: 'aqz-KE-bpKQ', title: 'An HD video', channel: 'A Channel', channelId: 'UC' + 'b'.repeat(22), durationSeconds: 635, views: 5, published: '2026-11-01T00:00:00Z' };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('plays the joined HD stream in the app player and offers Auto, 1080p, 720p, 480p and 360p', async () => {
    const hd: string[] = [];
    await page.route('**/api/videos/status', r => r.fulfill(json({ available: true })));
    await page.route(`**/api/videos/${video.id}`, r => r.fulfill(json({
      video: { ...video, likes: 0, hasStream: true, hdHeights: [1080, 720, 480, 360, 240], captions: [], chapters: [], related: [] },
      embed: `http://invidious.local/embed/${video.id}?local=true`, stream: `http://invidious.local/latest_version?id=${video.id}&itag=18`, subscribed: false, library: null
    })));
    await page.route(`**/api/videos/${video.id}/state`, r => r.fulfill(json({ position: 0, later: false, saved: null, video: null, subscribed: false })));
    await page.route('**/api/videos/history/watched', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/videos/progress', r => r.fulfill(json({ ok: true })));
    // Held open: the player waits for data instead of failing over to the embedded player.
    await page.route(`**/api/videos/${video.id}/hd**`, r => { hd.push(r.request().url()); return new Promise(() => undefined); });
    await page.goto(base + `/videos/watch/${video.id}`);
    await page.waitForFunction(() => /\/hd\?auto=\d+&start=0/.test(document.querySelector('.vd-player video')?.getAttribute('src') ?? ''));
    expect(await page.getByRole('button', { name: 'Higher quality' }).count()).toBe(0);
    await page.locator('.vd-player').getByRole('button', { name: 'Settings' }).click();
    const items = await page.locator('.vp-menu--settings .vp-menu-item').allInnerTexts();
    expect(items.slice(0, 5)).toEqual(['Auto', '1080p', '720p', '480p', '360p']);
    await page.getByRole('menuitem', { name: '480p' }).click();
    await page.waitForFunction(() => /height=480/.test(document.querySelector('.vd-player video')?.getAttribute('src') ?? ''));
    expect(await page.locator('.vd-player iframe').count()).toBe(0);
    expect(errors).toEqual([]);
  });
});

describe('New for You home rail', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const show = { id: 'sonarr-901', title: 'Newly Aired Show', type: 'series', year: 2026, status: 'available', artwork: {}, href: '/series/sonarr-901' };
  const dashboard = (rails: unknown[]) => ({ hero: null, heroCandidates: [], rails });

  it('shows a New for You rail on home when a followed show got something new, and hides it when nothing did', async () => {
    await page.route('**/api/dashboard', r => r.fulfill(json(dashboard([{ id: 'new-for-you', title: 'New for You', items: [show] }]))));
    await page.goto(base + '/');
    await page.locator('section.rail[aria-label="New for You"] .media-card[aria-label="Newly Aired Show"]').waitFor();
    expect(await page.locator('a[href="/series/sonarr-901"]').count()).toBeGreaterThan(0);

    await page.unroute('**/api/dashboard');
    await page.route('**/api/dashboard', r => r.fulfill(json(dashboard([]))));
    await page.goto(base + '/');
    await page.locator('.home main.page').waitFor();
    expect(await page.locator('section.rail[aria-label="New for You"]').count()).toBe(0);
    await page.unroute('**/api/dashboard');
    expect(errors).toEqual([]);
  });
});

describe('install as an app and voice search', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // A stand-in for the browser's speech recognizer. The test drives it by calling its handlers directly.
  const fakeRecognizer = () => {
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() { (window as unknown as { __fakeRec: unknown }).__fakeRec = this; }
      start() { (window as unknown as { __fakeRecStarted: boolean }).__fakeRecStarted = true; }
      stop() { this.onend?.(); }
      abort() { /* nothing to stop in the fake */ }
    }
    const define = (name: string, value: unknown) => Object.defineProperty(window, name, { value, configurable: true, writable: true });
    define('SpeechRecognition', FakeRecognition);
    define('webkitSpeechRecognition', FakeRecognition);
  };
  const noRecognizer = () => {
    Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true, writable: true });
  };

  it('links the install manifest, and the manifest is valid JSON with the app name', async () => {
    await page.goto(base + '/');
    await page.waitForSelector('link[rel="manifest"]', { state: 'attached' });
    expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/manifest.webmanifest');
    expect(await page.locator('meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content')).toBe('black-translucent');
    const res = await ctx.request.get(`${base}/manifest.webmanifest`);
    expect(res.status()).toBe(200);
    const manifest = await res.json();
    expect(manifest.name).toBe('virtuallyView');
    expect(manifest.display).toBe('standalone');
  });

  it('hides the mic when the browser has no speech recognition', async () => {
    const p = await ctx.newPage();
    await p.addInitScript(noRecognizer);
    await p.goto(base + '/search');
    await p.waitForSelector('.search-input');
    expect(await p.locator('.voice-mic').count()).toBe(0);
    await p.close();
  });

  it('shows the mic, shows the words heard, and runs the search when speech ends', async () => {
    const p = await ctx.newPage();
    await p.addInitScript(fakeRecognizer);
    const searched: string[] = [];
    await p.route('**/api/search/everything**', r => {
      searched.push(new URL(r.request().url()).searchParams.get('q') ?? '');
      return r.fulfill(streamedSearch({ library: { library: [] } }));
    });
    await p.route('**/api/search/suggestions**', r => r.fulfill(json({ suggestions: [] })));
    await p.goto(base + '/search');
    const mic = p.getByRole('button', { name: 'Search by voice' });
    await mic.waitFor();
    await mic.click();
    await p.getByRole('button', { name: 'Stop voice search' }).waitFor();
    await p.evaluate(() => {
      const r = (window as unknown as { __fakeRec: { onresult: (e: unknown) => void } }).__fakeRec;
      r.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'the mat' } }] });
    });
    await p.locator('.voice-live', { hasText: 'the mat' }).waitFor();
    await p.evaluate(() => {
      const r = (window as unknown as { __fakeRec: { onresult: (e: unknown) => void; onend: () => void } }).__fakeRec;
      r.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'the matrix' } }] });
      r.onend();
    });
    await p.waitForFunction(() => document.querySelector<HTMLInputElement>('.search-input')?.value === 'the matrix');
    await p.waitForFunction(() => !document.querySelector('.voice-live'));
    await p.waitForTimeout(200);
    expect(searched).toContain('the matrix');
    await p.close();
  });

  it('tells the viewer in plain words when the microphone is blocked', async () => {
    const p = await ctx.newPage();
    await p.addInitScript(fakeRecognizer);
    await p.goto(base + '/search');
    await p.getByRole('button', { name: 'Search by voice' }).click();
    await p.waitForFunction(() => (window as unknown as { __fakeRecStarted?: boolean }).__fakeRecStarted === true);
    await p.evaluate(() => {
      const r = (window as unknown as { __fakeRec: { onerror: (e: unknown) => void; onend: () => void } }).__fakeRec;
      r.onerror({ error: 'not-allowed' });
      r.onend();
    });
    await p.getByText(/Microphone access is blocked/).waitFor();
    expect(await p.locator('.search-input').inputValue()).toBe('');
    await p.close();
  });
});

describe('player: subtitle style, who is on screen, and recaps', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

  it('sets the subtitle size, lists the film cast in the Info panel, and shows a catch-up', async () => {
    await page.route('**/api/movies/radarr-520', r => r.fulfill(json({ id: 'radarr-520', title: 'Cast Reel', year: 2001, overview: 'A short test film.', status: 'available' })));
    await page.route('**/api/movies/radarr-520/cast', r => r.fulfill(json({ mediaId: 'radarr-520', title: 'Cast Reel', source: 'test', cast: [{ name: 'Ada Test', role: 'Pilot', photo: '' }, { name: 'Ben Mock', role: 'Navigator' }] })));
    await page.route('**/api/recap/movie/radarr-520**', r => r.fulfill(json({ available: true, bullets: ['The pilot leaves port.', 'A storm forms.'] })));
    await page.route('**/api/stream/radarr-520/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 100 })));
    await page.route('**/api/progress/movie/radarr-520', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/radarr-520/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/stream/radarr-520', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: '' }));

    await page.goto(base + '/movies/radarr-520/play');
    await page.waitForSelector('.vp-heading');

    await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Large', exact: true }).click();
    expect(await page.locator('.vp').getAttribute('data-sub-size')).toBe('large');

    await page.getByRole('button', { name: 'Info', exact: true }).click();
    await page.getByRole('link', { name: /Ada Test/ }).waitFor();
    expect(await page.locator('.vp-cast').innerText()).toContain('Ben Mock');
    await page.getByRole('button', { name: 'Catch me up' }).click();
    await page.getByText('The pilot leaves port.').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.vp-info').waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });

  it('shows the episode cast and a Previously on recap for an episode', async () => {
    const episode = { id: 'ep-520a', seriesId: 'sonarr-520', seasonNumber: 1, episodeNumber: 1, title: 'Pilot Night', overview: 'The crew takes off.', hasFile: true };
    await page.route('**/api/series/sonarr-520', r => r.fulfill(json({ id: 'sonarr-520', title: 'Recap Show', overview: 'A show about a crew.', status: 'available' })));
    await page.route('**/api/series/sonarr-520/episodes', r => r.fulfill(json({ episodes: [episode] })));
    await page.route('**/api/series/sonarr-520/cast', r => r.fulfill(json({ cast: [{ name: 'Cara Series', role: 'Captain' }] })));
    await page.route('**/api/recap/episode/ep-520a**', r => r.fulfill(json({ available: true, bullets: ['The crew wakes early.'] })));
    await page.route('**/api/stream/episode/ep-520a/info', r => r.fulfill(json({ playable: true, transcodingAvailable: false, durationSeconds: 100 })));
    await page.route('**/api/progress/episode/ep-520a', r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route('**/api/stream/episode/ep-520a/subtitles', r => r.fulfill(json({ subtitles: [] })));
    await page.route('**/api/stream/episode/ep-520a', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: '' }));

    await page.goto(base + '/series/sonarr-520/watch/ep-520a');
    await page.waitForSelector('.vp-heading');
    await page.getByRole('button', { name: 'Info', exact: true }).click();
    await page.getByRole('link', { name: /Cara Series/ }).waitFor();
    expect(await page.locator('.vp-info').innerText()).toContain('The crew takes off.');
    await page.getByRole('button', { name: 'Recap', exact: true }).click();
    await page.getByText('The crew wakes early.').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('personal home page', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  // Waits until the button with this accessible name shows the wanted aria-pressed value.
  const waitPressed = (name: string, value: 'true' | 'false') => page.waitForFunction(
    ([n, v]) => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === n)?.getAttribute('aria-pressed') === v,
    [name, value]
  );

  it('thumbs up and down toggle, and pressing the lit one again clears it', async () => {
    const movie = { id: 'radarr-801', title: 'Thumbed Film', type: 'movie', status: 'available', year: 2020, genres: ['Drama'], artwork: {}, myThumb: 0, ratings: { imdb: { value: 7.4 }, rottenTomatoes: { value: 92 }, tmdb: { value: 0 } } };
    let stored = 0;
    const posted: number[] = [];
    await page.route('**/api/movies/radarr-801', r => r.fulfill(json({ ...movie, myThumb: stored })));
    await page.route('**/api/ratings/movie/radarr-801', r => {
      const thumb = r.request().postDataJSON().thumb as number;
      posted.push(thumb);
      stored = thumb;
      return r.fulfill(json({ mediaType: 'movie', mediaId: 'radarr-801', thumb }));
    });
    await page.goto(base + '/movies/radarr-801');
    await page.getByRole('button', { name: 'Thumbs up' }).waitFor();
    // Scores with a value show as chips; a zero score is left out.
    await page.locator('.score-chip', { hasText: 'IMDb 7.4' }).waitFor();
    expect(await page.locator('.score-chip', { hasText: 'Rotten Tomatoes 92%' }).count()).toBe(1);
    expect(await page.locator('.score-chip', { hasText: 'TMDB' }).count()).toBe(0);

    await page.getByRole('button', { name: 'Thumbs up' }).click();
    await waitPressed('Thumbs up', 'true');
    await page.getByRole('button', { name: 'Thumbs up' }).click();
    await waitPressed('Thumbs up', 'false');
    await page.getByRole('button', { name: 'Thumbs down' }).click();
    await waitPressed('Thumbs down', 'true');
    await waitPressed('Thumbs up', 'false');
    expect(posted).toEqual([1, 0, -1]);
    expect(errors).toEqual([]);
  });

  it('Edit home hides a rail and the rail disappears from the page', async () => {
    const card = (id: string, title: string) => ({ id, title, type: 'movie', status: 'available', artwork: {}, genres: [] });
    const dashboard = {
      hero: null,
      heroCandidates: [{ ...card('radarr-820', 'Edit Home Hero'), tagline: 'A tagline', inLibrary: true }],
      rails: [
        { id: 'recent', title: 'Recently Added', items: [card('radarr-821', 'Fresh Film')] },
        { id: 'trending-movies', title: 'Trending Movies', items: [card('radarr-822', 'Popular Film')] }
      ]
    };
    let layout: Array<{ id: string; hidden: boolean; position: number }> | null = null;
    await page.route('**/api/dashboard', r => r.fulfill(json(dashboard)));
    await page.route('**/api/home-layout', async r => {
      if (r.request().method() === 'PUT') {
        layout = r.request().postDataJSON().rails;
        return r.fulfill(json({ rails: layout }));
      }
      return r.fulfill(json({ rails: layout ?? [] }));
    });
    await page.goto(base + '/');
    await page.getByRole('region', { name: 'Trending Movies' }).waitFor();

    await page.getByRole('button', { name: 'Edit home', exact: true }).click();
    await page.getByRole('switch', { name: 'Show Trending Movies on home' }).click();
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Show Trending Movies on home"]')?.getAttribute('aria-checked') === 'false');
    await page.keyboard.press('Escape');
    await page.getByRole('region', { name: 'Trending Movies' }).waitFor({ state: 'detached' });
    expect(await page.getByRole('region', { name: 'Recently Added' }).count()).toBe(1);
    expect(layout).toEqual([
      { id: 'recent', hidden: false, position: 0 },
      { id: 'trending-movies', hidden: true, position: 1 }
    ]);
    expect(errors).toEqual([]);
  });
});

describe('music discovery: prompted playlists and Made for you', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const svg = { status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' };
  const track = (trackId: string, title: string) => ({ trackId, title, artistId: 'lidarr-1', artistTitle: 'Night Owls', albumId: 'album-1', albumTitle: 'An Album', cover: '/c1.svg', durationMs: 200_000, genre: 'Synthwave' });
  const tracks = [track('11', 'Midnight Highway'), track('12', 'Neon Drive'), track('13', 'Slow Heart')];
  const mixes = [
    { id: 'favourites', name: 'Your favourites', blurb: 'What you played most lately.', week: '2026-W44', tracks, covers: ['/c1.svg', '/c2.svg'] },
    { id: 'deep-cuts', name: 'Deep cuts', blurb: 'Tracks you have not heard yet.', week: '2026-W44', tracks: tracks.slice(0, 2), covers: ['/c1.svg'] }
  ];

  it('makes a playlist from the library for a described mood, and shows the Made for you row', async () => {
    let asked = '';
    await page.route('**/c1.svg', r => r.fulfill(svg));
    await page.route('**/c2.svg', r => r.fulfill(svg));
    await page.route('**/api/music/mixes', r => r.fulfill(json({ week: '2026-W44', mixes })));
    await page.route('**/api/music/playlist-prompt', r => {
      asked = (r.request().postDataJSON() as { prompt: string }).prompt;
      return r.fulfill(json({ source: 'assistant', assistant: 'on', name: 'Late drive', tracks }));
    });
    await page.goto(base + '/music');
    await page.getByLabel('Describe a playlist').fill('late-night drive, no ballads');
    await page.getByRole('button', { name: 'Make playlist' }).click();
    await page.locator('.pp-track').first().waitFor();
    expect(asked).toBe('late-night drive, no ballads');
    expect(await page.locator('.pp-track-title').allInnerTexts()).toEqual(['Midnight Highway', 'Neon Drive', 'Slow Heart']);
    expect(await page.getByRole('button', { name: 'Save as playlist' }).count()).toBe(1);

    await page.getByRole('heading', { name: 'Made for you' }).waitFor();
    expect(await page.getByRole('button', { name: /^Play (Your favourites|Deep cuts)$/ }).count()).toBe(2);
    expect(await page.locator('.mix-card').first().locator('.mix-cover img').count()).toBe(2);
    expect(errors).toEqual([]);
  });

  it('says the assistant is off and still offers keyword matches', async () => {
    await page.route('**/api/music/mixes', r => r.fulfill(json({ week: '2026-W44', mixes: [], message: 'Mixes need a few plays first.' })));
    await page.route('**/api/music/playlist-prompt', r => r.fulfill(json({
      source: 'keywords', assistant: 'off', name: 'rain songs',
      message: 'Prompted playlists need the assistant, which is switched off right now.', tracks: tracks.slice(0, 1)
    })));
    await page.goto(base + '/music');
    await page.getByLabel('Describe a playlist').fill('rain songs');
    await page.getByRole('button', { name: 'Make playlist' }).click();
    await page.getByText('Prompted playlists need the assistant, which is switched off right now.').waitFor();
    expect(await page.locator('.pp-track').count()).toBe(1);
    await page.getByText('Mixes need a few plays first.').waitFor();
    expect(errors).toEqual([]);
  });
});

describe('profiles and Kids mode (mocked APIs)', () => {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const parent = { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } };
  const sam = { id: 'u-sam', username: 'Sam', role: 'user', createdAt: '2026-01-02T00:00:00.000Z', shown: true, isKid: false, hasPin: true, profileAvatar: { color: '#43a047', emoji: '🦊' } };
  const ava = { id: 'u-ava', username: 'Ava', role: 'user', createdAt: '2026-01-03T00:00:00.000Z', shown: true, isKid: true, maxRating: 'PG', hasPin: false, profileAvatar: { color: '#fb8c00', emoji: '🐻' } };
  const picker = [parent, sam, ava].map(u => ({ id: u.id, name: u.username, avatar: u.profileAvatar, hasPin: u.hasPin, isKid: u.isKid }));
  const family = { id: 'radarr-7', title: 'Paddington', type: 'movie', year: 2014, certification: 'PG', artwork: {} };

  /** Every API answers with an empty object unless a test replaces it below. */
  const mockApis = async (me: typeof parent) => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: me })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/profiles', r => r.fulfill(json({ profiles: picker, currentId: me.id })));
  };

  afterEach(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  it("the picker shows the household, and a profile with a PIN opens the PIN pad", async () => {
    await mockApis(parent);
    const attempts: string[] = [];
    await page.route('**/api/profiles/switch', r => {
      const body = r.request().postDataJSON() as { id: string; pin?: string };
      attempts.push(`${body.id}:${body.pin ?? ''}`);
      if (body.pin === '1234') return r.fulfill(json({ message: 'That PIN is not right. Try again.', needs: 'pin', attemptsLeft: 4 }, 403));
      return r.fulfill(json({ message: 'Enter the PIN for this profile.', needs: 'pin' }, 403));
    });
    await page.goto(base + '/profiles');
    await page.getByRole('heading', { name: /who.s watching/i }).waitFor();
    expect(await page.getByRole('button', { name: /^Parent/ }).count()).toBe(1);
    expect(await page.getByRole('button', { name: /^Ava, Kids profile/ }).count()).toBe(1);
    // The lock icon marks the profile with a PIN.
    await page.getByRole('button', { name: /^Sam, PIN needed/ }).click();
    await page.getByRole('dialog', { name: 'Unlock Sam' }).waitFor();
    // Keyboard digits fill the PIN; the fourth digit sends it.
    for (const digit of ['1', '2', '3', '4']) await page.keyboard.press(digit);
    await page.getByRole('alert').filter({ hasText: /not right/ }).waitFor();
    expect(attempts).toEqual(['u-sam:', 'u-sam:1234']);
    // The on-screen keys work too.
    await page.getByRole('button', { name: 'Digit 9' }).click();
    expect(await page.getByRole('dialog').getByRole('button', { name: 'Digit 9' }).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  });

  it('a Kids profile gets its own home and no Requests or Downloads in the navigation', async () => {
    await mockApis(ava);
    await page.route('**/api/dashboard', r => r.fulfill(json({
      kids: true,
      hero: null,
      heroCandidates: [],
      rails: [
        { id: 'family', title: 'Family Favorites', items: [family] },
        { id: 'my-list', title: 'My List', items: [{ ...family, id: 'radarr-8', title: 'Frozen' }] }
      ]
    })));
    await page.goto(base + '/');
    await page.getByRole('heading', { name: 'What do you want to watch?' }).waitFor();
    expect(await page.locator('.kids-tile').count()).toBe(2);
    expect(await page.evaluate(() => document.documentElement.classList.contains('kids'))).toBe(true);
    // The bright top bar is on, and the grown-up pages are gone from the menus.
    expect(await page.locator('.nav').getByText('Requests', { exact: true }).count()).toBe(0);
    expect(await page.locator('.nav').getByText('Downloads', { exact: true }).count()).toBe(0);
    expect(await page.getByRole('menuitem', { name: 'Switch profile' }).count()).toBe(0);
    await page.locator('.user-menu-button').click();
    expect(await page.getByRole('menuitem', { name: 'Switch profile' }).count()).toBe(1);
    await page.keyboard.press('Escape');
  });

  it('a Kids profile never asks for grown-up data and gets no links that bounce back to Home', async () => {
    await mockApis(ava);
    const asked: string[] = [];
    const watch = (r: { url: () => string }) => { if (/\/api\/(downloads|requests|onboarding)(\?|$)/.test(r.url())) asked.push(new URL(r.url()).pathname); };
    page.on('request', watch);
    // Nothing in the library at this rating.
    await page.route('**/api/dashboard', r => r.fulfill(json({ kids: true, hero: null, heroCandidates: [], rails: [{ id: 'family', title: 'Family Favorites', items: [] }] })));
    await page.route('**/api/auth/sessions', r => r.fulfill(json({ sessions: [] })));
    await page.goto(base + '/');
    // Say so, instead of a "Family Favorites" heading with nothing under it.
    await page.getByText('Nothing to watch yet').waitFor();
    expect(await page.getByRole('heading', { name: 'Family Favorites' }).count()).toBe(0);
    expect(await page.locator('.app-footer a').count()).toBe(0);
    await page.goto(base + '/account');
    await page.getByRole('heading', { name: 'Account' }).waitFor();
    expect(await page.getByRole('link', { name: /Appearance/ }).count()).toBe(0);
    expect(await page.getByRole('link', { name: /My requests/ }).count()).toBe(0);
    await page.waitForTimeout(1000);
    page.off('request', watch);
    expect(asked).toEqual([]);
  });
});

describe('For you rail and the opening profile picker (mocked APIs)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const me = { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } };
  const profile = (id: string, name: string) => ({ id, name, avatar: me.profileAvatar, hasPin: false, isKid: false });
  const forYou = { id: 'for-you', title: 'For you', kind: 'foryou', items: [
    { id: 'radarr-1', title: 'Heat', type: 'movie', artwork: {}, reason: 'Because you watched Collateral' },
    { id: 'lidarr-2', title: 'Daft Punk', type: 'artist', artwork: {}, reason: 'More from Daft Punk' },
    { id: 'abcdefghijk', title: 'Cool Video', type: 'video', artwork: {}, href: '/videos/watch/abcdefghijk', reason: 'New from Some Channel' }
  ] };

  const open = async (profiles: ReturnType<typeof profile>[]) => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: me })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/profiles', r => r.fulfill(json({ profiles, currentId: 'u-sam' })));
    await page.route('**/api/dashboard', r => r.fulfill(json({ hero: null, heroCandidates: [], rails: [forYou] })));
    await page.addInitScript(() => { try { sessionStorage.removeItem('vv-profile-picked'); } catch { /* sandboxed frame */ } });
    await page.goto(base + '/');
  };
  afterEach(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    // The clearing script outlives the test: put the flag back for the tests after this one.
    await page.addInitScript(() => { try { sessionStorage.setItem('vv-profile-picked', '1'); } catch { /* sandboxed frame */ } });
  });

  it('mixes movies, music and videos with a type badge and a reason on each card', async () => {
    await open([profile('u-parent', 'Parent')]);
    await page.getByRole('region', { name: 'For you' }).waitFor();
    const cards = page.getByRole('region', { name: 'For you' }).locator('.media-card');
    expect(await cards.count()).toBe(3);
    expect(await cards.allTextContents()).toEqual([
      expect.stringContaining('MovieHeatBecause you watched Collateral'),
      expect.stringContaining('MusicDaft PunkMore from Daft Punk'),
      expect.stringContaining('VideoCool VideoNew from Some Channel')
    ]);
    expect(await page.locator('a[href="/videos/watch/abcdefghijk"]').count()).toBe(1);
  });

  it('asks who is watching on open with two profiles, focus on the last-used one, but never with one', async () => {
    await open([profile('u-parent', 'Parent'), profile('u-sam', 'Sam')]);
    await page.getByRole('heading', { name: /who.s watching/i }).waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toMatch(/^Sam/);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await open([profile('u-parent', 'Parent')]);
    await page.getByRole('region', { name: 'For you' }).waitFor();
    expect(await page.getByRole('heading', { name: /who.s watching/i }).count()).toBe(0);
    // A shared link opens where it points, even with two profiles.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await open([profile('u-parent', 'Parent'), profile('u-sam', 'Sam')]);
    await page.goto(base + '/movies');
    await page.evaluate(() => sessionStorage.removeItem('vv-profile-picked'));
    await page.goto(base + '/movies');
    await page.waitForTimeout(800);
    expect(new URL(page.url()).pathname).toBe('/movies');
  });
});

describe('listen together and play on another device', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const queue = [
    { track: { id: 9001, title: 'Opening Song', durationMs: 200000 }, artistTitle: 'The Testers', albumTitle: 'Demo' },
    { track: { id: 9002, title: 'Second Song', durationMs: 180000 }, artistTitle: 'The Testers', albumTitle: 'Demo' }
  ];

  it('starts a listening session that shows a code and who is listening', async () => {
    const now = Date.now();
    const view = { code: 'TOGTH1', host: 'owner', everyoneControl: false, members: [{ userId: 'owner', name: 'owner', host: true }], queue, index: 0, playing: true, position: 0, updatedAt: now, seq: 1, serverNow: now, you: 'owner', youAreHost: true, canControl: true, canAdd: true };
    let started: { index: number; playing: boolean; queue: unknown[] } | null = null;
    await page.route('**/api/listen', r => { started = r.request().postDataJSON(); return r.fulfill(json(view)); });
    await page.route('**/api/listen/TOGTH1/events*', r => r.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: state\ndata: ${JSON.stringify(view)}\n\n` }));
    await page.goto(base + '/');
    // A saved queue gives the player something to share, without any music library calls.
    await page.evaluate(q => localStorage.setItem('vv-music-session', JSON.stringify({ queue: q, index: 0, time: 0, at: Date.now(), shuffle: false })), queue);
    await page.goto(base + '/');
    await page.getByRole('region', { name: 'Music player' }).waitFor();
    await page.getByRole('button', { name: 'Open Now Playing' }).first().click();
    await page.getByRole('tab', { name: 'Together' }).click();
    await page.getByRole('button', { name: 'Start listening together' }).click();
    await page.locator('.together-code strong').waitFor();
    expect(await page.locator('.together-code strong').innerText()).toBe('TOGTH1');
    await page.getByText('Listening now (1)').waitFor();
    await page.getByText('owner (you)').waitFor();
    expect(started).toMatchObject({ index: 0, playing: true });
    expect((started as unknown as { queue: unknown[] }).queue).toHaveLength(2);
  });

  it('lists another device of this account, and picking it shows Playing on that device', async () => {
    const commands: Array<Record<string, unknown>> = [];
    await page.route('**/api/devices', r => r.fulfill(json({ devices: [{ id: 'tv-living-1', name: 'TV browser', state: null }] })));
    await page.route('**/api/devices/tv-living-1/command', r => { commands.push(r.request().postDataJSON()); return r.fulfill(json({ ok: true })); });
    await page.getByRole('button', { name: 'Close Now Playing' }).click();
    await page.getByRole('button', { name: 'Devices' }).click();
    await page.getByRole('menuitem', { name: /TV browser/ }).click();
    await page.locator('.mp-remote').waitFor();
    expect(await page.locator('.mp-remote').innerText()).toContain('Playing on TV browser');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: 'load', index: 0, playing: true });
    expect((commands[0] as { queue: unknown[] }).queue).toHaveLength(2);
  });

  it('a guest joining by link is told to use Add to queue; a wrong code has a way back to Music', async () => {
    const now = Date.now();
    const guest = { code: 'GUEST1', host: 'owner', everyoneControl: false, members: [{ userId: 'owner', name: 'owner', host: true }, { userId: 'friend', name: 'friend', host: false }], queue, index: 0, playing: false, position: 0, updatedAt: now, seq: 1, serverNow: now, you: 'friend', youAreHost: false, canControl: false, canAdd: true };
    await page.route('**/api/listen/GUEST1/join', r => r.fulfill(json(guest)));
    await page.route('**/api/listen/GUEST1/events*', r => r.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: state\ndata: ${JSON.stringify(guest)}\n\n` }));
    await page.route('**/api/listen/GUEST1/leave', r => r.fulfill(json({ ok: true })));
    await page.route('**/api/listen/NOSUCH/join', r => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ message: 'That listening session has ended or the code is wrong.' }) }));
    // Leave the session the first test started, so this page joins only the one in its link.
    await page.evaluate(() => sessionStorage.removeItem('vv-listen-code'));
    await page.goto(base + '/music/together/GUEST1');
    await page.getByText('Listening now (2)').waitFor();
    expect(await page.locator('.together-help').innerText()).toContain('Add to queue');
    await page.getByRole('button', { name: 'Leave session' }).click();
    await page.goto(base + '/music/together/NOSUCH');
    await page.getByRole('alert').filter({ hasText: 'code is wrong' }).waitFor();
    await page.getByRole('button', { name: 'Music', exact: true }).click();
    await page.waitForURL(/\/music$/);
    await page.unroute('**/api/listen/GUEST1/**');
  });

  it('a cut session stream (opening another page by its address cuts it) reconnects while you are a member, and ends only when you are not', async () => {
    const now = Date.now();
    const view = { code: 'GUEST2', host: 'owner', everyoneControl: false, members: [{ userId: 'owner', name: 'owner', host: true }, { userId: 'friend', name: 'friend', host: false }], queue, index: 0, playing: false, position: 0, updatedAt: now, seq: 1, serverNow: now, you: 'friend', youAreHost: false, canControl: false, canAdd: true };
    let streams = 0, member = true;
    await page.route('**/api/listen/GUEST2/join', r => r.fulfill(json(view)));
    await page.route('**/api/listen/GUEST2', r => member ? r.fulfill(json(view)) : r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ message: 'That listening session has ended or the code is wrong.' }) }));
    await page.route('**/api/listen/GUEST2/events*', r => {
      streams++;
      if (streams === 1 || !member) return r.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: 300\nevent: state\ndata: ${JSON.stringify(view)}\n\n` });
    });
    await page.evaluate(() => sessionStorage.removeItem('vv-listen-code'));
    await page.goto(base + '/music/together/GUEST2');
    await page.getByText('Listening now (2)').waitFor();
    for (let i = 0; i < 50 && streams < 3; i++) await page.waitForTimeout(100);
    expect(streams).toBeGreaterThanOrEqual(3);
    expect(await page.getByText('The listening session has ended.').count()).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem('vv-listen-code'))).toBe('GUEST2');
    member = false;
    await page.getByText('The listening session has ended.').first().waitFor();
    expect(await page.evaluate(() => sessionStorage.getItem('vv-listen-code'))).toBeNull();
    await page.unroute('**/api/listen/GUEST2/**');
    await page.unroute('**/api/listen/GUEST2');
  });
});

describe('save to this device (offline downloads)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const film = { id: 'radarr-901', title: 'Offline Reel', year: 2001, type: 'movie', status: 'available', runtime: 90, certification: 'PG', artwork: {} };
  // A tiny stand-in for the converted MP4: the browser only needs bytes to store, not a playable film.
  const fakeMp4 = Buffer.from('fake mp4 bytes for the offline browser test');

  const mockSignedIn = async () => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
  };

  afterEach(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await ctx.setOffline(false);
  });

  it('a movie goes from Download, to preparing, to saving, to Saved', async () => {
    await mockSignedIn();
    await page.route('**/api/movies', r => r.fulfill(json([film])));
    await page.route('**/api/movies/radarr-901', r => r.fulfill(json(film)));
    let polls = 0;
    await page.route('**/api/offline/jobs/job901', r => {
      polls++;
      r.fulfill(json(polls < 2
        ? { jobId: 'job901', status: 'preparing', percent: 40, hasSubtitles: false }
        : { jobId: 'job901', status: 'ready', percent: 100, size: fakeMp4.length, hasSubtitles: false }));
    });
    await page.route('**/api/offline/file/job901', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: fakeMp4 }));

    let asked = '';
    await page.route('**/api/offline/prepare', r => { asked = r.request().postData() ?? ''; return r.fulfill(json({ jobId: 'job901', status: 'queued', percent: 0, hasSubtitles: false })); });

    await page.goto(base + '/movies/radarr-901');
    await page.getByRole('button', { name: 'Download Offline Reel to this device' }).click();
    // The quality picker shows a size guess for a 90 minute film (480p is about 580 MB) and Standard is the default.
    const picker = page.getByRole('group', { name: 'Choose quality' });
    await picker.getByRole('button', { name: /^Smaller \(480p, about 5\d\d MB\)$/ }).waitFor();
    await picker.getByRole('button', { name: /^High \(1080p, about/ }).waitFor();
    expect(await picker.getByRole('button', { name: /^Standard/ }).getAttribute('class')).toContain('btn-primary');
    await picker.getByRole('button', { name: /^Smaller/ }).click();
    await page.getByText('Preparing 40%').waitFor();
    await page.getByText('Saved ✓').waitFor();
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(asked).quality).toBe('small');
    // The choice is remembered for next time.
    expect(await page.evaluate(() => localStorage.getItem('vv-offline-quality'))).toBe('small');
  });

  it('the saved movie is listed on On this device', async () => {
    await mockSignedIn();
    await page.goto(base + '/offline');
    await page.getByRole('heading', { name: 'On this device' }).waitFor();
    await page.locator('.offline-title', { hasText: 'Offline Reel' }).waitFor();
    expect(await page.getByRole('button', { name: 'Play Offline Reel' }).count()).toBe(1);
  });

  it('the list still opens with no connection, from the device alone', async () => {
    await mockSignedIn();
    await page.goto(base + '/offline');
    await page.locator('.offline-title', { hasText: 'Offline Reel' }).waitFor();
    // With a service worker in control, the offline reload is served from the cached shell. Without one,
    // every API call is cut off and the page must still draw its list from the device.
    const controlled = await page.evaluate(() => !!navigator.serviceWorker?.controller);
    if (controlled) {
      await ctx.setOffline(true);
      await page.reload();
    } else {
      await page.route('**/api/**', r => r.abort());
      await page.goto(base + '/offline');
    }
    await page.locator('.offline-banner').waitFor();
    await page.locator('.offline-title', { hasText: 'Offline Reel' }).waitFor();
  });

  it('Delete removes the film from the device, after one more tap to confirm', async () => {
    await mockSignedIn();
    await page.goto(base + '/offline');
    await page.getByRole('button', { name: 'Delete Offline Reel' }).click();
    await page.getByText('Tap again to delete').waitFor();
    await page.getByRole('button', { name: 'Delete Offline Reel' }).click();
    await page.getByText('Nothing is saved yet.').waitFor();
    expect(await page.locator('.offline-title', { hasText: 'Offline Reel' }).count()).toBe(0);
  });
});

describe('downloading a whole season', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const show = { id: 'sonarr-7', title: 'Tiny Show', year: 2020, type: 'series', status: 'available', artwork: {}, seasons: [{ number: 1, episodes: 3, availableEpisodes: 3 }] };
  const episodes = [1, 2, 3].map(n => ({ id: `ep-${n}`, seriesId: 'sonarr-7', seasonNumber: 1, episodeNumber: n, title: `Pilot ${n}`, runtime: 30, hasFile: true, watched: false }));

  afterEach(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  it('asks for a quality, shows overall progress, and pauses and resumes', async () => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/series', r => r.fulfill(json([show])));
    await page.route('**/api/series/sonarr-7', r => r.fulfill(json(show)));
    await page.route('**/api/series/sonarr-7/cast', r => r.fulfill(json({ cast: [] })));
    await page.route('**/api/series/sonarr-7/episodes', r => r.fulfill(json({ seriesId: 'sonarr-7', episodes })));
    const asked: string[] = [];
    await page.route('**/api/offline/prepare', r => {
      const body = JSON.parse(r.request().postData() ?? '{}');
      asked.push(`${body.id}:${body.quality}`);
      return r.fulfill(json({ jobId: `job-${body.id}`, status: 'preparing', percent: 10, hasSubtitles: false }));
    });
    await page.route('**/api/offline/jobs/*', r => r.fulfill(json({ jobId: r.request().url().split('/').pop(), status: 'ready', percent: 100, size: 20, hasSubtitles: false })));
    await page.route('**/api/offline/file/*', r => r.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.from('tiny episode bytes') }));

    await page.goto(base + '/series/sonarr-7');
    await page.getByRole('button', { name: 'Download season 1' }).click();
    // Three 30 minute episodes: 480p is about 1.5 hours of video at the small bitrate.
    await page.getByRole('group', { name: 'Choose quality' }).getByRole('button', { name: /^Smaller \(480p, about \d+ MB\)$/ }).waitFor();
    await page.getByRole('group', { name: 'Choose quality' }).getByRole('button', { name: /^Standard/ }).click();
    await page.getByText(/^Saving 1 of 3/).waitFor();
    await page.getByRole('button', { name: 'Pause' }).click();
    await page.getByText('Paused at 1 of 3').waitFor();
    expect(asked).toEqual(['ep-1:standard']);
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.getByText('3 of 3 saved to this device').waitFor();
    expect(asked).toEqual(['ep-1:standard', 'ep-2:standard', 'ep-3:standard']);
    expect(await page.getByRole('progressbar', { name: 'Overall progress' }).getAttribute('aria-valuenow')).toBe('100');

    // Cleaned up so later tests start with an empty device.
    await page.goto(base + '/offline');
    await page.locator('.offline-title', { hasText: 'Pilot 1' }).waitFor();
    for (const n of [1, 2, 3]) {
      await page.getByRole('button', { name: `Delete Pilot ${n}` }).click();
      await page.getByRole('button', { name: `Delete Pilot ${n}` }).click();
    }
    await page.getByText('Nothing is saved yet.').waitFor();
  });
});

describe('remote control in TV mode', () => {
  const card = (id: string, title: string) => ({ id, title, type: 'movie', year: 2014, certification: 'PG', artwork: {} });
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? '');

  it('ArrowRight and ArrowDown move focus between home cards, and typing in search is left alone', async () => {
    // Drop the blanket mocks the earlier profile tests left behind; the real signed-in session stays.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route('**/api/dashboard', r => r.fulfill(json({
      kids: false,
      hero: null,
      heroCandidates: [],
      rails: [
        { id: 'first', title: 'Rail one', items: [card('m-1', 'First film'), card('m-2', 'Second film')] },
        { id: 'second', title: 'Rail two', items: [card('m-3', 'Third film')] }
      ]
    })));
    await page.goto(base + '/');
    await page.waitForFunction(() => document.querySelectorAll('a.media-card-link').length >= 3);
    await page.evaluate(() => document.documentElement.classList.add('tv'));

    await page.evaluate(() => (document.querySelectorAll('a.media-card-link')[0] as HTMLElement).focus());
    await page.keyboard.press('ArrowRight');
    expect(await focused()).toContain('Second film');
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toContain('Third film');

    // Search: reaching the box only highlights it (read-only, so a TV does not throw its keyboard up); OK opens it
    // for typing; left and right then move in the text, and down leaves the box instead of trapping the remote.
    await page.goto(base + '/search');
    await page.evaluate(() => document.documentElement.classList.add('tv'));
    const input = page.locator('input[type="search"]').first();
    // The page focused the box itself before the test turned TV mode on; arrive at it again the way a remote would.
    await input.evaluate(el => (el as HTMLInputElement).blur());
    await input.focus();
    expect(await input.evaluate(el => (el as HTMLInputElement).readOnly)).toBe(true);
    await page.keyboard.press('Enter');
    expect(await input.evaluate(el => (el as HTMLInputElement).readOnly)).toBe(false);
    await page.keyboard.type('arrow');
    await page.keyboard.press('ArrowLeft');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('type'))).toBe('search');
    await page.keyboard.press('ArrowDown');
    expect(await input.inputValue()).toBe('arrow');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('type'))).not.toBe('search');

    await page.evaluate(() => document.documentElement.classList.remove('tv'));
  });

  it('the "More" button on a title page is a normal remote target, and its open menu takes up and down', async () => {
    await page.route('**/api/movies/radarr-777', r => r.fulfill(json({ id: 'radarr-777', title: 'Remote Reel', status: 'available', year: 2020 })));
    await page.goto(base + '/movies/radarr-777');
    await page.getByRole('button', { name: 'More for this movie' }).waitFor();
    await page.evaluate(() => { document.documentElement.classList.add('tv'); (document.activeElement as HTMLElement | null)?.blur(); });
    // A fresh page: the first press already lands somewhere.
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    // From the control just before it in the action row, Right reaches the three-dots button.
    await page.evaluate(() => {
      const more = document.querySelector('.hero-actions .more')!;
      const before = [...document.querySelectorAll<HTMLElement>('.hero-actions button')].filter(b => !more.contains(b) && (b.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING));
      before[before.length - 1]!.focus();
    });
    await page.keyboard.press('ArrowRight');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('More for this movie');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.more-menu [role="menuitem"]');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('menuitem');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.documentElement.classList.remove('tv'));
    await page.unroute('**/api/movies/radarr-777');
  });

  it('Down with nothing below in reach turns most of a screen, not a 40 px nudge', async () => {
    await page.goto(base + '/diagnostics');
    await page.locator('main button').first().waitFor();
    await page.evaluate(() => {
      document.documentElement.classList.add('tv');
      // A long page of text under the last control, like Diagnostics on a real server.
      const text = document.createElement('div');
      text.style.height = '6000px';
      document.querySelector('main')!.append(text);
      window.scrollTo(0, 0);
      const controls = [...document.querySelectorAll<HTMLElement>('main a[href], main button')];
      controls[controls.length - 1]!.focus({ preventScroll: true });
    });
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
    await page.evaluate(() => document.documentElement.classList.remove('tv'));
  });
});

describe('films, the player and the remote (video walkthrough, mocked APIs)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const video = readFileSync(resolve(root, 'tests/browser/fixtures/tiny-20s.webm'));
  const serveVideo = (r: Route) => {
    const m = /bytes=(\d+)-(\d*)/.exec(r.request().headers()['range'] ?? '');
    const start = m ? Number(m[1]) : 0, end = m?.[2] ? Number(m[2]) : video.length - 1;
    return r.fulfill({ status: m ? 206 : 200, contentType: 'video/webm', headers: { 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${video.length}` } : {}) }, body: video.subarray(start, end + 1) });
  };
  const subs = [{ src: '/walk-subs/en.vtt', label: 'English', srclang: 'en' }];
  // A film whose file plays here as it is (unless `info` says otherwise). The catch-all for the file goes in first:
  // Playwright tries the newest route first.
  const mockFilm = async (id: string, info: Record<string, unknown> = {}, subtitles: unknown[] = []) => {
    await page.route(`**/api/stream/${id}/**`, serveVideo);
    await page.route(`**/api/stream/${id}`, serveVideo);
    await page.route(`**/api/movies/${id}`, r => r.fulfill(json({ id, title: 'Walk Film', status: 'available', streamUrl: `/api/stream/${id}` })));
    await page.route(`**/api/stream/${id}/info**`, r => r.fulfill(json({ playable: true, transcodingAvailable: true, durationSeconds: 20, container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 1920, height: 1080, reason: null, ...info })));
    await page.route(`**/api/progress/movie/${id}`, r => r.fulfill(json({ percent: 0, positionSeconds: 0 })));
    await page.route(`**/api/stream/${id}/subtitles`, r => r.fulfill(json({ subtitles })));
    await page.route(`**/api/stream/${id}/trickplay`, r => r.fulfill(json({ state: 'unavailable' })));
    await page.route('**/walk-subs/**', r => r.fulfill({ status: 200, contentType: 'text/vtt', body: 'WEBVTT\n\n' }));
  };
  const src = () => page.evaluate(() => document.querySelector('.vp video')?.getAttribute('src'));
  const showing = () => page.evaluate(() => [...document.querySelector('video')!.textTracks].filter(t => t.mode === 'showing').map(t => t.label));
  beforeEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('a film page previews only a file this browser plays as it is, loads none of it before Play, and names the file like the player', async () => {
    const fetched: string[] = [];
    const onRequest = (r: { url(): string }) => { if (/^\/api\/stream\/radarr-92[01]$/.test(new URL(r.url()).pathname)) fetched.push(r.url()); };
    page.on('request', onRequest);
    try {
      // HEVC with Dolby audio: the preview gave a black picture or no sound; Play converts it instead.
      await mockFilm('radarr-920', { playable: false, container: 'mkv', videoCodec: 'hevc', audioCodec: 'eac3', width: 1920, height: 816,
        audioTracks: [{ index: 0, codec: 'eac3', language: 'eng', title: '5.1 EAC3 Enlish 640kbs', channels: 6 }] });
      await page.goto(base + '/movies/radarr-920');
      const panel = page.locator('.media-info');
      await panel.waitFor();
      // 1920×816 is a widescreen 1080p film, not 720p; the audio reads as it does in the player, not as the raw tag.
      expect(await panel.innerText()).toContain('1080p');
      expect(await panel.innerText()).toContain('English · 5.1 · Dolby Digital Plus');
      expect(await panel.innerText()).not.toContain('Enlish');
      expect(await page.locator('.detail-trailer-embed').count()).toBe(0);

      await mockFilm('radarr-921');
      await page.goto(base + '/movies/radarr-921');
      await page.locator('.detail-trailer-embed video').waitFor({ state: 'attached' });
      expect(await page.locator('.detail-trailer-embed video').evaluate(v => (v as HTMLVideoElement).preload)).toBe('none');
      await page.waitForTimeout(800);
      expect(fetched).toEqual([]);
    } finally {
      page.off('request', onRequest);
    }
  });

  it('a film that is already downloading offers no Request, while one that is not does', async () => {
    await page.route('**/api/downloads', r => r.fulfill(json([{ id: 'q1', title: 'On.Its.Way.2026.1080p', progress: 30, status: 'downloading', mediaId: 'radarr-922', mediaType: 'movie' }])));
    await page.route('**/api/movies/radarr-923', r => r.fulfill(json({ id: 'radarr-923', title: 'Not Asked For', status: 'missing' })));
    await page.route('**/api/movies/radarr-922', r => r.fulfill(json({ id: 'radarr-922', title: 'On Its Way', status: 'missing' })));
    await page.goto(base + '/movies/radarr-923');
    await page.getByRole('button', { name: 'Request', exact: true }).waitFor();
    await page.goto(base + '/movies/radarr-922');
    await page.getByText('On Its Way').first().waitFor();
    await expect.poll(() => page.getByRole('button', { name: 'Request', exact: true }).count()).toBe(0);
  });

  it('Auto goes back to the file itself after a lower quality, and only audio in another language turns subtitles on', async () => {
    await page.goto(base + '/');
    await page.evaluate(() => { localStorage.setItem('vv-lite', 'off'); localStorage.removeItem('vv-subs'); });
    try {
      // Untagged audio is most often English: subtitles stay off.
      await mockFilm('radarr-924', { audioTracks: [{ index: 0, codec: 'opus', language: 'und', title: '', channels: 2 }] }, subs);
      await page.goto(base + '/movies/radarr-924/play');
      await page.waitForFunction(() => document.querySelector('video')?.textTracks.length === 1);
      expect(await src()).toBe('/api/stream/radarr-924');
      await page.waitForTimeout(500);
      expect(await showing()).toEqual([]);
      await page.click('[aria-label="Settings"]', { force: true });
      await page.getByRole('menuitem', { name: '480p' }).click();
      await page.waitForFunction(() => document.querySelector('.vp video')?.getAttribute('src')?.includes('/transcode'));
      await page.click('[aria-label="Settings"]', { force: true });
      await page.getByRole('menuitem', { name: 'Auto (original)' }).click();
      await page.waitForFunction(() => document.querySelector('.vp video')?.getAttribute('src') === '/api/stream/radarr-924');

      // Hindi audio: English subtitles come on by themselves.
      await mockFilm('radarr-925', { audioTracks: [{ index: 0, codec: 'opus', language: 'hin', title: '', channels: 2 }] }, subs);
      await page.goto(base + '/movies/radarr-925/play');
      await page.waitForFunction(() => [...(document.querySelector('video')?.textTracks ?? [])].some(t => t.mode === 'showing'));
      expect(await showing()).toEqual(['English']);
    } finally {
      await page.evaluate(() => localStorage.removeItem('vv-lite'));
    }
  });

  it('Watch together keeps "Play from the start", and so does Leave; a party code that is gone has a way back', async () => {
    await mockFilm('radarr-926');
    await page.goto(base + '/movies/radarr-926/play?from=start');
    await page.getByRole('button', { name: 'Watch together' }).click();
    await page.waitForURL(/\?from=start&party=[0-9A-F]{6}$/);
    await page.getByRole('button', { name: 'Leave' }).click();
    await page.waitForURL(url => url.search === '?from=start');

    await page.goto(base + '/party/ZZZZZZ');
    await page.getByRole('alert').waitFor();
    expect(await page.getByRole('link', { name: 'Back to Home' }).getAttribute('href')).toBe('/');
  });

  it('cards in the Downloads row open the title they belong to', async () => {
    await page.route('**/api/dashboard', r => r.fulfill(json({ kids: false, hero: null, heroCandidates: [], rails: [{ id: 'downloads', title: 'Downloads', href: '/downloads', kind: 'download', items: [
      { id: 'q1', title: 'Arriving Film', progress: 40, status: 'downloading', mediaId: 'radarr-927', mediaType: 'movie' },
      { id: 'q2', title: 'Arriving Show', progress: 10, status: 'downloading', mediaId: 'sonarr-927', mediaType: 'series' },
      { id: 'q3', title: 'Unmatched.Release', progress: 5, status: 'queued' }
    ] }] })));
    await page.goto(base + '/');
    await page.getByRole('link', { name: 'View Arriving Film' }).waitFor();
    expect(await page.getByRole('link', { name: 'View Arriving Film' }).getAttribute('href')).toBe('/movies/radarr-927');
    expect(await page.getByRole('link', { name: 'View Arriving Show' }).getAttribute('href')).toBe('/series/sonarr-927');
    expect(await page.getByRole('link', { name: 'View Unmatched.Release' }).getAttribute('href')).toBe('/downloads');
  });

  it('on a phone the Movies page buttons stay icons instead of spilling their words over each other', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await page.goto(base + '/movies');
      const night = page.getByRole('button', { name: 'Movie night' });
      await night.waitFor();
      expect(await night.locator('.btn-label').isVisible()).toBe(false);
      expect(await night.evaluate(b => b.scrollWidth <= b.clientWidth + 1)).toBe(true);
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });

  it('on a TV (the page zoomed) the player fills the screen with its controls on it, from the top, without lifting', async () => {
    await mockFilm('radarr-928');
    try {
      await page.goto(base + '/');
      await page.keyboard.press('Shift');
      await page.evaluate(() => {
        document.documentElement.classList.add('tv');
        document.documentElement.style.setProperty('--tv-zoom', '1.5');
        // Opened from far down a long page (an episode at the end of a season).
        document.body.style.minHeight = '6000px';
        window.scrollTo(0, 3000);
        (document.activeElement as HTMLElement | null)?.blur();
        history.pushState({}, '', '/movies/radarr-928/play');
        dispatchEvent(new PopStateEvent('popstate'));
      });
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-dpad') === 'own', undefined, { timeout: 8000 });
      const fit = await page.evaluate(() => {
        const vp = document.querySelector<HTMLElement>('.vp')!;
        const r = vp.getBoundingClientRect();
        return { y: window.scrollY, top: r.top, height: r.height, inner: innerHeight, controls: document.querySelector('.vp-controls')!.getBoundingClientRect().bottom, transform: getComputedStyle(vp).transform };
      });
      expect(fit.y).toBe(0);
      expect(Math.abs(fit.top)).toBeLessThan(1);
      expect(Math.abs(fit.height - fit.inner)).toBeLessThan(2);
      expect(fit.controls).toBeLessThanOrEqual(fit.inner + 1);
      expect(fit.transform).toBe('none');
    } finally {
      await page.evaluate(() => {
        document.documentElement.classList.remove('tv');
        document.documentElement.style.removeProperty('--tv-zoom');
        document.body.style.minHeight = '';
      });
    }
  });

  it('on a TV the remote skips the rows\' scroll arrows: Down from a card lands on a card', async () => {
    const many = (rail: string) => Array.from({ length: 14 }, (_, i) => ({ id: `m-${rail}-${i}`, title: `${rail} film ${i}`, type: 'movie', year: 2014, artwork: {} }));
    await page.route('**/api/dashboard', r => r.fulfill(json({ kids: false, hero: null, heroCandidates: [], rails: [
      { id: 'first', title: 'Rail one', items: many('One') },
      { id: 'second', title: 'Rail two', items: many('Two') }
    ] })));
    await page.goto(base + '/');
    await page.waitForFunction(() => document.querySelectorAll('.rail-arrow').length >= 2);
    await page.evaluate(() => document.documentElement.classList.add('tv'));
    try {
      // The last card in view on the first row: the second row's arrows sit straight below it.
      await page.evaluate(() => {
        const cards = [...document.querySelectorAll<HTMLElement>('a.media-card-link')].filter(a => a.textContent?.includes('One film') && a.getBoundingClientRect().right <= innerWidth);
        cards[cards.length - 1]!.focus();
      });
      await page.keyboard.press('ArrowDown');
      expect(await page.evaluate(() => document.activeElement?.textContent ?? '')).toContain('Two film');
    } finally {
      await page.evaluate(() => document.documentElement.classList.remove('tv'));
    }
  });
});

describe('settings: storage planner (mocked APIs)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const plan = {
    disks: [{ name: 'Movies', path: '/media/movies', totalBytes: 2e12, freeBytes: 12e9, usedBytes: 2e12 - 12e9 }],
    categories: [{ id: 'movies', label: 'Movies', bytes: 8e11 }, { id: 'tv', label: 'TV shows', bytes: 3e11 }],
    biggest: [{ id: 'radarr-1', title: 'Huge Remux', kind: 'movie', bytes: 3e10, quality: 'Remux-2160p', watched: true }],
    suggestions: [{ id: 'radarr-1', title: 'Huge Remux', kind: 'movie', bytes: 3e10, quality: 'Remux-2160p', lastWatched: '2026-01-01T00:00:00.000Z' }],
    days: 90, scannedAt: '2026-11-11T00:00:00.000Z', scanning: false
  };

  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('shows free space, usage and suggestions, and deletes only after the confirm names the title and size', async () => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-admin', username: 'Admin', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/system/storage/plan*', r => r.fulfill(json(plan)));
    const deletes: unknown[] = [];
    await page.route('**/api/system/storage/delete', r => { deletes.push(r.request().postDataJSON()); return r.fulfill(json({ success: true, message: 'Removed.' })); });

    await page.goto(base + '/settings?s=storage');
    await page.getByText('12 GB free of 2.0 TB').waitFor();
    await page.locator('.sto-cats').getByText('TV shows').waitFor();
    await page.getByRole('button', { name: 'Delete files for Huge Remux' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete files?' });
    await dialog.getByText(/30 GB/).waitFor();
    expect(deletes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Delete Huge Remux' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(deletes).toEqual([{ id: 'radarr-1' }]);
  });
});

describe('going back to a page', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const film = { id: 'radarr-902', title: 'Instant Return', year: 2002, type: 'movie', status: 'available', runtime: 90, artwork: {} };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('shows what it showed before at once, not a blank screen, while it refreshes', async () => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/dashboard', r => r.fulfill(json({ hero: null, heroCandidates: [], rails: [] })));
    await page.route('**/api/movies', r => r.fulfill(json([film])));
    await page.goto(base + '/movies');
    await page.getByText('Instant Return').first().waitFor();
    // From now on the server is slow: the page must not wait for it.
    await page.route('**/api/movies', r => setTimeout(() => void r.fulfill(json([film])).catch(() => undefined), 5000));
    await page.locator('nav a', { hasText: 'Home' }).first().click();
    await page.waitForURL(base + '/');
    await page.locator('.browse-library').waitFor({ state: 'detached' });
    await page.goBack();
    await page.getByText('Instant Return').first().waitFor({ timeout: 1500 });
  });

  it('a page that crashes keeps the top bar and offers a way back, instead of a black screen', async () => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    // A broken answer (director should be a list of people) makes the details page throw.
    await page.route('**/api/movies/radarr-903', r => r.fulfill(json({ id: 'radarr-903', title: 'Broken', type: 'movie', status: 'available', artwork: {}, director: [null] })));
    await page.goto(base + '/movies/radarr-903');
    await page.getByText('Something went wrong on this page').waitFor();
    expect(await page.locator('nav').count()).toBeGreaterThan(0);
    errors.length = 0;
  });
});

describe('remote control: guide, password and page changes', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const tv = () => page.evaluate(() => document.documentElement.classList.add('tv'));
  const label = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label') ?? (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? 'BODY');

  it('Left from the first programme goes to its channel cell, not the page tabs', async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const now = Date.now();
    await page.route('**/api/live/playlists', r => r.fulfill(json({ playlists: [{ id: 'p', name: 'P', url: 'http://x' }] })));
    await page.route('**/api/live/channels', r => r.fulfill(json({ channels: [{ id: 'c1', name: 'Alpha TV', playlist: 'p', guide: true }, { id: 'c2', name: 'Beta TV', playlist: 'p', guide: true }], problems: [] })));
    await page.route('**/api/live/me', r => r.fulfill(json({ favorites: [], recent: [], dead: [] })));
    await page.route('**/api/live/guide**', r => r.fulfill(json({ ready: true, now, programmes: {
      c1: [{ start: now - 600_000, stop: now + 3_000_000, title: 'Alpha show' }],
      c2: [{ start: now - 600_000, stop: now + 3_000_000, title: 'Beta show' }]
    } })));
    await page.goto(base + '/live');
    await page.getByRole('radio', { name: 'Guide' }).click();
    await page.locator('.gg-prog').first().waitFor();
    await tv();
    await page.locator('.gg-row').nth(1).locator('.gg-prog').first().focus();
    await page.keyboard.press('ArrowLeft');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).closest('.gg-row')?.querySelector('.gg-chan') === document.activeElement)).toBe(true);
    expect(await label()).toContain('Beta TV');
    await page.evaluate(() => document.documentElement.classList.remove('tv'));
  });

  it('the password Show button is reachable with Right from the box, even while typing', async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const ctx2 = await page.context().browser()!.newContext();
    await noFonts(ctx2);
    const anon = await ctx2.newPage();
    try {
      await anon.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, authenticated: false })));
      await anon.goto(base + '/');
      await anon.locator('.password-toggle').first().waitFor();
      await anon.evaluate(() => document.documentElement.classList.add('tv'));
      const pw = anon.locator('.password-field input').first();
      await pw.focus();
      await anon.keyboard.press('Enter'); // OK opens it for typing
      await anon.keyboard.type('abc');
      await anon.keyboard.press('ArrowRight'); // caret is at the end: Right leaves the box
      expect(await anon.evaluate(() => (document.activeElement as HTMLElement).className)).toContain('password-toggle');
    } finally { await ctx2.close(); }
  });

  it('after a page change focus lands on the new page, not on <body>', async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route('**/api/dashboard', r => r.fulfill(json({ kids: false, hero: null, heroCandidates: [], rails: [
      { id: 'a', title: 'Rail', items: [{ id: 'radarr-5', title: 'Opens next', type: 'movie', year: 2014, artwork: {} }] }] })));
    await page.route('**/api/movies/radarr-5', r => r.fulfill(json({ id: 'radarr-5', title: 'Opens next', status: 'available', year: 2020 })));
    await page.goto(base + '/');
    await page.locator('a.media-card-link').first().waitFor();
    await tv();
    await page.locator('a.media-card-link').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/movies/radarr-5');
    await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body && !!document.activeElement.closest('main'));
    await page.evaluate(() => document.documentElement.classList.remove('tv'));
  });
});

describe('one search box finds everything', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const film = { id: 'radarr-7', title: 'Heat', year: 1995, type: 'movie', status: 'available' };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('groups results into sections with counts, library first, and keys walk across them', async () => {
    await page.route('**/api/search/everything**', r => r.fulfill(streamedSearch({
      library: { library: [film, { id: 'lidarr-2', title: 'Heat Band', type: 'artist', status: 'available' }] },
      people: { people: [] },
      live: { channels: [{ id: 'c1', name: 'Heat TV' }], total: 1 },
      radio: { stations: [] },
      videos: { videos: [{ id: 'v1', title: 'Heat trailer', channel: 'Studio', durationSeconds: 60, views: 1 }] },
      channels: { channels: [] },
      request: { movies: [{ provider: 'tmdb', providerId: '9', title: 'Heat 2', year: 2030, type: 'movie' }], series: [], artists: [], tracks: [] }
    })));
    await page.goto(base + '/search');
    await page.locator('.search-input').fill('heat');
    await page.getByRole('region', { name: 'Available to request' }).waitFor();
    const names = await page.locator('.search-section[aria-label]').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
    expect(names).toEqual(['In your library', 'Music', 'Live TV', 'Videos', 'Available to request']);
    expect(await page.getByRole('region', { name: 'Videos' }).locator('.sx-count').innerText()).toBe('1');
    // Down from the box lands on the first result, then moves through the next section.
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('href'))).toBe('/movies/radarr-7');
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('href'))).toBe('/music/lidarr-2');
    await page.keyboard.press('Escape');
    expect(await page.locator('.search-input').inputValue()).toBe('');
    expect(errors).toEqual([]);
  });

  it('a person query shows the person under People and their titles in your library', async () => {
    await page.route('**/api/search/everything**', r => r.fulfill(streamedSearch({
      library: { library: [] },
      people: { people: [{ name: 'Al Pacino', titles: [film, { id: 'radarr-8', title: 'Scarface', year: 1983, type: 'movie' }] }] }
    })));
    await page.goto(base + '/search?q=pacino');
    await page.getByRole('region', { name: 'People' }).getByRole('link', { name: /Al Pacino/ }).waitFor();
    expect(await page.getByRole('region', { name: 'People' }).getByRole('link').getAttribute('href')).toBe('/people/Al%20Pacino');
    const library = page.getByRole('region', { name: 'In your library' });
    await library.getByText('Scarface').waitFor();
    expect(await library.getByText('Heat').count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});

describe('details pages and theme preview', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const admin = { enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } };
  const baseRoutes = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json(admin)));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
  };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('the series page puts "where you left off" first, with Resume', async () => {
    await baseRoutes();
    await page.route('**/api/series', r => r.fulfill(json([])));
    await page.route('**/api/series/sonarr-1', r => r.fulfill(json({ id: 'sonarr-1', title: 'Long Show', type: 'series', status: 'available', artwork: {}, seasons: [] })));
    await page.route('**/api/series/sonarr-1/cast', r => r.fulfill(json({ cast: [] })));
    await page.route('**/api/series/sonarr-1/episodes', r => r.fulfill(json({ episodes: [
      { id: 'e24', seriesId: 'sonarr-1', seasonNumber: 2, episodeNumber: 4, title: 'Done', hasFile: true, runtime: 40, watched: true },
      { id: 'e25', seriesId: 'sonarr-1', seasonNumber: 2, episodeNumber: 5, title: 'Half way', hasFile: true, runtime: 40, watchProgress: 42 },
      { id: 'e26', seriesId: 'sonarr-1', seasonNumber: 2, episodeNumber: 6, title: 'Later', hasFile: true, runtime: 40 }
    ] })));
    await page.goto(base + '/series/sonarr-1');
    await page.getByText('S2 E5 · 23 min left').waitFor();
    expect(await page.getByRole('button', { name: /Resume S2 E5/ }).count()).toBe(1);
  });

  it('the series page says when a season comes and offers the whole show now', async () => {
    await baseRoutes();
    const ep = (season: number, n: number, hasFile: boolean) => ({ id: `e${season}${n}`, seriesId: 'sonarr-4', seasonNumber: season, episodeNumber: n, title: `Part ${n}`, hasFile, runtime: 40 });
    await page.route('**/api/series', r => r.fulfill(json([])));
    await page.route('**/api/series/sonarr-4', r => r.fulfill(json({ id: 'sonarr-4', title: 'Slow Show', type: 'series', status: 'available', artwork: {}, seasons: [] })));
    await page.route('**/api/series/sonarr-4/cast', r => r.fulfill(json({ cast: [] })));
    await page.route('**/api/series/sonarr-4/episodes', r => r.fulfill(json({
      seasons: [{ number: 1, state: 'ready' }, { number: 2, state: 'later' }, { number: 3, state: 'later' }],
      episodes: [ep(1, 1, true), ep(1, 2, true), ep(2, 1, false), ep(2, 2, false), ep(3, 1, false)]
    })));
    let asked = 0;
    await page.route('**/api/series/sonarr-4/get-all', r => { asked++; return r.fulfill(json({ ok: true, message: 'Searching for 2 seasons.' })); });
    await page.goto(base + '/series/sonarr-4');
    await page.getByText('Season 2 comes when you reach the end of season 1.').waitFor();
    await page.getByText('The seasons after it follow the same way.').waitFor();
    await page.getByRole('button', { name: 'Get the whole show now' }).click();
    await page.getByText('Searching for 2 seasons.').waitFor();
    expect(asked).toBe(1);
  });

  it('the request for a long show offers whole show or season by season, defaulting by length', async () => {
    await baseRoutes();
    await page.route('**/api/quality-profiles**', r => r.fulfill(json({ profiles: [{ id: 1, name: 'Any' }, { id: 3, name: 'Standard' }], defaultName: 'Standard' })));
    await page.route('**/api/discover/series/82', r => r.fulfill(json({ id: 'series:82', kind: 'series', title: 'Severance', year: 2022, overview: 'Work.', genres: [], seasons: 3, providerId: '82', hidden: false })));
    const posted: Array<Record<string, unknown>> = [];
    await page.route('**/api/requests', r => {
      const body = r.request().postDataJSON();
      posted.push(body);
      return r.fulfill(json({ ok: true, message: `Requested "${body.title}".`, request: { id: 'request-1', title: body.title, status: 'searching' } }));
    });
    await page.goto(base + '/discover/series/82');
    const choice = page.getByLabel('Download the whole show or season by season');
    await choice.waitFor();
    expect(await choice.locator('option').allTextContents()).toEqual(['Default (season by season)', 'Whole show', 'Season by season']);
    await page.getByRole('button', { name: /Request/ }).click();
    await page.getByText('Requested "Severance".').waitFor();
    expect(posted[0]).not.toHaveProperty('seasonMode');
    await page.goto(base + '/discover/series/82');
    await choice.selectOption('whole');
    await page.getByRole('button', { name: /Request/ }).click();
    await expect.poll(() => posted.length).toBe(2);
    expect(posted[1]).toMatchObject({ seasonMode: 'whole' });
  });

  const themes = [
    { id: 'default', name: 'Default', description: 'd', author: 'a', version: '1', active: true, mode: 'dark', custom: false, cssVars: { '--color-background': '#101010' } },
    { id: 'synthwave-light', name: 'Synthwave Light', description: 'd', author: 'a', version: '1', active: false, mode: 'light', custom: false, cssVars: { '--color-background': '#f3edff' } }
  ];
  const bg = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--color-background'));

  it('lists Synthwave Light, Preview shows it, and Cancel puts the old theme back', async () => {
    await baseRoutes();
    await page.route('**/api/themes', r => r.fulfill(json(themes)));
    await page.route(/\/api\/themes\/[a-z-]+$/, r => r.fulfill(json(themes.find(x => r.request().url().endsWith(x.id)) ?? themes[0])));
    await page.goto(base + '/themes');
    const tile = page.locator('.theme-tile', { hasText: 'Synthwave Light' });
    await tile.waitFor();
    await tile.getByRole('button', { name: 'Preview' }).click();
    await page.getByText('Previewing Synthwave Light').waitFor();
    expect(await bg()).toBe('#f3edff');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText('Previewing Synthwave Light').waitFor({ state: 'detached' });
    expect(await bg()).not.toBe('#f3edff');
    expect(await page.evaluate(() => localStorage.getItem('vv-appearance') ?? '')).not.toContain('synthwave-light');
  });
});

describe('scheduled recording from the guide', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('record a programme: red dot in the guide, listed under Scheduled, cancel removes both', async () => {
    const now = Date.now();
    const start = now + 40 * 60_000;
    let items: Array<Record<string, unknown>> = [];
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } } })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/live/playlists', r => r.fulfill(json({ playlists: [{ id: 'p', name: 'P', url: 'http://x' }] })));
    await page.route('**/api/live/channels', r => r.fulfill(json({ channels: [{ id: 'c1', name: 'Alpha TV', playlist: 'p', guide: true }], problems: [] })));
    await page.route('**/api/live/me', r => r.fulfill(json({ favorites: [], recent: [], dead: [] })));
    await page.route('**/api/live/highlights**', r => r.fulfill(json({ highlights: [], now })));
    await page.route('**/api/live/recordings', r => r.fulfill(json({ recordings: [] })));
    await page.route('**/api/live/guide**', r => r.fulfill(json({ ready: true, now, programmes: { c1: [{ start: now - 600_000, stop: start, title: 'Alpha show' }, { start, stop: start + 3_600_000, title: 'Late film' }] } })));
    await page.route('**/api/live/schedule', r => {
      if (r.request().method() === 'POST') {
        const b = r.request().postDataJSON() as { channelId: string; start: number; stop: number; title: string };
        items = [{ id: 's1', channel_id: b.channelId, channel: 'Alpha TV', title: b.title, sub: null, prog_start: b.start, prog_stop: b.stop, series_id: null, state: 'scheduled', message: null, conflict: false }];
        return r.fulfill(json({ ok: true }));
      }
      return r.fulfill(json({ items, series: [], max: 2 }));
    });
    await page.route('**/api/live/schedule/s1', r => { items = []; return r.fulfill(json({ ok: true })); });
    await page.goto(base + '/live');
    await page.getByRole('radio', { name: 'Guide' }).click();
    await page.locator('.gg-prog', { hasText: 'Late film' }).click();
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await page.locator('.gg-prog', { hasText: 'Late film' }).locator('.gg-rec').waitFor();
    await page.getByRole('radio', { name: /Recordings/ }).click();
    await page.getByRole('heading', { name: 'Scheduled' }).waitFor();
    await page.getByText('Late film').first().waitFor();
    await page.getByRole('button', { name: 'Cancel Late film' }).click();
    await page.getByRole('heading', { name: 'Scheduled' }).waitFor({ state: 'detached' });
    await page.getByRole('radio', { name: 'Guide' }).click();
    expect(await page.locator('.gg-rec').count()).toBe(0);
  });
});

describe('year in review', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const base2026 = {
    year: 2026, empty: false, totals: { plays: 40, films: 3, episodes: 9, videos: 2 },
    hours: { listened: 12.5, watched: 20, videos: 1, total: 33.5 },
    topArtists: [{ name: 'Alpha', plays: 20, image: null }], topSongs: [{ title: 'Anthem', artist: 'Alpha', plays: 9 }],
    musicGenres: [{ name: 'Pop', plays: 30 }], topFilms: [{ title: 'Big Film', poster: null, finishedAt: '2026-02-01T20:00:00Z' }],
    topShows: [{ title: 'Long Show', poster: null, episodes: 7 }], topChannels: [{ name: 'Chan', image: null, videos: 2 }],
    watchGenres: [{ name: 'Drama', count: 3 }], busiest: { weekday: 5, hour: 21, weekdays: [1, 2, 3, 4, 5, 9, 2], hours: Array(24).fill(0) },
    binge: { title: 'Long Show', episodes: 5, day: '2026-03-07' }, first: { kind: 'song', title: 'Anthem by Alpha', at: '2026-01-02T08:00:00Z' },
    last: { kind: 'film', title: 'Big Film', at: '2026-11-20T22:00:00Z' }, previous: { year: 2025, hours: 20 }
  };
  const emptyYear = (year: number) => ({ ...base2026, year, empty: true, totals: { plays: 0, films: 0, episodes: 0, videos: 0 }, hours: { listened: 0, watched: 0, videos: 0, total: 0 }, previous: null });
  const shots = process.env.YIR_SHOTS;

  const open = async (year: number) => {
    await page.route('**/api/review/*', r => {
      const y = Number(new URL(r.request().url()).pathname.split('/').pop());
      return r.fulfill(json({ review: y === 2026 ? base2026 : emptyYear(y), years: [2026, 2025] }));
    });
    await page.goto(`${base}/music/year/${year}`);
    await page.getByRole('region', { name: /in review/ }).waitFor();
  };

  it('moves through the cards with the keyboard and saves an image', async () => {
    await open(2026);
    await page.locator('.yr-stage').focus();
    await page.getByRole('region', { name: 'Your year', exact: true }).waitFor();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('region', { name: 'Time well spent' }).waitFor();
    await page.keyboard.press('Enter');
    await page.getByRole('region', { name: 'Versus 2025' }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await page.getByRole('region', { name: 'Time well spent' }).waitFor();
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
    await page.getByRole('region', { name: 'Your year, in short' }).waitFor();
    if (shots) await page.screenshot({ path: `${shots}/summary.png` });
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save as image' }).click();
    expect((await download).suggestedFilename()).toBe('my-2026-in-review.png');
  });

  it('switches year with the picker and shows a friendly card for a year with nothing', async () => {
    await open(2026);
    await page.getByLabel('Year', { exact: true }).selectOption('2025');
    await page.waitForURL('**/music/year/2025');
    await page.getByText(/Nothing to look back on for 2025/).waitFor();
    expect(await page.getByText(/^0 h$/).count()).toBe(0);
  });

  it('shows the real empty state from the server when the viewer has no history', async () => {
    await page.unroute('**/api/review/*');
    await page.goto(`${base}/music/year/2003`);
    await page.getByText(/Nothing to look back on for 2003/).waitFor();
  });

  it.skipIf(!shots)('screenshots every card', async () => {
    await open(2026);
    try {
      for (const [w, h] of [[1280, 800], [390, 844], [1920, 1080]] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`${base}/music/year/2026`);
        await page.locator('.yr-stage').focus();
        for (let i = 0; i < 14; i++) {
          await page.waitForTimeout(450);
          await page.screenshot({ path: `${shots}/${w}-${String(i).padStart(2, '0')}.png` });
          await page.keyboard.press('ArrowRight');
        }
      }
    } finally {
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  });
});

describe('Books (mocked APIs)', () => {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const user = (isKid: boolean) => ({ id: 'u1', username: 'Reader', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } });
  const book = { id: 'b1', kind: 'ebook', title: 'Meditations', authors: ['Marcus Aurelius'], subjects: ['Stoics'], hasCover: false, addedAt: 1, path: 'x', favorite: false, percent: 0, finished: false, lastOpenedAt: 0, files: [{ index: 0, name: 'm.epub', size: 1000, format: 'epub', mime: 'application/epub+zip' }] };
  const para = Array.from({ length: 300 }, (_, i) => `<p>Paragraph ${i} of the tiny test book, long enough to fill several pages of the reader.</p>`).join('');
  const epub = makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'content.opf': '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">t1</dc:identifier><dc:title>Meditations</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>',
    'c1.xhtml': `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Book One</h1>${para}</body></html>`
  });

  const mock = async (isKid: boolean) => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: user(isKid) })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/books/config', r => r.fulfill(json({ writable: true, limits: {}, sources: [{ id: 'gutenberg', label: 'Project Gutenberg', what: '', available: true }, { id: 'archive', label: 'Internet Archive', what: '', available: true }], kavita: { connected: false } })));
    await page.route('**/api/books/shelves', r => r.fulfill(json({ shelves: [{ id: 'recent', title: 'Recently added', kind: 'recent', items: [book] }] })));
    await page.route('**/api/books/library', r => r.fulfill(json({ items: [book], total: 1 })));
    await page.route('**/api/books/discover', r => r.fulfill(json({ rows: [] })));
    await page.route('**/api/books/jobs', r => r.fulfill(json({ jobs: [] })));
  };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('shows shelves, and a Kids profile has no Request tab', async () => {
    await mock(true);
    // The server refuses a Kids profile the pull jobs, so the page must not keep asking.
    let jobPolls = 0;
    await page.route('**/api/books/jobs', r => { jobPolls++; return r.fulfill(json({ jobs: [] })); });
    await page.goto(base + '/books');
    await page.getByRole('region', { name: 'Recently added' }).getByRole('link', { name: 'View Meditations' }).waitFor();
    expect(await page.getByRole('radio', { name: /Library/ }).count()).toBe(1);
    expect(await page.getByRole('radio', { name: 'Request' }).count()).toBe(0);
    await page.waitForTimeout(500);
    expect(jobPolls).toBe(0);
  });

  it('request: each source shows as it answers, Pull sends the right body, the job shows progress then Open', async () => {
    await mock(false);
    const pulls: unknown[] = [];
    let polls = 0;
    const found = { source: 'gutenberg', id: 'g1', title: 'The Art of War', authors: ['Sun Tzu'], formats: [{ kind: 'epub', size: 5000 }, { kind: 'txt' }], media: 'ebook' };
    await page.route('**/api/books/search**', async r => {
      const source = new URL(r.request().url()).searchParams.get('source');
      if (source === 'archive') { await new Promise(res => setTimeout(res, 1500)); return r.fulfill(json({ message: 'Archive is slow', code: 'timeout' }, 502)); }
      return r.fulfill(json({ source, q: 'art', results: [found], ms: 5 }));
    });
    await page.route('**/api/books/pull', r => { pulls.push(r.request().postDataJSON()); return r.fulfill(json({ job: { id: 'j1', status: 'queued' } }, 202)); });
    await page.route('**/api/books/jobs', r => {
      polls++;
      const job = { id: 'j1', source: 'gutenberg', sourceId: 'g1', format: 'epub', title: 'The Art of War', authors: [], percent: 40, message: 'Downloading.', bytes: 0, total: 0, createdAt: 1, updatedAt: 1 };
      return r.fulfill(json({ jobs: [polls < 4 ? { ...job, status: 'downloading' } : { ...job, status: 'done', percent: 100, bookId: 'b1' }] }));
    });
    await page.goto(base + '/books?tab=request');
    await page.getByLabel('Search for a book').fill('art of war');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('region', { name: 'Project Gutenberg' }).getByText('The Art of War').first().waitFor();
    expect(await page.locator('.bk-spin').count()).toBe(1);
    await page.getByRole('group', { name: 'Sources' }).getByText('Archive is slow').waitFor();
    await page.getByLabel('Format for The Art of War').selectOption('epub');
    await page.getByRole('button', { name: 'Pull The Art of War' }).click();
    await page.getByRole('progressbar', { name: /The Art of War 40%/ }).first().waitFor();
    expect(pulls).toEqual([{ source: 'gutenberg', id: 'g1', format: 'epub', title: 'The Art of War', authors: ['Sun Tzu'] }]);
    await page.getByText('"The Art of War" is in your library.').waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForURL('**/books/b1');
  });

  it('reader: opens an EPUB, turns a page, saves the position', async () => {
    await mock(false);
    const puts: Array<Record<string, unknown>> = [];
    await page.route('**/api/books/library/b1', r => r.fulfill(json({ book, state: null, moreByAuthor: [], similar: [] })));
    await page.route('**/api/books/library/b1/file/0', r => r.fulfill({ status: 200, contentType: 'application/epub+zip', body: epub }));
    await page.route('**/api/books/library/b1/state', r => { if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON()); return r.fulfill(json({ state: {} })); });
    await page.goto(base + '/books/b1/read?f=0');
    const frame = page.frameLocator('.rd iframe');
    await frame.getByText('Book One').waitFor({ timeout: 20000 });
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: 'Close the book' }).click();
    await page.waitForURL('**/books/b1');
    expect(puts[0]).toEqual({ opened: true });
    expect(puts.some(p => String(p.position ?? '').startsWith('epubcfi('))).toBe(true);
  });
});

describe('setup wizard and the assistant (mocked APIs)', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const me = { id: 'u1', username: 'Owner', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } };
  const mock = async (setupRequired: boolean) => {
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: me })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: setupRequired })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
  };
  afterEach(async () => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

  it('setup: one way to skip, the count matches the list, and a connected service has no form', async () => {
    await mock(true);
    const service = (adapter: string, online: boolean) => ({ name: adapter, adapter, enabled: online, healthStatus: online ? 'online' : 'offline', url: '', lastSync: null });
    await page.route('**/api/integrations', r => r.fulfill(json([service('radarr', true), service('sonarr', false)])));
    // NZBGet answers too, but this step does not list it, so it is not counted.
    await page.route('**/api/integrations/detect', r => r.fulfill(json([
      { adapter: 'radarr', url: 'http://radarr:7878', reachable: true },
      { adapter: 'sonarr', url: 'http://sonarr:8989', reachable: true },
      { adapter: 'nzbget', url: 'http://nzbget:6789', reachable: true }
    ])));
    await page.goto(base + '/');
    await page.getByRole('button', { name: 'Get started' }).waitFor();
    expect(await page.getByRole('button', { name: /skip/i }).count()).toBe(1);
    await page.getByRole('button', { name: 'Get started' }).click();
    await page.getByText('We found 2 services on this computer and filled in the addresses.').waitFor();
    expect(await page.getByLabel('Movies address').count()).toBe(0);
    expect(await page.getByLabel('TV Shows address').count()).toBe(1);
  });

  it('assistant: says the model is off and offers questions the built-in rules answer', async () => {
    await mock(false);
    await page.route('**/api/ai/health', r => r.fulfill(json({ configured: true, provider: 'ollama', model: null, healthy: false })));
    await page.goto(base + '/movies');
    await page.getByRole('button', { name: 'Open AI assistant' }).click();
    await page.getByRole('status').filter({ hasText: 'The AI model is not running' }).waitFor();
    expect(await page.locator('.ai-status').textContent()).toBe('Model off');
    expect(await page.locator('.chat-suggestions .chip').allTextContents()).toEqual(['What is downloading right now?', 'Show failed downloads', 'How many movies do I have?', 'My requests']);
  });
});

describe('Discover (mocked APIs)', () => {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const parent = { id: 'u-parent', username: 'Parent', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z', shown: true, isKid: false, hasPin: false, profileAvatar: { color: '#e50914', emoji: '' } };
  const ava = { id: 'u-ava', username: 'Ava', role: 'user', createdAt: '2026-01-03T00:00:00.000Z', shown: true, isKid: true, maxRating: 'PG', hasPin: false, profileAvatar: { color: '#fb8c00', emoji: '🐻' } };
  const card = (type: string, id: string, title: string, reason: string) => ({ id: `${type}:${id}`, type, title, year: 1995, artwork: {}, reason, href: `/discover/${type}/${id}` });
  const heat = card('movie', '949', 'Heat', 'Because you watched Collateral');
  const dune = card('movie', '438631', 'Dune', 'Popular now');
  let dismissed: string[] = [];
  let requests: Array<Record<string, unknown>> = [];

  const mockApis = async (me: typeof parent) => {
    dismissed = []; requests = [];
    await page.route('**/api/**', r => r.fulfill(json({})));
    await page.route('**/api/auth/status', r => r.fulfill(json({ enabled: true, setupRequired: false, signupOpen: false, authenticated: true, user: me })));
    await page.route('**/api/onboarding', r => r.fulfill(json({ required: false })));
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 0, items: [] })));
    await page.route('**/api/profiles', r => r.fulfill(json({ profiles: [], currentId: me.id })));
    await page.route(/youtube|ytimg/, r => r.abort());
    await page.route('**/api/discover/movie', r => r.fulfill(json({ rows: [
      { id: 'for-you', title: 'For you', kind: 'forYou', items: [heat, dune].filter(c => !dismissed.includes(c.id)) },
      { id: 'popular', title: 'Popular now', kind: 'popular', items: [dune] }
    ] })));
    await page.route('**/api/discover/series', r => r.fulfill(json({ rows: [{ id: 'popular', title: 'Popular now', kind: 'popular', items: [card('series', '82', 'Severance', 'Popular now')] }] })));
    await page.route('**/api/discover/artist', r => r.fulfill(json({ rows: [{ id: 'popular', title: 'Trending', kind: 'popular', items: [card('artist', '27', 'Daft Punk', 'Popular now')] }] })));
    await page.route('**/api/discover/movie/949', r => r.fulfill(json({ id: 'movie:949', kind: 'movie', title: 'Heat', year: 1995, overview: 'A crew of thieves.', genres: ['Crime', 'Thriller'], rating: 8.3, runtime: 170, providerId: '949', youtubeId: 'abcdefghijk', hidden: dismissed.includes('movie:949') })));
    await page.route('**/api/discover/movie/949/dismiss', r => {
      if (r.request().method() === 'POST') dismissed.push('movie:949'); else dismissed = dismissed.filter(d => d !== 'movie:949');
      return r.fulfill(json({ ok: true }));
    });
    await page.route('**/api/discover/artist/27', r => r.fulfill(json({ id: 'artist:27', kind: 'artist', title: 'Daft Punk', genres: [], tracks: [{ title: 'One More Time', album: 'Discovery', preview: '/preview.m4a' }], albums: [], hidden: false })));
    await page.route('**/api/discover/artist/27/trailer', r => r.fulfill(json({ youtubeId: 'zyxwvutsrqp' })));
    await page.route('**/api/requests', r => {
      if (r.request().method() !== 'POST') return r.fulfill(json({ items: [] }));
      requests.push(r.request().postDataJSON());
      return r.fulfill(json({ ok: true, request: { id: 'request-1', title: 'Heat', status: 'searching' } }));
    });
  };

  afterEach(async () => {
    await page.evaluate(() => localStorage.clear()).catch(() => undefined);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  it('shows rows on each tab and remembers the last tab for this viewer', async () => {
    await mockApis(parent);
    await page.goto(base + '/discover');
    await page.getByRole('heading', { name: 'For you' }).waitFor();
    expect(await page.getByRole('heading', { name: 'Popular now' }).count()).toBe(1);
    expect(await page.getByText('Because you watched Collateral').count()).toBe(1);
    await page.getByRole('radio', { name: 'TV shows' }).click();
    await page.getByRole('link', { name: 'View Severance' }).waitFor();
    await page.getByRole('radio', { name: 'Music' }).click();
    await page.getByRole('link', { name: 'View Daft Punk' }).waitFor();
    await page.getByRole('heading', { name: 'Trending' }).waitFor();
    await page.reload();
    await page.getByRole('link', { name: 'View Daft Punk' }).waitFor();
    expect(await page.evaluate(() => localStorage.getItem('vv-discover-tab:u-parent'))).toBe('artist');
    // No sideways scroll on the page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  describe('movie night, why this and tuning', () => {
    const asha = { id: 'u-asha', name: 'Asha', avatar: { color: '#1e88e5', emoji: '' }, hasPin: false, isKid: false };
    const ravi = { id: 'u-ravi', name: 'Ravi', avatar: { color: '#43a047', emoji: '' }, hasPin: false, isKid: false };
    const why = { reason: 'Because you watched Collateral', matched: ['Crime', '1990s', 'English'], from: ['Collateral', 'Drive'], tastePct: 70, popularityPct: 30 };

    it('Movie night: pick profiles, then see the library row and the to-request row', async () => {
      await mockApis(parent);
      const asked: string[] = [];
      await page.route('**/api/profiles', r => r.fulfill(json({ profiles: [asha, ravi], currentId: 'u-asha' })));
      await page.route('**/api/discover/movie-night**', r => {
        asked.push(new URL(r.request().url()).search);
        return r.fulfill(json({ library: [{ ...card('movie', 'lib1', 'Arrival', 'Great for Asha and Ravi'), href: '/movies/lib1' }], request: [{ ...heat, reason: 'Great for Asha' }] }));
      });
      await page.goto(base + '/discover');
      await page.getByRole('button', { name: 'Movie night' }).click();
      const dialog = page.getByRole('dialog', { name: 'Movie night' });
      // The current profile starts picked; one is not enough.
      await dialog.getByRole('button', { name: 'Asha' }).waitFor();
      expect(await dialog.getByRole('button', { name: 'Asha' }).getAttribute('aria-pressed')).toBe('true');
      expect(await dialog.getByRole('button', { name: 'Show picks' }).isDisabled()).toBe(true);
      // The profiles arrive after the dialog opens; the first still takes the focus, so a remote starts there.
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('AAsha');
      await dialog.getByRole('button', { name: 'Ravi' }).click();
      await dialog.getByRole('button', { name: 'Show picks' }).focus();
      await page.keyboard.press('Enter');
      // The button stays focusable while it works, so the remote is not dropped onto nothing.
      expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true);
      await dialog.getByRole('heading', { name: 'In your library' }).waitFor();
      await dialog.getByRole('heading', { name: 'To request' }).waitFor();
      await dialog.getByText('Great for Asha and Ravi').waitFor();
      await dialog.getByText('Great for Asha', { exact: true }).waitFor();
      expect(asked).toEqual(['?kind=movie&profiles=u-asha,u-ravi']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    it('Movie night is on the Movies page too', async () => {
      await mockApis(parent);
      await page.route('**/api/movies', r => r.fulfill(json([])));
      await page.goto(base + '/movies');
      await page.getByRole('button', { name: 'Movie night' }).waitFor();
    });

    it('Why this? opens a sheet with the reason, what matched, where it came from and the split', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/movie/949/why', r => r.fulfill(json(why)));
      await page.goto(base + '/discover/movie/949');
      await page.getByRole('button', { name: /Why this\?/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Why this?' });
      await sheet.getByText('Because you watched Collateral').waitFor();
      for (const word of ['Crime', '1990s', 'English', 'Collateral, Drive']) await sheet.getByText(word, { exact: true }).waitFor();
      await sheet.getByText('70%').waitFor();
      await page.keyboard.press('Escape');
      expect(await sheet.count()).toBe(0);
    });

    it('a For you shelf on the library page has Why this? under each title', async () => {
      await mockApis(parent);
      const title = { id: 'm1', type: 'movie', title: 'Arrival', year: 2016, status: 'available', artwork: {} };
      await page.route('**/api/movies', r => r.fulfill(json([title])));
      await page.route('**/api/movies/shelves', r => r.fulfill(json({ shelves: [{ id: 'for-you', title: 'For you', kind: 'forYou', items: [title] }] })));
      await page.route('**/api/movies/m1/why', r => r.fulfill(json(why)));
      await page.goto(base + '/movies');
      await page.getByRole('button', { name: 'Why this? Arrival' }).click();
      await page.getByRole('dialog', { name: 'Why this?' }).getByText('1990s', { exact: true }).waitFor();
    });

    it('the sliders save after a moment and Reset puts them back', async () => {
      await mockApis(parent);
      let saved: Record<string, number> = { era: 0, region: 0, gems: 0 };
      const puts: Array<Record<string, number>> = [];
      await page.route('**/api/taste-tuning', r => {
        const method = r.request().method();
        if (method === 'PUT') { saved = r.request().postDataJSON(); puts.push(saved); } else if (method === 'DELETE') saved = { era: 0, region: 0, gems: 0 };
        return r.fulfill(json(saved));
      });
      await page.goto(base + '/account');
      await page.getByRole('heading', { name: 'Tune my suggestions' }).waitFor();
      await page.getByRole('slider', { name: 'Newer or classics' }).fill('0.5');
      await page.getByRole('slider', { name: 'Popular or hidden gems' }).fill('-1');
      await vi.waitFor(() => expect(puts.length).toBeGreaterThan(0));
      expect(puts[puts.length - 1]).toEqual({ era: 0.5, region: 0, gems: -1 });
      await page.getByRole('button', { name: 'Reset' }).click();
      await vi.waitFor(async () => expect(await page.getByRole('slider', { name: 'Newer or classics' }).inputValue()).toBe('0'));
      expect(await page.getByRole('slider', { name: 'Popular or hidden gems' }).inputValue()).toBe('0');
      expect(saved).toEqual({ era: 0, region: 0, gems: 0 });
    });
  });

  describe('ambient background', () => {
    const art = (c: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"><rect width="40" height="60" fill="${c}"/></svg>`)}`;
    const withArt = (c: ReturnType<typeof card>, poster?: string) => ({ ...c, artwork: poster ? { poster } : {} });
    const rows = (...items: Array<ReturnType<typeof withArt>>) => json({ rows: [{ id: 'for-you', title: 'For you', kind: 'forYou', items }] });
    const src = () => page.locator('.ambient').getAttribute('data-ambient-src');

    it('shows the first title art, follows the hovered card, and is gone when there is no artwork', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/movie', r => r.fulfill(rows(withArt(heat, art('red')), withArt(dune, art('blue')))));
      await page.goto(base + '/discover');
      await page.waitForFunction(s => document.querySelector('.ambient')?.getAttribute('data-ambient-src') === s, art('red'));
      await page.getByRole('link', { name: 'View Dune' }).hover();
      await page.waitForFunction(s => document.querySelector('.ambient')?.getAttribute('data-ambient-src') === s, art('blue'));
      expect(await src()).toBe(art('blue'));
      await page.mouse.move(0, 0);
      await page.waitForFunction(s => document.querySelector('.ambient')?.getAttribute('data-ambient-src') === s, art('red'));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.route('**/api/discover/movie', r => r.fulfill(rows(withArt(heat))));
      await page.getByRole('radio', { name: 'TV shows' }).click();
      await page.getByRole('radio', { name: 'Movies' }).click();
      await page.getByRole('link', { name: 'View Heat' }).waitFor();
      await page.locator('.ambient').waitFor({ state: 'detached' });
    });

    it('swaps without a fade when the person prefers reduced motion', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/movie', r => r.fulfill(rows(withArt(heat, art('red')))));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      try {
        await page.goto(base + '/discover');
        await page.locator('.ambient-img').waitFor({ state: 'attached' });
        expect(parseFloat(await page.locator('.ambient-img').evaluate(el => getComputedStyle(el).transitionDuration))).toBeLessThan(0.01);
      } finally {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await page.reload();
      await page.locator('.ambient-img').waitFor({ state: 'attached' });
      expect(await page.locator('.ambient-img').evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0.6s');
    });
  });

  it('opens a card to its page with a trailer, and Request sends the source ids', async () => {
    await mockApis(parent);
    await page.goto(base + '/discover');
    await page.getByRole('link', { name: 'View Heat' }).first().click();
    await page.getByRole('heading', { name: 'Heat', level: 1 }).waitFor();
    await page.getByRole('heading', { name: 'Trailer' }).waitFor();
    await page.getByRole('button', { name: 'Request', exact: true }).click();
    // Requested reads as a link to Requests (a greyed-out button hid its status and a remote could not reach it).
    expect(await page.getByRole('link', { name: /^Requested: searching/ }).getAttribute('href')).toBe('/requests');
    expect(requests).toEqual([{ title: 'Heat', mediaType: 'movie', selectedProviderId: '949' }]);
  });

  it('an artist page lists song previews and a music video', async () => {
    await mockApis(parent);
    await page.goto(base + '/discover/artist/27');
    await page.getByRole('button', { name: 'Play a preview of One More Time' }).waitFor();
    await page.getByRole('heading', { name: 'Music video' }).waitFor();
  });

  describe('release radar', () => {
    const own = { id: 'radar:lp:Papercuts', type: 'artist', title: 'Papercuts', artwork: {}, href: '/albums/12', reason: 'New from Linkin Park\nDec 1' };
    const like = { id: 'radar:dp:Homework Redux', type: 'artist', title: 'Homework Redux', artwork: {}, href: '/discover/artist/27?release=Homework%20Redux', reason: 'Daft Punk · Out on Dec 12\nLike Justice' };
    const radar = { id: 'release-radar', title: 'Release radar', kind: 'list', items: [own, like] };

    it('opens first on the Discover Music tab, and its cards say who they are from or like', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/artist', r => r.fulfill(json({ rows: [radar, { id: 'popular', title: 'Trending', kind: 'popular', items: [card('artist', '27', 'Daft Punk', 'Popular now')] }] })));
      await page.goto(base + '/discover');
      await page.getByRole('radio', { name: 'Music' }).click();
      await page.getByRole('heading', { name: 'Release radar' }).waitFor();
      expect(await page.locator('.rail-title').first().innerText()).toBe('Release radar');
      await page.getByText('Like Justice').waitFor();
      await page.getByText('Out on Dec 12', { exact: false }).waitFor();
      await page.getByRole('link', { name: 'View Papercuts' }).click();
      await page.waitForURL('**/albums/12');
    });

    it('a release by an artist outside the library opens the artist page at that release', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/artist', r => r.fulfill(json({ rows: [radar] })));
      await page.route('**/api/discover/artist/27', r => r.fulfill(json({ id: 'artist:27', kind: 'artist', title: 'Daft Punk', genres: [], tracks: [], albums: [
        { title: 'Discovery', year: 2001, date: '2001-03-12' }, { title: 'Homework Redux', year: 2026, date: '2026-12-12' }
      ], hidden: false })));
      await page.goto(base + '/discover');
      await page.getByRole('radio', { name: 'Music' }).click();
      await page.getByRole('link', { name: 'View Homework Redux' }).click();
      await page.waitForURL('**/discover/artist/27?release=Homework%20Redux');
      await page.locator('.dc-album--picked').getByText('Homework Redux').waitFor();
    });
  });

  it('Not interested hides the card and Undo brings it back', async () => {
    await mockApis(parent);
    await page.goto(base + '/discover');
    await page.getByRole('link', { name: 'View Heat' }).first().click();
    await page.getByRole('button', { name: 'Not interested' }).click();
    await page.waitForURL('**/discover');
    await page.getByRole('link', { name: 'View Dune' }).first().waitFor();
    expect(await page.getByRole('link', { name: 'View Heat' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('link', { name: 'View Heat' }).first().waitFor();
    expect(dismissed).toEqual([]);
  });

  describe('My list and Coming soon', () => {
    let saved = false;
    const soon = (id: string, title: string, date: string, what: string, extra: Record<string, unknown> = {}) => ({ id: `movie:${id}`, type: 'movie', title, year: 2026, artwork: {}, href: `/discover/movie/${id}`, date, what, inLibrary: false, saved: false, ...extra });
    const listed = [{ id: 'my-list', title: 'My list', kind: 'list', items: [card('movie', '700', 'Dune: Part Three', 'At home Dec 12')] }];

    it('Save to My list on a film that is not out yet, and Remove undoes it', async () => {
      await mockApis(parent);
      saved = false;
      await page.route('**/api/discover/movie/700', r => r.fulfill(json({ id: 'movie:700', kind: 'movie', title: 'Dune: Part Three', year: 2026, genres: ['Sci-Fi'], providerId: '700', upcoming: true, saved, hidden: false })));
      await page.route('**/api/discover/movie/700/save', r => { saved = r.request().method() === 'POST'; return r.fulfill(json({ ok: true })); });
      await page.goto(base + '/discover/movie/700');
      await page.getByRole('button', { name: 'Save to My list' }).click();
      await page.getByRole('button', { name: 'Remove from My list' }).waitFor();
      expect(saved).toBe(true);
      await page.getByRole('button', { name: 'Remove from My list' }).click();
      await page.getByRole('button', { name: 'Save to My list' }).waitFor();
      expect(saved).toBe(false);
    });

    it('a film that is already out has no Save button', async () => {
      await mockApis(parent);
      await page.goto(base + '/discover/movie/949');
      await page.getByRole('heading', { name: 'Heat', level: 1 }).waitFor();
      expect(await page.getByRole('button', { name: /My list/ }).count()).toBe(0);
    });

    it('a My list row heads the tab when something is saved', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/movie', r => r.fulfill(json({ rows: [...listed, { id: 'popular', title: 'Popular now', kind: 'popular', items: [dune] }] })));
      await page.goto(base + '/discover');
      await page.getByRole('heading', { name: 'My list' }).waitFor();
      expect(await page.locator('.rail-title').first().textContent()).toBe('My list');
      await page.getByText('At home Dec 12').waitFor();
    });

    it('Coming soon groups releases by week and Notify me saves to My list', async () => {
      await mockApis(parent);
      const notified: string[] = [];
      await page.route('**/api/discover/coming-soon', r => r.fulfill(json({ groups: [
        { id: 'this-week', title: 'This week', items: [soon('700', 'Dune: Part Three', '2026-12-05', 'In cinemas')] },
        { id: 'next-week', title: 'Next week', items: [soon('701', 'Heat 2', '2026-12-10', 'At home'), { ...soon('702', 'Andor', '2026-12-11', 'Season 3'), type: 'series', id: 'series:702', inLibrary: true }] },
        { id: 'month-2026-11', title: 'December', items: [soon('703', 'Mercy', '2026-12-24', 'At home', { saved: true })] }
      ] })));
      await page.route(/\/api\/discover\/movie\/\d+\/save$/, r => { notified.push(`${r.request().method()} ${r.request().url().split('/').slice(-2, -1)[0]}`); return r.fulfill(json({ ok: true })); });
      await page.goto(base + '/discover');
      await page.getByRole('radio', { name: 'Coming soon' }).click();
      await page.getByRole('heading', { name: 'This week' }).waitFor();
      expect(await page.locator('.soon-group h2').allTextContents()).toEqual(['This week', 'Next week', 'December']);
      await page.getByText('Sat, Dec 5 · In cinemas').waitFor();
      await page.getByText('Thu, Dec 10 · At home').waitFor();
      // A show already in the library needs no Notify me.
      expect(await page.getByRole('button', { name: /Notify me about Andor/ }).count()).toBe(0);
      await page.locator('.soon-lib').waitFor();
      await page.getByRole('button', { name: 'Notify me about Heat 2' }).click();
      await page.getByRole('button', { name: 'Remove from My list Heat 2' }).waitFor();
      await page.getByRole('button', { name: 'Remove from My list Mercy' }).click();
      await page.getByRole('button', { name: 'Notify me about Mercy' }).waitFor();
      expect(notified).toEqual(['POST 701', 'DELETE 703']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    it('Coming soon says so plainly when nothing is coming', async () => {
      await mockApis(parent);
      await page.route('**/api/discover/coming-soon', r => r.fulfill(json({ groups: [] })));
      await page.goto(base + '/discover');
      await page.getByRole('radio', { name: 'Coming soon' }).click();
      await page.getByText('Nothing you would probably like comes out in the next 90 days.').waitFor();
    });
  });

  it('a Kids profile has no Discover page or link', async () => {
    await mockApis(ava);
    await page.route('**/api/dashboard', r => r.fulfill(json({ kids: true, hero: null, heroCandidates: [], rails: [] })));
    await page.goto(base + '/discover');
    await page.waitForURL(url => new URL(url).pathname === '/');
    expect(await page.locator('.nav').getByText('Discover', { exact: true }).count()).toBe(0);
  });
});

describe('walkthrough of Discover, downloads, statistics and the bell', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const tv = (zoom?: number) => page.evaluate(z => {
    document.documentElement.classList.add('tv');
    if (z) document.documentElement.style.setProperty('--tv-zoom', String(z));
  }, zoom);
  const offTv = () => page.evaluate(() => { document.documentElement.classList.remove('tv'); document.documentElement.style.removeProperty('--tv-zoom'); });
  const focused = () => page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el?.getAttribute('aria-label') ?? el?.textContent?.trim() ?? ''; });
  const row = (id: string, title: string, status: string, mediaId: string, extra: Record<string, unknown> = {}) => ({
    id: `queue-qbittorrent-${id}`, title, status, progress: status === 'completed' ? 100 : 12, mediaId, mediaType: mediaId.startsWith('lidarr') ? 'artist' : 'movie',
    sourceClient: 'qbittorrent', reportedBy: ['qbittorrent'], actions: ['pause', 'resume', 'remove', 'delete-files'], size: '0.9 GB', ...extra
  });
  const downloads = [
    row('a', 'Real Steel 2011', 'completed', 'radarr-52', { year: 2011 }),
    row('b', 'Boom (2003) Hindi', 'completed', 'radarr-64', { year: 2003 }),
    row('c', 'Boom 2003 Hindi', 'downloading', 'radarr-64', { year: 2003 }),
    row('d', 'Juice WRLD - Legends Never Die (2020)', 'completed', 'lidarr-1'),
    row('e', 'Juice WRLD - Fighting Demons (2021)', 'completed', 'lidarr-1')
  ];

  afterEach(async () => {
    await offTv().catch(() => undefined);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  it('Statistics counts the same downloads as the Downloads page, and only unfiled ones as waiting', async () => {
    await page.route(/\/api\/downloads(\?.*)?$/, r => r.fulfill(json(downloads)));
    await page.route('**/api/movies', r => r.fulfill(json([{ id: 'radarr-52', title: 'Real Steel', status: 'available' }, { id: 'radarr-64', title: 'Boom', status: 'missing' }])));
    await page.route('**/api/series', r => r.fulfill(json([])));
    await page.route('**/api/artists', r => r.fulfill(json([{ id: 'lidarr-1', title: 'Juice WRLD', status: 'available' }])));
    await page.route('**/api/artists/lidarr-1/albums', r => r.fulfill(json({ artistId: 'lidarr-1', albums: [{ title: 'Legends Never Die' }, { title: 'Fighting Demons' }] })));
    await page.route(/\/api\/requests(\?.*)?$/, r => r.fulfill(json({ items: [], total: 0 })));
    await page.route('**/api/system/storage', r => r.fulfill(json({ roots: [], mediaBytes: 0, mediaFiles: 0, disk: null, truncated: false, computedAt: new Date().toISOString() })));
    await page.goto(base + '/statistics');
    const tile = page.locator('.ui-stat', { hasText: 'Downloading' });
    // Before: the running Boom was folded into its finished copy (0 downloading) and every album but one vanished.
    await tile.getByText('1 waiting to file').waitFor();
    expect(await tile.locator('.ui-stat-value').textContent()).toBe('1');
    expect(await page.locator('.st-details .ui-badge').textContent()).toBe('5');
    // Only what is still on its way counts as "in transfers".
    expect(await page.getByText('0.9 GB in transfers right now.').count()).toBe(1);
    // The Downloads page does not repeat a year the name already carries.
    await page.goto(base + '/downloads');
    await page.getByRole('radio', { name: /^All/ }).click();
    expect(await page.getByRole('heading', { name: 'Real Steel 2011', exact: true }).textContent()).toBe('Real Steel 2011');
  });

  it('a dialog keeps the focus while the page behind it polls', async () => {
    await page.route(/\/api\/downloads(\?.*)?$/, r => r.fulfill(json([downloads[0]])));
    await page.goto(base + '/downloads');
    await page.getByRole('button', { name: 'More for Real Steel 2011' }).click();
    await page.getByRole('menuitem', { name: /Delete files too/ }).click();
    await page.getByRole('button', { name: 'Cancel' }).focus();
    // The page polls every 4 seconds; each poll used to throw the focus back to the dialog itself.
    await page.waitForRequest(/\/api\/downloads$/, { timeout: 10_000 });
    await page.waitForTimeout(300);
    expect(await focused()).toBe('Cancel');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  it('on a TV, a three-dots menu opens on the screen even though the page is zoomed', async () => {
    await page.route(/\/api\/downloads(\?.*)?$/, r => r.fulfill(json([downloads[0]])));
    await page.goto(base + '/downloads');
    await page.getByRole('button', { name: 'More for Real Steel 2011' }).waitFor();
    await tv(1.5);
    const more = page.getByRole('button', { name: 'More for Real Steel 2011' });
    await more.scrollIntoViewIfNeeded();
    const trigger = (await more.boundingBox())!;
    await more.click();
    const menu = page.locator('body > .more-menu');
    await menu.getByRole('menuitem', { name: /Remove from list/ }).waitFor();
    const box = (await menu.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
    // Right under (or over) its button, not one and a half times as far.
    expect(Math.abs(box.x + box.width - (trigger.x + trigger.width))).toBeLessThan(16);
    await page.keyboard.press('Escape');
  });

  it('on a TV, Left and Right leave a quality list, Back leaves the page, and sliders move with Left and Right', async () => {
    await page.route('**/api/discover/movie/949', r => r.fulfill(json({ id: 'movie:949', kind: 'movie', title: 'Heat', year: 1995, genres: [], providerId: '949', hidden: false })));
    await page.route('**/api/discover/movie/949/trailer', r => r.fulfill(json({ youtubeId: null })));
    await page.route('**/api/quality-profiles**', r => r.fulfill(json({ profiles: [{ id: 1, name: 'Any' }, { id: 4, name: 'HD-1080p' }], defaultName: 'HD-1080p' })));
    await page.goto(base + '/requests');
    await page.goto(base + '/discover/movie/949');
    await tv();
    const quality = page.getByRole('combobox', { name: 'Download quality' });
    await quality.focus();
    await page.keyboard.press('ArrowRight');
    // Before: Right picked the next quality ("Any") and the focus stayed on the list.
    expect(await quality.inputValue()).toBe('');
    expect(await focused()).toBe('Request');
    await quality.focus();
    await page.keyboard.press('Escape');
    await page.waitForURL(url => new URL(url).pathname === '/requests');

    await page.route('**/api/taste-tuning', r => r.fulfill(json(r.request().method() === 'GET' ? { era: 0, region: 0, gems: 0 } : r.request().postDataJSON())));
    await page.goto(base + '/account');
    await tv();
    const era = page.getByRole('slider', { name: 'Newer or classics' });
    await era.focus();
    await page.keyboard.press('ArrowRight');
    expect(await era.inputValue()).toBe('0.05');
    expect(await focused()).toBe('Newer or classics');
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe('Languages');
  });

  it('on a TV, the bell keeps the remote inside its panel and Back closes it without leaving the page', async () => {
    const now = new Date().toISOString();
    await page.route('**/api/notifications', r => r.fulfill(json({ unread: 2, items: [
      { id: 2, type: 'storage.low', title: 'Low disk space: 4.7 GB free', body: '', link: '/settings?s=storage', createdAt: now, read: false },
      { id: 1, type: 'user.signup', title: 'Asha created an account', body: '', link: '/settings?cat=users', createdAt: now, read: false }
    ] })));
    await page.goto(base + '/requests');
    await page.goto(base + '/downloads');
    await tv();
    await page.locator('.nb-button').focus();
    await page.keyboard.press('Enter');
    await page.locator('.nb-panel').waitFor();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.nb-panel'))).toBe(true);
    // A poll redraws the list; the remote keeps its place (the rows used to be rebuilt, dropping the focus to nothing).
    const before = await focused();
    await Promise.all([page.waitForRequest('**/api/notifications'), page.evaluate(() => window.dispatchEvent(new Event('vv-refresh')))]);
    await page.waitForTimeout(200);
    expect(await focused()).toBe(before);
    await page.keyboard.press('Escape');
    await page.locator('.nb-panel').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.classList.contains('nb-button'));
    expect(new URL(page.url()).pathname).toBe('/downloads');
  });

  it('a title opens at its top, not where the list was scrolled to, and All activity lists the notices with their links', async () => {
    const now = new Date().toISOString();
    const card = (n: number) => ({ id: `movie:${900 + n}`, type: 'movie', title: `Film ${n}`, year: 2000, artwork: {}, reason: 'Popular now', href: '/discover/movie/949' });
    await page.route('**/api/discover/movie', r => r.fulfill(json({ rows: Array.from({ length: 8 }, (_, i) => ({ id: `row${i}`, title: `Row ${i}`, kind: 'popular', items: [card(i * 2), card(i * 2 + 1)] })) })));
    await page.route('**/api/discover/movie/949', r => r.fulfill(json({ id: 'movie:949', kind: 'movie', title: 'Heat', year: 1995, overview: 'A crew of thieves.', genres: [], providerId: '949', youtubeId: 'abcdefghijk', hidden: false })));
    await page.route(/youtube|ytimg/, r => r.abort());
    await page.goto(base + '/discover');
    await page.getByRole('link', { name: 'View Film 0' }).waitFor();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByRole('link', { name: 'View Film 15' }).waitFor();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    // Before: the title page opened where the list had been scrolled to, on its trailer rather than its title.
    await page.getByRole('link', { name: 'View Film 15' }).click();
    await page.getByRole('heading', { name: 'Heat', level: 1 }).waitFor();
    await page.getByRole('heading', { name: 'Trailer' }).waitFor();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.route('**/api/activity', r => r.fulfill(json([
      { id: 'notice-2', timestamp: now, service: 'notification', type: 'storage.low', status: 'info', humanReadable: 'Low disk space: 4.7 GB free', link: '/settings?s=storage' },
      { id: 'request-r1', timestamp: now, service: 'radarr', type: 'request', status: 'failed', humanReadable: 'Request 1 could not be added' }
    ])));
    await page.goto(base + '/activity');
    expect(await page.getByRole('link', { name: 'Low disk space: 4.7 GB free' }).getAttribute('href')).toBe('/settings?s=storage');
    // A service reads as what it is for, not its program name.
    await page.getByText(/· Movies/).waitFor();
  });
});
