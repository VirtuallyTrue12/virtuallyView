// The bundled connect page: pick a server, or retry one that did not answer.
(function () {
  var invoke = function (cmd, args) { return window.__TAURI_INTERNALS__.invoke(cmd, args || {}); };
  var $ = function (id) { return document.getElementById(id); };
  var status = function (text, bad) { $('status').textContent = text; $('status').className = 'status' + (bad ? ' bad' : ''); };
  var busy = function (on) { $('connect').disabled = on; $('find').disabled = on; };

  function connect(address) {
    busy(true);
    status('Connecting…');
    invoke('connect', { address: address }).catch(function (err) { busy(false); status(String(err), true); });
  }

  $('form').addEventListener('submit', function (e) { e.preventDefault(); connect($('address').value); });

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
    }).catch(function (err) { busy(false); status(String(err), true); });
  });

  invoke('state').then(function (s) {
    $('foot').textContent = 'virtuallyView for the desktop ' + s.version + (s.mpv ? '' : ' · mpv is not installed, so films play in the app\'s own player');
    var offline = /offline=1/.test(location.search);
    if (s.server) $('address').value = s.server;
    if (offline && s.server) {
      $('heading').textContent = 'Your server is not answering';
      $('lead').textContent = s.server + ' did not answer. Check that it is on, then try again, or connect to another server.';
      $('connect').textContent = 'Try again';
    }
  });
})();
