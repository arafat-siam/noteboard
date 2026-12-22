// The app lives in /app/. Before it moved there it was served here, so:
// - links from that time (share links #/s/…, Google's sign-in answer) carry on to the app;
// - a Home Screen icon of this address opens the app, unless the app itself sent the visitor
//   here (?welcome, ?status=…: not signed in yet).
(function () {
  var standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (location.hash || (standalone && !location.search)) location.replace('/app/' + location.hash);
})();
