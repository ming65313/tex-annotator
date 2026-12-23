/**
 * Apple Liquid Glass Tactile UI Engine — Zero-Latency Pure-CSS Geometry Edition
 * - Segmented pill indicators use pure CSS Grid + percentage calc(--seg-count / --seg-idx)
 *   so dragging any divider (#nav-divider, #split-handle) or resizing any window scales
 *   the thumb natively in browser layout with 0.0ms lag (zero stale pixel widths).
 * - Zero layout-reading ResizeObservers during pane dragging.
 * - Auto-dismisses floating tooltips on scroll/resize so popovers never drift.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     1. Pure-CSS Index-Driven Segmented Pill Indicators (Zero Pixel Lag!)
     ------------------------------------------------------------------------ */
  const lastIdxByKey = new Map();

  const SEGMENTED_GROUPS = [
    { sel: '#view-mode-group', key: 'view-mode', vertical: false },
    { sel: '#nav-tabs', key: 'nav-tabs', vertical: false },
    { sel: '.review-pane .review-tabs', key: 'review-tabs', vertical: false },
    { sel: 'aside nav', key: 'home-nav', vertical: true },
    { sel: '.lg-quick-theme', key: 'quick-theme', vertical: false },
  ];

  function syncSegmentedGroup(group, key, vertical, animate = true) {
    if (!group || !group.isConnected) return;
    const buttons = Array.from(group.querySelectorAll(':scope > button'));
    if (!buttons.length) return;

    const activeIdx = buttons.findIndex(
      (b) => b.classList.contains('active') || b.classList.contains('chosen')
    );

    group.classList.add(vertical ? 'lg-seg-stack' : 'lg-seg-grid');
    group.style.setProperty('--seg-count', String(buttons.length));

    let thumb = group.querySelector(':scope > .lg-pill-thumb');
    if (activeIdx < 0) {
      if (thumb) thumb.style.opacity = '0';
      return;
    }

    const prevIdx = lastIdxByKey.get(key);

    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = 'lg-pill-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      group.prepend(thumb);
      group.classList.add('has-lg-thumb');

      if (animate && prevIdx !== undefined && prevIdx !== activeIdx && prevIdx < buttons.length) {
        thumb.style.transition = 'none';
        group.style.setProperty('--seg-idx', String(prevIdx));
        void thumb.offsetWidth;
        thumb.style.transition = '';
        group.style.setProperty('--seg-idx', String(activeIdx));
      } else {
        thumb.style.transition = 'none';
        group.style.setProperty('--seg-idx', String(activeIdx));
        requestAnimationFrame(() => {
          if (thumb) thumb.style.transition = '';
        });
      }
    } else {
      thumb.style.opacity = '1';
      group.classList.add('has-lg-thumb');
      if (!animate) {
        thumb.style.transition = 'none';
        group.style.setProperty('--seg-idx', String(activeIdx));
        requestAnimationFrame(() => {
          if (thumb) thumb.style.transition = '';
        });
      } else {
        thumb.style.transition = '';
        group.style.setProperty('--seg-idx', String(activeIdx));
      }
    }

    lastIdxByKey.set(key, activeIdx);
  }

  function refreshAllSegmented(animate = true) {
    for (const { sel, key, vertical } of SEGMENTED_GROUPS) {
      const node = document.querySelector(sel);
      if (node) syncSegmentedGroup(node, key, vertical, animate);
    }
  }

  function initSegmentedDroplets() {
    refreshAllSegmented(false);

    // Sync index immediately when any segmented button is clicked
    window.addEventListener(
      'click',
      (e) => {
        const group = e.target?.closest?.(
          '#view-mode-group, #nav-tabs, .review-tabs, aside nav, .lg-quick-theme'
        );
        if (group) {
          requestAnimationFrame(() => refreshAllSegmented(true));
        }
      },
      true
    );

    // Watch ONLY direct child replacements of #right-pane (when Review.draw() re-renders .review-tabs)
    const rightPane = document.getElementById('right-pane');
    if (rightPane) {
      new MutationObserver(() => {
        const tabs = rightPane.querySelector('.review-tabs');
        if (tabs) syncSegmentedGroup(tabs, 'review-tabs', false, true);
      }).observe(rightPane, { childList: true });
    }
  }

  /* ------------------------------------------------------------------------
     2. Floating Popover Hygiene & Topbar Home Link
        (Zero ResizeObserver reflows during pane dragging!)
     ------------------------------------------------------------------------ */
  function initPopoverHygiene() {
    const scroller = document.getElementById('reader-scroll');
    const refTooltip = document.getElementById('ref-tooltip');
    const selPopover = document.getElementById('selection-popover');

    // Home library trigger button in topbar
    document.getElementById('btn-home-lib')?.addEventListener('click', () => {
      window.chrome?.webview?.postMessage('home');
    });

    const hideFloatingPopovers = () => {
      if (refTooltip && !refTooltip.hidden) refTooltip.hidden = true;
      if (selPopover && !selPopover.hidden) selPopover.hidden = true;
    };

    window.addEventListener('resize', hideFloatingPopovers, { passive: true });
    scroller?.addEventListener('scroll', hideFloatingPopovers, { passive: true });

    const sourceTa = document.querySelector('.source-textarea');
    sourceTa?.addEventListener('scroll', hideFloatingPopovers, { passive: true });
  }

  /* ------------------------------------------------------------------------
     3. Visual Liquid Glass Theme Cards in Settings Dialog
     ------------------------------------------------------------------------ */
  function initVisualThemeCards() {
    const settingsDlg = document.getElementById('settings');
    const cardsWrap = document.getElementById('theme-cards');
    if (!settingsDlg || !cardsWrap || cardsWrap.children.length) return;

    const themes = [
      { id: 'paper', title: '琥珀琉璃', sub: '温润护眼 · 学术长读', night: false },
      { id: 'light', title: '冰川浅色', sub: '通透冰晶 · 纯净光感', night: false },
      { id: 'sage', title: '森氧青岚', sub: '松雾青翠 · 舒缓护眼', night: false },
      { id: 'dark', title: '深空夜幕', sub: '黑曜青蓝 · 夜间沉浸', night: true },
      { id: 'twilight', title: '紫霞星云', sub: '暮紫玫金 · 质感暗夜', night: true },
    ];

    cardsWrap.innerHTML = themes
      .map(
        (t) => `
        <button type="button" class="lg-theme-card${t.night ? ' is-night' : ''}" data-theme-pick="${t.id}">
          <span class="lg-theme-swatch swatch-${t.id}" aria-hidden="true"></span>
          <span class="lg-theme-card-title">${t.title}</span>
          <span class="lg-theme-card-sub">${t.sub}</span>
        </button>
      `
      )
      .join('');

    const syncSelectedCard = () => {
      const cur = document.documentElement.dataset.theme || 'paper';
      cardsWrap.querySelectorAll('.lg-theme-card').forEach((btn) => {
        const active = btn.dataset.themePick === cur;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', String(active));
      });
    };

    cardsWrap.addEventListener('click', (e) => {
      const card = e.target.closest('[data-theme-pick]');
      if (!card) return;
      const val = card.dataset.themePick;
      if (window.applyDesktopTheme) window.applyDesktopTheme(val);
      else document.documentElement.dataset.theme = val;
      window.chrome?.webview?.postMessage('theme:' + val);
      syncSelectedCard();
    });

    new MutationObserver(syncSelectedCard).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    syncSelectedCard();
  }

  function initWindowChrome() {
    const post = (msg) => window.chrome?.webview?.postMessage(msg);

    // Inject invisible 14px top edge drag strip so the ambient margin above floating islands also drags
    if (!document.querySelector('.lg-top-drag-strip')) {
      const strip = document.createElement('div');
      strip.className = 'lg-top-drag-strip';
      strip.setAttribute('aria-hidden', 'true');
      document.body.prepend(strip);
    }

    const minBtn = document.getElementById('win-min');
    const maxBtn = document.getElementById('win-max');
    const closeBtn = document.getElementById('win-close');

    minBtn?.addEventListener('click', () => post('win:min'));
    maxBtn?.addEventListener('click', () => post('win:max'));
    closeBtn?.addEventListener('click', () => post('win:close'));

    // Fallback native drag / double-click maximize / right-click system menu
    // for any runtime where CSS app-region isn't active
    const isInteractive = (el) =>
      !!el?.closest?.(
        'button, input, select, textarea, a, label, .seg-group, .undo-group, .search-capsule, .win-controls, .no-drag'
      );

    window.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target?.closest?.('.lg-drag-bar, .lg-top-drag-strip') && !isInteractive(e.target)) {
        if (e.detail === 2) post('win:max');
        else post('win:drag');
      }
    });

    window.addEventListener('contextmenu', (e) => {
      if (e.target?.closest?.('.lg-drag-bar, .lg-top-drag-strip') && !isInteractive(e.target)) {
        e.preventDefault();
        post('win:menu');
      }
    });
  }

  function bootLiquidGlass() {
    initWindowChrome();
    initSegmentedDroplets();
    initPopoverHygiene();
    initVisualThemeCards();
  }

  window.refreshLiquidSegmented = refreshAllSegmented;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootLiquidGlass, { once: true });
  } else {
    bootLiquidGlass();
  }
})();
