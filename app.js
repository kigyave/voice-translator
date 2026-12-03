'use strict';

// ---------- 言語の定義 ----------
// code: 翻訳用 / sr: 音声認識用 / tts: 読み上げ用 / tr: Chrome内蔵翻訳用
const LANGS = [
  { code: 'ja', name: '日本語', sr: 'ja-JP', tts: 'ja-JP', tr: 'ja' },
  { code: 'en', name: 'English', sr: 'en-US', tts: 'en-US', tr: 'en' },
  { code: 'ko', name: '한국어', sr: 'ko-KR', tts: 'ko-KR', tr: 'ko' },
  { code: 'zh-CN', name: '中文（简体）', sr: 'cmn-Hans-CN', tts: 'zh-CN', tr: 'zh' },
  { code: 'zh-TW', name: '中文（繁體）', sr: 'cmn-Hant-TW', tts: 'zh-TW', tr: 'zh-Hant' },
  { code: 'es', name: 'Español', sr: 'es-ES', tts: 'es-ES', tr: 'es' },
  { code: 'fr', name: 'Français', sr: 'fr-FR', tts: 'fr-FR', tr: 'fr' },
  { code: 'de', name: 'Deutsch', sr: 'de-DE', tts: 'de-DE', tr: 'de' },
  { code: 'it', name: 'Italiano', sr: 'it-IT', tts: 'it-IT', tr: 'it' },
  { code: 'pt', name: 'Português', sr: 'pt-BR', tts: 'pt-BR', tr: 'pt' },
  { code: 'ru', name: 'Русский', sr: 'ru-RU', tts: 'ru-RU', tr: 'ru' },
  { code: 'vi', name: 'Tiếng Việt', sr: 'vi-VN', tts: 'vi-VN', tr: 'vi' },
  { code: 'th', name: 'ไทย', sr: 'th-TH', tts: 'th-TH', tr: 'th' },
  { code: 'id', name: 'Bahasa Indonesia', sr: 'id-ID', tts: 'id-ID', tr: 'id' },
];
const L = (code) => LANGS.find((l) => l.code === code) || LANGS[0];

// ---------- 設定（端末内に保存） ----------
const DEFAULTS = { me: 'ja', partner: 'en', tts: true, rate: 1, fontScale: 1, email: '', flipped: true, lsrc: 'en', ltgt: 'ja', ltts: false };
const settings = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('vt-settings') || '{}'));
const save = () => localStorage.setItem('vt-settings', JSON.stringify(settings));

const $ = (id) => document.getElementById(id);
const logEntries = [];

// ---------- 状態表示 ----------
let statusTimer;
function showStatus(msg, ms = 5000) {
  const el = $('status');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(statusTimer);
  if (ms) statusTimer = setTimeout(() => (el.hidden = true), ms);
}

// ---------- 翻訳 ----------
// 一定時間で返ってこなければ諦める
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

const builtinCache = new Map();
async function getBuiltinTranslator(from, to) {
  if (!('Translator' in self)) return null;
  const key = from + '|' + to;
  if (builtinCache.has(key)) return builtinCache.get(key);
  try {
    const opts = { sourceLanguage: L(from).tr, targetLanguage: L(to).tr };
    const a = await withTimeout(Translator.availability(opts), 2000);
    if (a === 'available') {
      const t = await withTimeout(Translator.create(opts), 3000);
      builtinCache.set(key, t);
      return t;
    }
    if (a === 'downloadable' || a === 'downloading') {
      // 端末内翻訳モデルをバックグラウンドで準備（次回から使う）
      Translator.create(opts).then((t) => builtinCache.set(key, t)).catch(() => {});
      return null;
    }
  } catch (_) { /* 使えなければ無料サービスへ */ }
  builtinCache.set(key, null);
  return null;
}

function addUsage(n) {
  const today = new Date().toISOString().slice(0, 10);
  const u = JSON.parse(localStorage.getItem('vt-usage') || '{}');
  const count = (u.date === today ? u.count : 0) + n;
  localStorage.setItem('vt-usage', JSON.stringify({ date: today, count }));
  $('usage').textContent = count.toLocaleString();
}

function splitText(text, max = 450) {
  if (text.length <= max) return [text];
  const parts = text.match(/[^。．.!?！？]+[。．.!?！？]*\s*/g) || [text];
  const chunks = [];
  let cur = '';
  for (const p of parts) {
    if ((cur + p).length > max && cur) { chunks.push(cur); cur = ''; }
    if (p.length > max) { for (let i = 0; i < p.length; i += max) chunks.push(p.slice(i, i + max)); }
    else cur += p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function myMemory(text, from, to) {
  const out = [];
  for (const chunk of splitText(text)) {
    let url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${from}|${to}`;
    if (settings.email) url += `&de=${encodeURIComponent(settings.email)}`;
    const res = await fetch(url);
    const data = await res.json();
    let t = data && data.responseData && data.responseData.translatedText;
    if (data.responseStatus == 429 || data.quotaFinished || /MYMEMORY WARNING|QUOTA/i.test(t || '')) {
      throw new Error('今日の無料翻訳の上限に達しました（設定で上限を増やせます）');
    }
    // 結果が空のときは候補の中から使えるものを探す
    if (!t && Array.isArray(data.matches)) {
      const m = data.matches.find((x) => x.translation && x.translation.trim());
      if (m) t = m.translation;
    }
    if (data.responseStatus != 200 || !t) throw new Error('翻訳に失敗しました');
    out.push(t);
  }
  addUsage(text.length);
  return out.join(' ');
}

async function translate(text, from, to) {
  text = text.trim();
  if (!text || from === to) return text;
  const bt = await getBuiltinTranslator(from, to);
  if (bt) {
    try { return await withTimeout(bt.translate(text), 5000); } catch (_) { /* fallback */ }
  }
  if (!navigator.onLine) throw new Error('オフラインのため翻訳できません');
  return myMemory(text, from, to);
}

// ---------- 読み上げ ----------
function speak(text, lang) {
  if (!('speechSynthesis' in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = L(lang).tts;
  u.rate = settings.rate;
  const v = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-').startsWith(u.lang));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

// ---------- 音声認識 ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function makeRec(lang, continuous) {
  const r = new SR();
  r.lang = L(lang).sr;
  r.interimResults = true;
  r.continuous = continuous;
  r.maxAlternatives = 1;
  return r;
}
function recErrorMessage(err) {
  return {
    'not-allowed': 'マイクが許可されていません。ブラウザの設定でマイクを許可してください',
    'service-not-allowed': '音声認識が使えません。Chromeで開いているか確認してください',
    'network': '音声認識にはネット接続が必要です',
    'audio-capture': 'マイクが見つかりません',
    'language-not-supported': 'この言語の音声認識に対応していません',
  }[err];
}

// 画面を消さない
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (_) {}
}

// ---------- 会話モード ----------
let convRec = null;
let convSide = null;

function bubble(side, cls, text) {
  const box = $(side + 'Msgs');
  const el = document.createElement('div');
  el.className = 'bubble ' + cls;
  el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  return el;
}
const scrollDown = (side) => { const b = $(side + 'Msgs'); b.scrollTop = b.scrollHeight; };

function setMicUI() {
  document.querySelectorAll('.mic').forEach((b) => {
    const on = convRec && convSide === b.dataset.side;
    b.classList.toggle('rec', !!on);
  });
  $('meMicText').textContent = convSide === 'me' && convRec ? '聞いています…（タップで終了）' : `${L(settings.me).name}で話す`;
  $('partnerMicText').textContent = convSide === 'partner' && convRec ? 'Listening… (tap to stop)' : `Speak ${L(settings.partner).name}`;
}

function startConv(side) {
  if (!SR) return showStatus('このブラウザは音声認識に対応していません。Chromeで開いてください', 0);
  if (convRec) {
    const wasSame = convSide === side;
    convRec.stop();
    if (wasSame) return;
  }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  const other = side === 'me' ? 'partner' : 'me';
  const from = side === 'me' ? settings.me : settings.partner;
  const to = side === 'me' ? settings.partner : settings.me;

  const r = makeRec(from, false);
  convRec = r;
  convSide = side;
  setMicUI();
  keepAwake(true);

  let finalText = '';
  let liveEl = null;

  r.onresult = (e) => {
    let interim = '';
    finalText = '';
    for (let i = 0; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) finalText += res[0].transcript;
      else interim += res[0].transcript;
    }
    const shown = (finalText + interim).trim();
    if (!shown) return;
    if (!liveEl) liveEl = bubble(side, 'self live', shown);
    else { liveEl.textContent = shown; scrollDown(side); }
  };
  r.onerror = (e) => {
    const m = recErrorMessage(e.error);
    if (m) showStatus(m, 0);
  };
  r.onend = async () => {
    if (convRec === r) { convRec = null; convSide = null; }
    setMicUI();
    const text = finalText.trim() || (liveEl ? liveEl.textContent.trim() : '');
    if (!text) { if (liveEl) liveEl.remove(); return; }
    liveEl.textContent = text;
    liveEl.classList.remove('live');
    const tEl = bubble(other, 'other', '…');
    try {
      const t = await translate(text, from, to);
      tEl.textContent = t;
      scrollDown(other);
      logEntries.push({ time: new Date(), from, to, orig: text, trans: t });
      if (settings.tts) speak(t, to);
    } catch (err) {
      tEl.textContent = '⚠ ' + err.message;
      tEl.classList.add('err');
    }
  };
  try { r.start(); } catch (err) { convRec = null; setMicUI(); showStatus('音声認識を開始できませんでした'); }
}

// ---------- 聞き取りモード ----------
let listening = false;
let lRec = null;

function addLine(orig) {
  $('listenHint').hidden = true;
  const box = $('lines');
  const line = document.createElement('div');
  line.className = 'line';
  line.innerHTML = '<div class="o"></div><div class="t">…</div>';
  line.querySelector('.o').textContent = orig;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
  const from = settings.lsrc;
  const to = settings.ltgt;
  translate(orig, from, to).then((t) => {
    line.querySelector('.t').textContent = t;
    box.scrollTop = box.scrollHeight;
    logEntries.push({ time: new Date(), from, to, orig, trans: t });
    if (settings.ltts) speak(t, to);
  }).catch((err) => {
    line.querySelector('.t').textContent = '⚠ ' + err.message;
    line.querySelector('.t').style.color = '#fca5a5';
  });
}

function listenLoop() {
  if (!listening) return;
  const r = makeRec(settings.lsrc, true);
  lRec = r;
  let processed = 0;
  let lastFinal = '';

  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      const txt = res[0].transcript.trim();
      if (res.isFinal) {
        if (i < processed) continue;
        processed = i + 1;
        // Android版Chromeで前の文が重複して返ってくる不具合への対策
        let t = txt;
        if (lastFinal && t.startsWith(lastFinal)) t = t.slice(lastFinal.length).trim();
        lastFinal = txt;
        if (t) addLine(t);
      } else {
        interim += res[0].transcript;
      }
    }
    $('live').textContent = interim;
  };
  r.onerror = (e) => {
    const m = recErrorMessage(e.error);
    if (m && e.error !== 'network') { showStatus(m, 0); stopListen(); }
  };
  r.onend = () => {
    $('live').textContent = '';
    if (listening) setTimeout(listenLoop, 150); // 無音で止まったら自動で再開
  };
  try { r.start(); } catch (_) { if (listening) setTimeout(listenLoop, 500); }
}

function startListen() {
  if (!SR) return showStatus('このブラウザは音声認識に対応していません。Chromeで開いてください', 0);
  listening = true;
  $('listenBtn').textContent = '■ 停止';
  $('listenBtn').classList.add('rec');
  keepAwake(true);
  listenLoop();
}
function stopListen() {
  listening = false;
  if (lRec) { try { lRec.stop(); } catch (_) {} lRec = null; }
  $('listenBtn').textContent = '▶ 聞き取り開始';
  $('listenBtn').classList.remove('rec');
  $('live').textContent = '';
  keepAwake(false);
}

// ---------- 画面の初期化 ----------
function fillSelect(sel, value) {
  sel.innerHTML = LANGS.map((l) => `<option value="${l.code}">${l.name}</option>`).join('');
  sel.value = value;
}

function applySettings() {
  $('meLabel').textContent = '自分：' + L(settings.me).name;
  $('partnerLabel').textContent = L(settings.partner).name;
  $('partnerSide').classList.toggle('flipped', settings.flipped);
  document.documentElement.style.setProperty('--fs', settings.fontScale);
  $('rateVal').textContent = settings.rate.toFixed(1) + '倍';
  setMicUI();
}

function switchMode(mode) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  $('conv').hidden = mode !== 'conv';
  $('listen').hidden = mode !== 'listen';
  if (mode !== 'listen') stopListen();
  if (mode !== 'conv' && convRec) convRec.stop();
  localStorage.setItem('vt-mode', mode);
}

function init() {
  fillSelect($('meLang'), settings.me);
  fillSelect($('partnerLang'), settings.partner);
  fillSelect($('lsrc'), settings.lsrc);
  fillSelect($('ltgt'), settings.ltgt);
  $('ttsChk').checked = settings.tts;
  $('lttsChk').checked = settings.ltts;
  $('rate').value = settings.rate;
  $('fontScale').value = settings.fontScale;
  $('email').value = settings.email;
  addUsage(0);
  applySettings();

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchMode(t.dataset.mode)));
  document.querySelectorAll('.mic').forEach((b) => b.addEventListener('click', () => startConv(b.dataset.side)));

  $('flipBtn').onclick = () => { settings.flipped = !settings.flipped; save(); applySettings(); };
  $('swapBtn').onclick = () => {
    [settings.me, settings.partner] = [settings.partner, settings.me];
    $('meLang').value = settings.me; $('partnerLang').value = settings.partner;
    save(); applySettings();
  };
  $('lswap').onclick = () => {
    [settings.lsrc, settings.ltgt] = [settings.ltgt, settings.lsrc];
    $('lsrc').value = settings.lsrc; $('ltgt').value = settings.ltgt;
    save();
    if (listening) { stopListen(); startListen(); }
  };
  $('lsrc').onchange = (e) => { settings.lsrc = e.target.value; save(); if (listening) { stopListen(); startListen(); } };
  $('ltgt').onchange = (e) => { settings.ltgt = e.target.value; save(); };
  $('lttsChk').onchange = (e) => { settings.ltts = e.target.checked; save(); if (!e.target.checked) speechSynthesis.cancel(); };
  $('listenBtn').onclick = () => (listening ? stopListen() : startListen());

  $('openSettings').onclick = () => $('settings').showModal();
  $('meLang').onchange = (e) => { settings.me = e.target.value; save(); applySettings(); };
  $('partnerLang').onchange = (e) => { settings.partner = e.target.value; save(); applySettings(); };
  $('ttsChk').onchange = (e) => { settings.tts = e.target.checked; save(); };
  $('rate').oninput = (e) => { settings.rate = parseFloat(e.target.value); save(); applySettings(); };
  $('fontScale').oninput = (e) => { settings.fontScale = parseFloat(e.target.value); save(); applySettings(); };
  $('email').onchange = (e) => { settings.email = e.target.value.trim(); save(); };

  $('copyLog').onclick = async () => {
    const txt = logEntries.map((e) =>
      `[${e.time.toLocaleTimeString()}] ${L(e.from).name}: ${e.orig}\n→ ${L(e.to).name}: ${e.trans}`).join('\n\n');
    try { await navigator.clipboard.writeText(txt || '(ログはまだありません)'); showStatus('ログをコピーしました', 2500); }
    catch (_) { showStatus('コピーできませんでした'); }
  };
  $('clearLog').onclick = () => {
    logEntries.length = 0;
    $('meMsgs').innerHTML = ''; $('partnerMsgs').innerHTML = '';
    $('lines').querySelectorAll('.line').forEach((l) => l.remove());
    $('listenHint').hidden = false;
    showStatus('ログを消去しました', 2500);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (listening || convRec)) keepAwake(true);
  });

  switchMode(localStorage.getItem('vt-mode') || 'conv');
  if (!SR) showStatus('このブラウザは音声認識に対応していません。GalaxyのChromeで開いてください', 0);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
