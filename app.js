const APP_VER = 'v28';
'use strict';

/* ============================================================
   المصحف — تطبيق سماع
   data.js: window.QURAN {surahs[], reciters[]}
   ============================================================ */

const $ = (s, r = document) => r.querySelector(s);
const Q = window.QURAN;
const SU = Q.surahs;
const RE = Q.reciters;
const AUDIO_CACHE = 'mushaf-audio-v1';
const LS_KEY = 'mushaf.v1';

/* ---------------- state ---------------- */
const DEFAULTS = { lastReciter: null, lastSurah: null, pos: {}, fav: [], queue: [], settings: { speed: 1, repeat: 'all', wifiOnly: true, dark: false, mushafSize: 27, wird: { on: false, at: '20:00', last: '' } } };
let st = loadState();

function loadState() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { raw = null; }
  const s = Object.assign({}, DEFAULTS, raw || {});
  s.pos = Object.assign({}, (raw && raw.pos) || {});
  s.settings = Object.assign({}, DEFAULTS.settings, (raw && raw.settings) || {});
  s.settings.wird = Object.assign({}, DEFAULTS.settings.wird, (s.settings && s.settings.wird) || {});
  if (!s.pos || typeof s.pos !== 'object') s.pos = {};
  if (!Array.isArray(s.fav)) s.fav = [];
  if (!Array.isArray(s.queue)) s.queue = [];
  return s;
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) {}
    try {
      caches.open('mushaf-meta').then(c =>
        c.put('./wird.json', new Response(JSON.stringify(st.settings.wird || {}), { headers: { 'Content-Type': 'application/json' } })));
    } catch (e) {}
  }, 300);
}

let curRec = null;        // reciter object
let curSurah = null;      // surah number
let pendingResume = false;
let pendingSeekTo = null;
let seekDragging = false;
const audio = $('#audio');

/* ---------------- helpers ---------------- */
const pad3 = n => String(n).padStart(3, '0');
const urlFor = (r, n) => r.base + pad3(n) + '.mp3';
const sizeOf = (r, n) => r.sizes[n - 1];
const recById = id => RE.find(r => r.id === id);

function fmtBytes(b) {
  if (!b || b < 0) return '0 م.ب';
  const mb = b / 1048576;
  if (mb < 1) return Math.round(b / 1024) + ' ك.ب';
  if (mb < 1000) return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' م.ب';
  return (mb / 1024).toFixed(mb / 1024 < 10 ? 2 : 1) + ' جيجا';
}
function fmtTime(t) {
  if (!isFinite(t) || t < 0) return '0:00';
  t = Math.floor(t);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

/* ---------------- downloads index ---------------- */
let dlSet = new Set();
async function scanDownloads() {
  if (!('caches' in window)) return;
  try {
    const c = await caches.open(AUDIO_CACHE);
    const keys = await c.keys();
    dlSet = new Set(keys.map(k => k.url));
  } catch (e) {}
}
const isDl = (r, n) => dlSet.has(urlFor(r, n));

/* ---------------- favourites + playlist ---------------- */
const keyOf = (r, n) => r.id + ':' + n;
const isFav = (r, n) => st.fav.indexOf(keyOf(r, n)) > -1;
function toggleFav(r, n) {
  const k = keyOf(r, n), i = st.fav.indexOf(k);
  if (i > -1) st.fav.splice(i, 1); else st.fav.push(k);
  save();
  if (view === 'favs') renderFavs();
  toast(i > -1 ? 'شيلناها من المفضلة' : 'اتحفظت في المفضلة');
}
const inQueue = (r, n) => st.queue.indexOf(keyOf(r, n)) > -1;
function toggleQueue(r, n) {
  const k = keyOf(r, n), i = st.queue.indexOf(k);
  if (i > -1) st.queue.splice(i, 1); else st.queue.push(k);
  save();
  if (view === 'favs') renderFavs();
  paintQBtn();
  toast(i > -1 ? 'شيلناها من قائمة التشغيل' : 'ضفناها لقائمة التشغيل');
}
function paintQBtn() {
  const b = $('#addQBtn');
  if (!b || !curRec || !curSurah) return;
  const on = inQueue(curRec, curSurah);
  b.textContent = on ? '✓ في القائمة' : '+ قائمة';
  b.classList.toggle('chip-solid', on);
}
function entryFromKey(k) {
  const p = String(k).split(':');
  const r = recById(p[0]);
  const n = +p[1];
  if (!r || !n || n < 1 || n > 114) return null;
  return { r: r, n: n };
}

/* ---------------- reciter list ---------------- */
function iconBook() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c-4 0-6.2 2.7-6.2 6.4V21h3.1v-11c0-2 1.3-3.5 3.1-3.5s3.1 1.5 3.1 3.5v11h3.1V9.4C18.2 5.7 16 3 12 3z"/></svg>';
}
function chev() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
}

function renderReciters() {
  const ul = $('#reciterList');
  ul.innerHTML = '';
  RE.forEach(r => {
    const btn = document.createElement('button');
    btn.className = 'rec';
    btn.type = 'button';
    btn.innerHTML =
      '<span class="av">' + iconBook() + '</span>' +
      '<span class="info"><b>' + r.name + '</b>' +
      '<span>' + r.style + '<i class="dot"></i>114 سورة<i class="dot"></i>' + fmtBytes(r.total) + '</span></span>' +
      '<span class="chev">' + chev() + '</span>';
    btn.addEventListener('click', () => openReciter(r));
    ul.appendChild(btn);
  });
}

function renderResume() {
  const box = $('#resumeCard');
  const r = st.lastReciter && recById(st.lastReciter);
  const n = st.lastSurah;
  if (!r || !n) { box.hidden = true; box.innerHTML = ''; return; }
  const at = (st.pos[r.id] && st.pos[r.id][n]) || 0;
  box.hidden = false;
  box.innerHTML =
    '<div class="resume"><div class="rt">' +
    '<small>كمّل وردي</small>' +
    '<strong>' + SU[n - 1].name + '</strong>' +
    '<span>' + r.name + ' · ' + r.style + (at > 2 ? ' · وقفت عند ' + fmtTime(at) : '') + '</span>' +
    '</div><button class="go" type="button" aria-label="تشغيل">' +
    '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg></button></div>';
  box.querySelector('.go').addEventListener('click', () => {
    pendingResume = true;
    startPlay(r, n);
  });
}

/* ---------------- surah list ---------------- */
function openReciter(r) {
  curRec = r;
  st.lastReciter = r.id;
  save();
  showView('surahs');
  renderSurahs();
  window.scrollTo(0, 0);
  try { history.pushState({ v: 'surahs', r: r.id }, ''); } catch (e) {}
}

function renderSurahs() {
  if (!curRec) return;
  $('#viewTitle').textContent = curRec.name;
  $('#viewSub').textContent = curRec.style;
  $('#rName').textContent = curRec.name;
  $('#rStyle').textContent = curRec.style;
  const doneCount = SU.filter(s => isDl(curRec, s.n)).length;
  $('#rMeta').textContent = '114 سورة · ' + fmtBytes(curRec.total) +
    (doneCount ? ' · محفوظ ' + doneCount + ' سورة' : '');

  const ul = $('#surahList');
  ul.innerHTML = '';
  SU.forEach(s => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'sr' + (curSurah === s.n && curRec ? ' cur' : '');
    row.setAttribute('role', 'button');
    row.tabIndex = 0;

    const no = document.createElement('span'); no.className = 'no'; no.textContent = s.n;
    const stt = document.createElement('span'); stt.className = 'st';
    stt.innerHTML = '<b>' + s.name + '</b><span>' + s.ayahs + ' آية · ' + s.place + ' · ' + fmtBytes(sizeOf(curRec, s.n)) + '</span>';
    const acts = document.createElement('span'); acts.className = 'acts';
    const fv = document.createElement('button');
    fv.type = 'button';
    fv.className = 'fav' + (isFav(curRec, s.n) ? ' on' : '');
    fv.dataset.n = s.n;
    fv.setAttribute('aria-label', 'حفظ في المفضلة');
    fv.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.6l2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.5-4.6 2.5.9-5.2L4.5 10l5.2-.8z"/></svg>';
    acts.appendChild(fv);
    const dl = document.createElement('button');
    dl.type = 'button'; dl.className = 'dl'; dl.dataset.n = s.n;
    acts.appendChild(dl);

    row.appendChild(no); row.appendChild(stt); row.appendChild(acts);
    li.appendChild(row);
    ul.appendChild(li);

    row.addEventListener('click', () => { pendingResume = true; startPlay(curRec, s.n); });
    row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pendingResume = true; startPlay(curRec, s.n); } });
    fv.addEventListener('click', e => {
      e.stopPropagation();
      toggleFav(curRec, s.n);
      fv.classList.toggle('on', isFav(curRec, s.n));
    });
    dl.addEventListener('click', e => {
      e.stopPropagation();
      const u = urlFor(curRec, s.n);
      if (ctrl[u]) { ctrl[u].abort(); return; }
      if (isDl(curRec, s.n)) { removeSurah(curRec, s.n); return; }
      downloadOne(curRec, s.n);
    });
    paintDl(dl, curRec, s.n);
  });
  updateDlAllBtn();
}

function paintDl(btn, r, n) {
  const u = urlFor(r, n);
  if (isDl(r, n)) {
    btn.className = 'dl done';
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    btn.setAttribute('aria-label', 'محفوظة — اضغط للمسح');
  } else if (ctrl[u] && progress[u]) {
    const p = progress[u];
    const pc = p.total ? Math.min(99, Math.round(p.received / p.total * 100)) : 0;
    btn.className = 'dl busy';
    btn.innerHTML = '<span class="pct">' + pc + '%</span>';
    btn.setAttribute('aria-label', 'جاري التحميل — اضغط للإلغاء');
  } else {
    btn.className = 'dl';
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14"/></svg>';
    btn.setAttribute('aria-label', 'تحميل السورة');
  }
}
function repaintRow(n) {
  const btn = document.querySelector('.dl[data-n="' + n + '"]');
  if (btn && curRec) paintDl(btn, curRec, n);
}

/* ---------------- search ---------------- */
function normAr(s) {
  return String(s)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLowerCase()
    .trim();
}
let SURAH_START = null;   // global ayah index (0-based) where each surah starts
function surahAt(globalIdx) {
  if (!SURAH_START) {
    SURAH_START = [];
    let acc = 0;
    SU.forEach(s => { SURAH_START.push(acc); acc += s.ayahs; });
  }
  let found = { n: 1, a: globalIdx + 1 };
  for (let i = 0; i < SURAH_START.length; i++) {
    if (SURAH_START[i] <= globalIdx) found = { n: i + 1, a: globalIdx - SURAH_START[i] + 1 };
    else break;
  }
  return found;
}
function searchTargets(query) {
  const q = normAr(query);
  if (!q) return [];
  const out = [];
  const jm = q.match(/^(?:ال)?جز(?:ء|و)\s*(\d{1,2})$/);
  const J = TX.mushaf && TX.mushaf.j;
  if (jm && J) {
    const jn = +jm[1];
    const idx = J[jn - 1];
    if (jn >= 1 && jn <= 30 && idx != null) {
      const at = surahAt(idx);
      out.push({ kind: 'juz', juz: jn, n: at.n, a: at.a });
    }
  }
  SU.forEach(s => {
    const nm = normAr(s.name);
    if (nm.includes(q) || String(s.n) === q || nm.replace(/^ال/, '').includes(q.replace(/^ال/, ''))) {
      out.push({ kind: 'surah', n: s.n, a: 1 });
    }
  });
  return out.slice(0, 12);
}
function renderSearch() {
  const q = $('#q').value;
  const list = $('#qList');
  const has = !!(q && q.trim());
  $('#qClear').hidden = !has;
  $('#reciterList').hidden = has;
  $('#recH').hidden = has;
  $('#recNote').hidden = has;
  $('#resumeCard').hidden = has || $('#resumeCard').hidden;
  list.hidden = !has;
  if (!has) { list.innerHTML = ''; renderResume(); return; }
  const hits = searchTargets(q);
  list.innerHTML = '';
  if (!hits.length) {
    const li = document.createElement('li');
    li.innerHTML = '<div class="sr"><span class="st"><b>مفيش نتيجة</b><span class="qh">جرّب اسم السورة أو «جزء ١٥»</span></span></div>';
    list.appendChild(li); return;
  }
  hits.forEach(hit => {
    const s = SU[hit.n - 1];
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'sr'; row.setAttribute('role', 'button'); row.tabIndex = 0;
    const no = document.createElement('span'); no.className = 'no'; no.textContent = s.n;
    const stt = document.createElement('span'); stt.className = 'st';
    const title = hit.kind === 'juz' ? 'جزء ' + hit.juz : s.name;
    const sub = hit.kind === 'juz'
      ? 'يبدأ من ' + s.name + ' · آية ' + toArabicDigits(hit.a)
      : s.ayahs + ' آية · ' + s.place;
    stt.innerHTML = '<b>' + title + '</b><span class="qh">' + sub + '</span>';
    row.appendChild(no); row.appendChild(stt);
    li.appendChild(row); list.appendChild(li);
    row.addEventListener('click', () => {
      const r = recById(st.lastReciter) || RE[0];
      $('#q').value = ''; renderSearch();
      startPlay(r, hit.n);
    });
  });
}
$('#q').addEventListener('input', async () => {
  if (/جز/.test(normAr($('#q').value))) { await loadTextData(); }
  renderSearch();
});
$('#qClear').addEventListener('click', () => { $('#q').value = ''; renderSearch(); $('#q').focus(); });

/* ---------------- views ---------------- */
function showView(v) {
  view = v;
  $('#viewReciters').hidden = v !== 'reciters';
  $('#viewSurahs').hidden = v !== 'surahs';
  $('#viewFavs').hidden = v !== 'favs';
  $('#backBtn').hidden = v === 'reciters';
  if (v === 'reciters') {
    if ($('#q') && $('#q').value) { $('#q').value = ''; renderSearch(); }
    $('#viewTitle').textContent = 'المصحف';
    $('#viewSub').textContent = 'سبع تلاوات كاملة';
    renderResume();
  }
  if (v === 'favs') {
    $('#viewTitle').textContent = 'المفضلة';
    $('#viewSub').textContent = 'وقائمة التشغيل';
    renderFavs();
  }
}
$('#backBtn').addEventListener('click', () => {
  if (view === 'surahs' || view === 'favs') {
    const pushed = history.state && (history.state.v === 'surahs' || history.state.v === 'favs');
    showView('reciters'); renderReciters();
    if (pushed) { try { history.back(); } catch (e) {} }
  }
});
let view = 'reciters';

/* ---------------- playback ---------------- */
function startPlay(r, n, opts) {
  opts = opts || {};
  curRec = r; curSurah = n;
  const s = SU[n - 1];
  if (opts.resume === false) pendingResume = false;
  pendingSeekTo = (opts.at != null && opts.at > 0) ? opts.at : null;
  $('#player').hidden = false;
  document.body.classList.add('playing');
  if (typeof syncPlayerHeight === 'function') setTimeout(syncPlayerHeight, 30);
  $('#pSurah').textContent = s.n + '. ' + s.name;
  $('#pReciter').textContent = r.name + ' · ' + r.style;
  $('#sleepBar').hidden = !sleepEnd;
  audio.src = urlFor(r, n);
  audio.playbackRate = st.settings.speed;
  st.lastReciter = r.id; st.lastSurah = n; save();
  setMediaMeta(r, n);
  paintDlBtn();
  paintQBtn();
  markCurrentRow();
  if (TX.open && TX.mushaf) { $('#tvSurah').textContent = s.n + '. ' + s.name; $('#tvMeta').textContent = r.name + ' · ' + r.style; renderTextView(); }
  audio.play().catch(err => {
    if (!navigator.onLine) toast('مفيش نت والسورة مش محمّلة. نزّلها الأول وانت متصل.');
    else if (opts.onBlocked) opts.onBlocked();
    else toast('مش قادر أشغّل التلاوة دلوقتي. جرّب تاني.');
  });
}

function markCurrentRow() {
  document.querySelectorAll('.sr').forEach(el => el.classList.remove('cur'));
  const btn = document.querySelector('.dl[data-n="' + curSurah + '"]');
  if (btn) { const row = btn.closest('.sr'); if (row) row.classList.add('cur'); }
}

function playPause() {
  if (!curSurah) return;
  if (audio.paused) audio.play().catch(() => toast('مش قادر أشغّل دلوقتي.'));
  else audio.pause();
}

function step(delta) {
  if (!curRec || !curSurah) return;
  let n = curSurah + delta;
  if (n < 1) n = 1;
  if (n > 114) { if (st.settings.repeat === 'all') n = 1; else { toast('دي آخر سورة في المصحف'); return; } }
  pendingResume = false;
  startPlay(curRec, n);
}

$('#playBtn').addEventListener('click', playPause);
$('#nextBtn').addEventListener('click', () => step(1));
$('#prevBtn').addEventListener('click', () => step(-1));
$('#back15').addEventListener('click', () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
$('#fwd15').addEventListener('click', () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15); });
$('#pClose').addEventListener('click', () => {
  audio.pause();
  $('#player').hidden = true;
  document.body.classList.remove('playing');
});
$('#pList').addEventListener('click', () => {
  if (curRec) { showView('surahs'); renderSurahs(); window.scrollTo(0, 0); }
});

/* ---------------- audio events ---------------- */
function ico(playEl, pauseEl, playing) {
  // svg elements have no `hidden` IDL attribute, so set the attribute itself
  if (!playEl || !pauseEl) return;
  if (playing) { playEl.setAttribute('hidden', ''); pauseEl.removeAttribute('hidden'); }
  else { playEl.removeAttribute('hidden'); pauseEl.setAttribute('hidden', ''); }
}
audio.addEventListener('play', () => {
  ico($('#icoPlay'), $('#icoPause'), true);
  ico($('#tvIcoPlay'), $('#tvIcoPause'), true);
  $('#playBtn').setAttribute('aria-label', 'إيقاف مؤقت');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
});
audio.addEventListener('pause', () => {
  ico($('#icoPlay'), $('#icoPause'), false);
  ico($('#tvIcoPlay'), $('#tvIcoPause'), false);
  $('#playBtn').setAttribute('aria-label', 'تشغيل');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
});
audio.addEventListener('loadedmetadata', () => {
  $('#tDur').textContent = fmtTime(audio.duration);
  paintSeek(audio.duration ? (audio.currentTime / audio.duration * 100) : 0);
  if (pendingSeekTo != null) {
    const at = Math.min(pendingSeekTo, Math.max(0, (audio.duration || 0) - 2));
    audio.currentTime = at;
    pendingSeekTo = null;
    pendingResume = false;
    toast('بنشغّل من ' + fmtTime(at));
  } else if (pendingResume && curRec && curSurah) {
    const at = (st.pos[curRec.id] && st.pos[curRec.id][curSurah]) || 0;
    if (at > 3 && at < (audio.duration || 0) - 5) {
      audio.currentTime = at;
      toast('استكملنا من ' + fmtTime(at));
    }
  }
  pendingResume = false;
  updatePositionState();
});
audio.addEventListener('timeupdate', () => {
  const d = audio.duration || 0;
  if (!seekDragging) {
    const v = d ? Math.round(audio.currentTime / d * 1000) : 0;
    $('#seek').value = v;
    paintSeek(v / 10);
  }
  $('#tCur').textContent = fmtTime(audio.currentTime);
  if (TX.open) syncAyah(false);
  if (curRec && curSurah) {
    const now = Date.now();
    if (!audio._lastSave || now - audio._lastSave > 4000) {
      audio._lastSave = now;
      st.pos[curRec.id] = st.pos[curRec.id] || {};
      st.pos[curRec.id][curSurah] = Math.floor(audio.currentTime);
      save();
    }
    updatePositionState();
  }
});
audio.addEventListener('ended', () => {
  const rep = st.settings.repeat;
  if (rep === 'one') { audio.currentTime = 0; audio.play(); return; }
  const qi = st.queue.indexOf(keyOf(curRec, curSurah));
  if (qi > -1) {
    const nxt = entryFromKey(st.queue[qi + 1]);
    if (nxt) { pendingResume = false; startPlay(nxt.r, nxt.n); return; }
    toast('خلصت قائمة التشغيل');
    return;
  }
  if (curSurah < 114) { pendingResume = false; startPlay(curRec, curSurah + 1); }
  else if (rep === 'all') { pendingResume = false; startPlay(curRec, 1); }
  else toast('خلصت المصحف');
});
audio.addEventListener('error', () => {
  if (!audio.src) return;
  if (!navigator.onLine) toast('السورة دي مش محمّلة، ومفيش اتصال بالنت.');
  else toast('حصلت مشكلة في تشغيل التلاوة.');
});

const seek = $('#seek');
const seekFill = $('#seekFill');
function paintSeek(pct) {
  if (seekFill) seekFill.style.width = Math.max(0, Math.min(100, pct)) + '%';
}
seek.addEventListener('input', () => {
  seekDragging = true;
  const d = audio.duration || 0;
  paintSeek(seek.value / 10);
  if (d) $('#tCur').textContent = fmtTime(seek.value / 1000 * d);
});
seek.addEventListener('change', () => {
  const d = audio.duration || 0;
  if (d) audio.currentTime = seek.value / 1000 * d;
  seekDragging = false;
});

/* ---------------- downloads ---------------- */
const progress = {};   // url -> {received,total}
const ctrl = {};       // url -> AbortController
let dlAllJob = null;   // {rec, cancel, done}
const URL_INDEX = new Map();
RE.forEach(r => SU.forEach(s => URL_INDEX.set(urlFor(r, s.n), { r, s })));

async function freeSpace() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const quota = est.quota || 0, usage = est.usage || 0;
      return quota ? Math.max(0, quota - usage) : 0;
    }
  } catch (e) {}
  return 0;
}
function netConn() { return navigator.connection || navigator.mozConnection || navigator.webkitConnection || {}; }

async function ensureCanDownload(bytes, opts) {
  opts = opts || {};
  if (!navigator.onLine) { toast('مفيش اتصال بالنت'); return false; }
  const c = netConn();
  if (st.settings.wifiOnly && c.type === 'cellular') {
    toast('التحميل على الواي فاي بس. تقدر تقفله من الإعدادات.');
    return false;
  }
  const free = await freeSpace();
  if (free && free < bytes * 1.15) { toast('المتصفح مش سايب مساحة كفاية للتطبيق (فاضل ' + fmtBytes(free) + ')'); return false; }
  if (st.settings.wifiOnly && !c.type && !opts.skipConfirm) {
    return await ask('تأكيد الشبكة',
      'مش قادر أتأكد إنك على الواي فاي. لو انت على بيانات الموبايل، التحميل ده هيستهلك ' +
      fmtBytes(bytes) + ' من رصيدك.', 'كمّل', 'رجوع');
  }
  return true;
}

async function downloadOne(r, n, opts) {
  opts = opts || {};
  const url = urlFor(r, n);
  if (isDl(r, n) || ctrl[url]) return false;
  if (!opts.skipCheck && !(await ensureCanDownload(sizeOf(r, n)))) return false;
  const ac = new AbortController();
  ctrl[url] = ac;
  progress[url] = { received: 0, total: sizeOf(r, n) };
  if (curRec === r) repaintRow(n);
  paintDlBtn();
  let lastPaint = 0;
  try {
    const res = await fetch(url, { signal: ac.signal, mode: 'cors' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = +(res.headers.get('content-length') || 0) || sizeOf(r, n);
    progress[url].total = total;
    const reader = res.body.getReader();
    let got = 0;
    const stream = new ReadableStream({
      async pull(controller) {
        const chunk = await reader.read();
        if (chunk.done) { controller.close(); return; }
        got += chunk.value.byteLength;
        progress[url].received = got;
        const now = Date.now();
        if (now - lastPaint > 250) {
          lastPaint = now;
          if (curRec === r) repaintRow(n);
          paintDlBtn();
          if (opts.onProgress) opts.onProgress(got, total);
        }
        controller.enqueue(chunk.value);
      },
      cancel(reason) { reader.cancel(reason); }
    });
    const out = new Response(stream, {
      status: 200, headers: { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes' }
    });
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(url, out);
    dlSet.add(url);
    return true;
  } catch (e) {
    if (e.name !== 'AbortError') toast('التحميل وقف: ' + (e.message || 'خطأ'));
    return false;
  } finally {
    delete ctrl[url];
    delete progress[url];
    if (curRec === r) repaintRow(n);
    paintDlBtn();
    renderSurahsMeta();
  }
}

async function removeSurah(r, n) {
  const ok = await ask('مسح السورة',
    'هتمسح «' + SU[n - 1].name + '» — ' + r.name + ' من الموبايل (' + fmtBytes(sizeOf(r, n)) +
    '). تقدر تنزّلها تاني في أي وقت.', 'امسح', 'رجوع');
  if (!ok) return;
  try {
    const c = await caches.open(AUDIO_CACHE);
    await c.delete(urlFor(r, n));
  } catch (e) {}
  dlSet.delete(urlFor(r, n));
  if (curRec === r) repaintRow(n);
  paintDlBtn();
  renderSurahsMeta();
  toast('اتمسحت');
}

function renderSurahsMeta() {
  if (!curRec) return;
  const doneCount = SU.filter(s => isDl(curRec, s.n)).length;
  $('#rMeta').textContent = '114 سورة · ' + fmtBytes(curRec.total) +
    (doneCount ? ' · محفوظ ' + doneCount + ' سورة' : '');
  updateDlAllBtn();
}

function updateDlAllBtn() {
  const lbl = $('#dlAllLabel');
  if (!curRec) return;
  if (dlAllJob && dlAllJob.rec === curRec) {
    lbl.textContent = 'وقف التحميل (' + dlAllJob.done + '/114)';
    return;
  }
  const missing = SU.filter(s => !isDl(curRec, s.n));
  if (!missing.length) { lbl.textContent = 'القارئ كله محفوظ على الموبايل'; return; }
  const bytes = missing.reduce((a, s) => a + sizeOf(curRec, s.n), 0);
  lbl.textContent = 'تحميل الباقي (' + missing.length + ' سورة · ' + fmtBytes(bytes) + ')';
}

async function downloadAll() {
  if (!curRec) return;
  if (dlAllJob) { dlAllJob.cancel = true; toast('بنجهّز الإيقاف…'); return; }
  const rec = curRec;
  const missing = SU.filter(s => !isDl(rec, s.n));
  if (!missing.length) { toast('القارئ كله محفوظ بالفعل'); return; }
  const bytes = missing.reduce((a, s) => a + sizeOf(rec, s.n), 0);
  const free = await freeSpace();
  const ok = await ask('تحميل ' + rec.name,
    'هتنزّل ' + missing.length + ' سورة، حجمها ' + fmtBytes(bytes) + '.' +
    (free ? ' المتصفح سايب للتطبيق حوالي ' + fmtBytes(free) + '، ودي مساحة المتصفح المسموح بيها للتطبيق، مش مساحة الموبايل الفاضية.' : '') +
    ' قبل ما تنزّل قارئ كامل، شوف مساحة الموبايل من الإعدادات ← التخزين.' +
    (st.settings.wifiOnly ? ' التحميل على الواي فاي بس.' : '') + ' تحب نكمّل؟',
    'ابدأ التحميل', 'مش دلوقتي');
  if (!ok) return;
  if (!(await ensureCanDownload(bytes, { skipConfirm: true }))) return;
  dlAllJob = { rec: rec, cancel: false, done: 0 };
  updateDlAllBtn();
  for (const s of missing) {
    if (dlAllJob.cancel) break;
    if (isDl(rec, s.n)) { dlAllJob.done++; continue; }
    const one = await downloadOne(rec, s.n, { skipCheck: true });
    if (one) dlAllJob.done++;
    else if (!dlAllJob.cancel) break;
    updateDlAllBtn();
  }
  const done = dlAllJob.done;
  dlAllJob = null;
  updateDlAllBtn(); renderSurahsMeta();
  toast(done ? 'تم تحميل ' + done + ' سورة' : 'التحميل اتوقف');
}
$('#dlAllBtn').addEventListener('click', downloadAll);

/* ---------------- player chips ---------------- */
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const REPEATS = [['all', 'تكرار: تلقائي'], ['one', 'تكرار: السورة'], ['off', 'تكرار: مقفول']];

function updateChips() {
  $('#speedBtn').textContent = st.settings.speed + '×';
  const rp = REPEATS.find(r => r[0] === st.settings.repeat) || REPEATS[0];
  $('#repeatBtn').textContent = rp[1];
  $('#repeatBtn').classList.toggle('on', st.settings.repeat !== 'all');
  $('#sleepBtn').classList.toggle('on', !!sleepEnd);
  $('#sleepBtn').textContent = sleepEnd ? 'مؤقت شغال' : 'مؤقت';
  paintDlBtn();
}

$('#speedBtn').addEventListener('click', () => {
  const i = SPEEDS.indexOf(st.settings.speed);
  const next = SPEEDS[(i + 1) % SPEEDS.length];
  st.settings.speed = next;
  audio.playbackRate = next;
  save(); updateChips();
  toast('السرعة ' + next + '×');
});

$('#repeatBtn').addEventListener('click', () => {
  const i = REPEATS.findIndex(r => r[0] === st.settings.repeat);
  st.settings.repeat = REPEATS[(i + 1) % REPEATS.length][0];
  save(); updateChips();
  toast(REPEATS.find(r => r[0] === st.settings.repeat)[1]);
});

$('#sleepBtn').addEventListener('click', () => {
  openSheet('مؤقت النوم', body => {
    [[15, '١٥ دقيقة'], [30, '٣٠ دقيقة'], [60, 'ساعة'], [0, 'إيقاف المؤقت']].forEach(([min, label]) => {
      const b = document.createElement('button');
      b.className = 'btn ' + (min === 0 ? 'btn-line' : 'btn-ghost');
      b.textContent = label;
      b.addEventListener('click', () => { closeSheet(); setSleep(min); });
      body.appendChild(b);
    });
    const p = document.createElement('p');
    p.className = 'free';
    p.textContent = 'التشغيل هيقف لوحده بعد المدة دي.';
    body.appendChild(p);
  });
});

$('#dlBtn').addEventListener('click', () => {
  if (!curRec || !curSurah) return;
  if (isDl(curRec, curSurah)) removeSurah(curRec, curSurah);
  else downloadOne(curRec, curSurah);
});

function paintDlBtn() {
  const b = $('#dlBtn');
  if (!b) return;
  if (!curRec || !curSurah) { b.textContent = 'تحميل'; b.classList.remove('on'); return; }
  const u = urlFor(curRec, curSurah);
  if (isDl(curRec, curSurah)) { b.textContent = 'محفوظة ✓'; b.classList.add('on'); return; }
  b.classList.remove('on');
  if (ctrl[u] && progress[u]) {
    const p = progress[u];
    b.textContent = (p.total ? Math.min(99, Math.round(p.received / p.total * 100)) : 0) + '% — إلغاء';
  } else b.textContent = 'تحميل';
}

/* ---------------- sleep timer ---------------- */
let sleepEnd = 0, sleepTick = null;
function setSleep(min) {
  clearInterval(sleepTick); sleepTick = null;
  if (!min) {
    sleepEnd = 0; $('#sleepBar').hidden = true; updateChips();
    toast('المؤقت اتقفل'); return;
  }
  sleepEnd = Date.now() + min * 60000;
  sleepTick = setInterval(tickSleep, 1000);
  $('#sleepBar').hidden = false;
  tickSleep(); updateChips();
  toast('هيقف التشغيل بعد ' + min + ' دقيقة');
}
function tickSleep() {
  const left = sleepEnd - Date.now();
  if (left <= 0) {
    clearInterval(sleepTick); sleepTick = null; sleepEnd = 0;
    $('#sleepBar').hidden = true;
    audio.pause(); updateChips();
    toast('المؤقت خلص — وقفنا التشغيل');
    return;
  }
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
  $('#sleepLeft').textContent = 'هيقف التشغيل بعد ' + m + ':' + String(s).padStart(2, '0');
}

/* ---------------- media session ---------------- */
function setMediaMeta(r, n) {
  if (!('mediaSession' in navigator) || !('MediaMetadata' in window)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: SU[n - 1].name,
      artist: r.name + ' — ' + r.style,
      album: 'المصحف',
      artwork: [
        { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }
      ]
    });
  } catch (e) {}
}
function updatePositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!audio.duration || !isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      position: Math.min(audio.currentTime, audio.duration),
      playbackRate: audio.playbackRate
    });
  } catch (e) {}
}
function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const on = (name, fn) => { try { ms.setActionHandler(name, fn); } catch (e) {} };
  on('play', () => audio.play());
  on('pause', () => audio.pause());
  on('previoustrack', () => step(-1));
  on('nexttrack', () => step(1));
  on('seekbackward', d => { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 15)); });
  on('seekforward', d => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d.seekOffset || 15)); });
  on('seekto', d => { audio.currentTime = d.seekTime; });
}

/* ---------------- daily wird reminder ---------------- */
function localDay(d) {
  const t = d || new Date();
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}
function wirdDue(now) {
  const w = st.settings.wird || {};
  if (!w.on || !w.at) return false;
  const t = now || new Date();
  const hm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
  return hm >= w.at && w.last !== localDay(t);
}
async function showWirdNote() {
  const body = 'لسه ما سمعتش ورد النهاردة. دوس تكمّل من حيث وقفت.';
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification('وردك مستنيك', {
      body: body, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'wird', dir: 'rtl', lang: 'ar'
    });
    return true;
  } catch (e) {
    try { new Notification('وردك مستنيك', { body: body, icon: 'icon-192.png' }); return true; } catch (e2) { return false; }
  }
}
function saveWirdMeta() {
  try {
    caches.open('mushaf-meta').then(c =>
      c.put('./wird.json', new Response(JSON.stringify(st.settings.wird || {}), { headers: { 'Content-Type': 'application/json' } })));
  } catch (e) {}
}
async function checkWird() {
  if (!wirdDue()) return;
  st.settings.wird.last = localDay();
  save();
  saveWirdMeta();
  const ok = await showWirdNote();
  if (ok) toast('فكّرتك بوردك');
}
async function askNotify() {
  if (!('Notification' in window)) { toast('المتصفح ده مش بيدعم الإشعارات'); return false; }
  let p = Notification.permission;
  if (p === 'default') { try { p = await Notification.requestPermission(); } catch (e) { p = 'denied'; } }
  if (p !== 'granted') { toast('من غير إذن الإشعارات مش هقدر أفكّرك. تقدر تسمح بيه من إعدادات الموقع.'); return false; }
  return true;
}
async function setupPeriodicWird() {
  try {
    const reg = await navigator.serviceWorker.ready;
    if (!('periodicSync' in reg)) return;
    const perm = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (perm.state !== 'granted') return;
    await reg.periodicSync.register('wird', { minInterval: 6 * 60 * 60 * 1000 });
  } catch (e) {}
}

/* ---------------- look (night mode + mushaf size) ---------------- */
function applyLook() {
  document.body.classList.toggle('dark', !!st.settings.dark);
  const size = Math.max(20, Math.min(44, +st.settings.mushafSize || 27));
  document.documentElement.style.setProperty('--mushaf-size', size + 'px');
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', st.settings.dark ? '#0B1A31' : '#162D57');
}

/* ---------------- sheet ---------------- */
function openSheet(title, build) {
  $('#sheetTitle').textContent = title;
  const body = $('#sheetBody');
  body.innerHTML = '';
  build(body);
  $('#sheet').hidden = false;
  $('#overlay').hidden = false;
}
function closeSheet() {
  $('#sheet').hidden = true;
  $('#overlay').hidden = true;
}
$('#overlay').addEventListener('click', closeSheet);
$('#sheetClose').addEventListener('click', closeSheet);

function ask(title, text, okLabel, cancelLabel) {
  return new Promise(resolve => {
    openSheet(title, body => {
      const p = document.createElement('p');
      p.className = 'free';
      p.textContent = text;
      body.appendChild(p);
      const ok = document.createElement('button');
      ok.className = 'btn btn-navy';
      ok.textContent = okLabel || 'كمّل';
      ok.addEventListener('click', () => { closeSheet(); resolve(true); });
      const no = document.createElement('button');
      no.className = 'btn btn-line';
      no.textContent = cancelLabel || 'رجوع';
      no.addEventListener('click', () => { closeSheet(); resolve(false); });
      body.appendChild(ok); body.appendChild(no);
    });
  });
}

/* ---------------- storage sheet ---------------- */
function downloadedItems() {
  const out = [];
  URL_INDEX.forEach((v, url) => { if (dlSet.has(url)) out.push({ r: v.r, s: v.s, bytes: sizeOf(v.r, v.s.n) }); });
  out.sort((a, b) => a.r.id === b.r.id ? a.s.n - b.s.n : (a.r.name < b.r.name ? -1 : 1));
  return out;
}

async function openStorage() {
  const items = downloadedItems();
  const total = items.reduce((a, i) => a + i.bytes, 0);
  let est = { usage: 0, quota: 0 };
  try { if (navigator.storage && navigator.storage.estimate) est = await navigator.storage.estimate(); } catch (e) {}
  openSheet('المساحة والتحميلات', body => {
    const box = document.createElement('div');
    box.innerHTML =
      '<div class="row"><span class="k">المحمّل على الموبايل</span><b>' + fmtBytes(total) + '</b></div>' +
      '<div class="row"><span class="k">عدد السور المحفوظة</span><span class="v">' + items.length + ' من 798</span></div>' +
      '<p class="muted appver">نسخة التطبيق ' + APP_VER + '</p>' +
      (est.quota ? '<div class="bar"><i style="width:' + Math.min(100, est.usage / est.quota * 100).toFixed(1) + '%"></i></div>' +
        '<p class="muted">الموقع ده مستخدم ' + fmtBytes(est.usage) + ' من ' + fmtBytes(est.quota) + ' مسموح بيها. دي مساحة المتصفح للتطبيق، مش مساحة الموبايل الفاضية، شوفها من الإعدادات ← التخزين.</p>' : '');
    body.appendChild(box);

    const wifiRow = document.createElement('div');
    wifiRow.className = 'row';
    wifiRow.innerHTML = '<span class="k">التحميل على الواي فاي بس</span>';
    const sw = document.createElement('button');
    sw.className = 'sw' + (st.settings.wifiOnly ? ' on' : '');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', st.settings.wifiOnly ? 'true' : 'false');
    sw.setAttribute('aria-label', 'التحميل على الواي فاي بس');
    sw.addEventListener('click', () => {
      st.settings.wifiOnly = !st.settings.wifiOnly;
      save();
      sw.classList.toggle('on', st.settings.wifiOnly);
      sw.setAttribute('aria-checked', st.settings.wifiOnly ? 'true' : 'false');
      toast(st.settings.wifiOnly ? 'التحميل على الواي فاي بس' : 'التحميل مسموح على أي شبكة');
    });
    wifiRow.appendChild(sw);
    body.appendChild(wifiRow);

    const wRow = document.createElement('div');
    wRow.className = 'row';
    wRow.innerHTML = '<span class="k">تذكير الورد اليومي</span>';
    const wSw = document.createElement('button');
    const w = st.settings.wird;
    wSw.className = 'sw' + (w.on ? ' on' : '');
    wSw.setAttribute('role', 'switch');
    wSw.setAttribute('aria-checked', w.on ? 'true' : 'false');
    wSw.setAttribute('aria-label', 'تذكير الورد اليومي');
    wSw.addEventListener('click', async () => {
      if (!st.settings.wird.on) {
        const ok = await askNotify();
        if (!ok) return;
        st.settings.wird.on = true;
        setupPeriodicWird();
        toast('هفكّرك كل يوم الساعة ' + st.settings.wird.at);
      } else {
        st.settings.wird.on = false;
        toast('قفلنا التذكير');
      }
      save();
      saveWirdMeta();
      wSw.classList.toggle('on', st.settings.wird.on);
      wSw.setAttribute('aria-checked', st.settings.wird.on ? 'true' : 'false');
      timeWrap.hidden = !st.settings.wird.on;
    });
    wRow.appendChild(wSw);
    body.appendChild(wRow);

    const timeWrap = document.createElement('div');
    timeWrap.className = 'row';
    timeWrap.hidden = !w.on;
    timeWrap.innerHTML = '<span class="k">ميعاد التذكير</span>';
    const timeIn = document.createElement('input');
    timeIn.type = 'time';
    timeIn.value = w.at || '20:00';
    timeIn.className = 'tin';
    timeIn.setAttribute('aria-label', 'ميعاد التذكير');
    timeIn.addEventListener('change', () => {
      st.settings.wird.at = timeIn.value || '20:00';
      save();
      saveWirdMeta();
      toast('التذكير الساعة ' + st.settings.wird.at);
    });
    timeWrap.appendChild(timeIn);
    body.appendChild(timeWrap);
    const wNote = document.createElement('p');
    wNote.className = 'muted';
    wNote.textContent = 'التذكير بيطلع كإشعار على الموبايل بعد الميعاد اللي تختاره، أول ما تفتح التطبيق أو وهو شغال في الخلفية لو الموبايل سامح بده.';
    body.appendChild(wNote);

    const dRow = document.createElement('div');
    dRow.className = 'row';
    dRow.innerHTML = '<span class="k">الوضع الليلي</span>';
    const dSw = document.createElement('button');
    dSw.className = 'sw' + (st.settings.dark ? ' on' : '');
    dSw.setAttribute('role', 'switch');
    dSw.setAttribute('aria-checked', st.settings.dark ? 'true' : 'false');
    dSw.setAttribute('aria-label', 'الوضع الليلي');
    dSw.addEventListener('click', () => {
      st.settings.dark = !st.settings.dark;
      save(); applyLook();
      dSw.classList.toggle('on', st.settings.dark);
      dSw.setAttribute('aria-checked', st.settings.dark ? 'true' : 'false');
    });
    dRow.appendChild(dSw);
    body.appendChild(dRow);

    const fRow = document.createElement('div');
    fRow.className = 'row';
    fRow.innerHTML = '<span class="k">حجم خط المصحف</span>';
    const fWrap = document.createElement('div');
    fWrap.className = 'fsrow';
    const minus = document.createElement('button');
    minus.className = 'fsbtn'; minus.textContent = '−'; minus.setAttribute('aria-label', 'تصغير خط المصحف');
    const val = document.createElement('span');
    val.className = 'fsval';
    const plus = document.createElement('button');
    plus.className = 'fsbtn'; plus.textContent = '+'; plus.setAttribute('aria-label', 'تكبير خط المصحف');
    const paintFs = () => { val.textContent = (st.settings.mushafSize || 27) + 'px'; };
    paintFs();
    const bump = d => {
      st.settings.mushafSize = Math.max(20, Math.min(44, (+st.settings.mushafSize || 27) + d));
      save(); applyLook(); paintFs();
    };
    minus.addEventListener('click', () => bump(-2));
    plus.addEventListener('click', () => bump(2));
    fWrap.appendChild(minus); fWrap.appendChild(val); fWrap.appendChild(plus);
    fRow.appendChild(fWrap);
    body.appendChild(fRow);

    const h = document.createElement('p');
    h.className = 'sec-h';
    h.textContent = 'السور المحفوظة';
    body.appendChild(h);

    if (!items.length) {
      const e = document.createElement('p');
      e.className = 'empty';
      e.textContent = 'مفيش سور محمّلة. اضغط على سهم التحميل جنب أي سورة.';
      body.appendChild(e);
    } else {
      items.forEach(it => {
        const row = document.createElement('div');
        row.className = 'dlitem';
        row.innerHTML = '<span class="t">' + it.s.name + ' <small>' + it.r.name + ' · ' + fmtBytes(it.bytes) + '</small></span>';
        const del = document.createElement('button');
        del.className = 'del';
        del.setAttribute('aria-label', 'مسح ' + it.s.name);
        del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
        del.addEventListener('click', async () => {
          await removeSurah(it.r, it.s.n);
          closeSheet();
          openStorage();
        });
        row.appendChild(del);
        body.appendChild(row);
      });
      const clr = document.createElement('button');
      clr.className = 'btn btn-line';
      clr.textContent = 'مسح كل التحميلات';
      clr.addEventListener('click', async () => {
        closeSheet();
        const ok = await ask('مسح كل التحميلات', 'هتمسح كل السور المحفوظة (' + fmtBytes(total) + ').', 'امسح الكل', 'رجوع');
        if (!ok) return;
        try { await caches.delete(AUDIO_CACHE); } catch (e) {}
        await scanDownloads();
        if (curRec) { renderSurahs(); }
        toast('اتمسح كله');
      });
      body.appendChild(clr);
    }
  });
}
function renderFavs() {
  const fill = (ul, keys, emptyText, listName) => {
    ul.innerHTML = '';
    if (!keys.length) {
      const li = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'sr';
      row.innerHTML = '<span class="st"><b>' + emptyText + '</b></span>';
      li.appendChild(row); ul.appendChild(li); return;
    }
    keys.forEach(k => {
      const e = entryFromKey(k);
      if (!e) return;
      const s = SU[e.n - 1];
      const li = document.createElement('li');
      const row = document.createElement('div');
      row.className = 'sr'; row.setAttribute('role', 'button'); row.tabIndex = 0;
      const no = document.createElement('span'); no.className = 'no'; no.textContent = s.n;
      const stt = document.createElement('span'); stt.className = 'st';
      stt.innerHTML = '<b>' + s.name + '</b><span class="fv-meta">' + e.r.name + ' · ' + e.r.style + '</span>';
      const acts = document.createElement('span'); acts.className = 'acts';
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'qx'; rm.setAttribute('aria-label', 'شيل');
      rm.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      acts.appendChild(rm);
      row.appendChild(no); row.appendChild(stt); row.appendChild(acts);
      li.appendChild(row); ul.appendChild(li);
      row.addEventListener('click', () => { pendingResume = true; startPlay(e.r, e.n); });
      rm.addEventListener('click', ev => {
        ev.stopPropagation();
        const arr = listName === 'fav' ? st.fav : st.queue;
        const i = arr.indexOf(k);
        if (i > -1) arr.splice(i, 1);
        save();
        if (listName === 'fav') { renderFavs(); renderSurahs(); }
        else { renderFavs(); paintQBtn(); }
      });
    });
  };
  fill($('#favList'), st.fav, 'مفيش سور في المفضلة لسه. دوس النجمة جنب أي سورة.', 'fav');
  fill($('#queueList'), st.queue, 'قائمة التشغيل فاضية. من المشغل دوس «+ قائمة».', 'queue');
}

$('#favBtn').addEventListener('click', () => {
  showView('favs'); window.scrollTo(0, 0);
  try { history.pushState({ v: 'favs' }, ''); } catch (e) {}
});
$('#addQBtn').addEventListener('click', () => {
  if (curRec && curSurah) toggleQueue(curRec, curSurah);
});

$('#storageBtn').addEventListener('click', openStorage);

/* ---------------- boot ---------------- */
async function boot() {
  renderReciters();
  renderResume();
  updateChips();
  setupMediaSession();
  await scanDownloads();
  if (curRec) renderSurahs();

  window.addEventListener('online', () => toast('رجع النت'));
  window.addEventListener('offline', () => toast('مفيش نت — السور المحمّلة بس هتشتغل'));

  // a shared link wins over the last session
  const dl = readDeepLink();
  if (dl) {
    applyDeepLink(dl);
  } else {
  // restore last session quietly (player bar only, no autoplay)
  const r = st.lastReciter && recById(st.lastReciter);
  if (r && st.lastSurah) {
    const at = (st.pos[r.id] && st.pos[r.id][st.lastSurah]) || 0;
    curRec = r; curSurah = st.lastSurah;
    $('#pSurah').textContent = SU[st.lastSurah - 1].n + '. ' + SU[st.lastSurah - 1].name;
    $('#pReciter').textContent = r.name + ' · ' + r.style;
    audio.src = urlFor(r, st.lastSurah);
    $('#player').hidden = false;
    document.body.classList.add('playing');
    $('#tCur').textContent = fmtTime(at);
    setMediaMeta(r, st.lastSurah);
    paintDlBtn();
  }
  }

  window.addEventListener('hashchange', () => {
    const d = readDeepLink();
    if (d) applyDeepLink(d);
  });

  if ('serviceWorker' in navigator) {
    try {
      // updateViaCache:'none' so GitHub Pages' 10-minute HTTP cache can never make
      // an installed copy keep an old build
      const reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' });
      // when a new build takes over an already-controlled page, reload once so an
      // installed copy shows the new version without clearing anything
      const hadController = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded || !hadController) return;
        if (Object.keys(ctrl).length) return;   // never interrupt a download
        reloaded = true;
        location.reload();
      });
      const checkUpdate = () => {
        if (reg.update) reg.update().catch(() => {});
        setTimeout(showUpdateBar, 1500);
      };
      function showUpdateBar() {
        const bar = $('#updBar');
        if (!bar) return;
        if (reg.waiting && navigator.serviceWorker.controller) bar.hidden = false;
        else bar.hidden = true;
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            const bar = $('#updBar');
            if (bar) bar.hidden = false;
          }
        });
      });
      $('#updBtn').addEventListener('click', () => {
        const w = reg.waiting || reg.installing;
        if (w) w.postMessage({ type: 'SKIP_WAITING' });
        else location.reload();
      });
      checkUpdate();
      setInterval(checkUpdate, 30 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
      window.addEventListener('focus', checkUpdate);
    } catch (e) {}
  }
  if (navigator.storage && navigator.storage.persist) {
    try { await navigator.storage.persist(); } catch (e) {}
  }
}

/* back button handling */
window.addEventListener('popstate', () => {
  if (view === 'surahs' || view === 'favs') { showView('reciters'); renderReciters(); }
});

boot();
applyLook();
try {
  setTimeout(checkWird, 2500);
  setInterval(checkWird, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkWird(); });
  window.addEventListener('focus', checkWird);
  setupPeriodicWird();
} catch (e) {}

/* ---------------- share / deep links ---------------- */
function appBase() {
  return location.origin + location.pathname.replace(/[^/]*$/, '');
}
function deepLink(rid, sn, t) {
  let u = appBase() + '#r=' + encodeURIComponent(rid) + '&s=' + sn;
  if (t > 0) u += '&t=' + Math.floor(t);
  return u;
}
function readDeepLink() {
  const h = (location.hash || '').replace(/^#/, '');
  if (!h) return null;
  let p;
  try { p = new URLSearchParams(h); } catch (e) { return null; }
  const rid = p.get('r');
  const sn = parseInt(p.get('s'), 10);
  if (!rid || !sn || sn < 1 || sn > 114) return null;
  const rec = recById(rid);
  if (!rec) return null;
  const t = parseFloat(p.get('t') || '0');
  return { rec: rec, s: sn, t: isFinite(t) && t > 0 ? t : 0 };
}
function armTapToPlay() {
  const once = ev => {
    const el = ev.target && ev.target.closest ? ev.target.closest('button,a,input') : null;
    if (el) return;
    off();
    audio.play().catch(() => {});
  };
  const off = () => document.removeEventListener('pointerdown', once, true);
  document.addEventListener('pointerdown', once, true);
  audio.addEventListener('play', off, { once: true });
  setTimeout(off, 20000);
}
function applyDeepLink(dl) {
  openReciter(dl.rec);
  startPlay(dl.rec, dl.s, {
    at: dl.t > 0 ? dl.t : null,
    resume: false,
    onBlocked: () => {
      toast('اضغط ▶ عشان تسمع' + (dl.t > 0 ? ' من ' + fmtTime(dl.t) : ''), 5000);
      armTapToPlay();
    }
  });
  try { history.replaceState({ v: 'surahs', r: dl.rec.id }, '', location.pathname + location.search); } catch (e) {}
}

async function shareLink(url, s, t) {
  const title = s.name + ' · ' + curRec.name;
  const text = s.name + ' · ' + curRec.name + ' (' + curRec.style + ')' +
    (t > 2 ? ' من ' + fmtTime(t) : '') + '\n' + url;
  if (navigator.share) {
    try { await navigator.share({ title: title, text: text, url: url }); return; } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('اتنسخ الرابط، ابعته لأي حد');
  } catch (e) {
    toast(url, 8000);
  }
}

async function shareAudioFile(r, n) {
  const url = urlFor(r, n);
  let hit = null;
  try { hit = await caches.match(url); } catch (e) {}
  if (!hit) { toast('نزّل السورة الأول عشان تشارك الملف'); return; }
  let blob;
  try { blob = await hit.blob(); } catch (e) { toast('مش قادر أجهّز الملف'); return; }
  const name = SU[n - 1].name + ' - ' + r.name + '.mp3';
  const file = new File([blob], name, { type: 'audio/mpeg' });
  if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
    toast('المتصفح ده مش بيشارك ملفات صوت');
    return;
  }
  try {
    await navigator.share({ files: [file], title: name });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('مش قادر أشارك الملف');
  }
}

function openShare() {
  if (!curRec || !curSurah) return;
  const t = Math.floor(audio.currentTime || 0);
  const s = SU[curSurah - 1];
  const rec = curRec;
  const url = deepLink(rec.id, curSurah, t);
  const fileOk = isDl(rec, curSurah) && typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function';
  openSheet('مشاركة', body => {
    const p = document.createElement('p');
    p.className = 'free';
    p.textContent = s.name + ' · ' + rec.name + ' (' + rec.style + ')' +
      (t > 2 ? ' · من ' + fmtTime(t) : '');
    body.appendChild(p);

    const b1 = document.createElement('button');
    b1.className = 'btn btn-navy';
    b1.textContent = 'مشاركة الرابط';
    b1.addEventListener('click', () => { closeSheet(); shareLink(url, s, t); });
    body.appendChild(b1);

    const b2 = document.createElement('button');
    b2.className = 'btn btn-line';
    b2.textContent = 'مشاركة ملف الصوت';
    b2.disabled = !fileOk;
    if (!fileOk) b2.style.opacity = '.45';
    b2.addEventListener('click', () => {
      if (!fileOk) { toast('نزّل السورة الأول عشان تشارك الملف'); return; }
      closeSheet();
      shareAudioFile(rec, curSurah);
    });
    body.appendChild(b2);

    const note = document.createElement('p');
    note.className = 'muted';
    note.style.marginTop = '10px';
    note.textContent = 'الرابط بيفتح نفس السورة عند نفس اللحظة، ولو التطبيق مش متثبت على موبايل اللي هيستقبله هيفتح في المتصفح.';
    body.appendChild(note);
  });
}
$('#shareBtn').addEventListener('click', openShare);

/* keep layout in step with the player's real height (chips wrap on narrow phones) */
function syncPlayerHeight() {
  const p = $('#player');
  if (!p || p.hidden) { document.documentElement.style.setProperty('--player-h', '0px'); return; }
  const h = Math.round(p.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--player-h', h + 'px');
}
window.addEventListener('resize', syncPlayerHeight);
window.addEventListener('orientationchange', syncPlayerHeight);
if (window.ResizeObserver) {
  const ro = new ResizeObserver(() => syncPlayerHeight());
  ro.observe($('#player'));
}
setTimeout(syncPlayerHeight, 300);

/* ---------------- mushaf text + ayah highlight ---------------- */
const RECITATION_ID = {
  minshawi_murattal: '107', abdulbasit_mujawwad: '49', husary_murattal: '113',
  afasy_murattal: '118', minshawi_mujawwad: '108', ghamdi_murattal: '29', nufais_murattal: '212'
};
const TX = { mushaf: null, timings: null, loading: null, open: false, cur: 0, s: 0, r: null };

function loadTextData() {
  if (TX.mushaf && TX.timings) return Promise.resolve();
  if (TX.loading) return TX.loading;
  TX.loading = (async () => {
    try {
      const [m, t] = await Promise.all([
        fetch('mushaf.json').then(r => r.json()),
        fetch('timings.json').then(r => r.json()).catch(() => null)
      ]);
      TX.mushaf = m; TX.timings = t;
    } catch (e) { TX.loading = null; }
  })();
  return TX.loading;
}

function timesFor(rec, sn) {
  if (!TX.timings) return null;
  const id = RECITATION_ID[rec.id];
  const per = TX.timings[id];
  if (!per || !per[sn - 1]) return null;
  return per[sn - 1];
}

async function openTextView() {
  if (!curRec || !curSurah) return;
  TX.open = true;
  $('#textView').hidden = false;
  $('#tvSurah').textContent = curSurah + '. ' + SU[curSurah - 1].name;
  $('#tvMeta').textContent = curRec.name + ' · ' + curRec.style;
  $('#tvBody').innerHTML = '<p class="tv-note">بنجهّز النص…</p>';
  await loadTextData();
  renderTextView();
}

function renderTextView() {
  if (!TX.mushaf) { $('#tvBody').innerHTML = '<p class="tv-note">النص مش متاح دلوقتي. جرّب تفتحه تاني.</p>'; return; }
  const sn = curSurah;
  const ayahs = TX.mushaf.s[sn - 1] || [];
  TX.s = sn; TX.r = curRec; TX.cur = 0; TX.tap = 0;
  const body = $('#tvBody');
  const frag = document.createDocumentFragment();
  if (TX.mushaf.b[sn - 1] && ayahs.length) {
    const b = document.createElement('span');
    b.className = 'tv-basmalah';
    b.textContent = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ';
    frag.appendChild(b);
  }
  const times = timesFor(curRec, sn);
  ayahs.forEach((txt, i) => {
    const span = document.createElement('span');
    span.className = 'ay';
    span.dataset.a = i + 1;
    span.appendChild(document.createTextNode(txt + ' '));
    const num = document.createElement('span');
    num.className = 'ayn';
    num.textContent = toArabicDigits(i + 1);
    span.appendChild(num);
    span.appendChild(document.createTextNode(' '));
    span.addEventListener('click', () => {
      TX.tap = i + 1;
      markTap();
      const t = times && times[i] ? times[i][0] / 1000 : null;
      if (t != null) { audio.currentTime = t; if (audio.paused) audio.play().catch(() => {}); }
      else toast('مفيش توقيت للسورة دي مع القارئ ده، بس تقدر تشارك الآية زي ما هي');
    });
    frag.appendChild(span);
  });
  body.innerHTML = '';
  body.appendChild(frag);
  body.scrollTop = 0;
  syncAyah(true);
}

function markTap() {
  const body = $('#tvBody');
  if (!body) return;
  const prev = body.querySelector('.ay.tap');
  if (prev) prev.classList.remove('tap');
  if (!TX.tap) return;
  const el = body.querySelector('.ay[data-a="' + TX.tap + '"]');
  if (el) el.classList.add('tap');
}

/* which ayah the share button should render: the one he tapped, else the one
   playing, and never 0 or a number past the end of the surah */
function shareTarget() {
  const ayahs = (TX.mushaf && curSurah && TX.mushaf.s[curSurah - 1]) || [];
  let idx = Number(TX.tap || lastAyah || 1);
  if (!isFinite(idx)) idx = 1;
  idx = Math.round(idx);
  if (idx < 1) idx = 1;
  if (ayahs.length && idx > ayahs.length) idx = ayahs.length;
  return idx;
}

function toArabicDigits(n) {
  return String(n).replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[+d]);
}

function ayahIndexAt(times, t) {
  if (!times) return 0;
  let cur = 0;
  for (let i = 0; i < times.length; i++) {
    const a = times[i];
    if (!a) continue;
    if (a[0] / 1000 <= t + 0.2) cur = i + 1;
    else break;
  }
  return cur || 1;
}

let lastAyah = 0;
function syncAyah(force) {
  if (!TX.open || TX.s !== curSurah || !curRec) return;
  const times = timesFor(curRec, curSurah);
  const idx = ayahIndexAt(times, audio.currentTime || 0);
  if (idx === lastAyah && !force) return;
  lastAyah = idx;
  const body = $('#tvBody');
  const prev = body.querySelector('.ay.on');
  if (prev) prev.classList.remove('on');
  if (!idx) return;
  const el = body.querySelector('.ay[data-a="' + idx + '"]');
  if (!el) return;
  el.classList.add('on');
  const br = body.getBoundingClientRect(), er = el.getBoundingClientRect();
  if (er.top < br.top + 60 || er.bottom > br.bottom - 40) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

$('#textBtn').addEventListener('click', openTextView);
/* ---------------- share an ayah as an image ----------------
   The ayah is laid out as real HTML and rasterised through an SVG <foreignObject>,
   so the browser's own text engine shapes the Uthmani text. The fonts are inlined
   as base64 because an SVG loaded as an image will not fetch anything external. */
const CARD_W = 540;        // css px; the png is twice this
const CARD_MIN_H = 500;    // so a two-word ayah still looks like a card
const CARD_MAX_H = 700;    // and a very long one stops growing here
const FONT_B64 = {};
function fileB64(url) {
  if (FONT_B64[url]) return FONT_B64[url];
  FONT_B64[url] = fetch(url).then(r => r.arrayBuffer()).then(buf => {
    let s = '';
    const a = new Uint8Array(buf);
    for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s);
  }).catch(() => '');
  return FONT_B64[url];
}
function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
async function fitAyahSize(txt) {
  try { await document.fonts.load('400 26px "Amiri Quran Full"'); } catch (e) {}
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:-9999px;top:0;width:460px;padding:0;direction:rtl;text-align:center;' +
    'font-family:"Amiri Quran Full",serif;line-height:2.1;';
  el.textContent = txt;
  document.body.appendChild(el);
  const maxText = CARD_MAX_H - 233;   // room left for the text between the header and the medallion
  let fs = 34;                        // short ayahs get bigger text, so the card has no dead space
  el.style.fontSize = fs + 'px';
  while (el.scrollHeight > maxText && fs > 12) { fs -= 1; el.style.fontSize = fs + 'px'; }
  const h = el.scrollHeight;
  el.remove();
  return { fs: fs, h: h };
}
async function ayahCardSvg(sn, idx) {
  const ayahs = (TX.mushaf && TX.mushaf.s[sn - 1]) || [];
  idx = Math.round(Number(idx));
  if (!isFinite(idx) || idx < 1) idx = 1;
  if (ayahs.length && idx > ayahs.length) idx = ayahs.length;
  const txt = ayahs[idx - 1];
  if (!txt) return null;
  const [fA, fK] = await Promise.all([
    fileB64('fonts/amiri-quran-full.ttf'),
    fileB64('fonts/noto-kufi-arabic-arabic.woff2')
  ]);
  const surahName = SU[sn - 1].name;
  const fit = await fitAyahSize(txt);
  const fs = fit.fs;
  // the card is only as tall as this ayah needs, between the two limits
  const cardH = Math.min(CARD_MAX_H, Math.max(CARD_MIN_H, Math.round(233 + fit.h + 20)));
  const card =
    '<div xmlns="http://www.w3.org/1999/xhtml" class="card">' +
      '<div class="top">' +
        '<div class="sn">' + escHtml(surahName) + '</div>' +
        '<div class="an">آية ' + toArabicDigits(idx) + '</div>' +
      '</div>' +
      '<div class="mid"><p class="tx">' + escHtml(txt) + '</p></div>' +
      '<div class="bot">' +
        '<div class="med">' + toArabicDigits(idx) + '</div>' +
      '</div>' +
    '</div>';
  const style = '<style>'
    + '@font-face{font-family:"AQ";src:url(data:font/ttf;base64,' + fA + ') format("truetype");}'
    + '@font-face{font-family:"NK";font-weight:400 700;src:url(data:font/woff2;base64,' + fK + ') format("woff2");}'
    + '*{margin:0;padding:0;box-sizing:border-box}'
    + '.card{width:' + CARD_W + 'px;height:' + cardH + 'px;padding:46px 40px;display:flex;flex-direction:column;justify-content:space-between;'
    + 'background:linear-gradient(140deg,#162D57,#1E4278);direction:rtl;font-family:"NK",sans-serif;color:#fff}'
    + '.top{display:flex;flex-direction:column;align-items:flex-start}'
    + '.sn{font-family:"NK",sans-serif;font-weight:700;font-size:24px;color:#49C4E3;line-height:1.5}'
    + '.an{font-family:"NK",sans-serif;font-size:14px;color:rgba(232,241,250,.72);margin-top:4px}'
    + '.mid{flex:1;display:flex;align-items:center;justify-content:center;padding:18px 0;overflow:hidden}'
    + '.tx{font-family:"AQ",serif;font-size:' + fs + 'px;line-height:2.1;color:#fff;text-align:center}'
    + '.bot{display:flex;align-items:center;justify-content:space-between}'
    + '.med{width:44px;height:44px;border-radius:50%;border:2px solid #49C4E3;color:#49C4E3;'
    + 'display:flex;align-items:center;justify-content:center;font-size:16px;font-family:"NK",sans-serif}'
    + '.rec{font-family:"NK",sans-serif;font-size:13px;color:rgba(232,241,250,.85);text-align:left}'
    + '</style>';
  const W = CARD_W * 2, H = cardH * 2;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">'
    + '<foreignObject width="100%" height="100%">'
    + '<div xmlns="http://www.w3.org/1999/xhtml" style="transform:scale(2);transform-origin:top left;width:' + CARD_W + 'px;height:' + cardH + 'px">'
    + style + card + '</div></foreignObject></svg>';
  return { svg: svg, w: W, h: H };
}
async function ayahImageBlob(sn, idx) {
  try {
    const cardSvg = await ayahCardSvg(sn, idx);
    if (!cardSvg) return null;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(cardSvg.svg);
    await img.decode();
    const cv = document.createElement('canvas');
    cv.width = cardSvg.w; cv.height = cardSvg.h;
    const g = cv.getContext('2d');
    g.fillStyle = '#162D57';
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise(res => cv.toBlob(b => res(b), 'image/png'));
  } catch (e) { return null; }
}
async function shareAyah() {
  if (!TX.open || !curSurah) return;
  const idx = shareTarget();
  toast('بنجهّز الصورة…');
  const blob = await ayahImageBlob(curSurah, idx);
  if (!blob) { toast('مش قادر أجهّز الصورة دلوقتي. جرّب تاني.'); return; }
  const name = 'ayah-' + curSurah + '-' + idx + '.png';
  const file = new File([blob], name, { type: 'image/png' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: SU[curSurah - 1].name + ' · آية ' + toArabicDigits(idx) });
      return;
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('نزّلنا الصورة');
}
$('#tvShare').addEventListener('click', shareAyah);

$('#tvClose').addEventListener('click', () => { TX.open = false; $('#textView').hidden = true; });
$('#tvPlay').addEventListener('click', playPause);
