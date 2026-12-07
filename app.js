import {
  GAME_SECONDS, normalizeDuration,
  randomSeed, encodeSeed, decodeCode,
  dayKey, dailyPuzzleNumber, dailyGameSeed,
  msToNextLocalMidnight, formatCountdown,
  generateBoard, tileCenter, isAdjacent,
  scoreForWord, findAllBoardWords,
  streakIfAlive, nextStreak,
  isDifficulty, pickPracticeSeed, practiceSeedInfo,
// Versioned like the <script> tag in index.html, and bumped with it. Pages
// serves everything with max-age=600, so without this a returning player can
// get a fresh app.js against a 10-minute-stale core.js — which at best reads
// an old constant and at worst fails to link a newly added export, breaking
// the whole app until the cache expires.
} from './core.js?v=29';

(() => {
  'use strict';

  // ---------- app-local constants ----------
  // Pure game logic (dice, rng, seeds, scoring, board search) lives in core.js
  // so it can be unit-tested with `node --test`. Only DOM/storage-bound state
  // stays here. These two keys are localStorage-only, so they stay app-local.
  const BEST_SCORE_KEY = 'lexigo:best-score';
  const DURATION_KEY = 'lexigo:duration';

  function selectedDuration() {
    try { return normalizeDuration(localStorage.getItem(DURATION_KEY)); } catch (_) { return GAME_SECONDS; }
  }
  function saveDuration(d) {
    try { localStorage.setItem(DURATION_KEY, String(normalizeDuration(d))); } catch (_) { /* ignore */ }
  }
  const durationPhrase = (d) => (d === 120 ? '2 minutes' : '60 seconds');
  const durationShort = (d) => (d === 120 ? '2 min' : '60s');

  // ---------- practice difficulty ----------
  const PRACTICE_KEY = 'lexigo:practice'; // { last, played: { easy: [seed…], … } }
  // Curated boards per difficulty run to 500; remembering every one played would
  // grow storage without bound across difficulty resets, so we keep a rolling
  // window big enough that a repeat is a long way off.
  const PLAYED_MEMORY = 400;

  function loadPractice() {
    try {
      const p = JSON.parse(localStorage.getItem(PRACTICE_KEY)) || {};
      return { last: isDifficulty(p.last) ? p.last : null, played: p.played || {} };
    } catch (_) {
      return { last: null, played: {} };
    }
  }
  function savePractice(obj) {
    try { localStorage.setItem(PRACTICE_KEY, JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
  function playedSeeds(difficulty) {
    const list = loadPractice().played[difficulty];
    return Array.isArray(list) ? list : [];
  }
  // Record the board we just served so the next pick in this difficulty is a
  // board they haven't seen. `recycled` means the pool had been exhausted and
  // pickPracticeSeed started over — drop the old history so it starts clean.
  function recordPracticePlay(difficulty, seed, recycled) {
    const p = loadPractice();
    const prior = recycled ? [] : (Array.isArray(p.played[difficulty]) ? p.played[difficulty] : []);
    p.last = difficulty;
    p.played[difficulty] = [...prior.filter((s) => s !== seed), seed].slice(-PLAYED_MEMORY);
    savePractice(p);
  }

  // ---------- daily puzzle (local date) ----------
  const DAILY_KEY = 'lexigo:daily';

  // Per-device daily record: { day, score, words, puzzle, streak }.
  function loadDaily() {
    try { return JSON.parse(localStorage.getItem(DAILY_KEY)) || null; } catch (_) { return null; }
  }
  function saveDaily(obj) {
    try { localStorage.setItem(DAILY_KEY, JSON.stringify(obj)); } catch (_) { /* ignore */ }
  }
  function playedTodaysDaily() {
    const d = loadDaily();
    return !!(d && d.day === dayKey());
  }
  // Streak only counts if still alive — the last recorded day is today or
  // yesterday. Otherwise a day was missed and the streak is broken.
  function activeStreak() {
    return streakIfAlive(loadDaily());
  }
  // Record today's daily result once; keep the first attempt if replayed.
  function recordDailyResult(score, words, puzzle, duration = GAME_SECONDS) {
    const today = dayKey();
    const stored = loadDaily();
    if (stored && stored.day === today) return; // already recorded today
    saveDaily({ day: today, score, words, puzzle, streak: nextStreak(stored), duration: normalizeDuration(duration) });
  }

  // ---------- dictionary ----------
  let WORDS = null;
  const dictReady = fetch('words.txt')
    .then((r) => r.text())
    .then((text) => {
      WORDS = new Set(text.split('\n').map((w) => w.trim()).filter(Boolean));
    })
    .catch(() => {
      WORDS = new Set();
      showToast("Couldn't load the dictionary — words.txt missing?");
    });

  // ---------- dom refs ----------
  const $ = (id) => document.getElementById(id);
  const screens = {
    start: $('screen-start'),
    play: $('screen-play'),
    summary: $('screen-summary'),
  };
  const boardEl = $('board');
  const boardWrap = document.querySelector('.board-wrap');
  const toastEl = $('toast');

  function showScreen(name) {
    Object.entries(screens).forEach(([k, el]) => el.classList.toggle('hidden', k !== name));
  }

  function showToast(msg, ms = 1800) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    toastEl.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  // ---------- theme ----------
  // Three states: 'light', 'dark', or nothing stored — which means follow the
  // OS. The inline script in index.html has already applied a stored choice
  // before first paint; everything here is the live toggle and the system
  // follow. The card colours themselves are all tokens in styles.css.
  const THEME_KEY = 'lexigo:theme';
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const themeBtn = $('btn-theme');
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  function storedTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      return t === 'light' || t === 'dark' ? t : null;
    } catch (_) { return null; }
  }

  const systemTheme = () => (darkQuery.matches ? 'dark' : 'light');

  function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    // Keep the mobile browser chrome in step with the app card behind it.
    if (themeMeta) themeMeta.setAttribute('content', dark ? '#1c1a19' : '#f3f2f2');
    const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    themeBtn.setAttribute('aria-pressed', String(dark));
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
    $('icon-sun').classList.toggle('hidden', !dark);
    $('icon-moon').classList.toggle('hidden', dark);
  }

  themeBtn.addEventListener('click', () => {
    const next = (storedTheme() || systemTheme()) === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* ignore */ }
    applyTheme(next);
  });

  // Until they pick a side, the OS decides — including mid-session, when the
  // phone flips to dark at sunset.
  darkQuery.addEventListener('change', () => {
    if (!storedTheme()) applyTheme(systemTheme());
  });

  applyTheme(storedTheme() || systemTheme());

  // ---------- game state ----------
  let state = null;

  function newState(seed, mode, { difficulty = null, boardWords = null, duration = selectedDuration() } = {}) {
    const secs = normalizeDuration(duration);
    return {
      seed,
      code: encodeSeed(seed),
      mode, // 'daily' | 'practice' | 'shared'
      difficulty, // practice only: 'easy' | 'medium' | 'hard'
      boardWords, // curated boards know their word total up front; null = count it later
      puzzleNumber: mode === 'daily' ? dailyPuzzleNumber() : null,
      duration: secs,
      letters: generateBoard(seed),
      score: 0,
      foundSet: new Set(),
      foundList: [],
      timeLeft: secs,
      timerHandle: null,
      paused: false,
      path: [],
    };
  }

  const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // The daily's public name. Players compare results across timezones, where
  // "today" is ambiguous but the number isn't — #7 is one board, worldwide.
  const dailyName = (n = state.puzzleNumber) => `Lexigo #${n}`;

  // How this game is labelled in the play header and summary sub-line.
  function gameLabel() {
    if (state.mode === 'daily') return dailyName();
    if (state.difficulty) return `Game ${state.code} · ${titleCase(state.difficulty)}`;
    return `Game ${state.code}`;
  }

  const bestScoreKey = (d = selectedDuration()) => (d === GAME_SECONDS ? BEST_SCORE_KEY : `${BEST_SCORE_KEY}:${d}`);
  function bestScore(d = selectedDuration()) {
    return Number(localStorage.getItem(bestScoreKey(d)) || 0);
  }
  function maybeSaveBestScore(score, d = state.duration) {
    if (score > bestScore(d)) localStorage.setItem(bestScoreKey(d), String(score));
  }

  // ---------- rendering: board ----------
  function renderBoard() {
    boardEl.innerHTML = '';
    state.letters.forEach((letter, idx) => {
      const div = document.createElement('div');
      div.className = 'tile';
      div.textContent = letter;
      div.dataset.idx = String(idx);
      boardEl.appendChild(div);
    });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'trace');
    svg.setAttribute('viewBox', '0 0 320 320');
    svg.id = 'trace-svg';
    boardEl.appendChild(svg);
  }

  function updateTileClasses() {
    boardEl.querySelectorAll('.tile').forEach((el) => {
      const idx = Number(el.dataset.idx);
      el.classList.toggle('active', state.path.includes(idx));
    });
  }

  function updateTraceSVG() {
    const svg = $('trace-svg');
    svg.innerHTML = '';
    if (state.path.length === 0) return;
    const pts = state.path.map((i) => tileCenter(i));
    if (pts.length > 1) {
      const poly = document.createElementNS(svg.namespaceURI, 'polyline');
      poly.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', 'var(--color-accent-600)');
      poly.setAttribute('stroke-width', '13');
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('opacity', '0.6');
      svg.appendChild(poly);
    }
    const start = pts[0];
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    circle.setAttribute('cx', String(start.x));
    circle.setAttribute('cy', String(start.y));
    circle.setAttribute('r', '9');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', '#fff');
    circle.setAttribute('stroke-width', '3');
    svg.appendChild(circle);
  }

  // ---------- word banner ----------
  const banner = $('word-banner'), wbWord = $('wb-word'), wbPts = $('wb-pts');
  function flashBanner(text, pts, kind) {
    wbWord.textContent = text;
    wbPts.textContent = pts != null ? `+${pts}` : '';
    banner.classList.toggle('invalid', kind !== 'valid');
    banner.classList.add('show');
    clearTimeout(flashBanner._t);
    flashBanner._t = setTimeout(() => banner.classList.remove('show'), 1100);
  }

  // ---------- found list ----------
  function renderFoundList() {
    $('found-count').textContent = `Found · ${state.foundList.length}`;
    const list = $('found-list');
    list.innerHTML = '';
    state.foundList.forEach(({ word, pts }) => {
      const span = document.createElement('span');
      span.className = 'wtag';
      span.innerHTML = `${word} <i>${pts}</i>`;
      list.appendChild(span);
    });
    list.scrollTop = list.scrollHeight;
  }

  function updateScoreHud() {
    $('hud-score').textContent = String(state.score).padStart(3, '0');
  }

  // ---------- pointer path tracing ----------
  let pointerActive = false;

  // Only count a tile when the pointer is near its centre, not anywhere inside
  // it. A diagonal swipe grazes the edge of the orthogonal tile it passes; the
  // centre check keeps that graze from being registered as an extra step.
  const HIT_RADIUS_RATIO = 0.40;

  function tileFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const tile = el.closest('.tile');
    if (!tile || !boardEl.contains(tile)) return null;
    const r = tile.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2);
    const dy = y - (r.top + r.height / 2);
    const radius = r.width * HIT_RADIUS_RATIO;
    if (dx * dx + dy * dy > radius * radius) return null;
    return Number(tile.dataset.idx);
  }

  function onPointerDown(e) {
    if (!state || state.paused || screens.play.classList.contains('hidden')) return;
    const idx = tileFromPoint(e.clientX, e.clientY);
    if (idx == null) return;
    e.preventDefault();
    pointerActive = true;
    state.path = [idx];
    updateTileClasses();
    updateTraceSVG();
  }

  function onPointerMove(e) {
    if (!pointerActive || !state) return;
    const idx = tileFromPoint(e.clientX, e.clientY);
    if (idx == null) return;
    const path = state.path;
    if (path.length >= 2 && idx === path[path.length - 2]) {
      path.pop();
      updateTileClasses();
      updateTraceSVG();
    } else if (!path.includes(idx) && isAdjacent(path[path.length - 1], idx)) {
      path.push(idx);
      updateTileClasses();
      updateTraceSVG();
    }
  }

  function onPointerUp() {
    if (!pointerActive || !state) return;
    pointerActive = false;
    submitPath();
  }

  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', onPointerUp);

  function submitPath() {
    const path = state.path;
    state.path = [];
    if (path.length < 3) {
      updateTileClasses();
      updateTraceSVG();
      return;
    }
    const word = path.map((i) => state.letters[i].toLowerCase()).join('');
    updateTileClasses();
    updateTraceSVG();

    if (state.foundSet.has(word)) {
      flashBanner(word.toUpperCase(), null, 'dup');
      return;
    }
    if (!WORDS || !WORDS.has(word)) {
      flashBanner(word.toUpperCase(), null, 'invalid');
      return;
    }
    const pts = scoreForWord(word);
    state.foundSet.add(word);
    state.foundList.push({ word: word.toUpperCase(), pts });
    state.score += pts;
    updateScoreHud();
    renderFoundList();
    flashBanner(word.toUpperCase(), pts, 'valid');
  }

  // ---------- timer ----------
  function formatTime(s) {
    s = Math.max(0, s); // never render a negative clock
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function updateTimerHud() {
    const el = $('hud-time');
    el.textContent = formatTime(state.timeLeft);
    el.classList.toggle('warn', state.timeLeft <= 10 && state.timeLeft > 0);
  }

  function startTimer() {
    stopTimer();
    state.timerHandle = setInterval(() => {
      state.timeLeft -= 1;
      if (state.timeLeft <= 0) {
        // Stop the clock BEFORE ending the game: if endGame ever throws, the
        // interval is already cleared so it can't run on into negative time.
        state.timeLeft = 0;
        stopTimer();
        updateTimerHud();
        endGame();
        return;
      }
      updateTimerHud();
    }, 1000);
  }
  function stopTimer() {
    if (state.timerHandle) clearInterval(state.timerHandle);
    state.timerHandle = null;
  }

  // ---------- pause ----------
  function setPaused(paused) {
    state.paused = paused;
    $('pause-overlay').classList.toggle('hidden', !paused);
    boardWrap.classList.toggle('paused', paused);
    $('icon-pause').classList.toggle('hidden', paused);
    $('icon-play').classList.toggle('hidden', !paused);
    if (paused) stopTimer(); else startTimer();
  }

  // ---------- game flow ----------
  function shareUrl(code, mode, duration = GAME_SECONDS) {
    if (mode === 'daily') {
      return duration === 120
        ? `${location.origin}${location.pathname}?t=120`
        : `${location.origin}${location.pathname}`;
    }
    return duration === 120
      ? `${location.origin}${location.pathname}?g=${code}&t=120`
      : `${location.origin}${location.pathname}?g=${code}`;
  }

  function startGame(seed, mode = 'practice', opts = {}) {
    if (state) stopTimer(); // clear a prior game's timer before we replace state
    state = newState(seed, mode, opts);
    const urlQuery = state.duration === 120 ? `?g=${state.code}&t=120` : `?g=${state.code}`;
    history.replaceState(null, '', urlQuery);
    $('game-code-tag').textContent = state.mode === 'daily'
      ? dailyName().toUpperCase()
      : `GAME ${state.code}`;
    $('game-difficulty-tag').textContent = state.difficulty ? state.difficulty.toUpperCase() : '';
    $('game-difficulty-tag').classList.toggle('hidden', !state.difficulty);
    renderBoard();
    updateScoreHud();
    updateTimerHud();
    renderFoundList();
    banner.classList.remove('show');
    setPaused(false); // also (re)starts the timer
    showScreen('play');
  }

  // A shared code that turns out to be one of the curated boards is framed the
  // way practice frames it — difficulty tag, and the word total on the summary.
  // That holds however the code arrived: suggested here, typed in from a
  // friend, or opened from a ?g= link. Uncurated codes just play as before.
  function startShared(seed, duration = selectedDuration()) {
    const info = practiceSeedInfo(seed);
    startGame(seed, 'shared', info ? { difficulty: info.difficulty, boardWords: info.words, duration } : { duration });
  }

  function renderChips(container, items, extraClass) {
    const frag = document.createDocumentFragment();
    items.forEach(({ word, pts }) => {
      const span = document.createElement('span');
      span.className = extraClass ? `wtag ${extraClass}` : 'wtag';
      span.innerHTML = `${word} <i>${pts}</i>`;
      frag.appendChild(span);
    });
    container.innerHTML = '';
    container.appendChild(frag);
  }

  function endGame() {
    stopTimer();
    maybeSaveBestScore(state.score, state.duration);
    if (state.mode === 'daily') {
      recordDailyResult(state.score, state.foundList.length, state.puzzleNumber, state.duration);
    }
    const { score, foundList, foundSet } = state;
    $('summary-sub').textContent = state.duration === 120
      ? `Time's up · 2 min · ${gameLabel()}`
      : `Time's up · ${gameLabel()}`;
    // The daily is the only mode that feeds the streak, so it's the only one
    // that gets to show it off. Read it after recordDailyResult so today counts.
    const streak = state.mode === 'daily' ? activeStreak() : 0;
    $('summary-streak-val').textContent = String(streak);
    $('summary-streak').classList.toggle('hidden', streak <= 0);
    $('summary-score').textContent = String(score);
    $('summary-words').textContent = String(foundList.length);
    const best = foundList.reduce((a, b) => {
      if (!a) return b;
      if (b.pts !== a.pts) return b.pts > a.pts ? b : a;
      return b.word.length > a.word.length ? b : a;
    }, null);
    $('summary-best-word').textContent = best ? best.word : '—';
    // Replay stays in the difficulty just played, so say which one it'll serve.
    $('btn-replay').textContent = state.difficulty
      ? `New ${titleCase(state.difficulty)} board`
      : 'Practice';

    renderChips($('summary-list'), foundList);
    showScreen('summary');

    // Missed words: every valid board word the player didn't find, best first.
    // Deferred a tick so the summary paints immediately, then fills in.
    // Curated practice boards already know their total, so the "of N" lands
    // immediately — worth it on hard, where a low raw score reads much better
    // next to how few words the board held in the first place.
    $('found-label').textContent = state.boardWords
      ? `Your words · ${foundList.length} of ${state.boardWords}`
      : `Your words · ${foundList.length}`;
    $('missed-label').textContent = 'Finding every word…';
    $('missed-list').innerHTML = '';
    const boardLetters = state.letters.slice();
    setTimeout(() => {
      const all = findAllBoardWords(boardLetters, WORDS);
      const missed = [];
      all.forEach((w) => {
        if (!foundSet.has(w)) missed.push({ word: w.toUpperCase(), pts: scoreForWord(w) });
      });
      missed.sort((a, b) => b.word.length - a.word.length || (a.word < b.word ? -1 : 1));
      $('found-label').textContent = all.size
        ? `Your words · ${foundList.length} of ${all.size}`
        : `Your words · ${foundList.length}`;
      if (!all.size) {
        $('missed-label').classList.add('hidden');
      } else if (missed.length === 0) {
        $('missed-label').classList.remove('hidden');
        $('missed-label').textContent = 'You found every word — perfect!';
      } else {
        $('missed-label').classList.remove('hidden');
        $('missed-label').textContent = `Missed · ${missed.length}`;
        renderChips($('missed-list'), missed, 'missed');
      }
    }, 0);
  }

  // ---------- start screen ----------
  // A shared URL lands here (not straight in the game) so first-timers see the
  // rules. pendingSeed holds the invited board until they press play.
  let pendingSeed = null;
  let pendingDuration = null;
  let countdownHandle = null;

  function stopCountdown() {
    if (countdownHandle) clearInterval(countdownHandle);
    countdownHandle = null;
  }
  function startCountdown() {
    stopCountdown();
    const tick = () => {
      const ms = msToNextLocalMidnight();
      $('daily-countdown').textContent = formatCountdown(ms);
      if (ms <= 0) renderDailyLanding(); // rolled into a new day → show the new puzzle
    };
    tick();
    countdownHandle = setInterval(tick, 1000);
  }

  // The daily area is either "Play Today's Lexigo" or, once played today, a done
  // card with your result + a countdown to the next puzzle (the once/day lock).
  function renderDailyLanding() {
    const done = playedTodaysDaily();
    $('btn-daily').classList.toggle('hidden', done);
    $('daily-done').classList.toggle('hidden', !done);
    // With the daily locked, promote Practice to the primary action.
    $('btn-practice').classList.toggle('btn-primary', done);
    $('btn-practice').classList.toggle('btn-secondary', !done);

    if (done) {
      const d = loadDaily();
      // Numbered off today's date, not the stored record: the card only ever
      // shows today's result, and a record written before the numbering landed
      // carries a number from the old epoch.
      $('daily-done-title').textContent = `${dailyName(dailyPuzzleNumber())} — done`;
      $('daily-done-score').textContent =
        `You scored ${d.score} · ${d.words} ${d.words === 1 ? 'word' : 'words'}`;
      startCountdown();
    } else {
      $('btn-daily').textContent = "Play Today's Lexigo";
      stopCountdown();
    }
    renderStreakFooter();
  }

  function renderStreakFooter() {
    const streak = activeStreak();
    const best = bestScore();
    $('streak-val').textContent = String(streak);
    $('best-score').textContent = String(best);
    $('streak-stat').classList.toggle('hidden', streak <= 0);
    $('best-stat').classList.toggle('hidden', best <= 0);
    $('start-foot').classList.toggle('hidden', streak <= 0 && best <= 0);
  }

  function enterInviteMode(seed, duration = null) {
    // Arrived via a shared ?g= link: primary CTA becomes that board.
    pendingSeed = seed;
    pendingDuration = duration;
    const code = encodeSeed(seed);
    // If they were sent a curated board, name the mode in the same tag — the
    // point of a suggested board is that both players know what they're facing.
    // A second tag would sit on the invite card's own accent tint and vanish.
    const info = practiceSeedInfo(seed);
    const parts = [`GAME ${code}`];
    if (info) parts.push(info.difficulty.toUpperCase());
    if (duration === 120) parts.push('2 MIN');
    $('invite-code').textContent = parts.join(' · ');
    $('invite').classList.remove('hidden');
    $('btn-daily').textContent = `Play game ${code}`;
  }

  $('btn-daily').addEventListener('click', () => {
    const duration = pendingDuration ?? selectedDuration();
    if (pendingSeed != null) startShared(pendingSeed, duration);
    else startGame(dailyGameSeed(WORDS), 'daily', { duration });
  });

  // ---------- settings sheet (1 min / 2 min round duration) ----------
  const settingsSheet = $('settings-sheet');

  function applyDurationUI() {
    const d = selectedDuration();
    $('start-kicker').textContent = d === 120 ? '2-minute word hunt' : '60-second word hunt';
    const mediumDesc = $('medium-diff-desc');
    if (mediumDesc) mediumDesc.textContent = `A balanced board. A fair fight in ${durationPhrase(d)}.`;
    document.querySelectorAll('.duration-opt').forEach((el) => {
      el.classList.toggle('last', Number(el.dataset.duration) === d);
    });
    renderStreakFooter();
  }

  function openSettingsSheet() {
    applyDurationUI();
    settingsSheet.classList.remove('hidden');
  }
  function closeSettingsSheet() {
    settingsSheet.classList.add('hidden');
  }

  $('btn-settings').addEventListener('click', openSettingsSheet);
  $('btn-settings-close').addEventListener('click', closeSettingsSheet);
  settingsSheet.addEventListener('click', (e) => { if (e.target === settingsSheet) closeSettingsSheet(); });
  document.querySelectorAll('.duration-opt').forEach((el) => {
    el.addEventListener('click', () => {
      const d = normalizeDuration(el.dataset.duration);
      saveDuration(d);
      applyDurationUI();
      closeSettingsSheet();
      showToast(`Round set to ${durationPhrase(d)}`);
    });
  });
  applyDurationUI();

  // ---------- practice sheet ----------
  const practiceSheet = $('practice-sheet');

  function openPracticeSheet() {
    const { last } = loadPractice();
    document.querySelectorAll('#practice-sheet .diff-opt').forEach((el) => {
      el.classList.toggle('last', el.dataset.difficulty === last);
    });
    practiceSheet.classList.remove('hidden');
  }
  function closePracticeSheet() {
    practiceSheet.classList.add('hidden');
  }

  // Serve a curated board for the chosen difficulty. If the manifest can't
  // supply one (unknown difficulty, or seeds.js somehow empty) practice still
  // starts — it just falls back to an unrated random board, as it did before
  // difficulties existed.
  function startPractice(difficulty) {
    const pick = isDifficulty(difficulty)
      ? pickPracticeSeed(difficulty, playedSeeds(difficulty))
      : null;
    if (!pick) {
      startGame(randomSeed(), 'practice');
      return;
    }
    recordPracticePlay(difficulty, pick.seed, pick.recycled);
    startGame(pick.seed, 'practice', { difficulty, boardWords: pick.words });
  }

  // "Another board" from the summary/shuffle: stay in the difficulty they're
  // playing, or the last one they chose if there's no game in flight.
  function startAnotherPractice() {
    const difficulty = (state && state.difficulty) || loadPractice().last;
    if (isDifficulty(difficulty)) startPractice(difficulty);
    else startGame(randomSeed(), 'practice');
  }

  $('btn-practice').addEventListener('click', openPracticeSheet);
  $('btn-practice-close').addEventListener('click', closePracticeSheet);
  practiceSheet.addEventListener('click', (e) => { if (e.target === practiceSheet) closePracticeSheet(); });
  document.querySelectorAll('#practice-sheet .diff-opt').forEach((el) => {
    el.addEventListener('click', () => {
      closePracticeSheet();
      startPractice(el.dataset.difficulty);
    });
  });

  // ---------- viewport tracking (keyboard-aware sheet positioning) ----------
  // On mobile the on-screen keyboard shrinks the *visual* viewport without
  // resizing .app, so anything pinned via `inset:0` (like the shared-game
  // sheet) can end up hidden behind the keyboard. Mirror the live visual
  // viewport into CSS vars so mobile styles can size against it instead.
  function syncViewportVars() {
    const vv = window.visualViewport;
    const root = document.documentElement.style;
    root.setProperty('--vvh', `${vv ? vv.height : window.innerHeight}px`);
    root.setProperty('--vv-top', `${vv ? vv.offsetTop : 0}px`);
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportVars);
    window.visualViewport.addEventListener('scroll', syncViewportVars);
  } else {
    window.addEventListener('resize', syncViewportVars);
  }
  syncViewportVars();

  // ---------- shared-game sheet (segmented 6-digit code entry) ----------
  const sharedSheet = $('shared-sheet');
  const codeBoxes = Array.from(document.querySelectorAll('#code-boxes .code-box'));
  const codeValue = () => codeBoxes.map((b) => b.value).join('');

  function updatePlayShared() {
    $('btn-play-shared').disabled = codeValue().length !== 6;
    // A suggestion stays highlighted only while its code is the one in the
    // boxes — typing over it drops the highlight.
    const code = codeValue();
    suggestOpts.forEach((el) => el.classList.toggle('picked', el.dataset.code === code));
  }

  // ---------- suggested boards ----------
  // Opening this sheet with no code from a friend used to be a dead end. Draw
  // one curated board per difficulty so there's always a board worth sharing —
  // the same manifest practice serves from, skipping boards this player has
  // already been dealt in that mode. Tapping one loads its code into the boxes
  // rather than launching straight into the game: the code is the thing being
  // shared, so it should be on screen before the 60 seconds start.
  const suggestOpts = Array.from(document.querySelectorAll('.suggest-opt'));

  function drawSuggestions() {
    suggestOpts.forEach((el) => {
      const difficulty = el.dataset.difficulty;
      const pick = pickPracticeSeed(difficulty, playedSeeds(difficulty));
      // No curated boards for that mode (an empty manifest) — drop the row
      // rather than offer a code that isn't the difficulty it claims to be.
      el.classList.toggle('hidden', !pick);
      if (!pick) return;
      el.dataset.code = encodeSeed(pick.seed);
      el.querySelector('.suggest-code').textContent = encodeSeed(pick.seed);
    });
    $('suggest').classList.toggle('hidden', suggestOpts.every((el) => el.classList.contains('hidden')));
  }

  function fillCode(code) {
    codeBoxes.forEach((box, i) => { box.value = code[i] || ''; });
    $('code-err').textContent = '';
    updatePlayShared();
  }

  suggestOpts.forEach((el) => {
    el.addEventListener('click', () => {
      fillCode(el.dataset.code || '');
      $('btn-play-shared').focus({ preventScroll: true });
    });
  });
  $('btn-suggest-redraw').addEventListener('click', drawSuggestions);
  // preventScroll keeps focusing a box from nudging the framed page behind the
  // sheet (an overflow:hidden container can still be scroll-jumped by focus).
  const focusBox = (el) => el.focus({ preventScroll: true });

  function openSharedSheet() {
    codeBoxes.forEach((b) => { b.value = ''; });
    $('code-err').textContent = '';
    drawSuggestions();
    updatePlayShared();
    sharedSheet.classList.remove('hidden');
    // Deliberately not focusing the first box any more: the sheet now offers
    // suggested boards below the code entry, and on mobile an auto-opened
    // keyboard would cover them. Tapping a box still opens it as before.
  }
  function closeSharedSheet() {
    sharedSheet.classList.add('hidden');
  }

  codeBoxes.forEach((box, i) => {
    box.addEventListener('input', () => {
      box.value = box.value.replace(/\D/g, '').slice(-1); // keep last digit typed
      $('code-err').textContent = '';
      if (box.value && i < codeBoxes.length - 1) focusBox(codeBoxes[i + 1]);
      updatePlayShared();
    });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && i > 0) {
        e.preventDefault();
        codeBoxes[i - 1].value = '';
        focusBox(codeBoxes[i - 1]);
        updatePlayShared();
      } else if (e.key === 'ArrowLeft' && i > 0) {
        e.preventDefault(); focusBox(codeBoxes[i - 1]);
      } else if (e.key === 'ArrowRight' && i < codeBoxes.length - 1) {
        e.preventDefault(); focusBox(codeBoxes[i + 1]);
      } else if (e.key === 'Enter' && !$('btn-play-shared').disabled) {
        $('btn-play-shared').click();
      }
    });
    box.addEventListener('focus', () => box.select());
    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6).split('');
      let idx = i;
      digits.forEach((d) => { if (idx <= codeBoxes.length - 1) codeBoxes[idx++].value = d; });
      focusBox(codeBoxes[Math.min(idx, codeBoxes.length - 1)]);
      updatePlayShared();
    });
  });

  $('btn-shared-open').addEventListener('click', openSharedSheet);
  $('btn-sheet-close').addEventListener('click', closeSharedSheet);
  sharedSheet.addEventListener('click', (e) => { if (e.target === sharedSheet) closeSharedSheet(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!sharedSheet.classList.contains('hidden')) closeSharedSheet();
    else if (!practiceSheet.classList.contains('hidden')) closePracticeSheet();
    else if (!settingsSheet.classList.contains('hidden')) closeSettingsSheet();
    // Escape out of a play-screen dialog is the cautious answer: stay in the
    // game, clock resumed, same as pressing the cancel button.
    else if (!leaveDialog.classList.contains('hidden')) dismissPlayDialog(leaveDialog);
    else if (!shuffleDialog.classList.contains('hidden')) dismissPlayDialog(shuffleDialog);
  });
  $('btn-play-shared').addEventListener('click', () => {
    const seed = decodeCode(codeValue());
    if (seed == null) {
      $('code-err').textContent = 'Enter a valid 6-digit code.';
      return;
    }
    closeSharedSheet();
    startShared(seed);
  });

  // ---------- play screen actions ----------
  $('btn-pause').addEventListener('click', () => setPaused(!state.paused));
  $('btn-resume').addEventListener('click', () => setPaused(false));

  // Both play-screen dialogs hold the clock while they're open and hand the
  // time back if the player backs out — deciding shouldn't cost seconds.
  let wasPausedBeforeDialog = false;
  function openPlayDialog(dialog) {
    wasPausedBeforeDialog = state.paused;
    stopTimer();
    dialog.classList.remove('hidden');
  }
  function dismissPlayDialog(dialog) {
    dialog.classList.add('hidden');
    if (!wasPausedBeforeDialog) startTimer();
  }

  const shuffleDialog = $('shuffle-dialog');
  $('btn-shuffle').addEventListener('click', () => openPlayDialog(shuffleDialog));
  $('btn-shuffle-cancel').addEventListener('click', () => dismissPlayDialog(shuffleDialog));
  $('btn-shuffle-confirm').addEventListener('click', () => {
    shuffleDialog.classList.add('hidden');
    startAnotherPractice();
  });

  // The wordmark doubles as the way home mid-game, so it asks first: a mis-tap
  // on the header shouldn't cost a round. Both answers are ways out — "Leave
  // game" goes home, "Keep playing" returns to the board with the clock intact.
  const leaveDialog = $('leave-dialog');
  $('btn-brand-home').addEventListener('click', () => openPlayDialog(leaveDialog));
  $('btn-leave-cancel').addEventListener('click', () => dismissPlayDialog(leaveDialog));
  $('btn-leave-confirm').addEventListener('click', () => {
    leaveDialog.classList.add('hidden');
    goHome();
  });

  // ---------- summary screen actions ----------
  $('btn-replay').addEventListener('click', startAnotherPractice);

  // Leave the finished game behind and return to the start screen. The daily
  // landing is re-rendered so a just-played daily immediately shows as done.
  function goHome() {
    if (state) stopTimer();
    pendingSeed = null;
    pendingDuration = null;
    $('invite').classList.add('hidden');
    history.replaceState(null, '', location.pathname);
    renderDailyLanding();
    showScreen('start');
  }
  $('btn-home').addEventListener('click', goHome);

  // ---------- sharing ----------
  // A daily invites the reader to the same puzzle number; any other board
  // invites them to that exact board, which the link carries.
  const DAILY_CTA = 'Can you beat me? 👇';
  const boardCta = (d) => `Same board, same ${durationShort(d)} — beat me 👇`;

  function composeShare({ title, score, words, streak, duration = GAME_SECONDS, cta }) {
    const ptLabel = score === 1 ? 'point' : 'points';
    const wordLabel = words === 1 ? 'word' : 'words';
    const streakLine = streak > 0 ? `🔥 ${streak} day streak\n` : '';
    return `🔤 ${title} — ${score} ${ptLabel} in ${durationPhrase(duration)}\n`
      + `📝 ${words} ${wordLabel} found\n`
      + streakLine
      + `\n${cta}`;
  }

  // From the game just finished.
  function shareMessage() {
    const daily = state.mode === 'daily';
    return composeShare({
      title: daily ? dailyName() : state.difficulty ? `Lexigo ${titleCase(state.difficulty)}` : 'Lexigo',
      score: state.score,
      words: state.foundList.length,
      streak: daily ? activeStreak() : 0,
      duration: state.duration,
      cta: daily ? DAILY_CTA : boardCta(state.duration),
    });
  }

  // From the stored record instead, for the done card on the start screen —
  // the player may have arrived on a fresh load with no game in memory, hours
  // after playing. Numbered off today's date for the same reason the card is:
  // a record written before numbering landed carries the old epoch's number.
  function dailyShareMessage() {
    const d = loadDaily();
    if (!d) return null;
    return composeShare({
      title: dailyName(dailyPuzzleNumber()),
      score: d.score,
      words: d.words,
      streak: activeStreak(),
      duration: normalizeDuration(d.duration),
      cta: DAILY_CTA,
    });
  }

  async function shareResult(text, url) {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Lexigo', text, url });
      } catch (_) { /* user cancelled */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      showToast('Result copied to clipboard');
    } catch (_) {
      showToast('Could not copy result');
    }
  }

  $('btn-share').addEventListener('click', () => {
    shareResult(shareMessage(), shareUrl(state.code, state.mode, state.duration));
  });
  $('btn-share-daily').addEventListener('click', () => {
    const text = dailyShareMessage();
    const d = loadDaily();
    if (text && d) shareResult(text, shareUrl(null, 'daily', normalizeDuration(d.duration)));
  });

  // ---------- boot ----------
  async function boot() {
    $('btn-daily').disabled = true;
    $('btn-daily').textContent = 'Loading…';

    const params = new URLSearchParams(location.search);
    const shared = params.get('g') ? decodeCode(params.get('g')) : null;
    const invitedDuration = params.has('t') ? normalizeDuration(params.get('t')) : null;

    showScreen('start');

    await dictReady;
    $('btn-daily').disabled = false;
    // A ?g= link that is today's daily board is treated as the daily itself (so a
    // reload mid-daily, or opening someone's daily link, shows the daily framing),
    // not an "invited" shared game.
    if (shared != null && shared !== dailyGameSeed(WORDS)) {
      enterInviteMode(shared, invitedDuration);
      renderStreakFooter();
    } else {
      pendingDuration = invitedDuration;
      if (invitedDuration != null) {
        $('start-kicker').textContent = invitedDuration === 120 ? '2-minute word hunt' : '60-second word hunt';
      }
      renderDailyLanding();
    }
  }
  boot();
})();
