import CastMenu from './CastMenu';
import CastRemote from './CastRemote';
import PlayerInfoPanel, { type PlayerInfo } from './PlayerInfoPanel';
import './subtitle-style.css';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { SubtitleTrack } from './PlyrPlayer';
import { SvgIcon } from '../ui/SvgIcon';
import { toast } from '../ui/Toast';
import { isLite } from '../../lib/perf';
import { moveFocusWithin, type Direction } from '../../lib/dpad';
import type { Party } from '../../lib/useWatchParty';
import { driftAction } from '../../lib/partySync';

export interface EpisodeGroup {
  label: string;
  items: Array<{ id: string; label: string; active: boolean; disabled?: boolean }>;
}

interface VideoPlayerProps {
  /** Direct-play URL (range requests, native seeking). */
  src: string;
  /** When set, the file is converted live: seeking restarts it at `?start=`. */
  transcodeSrc?: string;
  /** Total length; required for a usable seek bar while transcoding. */
  durationSeconds?: number | null;
  poster?: string;
  title?: string;
  /** Shown big in the top bar: the film or show, and (for an episode) which one. */
  heading?: string;
  subheading?: string;
  /** The top bar's back button. */
  onBack?: () => void;
  subtitles?: SubtitleTrack[];
  startAt?: number;
  autoPlay?: boolean;
  onProgress?: (position: number, duration: number) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
  next?: { label: string; onSelect: () => void };
  previous?: { label: string; onSelect: () => void };
  episodes?: { groups: EpisodeGroup[]; onSelect: (id: string) => void };
  /** Converted stream path used when casting to a TV, which is the safest format for any screen. */
  castTranscode?: string;
  /** Watch together: what the others did, and a way to tell them what this viewer did. */
  party?: Pick<Party, 'remote' | 'onLocal' | 'onBuffering' | 'expected' | 'waitingFor' | 'reactions'>;
  /** Audio streams in the file; the menu appears only while converting. */
  audioTracks?: Array<{ index: number; label: string; english?: boolean; foreign?: boolean }>;
  /** Picture-based subtitles (PGS, VobSub). They are drawn onto the video, so they need conversion. */
  imageSubtitles?: Array<{ index: number; label: string }>;
  /** Source height in pixels, to offer only lower qualities. */
  sourceHeight?: number | null;
  /** Heights the quality menu offers instead of the steps under `sourceHeight` (a video whose versions are known). */
  qualities?: number[];
  /** Chapter marks from the file; intro, recap and credits chapters get a skip button. */
  chapters?: Array<{ start: number; end: number; title: string }>;
  /** Intro and credits the server detected; chapters, when the file has them, win. */
  segments?: { intro?: { start: number; end: number }; credits?: { start: number } };
  /** TV episode: offer a manual skip near the start when the file has no chapters. */
  isEpisode?: boolean;
  /** Shown in the subtitle menu only while there are none; searches subtitle sources for this title. */
  onPullSubtitles?: () => Promise<{ success: boolean; message: string }>;
  /** Used to track TV cast sessions and save progress while the TV plays. */
  mediaType?: string;
  mediaId?: string;
  seriesId?: string;
  /** Who is on screen and the synopsis, shown in the Info panel. */
  info?: PlayerInfo;
}

/** The person's last subtitle choice in the menu: turned off stays off for the next film. */
const subsTurnedOff = () => { try { return localStorage.getItem('vv-subs') === 'off'; } catch { return false; } };
const rememberSubs = (v: 'on' | 'off') => { try { localStorage.setItem('vv-subs', v); } catch { /* this visit only */ } };
/** Skip intro / credits buttons, on unless turned off in the player settings. Saved per browser. */
const skipButtonsOn = () => { try { return localStorage.getItem('vv-skip-buttons') !== 'off'; } catch { return true; } };
const rememberSkipButtons = (on: boolean) => { try { localStorage.setItem('vv-skip-buttons', on ? 'on' : 'off'); } catch { /* this visit only */ } };

/** How captions look. Saved per browser in localStorage 'vv-sub-style'. */
interface SubStyle { size: 'small' | 'medium' | 'large' | 'xlarge'; color: 'white' | 'yellow'; background: 'none' | 'shadow' | 'box'; position: 'bottom' | 'raised' }
const SUB_STYLE_DEFAULT: SubStyle = { size: 'medium', color: 'white', background: 'shadow', position: 'bottom' };
const SUB_CHOICES: Array<{ key: keyof SubStyle; label: string; options: Array<[string, string]> }> = [
  { key: 'size', label: 'Size', options: [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['xlarge', 'Extra large']] },
  { key: 'color', label: 'Text colour', options: [['white', 'White'], ['yellow', 'Yellow']] },
  { key: 'background', label: 'Background', options: [['none', 'None'], ['shadow', 'Shadow'], ['box', 'Box']] },
  { key: 'position', label: 'Position', options: [['bottom', 'Bottom'], ['raised', 'Raised']] }
];
const loadSubStyle = (): SubStyle => {
  try {
    const saved = JSON.parse(localStorage.getItem('vv-sub-style') ?? 'null') as Partial<SubStyle> | null;
    // Only known values are kept, so an old or edited value can never break the menu.
    const pick = <K extends keyof SubStyle>(key: K): SubStyle[K] => {
      const options = SUB_CHOICES.find(c => c.key === key)?.options.map(([v]) => v) ?? [];
      const value = saved?.[key];
      return (typeof value === 'string' && options.includes(value) ? value : SUB_STYLE_DEFAULT[key]) as SubStyle[K];
    };
    return { size: pick('size'), color: pick('color'), background: pick('background'), position: pick('position') };
  } catch { return SUB_STYLE_DEFAULT; }
};
const saveSubStyle = (style: SubStyle) => { try { localStorage.setItem('vv-sub-style', JSON.stringify(style)); } catch { /* this visit only */ } };

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const QUALITY_STEPS = [1080, 720, 480, 360];
const HIDE_AFTER_MS = 3200;
const UP_NEXT_SECONDS = 8;
const ARROWS: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

const fmt = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

const Icon = ({ d, size = 22 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={d} /></svg>
);
const ICONS = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  back10: 'M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8zm-1.1 11h-.9v-3.4l-.9.3v-.7l1.7-.6h.1zm3.3-1.8c0 .5-.1.9-.3 1.1-.2.3-.5.4-.9.4s-.7-.1-.9-.4c-.2-.3-.3-.6-.3-1.1v-.6c0-.5.1-.9.3-1.1.2-.3.5-.4.9-.4s.7.1.9.4c.2.3.3.6.3 1.1zm-.9-.7c0-.3 0-.5-.1-.6-.1-.1-.2-.2-.3-.2s-.3.1-.3.2c-.1.1-.1.3-.1.6v.8c0 .3 0 .5.1.6.1.1.2.2.3.2s.3-.1.3-.2c.1-.1.1-.3.1-.6z',
  fwd10: 'M12 5V1l5 5-5 5V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8zm-1.1 11h-.9v-3.4l-.9.3v-.7l1.7-.6h.1zm3.3-1.8c0 .5-.1.9-.3 1.1-.2.3-.5.4-.9.4s-.7-.1-.9-.4c-.2-.3-.3-.6-.3-1.1v-.6c0-.5.1-.9.3-1.1.2-.3.5-.4.9-.4s.7.1.9.4c.2.3.3.6.3 1.1zm-.9-.7c0-.3 0-.5-.1-.6-.1-.1-.2-.2-.3-.2s-.3.1-.3.2c-.1.1-.1.3-.1.6v.8c0 .3 0 .5.1.6.1.1.2.2.3.2s.3-.1.3-.2c.1-.1.1-.3.1-.6z',
  next: 'M6 6l8.5 6L6 18zM16 6h2v12h-2z',
  prev: 'M18 18l-8.5-6L18 6zM6 6h2v12H6z',
  volume: 'M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z',
  mute: 'M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5c0-.2 0-.5 0-.7zM19 12c0 .9-.2 1.8-.5 2.6l1.5 1.5A8.8 8.8 0 0 0 21 12a9 9 0 0 0-7-8.8v2.1c2.9.9 5 3.5 5 6.7zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.3c-.7.5-1.4.9-2.3 1.1v2.1a9 9 0 0 0 3.7-1.8l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2z',
  cc: 'M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm-8 7H9.5v-.5h-2v3h2V13H11v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1zm7 0h-1.5v-.5h-2v3h2V13H18v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1z',
  list: 'M3 13h2v-2H3zm0 4h2v-2H3zm0-8h2V7H3zm4 4h14v-2H7zm0 4h14v-2H7zM7 7v2h14V7z',
  full: 'M7 14H5v5h5v-2H7zm-2-4h2V7h3V5H5zm12 7h-3v2h5v-5h-2zM14 5v2h3v3h2V5z',
  exitFull: 'M5 16h3v3h2v-5H5zm3-8H5v2h5V5H8zm6 11h2v-3h3v-2h-5zm2-11V5h-2v5h5V8z'
};

export default function VideoPlayer({
  src, transcodeSrc, durationSeconds, poster, title, heading, subheading, onBack, subtitles = [], startAt = 0, autoPlay = true,
  onProgress, onEnded, onError, next, previous, episodes, audioTracks = [], imageSubtitles = [], sourceHeight, qualities, chapters = [], segments, isEpisode = false, party, castTranscode, onPullSubtitles,
  mediaType, mediaId, seriesId, info
}: VideoPlayerProps) {
  const [pulling, setPulling] = useState(false);
  const [pullNote, setPullNote] = useState<string | null>(null);
  // Bumped whenever the item itself changes, so a pull started on one episode can't land its
  // result on whatever episode is showing by the time the search actually finishes.
  const pullToken = useRef(0);
  const sessionRetried = useRef(false);
  const pullStarted = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const resumeApplied = useRef(false);
  const wantPlay = useRef(autoPlay);
  const partyRef = useRef(party);
  partyRef.current = party;
  // Set while a remote change is being applied, so it is not echoed back.
  const applyingUntil = useRef(0);
  const positionRef = useRef(0);

  // Choosing another audio language in a file that plays directly switches it to live conversion.
  const [converting, setConverting] = useState(false);
  const [manualSkipUsed, setManualSkipUsed] = useState(false);
  const [skipButtons, setSkipButtons] = useState(skipButtonsOn);
  const conversionSrc = transcodeSrc ?? castTranscode;
  const isTranscode = !!transcodeSrc || (converting && !!conversionSrc);
  const [offset, setOffset] = useState(isTranscode ? Math.floor(startAt) : 0);
  const [time, setTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const rateRef = useRef(1);
  rateRef.current = rate;
  const [subIndex, setSubIndex] = useState(-1);
  const [menu, setMenu] = useState<null | 'settings' | 'subs' | 'episodes' | 'cast'>(null);
  const [subStyle, setSubStyle] = useState<SubStyle>(loadSubStyle);
  useEffect(() => saveSubStyle(subStyle), [subStyle]);
  // Values come from SUB_CHOICES, so each one is one of the SubStyle options.
  const pickSubStyle = (key: keyof SubStyle, value: string) => setSubStyle(s => ({ ...s, [key]: value }) as SubStyle);
  // The Info panel: opening it pauses the film, and closing it resumes only if it was playing.
  const [infoOpen, setInfoOpen] = useState(false);
  const infoOpenRef = useRef(false);
  infoOpenRef.current = infoOpen;
  const infoWasPlaying = useRef(false);
  const [audioIndex, setAudioIndex] = useState(0);
  const [quality, setQuality] = useState(0);
  // Stall watch: a few genuine buffering pauses in a minute (not the ones right after a start, seek or
  // source change) means the link or the converter cannot keep up at this quality, so step down once.
  const stalls = useRef<number[]>([]);
  const quietUntil = useRef(Date.now() + 8000);
  const [qualityNote, setQualityNote] = useState<string | null>(null);
  const [burnIndex, setBurnIndex] = useState(-1);
  const [visible, setVisible] = useState(true);
  const shownRef = useRef(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [trick, setTrick] = useState<{ interval: number; width: number; height: number; cols: number; rows: number; count: number } | null>(null);
  const trickBase = src.split('?')[0];
  const [failed, setFailed] = useState<string | null>(null);
  const [upNext, setUpNext] = useState<number | null>(null);

  const [cast, setCast] = useState<{ token: string; origin: string } | null>(null);
  // Sent to a TV: this page stays paused (nothing here may start it again) until the person takes it back.
  const [onTv, setOnTv] = useState<{ id: string; name: string } | null>(null);
  const onTvRef = useRef(onTv);
  onTvRef.current = onTv;
  // Where the TV last was, in case it cannot say any more when the viewer takes the video back.
  const tvAt = useRef(0);

  // On mount, check whether this item is already playing on a TV (session survived a page reload).
  useEffect(() => {
    if (!mediaId) return;
    fetch('/api/cast/active').then(r => r.ok ? r.json() : null).then((data: { sessions?: Array<{ deviceId: string; deviceName: string; mediaId: string }> } | null) => {
      if (!data?.sessions) return;
      const match = data.sessions.find(s => s.mediaId === mediaId);
      if (match) setOnTv({ id: match.deviceId, name: match.deviceName });
    }).catch(() => undefined);
  }, [mediaId]);
  // Safari (and the many TV and embedded browsers built on the same engine) refuse to play a live
  // fragmented-MP4 stream from a plain <video src> at all, even though the bytes are fine: HLS is what
  // they actually expect for a stream whose length is not known up front, and they play it natively, no
  // extra library needed. Everyone else keeps the existing progressive stream unchanged. A cast receiver
  // keeps using the progressive endpoint too: it is the one format proven to work on any TV over Cast.
  //
  // canPlayType alone is no longer enough to tell them apart: newer Chromium builds now also answer
  // truthy for HLS (an experimental native player of their own), but, confirmed live, Chromium's demuxer
  // fails to parse this server's HLS output on a seek ("DEMUXER_ERROR_COULD_NOT_PARSE") - the exact
  // "could not decode the video" every seek used to show, after the only browser that actually needs
  // HLS here (Safari) was no longer the only one being routed onto it. A classic Safari sniff (true
  // WebKit, not a Chromium browser merely built on it) keeps Chromium on the progressive path that is
  // already proven to work, while still giving Safari the HLS it genuinely needs.
  const [canNativeHls] = useState(() => {
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return false;
    if (document.createElement('video').canPlayType('application/vnd.apple.mpegurl') === '') return false;
    return /^((?!chrome|crios|crmo|android).)*safari/i.test(navigator.userAgent);
  });
  const useHls = isTranscode && canNativeHls && !cast;
  const transcodeQuery = `start=${offset}${audioIndex ? `&audio=${audioIndex}` : ''}${quality ? `&height=${quality}` : ''}${burnIndex >= 0 ? `&burn=${burnIndex}` : ''}`;
  const baseSrc = isTranscode
    ? (useHls ? `${conversionSrc}/hls/${offset}_${audioIndex}_${quality}_${burnIndex}/index.m3u8?${transcodeQuery}` : `${conversionSrc}${conversionSrc?.includes('?') ? '&' : '?'}${transcodeQuery}`)
    : src;
  // A cast receiver has no login cookie: it gets an absolute address with a signed, expiring token.
  const videoSrc = cast ? `${cast.origin}${baseSrc}${baseSrc.includes('?') ? '&' : '?'}st=${cast.token}` : baseSrc;
  // Seek-bar preview pictures: made once per file on the server, so ask again
  // every so often until they are ready.
  useEffect(() => {
    setTrick(null);
    if (!trickBase.startsWith('/api/stream/')) return;
    let cancelled = false;
    let timer: number | undefined;
    const load = async (tries: number) => {
      try {
        const j = (await (await fetch(`${trickBase}/trickplay`)).json()) as { state?: string; interval: number; width: number; height: number; cols: number; rows: number; count: number };
        if (cancelled) return;
        if (j.state === 'ready') setTrick(j);
        else if (j.state === 'pending' && tries < 60) timer = window.setTimeout(() => void load(tries + 1), 15000);
      } catch { /* no previews; the bar still works */ }
    };
    void load(0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [trickBase]);
  const total = isTranscode ? (durationSeconds ?? 0) : mediaDuration;
  const position = isTranscode ? offset + time : time;
  positionRef.current = position;
  const emit = useCallback((playingNow: boolean, at?: number) => {
    const binding = partyRef.current;
    if (!binding || Date.now() < applyingUntil.current) return;
    binding.onLocal(playingNow, at ?? positionRef.current, rateRef.current);
  }, []);
  const shown = scrub ?? position;
  const pct = total > 0 ? Math.min(100, (shown / total) * 100) : 0;
  const bufPct = total > 0 ? Math.min(100, ((isTranscode ? offset + buffered : buffered) / total) * 100) : 0;

  const SKIP_RE = /^(intro|introduction|opening|op|recap|previously|prologue|title sequence|credits|end credits|ending|outro|ed)\b/i;
  const { intro, credits } = segments ?? {};
  // Chapter marks first, then what the server detected, read as if it were a chapter.
  const skipChapter = chapters.find(c => SKIP_RE.test(c.title.trim()) && position >= c.start && position < c.end - 1)
    ?? (intro && position >= intro.start && position < intro.end - 1 ? { ...intro, title: 'Intro' }
      : credits && total > credits.start && position >= credits.start && position < total - 1 ? { start: credits.start, end: total, title: 'Credits' } : undefined);
  const skipIsCredits = skipChapter ? /credit|ending|outro|^ed\b/i.test(skipChapter.title) : false;
  // Without chapter marks or a detected intro the intro is a guess: offer a skip early on, once.
  const manualSkip = !skipChapter && !intro && isEpisode && chapters.length === 0 && !manualSkipUsed && position > 5 && position < 150;
  const skipLabel = !skipButtons || failed || upNext !== null ? null
    : skipChapter ? (skipIsCredits ? (next ? 'Next episode' : 'Skip credits') : /recap|previously/i.test(skipChapter.title) ? 'Skip recap' : 'Skip intro')
    : manualSkip ? 'Skip intro' : null;
  const skipRef = useRef<HTMLButtonElement>(null);
  // A TV remote has no pointer: put the skip button under the remote's OK button the moment it appears.
  useEffect(() => {
    if (skipLabel && document.documentElement.classList.contains('tv')) skipRef.current?.focus({ preventScroll: true });
  }, [skipLabel]);
  const currentChapter = chapters.find(c => position >= c.start && position < c.end);

  const wake = useCallback(() => {
    setVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setVisible(false);
    }, HIDE_AFTER_MS);
  }, []);

  useEffect(() => () => { if (hideTimer.current) window.clearTimeout(hideTimer.current); }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || onTvRef.current) return;
    if (v.paused || v.ended) { wantPlay.current = true; void v.play().catch(() => setPlaying(false)); }
    else { wantPlay.current = false; v.pause(); }
  }, []);

  const openInfo = useCallback(() => {
    const v = videoRef.current;
    infoWasPlaying.current = !!v && !v.paused && !onTvRef.current;
    v?.pause();
    setMenu(null);
    setInfoOpen(true);
  }, []);
  const closeInfo = useCallback(() => {
    setInfoOpen(false);
    if (!infoWasPlaying.current) return;
    infoWasPlaying.current = false;
    wantPlay.current = true;
    void videoRef.current?.play().catch(() => setPlaying(false));
  }, []);

  const seekTo = useCallback((target: number) => {
    const v = videoRef.current;
    if (!v) return;
    const max = total > 0 ? total - 0.5 : Number.POSITIVE_INFINITY;
    const t = Math.max(0, Math.min(target, max));
    setUpNext(null);
    quietUntil.current = Date.now() + 5000;
    emit(!v.paused, t);
    // A short skip inside what the conversion has already delivered just moves within it: restarting
    // ffmpeg for every ±10s cost a spinner and a cold start for data that was already here.
    const local = t - offset;
    const within = (ranges: TimeRanges) => { for (let i = 0; i < ranges.length; i++) if (local >= ranges.start(i) && local <= ranges.end(i) - 0.5) return true; return false; };
    if (isTranscode && local >= 0 && within(v.buffered) && within(v.seekable)) {
      v.currentTime = local;
      setTime(local);
      return;
    }
    if (isTranscode) {
      wantPlay.current = !v.paused || wantPlay.current;
      setTime(0);
      setWaiting(true);
      setOffset(Math.floor(t));
    } else {
      v.currentTime = t;
      setTime(t);
    }
  }, [isTranscode, total, emit, offset]);
  // A page's own chapter list asks for a jump with a 'vp-seek' event, which also works while converting.
  useEffect(() => {
    const el = wrapRef.current;
    const onSeek = (e: Event) => seekTo((e as CustomEvent<number>).detail);
    el?.addEventListener('vp-seek', onSeek);
    return () => el?.removeEventListener('vp-seek', onSeek);
  }, [seekTo]);

  // Changing audio track or quality re-runs the conversion from where we are.
  const restartWith = (apply: () => void) => {
    wantPlay.current = videoRef.current ? !videoRef.current.paused || wantPlay.current : true;
    // A direct file that has not jumped to the resume point yet (light mode switches to 720p at once) restarts there.
    const at = isTranscode ? position : resumeApplied.current ? (videoRef.current?.currentTime ?? position) : startAt;
    setOffset(Math.floor(at));
    setTime(0);
    setWaiting(true);
    apply();
  };

  // Picking a quality works the same from direct play: it switches to a conversion at that height.
  const chooseQuality = (q: number) => {
    // Auto on a file that plays as it is goes back to the file itself (it kept converting at full size), unless
    // another audio track or picture subtitles still need the conversion.
    const v = videoRef.current;
    if (q === 0 && converting && !transcodeSrc && audioIndex === 0 && burnIndex < 0 && v) {
      const at = position;
      wantPlay.current = !v.paused || wantPlay.current;
      v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true });
      setTime(at);
      setWaiting(true);
      setConverting(false);
      setQuality(0);
      return;
    }
    restartWith(() => { if (q !== 0) setConverting(true); setQuality(q); });
  };

  const noteStall = () => {
    const now = Date.now();
    if (now < quietUntil.current || !conversionSrc || cast) return;
    stalls.current = [...stalls.current.filter(at => now - at < 60_000), now];
    if (stalls.current.length < 3) return;
    stalls.current = [];
    const current = quality || sourceHeight || 1080;
    const next = QUALITY_STEPS.find(q => q < current);
    if (!next) return;
    chooseQuality(next);
    setQualityNote(`Playback kept pausing to load, so quality was lowered to ${next}p. Change it any time from the quality menu.`);
  };
  useEffect(() => {
    if (!qualityNote) return;
    const t = window.setTimeout(() => setQualityNote(null), 7000);
    return () => window.clearTimeout(t);
  }, [qualityNote]);

  const sign = async (path: string) => {
    const res = await fetch('/api/stream-token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
    const data = (await res.json()) as { token?: string; origin?: string; message?: string };
    if (!res.ok || !data.token || !data.origin) throw new Error(data.message ?? 'Could not prepare the cast link.');
    return { token: data.token, origin: data.origin };
  };

  const browserCastSupported = typeof HTMLVideoElement !== 'undefined' &&
    ('remotePlayback' in HTMLVideoElement.prototype || 'webkitShowPlaybackTargetPicker' in HTMLVideoElement.prototype);

  // Chromecast (Chrome, Edge) and AirPlay (Safari): the browser finds the devices, we hand it a link they can open.
  const castFromBrowser = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      const link = await sign((isTranscode ? (conversionSrc ?? src) : src).split('?')[0] ?? src);
      const resumeAt = positionRef.current;
      if (!isTranscode) v.addEventListener('loadedmetadata', () => { v.currentTime = resumeAt; void v.play().catch(() => undefined); }, { once: true });
      setCast(link);
      window.setTimeout(() => {
        const remote = (v as HTMLVideoElement & { remotePlayback?: { prompt: () => Promise<void> } }).remotePlayback;
        if (remote?.prompt) remote.prompt().catch(() => undefined);
        else (v as HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }).webkitShowPlaybackTargetPicker?.();
      }, 500);
    } catch (err) {
      setFailed((err as Error).message);
    }
  };

  // DLNA / Chromecast: the server tells the TV what to play, so this page can be closed.
  const castToDevice = async (device: { id: string; name: string }, from = positionRef.current): Promise<string> => {
    const start = Math.floor(from);
    // The original file when the TV can play it (its remote then seeks), the conversion otherwise: the server decides.
    const path = castTranscode ? `${castTranscode}?start=${start}` : src;
    const body: Record<string, unknown> = { device: device.id, path, title, start };
    if (castTranscode) body.direct = src.split('?')[0];
    if (audioIndex) body.audio = audioIndex;
    if (burnIndex >= 0) body.burn = burnIndex;
    const sub = subtitles[subIndex];
    if (sub) body.subtitle = { path: sub.src.split('?')[0], label: sub.label, lang: sub.srclang };
    if (mediaType) body.mediaType = mediaType;
    if (mediaId) body.mediaId = mediaId;
    if (seriesId) body.seriesId = seriesId;
    if (durationSeconds) body.duration = durationSeconds;
    if (poster) body.poster = poster;
    const res = await fetch('/api/cast/play', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) throw new Error(data.message ?? 'The TV did not accept it.');
    wantPlay.current = false;
    videoRef.current?.pause();
    setOnTv(device);
    setMenu(null);
    return data.message ?? `Playing on ${device.name}.`;
  };

  /** Stop the TV; `here` resumes watching on this screen from where the TV was. */
  const leaveTv = (here: boolean) => {
    const device = onTvRef.current;
    if (!device) return;
    setOnTv(null);
    void (async () => {
      try {
        const res = await fetch('/api/cast/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: device.id }) });
        const data = (await res.json()) as { position?: number };
        const at = res.ok && data.position ? data.position : tvAt.current;
        if (at > 0) seekTo(at);
      } catch { /* best effort */ }
      if (here) { wantPlay.current = true; void videoRef.current?.play().catch(() => setPlaying(false)); }
    })();
  };

  // Subtitles picked while the TV plays go to the TV: it is sent again, from where it is, with them.
  const castSubs = useRef('');
  useEffect(() => {
    const key = `${subIndex}|${burnIndex}`;
    if (!onTv) { castSubs.current = ''; return; }
    if (!castSubs.current) { castSubs.current = key; return; }
    if (castSubs.current === key) return;
    castSubs.current = key;
    castToDevice(onTv, tvAt.current)
      .then(() => toast(subIndex < 0 && burnIndex < 0 ? `Subtitles off on ${onTv.name}` : `Subtitles on ${onTv.name}`))
      .catch((err: Error) => toast(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onTv, subIndex, burnIndex]);

  const skip = useCallback((delta: number) => seekTo(position + delta), [seekTo, position]);

  // Apply what someone else in the watch party just did (or the room's hold while someone buffers).
  const remoteSeq = party?.remote?.seq;
  useEffect(() => {
    const p = partyRef.current;
    const remote = p?.remote;
    const v = videoRef.current;
    if (!p || !remote || !v) return;
    applyingUntil.current = Date.now() + 700;
    if (remote.rate !== rateRef.current) setRate(remote.rate);
    const target = p.expected() ?? remote.position;
    if (Math.abs(target - positionRef.current) > 1.5) seekTo(target);
    wantPlay.current = remote.playing;
    if (remote.playing && p.waitingFor.length === 0) void v.play().catch(() => setPlaying(false));
    else v.pause();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteSeq]);

  // Every few seconds compare with the shared clock: nudge the speed for a small drift, seek for a big one.
  const inParty = !!party;
  useEffect(() => {
    if (!inParty) return;
    let restore: number | undefined;
    const timer = window.setInterval(() => {
      const v = videoRef.current;
      const want = partyRef.current?.expected();
      if (!v || want == null || v.paused || waiting || Date.now() < applyingUntil.current) return;
      const act = driftAction(positionRef.current - want, rateRef.current);
      if (act.kind === 'none') return;
      applyingUntil.current = Date.now() + 700;
      if (act.kind === 'seek') { seekTo(want); return; }
      v.playbackRate = act.rate;
      window.clearTimeout(restore);
      restore = window.setTimeout(() => { applyingUntil.current = Date.now() + 300; v.playbackRate = rateRef.current; }, act.ms);
    }, 3000);
    return () => { window.clearInterval(timer); window.clearTimeout(restore); };
  }, [inParty, waiting, seekTo]);

  // Tell the room when this player has been stuck loading for a moment, so the others wait for it.
  useEffect(() => {
    const p = partyRef.current;
    if (!p || !waiting) return;
    let told = false;
    const timer = window.setTimeout(() => { told = true; p.onBuffering(true); }, 400);
    return () => { window.clearTimeout(timer); if (told) p.onBuffering(false); };
  }, [waiting, inParty]);

  // New transcode offset = new URL: reload and keep playing if it was playing.
  const firstSrc = useRef(true);
  useEffect(() => {
    if (firstSrc.current) { firstSrc.current = false; return; }
    const v = videoRef.current;
    if (!v) return;
    quietUntil.current = Date.now() + 8000;
    stalls.current = [];
    setFailed(null);
    v.load();
    if (wantPlay.current) void v.play().catch(() => setPlaying(false));
  }, [videoSrc]);

  // Reset when the item itself changes (the next episode, in the same player so full screen stays on). Done while
  // rendering, so the new item's address is right from the start instead of first asking for it at the old place.
  const item = `${src}|${transcodeSrc ?? ''}`;
  const [itemShown, setItemShown] = useState(item);
  if (itemShown !== item) {
    setItemShown(item);
    resumeApplied.current = false;
    wantPlay.current = autoPlay;
    pullToken.current++;
    pullStarted.current = false;
    setMenu(null);
    setFailed(null);
    setUpNext(null);
    setSubIndex(-1);
    setAudioIndex(0);
    setConverting(false);
    setManualSkipUsed(false);
    setQuality(0);
    setBurnIndex(-1);
    setOffset(transcodeSrc ? Math.floor(startAt) : 0);
    setTime(0);
    setWaiting(true);
    setPulling(false);
    setPullNote(null);
  }

  useEffect(() => {
    const v = videoRef.current;
    if (v) { v.volume = volume; v.muted = muted; v.playbackRate = rate; }
  }, [volume, muted, rate, videoSrc]);

  // A film or episode in another language (a Bollywood film, say) with no English audio: English subtitles on by
  // default, once both lists are known, unless the person has turned subtitles off. English audio needs none, and
  // neither does audio with no language tag (most of it is English: an English film came up with subtitles on).
  const subsChosenFor = useRef('');
  useEffect(() => {
    if (subsChosenFor.current === src || !audioTracks.length || !subtitles.length) return;
    subsChosenFor.current = src;
    const english = subtitles.findIndex(t => t.srclang === 'en' || /^english/i.test(t.label));
    if (english >= 0 && audioTracks.some(t => t.foreign) && !audioTracks.some(t => t.english) && !subsTurnedOff()) setSubIndex(english);
  }, [src, audioTracks, subtitles]);

  // A device that struggles (TV browsers, no graphics acceleration): start at 720p, converted on the server,
  // which is far lighter to decode and draw than the original 1080p or 4K. The person can still pick Auto.
  const liteQualityFor = useRef('');
  useEffect(() => {
    if (liteQualityFor.current === src || !isLite() || !conversionSrc || (sourceHeight ?? 0) <= 720 || quality !== 0) return;
    liteQualityFor.current = src;
    chooseQuality(720);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, sourceHeight, conversionSrc]);

  // A film whose own language is not English but which carries an English dub: start with the English audio.
  const audioChosenFor = useRef('');
  useEffect(() => {
    if (audioChosenFor.current === src || !audioTracks.length) return;
    audioChosenFor.current = src;
    const english = audioTracks.find(t => t.english);
    if (!english || audioTracks[0]?.english || english.index === audioIndex || !conversionSrc) return;
    restartWith(() => { if (english.index !== 0) setConverting(true); setAudioIndex(english.index); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, audioTracks]);

  const subKey = useMemo(() => `${subtitles.map(s => s.src).join('|')}@${offset}`, [subtitles, offset]);
  // Subtitles that arrive while watching (pulled or uploaded) switch on at once, with a way back.
  const knownSubs = useRef<{ src: string; list: Set<string> } | null>(null);
  useEffect(() => {
    const list = new Set(subtitles.map(t => t.src));
    const known = knownSubs.current;
    knownSubs.current = { src, list };
    if (!known || known.src !== src) return; // a new film or episode: its own list, nothing "arrived"
    // The first load of this item's list is not an arrival; only tracks added after it (a pull, an upload).
    if (!known.list.size && !pullStarted.current) return;
    pullStarted.current = false;
    const added = subtitles.findIndex(t => !known.list.has(t.src));
    if (added < 0) return;
    const before = subIndex;
    setSubIndex(added);
    setMenu(null);
    toast(`${subtitles[added]!.label} subtitles on`, { action: { label: 'Undo', run: () => setSubIndex(before) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtitles, src]);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // After a seek the tracks are replaced and the browser may switch another language on by itself: only the chosen one shows.
    const apply = () => {
      for (let i = 0; i < v.textTracks.length; i++) {
        const want = i === subIndex ? 'showing' : 'disabled';
        if (v.textTracks[i].mode !== want) v.textTracks[i].mode = want;
      }
    };
    apply();
    v.textTracks.addEventListener('change', apply);
    v.textTracks.addEventListener('addtrack', apply);
    return () => { v.textTracks.removeEventListener('change', apply); v.textTracks.removeEventListener('addtrack', apply); };
  }, [subIndex, subKey, videoSrc]);

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === wrapRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const togglePip = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture();
    else void v.requestPictureInPicture?.().catch(() => {});
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While the Info panel is open the film stays paused; its own Escape handler closes it.
      if (infoOpenRef.current) return;
      const t = e.target as HTMLElement | null;
      const tv = document.documentElement.classList.contains('tv');
      // On a TV the volume slider is just another stop (the TV has its own volume), so the remote cannot get stuck on it.
      const slider = tv && t instanceof HTMLInputElement && t.type === 'range';
      if (t && ((t.tagName === 'INPUT' && !slider) || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const wrap = wrapRef.current;
      // A TV remote: on a button, the arrows move between the player's buttons and OK presses it; on the picture,
      // OK plays or pauses, left and right skip, and up or down brings the buttons.
      if (wrap && tv) {
        const dir = ARROWS[e.key];
        // The seek bar keeps left and right for skipping.
        const onButton = !!t && t !== wrap && wrap.contains(t) && !(t.matches('[role="slider"]') && (dir === 'left' || dir === 'right'));
        if (onButton) {
          if (e.key === 'Escape') {
            e.preventDefault();
            const opener = menu ? t.closest('.vp-menu-wrap')?.querySelector<HTMLElement>(':scope > button') : null;
            setMenu(null);
            (opener ?? wrap).focus({ preventScroll: true });
          } else if (!shownRef.current && (dir || e.key === 'Enter' || e.key === ' ')) e.preventDefault(); // hidden: the first press only shows them
          else if (dir) {
            e.preventDefault();
            // An open menu keeps the arrows between itself and its button (the seek bar is not the next stop up).
            const scope = (menu && t.closest<HTMLElement>('.vp-menu-wrap')) || wrap;
            if (!moveFocusWithin(scope, dir) && dir === 'up' && scope === wrap) wrap.focus({ preventScroll: true });
          }
          else return;
          wake();
          return;
        }
        if (e.key === 'Enter' && (!t || t === wrap || t === document.body)) { e.preventDefault(); togglePlay(); wake(); return; }
        if (dir === 'up' || dir === 'down') { e.preventDefault(); wake(); wrap.querySelector<HTMLElement>('.vp-controls .vp-btn--main')?.focus({ preventScroll: true }); return; }
      }
      switch (e.key) {
        case ' ': case 'k': e.preventDefault(); togglePlay(); break;
        case 'ArrowLeft': e.preventDefault(); skip(-10); break;
        case 'ArrowRight': e.preventDefault(); skip(10); break;
        case 'ArrowUp': e.preventDefault(); setVolume(v => Math.min(1, v + 0.1)); setMuted(false); break;
        case 'ArrowDown': e.preventDefault(); setVolume(v => Math.max(0, v - 0.1)); break;
        case 'm': setMuted(m => !m); break;
        case 'f': toggleFullscreen(); break;
        case 'c': if (subtitles.length) setSubIndex(i => (i >= 0 ? -1 : 0)); break;
        case 'n': if (next) next.onSelect(); break;
        default: return;
      }
      wake();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, skip, toggleFullscreen, wake, next, subtitles.length, menu]);

  // Up-next countdown after an episode ends.
  useEffect(() => {
    if (upNext === null) return;
    if (upNext <= 0) { setUpNext(null); next?.onSelect(); return; }
    const id = window.setTimeout(() => setUpNext(n => (n === null ? null : n - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [upNext, next]);

  const seekFromPointer = (clientX: number) => {
    const bar = barRef.current;
    if (!bar || total <= 0) return null;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return { ratio, t: ratio * total };
  };
  const onBarDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const hit = seekFromPointer(e.clientX);
    if (!hit) return;
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    setScrub(hit.t);
  };
  const onBarMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const hit = seekFromPointer(e.clientX);
    if (!hit) return;
    setHover({ x: hit.ratio * 100, t: hit.t });
    if (scrub !== null) setScrub(hit.t);
  };
  const onBarUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (scrub === null) return;
    const hit = seekFromPointer(e.clientX);
    const target = hit ? hit.t : scrub;
    setScrub(null);
    seekTo(target);
  };

  // Start again from where it stopped (not from where this conversion began, nor from the top of the file).
  const retry = () => {
    const v = videoRef.current;
    if (!v) return;
    setFailed(null);
    sessionRetried.current = false;
    const at = position;
    if (isTranscode) { restartWith(() => undefined); if (Math.floor(at) !== offset) return; }
    else { setWaiting(true); v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true }); }
    v.load();
    void v.play().catch(() => setPlaying(false));
  };

  const reportError = (message: string) => {
    setFailed(message);
    setWaiting(false);
    onError?.(message);
  };

  const shown_ = visible || !playing || !!menu || infoOpen;
  shownRef.current = shown_;
  // The pointer hides only while a film plays untouched; any movement brings it back at once.
  const cls = `vp${shown_ ? ' vp--show' : ' vp--idle'}${fullscreen ? ' vp--fs' : ''}`;

  return (
    <div
      ref={wrapRef}
      data-dpad="own"
      className={cls}
      data-sub-size={subStyle.size}
      data-sub-color={subStyle.color}
      data-sub-bg={subStyle.background}
      data-sub-pos={subStyle.position}
      onPointerMove={wake}
      onPointerDown={wake}
      onMouseLeave={() => { if (playing && !fullscreen) setVisible(false); }}
      onTouchStart={wake}
      tabIndex={-1}
    >
      <video
        ref={videoRef}
        className="vp-video"
        src={videoSrc}
        poster={poster}
        autoPlay={autoPlay}
        playsInline
        x-webkit-airplay="allow"
        onClick={() => { if (menu) setMenu(null); else togglePlay(); }}
        onDoubleClick={toggleFullscreen}
        onPlay={e => { if (onTvRef.current) { e.currentTarget.pause(); return; } setPlaying(true); wake(); emit(true); }}
        onPause={() => { setPlaying(false); setVisible(true); emit(false); }}
        onRateChange={e => { if (Date.now() >= applyingUntil.current) emit(!e.currentTarget.paused); }}
        onWaiting={() => { setWaiting(true); noteStall(); }}
        onPlaying={() => { setWaiting(false); setPlaying(true); sessionRetried.current = false; }}
        onCanPlay={() => setWaiting(false)}
        onLoadedMetadata={e => {
          const v = e.currentTarget;
          setMediaDuration(Number.isFinite(v.duration) ? v.duration : 0);
          v.playbackRate = rate;
          if (!resumeApplied.current) {
            resumeApplied.current = true;
            if (!isTranscode && startAt > 0) { try { v.currentTime = startAt; } catch { /* not seekable yet */ } }
          }
        }}
        onDurationChange={e => { if (Number.isFinite(e.currentTarget.duration)) setMediaDuration(e.currentTarget.duration); }}
        onTimeUpdate={e => {
          const v = e.currentTarget;
          setTime(v.currentTime);
          if (v.buffered.length) setBuffered(v.buffered.end(v.buffered.length - 1));
          const dur = isTranscode ? (durationSeconds ?? 0) : v.duration;
          if (dur > 0) onProgress?.((isTranscode ? offset : 0) + v.currentTime, dur);
        }}
        onEnded={() => {
          setPlaying(false);
          setVisible(true);
          onEnded?.();
          if (next) setUpNext(UP_NEXT_SECONDS);
        }}
        onError={e => {
          const code = e.currentTarget.error?.code;
          // The server predicts direct play from codec/container names alone, which a real file can
          // still defeat (a broken chapter track, a channel layout the browser's decoder won't touch,
          // anything a name match can't see). The first time that happens, retry once through the same
          // server-side conversion already used for files predicted to need it, instead of giving up -
          // conversionSrc exists whenever ffmpeg is on the server at all, direct-play or not.
          if (code === 4 && !isTranscode && conversionSrc) {
            restartWith(() => setConverting(true));
            return;
          }
          // A conversion session that ended (the server restarted, the tab slept): start a fresh one, once.
          if (isTranscode && !sessionRetried.current) {
            sessionRetried.current = true;
            restartWith(() => undefined);
            return;
          }
          reportError(code === 4
            ? 'This browser could not decode the video. Try again, or pick another source.'
            : `Playback error (code ${code ?? 'unknown'}).`);
        }}
      >
        {subtitles.map(track => (
          <track
            key={`${track.src}@${offset}`}
            kind="subtitles"
            src={isTranscode ? `${track.src}?offset=${offset}` : track.src}
            label={track.label}
            srcLang={track.srclang}
          />
        ))}
      </video>

      {waiting && !failed && !onTv && <div className="vp-spinner" aria-label="Loading" />}
      {party && party.waitingFor.length > 0 && <div className="vp-party-wait" role="status">Waiting for {party.waitingFor.join(' and ')}...</div>}
      {party && party.reactions.length > 0 && (
        <div className="vp-reactions" aria-hidden="true">
          {party.reactions.map(r => <span key={r.key} className="vp-reaction" style={{ left: `${8 + ((r.key * 37) % 80)}%` }}>{r.emoji}<small>{r.name}</small></span>)}
        </div>
      )}
      {onTv && (
        <div className="vp-fail vp-ontv" role="status" onClick={e => e.stopPropagation()}>
          <CastRemote
            device={onTv}
            duration={durationSeconds}
            onPosition={t => { tvAt.current = t; }}
            onEnded={() => { setOnTv(null); toast(`Finished on ${onTv.name}`, next ? { action: { label: 'Next episode', run: next.onSelect } } : {}); }}
            onWatchHere={() => leaveTv(true)}
            onStop={() => leaveTv(false)}
          />
        </div>
      )}
      {!onTv && !waiting && !failed && upNext === null && (
        // Same as the buttons below, so not a separate stop for the keyboard or a remote.
        <div className={`vp-center${playing ? '' : ' is-paused'}`} onClick={e => e.stopPropagation()}>
          <button className="vp-center-btn" type="button" tabIndex={-1} onClick={() => skip(-10)} aria-label="Back 10 seconds"><Icon d={ICONS.back10} size={30} /></button>
          <button className="vp-center-btn vp-center-btn--main" type="button" tabIndex={-1} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}><Icon d={playing ? ICONS.pause : ICONS.play} size={42} /></button>
          <button className="vp-center-btn" type="button" tabIndex={-1} onClick={() => skip(10)} aria-label="Forward 10 seconds"><Icon d={ICONS.fwd10} size={30} /></button>
        </div>
      )}

      {(heading || title || onBack) && (
        <div className="vp-top" onClick={e => e.stopPropagation()}>
          {onBack && <button type="button" className="vp-btn vp-back" onClick={onBack} aria-label="Back"><SvgIcon name="arrow-left" size={22} /></button>}
          <div className="vp-heading">
            <div className="vp-heading-main">{heading ?? title}</div>
            {subheading && <div className="vp-heading-sub">{subheading}{currentChapter ? ` · ${currentChapter.title}` : ''}</div>}
          </div>
          {info && (
            <button type="button" className={`vp-info-btn${infoOpen ? ' is-on' : ''}`} aria-expanded={infoOpen} onClick={() => (infoOpen ? closeInfo() : openInfo())}>
              Info
            </button>
          )}
        </div>
      )}
      {infoOpen && info && <PlayerInfoPanel info={info} getPosition={() => positionRef.current} onClose={closeInfo} />}

      {failed && (
        <div className="vp-fail" role="alert">
          <p>{failed}</p>
          <button className="btn btn-secondary btn-sm" type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}

      {qualityNote && <div className="vp-quality-note" role="status">{qualityNote}</div>}
      {upNext !== null && next && (
        <div className="vp-upnext" role="status">
          <span>Up next: {next.label}</span>
          <strong>{upNext}s</strong>
          <button className="btn btn-primary btn-sm" type="button" onClick={() => next.onSelect()}>Play now</button>
          <button className="btn btn-secondary btn-sm" type="button" onClick={() => setUpNext(null)}>Cancel</button>
        </div>
      )}

      {skipLabel && (
        <button
          ref={skipRef}
          type="button"
          className="vp-skip"
          title={skipChapter ? undefined : 'Skips ahead 90 seconds'}
          onClick={() => {
            if (skipChapter) {
              if (skipIsCredits && next) next.onSelect();
              else seekTo(skipChapter.end);
            } else { setManualSkipUsed(true); seekTo(position + 90); }
          }}
        >
          {skipLabel}
        </button>
      )}

      <div className="vp-controls" onClick={e => e.stopPropagation()}>
        <div className="vp-seekrow">
        <span className="vp-time">{fmt(shown)}</span>
        <div
          ref={barRef}
          className="vp-bar"
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.floor(total)}
          aria-valuenow={Math.floor(shown)}
          tabIndex={0}
          onPointerDown={onBarDown}
          onPointerMove={onBarMove}
          onPointerUp={onBarUp}
          onPointerLeave={() => setHover(null)}
        >
          <div className="vp-bar-track">
            <div className="vp-bar-buffer" style={{ width: `${bufPct}%` }} />
            <div className="vp-bar-fill" style={{ width: `${pct}%` }} />
            {total > 0 && chapters.slice(1).map(c => <span key={c.start} className="vp-bar-tick" style={{ left: `${(c.start / total) * 100}%` }} />)}
            <div className="vp-bar-thumb" style={{ left: `${pct}%` }} />
          </div>
          {hover && (() => {
            const chapter = chapters.find(c => hover.t >= c.start && hover.t < c.end);
            const idx = trick ? Math.min(trick.count - 1, Math.max(0, Math.floor(hover.t / trick.interval))) : 0;
            return (
              <div className="vp-bar-tip" style={{ left: `${Math.min(92, Math.max(8, hover.x))}%` }}>
                {trick && (
                  <div className="vp-bar-thumb-img" style={{
                    width: trick.width, height: trick.height, backgroundImage: `url(${trickBase}/trickplay.jpg)`,
                    backgroundSize: `${trick.cols * trick.width}px ${trick.rows * trick.height}px`,
                    backgroundPosition: `-${(idx % trick.cols) * trick.width}px -${Math.floor(idx / trick.cols) * trick.height}px`
                  }} />
                )}
                <span>{fmt(hover.t)}{chapter ? `, ${chapter.title}` : ''}</span>
              </div>
            );
          })()}
        </div>
        <span className="vp-time vp-time--left">{total > 0 ? `-${fmt(Math.max(0, total - shown))}` : '--:--'}</span>
        </div>

        <div className="vp-row">
          <div className="vp-group">
            {previous && <button type="button" className="vp-btn" onClick={previous.onSelect} title={`Previous: ${previous.label}`} aria-label="Previous episode"><Icon d={ICONS.prev} /></button>}
            <button type="button" className="vp-btn" onClick={() => skip(-10)} title="Back 10s (left arrow)" aria-label="Back 10 seconds"><Icon d={ICONS.back10} /></button>
            <button type="button" className="vp-btn vp-btn--main" onClick={togglePlay} title="Play/Pause (space)" aria-label={playing ? 'Pause' : 'Play'}><Icon d={playing ? ICONS.pause : ICONS.play} size={26} /></button>
            <button type="button" className="vp-btn" onClick={() => skip(10)} title="Forward 10s (right arrow)" aria-label="Forward 10 seconds"><Icon d={ICONS.fwd10} /></button>
            {next && <button type="button" className="vp-btn" onClick={next.onSelect} title={`Next: ${next.label} (n)`} aria-label="Next episode"><Icon d={ICONS.next} /></button>}
            <div className="vp-volume">
              <button type="button" className="vp-btn" onClick={() => setMuted(m => !m)} title="Mute (m)" aria-label={muted ? 'Unmute' : 'Mute'}>
                <Icon d={muted || volume === 0 ? ICONS.mute : ICONS.volume} />
              </button>
              <input
                type="range" min={0} max={1} step={0.05}
                value={muted ? 0 : volume}
                aria-label="Volume"
                onChange={e => { setVolume(Number(e.target.value)); setMuted(false); }}
              />
            </div>
          </div>

          <div className="vp-group">
            {episodes && (
              <div className="vp-menu-wrap">
                <button type="button" className={`vp-btn${menu === 'episodes' ? ' is-on' : ''}`} onClick={() => setMenu(m => (m === 'episodes' ? null : 'episodes'))} title="Episodes" aria-label="Episodes"><Icon d={ICONS.list} /></button>
                {menu === 'episodes' && (
                  <div className="vp-menu vp-menu--episodes" role="menu">
                    {episodes.groups.map(group => (
                      <div key={group.label}>
                        <div className="vp-menu-head">{group.label}</div>
                        {group.items.map(item => (
                          <button
                            key={item.id} type="button" role="menuitem" disabled={item.disabled}
                            className={`vp-menu-item${item.active ? ' is-active' : ''}`}
                            onClick={() => { setMenu(null); if (!item.active) episodes.onSelect(item.id); }}
                          >{item.label}</button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="vp-menu-wrap">
              <button type="button" className={`vp-btn${menu === 'subs' || subIndex >= 0 ? ' is-on' : ''}`} onClick={() => setMenu(m => (m === 'subs' ? null : 'subs'))} title="Subtitles (c)" aria-label="Subtitles"><Icon d={ICONS.cc} /></button>
              {menu === 'subs' && (
                <div className="vp-menu" role="menu">
                  <div className="vp-menu-head">Subtitles</div>
                  <button type="button" role="menuitem" className={`vp-menu-item${subIndex < 0 ? ' is-active' : ''}`} onClick={() => { setSubIndex(-1); setMenu(null); rememberSubs('off'); }}>Off</button>
                  {subtitles.map((track, i) => (
                    <button key={track.src} type="button" role="menuitem" className={`vp-menu-item${subIndex === i ? ' is-active' : ''}`} onClick={() => { setSubIndex(i); setMenu(null); rememberSubs('on'); }}>{track.label}</button>
                  ))}
                  {isTranscode && imageSubtitles.length > 0 && (
                    <>
                      <div className="vp-menu-head">Picture subtitles (converts the video)</div>
                      {burnIndex >= 0 && (
                        <button type="button" role="menuitem" className="vp-menu-item" onClick={() => { setMenu(null); restartWith(() => setBurnIndex(-1)); }}>Turn picture subtitles off</button>
                      )}
                      {imageSubtitles.map(track => (
                        <button key={track.index} type="button" role="menuitem" className={`vp-menu-item${burnIndex === track.index ? ' is-active' : ''}`} onClick={() => { setMenu(null); if (track.index !== burnIndex) restartWith(() => { setSubIndex(-1); setBurnIndex(track.index); }); }}>{track.label}</button>
                      ))}
                    </>
                  )}
                  {subtitles.length === 0 && imageSubtitles.length === 0 && (
                    <>
                      <div className="vp-menu-empty">No subtitle files found for this title</div>
                      {onPullSubtitles && (
                        <button
                          type="button"
                          role="menuitem"
                          className="vp-menu-item"
                          disabled={pulling}
                          onClick={async () => {
                            const token = pullToken.current;
                            pullStarted.current = true;
                            setPulling(true);
                            setPullNote(null);
                            try {
                              const result = await onPullSubtitles();
                              // The item itself may have changed while this was in flight (autoplay,
                              // or the viewer just clicked Next) - a stale result must not land on
                              // whatever is showing now.
                              if (pullToken.current !== token) return;
                              // Success shows itself: the new subtitles switch on (see above). Only say why when none came.
                              if (!result.success) setPullNote(result.message);
                            } catch (err) {
                              if (pullToken.current !== token) return;
                              setPullNote(err instanceof Error ? err.message : 'Could not reach the server.');
                            } finally {
                              if (pullToken.current === token) setPulling(false);
                            }
                          }}
                        >{pulling ? 'Pulling subtitles...' : 'Pull subtitles'}</button>
                      )}
                      {pullNote && <div className="vp-menu-empty">{pullNote}</div>}
                    </>
                  )}
                  <div className="vp-menu-head">Subtitle style</div>
                  {SUB_CHOICES.map(group => (
                    <div key={group.key} className="vp-substyle">
                      <span className="vp-substyle-label">{group.label}</span>
                      <div className="vp-speeds">
                        {group.options.map(([value, text]) => (
                          <button
                            key={value} type="button" role="menuitemradio" aria-checked={subStyle[group.key] === value}
                            className={`vp-chip${subStyle[group.key] === value ? ' is-active' : ''}`}
                            onClick={() => pickSubStyle(group.key, value)}
                          >{text}</button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="vp-menu-wrap">
              <button type="button" className={`vp-btn${menu === 'settings' ? ' is-on' : ''}`} onClick={() => setMenu(m => (m === 'settings' ? null : 'settings'))} title="Quality, speed and audio" aria-label="Settings"><SvgIcon name="gear" size={20} /></button>
              {menu === 'settings' && (
                <div className="vp-menu vp-menu--settings" role="menu">
                  {(isTranscode || !!conversionSrc) && !cast && (
                    <>
                      <div className="vp-menu-head">Quality</div>
                      {[0, ...(qualities ?? QUALITY_STEPS.filter(q => !sourceHeight || q < sourceHeight))].map(q => (
                        <button key={q} type="button" role="menuitem" className={`vp-menu-item${quality === q ? ' is-active' : ''}`} onClick={() => { setMenu(null); if (q !== quality) chooseQuality(q); }}>{q === 0 ? (qualities ? 'Auto' : 'Auto (original)') : `${q}p`}</button>
                      ))}
                    </>
                  )}
                  <div className="vp-menu-head">Speed</div>
                  <div className="vp-speeds">
                    {SPEEDS.map(sp => (
                      <button key={sp} type="button" role="menuitem" className={`vp-chip${rate === sp ? ' is-active' : ''}`} onClick={() => setRate(sp)}>{sp === 1 ? '1×' : `${sp}×`}</button>
                    ))}
                  </div>
                  <div className="vp-menu-head">Skip intro and credits buttons</div>
                  <div className="vp-speeds">
                    {[true, false].map(on => (
                      <button key={String(on)} type="button" role="menuitem" className={`vp-chip${skipButtons === on ? ' is-active' : ''}`} onClick={() => { setSkipButtons(on); rememberSkipButtons(on); }}>{on ? 'On' : 'Off'}</button>
                    ))}
                  </div>
                  {audioTracks.length > 1 && !!conversionSrc && (
                    <>
                      <div className="vp-menu-head">Audio</div>
                      {audioTracks.map(track => (
                        <button key={track.index} type="button" role="menuitem" className={`vp-menu-item${audioIndex === track.index ? ' is-active' : ''}`} onClick={() => { setMenu(null); if (track.index !== audioIndex) restartWith(() => { if (track.index !== 0) setConverting(true); setAudioIndex(track.index); }); }}>{track.label}</button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="vp-menu-wrap">
              <button type="button" className={`vp-btn${menu === 'cast' ? ' is-on' : ''}`} onClick={() => setMenu(m => (m === 'cast' ? null : 'cast'))} title="Cast to a TV" aria-label="Cast to a TV"><SvgIcon name="cast" size={20} /></button>
              {menu === 'cast' && (
                <CastMenu browserCast={browserCastSupported} onBrowserCast={() => void castFromBrowser()} onDevice={castToDevice} onClose={() => setMenu(null)} />
              )}
            </div>
            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <button type="button" className="vp-btn" onClick={togglePip} title="Picture in picture" aria-label="Picture in picture"><SvgIcon name="pip" size={20} /></button>
            )}
            <button type="button" className="vp-btn" onClick={toggleFullscreen} title="Fullscreen (f)" aria-label="Fullscreen"><Icon d={fullscreen ? ICONS.exitFull : ICONS.full} /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
