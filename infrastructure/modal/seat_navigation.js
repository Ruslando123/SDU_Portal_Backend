(() => {
  const get = id => document.getElementById(id);
  const overview = get('overview-view');
  const seats = get('seat-explorer');
  const architecture = get('architecture-view');
  const skip = document.querySelector('.skip-link');
  let previous;

  function mark(link, current) {
    if (!link) return;
    if (current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  function route() {
    if (seats && ['#seats', '#campus'].includes(location.hash)) return 'seats';
    if (architecture && location.hash === '#architecture') return 'atlas';
    if (architecture && location.hash === '#http') return 'http';
    return 'overview';
  }
  function showView() {
    const view = route();
    const onArchitecture = view === 'http' || view === 'atlas';
    if (view === previous) return;
    if (previous === 'http') document.dispatchEvent(new Event('sdu:arch-view-hidden'));
    if (previous === 'seats') document.dispatchEvent(new Event('sdu:seat-view-hidden'));
    const overviewPlay = get('play');
    if (view !== 'overview' && overviewPlay.dataset.playing === 'true') overviewPlay.click();

    overview.hidden = view !== 'overview';
    if (seats) seats.hidden = view !== 'seats';
    if (architecture) {
      architecture.hidden = !onArchitecture;
      get('arch-atlas-pane').hidden = view !== 'atlas';
      get('arch-flow-pane').hidden = view !== 'http';
      mark(get('arch-mode-atlas'), view === 'atlas');
      mark(get('arch-mode-flow'), view === 'http');
    }
    mark(get('nav-overview'), view === 'overview');
    mark(get('nav-seats'), view === 'seats');
    mark(get('nav-architecture'), onArchitecture);
    skip.href = view === 'seats' ? '#seats' : onArchitecture ? location.hash : '#player';
    skip.textContent = view === 'seats' ? 'К карте мест' : onArchitecture ? 'К схеме архитектуры' : 'К воспроизведению';
    if (view === 'http') document.dispatchEvent(new Event('sdu:arch-view-shown'));
    if (view === 'seats') document.dispatchEvent(new Event('sdu:seat-view-shown'));
    if (view === 'atlas') document.dispatchEvent(new Event('sdu:atlas-view-shown'));
    previous = view;
  }
  skip.addEventListener('click', event => {
    const target = {seats:'seat-mode-hot', atlas:'arch-mode-atlas', http:'arch-traffic'}[previous];
    if (target) { event.preventDefault(); get(target).focus(); }
  });
  if (architecture) {
    const poster = get('arch-poster-scroll');
    const zoom = get('arch-zoom-map');
    zoom.addEventListener('click', () => {
      const enlarged = poster.classList.toggle('ax-enlarged');
      zoom.setAttribute('aria-pressed', String(enlarged));
      zoom.textContent = enlarged ? 'Уместить целиком' : 'Увеличить схему';
      if (enlarged) poster.focus({preventScroll:true});
      else poster.scrollLeft = 0;
    });
    get('arch-explore-map').addEventListener('click', () => {
      const atlas = get('arch-atlas');
      atlas.querySelector('button[aria-pressed="true"]').focus({preventScroll:true});
      atlas.scrollIntoView({block:'start'});
    });
    get('arch-save-map').addEventListener('click', () => {
      const svg = new XMLSerializer().serializeToString(poster.querySelector('svg'));
      const url = URL.createObjectURL(new Blob([svg], {type:'image/svg+xml;charset=utf-8'}));
      const download = document.createElement('a');
      download.href = url;
      download.download = 'sdu-system-architecture.svg';
      document.body.append(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
  }
  window.addEventListener('hashchange', showView);
  showView();
})();
