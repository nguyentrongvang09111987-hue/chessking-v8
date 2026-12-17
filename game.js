
import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

const $ = id => document.getElementById(id);
const API = 'https://chessking-v8-server.onrender.com';

const LEVELS = [
  { n: 'Lv1 Beginner', reward: 5, time: 60, depth: 1 },
  { n: 'Lv2 Attacker', reward: 15, time: 45, depth: 2 },
  { n: 'Lv3 Defender', reward: 30, time: 30, depth: 3 },
  { n: 'Lv4 Tactician', reward: 60, time: 20, depth: 3 },
  { n: 'Lv5 Grandmaster', reward: 120, time: 10, depth: 4 }
];

const GLYPH = {
  wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙',
  bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟'
};

const PIECE_PATH = 'assets/pieces/';

let game = new Chess();
let level = 1;
let selected = null;
let legalTargets = [];
let lastMove = null;

let myToken = 0;
let unlocked = 1;

let timeLeft = LEVELS[0].time;
let timerInterval = null;
let fwTimer = null;
let botTimer = null;

let soundOn = localStorage.getItem('ck_sound') !== 'off';
let audioCtx = null;
let thinking = false;
let pendingPromotion = null;
let timeoutExtra = false;
let gameOver = false;
let gameStarted = false;
let rewardPaid = false;

let telegramReady = false;
let profileLoaded = false;
let startingGame = false;
let sessionId = null;
let moveLog = [];
let finishPending = false;

const tg = window.Telegram?.WebApp;

function setMessage(message) {
  $('turn').textContent = message;
}

async function apiRequest(endpoint, method = 'GET', body = null) {
  if (!tg?.initData) {
    throw new Error('Please open ChessKing from Telegram.');
  }

  const options = {
    method,
    headers: {
      'X-Telegram-Init-Data': tg.initData
    }
  };

  if (body !== null) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetch(API + endpoint, options);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || 'Server request failed');
  }

  return data;
}

async function loadProfile() {
  profileLoaded = false;
  setMessage('Connecting to ChessKing Server...');

  if (!tg?.initData) {
    setMessage('⚠️ Please open the game inside Telegram.');
    $('playerStatus').textContent = 'Telegram required';
    return false;
  }

  try {
    const profile = await apiRequest('/api/profile');

    if (!profile.legacyImported) {
      const oldToken = Math.max(
        0,
        Math.min(5, readInt('ck_token', 0))
      );

      const imported = await apiRequest(
        '/api/profile/import-legacy',
        'POST',
        { legacyToken: oldToken }
      );

      myToken = imported.token;
    } else {
      myToken = profile.token;
    }

    const refreshed = await apiRequest('/api/profile');

    myToken = Number(refreshed.token) || 0;
    unlocked = Math.min(
      5,
      Math.max(1, Number(refreshed.unlocked) || 1)
    );

    localStorage.setItem('ck_token', String(myToken));
    localStorage.setItem('ck_unlock', String(unlocked));

    profileLoaded = true;
    telegramReady = true;

    renderLevels();
    render();

    $('playerStatus').textContent =
      'Welcome ' + (refreshed.firstName || 'Player');

    setMessage('✅ Account connected. Press START GAME.');

    return true;
  } catch (error) {
    console.error('Profile error:', error);
    setMessage('⚠️ ' + error.message);
    $('playerStatus').textContent = 'Connection failed';
    return false;
  }
}

function readInt(key, fallback) {
  const value = parseInt(localStorage.getItem(key) || '', 10);
  return Number.isFinite(value) ? value : fallback;
}

function setTurn(color) {
  const fen = game.fen().split(' ');
  fen[1] = color;
  game.load(fen.join(' '));
}

function recordMove(move) {
  moveLog.push({
    from: move.from,
    to: move.to,
    ...(move.promotion ? { promotion: move.promotion } : {})
  });
}

function forceBossTurn() {
  moveLog.push({ type: 'boss_extra_turn' });
  setTurn('b');
}

function note(freq, duration = 0.1, delay = 0, type = 'sine') {
  if (!soundOn) return;

  try {
    if (!audioCtx) {
      audioCtx = new (
        window.AudioContext || window.webkitAudioContext
      )();
    }

    if (audioCtx.state === 'suspended') audioCtx.resume();

    const oscillator = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    oscillator.type = type;
    oscillator.frequency.value = freq;

    gain.gain.setValueAtTime(0.12, audioCtx.currentTime + delay);
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      audioCtx.currentTime + delay + duration
    );

    oscillator.connect(gain);
    gain.connect(audioCtx.destination);

    oscillator.start(audioCtx.currentTime + delay);
    oscillator.stop(audioCtx.currentTime + delay + duration);
  } catch (error) {
    console.warn('Sound unavailable:', error);
  }
}

function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('ck_sound', soundOn ? 'on' : 'off');

  $('soundBtn').textContent = soundOn
    ? '🔊 Sound: On'
    : '🔇 Sound: Off';

  if (soundOn) note(523, 0.2);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function updateTimer() {
  $('timer').textContent = timeLeft + 's';
  $('timer').className = timeLeft <= 10 ? 'danger' : '';

  $('timerLabel').textContent =
    LEVELS[level - 1].n + ': ' +
    LEVELS[level - 1].time + 's / move';
}

function startTimer() {
  stopTimer();

  if (
    !gameStarted ||
    gameOver ||
    game.turn() !== 'w' ||
    thinking ||
    pendingPromotion
  ) return;

  timeLeft = LEVELS[level - 1].time;
  updateTimer();

  timerInterval = setInterval(() => {
    if (
      gameOver ||
      game.turn() !== 'w' ||
      thinking ||
      pendingPromotion
    ) {
      stopTimer();
      return;
    }

    timeLeft--;
    updateTimer();

    if (timeLeft <= 5 && timeLeft > 0) {
      note(880, 0.08);
    }

    if (timeLeft <= 0) {
      stopTimer();
      onTimeout();
    }
  }, 1000);
}

function onTimeout() {
  if (gameOver || game.turn() !== 'w') return;

  pendingPromotion = null;
  $('promotionBox').style.display = 'none';

  timeoutExtra = true;
  forceBossTurn();

  $('timer').textContent = 'TIME OUT!';
  $('timer').className = 'timeout';
  $('turn').textContent = '⏰ TIME OUT! Boss gets 2 moves!';

  note(220, 0.3, 0, 'square');

  botTimer = setTimeout(() => botMove(true), 350);
}

function renderLevels() {
  const container = $('levels');
  container.innerHTML = '';

  LEVELS.forEach((item, index) => {
    const number = index + 1;
    const button = document.createElement('button');

    button.className = 'level-btn';

    if (number === level) button.classList.add('active');
    if (number > unlocked) button.classList.add('locked');

    button.innerHTML =
      (number > unlocked ? '🔒 ' : '') +
      item.n +
      '<small>+' + item.reward + ' Token</small>';

    button.disabled = number > unlocked || gameStarted;

    button.addEventListener('click', () => {
      if (number > unlocked || gameStarted) return;
      level = number;
      resetGame();
    });

    container.appendChild(button);
  });

  $('myToken').textContent = myToken;
  $('currentLevel').textContent = 'LV' + level;
  $('nextReward').textContent =
    '+' + LEVELS[level - 1].reward + ' Token';

  $('soundBtn').textContent = soundOn
    ? '🔊 Sound: On'
    : '🔇 Sound: Off';

  updateTimer();
}

function squareName(row, col) {
  return 'abcdefgh'[col] + (8 - row);
}
