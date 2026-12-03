import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AmbientBackdrop, ambientOf } from '../components/media/AmbientBackdrop';
import { MediaCard } from '../components/media/MediaCard';
import { api, type MediaItem, type PlaylistItem } from '../lib/api';
import { BackButton } from '../components/layout/BackButton';
import { ScanButton } from '../components/media/ScanButton';
import { PendingMusicVideos } from '../components/media/PendingMusicVideos';
import { AddArtist } from '../components/media/AddArtist';
import { Dialog } from '../components/ui/Dialog';
import { ImportExisting } from '../components/media/ImportExisting';
import { OpenMediaFolder } from '../components/media/OpenMediaFolder';
import { SvgIcon } from '../components/ui/SvgIcon';
import { MediaShelves, useShelves } from '../components/media/MediaShelves';
import { LibraryControls, useLibraryView } from '../components/media/LibraryControls';
import { useMusicPlayer } from '../components/media/MusicProvider';
import { libraryMix } from '../lib/instant-mix';
import MusicHero from '../components/music/MusicHero';
import MadeForYou from '../components/music/MadeForYou';
import PromptedPlaylist from '../components/music/PromptedPlaylist';

/** The year-in-review link is offered in December and January: the year just ended, or the one that is ending. */
function reviewYearNow(): number | null {
  const now = new Date();
  if (now.getMonth() === 11) return now.getFullYear();
  if (now.getMonth() === 0) return now.getFullYear() - 1;
  return null;
}

export default function Music() {
  const navigate = useNavigate();
  const [items, setItems] = useState<MediaItem[]>(() => api.cached.artists() ?? []);
  const [loading, setLoading] = useState(() => !api.cached.artists());
  const [error, setError] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistItem[] | null>(() => api.cached.playlists() ?? null);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [creatingOpen, setCreatingOpen] = useState(false);

  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => { api.authStatus().then(st => setIsAdmin(st.user?.role === 'admin')).catch(() => {}); }, []);
  const { shufflePlay } = useMusicPlayer();
  const [mixing, setMixing] = useState(false);
  const lib = useLibraryView(items, 'music');
  const shelves = useShelves(api.artistShelves);
  // Shelves only show on the plain library; any search, filter or sort puts the grid first.
  const plain = !lib.filtered && lib.view.sort === 'title';
  const shuffleLibrary = async () => {
    setMixing(true);
    try {
      const queue = await libraryMix(items);
      if (queue.length) shufflePlay(queue);
    } finally {
      setMixing(false);
    }
  };
  const surprise = () => {
    const pool = lib.shown.filter(i => i.status === 'available');
    const pick = (pool.length ? pool : lib.shown)[Math.floor(Math.random() * (pool.length || lib.shown.length))];
    if (pick) navigate(`/music/${pick.id}`);
  };

  useEffect(() => {
    api.artists()
      .then(res => setItems(res ?? []))
      .catch(() => setError('Music service not configured'))
      .finally(() => setLoading(false));
    api.playlists()
      .then(setPlaylists)
      .catch(() => setPlaylists([]));
  }, []);

  const createPlaylist = async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setPlaylistError(null);
    try {
      const created = await api.createPlaylist(name);
      setPlaylists(prev => [created, ...(prev ?? [])]);
      setNewName('');
      setCreatingOpen(false);
    } catch (err) {
      setPlaylistError(err instanceof Error ? err.message : 'Could not create that playlist.');
    } finally {
      setCreating(false);
    }
  };

  const totalTracks = (playlists ?? []).reduce((sum, p) => sum + p.tracks.length, 0);

  return (
    <main className="page music-page">
      <AmbientBackdrop art={ambientOf(shelves[0]?.items[0] ?? lib.shown[0])} />
      <BackButton to="/" label="Home" />

      <header className="lib-head">
        <div className="lib-head-text">
          <h1>Music</h1>
          <p className="lib-sub">{items.length} {items.length === 1 ? 'artist' : 'artists'}{playlists && playlists.length > 0 ? ` · ${playlists.length} ${playlists.length === 1 ? 'playlist' : 'playlists'}` : ''}</p>
        </div>
        <div className="lib-actions">
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><SvgIcon name="plus" size={17} /> Add artist</button>
          <button type="button" className="btn btn-secondary" onClick={() => void shuffleLibrary()} disabled={mixing || items.length === 0}><SvgIcon name="shuffle" size={17} /> {mixing ? 'Mixing…' : 'Shuffle all'}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setCreatingOpen(true)}><SvgIcon name="queue" size={17} /> New playlist</button>
          <ImportExisting kind="artists" onImported={() => { api.artists().then(res => setItems(res ?? [])).catch(() => {}); }} />
          <ScanButton type="artist" />
          <OpenMediaFolder kind="music" />
        </div>
      </header>

      <MusicHero />

      <PromptedPlaylist />
      <MadeForYou />
      {reviewYearNow() !== null && (
        <p className="year-link-row"><Link to={`/music/year/${reviewYearNow()}`} className="year-link">Your {reviewYearNow()} in music and film</Link></p>
      )}

      <Dialog open={adding} onClose={() => setAdding(false)} title="Add an artist">
        <AddArtist bare onAdded={() => { setAdding(false); api.artists().then(res => setItems(res ?? [])).catch(() => {}); }} />
      </Dialog>

      <Dialog open={creatingOpen} onClose={() => { setCreatingOpen(false); setNewName(''); }} title="New playlist">
        <form className="add-artist" onSubmit={e => { e.preventDefault(); void createPlaylist(); }}>
          <p className="dlg-help">Give it a name. Then open any album and save tracks to it.</p>
          <input className="settings-input" autoFocus value={newName} onChange={e => setNewName(e.target.value)} placeholder="Playlist name" maxLength={80} aria-label="New playlist name" />
          {playlistError && <p className="playlist-error" role="alert">{playlistError}</p>}
          <div className="dlg-actions">
            <button type="submit" className="btn btn-primary" disabled={creating || !newName.trim()}>{creating ? 'Creating…' : 'Create playlist'}</button>
            <button type="button" className="btn btn-secondary" onClick={() => { setCreatingOpen(false); setNewName(''); }}>Cancel</button>
          </div>
        </form>
      </Dialog>

      {isAdmin && <PendingMusicVideos onFiled={() => { api.artists().then(res => setItems(res ?? [])).catch(() => {}); }} />}

      {loading && <div className="loading-state">Loading music...</div>}
      {error && <div className="error-state" role="alert">Music unavailable: {error}</div>}
      {!loading && items.length === 0 && !error && <div className="empty-state">No music here yet. Connect your Music service and your library will appear.</div>}
      {!loading && items.length > 0 && (
        <section aria-label="Artists">
          {(items.length > 12 || lib.filtered) && <LibraryControls view={lib.view} setView={lib.setView} genres={lib.genres} letters={lib.letters} total={items.length} shown={lib.shown.length} onSurprise={surprise} showRuntime={false} />}
          {plain && <MediaShelves shelves={shelves} allTitle="All artists" whyKind="artists" />}
          {lib.shown.length === 0 && <div className="empty-state">Nothing matches these filters.</div>}
          <div className="media-grid">
            {lib.shown.map(item => (
              <MediaCard key={item.id} item={item} showStatus progress={item.watchProgress} to={`/music/${item.id}`} />
            ))}
          </div>
        </section>
      )}

      {playlists && playlists.length > 0 && (
        <section className="pl pl--compact" aria-label="Playlists">
          <div className="rail-head">
            <h2 className="rail-title">Playlists</h2>
            <span className="page-count">{totalTracks} {totalTracks === 1 ? 'track' : 'tracks'}</span>
          </div>
          <div className="pl-rail">
            {playlists.map(playlist => (
              <Link key={playlist.id} to={`/playlists/${playlist.id}`} className="pl-card">
                <span className="pl-cover">
                  {playlist.tracks[0]?.cover ? <img src={playlist.tracks[0].cover} alt="" loading="lazy" /> : <SvgIcon name="music-note" size={24} />}
                </span>
                <span className="pl-name">{playlist.name}</span>
                <span className="pl-meta">{playlist.tracks.length} {playlist.tracks.length === 1 ? 'track' : 'tracks'}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}