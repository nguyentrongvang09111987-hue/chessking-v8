import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';
const $ = id => document.getElementById(id);
const LEVELS = [
  { n: 'Lv1 Beginner', reward: 5, time: 60, depth: 1 },
  { n: 'Lv2 Attacker', reward: 15, time: 45, depth: 2 },
  { n: 'Lv3 Defender', reward: 30, time: 30, depth: 3 },
  { n: 'Lv4 Tactician', reward: 60, time: 20, depth: 3 },
  { n: 'Lv5 Grandmaster', reward: 120, time: 10, depth: 4 }
];
const GLYPH = { wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙', bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟' };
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
let sessionId = null;
let moveList = [];

function readInt(key, fallback) { const v = parseInt(localStorage.getItem(key) || '', 10); return Number.isFinite(v) ? v : fallback; }

// --- API NỐI POSTGRESQL ---
async function api(path, body){
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type':'application/json', 'X-Telegram-Init-Data': window.Telegram?.WebApp?.initData || '' },
    body: body ? JSON.stringify(body) : undefined
  });
  if(!r.ok) throw new Error('API '+r.status);
  return r.json();
}
async function loadProfile(){
  try{
    const p = await api('/api/profile');
    if(typeof p.token === 'number'){ myToken = p.token; unlocked = p.unlocked; }
    const old = readInt('ck_token', 0);
    if(old > 0 && !p.legacyImported){
      try{
        const imp = await api('/api/profile/import-legacy', { legacyToken: old });
        myToken = imp.token;
        localStorage.setItem('ck_token','0');
      }catch(e){}
    }
  }catch(e){ myToken = readInt('ck_token',0); unlocked = readInt('ck_unlock',1); }
  renderLevels(); render();
}
function copyInviteLink(){
  const myId = window.Telegram?.WebApp?.initDataUnsafe?.user?.id || 'guest';
  const link = 'https://t.me/ChessKingBot?startapp=invite_' + myId;
  if(navigator.clipboard) navigator.clipboard.writeText(link);
  alert('Đã copy link mời bạn!\n' + link);
}

function setTurn(color) { const fen = game.fen().split(' '); fen[1] = color; game.load(fen.join(' ')); }
function note(freq, duration = 0.1, delay = 0, type = 'sine') {
  if (!soundOn) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.12, audioCtx.currentTime + delay);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + duration);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(audioCtx.currentTime + delay); o.stop(audioCtx.currentTime + delay + duration);
  } catch(e){}
}
function toggleSound() { soundOn = !soundOn; localStorage.setItem('ck_sound', soundOn ? 'on' : 'off'); $('soundBtn').textContent = soundOn ? '🔊 Sound: On' : '🔇 Sound: Off'; if (soundOn) note(523, 0.2); }
function stopTimer() { if (timerInterval) { clearInterval(timerInterval); timerInterval = null; } }
function updateTimer() { $('timer').textContent = timeLeft + 's'; $('timer').className = timeLeft <= 10 ? 'danger' : ''; $('timerLabel').textContent = LEVELS[level - 1].n + ': ' + LEVELS[level - 1].time + 's / move'; }
function startTimer() { stopTimer(); if (!gameStarted || gameOver || game.turn() !== 'w' || thinking || pendingPromotion) return; timeLeft = LEVELS[level - 1].time; updateTimer(); timerInterval = setInterval(() => { if (gameOver || game.turn() !== 'w' || thinking || pendingPromotion) { stopTimer(); return; } timeLeft--; updateTimer(); if (timeLeft <= 5 && timeLeft > 0) note(880, 0.08); if (timeLeft <= 0) { stopTimer(); onTimeout(); } }, 1000); }
function onTimeout() { if (gameOver || game.turn() !== 'w') return; pendingPromotion = null; $('promotionBox').style.display = 'none'; timeoutExtra = true; setTurn('b'); $('timer').textContent = 'TIME OUT!'; $('timer').className = 'timeout'; $('turn').textContent = '⏰ TIME OUT! Boss gets 2 moves!'; note(220, 0.3, 0, 'square'); botTimer = setTimeout(() => botMove(true), 350); }
function renderLevels() { const c = $('levels'); c.innerHTML = ''; LEVELS.forEach((item, i) => { const n = i + 1; const b = document.createElement('button'); b.className = 'level-btn'; if (n === level) b.classList.add('active'); if (n > unlocked) b.classList.add('locked'); b.innerHTML = (n > unlocked ? '🔒 ' : '') + item.n + '<small>+' + item.reward + ' Token</small>'; b.disabled = n > unlocked; b.addEventListener('click', () => { if (n > unlocked) return; level = n; resetGame(); }); c.appendChild(b); }); $('myToken').textContent = myToken; $('currentLevel').textContent = 'LV' + level; $('nextReward').textContent = '+' + LEVELS[level - 1].reward + ' Token'; $('soundBtn').textContent = soundOn ? '🔊 Sound: On' : '🔇 Sound: Off'; updateTimer(); }
function squareName(r, col) { return 'abcdefgh'[col] + (8 - r); }
function render() {
  const board = $('board'); board.innerHTML = ''; const matrix = game.board();
  for (let row = 0; row < 8; row++) { for (let col = 0; col < 8; col++) {
    const sq = squareName(row, col); const cell = document.createElement('div');
    cell.className = 'square ' + ((row + col) % 2 === 0 ? 'light' : 'dark');
    if (selected === sq) cell.classList.add('selected');
    if (lastMove && (lastMove.from === sq || lastMove.to === sq)) cell.classList.add('last-move');
    const target = legalTargets.find(m => m.to === sq); const piece = matrix[row][col];
    if (target) cell.classList.add(piece ? 'possible-capture' : 'possible-move');
    if (piece) {
      const img = document.createElement('img'); const fileKey = piece.color + '_' + piece.type; const glyphKey = piece.color + piece.type;
      img.className = 'piece-image'; img.alt = glyphKey; img.draggable = false; img.src = PIECE_PATH + fileKey + '.png';
      img.style.display = 'block'; img.style.width = '96%'; img.style.height = '96%'; img.style.objectFit = 'contain'; img.style.pointerEvents = 'none';
      img.onerror = function(){ const f = document.createElement('span'); f.textContent = GLYPH[glyphKey]; f.style.display='flex'; f.style.width='100%'; f.style.height='100%'; f.style.alignItems='center'; f.style.justifyContent='center'; f.style.fontSize='clamp(27px, 9vw, 48px)'; cell.replaceChild(f, img); };
      cell.appendChild(img);
    }
    cell.addEventListener('click', () => clickSquare(sq)); board.appendChild(cell);
  }}
  updateMoveStatus();
  if (gameOver) return;
  if (!gameStarted) $('turn').textContent = 'Press START GAME to play';
  else if (thinking) $('turn').textContent = '👹 Boss is thinking...';
  else if (pendingPromotion) $('turn').textContent = 'Choose a promotion piece';
  else if (game.turn() === 'w') $('turn').textContent = game.isCheck() ? '⚠️ Your King is in check!' : 'Your turn (White) · ' + LEVELS[level - 1].n;
  else $('turn').textContent = 'Boss turn (Black)';
}
function updateMoveStatus() { $('moveStatus').textContent = 'Moves: ' + game.history().length; }
function clickSquare(sq) {
  if (!gameStarted || gameOver || thinking || pendingPromotion || game.turn() !== 'w') return;
  const piece = game.get(sq);
  if (selected) {
    const moves = legalTargets.filter(m => m.to === sq);
    if (moves.length) {
      const promo = moves.find(m => m.promotion);
      if (promo) { pendingPromotion = { from: selected, to: sq }; selected = null; legalTargets = []; stopTimer(); $('promotionBox').style.display = 'flex'; render(); return; }
      makePlayerMove(selected, sq); return;
    }
  }
  if (piece && piece.color === 'w') { selected = sq; legalTargets = game.moves({ square: sq, verbose: true }); }
  else { selected = null; legalTargets = []; }
  render();
}
function choosePromotion(type) {
  if (!pendingPromotion || gameOver || thinking || game.turn() !== 'w') return;
  type = String(type || '').toLowerCase(); if (!['q','r','b','n'].includes(type)) return;
  const from = pendingPromotion.from; const to = pendingPromotion.to;
  const lm = game.moves({ square: from, verbose: true }).find(m => m.to === to && m.promotion === type);
  if (!lm) return;
  pendingPromotion = null; $('promotionBox').style.display = 'none'; makePlayerMove(from, to, type);
}
function makePlayerMove(from, to, promotion) {
  try {
    const move = game.move({ from, to, ...(promotion ? { promotion } : {}) });
    if (!move) return;
    moveList.push({ from, to, ...(promotion ? { promotion } : {}) });
    lastMove = move; selected = null; legalTargets = []; pendingPromotion = null; $('promotionBox').style.display = 'none';
    note(move.captured ? 620 : 440, 0.09); stopTimer();
    if (checkGameEnd()) return;
    render(); botTimer = setTimeout(() => botMove(false), 250);
  } catch(e){ console.error(e); }
}
function pieceValue(p) { return ({ p: 100, n: 320, b: 335, r: 500, q: 900, k: 20000 })[p.type] || 0; }
function evaluate(pos) {
  if (pos.isCheckmate()) return pos.turn() === 'b' ? -100000 : 100000;
  if (pos.isDraw()) return 0;
  let s = 0; const b = pos.board();
  for (let r=0;r<8;r++) for (let c=0;c<8;c++){ const pc=b[r][c]; if(!pc) continue; let v=pieceValue(pc); const center=3.5-(Math.abs(3.5-r)+Math.abs(3.5-c))/2; if(pc.type==='n'||pc.type==='b') v+=center*(pc.type==='n'?12:7); if(pc.type==='p'){ v+=(pc.color==='b'?r:7-r)*7; if(c>=2&&c<=5) v+=8; } if(pc.type==='q') v+=center*2; s+=pc.color==='b'?v:-v; }
  if (pos.isCheck()) s += pos.turn()==='w'?45:-45; return s;
}
function moveOrder(pos, moves){ return moves.sort((a,b)=>{ const sc=m=>{ let v=0; if(m.captured) v+=10*pieceValue({type:m.captured})-pieceValue({type:m.piece}); if(m.promotion) v+=800; if(m.san.includes('+')) v+=35; if(m.san.includes('#')) v+=100000; return v; }; return sc(b)-sc(a); }); }
function minimax(pos, depth, alpha, beta){
  if(depth===0||pos.isGameOver()) return evaluate(pos);
  const max = pos.turn()==='b'; const moves = moveOrder(pos, pos.moves({verbose:true}));
  if(max){ let best=-Infinity; for(const m of moves){ pos.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})}); const s=minimax(pos,depth-1,alpha,beta); pos.undo(); best=Math.max(best,s); alpha=Math.max(alpha,best); if(beta<=alpha) break; } return best; }
  let best=Infinity; for(const m of moves){ pos.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})}); const s=minimax(pos,depth-1,alpha,beta); pos.undo(); best=Math.min(best,s); beta=Math.min(beta,best); if(beta<=alpha) break; } return best;
}
function chooseBotMove(){
  const moves = moveOrder(game, game.moves({verbose:true})); if(!moves.length) return null;
  const depth = LEVELS[level-1].depth; let best=-Infinity; let bestMoves=[];
  for(const m of moves){ game.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})}); const s=minimax(game,depth-1,-Infinity,Infinity); game.undo(); const jit=Math.random()*(level===1?100:level===2?35:level===3?8:level===4?2:0.3); const tot=s+jit; if(tot>best){best=tot;bestMoves=[m];} else if(Math.abs(tot-best)<0.001){bestMoves.push(m);} }
  return bestMoves[Math.floor(Math.random()*bestMoves.length)]||moves[0];
}
function botMove(extra=false){
  if(gameOver||game.turn()!=='b') return; thinking=true; stopTimer(); render();
  botTimer=setTimeout(()=>{
    if(gameOver||game.turn()!=='b'){thinking=false;render();return;}
    const m=chooseBotMove(); if(!m){thinking=false;checkGameEnd();return;}
    const played=game.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})});
    if(!played){thinking=false;render();return;}
    lastMove=played; note(played.captured?330:260,0.09); thinking=false;
    if(checkGameEnd()) return;
    if(extra&&timeoutExtra){timeoutExtra=false;setTurn('b');render();botTimer=setTimeout(()=>botMove(false),350);return;}
    selected=null; legalTargets=[]; render(); startTimer();
  },150);
}
async function checkGameEnd(){
  if(!game.isGameOver()) return false;
  gameOver=true; stopTimer(); thinking=false; timeoutExtra=false; pendingPromotion=null; $('promotionBox').style.display='none';
  if(game.isCheckmate()){
    if(game.turn()==='b'){
      const reward=LEVELS[level-1].reward;
      if(!rewardPaid){
        rewardPaid=true;
        try{
          if(sessionId){
            const res=await api('/api/game/finish',{sessionId,moves:moveList});
            if(res.success){ myToken=res.token; unlocked=res.unlocked; localStorage.setItem('ck_unlock',String(unlocked)); }
            else { myToken+=reward; }
          } else { myToken+=reward; }
        }catch(e){ myToken+=reward; }
        localStorage.setItem('ck_token',String(myToken));
        $('myToken').textContent=myToken;
      }
      $('turn').textContent='🏆 CHECKMATE! You win! +'+reward+' Token';
      $('playerStatus').textContent='Champion!'; showFireworks(); unlockNext();
    } else { $('turn').textContent='😢 Boss wins! Checkmate.'; $('playerStatus').textContent='Defeated'; note(196,0.4); }
  } else if(game.isStalemate()) $('turn').textContent='🤝 Draw by stalemate.';
  else if(game.isThreefoldRepetition()) $('turn').textContent='🤝 Draw by repetition.';
  else if(game.isInsufficientMaterial()) $('turn').textContent='🤝 Draw: insufficient material.';
  else if(game.isDraw()) $('turn').textContent='🤝 Draw game.';
  $('startBtn').textContent='▶ PLAY AGAIN'; render(); return true;
}
function unlockNext(){ if(level===unlocked&&unlocked<5){unlocked++; localStorage.setItem('ck_unlock',String(unlocked)); renderLevels(); setTimeout(()=>alert('🔓 UNLOCKED Lv'+unlocked+'! '+LEVELS[unlocked-1].n),500);} else renderLevels(); }
function showFireworks(){ const f=$('fireworks'); f.innerHTML='<div class="win-box"><div class="big">🎉🏆🎉</div><div class="txt">WIN! +'+LEVELS[level-1].reward+' Token!</div><div class="sub">You win '+LEVELS[level-1].n+'</div></div>'; f.classList.add('show'); const em=['🎉','🎊','⭐','✨','🎆','💥','🏆','🪙']; if(fwTimer) clearInterval(fwTimer); fwTimer=setInterval(()=>{ for(let i=0;i<7;i++){ const it=document.createElement('div'); it.className='confetti'; it.textContent=em[Math.floor(Math.random()*em.length)]; it.style.left=Math.random()*100+'%'; it.style.animationDuration=(2+Math.random()*2)+'s'; f.appendChild(it); setTimeout(()=>it.remove(),4000);} },300); try{ window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success'); }catch(e){} [523,659,784,1047,784,1047,1319].forEach((fr,ix)=>note(fr,0.28,ix*0.13)); }
function stopFireworks(){ const f=$('fireworks'); f.classList.remove('show'); f.innerHTML=''; if(fwTimer){clearInterval(fwTimer); fwTimer=null;} }
function resetGame(){ stopTimer(); stopFireworks(); if(botTimer){clearTimeout(botTimer); botTimer=null;} game=new Chess(); selected=null; legalTargets=[]; lastMove=null; thinking=false; gameOver=false; gameStarted=false; timeoutExtra=false; pendingPromotion=null; rewardPaid=false; sessionId=null; moveList=[]; timeLeft=LEVELS[level-1].time; $('promotionBox').style.display='none'; $('startBtn').textContent='▶ START GAME'; $('playerStatus').textContent='Ready'; renderLevels(); render(); updateTimer(); }
async function startGame(){
  if(gameOver) resetGame(); if(gameStarted) return;
  gameStarted=true; moveList=[]; sessionId=null;
  try{ const s=await api('/api/game/start',{level}); sessionId=s.sessionId; }catch(e){}
  $('startBtn').textContent='▶ GAME STARTED'; $('playerStatus').textContent='Playing'; render(); startTimer();
}
function showRoadmap(){ $('roadmapBox').classList.remove('hidden'); $('roadmapBox').style.display='flex'; }
function closeRoadmap(){ $('roadmapBox').classList.add('hidden'); }
function connectButtons(){
  $('startBtn').addEventListener('click', startGame);
  $('restartBtn').addEventListener('click', resetGame);
  $('soundBtn').addEventListener('click', toggleSound);
  $('roadmapBtn').addEventListener('click', showRoadmap);
  $('closeRoadmapBtn').addEventListener('click', closeRoadmap);
  const inv=$('inviteBtn'); if(inv) inv.addEventListener('click', copyInviteLink);
  $('promotionBox').addEventListener('click', e=>{ const b=e.target.closest('[data-piece]'); if(!b||!e.currentTarget.contains(b)) return; choosePromotion(b.dataset.piece); });
  $('roadmapBox').addEventListener('click', e=>{ if(e.target===$('roadmapBox')) closeRoadmap(); });
}
function init(){ window.Telegram?.WebApp?.ready(); window.Telegram?.WebApp?.expand(); connectButtons(); loadProfile(); renderLevels(); render(); updateTimer(); }
init();
