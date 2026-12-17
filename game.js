
import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

const $ = id => document.getElementById(id);
const API = '';

const LEVELS = [
  { n: 'Lv1 Beginner', reward: 5, time: 60, depth: 1 },
  { n: 'Lv2 Attacker', reward: 15, time: 45, depth: 2 },
  { n: 'Lv3 Defender', reward: 30, time: 30, depth: 3 },
  { n: 'Lv4 Tactician', reward: 60, time: 20, depth: 3 },
  { n: 'Lv5 Grandmaster', reward: 120, time: 10, depth: 4 }
];

const GLYPH = {
  wk:'♔',wq:'♕',wr:'♖',wb:'♗',wn:'♘',wp:'♙',
  bk:'♚',bq:'♛',br:'♜',bb:'♝',bn:'♞',bp:'♟'
};

const PIECE_PATH = 'assets/pieces/';

let game = new Chess();
let level = 1;
let unlocked = 1;
let myToken = 0;
let selected = null;
let legalTargets = [];
let lastMove = null;

let timeLeft = 60;
let timerInterval = null;
let botTimer = null;
let fwTimer = null;
let audioCtx = null;

let soundOn = localStorage.getItem('ck_sound') !== 'off';
let thinking = false;
let pendingPromotion = null;
let timeoutExtra = false;
let gameOver = false;
let gameStarted = false;
let rewardPaid = false;

let telegramReady = false;
let profileReady = false;
let starting = false;
let sessionId = null;
let moveLog = [];

function telegramData() {
  return window.Telegram?.WebApp?.initData || '';
}

async function api(path, body = null) {
  const initData = telegramData();

  if (!initData) {
    throw new Error('Please open ChessKing inside Telegram.');
  }

  const options = {
    method: body === null ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Init-Data': initData
    }
  };

  if (body !== null) {
    options.body = JSON.stringify(body);
  }

  const response = await fetch(API + path, options);

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Invalid server response');
  }

  if (!response.ok) {
    throw new Error(data.error || 'Server request failed');
  }

  return data;
}

function updatePlayer(message, color = '') {
  $('playerStatus').textContent = message;
  $('playerStatus').style.color = color || '';
}

async function loadProfile() {
  try {
    updatePlayer('Connecting to server...');

    let profile = await api('/api/profile');

    // Import legacy local Token once, with server-side limit.
    if (!profile.legacyImported) {
      const oldToken = Math.max(
        0,
        Math.min(5, parseInt(localStorage.getItem('ck_token') || '0', 10) || 0)
      );

      const imported = await api('/api/profile/import-legacy', {
        legacyToken: oldToken
      });

      profile.token = imported.token;
      profile.legacyImported = true;
    }

    myToken = Number(profile.token) || 0;
    unlocked = Math.min(5, Math.max(1, Number(profile.unlocked) || 1));

    profileReady = true;
    updatePlayer('Connected', '#21c997');

    renderLevels();
    return true;

  } catch (error) {
    profileReady = false;
    updatePlayer('Connection error', '#ff6464');
    $('turn').textContent = error.message;
    console.error('Profile error:', error);
    return false;
  }
}

function note(freq, duration = 0.1, delay = 0, type = 'sine') {
  if (!soundOn) return;

  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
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
  $('soundBtn').textContent = soundOn ? '🔊 Sound: On' : '🔇 Sound: Off';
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
    LEVELS[level - 1].n + ': ' + LEVELS[level - 1].time + 's / move';
}

function startTimer() {
  stopTimer();

  if (!gameStarted || gameOver || game.turn() !== 'w' ||
      thinking || pendingPromotion) return;

  timeLeft = LEVELS[level - 1].time;
  updateTimer();

  timerInterval = setInterval(() => {
    if (gameOver || game.turn() !== 'w' || thinking || pendingPromotion) {
      stopTimer();
      return;
    }

    timeLeft--;
    updateTimer();

    if (timeLeft <= 5 && timeLeft > 0) note(880, 0.08);

    if (timeLeft <= 0) {
      stopTimer();
      onTimeout();
    }
  }, 1000);
}

function setTurn(color) {
  const fen = game.fen().split(' ');
  fen[1] = color;
  game.load(fen.join(' '));
}

function onTimeout() {
  if (gameOver || game.turn() !== 'w') return;

  pendingPromotion = null;
  $('promotionBox').style.display = 'none';

  // Server replay uses this marker to validate the extra Boss turn.
  moveLog.push({ timeout: true });

  timeoutExtra = true;
  setTurn('b');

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
      item.n + '<small>+' + item.reward + ' Token</small>';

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
  $('nextReward').textContent = '+' + LEVELS[level - 1].reward + ' Token';
  $('soundBtn').textContent = soundOn ? '🔊 Sound: On' : '🔇 Sound: Off';

  updateTimer();
}

function squareName(row, col) {
  return 'abcdefgh'[col] + (8 - row);
}

function render() {
  const board = $('board');
  board.innerHTML = '';

  const matrix = game.board();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = squareName(row, col);
      const cell = document.createElement('div');

      cell.className =
        'square ' + ((row + col) % 2 === 0 ? 'light' : 'dark');

      if (selected === square) cell.classList.add('selected');

      if (lastMove &&
          (lastMove.from === square || lastMove.to === square)) {
        cell.classList.add('last-move');
      }

      const target = legalTargets.find(move => move.to === square);
      const piece = matrix[row][col];

      if (target) {
        cell.classList.add(piece ? 'possible-capture' : 'possible-move');
      }

      if (piece) {
        const img = document.createElement('img');
        const fileKey = piece.color + '_' + piece.type;
        const glyphKey = piece.color + piece.type;

        img.className = 'piece-image';
        img.alt = glyphKey;
        img.draggable = false;
        img.src = PIECE_PATH + fileKey + '.png';

        Object.assign(img.style, {
          display: 'block',
          width: '96%',
          height: '96%',
          objectFit: 'contain',
          objectPosition: 'center',
          pointerEvents: 'none',
          userSelect: 'none',
          filter: 'drop-shadow(1px 3px 3px #0009)'
        });

        img.onerror = function () {
          const fallback = document.createElement('span');
          fallback.textContent = GLYPH[glyphKey];

          Object.assign(fallback.style, {
            display: 'flex',
            width: '100%',
            height: '100%',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 'clamp(27px, 9vw, 48px)',
            lineHeight: '1',
            pointerEvents: 'none',
            textShadow: '0 3px 4px #0009'
          });

          cell.replaceChild(fallback, img);
        };

        cell.appendChild(img);
      }

      cell.addEventListener('click', () => clickSquare(square));
      board.appendChild(cell);
    }
  }

  updateMoveStatus();

  if (gameOver) return;

  if (!gameStarted) {
    $('turn').textContent = 'Press START GAME to play';
  } else if (thinking) {
    $('turn').textContent = '👹 Boss is thinking...';
  } else if (pendingPromotion) {
    $('turn').textContent = 'Choose a promotion piece';
  } else if (game.turn() === 'w') {
    $('turn').textContent = game.isCheck()
      ? '⚠️ Your King is in check!'
      : 'Your turn (White) · ' + LEVELS[level - 1].n;
  } else {
    $('turn').textContent = 'Boss turn (Black)';
  }
}

function updateMoveStatus() {
  $('moveStatus').textContent = 'Moves: ' + game.history().length;
}

function clickSquare(square) {
  if (!gameStarted || gameOver || thinking ||
      pendingPromotion || game.turn() !== 'w') return;

  const piece = game.get(square);

  if (selected) {
    const moves = legalTargets.filter(move => move.to === square);

    if (moves.length) {
      const promotion = moves.find(move => move.promotion);

      if (promotion) {
        pendingPromotion = { from: selected, to: square };
        selected = null;
        legalTargets = [];
        stopTimer();
        $('promotionBox').style.display = 'flex';
        render();
        return;
      }

      makePlayerMove(selected, square);
      return;
    }
  }

  if (piece && piece.color === 'w') {
    selected = square;
    legalTargets = game.moves({ square, verbose: true });
  } else {
    selected = null;
    legalTargets = [];
  }

  render();
}

function choosePromotion(type) {
  if (!pendingPromotion || gameOver || thinking || game.turn() !== 'w') return;

  type = String(type || '').toLowerCase();
  if (!['q', 'r', 'b', 'n'].includes(type)) return;

  const { from, to } = pendingPromotion;

  const legalMove = game.moves({ square: from, verbose: true }).find(
    move => move.to === to && move.promotion === type
  );

  if (!legalMove) return;

  pendingPromotion = null;
  $('promotionBox').style.display = 'none';

  makePlayerMove(from, to, type);
}

function recordMove(move) {
  moveLog.push({
    from: move.from,
    to: move.to,
    ...(move.promotion ? { promotion: move.promotion } : {})
  });
}

function makePlayerMove(from, to, promotion) {
  try {
    const move = game.move({
      from,
      to,
      ...(promotion ? { promotion } : {})
    });

    if (!move) return;

    recordMove(move);
    lastMove = move;
    selected = null;
    legalTargets = [];
    pendingPromotion = null;

    $('promotionBox').style.display = 'none';

    note(move.captured ? 620 : 440, 0.09);
    stopTimer();

    if (checkGameEnd()) return;

    render();
    botTimer = setTimeout(() => botMove(false), 250);

  } catch (error) {
    console.error('Player move error:', error);
  }
}

function pieceValue(piece) {
  return ({ p:100, n:320, b:335, r:500, q:900, k:20000 })[piece.type] || 0;
}

function evaluate(position) {
  if (position.isCheckmate()) return position.turn() === 'b' ? -100000 : 100000;
  if (position.isDraw()) return 0;

  let score = 0;
  const board = position.board();

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const piece = board[row][col];
      if (!piece) continue;

      let value = pieceValue(piece);
      const center =
        3.5 - (Math.abs(3.5 - row) + Math.abs(3.5 - col)) / 2;

      if (piece.type === 'n' || piece.type === 'b') {
        value += center * (piece.type === 'n' ? 12 : 7);
      }

      if (piece.type === 'p') {
        value += (piece.color === 'b' ? row : 7 - row) * 7;
        if (col >= 2 && col <= 5) value += 8;
      }

      if (piece.type === 'q') value += center * 2;

      score += piece.color === 'b' ? value : -value;
    }
  }

  if (position.isCheck()) score += position.turn() === 'w' ? 45 : -45;

  return score;
}

function moveOrder(position, moves) {
  return moves.sort((a, b) => {
    const score = move => {
      let value = 0;

      if (move.captured) {
        value += 10 * pieceValue({ type: move.captured }) -
          pieceValue({ type: move.piece });
      }

      if (move.promotion) value += 800;
      if (move.san.includes('+')) value += 35;
      if (move.san.includes('#')) value += 100000;

      return value;
    };

    return score(b) - score(a);
  });
}

function minimax(position, depth, alpha, beta) {
  if (depth === 0 || position.isGameOver()) return evaluate(position);

  const maximizing = position.turn() === 'b';
  const moves = moveOrder(position, position.moves({ verbose: true }));

  if (maximizing) {
    let best = -Infinity;

    for (const move of moves) {
      position.move({
        from: move.from,
        to: move.to,
        ...(move.promotion ? { promotion: move.promotion } : {})
      });

      const score = minimax(position, depth - 1, alpha, beta);
      position.undo();

      best = Math.max(best, score);
      alpha = Math.max(alpha, best);

      if (beta <= alpha) break;
    }

    return best;
  }

  let best = Infinity;

  for (const move of moves) {
    position.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    const score = minimax(position, depth - 1, alpha, beta);
    position.undo();

    best = Math.min(best, score);
    beta = Math.min(beta, best);

    if (beta <= alpha) break;
  }

  return best;
}

function chooseBotMove() {
  const moves = moveOrder(game, game.moves({ verbose: true }));
  if (!moves.length) return null;

  const depth = LEVELS[level - 1].depth;
  let best = -Infinity;
  let bestMoves = [];

  for (const move of moves) {
    game.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    const score = minimax(game, depth - 1, -Infinity, Infinity);
    game.undo();

    const jitter = Math.random() * (
      level === 1 ? 100 :
      level === 2 ? 35 :
      level === 3 ? 8 :
      level === 4 ? 2 : 0.3
    );

    const total = score + jitter;

    if (total > best) {
      best = total;
      bestMoves = [move];
    } else if (Math.abs(total - best) < 0.001) {
      bestMoves.push(move);
    }
  }

  return bestMoves[Math.floor(Math.random() * bestMoves.length)] || moves[0];
}

function botMove(extraMove = false) {
  if (gameOver || game.turn() !== 'b') return;

  thinking = true;
  stopTimer();
  render();

  botTimer = setTimeout(() => {
    if (gameOver || game.turn() !== 'b') {
      thinking = false;
      render();
      return;
    }

    const move = chooseBotMove();

    if (!move) {
      thinking = false;
      checkGameEnd();
      return;
    }

    const played = game.move({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {})
    });

    if (!played) {
      thinking = false;
      render();
      return;
    }

    recordMove(played);
    lastMove = played;

    note(played.captured ? 330 : 260, 0.09);
    thinking = false;

    if (checkGameEnd()) return;

    if (extraMove && timeoutExtra) {
      timeoutExtra = false;
      setTurn('b');
      render();
      botTimer = setTimeout(() => botMove(false), 350);
      return;
    }

    selected = null;
    legalTargets = [];

    // The timeout rule has now used both Boss moves.
    if (timeoutExtra === false && moveLog.some(item => item.timeout)) {
      // Normal turn after the extra Boss move is already white.
      // No additional turn change is needed.
    }

    render();
    startTimer();

  }, 150);
}

async function payReward() {
  if (rewardPaid || !sessionId) return;

  rewardPaid = true;
  $('turn').textContent = '🏆 Victory! Verifying reward...';

  try {
    const result = await api('/api/game/finish', {
      sessionId,
      moves: moveLog
    });

    myToken = Number(result.token) || 0;
    unlocked = Math.min(5, Math.max(1, Number(result.unlocked) || 1));

    $('myToken').textContent = myToken;

    updatePlayer('Connected', '#21c997');
    renderLevels();

    $('turn').textContent =
      '🏆 CHECKMATE! You win! +' + result.reward + ' Token';

    $('playerStatus').textContent = 'Champion!';

    showFireworks();

  } catch (error) {
    rewardPaid = false;

    $('turn').textContent =
      'Victory detected, but reward verification failed: ' + error.message;

    console.error('Reward verification error:', error);
  }
}

function checkGameEnd() {
  if (!game.isGameOver()) return false;

  gameOver = true;
  stopTimer();
  thinking = false;
  timeoutExtra = false;
  pendingPromotion = null;

  $('promotionBox').style.display = 'none';

  if (game.isCheckmate()) {
    if (game.turn() === 'b') {
      $('playerStatus').textContent = 'Verifying victory...';
      payReward();
    } else {
      $('turn').textContent = '😢 Boss wins! Checkmate.';
      $('playerStatus').textContent = 'Defeated';
      note(196, 0.4);
    }
  } else if (game.isStalemate()) {
    $('turn').textContent = '🤝 Draw by stalemate.';
  } else if (game.isThreefoldRepetition()) {
    $('turn').textContent = '🤝 Draw by repetition.';
  } else if (game.isInsufficientMaterial()) {
    $('turn').textContent = '🤝 Draw: insufficient material.';
  } else if (game.isDraw()) {
    $('turn').textContent = '🤝 Draw game.';
  }

  $('startBtn').textContent = '▶ PLAY AGAIN';
  render();

  return true;
}

function showFireworks() {
  const fireworks = $('fireworks');

  fireworks.innerHTML =
    '<div class="win-box">' +
      '<div class="big">🎉🏆🎉</div>' +
      '<div class="txt">WIN! +' + LEVELS[level - 1].reward + ' Token!</div>' +
      '<div class="sub">You win ' + LEVELS[level - 1].n + '</div>' +
    '</div>';

  fireworks.classList.add('show');

  const emojis = ['🎉','🎊','⭐','✨','🎆','💥','🏆','🪙'];

  if (fwTimer) clearInterval(fwTimer);

  fwTimer = setInterval(() => {
    for (let i = 0; i < 7; i++) {
      const item = document.createElement('div');
      item.className = 'confetti';
      item.textContent = emojis[Math.floor(Math.random() * emojis.length)];
      item.style.left = Math.random() * 100 + '%';
      item.style.animationDuration = (2 + Math.random() * 2) + 's';

      fireworks.appendChild(item);
      setTimeout(() => item.remove(), 4000);
    }
  }, 300);

  try {
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');
  } catch {}

  [523,659,784,1047,784,1047,1319].forEach(
    (freq, index) => note(freq, 0.28, index * 0.13)
  );
}

function stopFireworks() {
  const fireworks = $('fireworks');
  fireworks.classList.remove('show');
  fireworks.innerHTML = '';

  if (fwTimer) {
    clearInterval(fwTimer);
    fwTimer = null;
  }
}

function resetGame() {
  stopTimer();
  stopFireworks();

  if (botTimer) {
    clearTimeout(botTimer);
    botTimer = null;
  }

  game = new Chess();
  selected = null;
  legalTargets = [];
  lastMove = null;
  thinking = false;
  gameOver = false;
  gameStarted = false;
  timeoutExtra = false;
  pendingPromotion = null;
  rewardPaid = false;
  starting = false;
  sessionId = null;
  moveLog = [];

  timeLeft = LEVELS[level - 1].time;

  $('promotionBox').style.display = 'none';
  $('startBtn').textContent = '▶ START GAME';
  $('playerStatus').textContent = 'Ready';

  renderLevels();
  render();
  updateTimer();
}

async function startGame() {
  if (starting || gameStarted) return;

  if (!profileReady) {
    const ready = await loadProfile();
    if (!ready) return;
  }

  starting = true;
  $('startBtn').disabled = true;
  $('turn').textContent = 'Connecting to ChessKing server...';

  try {
    const result = await api('/api/game/start', { level });

    if (!result.sessionId) {
      throw new Error('Server did not provide a game session.');
    }

    sessionId = result.sessionId;
    moveLog = [];
    gameStarted = true;

    $('startBtn').textContent = '▶ GAME STARTED';
    $('playerStatus').textContent = 'Playing';

    renderLevels();
    render();
    startTimer();

  } catch (error) {
    $('turn').textContent = error.message;
    updatePlayer('Connection error', '#ff6464');
    console.error('Start game error:', error);

  } finally {
    starting = false;
    $('startBtn').disabled = false;
  }
}

function showRoadmap() {
  $('roadmapBox').classList.remove('hidden');
  $('roadmapBox').style.display = 'flex';
}

function closeRoadmap() {
  $('roadmapBox').classList.add('hidden');
}

function connectButtons() {
  $('startBtn').addEventListener('click', startGame);
  $('restartBtn').addEventListener('click', resetGame);
  $('soundBtn').addEventListener('click', toggleSound);
  $('roadmapBtn').addEventListener('click', showRoadmap);
  $('closeRoadmapBtn').addEventListener('click', closeRoadmap);

  $('promotionBox').addEventListener('click', event => {
    const button = event.target.closest('[data-piece]');
    if (!button || !event.currentTarget.contains(button)) return;
    choosePromotion(button.dataset.piece);
  });

  $('roadmapBox').addEventListener('click', event => {
    if (event.target === $('roadmapBox')) closeRoadmap();
  });
}

async function init() {
  const tg = window.Telegram?.WebApp;

  if (tg) {
    tg.ready();
    tg.expand();
  }

  connectButtons();
  renderLevels();
  render();
  updateTimer();

  if (!telegramData()) {
    updatePlayer('Open inside Telegram', '#ff6464');
    $('turn').textContent = 'Please launch ChessKing from your Telegram bot.';
    return;
  }

  telegramReady = true;
  await loadProfile();
}

init();
