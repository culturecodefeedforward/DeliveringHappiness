'use strict';

document.addEventListener('DOMContentLoaded', () => {
  // 1. Mobile drawer toggle
  const menuToggle = document.getElementById('mobileMenuToggle');
  const mobileDrawer = document.getElementById('mobileDrawer');

  function setDrawerOpen(open) {
    if (!menuToggle || !mobileDrawer) return;
    menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    mobileDrawer.hidden = !open;
  }

  if (menuToggle && mobileDrawer) {
    menuToggle.addEventListener('click', () => {
      const isOpen = menuToggle.getAttribute('aria-expanded') === 'true';
      setDrawerOpen(!isOpen);
    });

    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => setDrawerOpen(false));
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    });
  }

  // 2. DHM sequential accordions bulk expand / collapse controls
  const dhmSection = document.getElementById('dhm');
  const expandBtn = document.getElementById('btnExpandDhm');
  const collapseBtn = document.getElementById('btnCollapseDhm');

  if (dhmSection && expandBtn && collapseBtn) {
    const dhmDetails = dhmSection.querySelectorAll('details');
    expandBtn.addEventListener('click', () => {
      dhmDetails.forEach((d) => {
        d.open = true;
      });
    });
    collapseBtn.addEventListener('click', () => {
      dhmDetails.forEach((d) => {
        d.open = false;
      });
    });
  }

  // 3. Blended Micro-LMS showcase interactive tab switcher
  const lmsTabs = document.querySelectorAll('.cc-lms-tab[data-lms-shot]');
  const lmsPanels = document.querySelectorAll('.cc-lms-device[data-lms-panel]');

  lmsTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.lmsShot;
      lmsTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      lmsPanels.forEach((panel) => {
        const match = panel.dataset.lmsPanel === target;
        panel.hidden = !match;
        panel.classList.toggle('is-active', match);
      });
    });
  });

  // 4. History archive filter tabs
  const filterBtns = document.querySelectorAll('.cc-filter-btn[data-filter]');
  const timelineItems = document.querySelectorAll('#timelineList .cc-timeline-item');
  const timelineCount = document.getElementById('timelineCount');

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = btn.dataset.filter || 'all';

      filterBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });

      let visibleCount = 0;
      timelineItems.forEach((item) => {
        const match = filter === 'all' || item.dataset.track === filter;
        item.hidden = !match;
        if (match) visibleCount += 1;
      });

      if (timelineCount) {
        timelineCount.textContent = `Đang hiển thị ${visibleCount} cột mốc`;
      }
    });
  });

  // 5. Active link tracking on scroll for fixed top nav & 2-tier mobile quickbar
  const desktopLinks = Array.from(document.querySelectorAll('#desktopNavLinks a[href^="#"]'));
  const mobileQuickbar = document.getElementById('mobileQuickbar');
  const mobileQuickLinks = mobileQuickbar
    ? Array.from(mobileQuickbar.querySelectorAll('a[href^="#"]'))
    : [];
  const allNavLinks = desktopLinks.concat(mobileQuickLinks);
  const sectionIds = Array.from(new Set(allNavLinks.map((a) => a.getAttribute('href'))));
  const observedSections = sectionIds
    .map((sel) => document.querySelector(sel))
    .filter(Boolean);

  if (observedSections.length) {
    let lastActiveId = '';
    let quickbarTimer = null;

    const centerMobilePill = (id) => {
      if (!mobileQuickbar || mobileQuickbar.offsetParent === null) return;
      const activePill = mobileQuickLinks.find((a) => a.getAttribute('href') === `#${id}`);
      if (!activePill) return;
      const targetLeft = activePill.offsetLeft - mobileQuickbar.clientWidth / 2 + activePill.clientWidth / 2;
      mobileQuickbar.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
    };

    const setActive = (id) => {
      if (id !== lastActiveId) {
        lastActiveId = id;
        allNavLinks.forEach((a) => {
          a.classList.toggle('is-active', a.getAttribute('href') === `#${id}`);
        });
      }

      clearTimeout(quickbarTimer);
      quickbarTimer = setTimeout(() => centerMobilePill(lastActiveId), 160);
    };

    const updateActiveFromScroll = () => {
      const topOffset = mobileQuickbar && mobileQuickbar.offsetParent !== null ? 165 : 145;
      const scrollMarker = window.scrollY + topOffset;
      let currentId = observedSections[0].id;
      for (const sec of observedSections) {
        if (sec.offsetTop <= scrollMarker) {
          currentId = sec.id;
        }
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24) {
        currentId = observedSections[observedSections.length - 1].id;
      }
      setActive(currentId);
    };

    window.addEventListener('scroll', updateActiveFromScroll, { passive: true });
    updateActiveFromScroll();
  }
});
