/* Compatibility entry: the app now loads as native ES modules from js/main.js. */
(function () {
  if (document.querySelector('script[type="module"][src*="js/main.js"]')) return;
  var s = document.createElement('script');
  s.type = 'module';
  s.src = 'js/main.js';
  document.head.appendChild(s);
})();
