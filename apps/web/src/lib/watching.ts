import { useEffect } from 'react';

/** While a film or episode page is open, the site menus step aside so the picture fills the window. */
export function useWatchingBody(): void {
  useEffect(() => {
    document.body.classList.add('is-watching');
    // From the top: the page it came from keeps its scroll (an episode far down a season), which left the picture
    // half off a TV screen.
    window.scrollTo(0, 0);
    return () => document.body.classList.remove('is-watching');
  }, []);
}
