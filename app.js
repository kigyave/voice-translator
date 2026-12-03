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
function recErrorMessage(err) {
  return {
    'not-allowed': 'マイクが許可されていません。ブラウザの設定でマイクを許可してください',
    'service-not-allowed': '音声認識が使えません。Chromeで開いているか確認してください',
    'audio-capture': 'マイクが見つかりません',
    'language-not-supported': 'この言語の音声認識に対応していません',
  }[err] || '音声認識でエラーが起きました';
}
const FATAL_ERRORS = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];

// 止めるまで聞き続ける音声認識。
// 文が区切れるたびに onFinal、話している途中の文字は onInterim に渡す。
// 無音などで途中で切れても自動で再開し、言いかけの言葉も捨てない。
function createStream(lang, { onInterim, onFinal, onError, onStop }) {
  let active = true;
  let rec = null;
  let stopped = false;
  const finish = () => { if (!stopped) { stopped = true; onStop && onStop(); } };

  function start() {
    if (!active) return finish();
    const r = new SR();
    r.lang = L(lang).sr;
    r.interimResults = true;
    r.continuous = true;
    r.maxAlternatives = 1;
    rec = r;
    let processed = 0;
    let lastFinal = '';
    let pending = '';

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
          if (t) onFinal(t);
        } else {
          interim += res[0].transcript;
        }
      }
      pending = interim.trim();
      onInterim(pending);
    };
    r.onerror = (e) => {
      if (FATAL_ERRORS.includes(e.error)) { active = false; onError(e.error); }
    };
    r.onend = () => {
      // 確定しないまま切れた言葉も翻訳に回す
      if (pending) { onFinal(pending); pending = ''; }
      onInterim('');
      if (active) setTimeout(start, 120);
      else finish();
    };
    try { r.start(); } catch (_) { if (active) setTimeout(start, 500); else finish(); }
  }
  start();
  return {
    stop() {
      active = false;
      try { rec ? rec.stop() : finish(); } catch (_) { finish(); }
    },
  };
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
let conv = null; // { side, stream, liveEl, results: [Promise<翻訳文>] }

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
    b.classList.toggle('rec', !!(conv && conv.side === b.dataset.side));
  });
  $('meMicText').textContent = conv && conv.side === 'me' ? '聞いています…（タップで終了）' : `${L(settings.me).name}で話す`;
  $('partnerMicText').textContent = conv && conv.side === 'partner' ? 'Listening… (tap when done)' : `Speak ${L(settings.partner).name}`;
}

function stopConv() {
  if (!conv) return;
  const c = conv;
  conv = null;
  c.stream.stop();
  setMicUI();
  if (!listening) keepAwake(false);
}

function startConv(side) {
  if (!SR) return showStatus('このブラウザは音声認識に対応していません。Chromeで開いてください', 0);
  if (conv) {
    const same = conv.side === side;
    stopConv();
    if (same) return;
  }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  const other = side === 'me' ? 'partner' : 'me';
  const from = side === 'me' ? settings.me : settings.partner;
  const to = side === 'me' ? settings.partner : settings.me;

  const c = { side, liveEl: null, results: [] };
  c.stream = createStream(from, {
    onInterim(text) {
      if (!text) { if (c.liveEl) { c.liveEl.remove(); c.liveEl = null; } return; }
      if (!c.liveEl) c.liveEl = bubble(side, 'self live', text);
      else { c.liveEl.textContent = text; scrollDown(side); }
    },
    onFinal(text) {
      bubble(side, 'self', text);
      if (c.liveEl) $(side + 'Msgs').appendChild(c.liveEl); // 話し中の表示は常に一番下
      const tEl = bubble(other, 'other', '…');
      c.results.push(translate(text, from, to).then((t) => {
        tEl.textContent = t;
        scrollDown(other);
        logEntries.push({ time: new Date(), from, to, orig: text, trans: t });
        return t;
      }).catch((err) => {
        tEl.textContent = '⚠ ' + err.message;
        tEl.classList.add('err');
        return '';
      }));
    },
    onError(err) {
      showStatus(recErrorMessage(err), 0);
      if (conv === c) stopConv();
    },
    async onStop() {
      // 話し終わってからまとめて読み上げる（マイクが読み上げ音声を拾わないように）
      if (!settings.tts) return;
      for (const p of c.results) {
        const t = await p;
        if (conv) return; // 次の人が話し始めたら読み上げない
        if (t) speak(t, to);
      }
    },
  });
  conv = c;
  setMicUI();
  keepAwake(true);
}

// ---------- 聞き取りモード ----------
let listening = false;
let lStream = null;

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

function startListen() {
  if (!SR) return showStatus('このブラウザは音声認識に対応していません。Chromeで開いてください', 0);
  listening = true;
  $('listenBtn').textContent = '■ 停止';
  $('listenBtn').classList.add('rec');
  keepAwake(true);
  lStream = createStream(settings.lsrc, {
    onInterim: (t) => { $('live').textContent = t; },
    onFinal: addLine,
    onError: (err) => { showStatus(recErrorMessage(err), 0); stopListen(); },
  });
}
function stopListen() {
  listening = false;
  if (lStream) { lStream.stop(); lStream = null; }
  $('listenBtn').textContent = '▶ 聞き取り開始';
  $('listenBtn').classList.remove('rec');
  $('live').textContent = '';
  if (!conv) keepAwake(false);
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
  if (mode !== 'listen' && listening) stopListen();
  if (mode !== 'conv') stopConv();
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
    stopConv();
    [settings.me, settings.partner] = [settings.partner, settings.me];
    $('meLang').value = settings.me; $('partnerLang').value = settings.partner;
    save(); applySettings();
  };
  const restartListen = () => { if (listening) { stopListen(); startListen(); } };
  $('lswap').onclick = () => {
    [settings.lsrc, settings.ltgt] = [settings.ltgt, settings.lsrc];
    $('lsrc').value = settings.lsrc; $('ltgt').value = settings.ltgt;
    save();
    restartListen();
  };
  $('lsrc').onchange = (e) => { settings.lsrc = e.target.value; save(); restartListen(); };
  $('ltgt').onchange = (e) => { settings.ltgt = e.target.value; save(); };
  $('lttsChk').onchange = (e) => { settings.ltts = e.target.checked; save(); if (!e.target.checked) speechSynthesis.cancel(); };
  $('listenBtn').onclick = () => (listening ? stopListen() : startListen());

  $('openSettings').onclick = () => $('settings').showModal();
  $('meLang').onchange = (e) => { stopConv(); settings.me = e.target.value; save(); applySettings(); };
  $('partnerLang').onchange = (e) => { stopConv(); settings.partner = e.target.value; save(); applySettings(); };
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
    if (document.visibilityState === 'visible' && (listening || conv)) keepAwake(true);
  });

  switchMode(localStorage.getItem('vt-mode') || 'conv');
  if (!SR) showStatus('このブラウザは音声認識に対応していません。GalaxyのChromeで開いてください', 0);

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
