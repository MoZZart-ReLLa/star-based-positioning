(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const LAT_MODES = [
    { id: 'geodaetisch', label: 'geodätisch' },
    { id: 'astronomisch', label: 'astronomisch' },
    { id: 'geozentrisch', label: 'geozentrisch' },
    { id: 'reduziert', label: 'reduziert' },
  ];

  const FORMATS = [
    { id: 'DD', label: 'DD' },
    { id: 'DMS', label: 'DMS' },
  ];

  // ---------------------------------------------------------------------------
  // Cookies: letzte Einstellungen der Dropdowns speichern
  // ---------------------------------------------------------------------------

  function getCookie(name) {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function setCookie(name, value) {
    document.cookie = name + '=' + encodeURIComponent(value) +
      ';path=/;max-age=31536000;samesite=lax';
  }

  const savedLatMode = getCookie('latMode');
  const savedFormat = getCookie('format');

  // Schnittstellen zu den vor app.js geladenen Modulen
  const Calibration = window.PositionCalibration;
  const StarPositioning = window.PositionStarPositioning;
  const Gallery = window.PositionGallery;

  const state = {
    latitude: 52.5200,   // Beispiel: Berlin
    longitude: 13.4050,
    latMode: (LAT_MODES.some((m) => m.id === savedLatMode)) ? savedLatMode : 'geodaetisch',
    format: (FORMATS.some((f) => f.id === savedFormat)) ? savedFormat : 'DD',
  };

  // ---------------------------------------------------------------------------
  // Koordinaten formatieren
  // ---------------------------------------------------------------------------

  function formatCoordinate(value, isLatitude) {
    const absValue = Math.abs(value);
    let direction;
    if (isLatitude) {
      direction = value >= 0 ? 'N' : 'S';
    } else {
      direction = value >= 0 ? 'O' : 'W';
    }

    if (state.format === 'DD') {
      const [intPart, decPart] = absValue.toFixed(5).split('.');
      return {
        html:
          `<span class="coord-group">` +
          `<span class="coord-int">${intPart}</span>` +
          `<span class="coord-dec">.${decPart}</span>` +
          `<span class="coord-unit">°</span>` +
          `</span>` +
          `<span class="direction">${direction}</span>`,
      };
    }

    // DMS: Grad, Minuten, Sekunden
    const degrees = Math.floor(absValue);
    const minutesFloat = (absValue - degrees) * 60;
    const minutes = Math.floor(minutesFloat);
    const seconds = (minutesFloat - minutes) * 60;

    // Fuehrende Nullen: Minuten zweistellig, Sekunden zweistellig mit einer Dezimalstelle
    const minStr = String(minutes).padStart(2, '0');
    const secStr = seconds.toFixed(1).padStart(4, '0');

    return {
      html:
        `<span class="coord-group">` +
        `<span class="coord-int">${degrees}</span>` +
        `<span class="coord-unit">°</span>` +
        `</span>` +
        `<span class="coord-group">` +
        `<span class="coord-min">${minStr}</span>` +
        `<span class="coord-unit">′</span>` +
        `</span>` +
        `<span class="coord-group">` +
        `<span class="coord-sec">${secStr}</span>` +
        `<span class="coord-unit">″</span>` +
        `</span>` +
        `<span class="direction">${direction}</span>`,
    };
  }

  // ---------------------------------------------------------------------------
  // Dropdown-Komponente
  // ---------------------------------------------------------------------------

  function createDropdown({ id, options, currentValue, onChange, alignRight }) {
    const wrapper = document.createElement('div');
    wrapper.className = 'dropdown';
    wrapper.dataset.dropdownId = id;

    const currentOption = options.find((o) => o.id === currentValue) || options[0];

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'dropdown-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = `
      <span class="dropdown-label">${currentOption.label}</span>
      <svg class="chevron" viewBox="0 0 10 6" fill="none" aria-hidden="true">
        <path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    `;

    const menu = document.createElement('div');
    menu.className = 'dropdown-menu' + (alignRight ? ' right' : '');
    menu.setAttribute('role', 'listbox');

    options.forEach((option) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'dropdown-item' + (option.id === currentValue ? ' active' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', option.id === currentValue ? 'true' : 'false');
      item.dataset.value = option.id;
      item.textContent = option.label;
      item.addEventListener('click', () => {
        onChange(option.id);
        closeDropdown(wrapper);
      });
      menu.appendChild(item);
    });

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = wrapper.classList.contains('open');
      closeAllDropdowns();
      if (!isOpen) {
        wrapper.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
      }
    });

    wrapper.appendChild(trigger);
    wrapper.appendChild(menu);
    return wrapper;
  }

  function closeDropdown(wrapper) {
    wrapper.classList.remove('open');
    const trigger = wrapper.querySelector('.dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }

  function closeAllDropdowns() {
    document.querySelectorAll('.dropdown.open').forEach(closeDropdown);
  }

  // ---------------------------------------------------------------------------
  // GUI aufbauen
  // ---------------------------------------------------------------------------

  function buildGui() {
    const app = document.getElementById('app');
    if (!app) return;

    app.innerHTML = '';

    const card = document.createElement('section');
    card.className = 'coord-card';
    card.setAttribute('aria-label', 'Koordinatenanzeige');

    // --- Toolbar mit Dropdowns ---
    const toolbar = document.createElement('div');
    toolbar.className = 'coord-toolbar';

    const modeDropdown = createDropdown({
      id: 'lat-mode',
      options: LAT_MODES,
      currentValue: state.latMode,
      alignRight: false,
      onChange: (value) => {
        state.latMode = value;
        setCookie('latMode', value);
        updateDropdownLabel(modeDropdown, LAT_MODES, value);
        updateCoordDisplay();
      },
    });

    const formatDropdown = createDropdown({
      id: 'format',
      options: FORMATS,
      currentValue: state.format,
      alignRight: true,
      onChange: (value) => {
        state.format = value;
        setCookie('format', value);
        updateDropdownLabel(formatDropdown, FORMATS, value);
        updateDropdownActive(formatDropdown, value);
        updateCoordDisplay();
      },
    });

    toolbar.appendChild(modeDropdown);
    toolbar.appendChild(formatDropdown);

    // --- Koordinatenanzeige ---
    const display = document.createElement('div');
    display.className = 'coord-display';

    const latRow = document.createElement('div');
    latRow.className = 'coord-row';
    latRow.innerHTML = `
      <span class="coord-label">Breite</span>
      <span class="coord-value" id="coord-lat"></span>
    `;

    const lonRow = document.createElement('div');
    lonRow.className = 'coord-row';
    lonRow.innerHTML = `
      <span class="coord-label">Länge</span>
      <span class="coord-value" id="coord-lon"></span>
    `;

    display.appendChild(latRow);
    display.appendChild(lonRow);

    card.appendChild(toolbar);
    card.appendChild(display);
    app.appendChild(card);

    // Kalibrierungsknopf unterhalb der Koordinatenkarte
    const calibRow = document.createElement('div');
    calibRow.className = 'calibration-row';
    calibRow.appendChild(Calibration.createCalibrationButton());

    const lastCalib = document.createElement('div');
    lastCalib.className = 'calib-last';
    lastCalib.innerHTML =
      '<span class="calib-stack">' +
        '<span class="calib-last-label">Letzte Kalibrierung:</span>' +
        '<span class="calib-last-value" id="calib-last-value"></span>' +
      '</span>' +
      '<span class="calib-stack" id="calib-accuracy" style="display:none">' +
        '<span class="calib-last-label">Genauigkeit (1σ):</span>' +
        '<span class="calib-last-value" id="calib-accuracy-value"></span>' +
      '</span>';
    calibRow.appendChild(lastCalib);
    app.appendChild(calibRow);
    Calibration.updateLastCalibration();

    // Kamera- und Galerie-Knopf unter der Kalibrierung; die Fenster erzeugt
    // jeweils das eigene Modul erst beim Klick.
    const cameraRow = document.createElement('div');
    cameraRow.className = 'camera-row';
    if (StarPositioning && typeof StarPositioning.createCameraButton === 'function') {
      cameraRow.appendChild(StarPositioning.createCameraButton());
    }
    if (Gallery && typeof Gallery.createGalleryButton === 'function') {
      cameraRow.appendChild(Gallery.createGalleryButton());
    }
    if (cameraRow.children.length > 0) app.appendChild(cameraRow);

    // Initiale Anzeige
    updateCoordDisplay();

    // Klick außerhalb schließt Dropdowns
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dropdown')) {
        closeAllDropdowns();
      }
    });
  }

  function updateDropdownLabel(dropdownEl, options, value) {
    const option = options.find((o) => o.id === value);
    const label = dropdownEl.querySelector('.dropdown-label');
    if (label && option) label.textContent = option.label;
    updateDropdownActive(dropdownEl, value);
  }

  function updateDropdownActive(dropdownEl, value) {
    dropdownEl.querySelectorAll('.dropdown-item').forEach((item) => {
      const isActive = item.dataset.value === value;
      item.classList.toggle('active', isActive);
      item.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
  }

  function updateCoordDisplay() {
    const latEl = document.getElementById('coord-lat');
    const lonEl = document.getElementById('coord-lon');
    if (!latEl || !lonEl) return;

    latEl.innerHTML = formatCoordinate(state.latitude, true).html;
    lonEl.innerHTML = formatCoordinate(state.longitude, false).html;
  }

  // ---------------------------------------------------------------------------
  // Initialisierung
  // ---------------------------------------------------------------------------

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildGui);
  } else {
    buildGui();
  }

  // Service Worker registrieren
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      console.error('Service Worker konnte nicht registriert werden:', error);
    });
  }
})();
