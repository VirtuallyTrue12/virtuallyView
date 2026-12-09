import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader, Pill, Section } from '../components/ui/Page';
import { SvgIcon } from '../components/ui/SvgIcon';
import { toast } from '../components/ui/Toast';
import { api, type AuthSession, type AuthUser } from '../lib/api';
import { Avatar } from '../components/ui/Avatar';
import QuickConnectApprove from '../components/settings/QuickConnectApprove';
import { pictureToAvatar } from '../lib/avatar-image';
import { MyProfile } from '../components/settings/ProfileSettings';
import { TuneSuggestions } from '../components/discover/TuneSuggestions';

/** Your own account: who you are, your password, and the devices signed in as you. */
export default function Account() {
  const [me, setMe] = useState<AuthUser | null>(null);
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    try {
      const status = await api.authStatus();
      setMe(status.user);
      const all = (await api.sessions()).sessions;
      setSessions(status.user ? all.filter(s => s.userId === status.user!.id) : []);
    } catch { /* shown as empty */ }
  };
  useEffect(() => { void load(); }, []);

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('pw');
    setNote(null);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      toast('Password changed. Your other devices were signed out.');
      await load();
    } catch (err) {
      setNote({ tone: 'err', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const signOutDevice = async (s: AuthSession) => {
    setBusy(s.id);
    try {
      await api.revokeSession(s.id);
      if (s.current) window.location.reload();
      else await load();
    } catch (err) {
      setNote({ tone: 'err', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const signOutOthers = async () => {
    setBusy('others');
    try {
      const r = await api.revokeOtherSessions();
      toast(r.signedOut ? `Signed out ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}.` : 'No other devices were signed in.');
      await load();
    } catch (err) {
      setNote({ tone: 'err', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const chooseAvatar = async (file: File | undefined) => {
    if (!file) return;
    setBusy('avatar');
    setNote(null);
    try {
      const result = await api.setAvatar(await pictureToAvatar(file));
      setMe(result.user);
    } catch (err) {
      setNote({ tone: 'err', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const removeAvatar = async () => {
    setBusy('avatar');
    try {
      const result = await api.setAvatar('');
      setMe(result.user);
    } catch (err) {
      setNote({ tone: 'err', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy('out');
    try { await api.logout(); } finally { window.location.assign('/'); }
  };

  if (!me) return <main className="page"><div className="loading-state">Loading account...</div></main>;

  return (
    <main className="page account-page">
      <PageHeader title="Account" sub="Your profile, password and the devices you are signed in on" />

      <MyProfile me={me} onChanged={setMe} />

      <section className="ac-profile">
        <Avatar user={me} large />
        <div className="ac-who">
          <h2>{me.username}</h2>
          <p><Pill tone={me.role === 'admin' ? 'info' : 'neutral'}>{me.role === 'admin' ? 'Administrator' : 'User'}</Pill>
            {me.createdAt && new Date(me.createdAt).getTime() > 0 ? <span> Joined {new Date(me.createdAt).toLocaleDateString()}</span> : null}
            {me.maxRating ? <span> · Limited to {me.maxRating} and below</span> : null}</p>
        </div>
        <div className="ac-actions">
          <label className="btn btn-secondary">
            <SvgIcon name="camera" size={16} /> {busy === 'avatar' ? 'Saving…' : 'Change picture'}
            <input type="file" accept="image/*" hidden disabled={busy === 'avatar'} onChange={e => { void chooseAvatar(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {me.avatar && <button className="btn btn-secondary" type="button" onClick={() => void removeAvatar()} disabled={busy === 'avatar'}>Remove picture</button>}
          <button className="btn btn-secondary" type="button" onClick={() => void signOut()} disabled={busy === 'out'}>Sign out</button>
        </div>
      </section>

      <div className="ac-links">
        {/* A Kids profile cannot open these: the links would only bounce to Home. */}
        {!me.isKid && <Link className="ac-link" to="/themes"><SvgIcon name="palette" size={20} /><span><strong>Appearance</strong><em>Light, dark and themes</em></span></Link>}
        {!me.isKid && <Link className="ac-link" to="/requests"><SvgIcon name="list" size={20} /><span><strong>My requests</strong><em>What you asked for</em></span></Link>}
        {me.role === 'admin' && <Link className="ac-link" to="/settings?s=people"><SvgIcon name="users" size={20} /><span><strong>Manage people</strong><em>Accounts and age limits</em></span></Link>}
        {me.role === 'admin' && <Link className="ac-link" to="/settings"><SvgIcon name="gear" size={20} /><span><strong>Settings</strong><em>Everything about the server</em></span></Link>}
      </div>

      {note && <div className={`notice notice--${note.tone}`} role="status">{note.text}</div>}

      <div className="ac-cols">
        <Section title="Change password" help="Changing it signs out your other devices.">
          <form className="users-add" onSubmit={changePassword}>
            <label className="login-field">
              <span>Current password</span>
              <input className="settings-input" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required />
            </label>
            <label className="login-field">
              <span>New password</span>
              <input className="settings-input" type="password" autoComplete="new-password" placeholder="At least 4 characters" value={next} onChange={e => setNext(e.target.value)} required />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy === 'pw'}>{busy === 'pw' ? 'Saving…' : 'Change password'}</button>
          </form>
        </Section>

        <Section title="Sign in a TV or other device" help="On the TV choose “Sign in with a code”, then type the six digits here.">
          <QuickConnectApprove />
        </Section>
      </div>

      <TuneSuggestions />

      <Section title="Signed-in devices" help="Sign out any device you do not recognise." aside={sessions.length > 1 ? <button className="btn btn-secondary btn-sm" type="button" onClick={() => void signOutOthers()} disabled={busy === 'others'}>Sign out other devices</button> : undefined}>
        <ul className="st-list">
          {sessions.map(s => (
            <li key={s.id} className="st-row"><div className="st-row-main">
              <span className={`st-dot st-dot--${s.current ? 'ok' : 'neutral'}`} aria-hidden="true" />
              <div className="st-row-text"><strong>{s.device}{s.current && <span className="users-you">this device</span>}</strong><span>{s.ip || 'unknown address'} · {s.createdAt ? `signed in ${new Date(s.createdAt).toLocaleString()}` : 'signed in earlier'}</span></div>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy === s.id} onClick={() => void signOutDevice(s)}>Sign out</button>
            </div></li>
          ))}
          {sessions.length === 0 && <li className="ui-help">No active sessions listed.</li>}
        </ul>
      </Section>
    </main>
  );
}
