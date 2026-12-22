(function () {
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function say(text) { $('message').textContent = text; $('message').hidden = !text; }

  // Everything people typed is shown as plain text (textContent), never as HTML.
  function person(p) {
    var row = el('div', 'person'), who = el('div');
    who.append(el('div', 'name', p.name || p.email));
    if (p.name) who.append(el('div', 'small', p.email));
    if (p.reason) who.append(el('div', 'small', p.reason));
    var buttons = el('div', 'buttons');
    if (p.status === 'waiting') {
      var ok = el('button', 'button', 'Approve');
      ok.onclick = function () { send('approve', p.email, ok); };
      buttons.append(ok);
    }
    var no = el('button', 'button quiet', p.status === 'waiting' ? 'Decline' : 'Remove');
    no.onclick = function () {
      var text = p.status === 'waiting' ? 'Decline the request of ' + p.email + '?' : 'Remove access for ' + p.email + '? Noteboard closes for them when they next open it, or within about 15 minutes of use. They can still save a copy of their notes, and nothing is deleted.';
      if (confirm(text)) send('remove', p.email, no);
    };
    buttons.append(no);
    row.append(who, buttons);
    return row;
  }

  function show(people) {
    ['waiting', 'approved'].forEach(function (status) {
      var list = people.filter(function (p) { return p.status === status; });
      $(status + '-title').textContent = (status === 'waiting' ? 'Waiting' : 'Approved') + ' (' + list.length + ')';
      $(status).replaceChildren.apply($(status), list.length ? list.map(person) : [el('p', 'empty', status === 'waiting' ? 'No requests.' : 'Nobody yet.')]);
    });
    $('lists').hidden = false;
    say('');
  }

  async function call(init) {
    try {
      var res = await fetch('/api/admin', init), body = await res.json();
      if (res.ok) { show(body.people); return true; }
      $('signin').hidden = res.status !== 401 && res.status !== 403;
      say({ 401: 'Sign in with the owner’s Google account.', 403: 'This Google account is not the owner of Noteboard.' }[res.status] || 'The list is not available. Check the setup in Vercel, or try again.');
    } catch (e) { say('No connection. Please try again.'); }
    return false;
  }

  async function send(action, email, button) {
    button.disabled = true;
    var ok = await call({ method: 'POST', body: JSON.stringify({ action: action, email: email }) });
    button.disabled = false;
    return ok;
  }

  $('add').onsubmit = async function (e) {
    e.preventDefault();
    if (await send('approve', e.target.email.value.trim(), e.submitter || {})) e.target.reset();
  };
  // Back from Google: the app on this device is signed in too (same keys as src/sync/auth.ts).
  if (location.hash === '#signed-in') {
    history.replaceState(null, '', location.pathname);
    ['noteboard.google.token', 'noteboard.account', 'noteboard.access'].forEach(function (k) { localStorage.removeItem(k); });
    localStorage.setItem('noteboard.google.session', '1');
    localStorage.setItem('noteboard.google.connected', '1');
  }
  call();
})();
