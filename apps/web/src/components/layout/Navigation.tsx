import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { SvgIcon } from '../ui/SvgIcon';
import { VvLogo } from './VvLogo';
import { UserMenu } from './UserMenu';
import { NotificationBell } from './NotificationBell';
import { RefreshButton } from './RefreshButton';
import type { AuthUser } from '../../lib/api';
import { forViewer } from '../kids/kids-rules';

const LINKS = [
  { to: '/', label: 'Home' },
  { to: '/movies', label: 'Movies' },
  { to: '/series', label: 'TV shows' },
  { to: '/music', label: 'Music' },
  { to: '/discover', label: 'Discover' },
  { to: '/live', label: 'Live TV' },
  { to: '/radio', label: 'Radio' },
  { to: '/videos', label: 'Videos' },
  { to: '/photos', label: 'Photos' },
  { to: '/requests', label: 'Requests' },
  { to: '/downloads', label: 'Downloads' }
];

/** Album and playlist pages belong to Music, though their addresses do not start with /music. */
export const partOf = (to: string, pathname: string) => to === '/music' && /^\/(albums|playlists)\//.test(pathname);

// Less used pages live under one menu so the bar stays readable.
const MORE = [
  { to: '/books', label: 'Books' },
  { to: '/wiki', label: 'Wiki' },
  { to: '/apps', label: 'Apps' },
  { to: '/statistics', label: 'Stats' },
  { to: '/diagnostics', label: 'Diagnostics' },
  { to: '/themes', label: 'Themes' },
  { to: '/settings', label: 'Settings' }
];

/** "More" pages: opens on hover or click, closes on a choice, outside click, Escape or page change. */
function MoreMenu({ extra = [], more }: { extra?: Array<{ to: string; label: string }>; more: Array<{ to: string; label: string }> }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  // A mouse that just opened the menu by hovering it: the click that follows must keep it open, not toggle it shut.
  const openedByHover = useRef(false);
  const { pathname } = useLocation();
  const all = [...extra, ...more];
  const current = all.some(link => link.to === '/' ? pathname === '/' : pathname.startsWith(link.to));

  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  useEffect(() => () => { if (closeTimer.current) window.clearTimeout(closeTimer.current); }, []);

  // Hover opens it on a mouse; a short delay stops it snapping shut while the pointer crosses the gap.
  const hover = (pointerType: string, entering: boolean) => {
    if (pointerType !== 'mouse') return;
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    if (entering) { openedByHover.current = true; setOpen(true); }
    else { openedByHover.current = false; closeTimer.current = window.setTimeout(() => setOpen(false), 180); }
  };

  return (
    <div className="nav-more" ref={wrap} onPointerEnter={e => hover(e.pointerType, true)} onPointerLeave={e => hover(e.pointerType, false)}>
      <button
        ref={button}
        type="button"
        className={`nav-link nav-more-button${current ? ' active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (openedByHover.current) { openedByHover.current = false; setOpen(true); return; }
          setOpen(o => !o);
        }}
      >
        More <SvgIcon name="chevron-down" size={12} />
      </button>
      {open && (
        <div className="nav-more-panel" role="menu">
          {all.map(link => (
            <NavLink key={link.to} to={link.to} end={link.to === '/'} role="menuitem" className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`} onClick={() => setOpen(false)}>
              {link.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

/** How many of the main links fit next to the logo and the buttons; the rest move under More. Recomputed whenever the bar changes size. */
function useFittingLinks(nav: React.RefObject<HTMLElement | null>, brand: React.RefObject<HTMLElement | null>, tools: React.RefObject<HTMLElement | null>, measure: React.RefObject<HTMLElement | null>, count: number) {
  const [fit, setFit] = useState(count);
  useLayoutEffect(() => {
    const bar = nav.current;
    if (!bar) return;
    const compute = () => {
      const m = measure.current;
      // Phones use the tab bar instead of these links.
      if (window.innerWidth <= 860 || !m) { setFit(count); return; }
      // Everything in on-screen pixels: a TV scales the page (zoom), and on-screen rects then differ from the
      // layout sizes (clientWidth, offsetWidth, computed padding). Mixing the two let links spill under the logo.
      const scale = bar.clientWidth ? bar.getBoundingClientRect().width / bar.clientWidth : 1;
      const widths = [...m.children].map(c => c.getBoundingClientRect().width);
      const cs = getComputedStyle(bar);
      const gap = (parseFloat(cs.columnGap) || 16) * scale;
      const room = bar.getBoundingClientRect().width - (parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)) * scale
        - (brand.current?.getBoundingClientRect().width ?? 0) - (tools.current?.getBoundingClientRect().width ?? 0) - gap * 2;
      const between = 18 * scale;
      // The real "More" button (label, chevron and padding), plus a little slack for rounding.
      const moreWidth = (bar.querySelector('.nav-more')?.getBoundingClientRect().width || 78) + 4;
      let used = moreWidth, n = 0;
      for (const w of widths) { if (used + between + w > room) break; used += between + w; n++; }
      setFit(Math.max(0, n));
    };
    compute();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(compute) : null;
    observer?.observe(bar);
    // The tools on the right (activity, bell, account) fill in after the first layout and get wider, without the bar
    // itself changing size: watching only the bar left the first, too-generous fit in place, and the links spilled
    // left under the logo (confirmed at 1280, 1100 and 900px).
    if (tools.current) observer?.observe(tools.current);
    if (brand.current) observer?.observe(brand.current);
    window.addEventListener('resize', compute);
    void document.fonts?.ready.then(compute);
    return () => { observer?.disconnect(); window.removeEventListener('resize', compute); };
  }, [nav, brand, tools, measure, count]);
  return fit;
}

type IconName = Parameters<typeof SvgIcon>[0]['name'];
const SIDE_LIBRARY: Array<{ to: string; label: string; icon: IconName }> = [
  { to: '/movies', label: 'Movies', icon: 'film' },
  { to: '/series', label: 'TV Shows', icon: 'tv' },
  { to: '/music', label: 'Music', icon: 'music-note' },
  { to: '/discover', label: 'Discover', icon: 'sparkle' },
  { to: '/live', label: 'Live TV', icon: 'tv-tab' },
  { to: '/radio', label: 'Radio', icon: 'radio' },
  { to: '/videos', label: 'Videos', icon: 'youtube' },
  { to: '/photos', label: 'Photos', icon: 'image' },
  { to: '/books', label: 'Books', icon: 'book' }
];
const SIDE_MANAGE: Array<{ to: string; label: string; icon: IconName }> = [
  { to: '/requests', label: 'Requests', icon: 'plus' },
  { to: '/downloads', label: 'Downloads', icon: 'download' },
  { to: '/offline', label: 'On this device', icon: 'hdd' },
  { to: '/apps', label: 'Apps', icon: 'grid' },
  { to: '/wiki', label: 'Wiki', icon: 'globe' },
  { to: '/statistics', label: 'Stats', icon: 'chart' },
  { to: '/themes', label: 'Themes', icon: 'palette' },
  { to: '/settings', label: 'Settings', icon: 'gear' }
];

/** Themes that lay the app out with a sidebar (like the Apple TV app on a Mac) instead of a top bar, on wide screens. */
const SIDEBAR_THEMES = new Set(['apple-tv-style']);
function useSidebarLayout(): boolean {
  const read = () => typeof window !== 'undefined' && SIDEBAR_THEMES.has(document.documentElement.dataset.theme ?? '') && window.innerWidth > 900;
  const [on, setOn] = useState(read);
  useEffect(() => {
    const update = () => setOn(read());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    window.addEventListener('resize', update);
    return () => { observer.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  // The page moves over to make room for the sidebar.
  useEffect(() => { document.documentElement.classList.toggle('has-sidebar', on); }, [on]);
  return on;
}

function SideLink({ to, label, icon }: { to: string; label: string; icon: IconName }) {
  const { pathname } = useLocation();
  return (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => `side-link${isActive || partOf(to, pathname) ? ' active' : ''}`}>
      <SvgIcon name={icon} size={20} /> <span>{label}</span>
    </NavLink>
  );
}

function Sidebar({ user, onSignOut, onRefresh }: { user?: AuthUser | null; onSignOut?: () => void; onRefresh?: () => void }) {
  const manage = forViewer(SIDE_MANAGE, user?.isKid);
  return (
    <nav className="sidebar" aria-label="Primary">
      <NavLink to="/" className="sidebar-brand"><VvLogo variant="tile" size={28} /><span>virtuallyView</span></NavLink>
      {user && <SideLink to="/search" label="Search" icon="search" />}
      <SideLink to="/" label="Home" icon="home" />
      <p className="sidebar-group">Library</p>
      {SIDE_LIBRARY.map(l => <SideLink key={l.to} {...l} />)}
      <p className="sidebar-group">Manage</p>
      {manage.map(l => <SideLink key={l.to} {...l} />)}
      {user && (
        <div className="sidebar-foot">
          {onSignOut && <UserMenu user={user} onSignOut={onSignOut} />}
          <span className="sidebar-foot-tools">
            {onRefresh && <RefreshButton onRefresh={onRefresh} />}
            <NotificationBell kid={user.isKid} />
          </span>
        </div>
      )}
    </nav>
  );
}

export function Navigation(props: { user?: AuthUser | null; onSignOut?: () => void; onRefresh?: () => void }) {
  const sidebar = useSidebarLayout();
  return sidebar ? <Sidebar {...props} /> : <TopBar {...props} />;
}

function TopBar({ user, onSignOut, onRefresh }: { user?: AuthUser | null; onSignOut?: () => void; onRefresh?: () => void }) {
  const nav = useRef<HTMLElement>(null);
  const brand = useRef<HTMLAnchorElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const links = forViewer(LINKS, user?.isKid);
  const more = forViewer(MORE, user?.isKid);
  const fit = useFittingLinks(nav, brand, tools, measure, links.length);
  const { pathname } = useLocation();
  return (
    <nav className="nav" aria-label="Primary" ref={nav}>
      <NavLink to="/" className="nav-brand" ref={brand}>
        <VvLogo variant="tile" size={32} />
        <span>virtuallyView</span>
      </NavLink>
      <div className="nav-links">
        {links.slice(0, fit).map(link => (
          <NavLink
            key={link.to}
            to={link.to}
            end={link.to === '/'}
            className={({ isActive }) => `nav-link${isActive || partOf(link.to, pathname) ? ' active' : ''}`}
          >
            {link.label}
          </NavLink>
        ))}
        {/* On phones the links scroll sideways in one row, so the extra pages sit inline instead of in a menu. */}
        {more.map(link => <NavLink key={`m-${link.to}`} to={link.to} className={({ isActive }) => `nav-link nav-link--extra${isActive ? ' active' : ''}`}>{link.label}</NavLink>)}
        <MoreMenu extra={links.slice(fit)} more={more} />
        <div className="nav-measure" ref={measure} aria-hidden="true">{links.map(l => <span key={l.to} className="nav-link">{l.label}</span>)}</div>
      </div>
      <div className="nav-tools" ref={tools}>
        {user && <NavLink to="/search" className="nav-search" aria-label="Search"><SvgIcon name="search" size={19} /></NavLink>}
        {user && onRefresh && <RefreshButton onRefresh={onRefresh} />}
        {user && <NotificationBell kid={user.isKid} />}
        {user && onSignOut && <UserMenu user={user} onSignOut={onSignOut} />}
      </div>
    </nav>
  );
}
