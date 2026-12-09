# virtuallyView on your computer (Windows, macOS, Linux)

The desktop app opens your virtuallyView server in its own window, without a browser around it. The pages come from
your server, so the app always matches the server's version and never needs updating for new features. What it adds:
it finds your server on the network, remembers it, and plays films and episodes in mpv, so the original file plays at
full quality in any format (HEVC, 4K, HDR, surround sound) without the server converting anything.

The app is a window onto your own server. It does not work without one: set the server up first
([getting started](getting-started.md)).

## Download

Every release has the desktop app attached. Open the
[latest release](https://github.com/VirtuallyTrue12/virtuallyView/releases/latest) and pick the file for your computer:

| Computer | File |
| --- | --- |
| Windows 10 or 11 | the installer ending in `_x64-setup.exe` (or the `.msi`, for managed installs) |
| Mac, Apple Silicon or Intel | the file ending in `_universal.dmg` |
| Linux, any distribution | the file ending in `.AppImage` |
| Debian, Ubuntu, Linux Mint | the file ending in `.deb` |
| Fedora, openSUSE | the file ending in `.rpm` |

The apps are not signed with a paid certificate, so Windows and macOS warn you the first time. The steps below get
past that once; after that the app opens normally.

## Install

### Windows

1. Run the `_x64-setup.exe` installer.
2. If Windows says **Windows protected your PC**, choose **More info**, then **Run anyway**.
3. Open **virtuallyView** from the Start menu.

mpv comes with the Windows app, so films play in mpv straight away. If the computer has no WebView2 (it is part of
Windows 11 and up-to-date Windows 10), the installer fetches it.

### macOS

1. Open the `.dmg` and drag **virtuallyView** to **Applications**.
2. Open it from Applications. macOS says it cannot check the app for malicious software, because the app is not
   notarised by Apple.
   - On macOS 15 (Sequoia) and later: choose **Done**, open **System Settings > Privacy & Security**, scroll down to
     the message about virtuallyView and choose **Open Anyway**.
   - On older versions: Control-click (or right-click) the app in Applications, choose **Open**, then **Open** again.
   - Or, in Terminal, once:

     ```
     xattr -dr com.apple.quarantine /Applications/virtuallyView.app
     ```

3. Install mpv so films play in it (below). Without mpv, films play in the app's own player.

### Linux

**AppImage** (any distribution): make it executable and run it.

```
chmod +x virtuallyView_*.AppImage
./virtuallyView_*.AppImage
```

The AppImage carries its own sound and video libraries, so the app's own player works on any distribution. If it
does not start at all, install FUSE 2: `sudo apt install libfuse2` (on Ubuntu 24.04 and later, `libfuse2t64`).

**Debian, Ubuntu, Linux Mint:**

```
sudo apt install ./virtuallyView_*_amd64.deb
```

**Fedora, openSUSE:**

```
sudo dnf install ./virtuallyView-*.x86_64.rpm
```

The `.deb` and `.rpm` recommend mpv, so it is usually installed with the app.
virtuallyView then appears in your applications menu.

## First start: connect to your server

1. Open virtuallyView. It shows **Connect to your server**.
2. Choose **Find on my network** to look for a server on this computer and your home network, then pick it.
   Or type the address, for example `http://192.168.1.20:3000`. The server shows its address under
   **Settings > Connect other devices**.
3. Sign in with your own account, the same as in a browser. Tick **Stay signed in** on your own computer.

The app remembers the server and opens it straight away next time. If the server is not answering (switched off, or
you are away from home), the app says so, with **Try again** and a box to connect to another server.

## Films in mpv

When mpv is installed, films and episodes open in an mpv window: the original file, with your subtitles, starting
where you left off. Close mpv and you are back on the title's page in virtuallyView. When mpv is not installed, films
play in the app's own player, the same one a browser uses, which converts formats the window cannot play. The
connect page's footer says when mpv is missing.

| Computer | mpv |
| --- | --- |
| Windows | Included with the app. |
| macOS | Install it with [Homebrew](https://brew.sh): `brew install mpv`, or put `mpv.app` from [mpv.io](https://mpv.io/installation/) in Applications. |
| Linux | From your distribution: `sudo apt install mpv`, `sudo dnf install mpv` or `sudo pacman -S mpv`. |

Music, live TV and everything else play in the app as they do in a browser.

## Keyboard shortcuts

| Keys | What they do |
| --- | --- |
| F11 | Full screen on or off |
| Ctrl+R | Reload the page |
| Ctrl+= and Ctrl+- | Make everything bigger or smaller |
| Ctrl+0 | Back to normal size |
| Alt+Left and Alt+Right | Back and forward |

On a Mac, use Cmd in place of Ctrl and Alt.

## Where it keeps its setting

The app keeps one setting, the server's address, in `desktop.json`:

- Windows: `%APPDATA%\org.virtuallyview.desktop\`
- macOS: `~/Library/Application Support/org.virtuallyview.desktop/`
- Linux: `~/.config/org.virtuallyview.desktop/`

Deleting it makes the app ask for a server again. Your account, lists and watch progress live on the server.

## Troubleshooting

- **No server found.** Make sure this computer and the server are on the same network, and that port 3000 is
  allowed through the server computer's firewall. You can always type the address instead.
- **A film opens in the app instead of mpv.** mpv is not installed or not found. Install it as above, then restart
  the app.

## Build it yourself

The app lives in `apps/desktop` (Tauri 2 and Rust). With [Rust](https://rustup.rs) and, on Linux, the WebKitGTK
packages from the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/):

```
cd apps/desktop/src-tauri
npx @tauri-apps/cli@2.13.0 build
```

The installers land in `target/release/bundle/`. Pushing a version tag builds them for all three systems on GitHub
and attaches them to that release (`.github/workflows/desktop.yml`).
