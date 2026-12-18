'use strict';

(() => {
  const button = document.getElementById('install-app');
  const mode = matchMedia('(display-mode: standalone)');
  let promptEvent;
  function updateButton() {
    button.hidden = mode.matches || navigator.standalone === true;
  }

  updateButton();
  mode.addEventListener?.('change', updateButton);
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    promptEvent = event;
  });
  window.addEventListener('appinstalled', () => {
    promptEvent = null;
    button.hidden = true;
  });
  button.addEventListener('click', async () => {
    if (promptEvent) {
      const event = promptEvent;
      promptEvent = null;
      try {
        await event.prompt();
        await event.userChoice;
        return;
      } catch { /* Browser menu instructions remain available. */ }
    }
    openDialog(document.getElementById('install-dialog'));
  });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // The online journal also runs in browsers that restrict service workers.
    });
  }
})();
