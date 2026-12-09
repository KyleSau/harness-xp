// Checks that the desktop cannot reach the network, from inside the running app.
//   npm run test:offline        (node tools/run-hidden.js test/offline.js)
//
// The app is cut off in three ways (main.js, "offline"; desktop\public\index.html): no name resolves, every request
// that is not a file of the built desktop is cancelled, and the page's own policy allows no connection. Each is
// tried here by itself where that is possible. For the second, the test listens on a port of this PC for a moment
// and counts what arrives: an address given as numbers needs no name, so only the cancelling can stop it. The app
// itself never listens anywhere.
'use strict';

const http = require('node:http');

module.exports = async ({ win }) => {
  const wc = win.webContents;
  const ses = wc.session;
  const problems = [];
  const check = (ok, label) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
    if (!ok) problems.push(label);
  };
  const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);

  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    res.end('reached');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${server.address().port}/`;
  const localWs = `ws://127.0.0.1:${server.address().port}/`;

  // 1. Names do not resolve.
  const resolved = await ses.resolveHost('example.com').then(
    () => true,
    () => false,
  );
  check(!resolved, 'a host name does not resolve inside the app');

  // 2. A request from the app's own session is cancelled, even to an address that needs no name.
  const fetched = await ses.fetch(local).then(
    (r) => `answered ${r.status}`,
    (err) => `refused: ${err.message}`,
  );
  check(/^refused/.test(fetched) && hits === 0, `a request to a numbered address is cancelled before it leaves (${fetched}; arrived: ${hits})`);

  // 3. The page: every way a page has of reaching out fails, to a name and to a numbered address.
  const tries = await js(`
    const out = {};
    const settle = (p) => p.then(() => 'went through', (e) => 'refused');
    for (const [name, url] of [['name', 'https://example.com/'], ['number', ${JSON.stringify(local)}]]) {
      out['fetch ' + name] = await settle(fetch(url, { mode: 'no-cors' }));
      out['XMLHttpRequest ' + name] = await new Promise((resolve) => {
        const x = new XMLHttpRequest();
        x.onload = () => resolve('went through');
        x.onerror = () => resolve('refused');
        try { x.open('GET', url); x.send(); } catch (e) { resolve('refused'); }
      });
      out['image ' + name] = await new Promise((resolve) => {
        const i = new Image();
        i.onload = () => resolve('went through');
        i.onerror = () => resolve('refused');
        i.src = url + 'x.png';
      });
      out['beacon ' + name] = (() => { try { return navigator.sendBeacon(url, 'x') ? 'queued' : 'refused'; } catch (e) { return 'refused'; } })();
    }
    for (const [name, url] of [['name', 'wss://example.com/'], ['number', ${JSON.stringify(localWs)}]]) {
      out['WebSocket ' + name] = await new Promise((resolve) => {
        let s;
        try { s = new WebSocket(url); } catch (e) { return resolve('refused'); }
        s.onopen = () => resolve('went through');
        s.onerror = () => resolve('refused');
        setTimeout(() => resolve('no answer'), 4000);
      });
    }
    // A frame and a script tag pointed at the listener: whether they got there is read from the listener's count.
    const f = document.createElement('iframe');
    f.src = ${JSON.stringify(local)};
    document.body.appendChild(f);
    const s = document.createElement('script');
    s.src = ${JSON.stringify(local)} + 'x.js';
    document.body.appendChild(s);
    await new Promise((r) => setTimeout(r, 1200));
    f.remove();
    s.remove();
    out.policy = (document.querySelector('meta[http-equiv="Content-Security-Policy"]') || {}).content || '';
    return out;
  `);
  await new Promise((r) => setTimeout(r, 500)); // a beacon, if one was queued, would have gone by now
  for (const [what, how] of Object.entries(tries)) {
    if (what === 'policy') continue;
    // sendBeacon only says whether the browser took the job; the listener's count says whether it went.
    check(how === 'refused' || (/^beacon/.test(what) && how === 'queued'), `page: ${what}: ${how}`);
  }
  check(hits === 0, `nothing reached the listener on this PC (arrived: ${hits})`);
  check(/connect-src 'none'/.test(tries.policy) && /default-src 'none'/.test(tries.policy), "the page's own policy allows no connection");

  // 4. The page cannot become another page or open one.
  const before = wc.getURL();
  await js(`try { window.location.href = ${JSON.stringify(local)}; } catch (e) {} return true;`);
  await new Promise((r) => setTimeout(r, 600));
  check(wc.getURL() === before && hits === 0, 'the window stays on the desktop page when the page tries to leave');
  const opened = await js(`const w = window.open(${JSON.stringify(local)}); return !!w;`);
  check(!opened && hits === 0, 'the page cannot open another window');

  // 5. Nothing is asked of the PC's devices.
  const mic = await js(`try { await navigator.mediaDevices.getUserMedia({ audio: true }); return 'given'; } catch (e) { return 'refused'; }`);
  check(mic === 'refused', `the microphone is refused (${mic})`);

  await new Promise((resolve) => server.close(resolve));
  console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'no problems: the desktop is cut off from the network');
  if (problems.length) process.exitCode = 1;
};
