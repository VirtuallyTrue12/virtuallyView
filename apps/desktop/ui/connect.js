// The bundled connect page: pick a server, go back to the one you were using, or wait for one that
// did not answer (`?offline=1`: it is tried again every 10 seconds and opens by itself).
(function () {
  var invoke = function (cmd, args) { return window.__TAURI_INTERNALS__.invoke(cmd, args || {}); };
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var offline = params.get('offline') === '1';
  var remembered = null, pending = false;

  function status(text, bad) {
    $('status').textContent = text;
    $('status').className = 'status' + (bad ? ' bad' : '');
    $('address').setAttribute('aria-invalid', bad ? 'true' : 'false');
  }
  function busy(on) {
    pending = on;
    ['connect', 'back', 'find'].forEach(function (id) { $(id).disabled = on; });
  }

  // `quiet` is the automatic retry: no "Connecting…", and a miss is not an error.
  function connect(address, quiet) {
    busy(true);
    if (!quiet) status('Connecting…');
    // The remembered server opens at the page the window was on.
    var back = address === remembered ? params.get('back') : null;
    invoke('connect', { address: address, back: back }).catch(function (err) {
      busy(false);
      if (quiet) status('Still not answering. The next try is in 10 seconds.');
      else { status(String(err), true); $('address').focus(); }
    });
  }

  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var address = $('address').value.trim();
    if (!address) { status('Enter the address of your server, for example http://192.168.1.10:3000.', true); $('address').focus(); return; }
    connect(address);
  });

  $('back').addEventListener('click', function () { connect(remembered); });

  $('find').addEventListener('click', function () {
    busy(true);
    status('Looking for servers on this computer and your network…');
    $('found').innerHTML = '';
    invoke('find_servers').then(function (list) {
      busy(false);
      if (!list.length) { status('No server answered on port 3000. Type its address instead (Settings on the server shows it).', true); return; }
      status(list.length === 1 ? 'Found one server.' : 'Found ' + list.length + ' servers.');
      list.forEach(function (origin) {
        var li = document.createElement('li');
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = origin;
        b.addEventListener('click', function () { $('address').value = origin; connect(origin); });
        li.appendChild(b);
        $('found').appendChild(li);
      });
      $('found').querySelector('button').focus();
    }).catch(function (err) { busy(false); status(String(err), true); });
  });

  invoke('state').then(function (s) {
    remembered = s.server;
    $('foot').textContent = 'virtuallyView for the desktop ' + s.version + (s.mpv ? '' : ' · mpv is not installed, so films play in the app\'s own player');
    if (!s.server) { $('address').focus(); return; }
    $('address').value = s.server;
    if (offline) {
      $('heading').textContent = 'Your server is not answering';
      $('lead').textContent = s.server + ' did not answer. Check that it is on: the app tries again every 10 seconds and opens it as soon as it answers.';
      $('connect').textContent = 'Try again';
      setInterval(function () { if (!pending) connect(s.server, true); }, 10000);
      $('connect').focus();
    } else {
      $('heading').textContent = 'Connect to another server';
      $('lead').textContent = 'Enter the address of another virtuallyView server, find one on your network, or go back to the one you were using.';
      $('back').textContent = 'Back to ' + s.server.replace(/^https?:\/\//, '');
      $('back').hidden = false;
      $('address').focus();
      $('address').select();
    }
  });
})();
