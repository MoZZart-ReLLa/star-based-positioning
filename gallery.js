(() => {
  'use strict';

  const GALLERY_ICON =
    '<svg class="gallery-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<rect x="3" y="4" width="18" height="16" rx="2" stroke="currentColor" stroke-width="1.7"/>' +
      '<circle cx="8" cy="9" r="1.5" stroke="currentColor" stroke-width="1.7"/>' +
      '<path d="m4 17 5-5 4 4 2-2 5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

  const DELETE_HOLD_MS = 1000;

  const MARKED_FILTER_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 5.2 20 19 H4 Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
    '</svg>';

  const UNMARK_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
      '<path d="M12 7.4 17.4 16.2 H6.6 Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M5.4 5.4 18.6 18.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>';

  let overlay = null;
  let returnFocus = null;
  let previousBodyOverflow = null;
  let selectedIds = new Set();
  let renderGeneration = 0;
  let deleteHold = null;
  let showMarkedOnly = false;

  function positioning() {
    return window.PositionStarPositioning;
  }

  function getCaptures() {
    const module = positioning();
    return module && typeof module.getCaptures === 'function'
      ? module.getCaptures()
      : [];
  }

  function captureKey(capture, index) {
    return String(capture && capture.id !== undefined ? capture.id : index);
  }

  function countText(count) {
    return count === 1 ? '1 Bild' : String(count) + ' Bilder';
  }

  function markedCountText(count) {
    return count === 1 ? '1 markiertes Bild' : String(count) + ' markierte Bilder';
  }

  function setCountText(count, marked) {
    const element = document.getElementById('gallery-count');
    if (!element) return;
    const number = element.querySelector('.gallery-count-number');
    const label = element.querySelector('.gallery-count-label');
    const text = marked ? markedCountText(count) : countText(count);
    if (number) number.textContent = String(count);
    if (label) {
      label.textContent = marked
        ? (count === 1 ? 'markiertes Bild' : 'markierte Bilder')
        : (count === 1 ? 'Bild' : 'Bilder');
    }
    element.setAttribute('aria-label', text);
  }

  function isMarkedCapture(capture) {
    return capture && (capture.skyCheck === 'no-sky' || capture.skyCheck === 'uncertain');
  }

  function visibleCaptures() {
    const captures = getCaptures();
    return showMarkedOnly ? captures.filter(isMarkedCapture) : captures;
  }

  function setDeleteLabel(text) {
    const button = document.getElementById('gallery-delete');
    if (!button) return;
    const label = button.querySelector('.gallery-delete-label');
    const progressLabel = button.querySelector('.gallery-delete-progress-label');
    if (label) label.textContent = 'Löschen';
    if (progressLabel) progressLabel.textContent = 'Löschen';
    button.setAttribute('aria-label', text);
    button.title = text;
  }

  function setDeleteProgress(button, progress) {
    const clamped = Math.max(0, Math.min(1, progress));
    button.style.setProperty('--delete-progress', (clamped * 100).toFixed(2) + '%');
  }

  function cancelDeleteHold(input) {
    const hold = deleteHold;
    if (!hold) return;
    if (input && input.pointerId !== undefined && hold.pointerId !== input.pointerId) return;
    if (input && input.key !== undefined && hold.key !== input.key) return;
    deleteHold = null;
    if (hold.frameId !== null) cancelAnimationFrame(hold.frameId);
    if (hold.timeoutId !== null) clearTimeout(hold.timeoutId);
    hold.button.classList.remove('is-holding');
    setDeleteProgress(hold.button, 0);
  }

  function startDeleteHold(button, input) {
    if (deleteHold || button.disabled || !overlay ||
        button !== document.getElementById('gallery-delete')) return null;
    const hold = {
      button: button,
      overlay: overlay,
      pointerId: input.pointerId,
      key: input.key,
      frameId: null,
      timeoutId: null,
    };
    deleteHold = hold;
    button.classList.add('is-holding');
    setDeleteProgress(button, 0);
    const startedAt = performance.now();

    const updateProgress = (now) => {
      if (deleteHold !== hold) return;
      const progress = Math.max(0, Math.min(1, (now - startedAt) / DELETE_HOLD_MS));
      setDeleteProgress(button, progress);
      if (progress < 1) hold.frameId = requestAnimationFrame(updateProgress);
      else hold.frameId = null;
    };
    hold.frameId = requestAnimationFrame(updateProgress);
    hold.timeoutId = setTimeout(() => {
      if (deleteHold !== hold) return;
      cancelDeleteHold();
      if (overlay === hold.overlay && document.contains(button) && !button.disabled) {
        deleteSelected();
      }
    }, DELETE_HOLD_MS);
    return hold;
  }

  function closeGallery() {
    cancelDeleteHold();
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    if (previousBodyOverflow !== null) {
      document.body.style.overflow = previousBodyOverflow;
      previousBodyOverflow = null;
    }
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    returnFocus = null;
  }

  function pruneSelection(captures) {
    const validIds = new Set(captures.map(captureKey));
    Array.from(selectedIds).forEach((id) => {
      if (!validIds.has(id)) selectedIds.delete(id);
    });
  }

  function updateSelectionUi(captures, totalCount) {
    if (!overlay) return;
    overlay.querySelectorAll('.gallery-item').forEach((item) => {
      const selected = selectedIds.has(item.dataset.captureId);
      item.classList.toggle('is-selected', selected);
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
    });

    const allSelected = captures.length > 0 && captures.every((capture, index) =>
      selectedIds.has(captureKey(capture, index))
    );
    const selectAll = document.getElementById('gallery-select-all');
    if (selectAll) {
      const selectLabel = allSelected ? 'Alle abwählen' : 'Alle auswählen';
      selectAll.textContent = 'Alle';
      selectAll.setAttribute('aria-pressed', allSelected ? 'true' : 'false');
      selectAll.setAttribute('aria-label', selectLabel);
      selectAll.title = selectLabel;
      selectAll.disabled = captures.length === 0;
    }

    const module = positioning();
    const deleteButton = document.getElementById('gallery-delete');
    if (deleteButton) {
      const canDelete = selectedIds.size > 0 && module &&
        typeof module.deleteCaptures === 'function';
      deleteButton.disabled = !canDelete;
    }
    setDeleteLabel(selectedIds.size > 0
      ? 'Auswahl löschen (' + selectedIds.size + ')'
      : 'Auswahl löschen');
    const markedSelectedCount = Array.from(selectedIds).filter((id) =>
      captures.some((capture, index) => captureKey(capture, index) === id && isMarkedCapture(capture))
    ).length;
    const unmarkButton = document.getElementById('gallery-unmark');
    if (unmarkButton) {
      const unmarkText = markedSelectedCount > 0
        ? 'Markierung entfernen (' + markedSelectedCount + ')'
        : 'Markierung entfernen';
      unmarkButton.disabled = markedSelectedCount === 0 || !module ||
        typeof module.clearSkyMarking !== 'function';
      unmarkButton.setAttribute('aria-label', unmarkText);
      unmarkButton.title = unmarkText;
      const hiddenLabel = unmarkButton.querySelector('.visually-hidden');
      if (hiddenLabel) hiddenLabel.textContent = unmarkText;
    }
    setCountText(
      showMarkedOnly ? captures.length : (typeof totalCount === 'number' ? totalCount : captures.length),
      showMarkedOnly
    );
  }

  function toggleCapture(id) {
    cancelDeleteHold();
    const allCaptures = getCaptures();
    const captures = showMarkedOnly ? allCaptures.filter(isMarkedCapture) : allCaptures;
    pruneSelection(captures);
    if (selectedIds.has(id)) selectedIds.delete(id);
    else selectedIds.add(id);
    updateSelectionUi(captures, allCaptures.length);
  }

  function toggleAll() {
    cancelDeleteHold();
    const allCaptures = getCaptures();
    const captures = showMarkedOnly ? allCaptures.filter(isMarkedCapture) : allCaptures;
    pruneSelection(captures);
    if (captures.length === 0) return;
    const allSelected = captures.every((capture, index) =>
      selectedIds.has(captureKey(capture, index))
    );
    if (allSelected) {
      captures.forEach((capture, index) => selectedIds.delete(captureKey(capture, index)));
    } else {
      captures.forEach((capture, index) => selectedIds.add(captureKey(capture, index)));
    }
    updateSelectionUi(captures, allCaptures.length);
  }

  function unmarkSelected() {
    cancelDeleteHold();
    const allCaptures = getCaptures();
    const captures = showMarkedOnly ? allCaptures.filter(isMarkedCapture) : allCaptures;
    pruneSelection(captures);
    const module = positioning();
    if (!module || typeof module.clearSkyMarking !== 'function') return;
    const markedIds = Array.from(selectedIds).filter((id) =>
      captures.some((capture, index) => captureKey(capture, index) === id && isMarkedCapture(capture))
    );
    if (markedIds.length === 0) return;
    module.clearSkyMarking(markedIds);
    markedIds.forEach((id) => selectedIds.delete(id));
    renderGallery();
  }

  function renderGallery() {
    if (!overlay) return;
    cancelDeleteHold();
    const currentOverlay = overlay;
    const generation = ++renderGeneration;
    const isCurrentItem = () => overlay === currentOverlay && renderGeneration === generation;
    const allCaptures = getCaptures();
    const captures = showMarkedOnly ? allCaptures.filter(isMarkedCapture) : allCaptures;
    pruneSelection(captures);
    const grid = document.getElementById('gallery-grid');
    const empty = document.getElementById('gallery-empty');
    const filterButton = document.getElementById('gallery-filter-marked');
    if (filterButton) {
      const filterText = showMarkedOnly ? 'Alle Bilder' : 'Nur markierte';
      const filterLabel = showMarkedOnly
        ? 'Alle Bilder anzeigen'
        : 'Nur markierte Bilder anzeigen';
      filterButton.setAttribute('aria-pressed', showMarkedOnly ? 'true' : 'false');
      filterButton.setAttribute('aria-label', filterLabel);
      filterButton.title = filterLabel;
      const hiddenLabel = filterButton.querySelector('.visually-hidden');
      if (hiddenLabel) hiddenLabel.textContent = filterText;
    }
    grid.innerHTML = '';
    grid.hidden = captures.length === 0;
    empty.hidden = captures.length !== 0;
    empty.textContent = showMarkedOnly
      ? 'Keine markierten Bilder vorhanden.'
      : 'Noch keine Bilder vorhanden.';

    captures.forEach((capture, index) => {
      const id = captureKey(capture, index);
      const item = document.createElement('div');
      item.className = 'gallery-item';
      item.dataset.captureId = id;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      item.setAttribute('aria-label', 'Bild ' + (index + 1) + ' auswählen');
      item.tabIndex = 0;

      const image = document.createElement('img');
      image.className = 'gallery-image';
      image.src = capture.dataUrl;
      image.alt = 'Bild ' + (index + 1);
      image.draggable = false;

      const indicator = document.createElement('span');
      indicator.className = 'gallery-select-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      indicator.textContent = '✓';

      const label = document.createElement('span');
      label.className = 'gallery-item-label';
      label.textContent = 'Bild ' + (index + 1);

      item.appendChild(image);
      item.appendChild(indicator);
      if (capture.skyCheck === 'no-sky' || capture.skyCheck === 'uncertain') {
        const uncertain = capture.skyCheck === 'uncertain';
        const warningLabel = uncertain
          ? 'Sternenhimmel nicht eindeutig erkannt'
          : 'Kein Sternenhimmel erkannt';
        const warning = document.createElement('span');
        warning.className = uncertain ? 'gallery-warning gallery-warning-uncertain' : 'gallery-warning';
        warning.setAttribute('role', 'img');
        warning.setAttribute('aria-label', warningLabel);
        item.setAttribute('aria-label', 'Bild ' + (index + 1) + ' auswählen; ' +
          (uncertain ? 'Sternenhimmel nicht eindeutig erkannt' : 'kein Sternenhimmel erkannt'));
        item.appendChild(warning);
      }
      item.appendChild(label);
      item.addEventListener('click', () => {
        if (isCurrentItem()) toggleCapture(id);
      });
      item.addEventListener('keydown', (event) => {
        if (!isCurrentItem()) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleCapture(id);
        }
      });
      grid.appendChild(item);
    });
    updateSelectionUi(captures, allCaptures.length);
  }

  function deleteSelected() {
    cancelDeleteHold();
    const allCaptures = getCaptures();
    const captures = showMarkedOnly ? allCaptures.filter(isMarkedCapture) : allCaptures;
    pruneSelection(captures);
    const module = positioning();
    if (!module || typeof module.deleteCaptures !== 'function' || selectedIds.size === 0) return;
    module.deleteCaptures(Array.from(selectedIds));
    selectedIds.clear();
    renderGallery();
  }

  function buildGalleryModal() {
    overlay = document.createElement('div');
    overlay.className = 'modal-overlay gallery-overlay';
    overlay.id = 'gallery-modal';

    const modal = document.createElement('div');
    modal.className = 'modal gallery-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Bildergalerie');
    modal.innerHTML =
      '<div class="modal-header gallery-header">' +
        '<h2 class="modal-title" id="gallery-title">Bildergalerie</h2>' +
        '<button type="button" class="modal-close" id="gallery-close" aria-label="Galerie schließen">&times;</button>' +
      '</div>' +
      '<div class="gallery-toolbar">' +
        '<span class="gallery-count" id="gallery-count" role="status" aria-live="polite">' +
          '<span class="gallery-count-number"></span> <span class="gallery-count-label"></span>' +
        '</span>' +
        '<button type="button" class="gallery-action" id="gallery-select-all" aria-pressed="false" aria-label="Alle auswählen" title="Alle auswählen">Alle</button>' +
        '<button type="button" class="gallery-action gallery-delete" id="gallery-delete" aria-label="Auswahl löschen" title="Auswahl löschen" disabled>' +
          '<span class="gallery-delete-label">Löschen</span>' +
          '<span class="gallery-delete-progress" aria-hidden="true">' +
            '<span class="gallery-delete-progress-label">Löschen</span>' +
          '</span>' +
        '</button>' +
        '<button type="button" class="gallery-action gallery-icon-btn" id="gallery-filter-marked" aria-pressed="false" aria-label="Nur markierte Bilder anzeigen" title="Nur markierte Bilder anzeigen">' +
          MARKED_FILTER_ICON +
          '<span class="visually-hidden">Nur markierte</span>' +
        '</button>' +
        '<button type="button" class="gallery-action gallery-icon-btn" id="gallery-unmark" aria-label="Markierung entfernen" title="Markierung entfernen" disabled>' +
          UNMARK_ICON +
          '<span class="visually-hidden">Markierung entfernen</span>' +
        '</button>' +
      '</div>' +
      '<div class="gallery-grid" id="gallery-grid" role="listbox" aria-multiselectable="true" aria-label="Aufgenommene Bilder"></div>' +
      '<p class="gallery-empty" id="gallery-empty" hidden>Noch keine Bilder vorhanden.</p>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    const currentOverlay = overlay;
    const isCurrentModal = () => overlay === currentOverlay;

    modal.querySelector('#gallery-close').addEventListener('click', () => {
      if (isCurrentModal()) closeGallery();
    });
    modal.querySelector('#gallery-filter-marked').addEventListener('click', () => {
      if (isCurrentModal()) {
        showMarkedOnly = !showMarkedOnly;
        renderGallery();
      }
    });
    modal.querySelector('#gallery-select-all').addEventListener('click', () => {
      if (isCurrentModal()) toggleAll();
    });
    modal.querySelector('#gallery-unmark').addEventListener('click', () => {
      if (isCurrentModal()) unmarkSelected();
    });
    const deleteButton = modal.querySelector('#gallery-delete');
    deleteButton.addEventListener('pointerdown', (event) => {
      if (!isCurrentModal() || event.button !== 0) return;
      event.preventDefault();
      deleteButton.focus();
      const hold = startDeleteHold(deleteButton, { pointerId: event.pointerId });
      if (hold && typeof deleteButton.setPointerCapture === 'function') {
        try {
          deleteButton.setPointerCapture(event.pointerId);
        } catch (error) {
          // Synthetische Events besitzen keinen aktiven nativen Pointer.
        }
      }
    });
    ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach((type) => {
      deleteButton.addEventListener(type, (event) => {
        if (isCurrentModal()) cancelDeleteHold({ pointerId: event.pointerId });
      });
    });
    deleteButton.addEventListener('keydown', (event) => {
      if (!isCurrentModal() || event.repeat || (event.key !== ' ' && event.key !== 'Enter')) return;
      event.preventDefault();
      startDeleteHold(deleteButton, { key: event.key });
    });
    deleteButton.addEventListener('keyup', (event) => {
      if (isCurrentModal() && (event.key === ' ' || event.key === 'Enter')) {
        cancelDeleteHold({ key: event.key });
      }
    });
    deleteButton.addEventListener('blur', () => {
      if (isCurrentModal()) cancelDeleteHold();
    });
    deleteButton.addEventListener('contextmenu', (event) => {
      if (isCurrentModal()) event.preventDefault();
    });
    overlay.addEventListener('click', (event) => {
      if (isCurrentModal() && event.target === currentOverlay) closeGallery();
    });
    renderGallery();
  }

  function openGallery() {
    const focus = document.activeElement;
    closeGallery();
    returnFocus = focus && focus !== document.body
      ? focus
      : document.getElementById('gallery-open');
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    selectedIds.clear();
    showMarkedOnly = false;
    buildGalleryModal();
    const closeButton = document.getElementById('gallery-close');
    if (closeButton) closeButton.focus();
  }

  function createGalleryButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'gallery-open';
    button.className = 'camera-btn gallery-btn';
    button.setAttribute('aria-label', 'Bildergalerie öffnen');
    button.title = 'Bildergalerie';
    button.innerHTML = GALLERY_ICON;
    button.addEventListener('click', openGallery);
    return button;
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && overlay) closeGallery();
  });

  document.addEventListener('position-captures-changed', () => {
    if (overlay) renderGallery();
  });

  window.PositionGallery = {
    createGalleryButton: createGalleryButton,
    openGallery: openGallery,
    closeGallery: closeGallery,
    getSelectedIds: function () {
      return Array.from(selectedIds);
    },
  };
})();
