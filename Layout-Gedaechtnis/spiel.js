// Läuft in der Spielseite. Liest Layouts, die das Spiel ohnehin geladen hat.
// Schickt nichts an den Spielserver und führt keine Aktionen aus.
(() => {
  'use strict';
  if (window.__layoutGedaechtnis) return;
  window.__layoutGedaechtnis = true;

  const B = 9, H = 16, BASIS = 8;            // 8 Reihen Basis, 8 Reihen Verteidigung
  const KRISTALL = '1', TIBERIUM = '2';
  const FARBE = { 0: '#3a3f38', 1: '#3f8fe0', 2: '#45c04a', 3: '#111', 4: '#1f5a2a', 5: '#7a6a3a', 6: '#56603a', 7: '#24506e' };
  const eintraege = new Map();               // "x:y" -> Eintrag
  const offen = new Map();                   // noch nicht bestätigte Einträge
  const fern = new Map();                    // Objekte aus dem letzten großen Umkreis, "x:y" -> Objekt
  const gesehen = new WeakMap();             // Stadt -> zuletzt gelesene Fassung
  let welt = 0, geladen = false, stoerung = '', nr = 0, unterwegs = null, zerstoertFeld = null, meldung = '', scanner = null;

  const main = () => ClientLib.Data.MainData.GetInstance();
  const an = (m) => window.postMessage({ lgAnSpeicher: { welt, ...m } }, location.origin);
  const ort = (e) => e.x + ':' + e.y;

  // ---------- Speichern ----------
  function vormerken(e) { eintraege.set(ort(e), e); offen.set(ort(e), e); }

  function abschicken() {
    if (!geladen || !offen.size) return;
    if (unterwegs && Date.now() - unterwegs.seit < 5000) return;
    if (unterwegs) stoerung = 'Speichern antwortet nicht. Bitte die Spielseite neu laden.';
    unterwegs = { nr: ++nr, seit: Date.now(), liste: [...offen.values()].slice(0, 500) };
    an({ typ: 'merken', nr, liste: unterwegs.liste });
  }

  // Neuerer Eintrag gewinnt; bei gleichem Stand zählt der Hinweis auf eine Spielerbasis.
  function uebernehmen(e) {
    const alt = eintraege.get(ort(e));
    if (alt && (alt.t > e.t || (alt.t === e.t && (alt.f || !e.f)))) return false;
    eintraege.set(ort(e), e);
    return true;
  }

  window.addEventListener('message', (ev) => {
    const m = ev.source === window && ev.data && ev.data.lgAnSpiel;
    if (!m) return;
    if (m.typ === 'geladen' && m.welt === welt && !geladen) {
      m.liste.forEach(uebernehmen);
      geladen = true;
    } else if (m.typ === 'neu' && m.welt === welt) {
      m.liste.forEach(uebernehmen);
    } else if (m.typ === 'gemerkt' && unterwegs && m.nr === unterwegs.nr) {
      for (const e of unterwegs.liste) if (offen.get(ort(e)) === e) offen.delete(ort(e));
      unterwegs = null; stoerung = '';
    } else if (m.typ === 'fehler') {
      stoerung = 'Speichern gestört. Bitte die Spielseite neu laden. (' + m.text + ')';
    }
    zeichnen();
  });

  // ---------- Mitlesen ----------
  function lesen(stadt) {
    try {
      if (!stadt || !geladen) return;
      const fassung = stadt.get_Version();
      if (!(fassung > 0) || gesehen.get(stadt) === fassung) return;
      const x = stadt.get_PosX(), y = stadt.get_PosY();
      // Bei großem Umkreis ist der Kartenteil oft schon wieder entladen.
      const w = main().get_World();
      const obj = w.GetWorldSectorByCoords(x, y) ? w.GetObjectFromPosition(x, y) : fern.get(x + ':' + y);
      const T = ClientLib.Data.WorldSector.ObjectType;
      // Nur Lager, Vorposten und Basen der Vergessenen. Spielerbasen sagen
      // nichts Sicheres über das ursprüngliche Feld.
      if (!stadt.IsNPC() || !obj || (obj.Type !== T.NPCBase && obj.Type !== T.NPCCamp && obj.Type !== T.Outpost)) return;
      let l = '';
      for (let r = 0; r < H; r++) for (let s = 0; s < B; s++) l += stadt.GetResourceType(s, r);
      if (!/^[0-7]{144}$/.test(l) || !l.includes(TIBERIUM) || !l.includes(KRISTALL)) return;
      gesehen.set(stadt, fassung);
      const alt = eintraege.get(x + ':' + y);
      const neu = { x, y, l, t: Date.now(), a: obj.Type };
      // Unverändertes Layout nur einmal am Tag neu bestätigen.
      if (alt && alt.l === l && !alt.f && neu.t - alt.t < 864e5) return;
      vormerken(neu);
    } catch (f) { console.debug('Layout-Gedächtnis:', f); }
  }

  function einhaengen() {
    // Der Scanner holt jede Basis über GetCity. Dort wird mitgelesen.
    const P = ClientLib.Data.Cities.prototype, original = P.GetCity;
    if (typeof original !== 'function') return;
    const huelle = function () {
      const stadt = original.apply(this, arguments);
      lesen(stadt);
      return stadt;
    };
    huelle.toString = () => original.toString();   // andere Skripte lesen den Quelltext
    P.GetCity = huelle;
  }

  // ---------- Zustand eines Feldes ----------
  function zustand(e) {
    try {
      const w = main().get_World(), D = ClientLib.Data.WorldSector, T = D.ObjectType;
      if (!w.GetWorldSectorByCoords(e.x, e.y)) return 'nicht geladen';
      const o = w.GetObjectFromPosition(e.x, e.y);
      if (!o) return 'leer';
      if (o.Type === T.City) return 'Spielerbasis';
      if (o.Type === T.Ruin) return 'Ruine';
      if (o.Type === T.NPCBase) return 'Basis';
      if (o.Type === T.NPCCamp || o.Type === T.Outpost) {
        if (zerstoertFeld && o[zerstoertFeld] === D.WorldObjectNPCCamp.ECampType.Destroyed) return 'leer';
        return 'Lager/Vorposten';
      }
      return 'belegt';
    } catch (f) { return 'nicht geladen'; }
  }

  // Gründet ein Spieler auf dem Feld, kann das alte Layout ungültig sein.
  function spielerbasenPruefen() {
    if (!geladen) return;
    for (const e of [...eintraege.values()]) if (!e.f && zustand(e) === 'Spielerbasis') vormerken({ ...e, f: Date.now() });
  }

  // ---------- Bewertung ----------
  // Gezählt wird wie im Basescanner, damit beide Tabellen vergleichbar sind:
  // nur freie Felder ohne Randberührung, „gemischt“ ohne die reinen Felder.
  const noten = new Map();
  function note(l) {
    let n = noten.get(l);
    if (n) return n;
    n = { t: [0, 0, 0, 0], k: [0, 0, 0, 0], g: [0, 0, 0, 0], kraft: 0, tib: 0, kri: 0 };   // 7+, 6, 5, 4 Nachbarn
    const zaehl = (a, z, um) => { if (z >= 4) a[Math.max(0, 7 - z)] += um; };
    const kraftwerke = new Set();
    for (let r = 0; r < BASIS; r++) for (let s = 0; s < B; s++) {
      const feld = l[r * B + s];
      if (feld === TIBERIUM) n.tib++; else if (feld === KRISTALL) n.kri++;
      if (feld !== '0' || !r || r === BASIS - 1 || !s || s === B - 1) continue;
      let t = 0, k = 0, frei = 0;
      for (let dr = -1; dr <= 1; dr++) for (let ds = -1; ds <= 1; ds++) {
        if (!dr && !ds) continue;
        const i = (r + dr) * B + s + ds;
        if (l[i] === TIBERIUM) t++; else if (l[i] === KRISTALL) k++; else if (l[i] === '0' && !kraftwerke.has(i)) frei++;
      }
      zaehl(n.t, t, 1); zaehl(n.k, k, 1); zaehl(n.g, t + k, 1); zaehl(n.g, t, -1); zaehl(n.g, k, -1);
      if (frei === 8) { n.kraft++; kraftwerke.add(r * B + s); }
    }
    noten.set(l, n);
    return n;
  }
  const besser = (a, b) => { for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return b[i] - a[i]; return 0; };

  // ---------- Auswahl für beide Ansichten ----------
  function reichweite() { try { return main().get_Server().get_MaxAttackDistance() || 10.5; } catch (f) { return 10.5; } }

  function auswaehlen(nur, umkreis, basis) {
    const radius = umkreis === 'angriff' ? reichweite() : Number(umkreis);
    return [...eintraege.values()]
      .map((e) => ({ e, w: basis ? Math.hypot(e.x - basis.get_PosX(), e.y - basis.get_PosY()) : 0 }))
      .filter((r) => !radius || r.w <= radius)
      .map((r) => ({ ...r, z: zustand(r.e), n: note(r.e.l) }))
      .filter((r) => nur !== 'leer' || r.z === 'leer');
  }

  function zeigen(x, y) {
    try { webfrontend.gui.UtilView.centerCoordinatesOnRegionViewWindow(x, y); meldung = ''; } catch (f) { meldung = 'Bitte zuerst die Weltkarte öffnen.'; }
    zeichnen();
  }

  const FELDER = [['leer', 'nur leere Felder'], ['alle', 'alle gespeicherten']];
  const UMKREIS = [['0', 'ganze Welt'], ['angriff', 'Angriffsreichweite'], ['20', '20 Felder'], ['40', '40 Felder'], ['80', '80 Felder']];

  // ---------- Eigenes Fenster, falls der Basescanner fehlt ----------
  let huelle, wurzel, tafel, knopf, kopf, tabelle, wahl = {};
  const el = (tag, text, stil) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (stil) n.style.cssText = stil; return n; };

  function auswahl(name, titel, werte) {
    const l = el('label', titel + ' '), s = el('select');
    for (const [w, t] of werte) { const o = el('option', t); o.value = w; s.append(o); }
    s.onchange = zeichnen; wahl[name] = s; l.append(s);
    return l;
  }

  function bild(l) {
    const c = el('canvas'), g = 7; c.width = B * g; c.height = H * g + 3;
    const z = c.getContext('2d');
    for (let r = 0; r < H; r++) for (let s = 0; s < B; s++) {
      z.fillStyle = FARBE[l[r * B + s]]; z.fillRect(s * g, r * g + (r >= BASIS ? 3 : 0), g - 1, g - 1);
    }
    c.title = 'Oben Basis, unten Verteidigung. Grün Tiberium, blau Kristall.';
    return c;
  }

  function fensterBauen() {
    huelle = el('div', null, 'position:fixed;left:8px;bottom:8px;z-index:2147483000;display:none');
    huelle.id = 'layout-gedaechtnis';
    wurzel = huelle.attachShadow({ mode: 'open' });
    wurzel.append(el('style', `
      *{box-sizing:border-box;font:12px/1.4 Arial,sans-serif}
      button,select{background:#26352b;color:#e6f0e6;border:1px solid #5d7a64;border-radius:3px;padding:3px 8px;cursor:pointer}
      #tafel{background:#141c17;color:#e6f0e6;border:1px solid #5d7a64;border-radius:4px;padding:8px;margin-bottom:6px;width:640px;max-width:95vw}
      .leiste{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0;align-items:center}
      .liste{max-height:55vh;overflow:auto} table{border-collapse:collapse;width:100%}
      th,td{padding:4px 6px;text-align:left;border-top:1px solid #33433a;vertical-align:top} th{position:sticky;top:0;background:#141c17}
      .warn{color:#ffc36b} .klein{color:#a9bbad}`));
    tafel = el('div'); tafel.id = 'tafel'; tafel.hidden = true;
    kopf = el('div');
    const filter = el('div'); filter.className = 'leiste';
    filter.append(
      auswahl('feld', 'Felder', FELDER),
      auswahl('sort', 'Sortieren', [['t', 'Tiberium'], ['k', 'Kristall'], ['g', 'gemischt'], ['weit', 'Entfernung'], ['neu', 'zuletzt gesehen']]),
      auswahl('umkreis', 'Umkreis', UMKREIS));
    const taste = el('div'); taste.className = 'leiste';
    const aus = el('button', 'Sichern in Datei'); aus.onclick = sichern;
    const ein = el('button', 'Datei einlesen');
    ein.onclick = dateiWaehlen;
    taste.append(aus, ein);
    tabelle = el('div'); tabelle.className = 'liste';
    tafel.append(kopf, filter, tabelle, taste);
    knopf = el('button', 'Layouts'); knopf.id = 'knopf';
    knopf.onclick = () => { tafel.hidden = !tafel.hidden; zeichnen(); };
    wurzel.append(tafel, knopf);
    for (const art of ['mousedown', 'mouseup', 'click', 'dblclick', 'wheel', 'mousemove', 'keydown', 'keyup', 'contextmenu', 'pointerdown', 'pointerup'])
      huelle.addEventListener(art, (ev) => ev.stopPropagation());
    document.body.append(huelle);
  }

  function zeichnen() {
    if (scanner) { scannerZeichnen(); return; }
    if (!knopf) return;
    knopf.textContent = geladen ? `Layouts (${eintraege.size})` : 'Layouts …';
    knopf.className = stoerung ? 'warn' : '';
    if (tafel.hidden) return;
    const basis = main().get_Cities().get_CurrentOwnCity();
    const sort = wahl.sort.value, zeilen = auswaehlen(wahl.feld.value, wahl.umkreis.value, basis);
    zeilen.sort((a, b) => (sort === 'weit' ? 0 : sort === 'neu' ? b.e.t - a.e.t : besser(a.n[sort], b.n[sort])) || a.w - b.w);
    kopf.replaceChildren(el('b', `Layout-Gedächtnis, Welt ${welt}: ${eintraege.size} gespeichert, ${zeilen.length} in der Auswahl`));
    if (stoerung) { const d = el('div', stoerung); d.className = 'warn'; kopf.append(d); }
    if (meldung) kopf.append(el('div', meldung));
    const h = el('div', 'Freie Felder mit 7+ | 6 | 5 | 4 Nachbarn der jeweiligen Sorte. „Leer“ gilt nur für Gebiete, die das Spiel gerade geladen hat.'); h.className = 'klein'; kopf.append(h);
    const t = el('table'), k = el('tr');
    for (const s of ['Ort', 'Layout', 'Bewertung', 'Zustand', '']) k.append(el('th', s));
    t.append(k);
    for (const { e, w, z, n } of zeilen.slice(0, 100)) {
      const r = el('tr'), a = el('td', ort(e)), b = el('td'), c = el('td'), d = el('td', z), g = el('td');
      a.append(el('div', w.toFixed(1) + ' entfernt'));
      b.append(bild(e.l));
      c.append(el('div', 'Tiberium ' + n.t.join(' | ')), el('div', 'Kristall ' + n.k.join(' | ')), el('div', 'gemischt ' + n.g.join(' | ')));
      const seit = el('div', 'gesehen ' + new Date(e.t).toLocaleDateString('de-DE')); seit.className = 'klein'; d.append(seit);
      if (e.f) { const u = el('div', 'unsicher: Hier stand danach eine Spielerbasis.'); u.className = 'warn'; d.append(u); }
      const zeig = el('button', 'Zeigen'); zeig.title = 'Weltkarte auf diese Stelle rücken';
      zeig.onclick = () => zeigen(e.x, e.y);
      g.append(zeig); r.append(a, b, c, d, g); t.append(r);
    }
    const oben = tabelle.scrollTop;
    tabelle.replaceChildren(t);
    if (zeilen.length > 100) tabelle.append(el('div', 'Es werden die ersten 100 gezeigt.'));
    tabelle.scrollTop = oben;
  }

  // ---------- Ansicht im Fenster des Basescanners ----------
  // Die Teile werden erst im laufenden Spiel eingehängt. Die Dateien des
  // Scanners bleiben unverändert, darum übersteht das auch seine Updates.
  const SPALTE = { ort: 0, weit: 1, feld: 2, kri: 3, tib: 4, kraft: 5, t: 6, k: 7, g: 8, seit: 9, hinweis: 10 };
  const BILDER = 60;

  function scannerEinbauen() {
    let teile = [];
    try {
      const klasse = window.Addons && window.Addons.BaseScannerGUI;
      if (!klasse || typeof qx === 'undefined') return false;
      const g = klasse.getInstance(), W = qx.ui.core.Widget;
      // ZF: Leiste, ZN: Tabelle, ZD: Knopf „Layouts holen“
      if (![g.ZF, g.ZN, g.ZD].every((w) => w instanceof W) || g.indexOf(g.ZN) < 0 || g.ZF.indexOf(g.ZD) < 0) return false;

      const s = { g, offen: false, bilder: false, stand: '' };
      s.knopf = new qx.ui.form.Button('Layout-Gedächtnis').set({ minWidth: 170, height: 25, margin: 5 });
      s.knopf.addListener('execute', () => umschalten(!s.offen));
      s.ansicht = new qx.ui.container.Composite(new qx.ui.layout.VBox(3));
      s.ansicht.exclude();
      s.ansicht.add(leisteBauen(s));
      const mitte = new qx.ui.container.Composite(new qx.ui.layout.HBox(8));
      tabelleBauen(s);
      s.vorschau = new qx.ui.basic.Label('').set({ rich: true, alignY: 'top' });
      s.rolle = new qx.ui.container.Scroll().set({ width: 200, minWidth: 200 });
      s.rolle.add(s.vorschau);
      s.galerie = new qx.ui.container.Composite(new qx.ui.layout.Flow(6, 6));
      s.galerieRolle = new qx.ui.container.Scroll();
      s.galerieRolle.add(s.galerie);
      s.galerieRolle.exclude();
      mitte.add(s.tabelle, { flex: 1 });
      mitte.add(s.rolle);
      mitte.add(s.galerieRolle, { flex: 1 });
      s.ansicht.add(mitte, { flex: 1 });

      s.hinweis = new qx.ui.basic.Label('').set({ textColor: 'white', margin: 5, marginTop: 9 });

      teile = [[g.ZF, s.knopf], [g.ZF, s.hinweis], [g, s.ansicht]];
      g.ZF.addAfter(s.knopf, g.ZD);
      g.ZF.addAfter(s.hinweis, s.knopf);
      g.addAfter(s.ansicht, g.ZN, { flex: 1 });
      // Wer einen Scan startet, will dessen Tabelle sehen.
      if (g.ZG instanceof W) g.ZG.addListener('execute', () => umschalten(false));
      if (g.ZC instanceof W) g.ZC.addListener('changeSelection', () => zeichnen());
      if (g.ZJ instanceof W) g.ZJ.addListener('changeSelection', () => zeichnen());
      g.addListener('appear', () => zeichnen());

      try { reichweiteEinbauen(s); } catch (f) { console.debug('Layout-Gedächtnis, Reichweite:', f); }
      scanner = s;
      huelle.style.display = 'none';
      zeichnen();
      return true;
    } catch (f) {
      console.debug('Layout-Gedächtnis, Basescanner:', f);
      scanner = null;
      for (const [eltern, kind] of teile) try { if (eltern.indexOf(kind) >= 0) eltern.remove(kind); } catch (_) { /* schon weg */ }
      return false;
    }
  }

  function umschalten(offen) {
    const s = scanner;
    if (!s || s.offen === offen) return;
    s.offen = offen;
    s.g.ZN[offen ? 'exclude' : 'show']();
    s.ansicht[offen ? 'show' : 'exclude']();
    zeichnen();
  }

  function leisteBauen(s) {
    const leiste = new qx.ui.container.Composite(new qx.ui.layout.Flow());
    const wahlfeld = (werte, breite) => {
      const f = new qx.ui.form.SelectBox().set({ width: breite, height: 25, margin: 5 });
      for (const [w, t] of werte) f.add(new qx.ui.form.ListItem(t, null, w));
      f.addListener('changeSelection', () => zeichnen());
      leiste.add(f);
      return f;
    };
    const taste = (text, tun) => {
      const b = new qx.ui.form.Button(text).set({ minWidth: 100, height: 25, margin: 5 });
      b.addListener('execute', tun);
      leiste.add(b);
      return b;
    };
    s.feld = wahlfeld(FELDER, 150);
    s.umkreis = wahlfeld(UMKREIS, 150);
    s.art = taste('Als Bilder', () => {
      s.bilder = !s.bilder;
      s.art.setLabel(s.bilder ? 'Als Liste' : 'Als Bilder');
      for (const w of [s.tabelle, s.rolle]) w[s.bilder ? 'exclude' : 'show']();
      s.galerieRolle[s.bilder ? 'show' : 'exclude']();
      zeichnen();
    });
    taste('Sichern', sichern);
    taste('Einlesen', dateiWaehlen);
    s.info = new qx.ui.basic.Label('').set({ textColor: 'white', margin: 5, marginTop: 9 });
    leiste.add(s.info);
    return leiste;
  }

  function tabelleBauen(s) {
    // Überschriften aus dem Scanner übernehmen, damit Sprache und Namen passen.
    const name = (nr, sonst) => { try { return String(s.g.ZL.getColumnName(nr) || sonst); } catch (f) { return sonst; } };
    const modell = new qx.ui.table.model.Simple();
    modell.setColumns([name(3, 'Ort'), 'Entfernung', 'Feld', 'Kristallfelder', 'Tiberiumfelder', name(20, 'Kraftwerk 8'),
      name(21, 'Tiberium 7|6|5|4'), name(22, 'Kristall 7|6|5|4'), name(23, 'Gemischt 7|6|5|4'), 'Gesehen', 'Hinweis']);
    const reihe = (z) => String(z).split(' | ').map(Number);
    const tag = (z) => z.split('.').reverse().join('');
    const nach = (spalte, vergleich) => modell.setSortMethods(spalte, {
      ascending: (a, b) => vergleich(a[spalte], b[spalte]) || a[SPALTE.weit] - b[SPALTE.weit],
      descending: (a, b) => vergleich(b[spalte], a[spalte]) || a[SPALTE.weit] - b[SPALTE.weit],
    });
    for (const c of [SPALTE.t, SPALTE.k, SPALTE.g]) nach(c, (a, b) => besser(reihe(b), reihe(a)));
    for (const c of [SPALTE.kri, SPALTE.tib, SPALTE.kraft]) nach(c, (a, b) => a - b);
    nach(SPALTE.seit, (a, b) => (tag(a) < tag(b) ? -1 : tag(a) > tag(b) ? 1 : 0));

    const t = new qx.ui.table.Table(modell);
    t.setColumnVisibilityButtonVisible(false);
    t.setStatusBarVisible(false);
    if (window.AIORowR) t.setDataRowRenderer(new window.AIORowR(t));
    [70, 80, 110, 30, 30, 70, 110, 110, 150, 80, 220].forEach((b, i) => t.setColumnWidth(i, b));
    const spalten = t.getTableColumnModel();
    const farbig = () => new qx.ui.table.cellrenderer.Conditional();
    for (const c of [SPALTE.t, SPALTE.k, SPALTE.g]) {
      const f = farbig();
      f.addRegex('^0 \\| 0 \\| 0 \\| ', null, '#0a6ba4', null, '700', null);
      f.addRegex('^(?!0 \\| 0 \\| 0 )', null, '#DD0022', null, '700', null);
      spalten.setDataCellRenderer(c, f);
    }
    const kraft = farbig();
    kraft.addNumericCondition('>', 1, null, '#DD0022', null, '700', null);
    kraft.addNumericCondition('<=', 1, null, '#0a6ba4', null, '700', null);
    spalten.setDataCellRenderer(SPALTE.kraft, kraft);
    for (const [spalte, sorte] of [[SPALTE.kri, 'Crystal'], [SPALTE.tib, 'Tiberium']]) {
      const b = symbol(sorte);
      if (b) spalten.setHeaderCellRenderer(spalte, new qx.ui.table.headerrenderer.Icon(b, modell.getColumnName(spalte)));
    }
    t.getSelectionModel().addListener('changeSelection', () => vorschauZeigen(s));
    const zurKarte = (ev) => { const z = modell.getRowData(ev.getRow()); if (z) zeigen(...z[SPALTE.ort].split(':').map(Number)); };
    // Neuere Spielfassungen melden „cellDbltap“, ältere „cellDblclick“.
    t.addListener(qx.Class.supportsEvent(qx.ui.table.Table, 'cellDbltap') ? 'cellDbltap' : 'cellDblclick', zurKarte);
    s.modell = modell; s.tabelle = t;
    modell.sortByColumn(SPALTE.t, false);
  }

  function symbol(sorte) {
    try { const M = window.MaelstromTools; return M.Base.getInstance().images[M.Statics[sorte]] || ''; } catch (f) { return ''; }
  }

  // Dasselbe Raster wie im Fenster „Layouts“ des Scanners. Der Titel besteht nur aus Zahlen und eigenen Worten.
  function raster(e, titel, mitVerteidigung) {
    const bilder = { [KRISTALL]: symbol('Crystal'), [TIBERIUM]: symbol('Tiberium') };
    const zelle = (c) => {
      const b = bilder[c];
      return b ? `<td><img width="14" height="14" style="display:block" src="${qx.bom.String.escape(b)}"></td>`
        : `<td><div style="width:14px;height:14px;${c === '0' ? '' : 'background:' + FARBE[c]}"></div></td>`;
    };
    const teil = (von, bis) => { let h = ''; for (let r = von; r < bis; r++) h += '<tr>' + [...e.l.slice(r * B, r * B + B)].map(zelle).join('') + '</tr>'; return h; };
    const kopfzeile = (text) => `<tr><td colspan="${B}" style="text-align:center"><font color="#FFF">${text}</font></td></tr>`;
    return '<table border="2" cellspacing="0" cellpadding="0" style="border-color:#808080;background:#303030">'
      + kopfzeile(titel) + teil(0, BASIS) + (mitVerteidigung ? kopfzeile('Verteidigung') + teil(BASIS, H) : '') + '</table>';
  }

  function vorschauZeigen(s) {
    let ortNr = null;
    s.tabelle.getSelectionModel().iterateSelection((i) => { const z = s.modell.getRowData(i); if (z) ortNr = z[SPALTE.ort]; });
    const e = ortNr && eintraege.get(ortNr);
    s.gewaehlt = e ? ortNr : null;
    s.vorschau.setValue(e ? raster(e, ortNr, true) : '<font color="#FFF">Zeile anklicken, um das Layout zu sehen. Doppelklick zeigt die Stelle auf der Weltkarte.</font>');
  }

  function scannerZeichnen() {
    const s = scanner;
    s.knopf.setLabel(s.offen ? 'Zurück zum Scan' : geladen ? `Layout-Gedächtnis (${eintraege.size})` : 'Layout-Gedächtnis …');
    s.knopf.setToolTipText(stoerung || 'Layouts, die das Spiel schon einmal geladen hatte, auch auf inzwischen leeren Feldern');
    // resetTextColor statt null: null überschreibt die Schriftfarbe des Spiels.
    if (stoerung) s.knopf.setTextColor('#FFC36B'); else s.knopf.resetTextColor();
    if (!s.offen || !s.g.isVisible()) return;

    const wert = (f) => f.getSelection()[0].getModel();
    let basis = null;
    try { basis = s.g.ZC.getSelection()[0].getModel(); } catch (f) { /* keine Auswahl */ }
    if (!basis || typeof basis.get_PosX !== 'function') basis = main().get_Cities().get_CurrentOwnCity();
    // Die Auswahl „7 Tiberium 5 Kristalle“ des Scanners gilt auch hier.
    let sorte = 0;
    try { sorte = Number(wert(s.g.ZJ)) || 0; } catch (f) { /* Auswahl fehlt */ }
    const treffer = auswaehlen(wert(s.feld), wert(s.umkreis), basis).filter((r) => !sorte || r.n.tib === sorte);
    s.info.setValue(stoerung || meldung || `${treffer.length} von ${eintraege.size} Layouts`
      + (s.bilder && treffer.length > BILDER ? `, die besten ${BILDER} als Bild` : ''));

    // Nur bei Änderungen neu füllen, sonst springt die Liste beim Lesen.
    const stand = [s.bilder, ...treffer.map((r) => [ort(r.e), r.w, r.z, r.e.l, r.e.t, r.e.f])].join();
    if (stand === s.stand) return;
    s.stand = stand;
    if (s.bilder) {
      treffer.sort((a, b) => besser(a.n.t, b.n.t) || a.w - b.w);
      for (const alt of s.galerie.removeAll() || []) alt.destroy();
      for (const { e, z } of treffer.slice(0, BILDER)) {
        const b = new qx.ui.basic.Label(raster(e, z === 'leer' ? ort(e) : `${ort(e)} ${z}`, false)).set({ rich: true, cursor: 'pointer', toolTipText: 'Auf der Weltkarte zeigen' });
        b.addListener('click', () => zeigen(e.x, e.y));
        s.galerie.add(b);
      }
      return;
    }
    const spalte = s.modell.getSortColumnIndex(), auf = s.modell.isSortAscending(), gewaehlt = s.gewaehlt;
    s.modell.setData(treffer.map(({ e, w, z, n }) => [ort(e), Math.round(w * 10) / 10, z, n.kri, n.tib, n.kraft,
      n.t.join(' | '), n.k.join(' | '), n.g.join(' | '), new Date(e.t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      e.f ? 'unsicher, hier stand danach eine Spielerbasis' : '']));
    if (spalte >= 0) s.modell.sortByColumn(spalte, auf);
    const auswahlModell = s.tabelle.getSelectionModel();
    auswahlModell.resetSelection();
    for (let i = 0; gewaehlt && i < s.modell.getRowCount(); i++) if (s.modell.getRowData(i)[SPALTE.ort] === gewaehlt) { auswahlModell.setSelectionInterval(i, i); break; }
    vorschauZeigen(s);
  }

  // ---------- Größere Reichweite für den Scan ----------
  // Der Scanner hat zwei Grenzen: die Auswahl endet bei 41 Kommandopunkten, und
  // gesucht wird nur in Angriffsreichweite. Hier kommen größere Werte dazu.
  // Takt und Abfragen bleiben die des Scanners.
  const WEITER = [50, 60, 70, 85, 100, 130, 160, 190, 250, 310];

  function radiusFuer(kp) {
    let grund = 10, jeFeld = 3;
    try {
      const v = main().get_Server(), a = v.get_CombatCostMinimum(), b = v.get_CombatCostPerFieldOutsideTerritory();
      if (a >= 0 && b > 0) { grund = a; jeFeld = b; }
    } catch (f) { /* übliche Werte */ }
    return Math.min(100, Math.max(reichweite(), (kp - grund) / jeFeld));
  }

  function reichweiteEinbauen(s) {
    const g = s.g, W = qx.ui.core.Widget;
    if (![g.ZQ, g.ZC, g.ZG].every((w) => w instanceof W) || typeof g.FJ !== 'function' || typeof g.FP !== 'function') return;
    const gespeichert = Number(window.Addons.LocalStorage.getserver('Basescanner_Cplimiter', 25));
    const groesster = Math.max(...g.ZQ.getChildren().map((k) => Number(k.getModel())));
    g.ZQ.setWidth(125);
    for (const kp of WEITER.filter((k) => k > groesster)) {
      const eintrag = new qx.ui.form.ListItem(`${kp} (${Math.floor(radiusFuer(kp))} Felder)`, null, kp);
      g.ZQ.add(eintrag);
      if (kp === gespeichert) g.ZQ.setSelection([eintrag]);
    }
    s.lauf = 0;
    const suchen = g.FJ;
    g.FJ = function () {
      const kp = Number(g.ZQ.getSelection()[0].getModel()), lauf = ++s.lauf;
      s.start = 0;
      if (kp <= groesster) { s.hinweis.setValue(''); return suchen.apply(g, arguments); }
      weitSuchen(s, suchen, kp, lauf).catch((f) => {
        console.debug('Layout-Gedächtnis, Reichweite:', f);
        s.hinweis.setValue('Der große Umkreis ging nicht. Bitte höchstens 41 wählen.');
        g.FN();
      });
    };
  }

  async function weitSuchen(s, suchen, kp, lauf) {
    const g = s.g, basis = g.ZC.getSelection()[0].getModel(), bx = basis.get_PosX(), by = basis.get_PosY();
    const radius = radiusFuer(kp), welt_ = main().get_World(), server = main().get_Server(), S = 32;
    const abgebrochen = () => lauf !== s.lauf || !g.isVisible()
      || g.ZC.getSelection()[0].getModel() !== basis || Number(g.ZQ.getSelection()[0].getModel()) !== kp;
    const teile = [];
    fern.clear();
    const breite = welt_.get_WorldWidth(), hoehe = welt_.get_WorldHeight();
    const felder = (t, tun) => {
      for (let y = t.y; y < t.y + S; y++) for (let x = t.x; x < t.x + S; x++) if (x < breite && y < hoehe && Math.hypot(x - bx, y - by) <= radius) tun(x, y);
    };
    const unten = (z) => Math.max(0, Math.floor((z - radius) / S) * S);
    for (let y = unten(by); y <= by + radius; y += S) for (let x = unten(bx); x <= bx + radius; x += S) {
      let n = 0;
      felder({ x, y }, () => n++);
      if (n) teile.push({ x, y, da: false });
    }
    const einsammeln = () => {
      for (const t of teile) if (!t.da && welt_.GetWorldSectorByCoords(t.x, t.y)) {
        t.da = true;
        felder(t, (x, y) => { const o = welt_.GetObjectFromPosition(x, y); if (o) fern.set(x + ':' + y, o); });
      }
    };
    const karteAuf = (x, y) => { const v = ClientLib.Vis.VisMain.GetInstance(); v.CenterGridPosition(x, y); v.Update(); v.ViewUpdate(); };

    // Das Spiel lädt nur Kartenteile rund um den Ausschnitt. Fehlende werden wie
    // beim Schieben der Karte nacheinander angesehen, danach geht es zurück.
    einsammeln();
    let bewegt = false;
    for (const t of teile) {
      if (t.da) continue;
      s.hinweis.setValue(`Karte wird geladen, Teil ${teile.filter((k) => k.da).length + 1} von ${teile.length}`);
      karteAuf(Math.min(t.x + S / 2, breite - 1), Math.min(t.y + S / 2, hoehe - 1));
      bewegt = true;
      for (let i = 0; i < 16 && !t.da; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (abgebrochen()) break;
        einsammeln();
      }
      if (abgebrochen()) break;
    }
    if (bewegt) karteAuf(bx, by);
    if (abgebrochen()) { if (lauf === s.lauf) { s.hinweis.setValue(''); g.FN(); } return; }

    // Nur während dieser einen Suche gilt der größere Umkreis. Das Spiel selbst
    // prüft Angriffe mit seinem eigenen Wert und merkt davon nichts.
    const eigen = (o, name, neu) => {
      const alt = Object.getOwnPropertyDescriptor(o, name);
      o[name] = neu;
      return () => { if (alt) Object.defineProperty(o, name, alt); else delete o[name]; };
    };
    const lesenAn = welt_.GetObjectFromPosition;
    const zurueck = [
      eigen(server, 'get_MaxAttackDistance', () => radius),
      eigen(welt_, 'GetObjectFromPosition', (x, y) => lesenAn.call(welt_, x, y) || fern.get(x + ':' + y) || null),
    ];
    try { suchen.call(g); } finally { zurueck.forEach((z) => z()); }
    s.fehlt = teile.filter((t) => !t.da).length;
    s.start = Date.now();
    s.offenAnfang = offeneZiele(g);
    fortschritt(s);
  }

  const offeneZiele = (g) => (g.ZE || []).filter((z) => z[1] === -1).length;

  function fortschritt(s) {
    if (!s.start) return;
    const rest = offeneZiele(s.g), fertig = s.offenAnfang - rest;
    const teil = s.fehlt ? ` ${s.fehlt} Kartenteile fehlen, bitte die Weltkarte öffnen und neu scannen.` : '';
    let text = `${(s.g.ZE || []).length} Ziele.`;
    if (rest && fertig >= 5) text = `Noch ${rest} Ziele, etwa ${Math.max(1, Math.round((Date.now() - s.start) / fertig * rest / 60000))} min.`;
    else if (rest) text = `Noch ${rest} Ziele.`;
    s.hinweis.setValue(text + teil);
    if (!rest) s.start = 0;
  }

  // ---------- Gespeicherte Ziele des Kampfsimulators auf der Karte ----------
  // TACS färbt nach dem Speichern höchstens ein Namensschild und zeichnet die
  // Karte nicht neu. Hier werden Lager und Namensschild jedes gespeicherten
  // Ziels gelb, egal welche eigene Basis gerade gewählt ist. Gelesen wird nur,
  // was TACS ablegt.
  const ziele = { text: null, liste: new Set(), marken: new Map(), ebene: null, zuletzt: 0 };

  function zieleLesen() {
    const aus = localStorage.getItem('ta_sim_marksavedtargets') === 'false';   // Häkchen in den Optionen von TACS
    const text = aus ? '' : localStorage.getItem('ta_sim_layouts') || '';
    const eigene = main().get_Cities().get_AllCities().d, stand = text + '|' + Object.keys(eigene).join();
    if (stand === ziele.text) return false;
    ziele.text = stand;
    ziele.liste.clear();
    const alle = text ? JSON.parse(text) : {};
    for (const ziel of Object.keys(alle)) {
      // Nur eigene Basen dieser Welt: Der Speicher gilt für alle Welten des Servers.
      if (Object.keys(alle[ziel] || {}).some((b) => eigene[b] && Object.keys(alle[ziel][b] || {}).length)) ziele.liste.add(ziel);
    }
    return true;
  }

  function ebeneBauen() {
    const app = qx.core.Init.getApplication(), ebene = new qx.ui.core.Widget();
    ebene.getContentElement().setStyles({ 'pointer-events': 'none', overflowX: 'hidden', overflowY: 'hidden' });
    // Direkt über der Karte, unter allen Fenstern des Spiels.
    app.getDesktop().addAfter(ebene, app.getBackgroundArea(), { left: 0, top: 0, right: 0, bottom: 0 });
    ziele.ebene = ebene;
    if (!document.getElementById('lg-ziele')) {
      const stil = el('style', `
        .lg-ziel{position:absolute;pointer-events:none;font-family:Verdana,Arial,sans-serif;color:#1a1400;text-align:center;white-space:nowrap}
        .lg-ziel i{position:absolute;left:14%;top:12%;width:75%;height:84%;background:rgba(214,176,40,.26);
          backdrop-filter:grayscale(.85) sepia(1) saturate(4) hue-rotate(6deg) brightness(1.12);
          -webkit-mask-image:radial-gradient(closest-side,#000 62%,transparent);mask-image:radial-gradient(closest-side,#000 62%,transparent)}
        .lg-ziel span{position:absolute;left:51.5%;top:82.5%;transform:translateX(-50%);box-sizing:border-box;min-width:58%;max-width:102%;
          min-height:44%;padding:0 4%;background:linear-gradient(#d8b93e,#bd9b2a);clip-path:polygon(3% 0,97% 0,100% 5%,100% 58%,82% 100%,18% 100%,0 58%,0 5%)}
        .lg-ziel b,.lg-ziel small{display:block;overflow:hidden;text-overflow:ellipsis;font-size:1em;line-height:1.3}
        .lg-ziel small{font-size:.85em}`);
      stil.id = 'lg-ziele';
      document.head.append(stil);
    }
  }

  const aufKarte = () => ClientLib.Vis.VisMain.GetInstance().get_Mode() === ClientLib.Vis.Mode.Region;

  // Sucht im sichtbaren Ausschnitt nach gespeicherten Zielen.
  function zieleSuchen() {
    const R = ClientLib.Vis.VisMain.GetInstance().get_Region(), b = R.get_GridWidth(), h = R.get_GridHeight(), zoom = R.get_ZoomFactor();
    const x0 = Math.max(0, Math.floor(R.get_PosX() / b)), y0 = Math.max(0, Math.floor(R.get_PosY() / h));
    const x1 = Math.ceil((R.get_PosX() + R.get_ViewWidth() / zoom) / b), y1 = Math.ceil((R.get_PosY() + R.get_ViewHeight() / zoom) / h);
    const gefunden = new Set();
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = R.GetObjectFromPosition(x * b, y * h);
      if (!o || typeof o.get_Id !== 'function') continue;
      const nr_ = String(o.get_Id());
      if (!ziele.liste.has(nr_) || ['leer', 'Ruine'].includes(zustand({ x, y }))) continue;   // schon zerstört
      gefunden.add(nr_);
      let m = ziele.marken.get(nr_);
      if (!m) {
        m = { rahmen: el('div'), schild: el('span'), text: '' };
        m.rahmen.className = 'lg-ziel';
        m.rahmen.append(el('i'), m.schild);
        ziele.marken.set(nr_, m);
      }
      m.x = x; m.y = y;
      // Dieselben Zeilen wie auf dem Schild des Spiels: Name, bei Spielern der Besitzer, Stufe.
      const wert = (f) => typeof o[f] === 'function' ? o[f]() : '';
      const zeilen = [wert('get_Name'), wert('get_PlayerId') > 0 ? wert('get_PlayerName') : '', 'Lvl ' + Math.floor(wert('get_BaseLevel') || 0)].filter(Boolean);
      if (m.text !== zeilen.join('|')) {
        m.text = zeilen.join('|');
        m.schild.replaceChildren(...zeilen.map((z, i) => el(i ? 'small' : 'b', z)));
      }
    }
    for (const [nr_, m] of ziele.marken) if (!gefunden.has(nr_)) { m.rahmen.remove(); ziele.marken.delete(nr_); }
  }

  // Läuft je Bild mit, damit die Markierungen beim Schieben und Zoomen auf dem Feld bleiben.
  function zieleZeichnen() {
    try {
      const boden = ziele.ebene && ziele.ebene.getContentElement().getDomElement();
      if (boden && ziele.marken.size) {
        const V = ClientLib.Vis.VisMain.GetInstance(), sichtbar = aufKarte();
        const R = V.get_Region(), b = R.get_GridWidth(), h = R.get_GridHeight(), zoom = R.get_ZoomFactor();
        for (const m of ziele.marken.values()) {
          if (m.rahmen.parentNode !== boden) boden.append(m.rahmen);
          const s = m.rahmen.style, lage = [V.ScreenPosFromWorldPosX(m.x * b), V.ScreenPosFromWorldPosY(m.y * h), b * zoom, h * zoom].map(Math.round);
          const stand = sichtbar + ':' + lage.join();
          if (stand === m.stand) continue;
          m.stand = stand;
          s.display = sichtbar ? '' : 'none';
          [s.left, s.top, s.width, s.height] = lage.map((z) => z + 'px');
          s.fontSize = lage[3] * 0.17 + 'px';
        }
      }
    } catch (f) { console.debug('Layout-Gedächtnis, Ziele:', f); }
    requestAnimationFrame(zieleZeichnen);
  }

  function zieleStarten() {
    setInterval(() => {
      try {
        const neu = zieleLesen();
        if (!neu && Date.now() - ziele.zuletzt < 1000) return;
        if (!aufKarte() || (!ziele.liste.size && !ziele.marken.size)) return;
        ziele.zuletzt = Date.now();
        if (!ziele.ebene) ebeneBauen();
        zieleSuchen();
      } catch (f) { console.debug('Layout-Gedächtnis, Ziele:', f); }
    }, 300);
    requestAnimationFrame(zieleZeichnen);
  }

  // ---------- Sicherung ----------
  function dateiWaehlen() {
    const datei = el('input'); datei.type = 'file'; datei.accept = '.json';
    datei.onchange = async () => { if (datei.files[0]) einlesen(await datei.files[0].text()); };
    datei.click();
  }

  function sichern() {
    const text = JSON.stringify({ art: 'layout-gedaechtnis', fassung: 1, welt, eintraege: [...eintraege.values()] });
    const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = `layouts-welt-${welt}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function einlesen(text) {
    try {
      const d = JSON.parse(text);
      if (d.art !== 'layout-gedaechtnis' || !Array.isArray(d.eintraege)) throw new Error('keine Sicherung des Layout-Gedächtnisses');
      if (d.welt !== welt) throw new Error(`Datei gehört zu Welt ${d.welt}, offen ist Welt ${welt}`);
      let n = 0;
      for (const r of d.eintraege) {
        if (!r || !Number.isInteger(r.x) || !Number.isInteger(r.y) || r.x < 0 || r.y < 0 || r.x > 9999 || r.y > 9999 || !/^[0-7]{144}$/.test(r.l) || !(r.t > 0) || r.t > Date.now() + 864e5) continue;
        const e = { x: r.x, y: r.y, l: r.l, t: Math.floor(r.t), a: Number.isInteger(r.a) ? r.a : 0 };
        if (r.f > 0) e.f = Math.floor(r.f);
        if (uebernehmen(e)) { offen.set(ort(e), e); n++; }
      }
      meldung = `${n} Layouts übernommen.`;
    } catch (f) { meldung = 'Einlesen nicht möglich: ' + f.message; }
    abschicken(); zeichnen();
  }

  // ---------- Start ----------
  function bereit() {
    try {
      return typeof ClientLib !== 'undefined' && typeof webfrontend !== 'undefined' && document.body
        && main().get_Server().get_WorldId() > 0 && main().get_Player().get_Id() > 0 && main().get_Cities().get_CurrentOwnCity();
    } catch (f) { return false; }
  }

  const warten = setInterval(() => {
    if (!bereit()) return;
    clearInterval(warten);
    welt = main().get_Server().get_WorldId();
    const m = ClientLib.Data.WorldSector.prototype.SetDetails.toString().match(/\.([A-Z]{6})\s*===?\s*\$I\.[A-Z]{6}\.Destroyed/);
    zerstoertFeld = m && m[1];
    einhaengen(); fensterBauen(); zieleStarten();
    const holen = () => { if (!geladen) { an({ typ: 'laden' }); setTimeout(holen, 2000); } };
    holen();
    setInterval(() => { lesen(main().get_Cities().get_CurrentCity()); abschicken(); }, 500);
    setInterval(() => {
      spielerbasenPruefen();
      if (scanner) fortschritt(scanner);
      if (scanner || !tafel.matches(':hover')) zeichnen(); else knopf.textContent = `Layouts (${eintraege.size})`;
    }, 5000);
    // Der Basescanner startet nach uns. Kommt er nicht, erscheint das eigene Fenster.
    let versuche = 0;
    const suche = setInterval(() => {
      if (scannerEinbauen()) clearInterval(suche);
      else if (++versuche === 40) huelle.style.display = '';
    }, 1000);
  }, 1000);
})();
