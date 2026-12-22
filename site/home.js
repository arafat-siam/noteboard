(function () {
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  // Answers after coming back from Google.
  var status = {
    unknown: 'This Google account does not have access yet. Choose “Sign in” and enter its e-mail address to request access.',
    waiting: 'Your request is waiting for approval. Please try again later.',
    cancelled: 'Sign-in was cancelled.',
    drive: 'Noteboard needs the Google Drive permission to save your notes. Sign in again and tick the box for Google Drive.',
    failed: 'Sign-in did not work. Please try again.'
  }[params.get('status')];
  if (status) { $('notice').textContent = status; $('notice').hidden = false; }

  // Whoever already uses Noteboard on this device can always get to the notes on it.
  try {
    if (['noteboard.google.connected', 'noteboard.pin'].some(function (k) { return localStorage.getItem(k); })) { $('open').hidden = false; $('ask').hidden = true; }
    $('email').value = localStorage.getItem('noteboard.email') || '';
  } catch (e) { /* storage is off */ }

  var dialog = $('dialog'), form = $('form');
  var step = function (id, title) {
    ['enter', 'form', 'done'].forEach(function (s) { $(s).hidden = s !== id; });
    $('dialog-title').textContent = title;
    $('enter-error').hidden = $('error').hidden = true;
  };
  var fail = function (id, text) { $(id).textContent = text; $(id).hidden = false; };
  var done = function (title, text) { step('done', title); $('done-text').textContent = text; };
  var start = function (title) {
    step('enter', title);
    dialog.showModal();
    if ($('email').value) $('continue').focus(); else $('email').focus();
  };
  document.querySelectorAll('[data-start]').forEach(function (b) { b.onclick = function () { start(b.dataset.start); }; });
  dialog.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) dialog.close(); });
  if (params.has('signin')) start('Sign in');

  // First the list of approved people, then Google (api/[action].ts checks again afterwards).
  $('enter').onsubmit = async function (e) {
    e.preventDefault();
    var email = $('email').value.trim();
    $('enter-error').hidden = true;
    if (!email || !$('email').checkValidity()) { fail('enter-error', 'Please enter a valid e-mail address.'); $('email').focus(); return; }
    $('continue').disabled = true;
    try {
      var res = await fetch('/api/check', { method: 'POST', body: JSON.stringify({ email: email }) });
      // The access server is not set up: the app signs in by itself.
      if (res.status === 503) { location.href = '/app/#/signin'; return; }
      var access = res.ok && (await res.json()).access;
      if (access === 'approved') {
        try { localStorage.setItem('noteboard.email', email); } catch (err) { /* storage is off */ }
        location.href = '/api/login';
      } else if (access === 'waiting') {
        done('Waiting for approval', 'Your request has been received and is waiting for approval. Please try again later.');
      } else if (access === 'unknown') {
        step('form', 'Request access');
        form.elements.email.value = email;
        form.elements.name.focus();
      } else {
        fail('enter-error', { 400: 'Please enter a valid e-mail address.', 429: 'Too many attempts. Please try again in an hour.' }[res.status] || 'That did not work. Please try again.');
      }
    } catch (err) {
      fail('enter-error', 'There is no connection. Check it and try again.');
    } finally { $('continue').disabled = false; }
  };

  form.onsubmit = async function (e) {
    e.preventDefault();
    $('send').disabled = true;
    $('error').hidden = true;
    var message = 'The request could not be sent. Check your connection and try again.';
    try {
      var res = await fetch('/api/request', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      if (res.ok) { form.reset(); done('Request sent', 'Once it is approved, choose “Sign in” on this page and enter the same e-mail address.'); return; }
      message = { 400: 'Please enter your name and a valid e-mail address.', 429: 'Too many requests. Please try again in an hour.', 503: 'Requests are not open at the moment. Please try again later.' }[res.status] || message;
    } catch (err) { /* offline */ } finally { $('send').disabled = false; }
    fail('error', message);
  };
})();
