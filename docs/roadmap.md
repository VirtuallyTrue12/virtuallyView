# Roadmap

## Phase 1 (this release)

Everything in [features](features.md) marked Built.

## Phase 2

Not started. Listed so nobody wonders whether they were forgotten. Highest impact first.

- NVIDIA hardware conversion (NVENC). VA-API (Intel/AMD) already decodes, tone maps HDR and encodes on the graphics chip; NVIDIA needs an ffmpeg built with NVENC and the card passed into the container.
- Apps for TVs and phones (Android TV, Fire TV, Roku, iOS). First step: an installable app (PWA) and a layout that works with a TV remote.
- A programme guide view for Live TV, alongside scheduled recording (below).
- Offline downloads to phones, and synchronised group playback (Watch together already keeps a party roughly in step).
- Sign-in through an existing account system (LDAP, single sign-on).
- Editing a title's details by hand: identify the right match, pick another poster.
- Scheduled recording (record now already works; the programme guide is built).
- A comic reader inside the app (EPUB and PDF books already open in the built-in reader).
- Plugins. This needs a sandbox first: a plugin runs someone else's code next to your library and your accounts.
- Quick Connect for signing in from a TV app, once a TV app exists.
- Casting subtitles to DLNA screens.
- Renaming files already imported before file renaming was switched on.
