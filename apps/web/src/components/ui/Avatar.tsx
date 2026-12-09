import type { AuthUser } from '../../lib/api';

/** Profile picture; without one, the profile's own colour and emoji (or first letter), as in "Who's watching?". */
export function Avatar({ user, large }: { user: Pick<AuthUser, 'username' | 'avatar' | 'profileAvatar'>; large?: boolean }) {
  const badge = user.profileAvatar;
  return (
    <span
      className={`user-avatar${large ? ' user-avatar--large' : ''}${user.avatar ? ' user-avatar--image' : ''}`}
      style={user.avatar ? { backgroundImage: `url(${user.avatar})` } : badge ? { background: badge.color, color: '#fff' } : undefined}
      aria-hidden="true"
    >
      {user.avatar ? '' : badge?.emoji || user.username.charAt(0).toUpperCase()}
    </span>
  );
}
