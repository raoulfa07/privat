// Liest die Grok-Recherche "Textilausschreibungen Deutschland", zerlegt die Tabellen
// in strukturierte Datensätze und schreibt site/data.json.
// Aufruf: node textilausschreibungen/scrape.js
// Benötigt Playwright + Chromium (in Claude-Cloud-Sessions vorinstalliert).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const SOURCE = 'https://textilausschreibungen-deutschland-2ndf.pages.grok.bot/';
const OUT = path.join(__dirname, 'site', 'data.json');

async function readPage() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ locale: 'de-DE', viewport: { width: 1400, height: 1000 } });
    await page.goto(SOURCE, { waitUntil: 'networkidle', timeout: 90000 });
    let frame;
    for (let i = 0; i < 60 && !frame; i++) {
      frame = page.frames().find(f => f.url().includes('__cursor/frame'));
      if (frame) {
        const ok = await frame.evaluate(() => !!document.querySelector('[data-table-grid]')).catch(() => false);
        if (!ok) frame = null;
      }
      if (!frame) await page.waitForTimeout(1000);
    }
    if (!frame) throw new Error('Grok-Seite: keine Tabellen gefunden (Seite nicht geladen?)');
    return await frame.evaluate(() => {
      const txt = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
      const root = document.querySelector('#root') || document.body;
      const h1 = root.querySelector('h1');
      const intro = h1 && h1.nextElementSibling ? txt(h1.nextElementSibling) : '';
      const callouts = [];
      root.querySelectorAll('h1 ~ div').forEach(d => {
        if (d.querySelector('section')) return;
        const ps = d.querySelectorAll('p');
        if (ps.length >= 2) callouts.push({ title: txt(ps[0]), text: Array.from(ps).slice(1).map(txt).join('\n') });
      });
      const sections = Array.from(root.querySelectorAll('section')).map(sec => {
        const heading = txt(sec.querySelector('h2'));
        const grid = sec.querySelector('[data-table-grid]');
        if (!grid) return { heading, text: Array.from(sec.querySelectorAll('p')).map(txt).join('\n') };
        const headers = {};
        grid.querySelectorAll('[data-table-header]').forEach(h => { headers[h.dataset.tableCol] = txt(h); });
        const rows = {};
        grid.querySelectorAll('[data-table-row]').forEach(c => {
          const r = c.dataset.tableRow, col = c.dataset.tableCol;
          const a = c.querySelector('a[href]');
          (rows[r] = rows[r] || {})[headers[col] || col] = { text: txt(c), href: a ? a.href : null };
        });
        return { heading, rows: Object.keys(rows).sort((a, b) => a - b).map(k => rows[k]) };
      });
      return { intro, callouts, sections };
    });
  } finally {
    await browser.close();
  }
}

const PRAEFIX = {
  oberbekleidung: 'Uniform / Oberbekleidung', unterbekleidung: 'Hosen / Unterbekleidung',
  socken: 'Socken / Thermo', thermo: 'Socken / Thermo', schuhe: 'Schuhe', handschuhe: 'Handschuhe',
  taschen: 'Taschen', mützen: 'Kopfbedeckung', schutzwesten: 'Schutzwesten', bettwaren: 'Heimtextil / Bettwaren',
  schutzbekleidung: 'Schutzbekleidung / PSA', 'westen und zubehör': 'Schutzbekleidung / PSA',
  arbeitsbekleidung: 'Arbeits- und Schutzbekleidung', 'arbeits- und schutzbekleidung': 'Arbeits- und Schutzbekleidung',
  arbeitsschutzkleidung: 'Arbeits- und Schutzbekleidung', 'verwandte textilprodukte': 'Sonstiges',
};
const KATEGORIEN = [
  ['Schutzwesten', /schutzweste|ballistisch/i],
  ['Heimtextil / Bettwaren', /bettw|frottier|einweg-decke|matratze|handtuch/i],
  ['Schutzbekleidung / PSA', /schutzbekleidung|schutzkleidung|schutzausrüstung|psa|einsatzbekleidung/i],
  ['Uniform / Oberbekleidung', /kleidung|uniform|hemd|shirt/i],
  ['Handschuhe', /handschuh|handschutz/i],
  ['Taschen', /tasche|beutel/i],
  ['Schuhe', /schuh|stiefel/i],
];
function kategorie(produkt, titel) {
  const pre = produkt.includes(':') ? produkt.split(':')[0].trim().toLowerCase() : '';
  if (PRAEFIX[pre]) return PRAEFIX[pre];
  const s = produkt + ' ' + titel;
  for (const [k, re] of KATEGORIEN) if (re.test(s)) return k;
  return 'Sonstiges';
}
function parseFrist(raw) {
  const m = raw.match(/(\d{2})\.(\d{2})\.(\d{4})(?:[^\d]+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T${(m[4] || '23').padStart(2, '0')}:${m[5] || '59'}`;
}
function splitDot(s) {
  const i = s.indexOf(' · ');
  return i < 0 ? [s.trim(), ''] : [s.slice(0, i).trim(), s.slice(i + 3).trim()];
}
const norm = s => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, ' ').trim();

function toRecord(row, section) {
  const g = k => (row[k] ? row[k].text : '');
  const head = row['Ausschreibung (Original)'] || { text: '', href: null };
  const [mengeKlasse, mengeText] = splitDot(g('Menge (Richtgröße)'));
  const [passung, passungGrund] = splitDot(g('Passung'));
  const fristRaw = g('Frist (Europe/Berlin)');
  const produktion = g('Produktionsvorgabe');
  const produkt = g('Produktgruppe');
  const ted = (head.text.match(/TED\s+(\d+-\d{4})/) || [])[1] || null;
  const auftraggeber = g('Auftraggeber');
  const id = ted ? 'ted-' + ted : 'x-' + norm(head.text + ' ' + auftraggeber).slice(0, 80).replace(/ /g, '-');
  let quelle = 'Portal';
  if (head.href) { try { quelle = new URL(head.href).hostname.replace(/^www\./, ''); } catch (e) {} }
  return {
    id,
    titel: head.text,
    url: head.href,
    ted,
    quelle,
    auftraggeber,
    produktgruppe: produkt,
    kategorie: kategorie(produkt, head.text),
    enthaeltTextil: /^enthält Textil/i.test(produkt),
    mengeKlasse: ['groß', 'mittel', 'klein', 'offen'].includes(mengeKlasse.split(/[ /]/)[0]) ? mengeKlasse.split(/[ /]/)[0] : 'offen',
    menge: mengeText || g('Menge (Richtgröße)'),
    produktion,
    laenderausschluss: /LÄNDERAUSSCHLUSS/.test(produktion),
    herstellerVorgabe: /Hersteller vorgegeben/i.test(produktion),
    passung: passung || section,
    passungGrund,
    fristRaw,
    frist: parseFrist(fristRaw),
    teilnahmeantrag: /\(TA\)/.test(fristRaw),
    huerde: g('Hürde'),
  };
}

(async () => {
  const raw = await readPage();
  const tenders = [];
  const notes = [];
  for (const s of raw.sections) {
    if (s.rows) {
      const section = (s.heading.match(/Passung\s+(.+?)\s*\(\d+\)/) || [])[1] || s.heading;
      s.rows.forEach(r => tenders.push(toRecord(r, section)));
    } else notes.push({ titel: s.heading, text: s.text });
  }
  if (tenders.length === 0) throw new Error('Keine Ausschreibungen geparst, data.json bleibt unverändert');

  let prev = { tenders: [], history: {} };
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) {}
  const stand = (raw.intro.match(/Stand:\s*([^()]+?Uhr)/) || [])[1] || '';
  const now = new Date().toISOString();
  const history = prev.history || {};
  const prevIds = new Set((prev.tenders || []).map(t => t.id));
  const prevById = Object.fromEntries((prev.tenders || []).map(t => [t.id, t]));
  const sig = require('crypto').createHash('sha1')
    .update(JSON.stringify(tenders.map(t => [t.id, t.passung, t.passungGrund, t.fristRaw, t.menge, t.produktion, t.huerde])))
    .digest('hex');
  const isUpdate = stand !== prev.stand || sig !== prev.signatur;

  for (const t of tenders) {
    const h = history[t.id] || (history[t.id] = { ersterStand: stand, erstesMal: now });
    h.letzterStand = stand;
    const p = prevById[t.id];
    t.ersterStand = h.ersterStand;
    t.neu = isUpdate ? !prevIds.has(t.id) && (prev.tenders || []).length > 0 : !!(p && p.neu);
    t.aenderungen = [];
    if (p) {
      if (p.fristRaw !== t.fristRaw) t.aenderungen.push(`Frist: ${p.fristRaw} → ${t.fristRaw}`);
      if (p.passung !== t.passung) t.aenderungen.push(`Passung: ${p.passung} → ${t.passung}`);
      if (p.menge !== t.menge) t.aenderungen.push('Menge geändert');
      if (!isUpdate && p.aenderungen && p.aenderungen.length && !t.aenderungen.length) t.aenderungen = p.aenderungen;
    }
  }
  const ids = new Set(tenders.map(t => t.id));
  const entfernt = isUpdate
    ? (prev.tenders || []).filter(t => !ids.has(t.id)).map(t => ({ titel: t.titel, auftraggeber: t.auftraggeber, fristRaw: t.fristRaw }))
    : prev.entfernt || [];

  const out = {
    quelle: SOURCE,
    stand,
    signatur: sig,
    abgerufen: now,
    intro: raw.intro,
    schema: raw.callouts,
    notizen: notes,
    tenders,
    entfernt,
    history,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  const c = tenders.reduce((a, t) => ((a[t.passung] = (a[t.passung] || 0) + 1), a), {});
  console.log(`Stand ${stand}: ${tenders.length} Ausschreibungen`, c, `neu: ${tenders.filter(t => t.neu).length}, entfernt: ${entfernt.length}, update: ${isUpdate}`);
})().catch(e => { console.error(e.message); process.exit(1); });
