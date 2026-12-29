// Verbindet das Spiel mit dem Speicher der Erweiterung (chrome.storage.local).
// Der Speicher gehört zur Erweiterung, nicht zur Spielseite: Er übersteht
// Neustarts und das Löschen der Website-Daten.
(() => {
  'use strict';
  const FELD = /^[0-7]{144}$/;
  const ganz = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  const senden = (m) => window.postMessage({ lgAnSpiel: m }, location.origin);
  const schluessel = (welt, e) => `L:${welt}:${e.x}:${e.y}`;

  function sauber(e) {
    if (!e || !ganz(e.x, 9999) || !ganz(e.y, 9999) || typeof e.l !== 'string' || !FELD.test(e.l)) return null;
    const r = { x: e.x, y: e.y, l: e.l, t: ganz(e.t, 1e14) ? e.t : 0, a: ganz(e.a, 255) ? e.a : 0 };
    if (ganz(e.f, 1e14) && e.f > 0) r.f = e.f;
    return r;
  }

  window.addEventListener('message', async (ev) => {
    const m = ev.source === window && ev.data && ev.data.lgAnSpeicher;
    if (!m || !ganz(m.welt, 1e7)) return;
    try {
      if (m.typ === 'laden') {
        const alles = await chrome.storage.local.get(null);
        const vorn = `L:${m.welt}:`;
        const liste = Object.keys(alles).filter((k) => k.startsWith(vorn)).map((k) => alles[k]);
        senden({ typ: 'geladen', welt: m.welt, liste });
      } else if (m.typ === 'merken' && Array.isArray(m.liste)) {
        const paket = {};
        for (const roh of m.liste) {
          const e = sauber(roh);
          if (e) paket[schluessel(m.welt, e)] = e;
        }
        await chrome.storage.local.set(paket);
        senden({ typ: 'gemerkt', nr: m.nr });
      }
    } catch (f) {
      senden({ typ: 'fehler', nr: m.nr, text: String((f && f.message) || f) });
    }
  });

  // Änderungen aus einem zweiten Spiel-Tab übernehmen.
  chrome.storage.onChanged.addListener((neu, bereich) => {
    if (bereich !== 'local') return;
    const nach = {};
    for (const k of Object.keys(neu)) {
      const t = k.split(':');
      if (t[0] === 'L' && neu[k].newValue) (nach[t[1]] = nach[t[1]] || []).push(neu[k].newValue);
    }
    for (const w of Object.keys(nach)) senden({ typ: 'neu', welt: Number(w), liste: nach[w] });
  });
})();
