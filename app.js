(() => {
  'use strict';

  const STORAGE_KEY = 'offline-notes.notes.v1';
  const form = document.querySelector('#note-form');
  const input = document.querySelector('#note-input');
  const charCount = document.querySelector('#char-count');
  const formMessage = document.querySelector('#form-message');
  const notesList = document.querySelector('#notes-list');
  const emptyState = document.querySelector('#empty-state');
  const noteCount = document.querySelector('#note-count');
  const networkStatus = document.querySelector('#network-status');
  const networkStatusText = document.querySelector('#network-status-text');
  const pwaStatus = document.querySelector('#pwa-status');
  const storageStatus = document.querySelector('#storage-status');
  const installCard = document.querySelector('#install-card');
  const installButton = document.querySelector('#install-button');
  const installMessage = document.querySelector('#install-message');

  let notes = [];
  let storageOkay = true;
  let deferredInstallPrompt = null;

  function updateStorageStatus() {
    storageStatus.textContent = storageOkay
      ? 'Aktiv · nur auf diesem Gerät'
      : 'Nicht verfügbar · Browser-Einstellungen prüfen';
    storageStatus.dataset.state = storageOkay ? 'ready' : 'error';
  }

  function showFormMessage(message, isError = false) {
    formMessage.textContent = message;
    formMessage.dataset.state = isError ? 'error' : 'success';
  }

  function readNotes() {
    let stored;
    try {
      stored = window.localStorage.getItem(STORAGE_KEY);
      storageOkay = true;
    } catch (error) {
      console.error('Lokaler Speicher ist nicht verfügbar:', error);
      storageOkay = false;
      updateStorageStatus();
      return [];
    }

    if (!stored) return [];

    try {
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((note) => (
        note &&
        typeof note.id === 'string' &&
        typeof note.text === 'string' &&
        typeof note.createdAt === 'string' &&
        !Number.isNaN(Date.parse(note.createdAt))
      ));
    } catch (error) {
      console.error('Gespeicherte Notizen konnten nicht gelesen werden:', error);
      showFormMessage('Gespeicherte Daten sind beschädigt und konnten nicht geladen werden.', true);
      return [];
    }
  }

  function persistNotes(nextNotes) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextNotes));
      storageOkay = true;
      updateStorageStatus();
      return true;
    } catch (error) {
      console.error('Notizen konnten nicht gespeichert werden:', error);
      storageOkay = false;
      updateStorageStatus();
      showFormMessage('Speichern fehlgeschlagen. Prüfe den Browser-Speicher und den privaten Modus.', true);
      return false;
    }
  }

  function formatDate(isoDate) {
    return new Intl.DateTimeFormat('de-DE', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(isoDate));
  }

  function createNoteElement(note) {
    const article = document.createElement('article');
    article.className = 'note-item';
    article.dataset.noteId = note.id;

    const content = document.createElement('div');
    const text = document.createElement('p');
    text.className = 'note-text';
    text.textContent = note.text;

    const date = document.createElement('time');
    date.className = 'note-date';
    date.dateTime = note.createdAt;
    date.textContent = formatDate(note.createdAt);

    const deleteButton = document.createElement('button');
    deleteButton.className = 'delete-button';
    deleteButton.type = 'button';
    deleteButton.textContent = 'Löschen';
    deleteButton.setAttribute('aria-label', `Notiz vom ${formatDate(note.createdAt)} löschen`);
    deleteButton.addEventListener('click', () => deleteNote(note.id));

    content.append(text, date);
    article.append(content, deleteButton);
    return article;
  }

  function renderNotes() {
    notesList.replaceChildren(...notes.map(createNoteElement));
    notesList.hidden = notes.length === 0;
    emptyState.hidden = notes.length !== 0;
    noteCount.textContent = `${notes.length} ${notes.length === 1 ? 'Notiz' : 'Notizen'}`;
  }

  function createId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function addNote(text) {
    const note = {
      id: createId(),
      text,
      createdAt: new Date().toISOString(),
    };
    const nextNotes = [note, ...notes];
    if (!persistNotes(nextNotes)) return false;
    notes = nextNotes;
    renderNotes();
    return true;
  }

  function deleteNote(id) {
    const note = notes.find((item) => item.id === id);
    if (!note || !window.confirm('Diese Notiz wirklich löschen?')) return;

    const nextNotes = notes.filter((item) => item.id !== id);
    if (!persistNotes(nextNotes)) return;
    notes = nextNotes;
    renderNotes();
    showFormMessage('Notiz gelöscht.');
  }

  function updateCharCount() {
    charCount.textContent = `${input.value.length} / 2000`;
  }

  function updateNetworkStatus() {
    const online = navigator.onLine;
    networkStatus.dataset.state = online ? 'online' : 'offline';
    networkStatusText.textContent = online ? 'Online' : 'Offline';
    networkStatus.setAttribute(
      'aria-label',
      online
        ? 'Netzwerk online. Die App funktioniert auch offline.'
        : 'Netzwerk offline. Die App funktioniert weiterhin.',
    );
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      pwaStatus.textContent = 'Von diesem Browser nicht unterstützt';
      pwaStatus.dataset.state = 'warning';
      return;
    }

    if (!window.isSecureContext) {
      pwaStatus.textContent = 'HTTPS oder localhost für die Offline-Nutzung erforderlich';
      pwaStatus.dataset.state = 'warning';
      return;
    }

    try {
      await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      pwaStatus.textContent = 'Bereit · App-Shell ist offline verfügbar';
      pwaStatus.dataset.state = 'ready';
    } catch (error) {
      console.error('Service Worker konnte nicht registriert werden:', error);
      pwaStatus.textContent = 'Offline-Modus konnte nicht aktiviert werden';
      pwaStatus.dataset.state = 'error';
    }
  }

  function setupInstallPrompt() {
    const standalone = window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (standalone) installCard.hidden = true;

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      installButton.hidden = false;
      installMessage.textContent = 'Die App kann direkt auf diesem Gerät installiert werden.';
    });

    installButton.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installButton.hidden = true;
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installButton.hidden = true;
      installCard.hidden = true;
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) {
      showFormMessage('Bitte gib einen Notiztext ein.', true);
      input.focus();
      return;
    }

    if (addNote(text)) {
      form.reset();
      updateCharCount();
      showFormMessage('Notiz lokal gespeichert.');
      input.focus();
    }
  });

  input.addEventListener('input', updateCharCount);
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    notes = readNotes();
    renderNotes();
  });

  notes = readNotes();
  updateStorageStatus();
  renderNotes();
  updateCharCount();
  updateNetworkStatus();
  setupInstallPrompt();
  registerServiceWorker();
})();
