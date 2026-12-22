// Crazy Pics · Portada
// The carousel teaches what the app does with real results: the «Después» of each style is
// drawn here by the same engine the editor uses. The guide below it is a set of tabs.
(() => {
  const flow = document.getElementById('flow');
  if (!flow) return;
  const byId = (id) => document.getElementById(id);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const goTo = (id) => byId(id).scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  const unsplash = (id, w) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}&q=80`;

  // Opens a tool on the photo being edited, or on an example when there is none.
  function withPhoto(id, name, then) {
    if (sourceImage) { goTo('estudio'); then(); }
    else loadSamplePhoto(unsplash(id, 1100), name, false, then);
  }
  function openCrop(ratio) {
    if (activeTool !== 'crop') byId('toolCrop').click();
    if (ratio) document.querySelector(`[data-crop-ratio="${ratio}"]`)?.click();
  }
  const useStyle = (key) => () => applyBrandStyle(key, document.querySelector(`.brand-card[data-brand-style="${key}"]`));

  const SLIDES = [
    { title: 'Color de cine que se adapta a cada foto', text: 'Mide la luz de tu foto y ajusta el contraste y el color. Mueve la línea para comparar.', cta: 'Probar Estilo Libre', run: useStyle('libre') },
    { title: 'Tonos cálidos para el hogar', text: 'Oppein da calidez a la madera y abre las sombras. Ideal para cocinas y salas.', cta: 'Probar Oppein', run: useStyle('oppein') },
    { title: 'Luz fría y blancos limpios', text: 'Alhaja Home aclara la escena y quita el tono amarillo de los interiores.', cta: 'Probar Alhaja Home', run: useStyle('alhaja') },
    { title: 'La medida justa para cada red', text: '9:16 para Reels y TikTok, 16:9 para YouTube, 4:5 y 1:1 para Instagram.', cta: 'Probar los formatos', run: () => withPhoto('1473580044384-7ba9967e16a0', 'sahara.jpg', () => openCrop('9:16')) },
    { title: 'Endereza una foto torcida', text: 'Gira la foto hasta que el horizonte quede recto. Los bordes se ajustan solos.', cta: 'Probar a enderezar', run: () => withPhoto('1509316785289-025f5b846b35', 'monolitos.jpg', () => { openCrop('original'); byId('cropAngle').focus({ preventScroll: true }); }) },
    { title: 'Borra manchas con el pincel', text: 'Pasa el pincel sobre un punto de la piel o una mota de polvo y desaparece.', cta: 'Probar el pincel', run: () => withPhoto('1534528741775-53994a69daeb', 'retrato.jpg', () => { if (activeTool !== 'heal') byId('toolHeal').click(); }) },
    { title: 'Mejora una carpeta entera', text: 'Elige muchas fotos, aplica un estilo a todas y aparta las borrosas o repetidas.', cta: 'Ir a varias fotos', run: () => goTo('carpeta') }
  ];

  const cards = [...flow.querySelectorAll('.flow-card')];
  const options = [...document.querySelectorAll('.flow-option')];
  const title = byId('flowTitle');
  const text = byId('flowText');
  const tryBtn = byId('flowTry');
  const n = SLIDES.length;
  let current = 0;

  function show(index) {
    current = (index + n) % n;
    cards.forEach((card, i) => {
      let d = (i - current + n) % n;
      if (d > n / 2) d -= n;
      card.dataset.pos = d;
    });
    options.forEach((b, i) => b.setAttribute('aria-pressed', String(i === current)));
    // Keeps the chosen pill in view on phones without moving the page.
    const row = options[current].parentElement;
    row.scrollTo({ left: options[current].offsetLeft - row.offsetLeft - (row.clientWidth - options[current].offsetWidth) / 2, behavior: reduced ? 'auto' : 'smooth' });
    title.textContent = SLIDES[current].title;
    text.textContent = SLIDES[current].text;
    tryBtn.textContent = SLIDES[current].cta;
  }

  options.forEach((b, i) => b.addEventListener('click', () => show(i)));
  cards.forEach((card, i) => {
    card.querySelector('.flow-go').addEventListener('click', () => show(i));
    const split = card.querySelector('.flow-split');
    split?.addEventListener('input', () => card.style.setProperty('--split', `${split.value}%`));
  });
  byId('flowPrev').addEventListener('click', () => show(current - 1));
  byId('flowNext').addEventListener('click', () => show(current + 1));
  tryBtn.addEventListener('click', () => SLIDES[current].run());

  /* ── «Después» of the three styles ───────────────────────────────────── */
  function drawAfter(card) {
    const img = card.querySelector('img');
    const canvas = card.querySelector('canvas');
    const w = canvas.width = img.naturalWidth;
    const h = canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    renderAdjusted(ctx, img, w, h, Object.assign({}, NEUTRAL, BRAND_STYLES[card.dataset.style].sliders), 1, true);
    card.classList.add('is-ready');
  }
  for (const card of cards.filter(c => c.dataset.style)) {
    const img = card.querySelector('img');
    const draw = () => setTimeout(() => {
      try { drawAfter(card); }
      catch (err) { card.querySelectorAll('canvas, .flow-line, .flow-tag, .flow-split').forEach(el => el.remove()); }
    });
    if (img.complete && img.naturalWidth) draw();
    else img.addEventListener('load', draw, { once: true });
  }

  /* ── Guide ───────────────────────────────────────────────────────────── */
  const tabs = [...document.querySelectorAll('.learn-tab')];
  function pickTab(tab, focus) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      byId(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) tab.focus();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => pickTab(tab));
    tab.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) { e.preventDefault(); pickTab(tabs[(i + step + tabs.length) % tabs.length], true); }
    });
  });

  /* ── Buttons shared by the page ──────────────────────────────────────── */
  document.querySelectorAll('[data-open-photo]').forEach(b => b.addEventListener('click', () => byId('fileInput').click()));
  document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => goTo(b.dataset.go)));
  byId('learnFormats').addEventListener('click', SLIDES[3].run);

  show(0);
})();
