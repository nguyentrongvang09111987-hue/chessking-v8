import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

/* ChessKing V8 — Phase 1 frontend
   Requires the Phase 1 server.js (API version 2).
   KING balance, chess moves, rewards, timeout and collectible ownership are server-authoritative.
   Local storage is only used for UI settings, the one-time legacy import and session recovery.
*/

const $ = id => document.getElementById(id);
const API = 'https://chessking-v8-server.onrender.com';
const API_VERSION = 2;
const LEVELS = [
  { n: 'Lv1 Beginner', reward: 10000, time: 60, depth: 1 },
  { n: 'Lv2 Attacker', reward: 50000, time: 45, depth: 2 },
  { n: 'Lv3 Defender', reward: 100000, time: 30, depth: 3 },
  { n: 'Lv4 Tactician', reward: 500000, time: 20, depth: 3 },
  { n: 'Lv5 Grandmaster', reward: 1000000, time: 10, depth: 4 }
];

const GLYPH = {
  wk:'♔',wq:'♕',wr:'♖',wb:'♗',wn:'♘',wp:'♙',
  bk:'♚',bq:'♛',br:'♜',bb:'♝',bn:'♞',bp:'♟'
};
const PIECE_NAMES = {k:'King',q:'Queen',r:'Rook',b:'Bishop',n:'Knight',p:'Pawn'};
const PIECE_PATH = 'assets/pieces/';
const BOARD_THEMES = {
  classic: {light:'#e8dac3', dark:'#82684e', name:'Classic Board'},
  bronze:  {light:'#edd4aa', dark:'#865534', name:'Bronze Board'},
  silver:  {light:'#e7ecf2', dark:'#687784', name:'Silver Board'},
  gold:    {light:'#ffe5a0', dark:'#9b732f', name:'Gold Board'},
  diamond: {light:'#d9f7fc', dark:'#327889', name:'Diamond Board'}
};
const tg = window.Telegram?.WebApp;
const sessionKey = 'ck_phase1_session_' + String(tg?.initDataUnsafe?.user?.id || 'default');

let game = new Chess();
let previewGame = null;
let level = 1, unlocked = 1;
let myToken = 0n;
let sessionId = null, ply = 0;
let gameStarted = false, gameOver = false;
let busy = false, needsSync = false;
let profileLoaded = false, connecting = false, isAdmin = false;
let selected = null, legalTargets = [], lastMove = null;
let pendingPromotion = null, claimMode = false, canClaimDraw = false;
let timeLeft = LEVELS[0].time, clockRemainingMs = 0, clockStartedAt = 0;
let timerInterval = null, lastBeep = null;
let selectedBoard = 'classic';
let shopBusy = false, shopLoading = false, archiveBusy = false;
let stateEpoch = 0;
let soundOn = getStorage('ck_sound') !== 'off', audioCtx = null;
let fwTimer = null, fwStopTimer = null, celebratedSession = null;

function getStorage(key) { try { return localStorage.getItem(key); } catch { return null; } }
function putStorage(key,value) { try { localStorage.setItem(key,String(value)); } catch {} }
function removeStorage(key) { try { localStorage.removeItem(key); } catch {} }
function text(id,value) { const el=$(id); if(el) el.textContent=String(value); }
function show(id,visible,display='block') {
  const el=$(id); if(!el) return;
  el.hidden=!visible;
  el.style.display=visible?display:'none';
}
function setMessage(message) { text('turn',message); }
function formatKING(value) {
  try { return BigInt(value).toLocaleString('en-US'); } catch { return '0'; }
}
function setBalance(value) {
  if (value!==undefined && value!==null && /^\d+$/.test(String(value))) myToken=BigInt(value);
  text('myToken',formatKING(myToken));
  text('boardShopBalance',formatKING(myToken)+' KING');
  text('assetsBalance',formatKING(myToken)+' KING');
}
function setUnlocked(value) {
  if(Number.isInteger(Number(value))) unlocked=Math.min(5,Math.max(1,Number(value)));
}
function boardName(code) { return BOARD_THEMES[code]?.name || BOARD_THEMES.classic.name; }
function setBoard(code) {
  selectedBoard='classic';
  text('selectedBoardName',boardName(selectedBoard));
  const el=$('board');
  if(el) {
    el.dataset.board=selectedBoard;
    el.style.setProperty('--ck-board-light',BOARD_THEMES[selectedBoard].light);
    el.style.setProperty('--ck-board-dark',BOARD_THEMES[selectedBoard].dark);
  }
}
function activeMatch() { return gameStarted && !gameOver && !!sessionId; }
function selectable() { return activeMatch()&&!busy&&!needsSync&&!shopBusy&&game.turn()==='w'&&timeLeft>0; }

class RequestError extends Error {
  constructor(message,status=0) { super(message); this.status=status; }
}
async function apiRequest(endpoint,method='GET',body=null) {
  if(!tg?.initData) throw new RequestError('Please open ChessKing from Telegram.',401);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),45000);
  try {
    const options={
      method,signal:controller.signal,cache:'no-store',
      headers:{'X-Telegram-Init-Data':tg.initData}
    };
    if(body!==null) {
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const response=await fetch(API+endpoint,options);
    let data;
    try { data=await response.json(); }
    catch { throw new RequestError('Invalid server response ('+response.status+')',response.status); }
    if(!response.ok) throw new RequestError(data.error||'Server request failed',response.status);
    return data;
  } catch(error) {
    if(error.name==='AbortError') throw new RequestError('Connection timed out. Please sync and retry.');
    if(error instanceof RequestError) throw error;
    throw new RequestError('Connection interrupted. Please sync and retry.');
  } finally { clearTimeout(timeout); }
}

function note(freq,duration=0.1,delay=0,type='sine') {
  if(!soundOn) return;
  try {
    const Ctx=window.AudioContext||window.webkitAudioContext;
    if(!Ctx) return;
    if(!audioCtx) audioCtx=new Ctx();
    if(audioCtx.state==='suspended') audioCtx.resume().catch(()=>{});
    const osc=audioCtx.createOscillator(), gain=audioCtx.createGain();
    osc.type=type; osc.frequency.value=freq;
    gain.gain.setValueAtTime(0.12,audioCtx.currentTime+delay);
    gain.gain.exponentialRampToValueAtTime(0.001,audioCtx.currentTime+delay+duration);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(audioCtx.currentTime+delay); osc.stop(audioCtx.currentTime+delay+duration);
  } catch { /* Sound is optional. */ }
}
function toggleSound() {
  soundOn=!soundOn;
  putStorage('ck_sound',soundOn?'on':'off');
  text('soundBtn',soundOn?'🔊 Sound: On':'🔇 Sound: Off');
  if(soundOn) note(523,0.2);
}
function stopTimer() {
  if(timerInterval!==null) clearInterval(timerInterval);
  timerInterval=null;
}
function updateTimer() {
  const el=$('timer');
  if(el) {
    el.textContent=(activeMatch()&&timeLeft===0&&!busy)?'TIME OUT!':timeLeft+'s';
    el.classList.toggle('danger',timeLeft<=5);
    el.classList.toggle('timeout',activeMatch()&&timeLeft===0&&!busy);
  }
  text('timerLabel',LEVELS[level-1].n+': '+LEVELS[level-1].time+'s / move');
}
function tickClock() {
  if(!activeMatch()) { stopTimer(); return; }
  // The deadline is from the server. Use a monotonic clock so changing the
  // phone's wall clock does not manufacture extra time.
  timeLeft=Math.max(0,Math.ceil((clockRemainingMs-(performance.now()-clockStartedAt))/1000));
  updateTimer();
  if(!busy&&timeLeft>0&&timeLeft<=5&&timeLeft!==lastBeep) {
    lastBeep=timeLeft; note(880,0.08);
  }
  if(timeLeft===0&&!busy&&!needsSync) {
    stopTimer();
    closePromotion();
    setMessage('⏰ Time is up. Checking with server...');
    note(220,0.25,0,'square');
    void syncMatch();
  }
}
function setServerClock(state) {
  stopTimer();
  if(state.completed) {
    if(state.reason==='timeout'||state.reason==='timeout_no_mate') timeLeft=0;
    updateTimer();
    return;
  }
  if(!Number.isFinite(state.deadline)||!Number.isFinite(state.serverTime)) throw Error('Missing server deadline');
  clockRemainingMs=Math.max(0,state.deadline-state.serverTime);
  clockStartedAt=performance.now();
  timeLeft=Math.max(0,Math.ceil(clockRemainingMs/1000));
  lastBeep=null;
  updateTimer();
  timerInterval=setInterval(tickClock,200);
}

function renderControls() {
  const start=$('startBtn');
  if(start) {
    start.disabled=busy||connecting||shopBusy||(activeMatch()&&!needsSync);
    if(connecting) start.textContent='⏳ CONNECTING';
    else if(!profileLoaded) start.textContent='↻ CONNECT';
    else if(needsSync) start.textContent='↻ RETRY SYNC';
    else if(busy) start.textContent='⏳ PLEASE WAIT';
    else if(gameOver) start.textContent='▶ PLAY AGAIN';
    else if(activeMatch()) start.textContent='▶ GAME STARTED';
    else start.textContent='▶ START GAME';
  }
  const draw=$('claimDrawBtn');
  if(draw) {
    show('claimDrawBtn',activeMatch(),'inline-flex');
    draw.disabled=!selectable()||!!pendingPromotion;
    draw.textContent=claimMode?'CANCEL DRAW CLAIM':canClaimDraw?'CLAIM DRAW NOW':'CLAIM DRAW';
  }
  const retry=$('retrySyncBtn');
  if(retry) { show('retrySyncBtn',needsSync); retry.disabled=busy; }
  const restart=$('restartBtn');
  if(restart) { restart.hidden=true; restart.style.display='none'; restart.disabled=true; }
}
function renderLevels() {
  const container=$('levels');
  if(container) {
    container.replaceChildren();
    LEVELS.forEach((item,index)=>{
      const number=index+1,button=document.createElement('button'),small=document.createElement('small');
      button.type='button';
      button.className='level-btn';
      button.classList.toggle('active',number===level);
      button.classList.toggle('locked',number>unlocked);
      button.textContent=(number>unlocked?'🔒 ':'')+item.n;
      small.textContent='+'+formatKING(item.reward)+' KING';
      button.appendChild(small);
      button.disabled=!profileLoaded||number>unlocked||activeMatch()||busy||shopBusy||needsSync;
      button.addEventListener('click',()=>{
        if(button.disabled) return;
        level=number; resetBoard();
      });
      container.appendChild(button);
    });
  }
  setBalance(myToken);
  text('currentLevel','LV'+level);
  text('nextReward','+'+formatKING(LEVELS[level-1].reward)+' KING');
  text('soundBtn',soundOn?'🔊 Sound: On':'🔇 Sound: Off');
  updateTimer();
  renderControls();
}
function squareName(row,col) { return 'abcdefgh'[col]+(8-row); }
function renderBoard() {
  const board=$('board');
  if(!board) return;
  setBoard(selectedBoard);
  board.replaceChildren();
  const matrix=(previewGame||game).board();
  for(let row=0;row<8;row++) for(let col=0;col<8;col++) {
    const square=squareName(row,col),cell=document.createElement('div'),piece=matrix[row][col];
    cell.className='square '+((row+col)%2===0?'light':'dark');
    if(selected===square) cell.classList.add('selected');
    if(lastMove&&(lastMove.from===square||lastMove.to===square)) cell.classList.add('last-move');
    if(legalTargets.some(m=>m.to===square)) cell.classList.add(piece?'possible-capture':'possible-move');
    cell.setAttribute('role','button');
    cell.setAttribute('aria-label',square+(piece?' '+(piece.color==='w'?'White ':'Black ')+PIECE_NAMES[piece.type]:''));
    cell.setAttribute('aria-disabled',String(!selectable()));
    cell.tabIndex=selectable()?0:-1;
    if(piece) {
      const img=document.createElement('img'),key=piece.color+piece.type;
      img.className='piece-image';
      img.src=PIECE_PATH+piece.color+'_'+piece.type+'.png';
      img.alt=(piece.color==='w'?'White ':'Black ')+PIECE_NAMES[piece.type];
      img.draggable=false;
      img.style.cssText='display:block;width:96%;height:96%;object-fit:contain;object-position:center;pointer-events:none;user-select:none;filter:drop-shadow(1px 3px 3px #0009)';
      img.onerror=()=>{
        const fallback=document.createElement('span');
        fallback.textContent=GLYPH[key];
        fallback.style.cssText='display:flex;width:100%;height:100%;align-items:center;justify-content:center;font-size:clamp(27px,9vw,48px);line-height:1;pointer-events:none;text-shadow:0 3px 4px #0009';
        if(img.parentNode===cell) cell.replaceChild(fallback,img);
      };
      cell.appendChild(img);
    }
    cell.addEventListener('click',()=>clickSquare(square));
    cell.addEventListener('keydown',event=>{
      if(event.key==='Enter'||event.key===' ') { event.preventDefault();clickSquare(square); }
    });
    board.appendChild(cell);
  }
  text('moveStatus','Moves: '+ply);
}
function renderTurn() {
  if(gameOver||needsSync||busy) return;
  if(!profileLoaded) setMessage('Connecting to ChessKing Server...');
  else if(!activeMatch()) setMessage('Press START GAME to play');
  else if(pendingPromotion) setMessage('Choose a promotion piece · Clock is running');
  else if(claimMode) setMessage('Select your intended move to claim a draw');
  else if(game.turn()==='w') setMessage(game.isCheck()?'⚠️ Your King is in check!':'Your turn (White) · '+LEVELS[level-1].n);
  else setMessage('👹 Boss is thinking...');
}
function redraw() { renderLevels();renderBoard();renderTurn();renderBoards(); }

function closePromotion() {
  pendingPromotion=null;
  show('promotionBox',false);
}
function clickSquare(square) {
  if(!selectable()||pendingPromotion) return;
  const piece=game.get(square);
  if(selected) {
    const options=legalTargets.filter(m=>m.to===square);
    if(options.length) {
      if(options.some(m=>m.promotion)) {
        pendingPromotion={from:selected,to:square};
        selected=null;legalTargets=[];
        // FIDE time continues until the complete promotion move is made.
        show('promotionBox',true,'flex');
        renderBoard();renderTurn();renderControls();
        return;
      }
      void sendMove({from:selected,to:square});
      return;
    }
  }
  if(piece&&piece.color==='w') {
    selected=square;legalTargets=game.moves({square,verbose:true});
  } else {selected=null;legalTargets=[];}
  renderBoard();
}
function choosePromotion(type) {
  if(!pendingPromotion||!selectable()) return;
  type=String(type||'').toLowerCase();
  if(!['q','r','b','n'].includes(type)) return;
  const {from,to}=pendingPromotion;
  if(!game.moves({square:from,verbose:true}).some(m=>m.to===to&&m.promotion===type)) return;
  closePromotion();
  void sendMove({from,to,promotion:type});
}
function toggleClaimDraw() {
  if(!selectable()||pendingPromotion) return;
  if(claimMode) { claimMode=false;selected=null;legalTargets=[];redraw();return; }
  if(canClaimDraw) {
    if(window.confirm('Claim a draw? No KING Points are awarded.')) void claimDraw();
    return;
  }
  claimMode=true;selected=null;legalTargets=[];redraw();
}
function makePreview(move) {
  try {
    const p=new Chess(game.fen());
    p.move(move);
    previewGame=p;
    lastMove=move;
  } catch { previewGame=null; }
}

function resultMessage(state) {
  const map={
    stalemate:'🤝 Draw by stalemate.',
    insufficient_material:'🤝 Draw: insufficient material.',
    fivefold_repetition:'🤝 Draw by fivefold repetition.',
    threefold_repetition:'🤝 Draw by repetition.',
    '75_move_rule':'🤝 Draw: 75-move rule.',
    '50_move_rule':'🤝 Draw: 50-move rule.',
    timeout_no_mate:'🤝 Draw: time expired, Boss cannot checkmate.',
    abandoned:'Match ended.'
  };
  if(state.result==='win') return '🏆 CHECKMATE! You win! +'+formatKING(state.reward)+' KING';
  if(state.result==='loss') return state.reason==='timeout'?'⏰ TIME OUT! Boss wins.':'😢 Boss wins! Checkmate.';
  return map[state.reason]||'🤝 Draw game.';
}
function applyMatchState(state,{celebrate=true}={}) {
  if(state?.apiVersion!==API_VERSION||typeof state.sessionId!=='string'||
    !Number.isInteger(state.level)||state.level<1||state.level>5||!Array.isArray(state.moves)||
    !Number.isSafeInteger(state.ply)||state.ply!==state.moves.length) throw Error('Invalid Phase 1 match response');
  if(!state.completed&&(!Number.isFinite(state.deadline)||!Number.isFinite(state.serverTime))) throw Error('Missing server deadline');
  // Build the board exclusively from the recorded server moves.
  const restored=new Chess();
  for(const move of state.moves) restored.move(move);
  if(restored.fen()!==state.fen) throw Error('Server position mismatch. Please sync again.');
  const oldPly=ply,oldId=sessionId,wasOver=gameOver,oldUnlocked=unlocked;
  stateEpoch++;
  game=restored;previewGame=null;sessionId=state.sessionId;ply=state.ply;
  lastMove=ply?state.moves[ply-1]:null;
  level=state.level;gameStarted=true;gameOver=state.completed===true;
  canClaimDraw=state.canClaimDraw===true;
  selected=null;legalTargets=[];claimMode=false;closePromotion();
  setBalance(state.token);setUnlocked(state.unlocked);
  if(state.selectedBoard) setBoard(state.selectedBoard);
  putStorage(sessionKey,sessionId);
  needsSync=false;
  setServerClock(state);
  redraw();
  if(gameOver) {
    const freshEnd=oldId!==sessionId||!wasOver;
    if(state.result==='win'&&state.level===5&&market?.arena) {
      market.arena.bossPassed=true;renderArena();
    }
    setMessage(resultMessage(state));
    text('playerStatus',state.result==='win'?'Champion!':state.result==='loss'?'Defeated':state.result==='draw'?'Draw':'Ready');
    if(celebrate&&freshEnd&&state.result==='win'&&celebratedSession!==sessionId) {
      celebratedSession=sessionId;
      showFireworks(state.reward,oldUnlocked);
    } else if(celebrate&&freshEnd&&state.result==='loss') note(196,0.4);
  } else {
    text('playerStatus','Playing');
    if(celebrate&&oldId===sessionId&&ply>oldPly) note(260,0.09);
  }
}
function setBusy(value) {
  busy=value;
  renderLevels();
  renderBoards();
}
async function syncMatch({celebrate=true}={}) {
  if(!sessionId||busy||!profileLoaded) return;
  setBusy(true);
  previewGame=null;selected=null;legalTargets=[];claimMode=false;closePromotion();
  renderBoard();setMessage('⏳ Syncing match with server...');
  try {
    const state=await apiRequest('/api/game/state','POST',{sessionId});
    applyMatchState(state,{celebrate});
  } catch(error) {
    if(error.status===404) {
      removeStorage(sessionKey);resetBoard(true);
      setMessage('Previous session unavailable. Start a new game.');
    } else {
      needsSync=true;stopTimer();
      setMessage('⚠️ '+error.message+' Tap RETRY SYNC.');
      text('playerStatus','Sync required');
    }
  } finally {
    setBusy(false);renderBoard();renderTurn();
  }
}
async function sendMove(move) {
  if(!selectable()) return;
  if(claimMode) { await claimDraw(move);return; }
  const requestId=sessionId;
  selected=null;legalTargets=[];closePromotion();
  makePreview(move);
  setBusy(true);renderBoard();
  note(440,0.07);
  setMessage('👹 Boss is thinking...');
  let failed=false;
  try {
    const state=await apiRequest('/api/game/move','POST',{sessionId:requestId,expectedPly:ply,move});
    applyMatchState(state);
  } catch(error) {
    previewGame=null;needsSync=true;failed=true;
    setMessage('⚠️ '+error.message+' Checking match...');
  } finally {
    setBusy(false);renderBoard();renderTurn();
  }
  // A failed HTTP response can still mean the server accepted the move.
  // Never blindly send it again; reconcile the server position first.
  if(failed) await syncMatch();
}
async function claimDraw(move=null) {
  if(!selectable()) return;
  setBusy(true);claimMode=false;selected=null;legalTargets=[];closePromotion();renderBoard();
  setMessage('⏳ Checking draw claim...');
  let failed=false,invalid=false;
  try {
    const state=await apiRequest('/api/game/draw','POST',{sessionId,...(move?{move}:{})});
    applyMatchState(state);
  } catch(error) {
    needsSync=true;failed=true;invalid=error.status===409;
  } finally { setBusy(false);renderBoard();renderTurn(); }
  if(failed) {
    await syncMatch();
    if(invalid&&!gameOver&&!needsSync) setMessage('No valid draw claim yet. Your clock is still running.');
  }
}
function resetBoard(force=false) {
  if(!force&&(activeMatch()||busy||needsSync)) return;
  stopTimer();stopFireworks();closePromotion();
  stateEpoch++;
  game=new Chess();previewGame=null;
  sessionId=null;ply=0;gameStarted=false;gameOver=false;needsSync=false;
  selected=null;legalTargets=[];lastMove=null;claimMode=false;canClaimDraw=false;
  timeLeft=LEVELS[level-1].time;
  removeStorage(sessionKey);
  text('playerStatus',profileLoaded?'Ready':'Connecting');
  redraw();
}
async function startGame() {
  if(busy||connecting||shopBusy) return;
  if(!profileLoaded) { await loadProfile();return; }
  if(needsSync) { await syncMatch();return; }
  if(activeMatch()) return;
  if(gameOver) resetBoard();
  setBusy(true);setMessage('⏳ Starting match...');
  try {
    const state=await apiRequest('/api/game/start','POST',{level,apiVersion:API_VERSION});
    applyMatchState(state,{celebrate:false});
  } catch(error) {
    setMessage('⚠️ '+error.message);
    text('playerStatus','Cannot start');
  } finally {
    setBusy(false);renderBoard();
    if(activeMatch()) renderTurn();
  }
}
function profileEndpoint() {
  // Campaign links from bot /start carry a server-signed, user-bound code.
  const code=new URLSearchParams(window.location.search).get('ck_ref');
  return code&&code.length<=130?'/api/profile?ck_ref='+encodeURIComponent(code):'/api/profile';
}
async function loadProfile() {
  if(connecting||busy) return;
  connecting=true;profileLoaded=false;
  let playerName='Player';
  renderLevels();setMessage('Connecting to ChessKing Server...');
  try {
    let p=await apiRequest(profileEndpoint());
    if(p.apiVersion!==API_VERSION) throw Error('Phase 1 server update required. Please try again after deployment.');
    if(!p.legacyImported) {
      const legacy=Number(getStorage('ck_token')||'0');
      await apiRequest('/api/profile/import-legacy','POST',{legacyToken:Number.isFinite(legacy)?Math.max(0,Math.min(5,Math.floor(legacy))):0});
      p=await apiRequest(profileEndpoint());
    }
    // PostgreSQL is the only authoritative balance.
    setBalance(p.token);setUnlocked(p.unlocked);setBoard(p.selectedBoard||'classic');
    profileLoaded=true;playerName=p.firstName||'Player';
    text('playerStatus','Welcome '+playerName);
    setMessage('✅ Account connected. Press START GAME.');
    // Do not touch the old balance cache after migration; future balances come from PostgreSQL.
    const cached=getStorage(sessionKey);
    if(cached) {
      sessionId=cached;
      await syncMatch({celebrate:false});
    }
  } catch(error) {
    profileLoaded=false;setMessage('⚠️ '+error.message);text('playerStatus','Connection failed');
  } finally {
    connecting=false;renderLevels();renderBoard();renderBoards();
    if(profileLoaded&&activeMatch()&&!needsSync&&!busy) renderTurn();
  }
  // Secondary requests must not block the start button or the active clock.
  if(profileLoaded) {
    void loadBoards();
    void loadAdmin(playerName);
    void loadMyLegacyOrders({silent:true});
  }
}

// =====================================
// INTERNAL COLLECTIBLES / PLAYER MARKET
// =====================================
const COLLECTIBLES={
  p:{name:'Pawn',rarity:'Common',tier:'bronze'},
  n:{name:'Knight',rarity:'Rare',tier:'silver'},
  b:{name:'Bishop',rarity:'Rare',tier:'silver'},
  r:{name:'Rook',rarity:'Rare',tier:'silver'},
  q:{name:'Queen',rarity:'Legendary',tier:'gold'},
  k:{name:'King',rarity:'Legendary',tier:'gold'}
};
let market=null,marketReady=false,marketPiece='all',marketPage=0,saleAsset=null;
function element(tag,className,value) {
  const el=document.createElement(tag);
  if(className) el.className=className;
  if(value!==undefined) el.textContent=value;
  return el;
}
function actionButton(label,className,onClick,disabled=false) {
  const b=element('button',className,label);b.type='button';b.disabled=disabled;
  b.addEventListener('click',()=>void onClick());
  return b;
}
function nftArt(piece) {
  const art=element('div','nft-art');art.dataset.piece=piece;art.setAttribute('aria-hidden','true');
  return art;
}
function marketBlocked() {
  return !profileLoaded||!marketReady||shopBusy||shopLoading||busy||activeMatch()||needsSync;
}
function renderArena() {
  const root=$('arenaList');if(!root)return;
  root.replaceChildren();
  const arena=market?.arena;
  const tiers=[
    {name:'Bronze',code:'bronze',threshold:5000000n,skill:'Defeat Boss LV5',pieces:['p'],reward:'Pawn',passed:arena?.bossPassed||arena?.bronzeWins>0||arena?.silverWins>0||arena?.legacyTier>=1},
    {name:'Silver',code:'silver',threshold:20000000n,skill:'Win 10 Bronze matches',pieces:['n','b','r'],reward:'Knight · Bishop · Rook',passed:arena?.bronzeWins>=10||arena?.silverWins>0||arena?.legacyTier>=2},
    {name:'Gold',code:'gold',threshold:50000000n,skill:'Win 20 Silver matches',pieces:['q','k'],reward:'Queen · King',passed:arena?.silverWins>=20||arena?.legacyTier>=3}
  ];
  for(const tier of tiers) {
    const qualified=arena&&(tier.passed||myToken>=tier.threshold);
    const card=element('article','arena-card');card.dataset.tier=tier.code;
    const top=element('div','arena-card-top');
    top.append(element('h3','arena-name',tier.name+' Arena'),element('span','arena-status'+(qualified?' qualified':''),!arena?'CHECKING':qualified?'QUALIFIED':'LOCKED'));
    card.append(top);
    card.append(element('div','arena-threshold',formatKING(tier.threshold)+' KING'));
    card.append(element('p','arena-condition','Balance required · or '+tier.skill));
    const progress=element('div','arena-progress');
    const fill=element('span');const percent=tier.passed?100:Number(myToken>=tier.threshold?100n:myToken*100n/tier.threshold);
    fill.style.width=percent+'%';progress.append(fill);progress.setAttribute('aria-label',percent+' percent towards eligibility');
    card.append(progress);
    const rewards=element('div','arena-rewards');
    const art=element('div','arena-reward-art');tier.pieces.forEach(p=>art.append(nftArt(p)));
    const copy=element('div','arena-reward-copy');copy.append(element('span','arena-small','PLANNED REWARDS'),element('strong','',tier.reward));
    rewards.append(art,copy);card.append(rewards);root.append(card);
  }
  text('p2eMessage','Matchmaking and collectible rewards are coming soon. KING qualification does not spend points.');
}
function marketCard(item,inventory=false) {
  const meta=COLLECTIBLES[item.piece];if(!meta)return null;
  const card=element('article','nft-card');card.dataset.piece=item.piece;card.dataset.itemId=String(inventory?item.id:item.asset_id);
  card.append(nftArt(item.piece));
  const info=element('div','nft-card-info');
  const assetId=inventory?item.id:item.asset_id;
  info.append(element('h3','nft-name',meta.name),element('span','nft-rarity',meta.rarity+' · #'+String(assetId).slice(0,8)));
  if(inventory) {
    if(item.listing_id) {
      info.append(element('strong','nft-price',formatKING(item.price)+' KING'));
      info.append(actionButton('CANCEL LISTING','secondary-btn nft-action',()=>cancelListing(item.listing_id),marketBlocked()));
    } else info.append(actionButton('LIST FOR SALE','nft-action board-action',()=>openSale(item),marketBlocked()));
  } else {
    info.append(element('strong','nft-price',formatKING(item.price)+' KING'));
    info.append(element('span','nft-seller',item.mine?'Your listing':'Seller: '+(item.seller_name||'Player')));
    const affordable=myToken>=BigInt(item.price);
    info.append(actionButton(item.mine?'MY LISTING':affordable?'BUY':'NOT ENOUGH KING','nft-action board-action',
      ()=>buyListing(item),marketBlocked()||item.mine||!affordable));
  }
  card.append(info);return card;
}
function renderBoards() {
  renderArena();
  const shop=$('boardShopList'),assets=$('myAssetsList');
  if(shop) {
    shop.replaceChildren();
    if(market) {
      for(const item of market.listings) {const card=marketCard(item);if(card)shop.append(card);}
      if(!market.listings.length) {
        const empty=element('div','market-empty');empty.append(element('strong','','No listings yet'),element('p','','New collectibles will enter the market when Play-to-Earn rewards launch.'));
        shop.append(empty);
      }
    }
  }
  if(assets) {
    assets.replaceChildren();
    if(market) {
      for(const item of market.assets) {const card=marketCard(item,true);if(card)assets.append(card);}
      if(!market.assets.length) {
        const empty=element('div','market-empty');empty.append(element('strong','','No collectibles yet'),element('p','','Earn collectible rewards in the future Play-to-Earn mode, or buy them from another player.'));
        assets.append(empty);
      }
    }
  }
  const history=$('tradeHistoryList');
  if(history) {
    history.replaceChildren();
    for(const item of market?.history||[]) {
      const row=element('div','trade-row');
      row.append(element('div','', (item.direction==='sold'?'Sold ':'Bought ')+(COLLECTIBLES[item.piece]?.name||'Collectible')),
        element('strong',item.direction==='sold'?'trade-in':'trade-out',(item.direction==='sold'?'+':'−')+formatKING(item.price)+' KING'));
      history.append(row);
    }
    show('tradeHistorySection',!!market?.history?.length);
  }
  const legacy=$('legacyBoardsList');
  if(legacy) {
    legacy.replaceChildren();
    for(const item of market?.legacyBoards||[]) {
      const row=element('div','trade-row');row.append(element('span','',String(item.board_code).toUpperCase()),element('strong','',formatKING(item.price_paid)+' KING'));legacy.append(row);
    }
    show('legacyBoardsSection',!!market?.legacyBoards?.length);
  }
  const disabled=shopBusy||shopLoading||!profileLoaded||busy;
  if($('loadBoardsBtn'))$('loadBoardsBtn').disabled=disabled;
  if($('loadAssetsBtn'))$('loadAssetsBtn').disabled=disabled;
  if($('marketFilter'))$('marketFilter').disabled=disabled;
  if($('marketPrevBtn'))$('marketPrevBtn').disabled=disabled||marketPage===0||!marketReady;
  if($('marketNextBtn'))$('marketNextBtn').disabled=disabled||!market?.hasMore||!marketReady;
  show('marketPagination',!!market&&(marketPage>0||market.hasMore),'flex');
  text('marketPageLabel',String(marketPage+1));
  text('boardShopBalance',formatKING(myToken)+' KING');text('assetsBalance',formatKING(myToken)+' KING');
}
async function readMarket() {
  const epoch=stateEpoch;
  const data=await apiRequest('/api/market?piece='+encodeURIComponent(marketPiece)+'&page='+marketPage);
  if(!Array.isArray(data.listings)||!Array.isArray(data.assets)||!data.arena)throw Error('Market server update required. Please refresh.');
  market=data;marketReady=true;
  if(epoch===stateEpoch&&!busy)setBalance(data.token);
  text('boardShopMessage',activeMatch()?'Finish your match before trading.':data.listings.length?'Player listings':'No active listings');
  text('myAssetsMessage',data.assets.length+' collectible(s) owned');
}
async function loadBoards() {
  if(!profileLoaded||shopBusy||shopLoading||busy)return;
  shopLoading=true;renderBoards();text('boardShopMessage','⏳ Loading market...');text('myAssetsMessage','⏳ Loading assets...');
  try {await readMarket();}
  catch(error){marketReady=false;text('boardShopMessage','⚠️ '+error.message);text('myAssetsMessage','⚠️ '+error.message);}
  finally {shopLoading=false;renderBoards();renderControls();}
}
function closeSale() {
  saleAsset=null;show('marketDialog',false);text('marketDialogError','');
}
function openSale(item) {
  if(marketBlocked())return;
  saleAsset=item;const meta=COLLECTIBLES[item.piece];text('marketDialogItem',meta.name+' #'+item.id.slice(0,8));
  $('marketPrice').value='';text('marketDialogError','');show('marketDialog',true,'flex');$('marketPrice').focus();
}
async function changeMarket(action,body) {
  if(marketBlocked())return false;
  shopBusy=true;renderLevels();renderBoards();
  const submit=$('marketSaleSubmit');if(submit)submit.disabled=true;
  let succeeded=false;
  try {
    const data=await apiRequest('/api/market/'+action,'POST',body);
    stateEpoch++;setBalance(data.token);succeeded=true;
    try {await readMarket();} catch(error){marketReady=false;text('boardShopMessage','Refresh market to see the latest trade.');}
    text('boardShopMessage','✅ '+data.message);text('myAssetsMessage','✅ '+data.message);
    if(action==='list')closeSale();
    try{tg?.HapticFeedback?.notificationOccurred('success');}catch{}
  } catch(error) {
    // A timed-out request may have committed. Reload before any retry.
    try{await readMarket();}catch{marketReady=false;}
    text('boardShopMessage','⚠️ '+error.message);text('myAssetsMessage','⚠️ '+error.message);
    if(action==='list')text('marketDialogError',error.message);
    if(action!=='list')window.alert(error.message);
  } finally {shopBusy=false;if(submit)submit.disabled=false;renderLevels();renderBoards();renderBoard();renderControls();}
  return succeeded;
}
async function buyListing(item) {
  if(marketBlocked())return;
  if(!window.confirm('Buy '+COLLECTIBLES[item.piece].name+' for '+formatKING(item.price)+' KING?'))return;
  await changeMarket('buy',{listingId:item.id,expectedPrice:String(item.price)});
}
async function cancelListing(id) {
  if(marketBlocked()||!window.confirm('Remove this collectible from sale?'))return;
  await changeMarket('cancel',{listingId:id});
}
async function submitSale(event) {
  event.preventDefault();if(!saleAsset||marketBlocked())return;
  const price=String($('marketPrice').value||'').trim();
  if(!/^[1-9][0-9]{0,12}$/.test(price)||BigInt(price)>1000000000000n) {
    text('marketDialogError','Enter a whole KING price from 1 to 1,000,000,000,000.');return;
  }
  await changeMarket('list',{assetId:saleAsset.id,price});
}

// =====================================
// ADMIN STATISTICS / PREVIOUS ORDERS
// =====================================
async function loadAdmin(firstName) {
  isAdmin=false;show('adminSection',false);
  try {
    const data=await apiRequest('/api/admin/check');
    isAdmin=data.isAdmin===true;
  } catch { /* regular user */ }
  if(isAdmin) {
    show('adminSection',true);
    if(!activeMatch()&&!gameOver) text('playerStatus','Welcome '+(firstName||'Player')+' 👑 ADMIN VERIFIED');
    await loadAdminStats();
  }
}
async function loadAdminStats() {
  if(!isAdmin) return;
  try {
    const stats=await apiRequest('/api/admin/stats');
    text('adminTotalPlayers',stats.total_players??0);
    text('adminNewPlayers',stats.new_players_today??0);
    text('adminActivePlayers',stats.started_players_today??stats.active_players_today??'–');
    text('adminVisitorsToday',stats.visitors_today??'–');
    text('adminPlayedToday',stats.played_players_today??'–');
    text('adminGamesToday',stats.games_today??'–');
    text('adminTotalGames',stats.total_games??'–');
    renderAdminSources(stats.sources);
    text('adminMessage',stats.visitors_today==null
      ?'⚠️ Deploy the analytics server update to enable new statistics.'
      :'✅ Statistics updated · Vietnam time (UTC+7)');
  } catch(error) { text('adminMessage','⚠️ '+error.message); }
}
function renderAdminSources(sources) {
  const list=$('adminSourcesList');
  if(!list) return;
  list.replaceChildren();
  if(!Array.isArray(sources)) {
    text('adminSourcesMessage','Deploy the source tracking server update.');
    return;
  }
  text('adminSourcesMessage','Today = Vietnam time. Unique accounts per source.');
  for(const row of sources) {
    const card=element('article','archive-card');
    card.append(element('strong','',row.label),
      element('p','', 'Visitors: '+row.visitors_today+' · Played: '+row.played_today),
      element('p','', 'New today: '+row.new_today+' · Registered total: '+row.total_registered));
    if(row.link) {
      const copy=element('button','secondary-btn','Copy campaign link');
      copy.type='button';
      copy.addEventListener('click',async()=>{
        try {
          await navigator.clipboard.writeText(row.link);
          text('adminSourcesMessage','✅ Copied '+row.label+' link');
        } catch {
          window.prompt('Copy this campaign link:',row.link);
        }
      });
      card.append(copy);
    }
    list.append(card);
  }
}
async function loadAdminPlayers() {
  const list=$('adminPlayersList');
  if(!isAdmin||!list) return;
  text('adminPlayersMessage','⏳ Loading players...');
  try {
    const data=await apiRequest('/api/admin/players');
    list.replaceChildren();
    for(const p of data.players||[]) {
      const row=element('div','archive-card');
      row.append(element('strong','',p.first_name||'Player'),element('p','',formatKING(p.token)+' KING · LV'+p.unlocked));
      list.append(row);
    }
    text('adminPlayersMessage',(data.players||[]).length+' players');
  } catch(error) {text('adminPlayersMessage','⚠️ '+error.message);}
}
function orderCard(order,admin) {
  const card=element('article','archive-card');
  card.append(element('strong','',(admin?(order.first_name||'Player')+' · ':'')+(order.reward_name||'Previous reward')));
  card.append(element('p','', 'Order #'+order.id+' · '+formatKING(order.cost)+' KING'));
  card.append(element('p','archive-status',String(order.status||'unknown').toUpperCase()));
  if(admin&&(order.status==='pending'||order.status==='approved'||order.status==='shipped')) {
    card.append(element('p','archive-shipping',
      'Họ tên: '+(order.recipient_name||'Chưa có')+'\nSĐT: '+(order.recipient_phone||'Chưa có')+'\nĐịa chỉ: '+(order.recipient_address||'Chưa có')));
  }
  if(order.shipping_carrier||order.tracking_number) {
    card.append(element('p','archive-shipping','Đơn vị: '+(order.shipping_carrier||'—')+'\nMã vận đơn: '+(order.tracking_number||'—')));
  }
  if(admin&&order.status==='pending') {
    card.append(actionButton('APPROVE OLD ORDER','archive-action',async()=>{
      if(window.confirm('Approve this previously placed order?')) await archiveAction('/api/admin/redemptions/'+order.id+'/decision',{decision:'approved'},true);
    },archiveBusy));
    card.append(actionButton('REJECT & REFUND','archive-action',async()=>{
      if(window.confirm('Reject this old order and refund the original KING cost?')) await archiveAction('/api/admin/redemptions/'+order.id+'/decision',{decision:'rejected'},true);
    },archiveBusy));
  }
  if(admin&&order.status==='approved') {
    card.append(actionButton('XÁC NHẬN GỬI HÀNG','archive-action',async()=>{
      const carrier=window.prompt('Nhập đơn vị vận chuyển:');
      if(!carrier?.trim()) return;
      const tracking=window.prompt('Nhập mã vận đơn:');
      if(!tracking?.trim()) return;
      if(window.confirm('Xác nhận đơn hàng cũ đã được gửi?')) await archiveAction('/api/admin/redemptions/'+order.id+'/ship',
        {shippingCarrier:carrier.trim(),trackingNumber:tracking.trim()},true);
    },archiveBusy));
    card.append(actionButton('CANCEL & REFUND','archive-action',async()=>{
      if(window.confirm('Hủy đơn hàng cũ chưa giao và hoàn lại KING?')) await archiveAction('/api/admin/redemptions/'+order.id+'/cancel',{},true);
    },archiveBusy));
  }
  if(!admin&&order.status==='shipped') {
    card.append(actionButton('✅ XÁC NHẬN ĐÃ NHẬN','archive-action',async()=>{
      if(window.confirm('Bạn đã nhận được đơn hàng cũ này?')) await archiveAction('/api/redemptions/'+order.id+'/receive',{},false);
    },archiveBusy));
  }
  return card;
}
async function archiveAction(endpoint,body,admin) {
  if(archiveBusy||(admin&&!isAdmin)) return;
  archiveBusy=true;
  try {
    const result=await apiRequest(endpoint,'POST',body);
    window.alert(result.message||'✅ Updated');
  } catch(error) {window.alert('⚠️ '+error.message);}
  finally {
    archiveBusy=false;
    if(admin) await loadAdminLegacyOrders();
    else await loadMyLegacyOrders();
  }
}
async function loadAdminLegacyOrders() {
  if(!isAdmin) return;
  const list=$('adminRedemptionsList');
  if(!list) return;
  text('adminRedemptionMessage','⏳ Loading previous orders...');
  try {
    const data=await apiRequest('/api/admin/redemptions');
    list.replaceChildren();
    for(const order of data.orders||[]) list.append(orderCard(order,true));
    text('adminRedemptionMessage',(data.orders||[]).length+' previous orders · New physical orders closed');
  } catch(error) {text('adminRedemptionMessage','⚠️ '+error.message);}
}
async function loadMyLegacyOrders({silent=false}={}) {
  const list=$('myOrdersList');
  if(!profileLoaded||!list) return;
  if(!silent) text('myOrdersMessage','⏳ Loading previous orders...');
  try {
    const data=await apiRequest('/api/redemptions/mine');
    const orders=data.orders||[];
    list.replaceChildren();
    for(const o of orders) list.append(orderCard(o,false));
    text('myOrdersMessage',orders.length?'Previous orders · New redemptions closed':'No previous orders.');
    const section=$('legacyOrdersSection');
    if(section) show('legacyOrdersSection',orders.length>0);
  } catch(error) {
    if(!silent) text('myOrdersMessage','⚠️ '+error.message);
  }
}

// =====================================
// WIN EFFECTS
// =====================================
function stopFireworks() {
  if(fwTimer!==null) clearInterval(fwTimer);
  if(fwStopTimer!==null) clearTimeout(fwStopTimer);
  fwTimer=null;fwStopTimer=null;
  const fireworks=$('fireworks');
  if(fireworks) {fireworks.classList.remove('show');fireworks.replaceChildren();}
}
function showFireworks(reward,oldUnlocked) {
  stopFireworks();
  const fireworks=$('fireworks');
  if(fireworks) {
    const box=element('div','win-box');
    box.append(element('div','big','🎉🏆🎉'),
      element('div','txt','WIN! +'+formatKING(reward)+' KING!'),
      element('div','sub',unlocked>oldUnlocked?'LEVEL '+unlocked+' UNLOCKED':'You defeated '+LEVELS[level-1].n));
    fireworks.append(box);
    fireworks.classList.add('show');fireworks.style.pointerEvents='none';
    const emojis=['🎉','🎊','⭐','✨','🎆','💥','🏆','🪙'];
    fwTimer=setInterval(()=>{
      for(let i=0;i<7;i++) {
        const item=element('div','confetti',emojis[Math.floor(Math.random()*emojis.length)]);
        item.style.left=Math.random()*100+'%';
        item.style.animationDuration=(2+Math.random()*2)+'s';
        fireworks.append(item);setTimeout(()=>item.remove(),4000);
      }
    },300);
    fwStopTimer=setTimeout(stopFireworks,5000);
  }
  try{tg?.HapticFeedback?.notificationOccurred('success');}catch{}
  [523,659,784,1047,784,1047,1319].forEach((freq,index)=>note(freq,0.28,index*0.13));
}
function showRoadmap() {
  const box=$('roadmapBox');
  if(box) {box.classList.remove('hidden');show('roadmapBox',true,'flex');}
}
function closeRoadmap() {
  const box=$('roadmapBox');
  if(box) {box.classList.add('hidden');show('roadmapBox',false);}
}
function connectButtons() {
  const bind=(id,fn)=>$(id)?.addEventListener('click',fn);
  bind('startBtn',startGame);bind('soundBtn',toggleSound);
  bind('claimDrawBtn',toggleClaimDraw);bind('retrySyncBtn',()=>syncMatch());
  bind('loadBoardsBtn',loadBoards);bind('loadAssetsBtn',loadBoards);
  bind('marketDialogClose',closeSale);
  $('marketSaleForm')?.addEventListener('submit',submitSale);
  $('marketDialog')?.addEventListener('click',event=>{if(event.target===$('marketDialog')&&!shopBusy)closeSale();});
  $('marketFilter')?.addEventListener('change',event=>{
    marketPiece=event.target.value;marketPage=0;void loadBoards();
  });
  bind('marketPrevBtn',()=>{if(marketPage>0&&!shopLoading){marketPage--;void loadBoards();}});
  bind('marketNextBtn',()=>{if(market?.hasMore&&!shopLoading){marketPage++;void loadBoards();}});
  document.addEventListener('chessking:view',event=>{
    if(event.detail!=='play')void loadBoards();
  });
  bind('adminRefreshBtn',loadAdminStats);bind('adminLoadPlayersBtn',loadAdminPlayers);
  bind('adminLoadRedemptionsBtn',loadAdminLegacyOrders);
  bind('loadMyOrdersBtn',()=>loadMyLegacyOrders());
  bind('adminDashboardBtn',()=>{
    if(!isAdmin) return;
    const panel=$('adminPanel');
    if(panel) {
      const opening=panel.hidden||panel.style.display==='none';
      show('adminPanel',opening);
      if(opening) void loadAdminStats();
    }
  });
  bind('roadmapBtn',showRoadmap);bind('closeRoadmapBtn',closeRoadmap);
  $('promotionBox')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-piece]');
    if(button&&event.currentTarget.contains(button)) choosePromotion(button.dataset.piece);
  });
  $('roadmapBox')?.addEventListener('click',event=>{
    if(event.target===$('roadmapBox')) closeRoadmap();
  });
  // Never bind the old new-gift controls. Hide them if a cached HTML page still contains them.
  for(const id of ['loadRewardsBtn','rewardShopList','rewardShopMessage','adminAddRewardBtn','adminLoadRewardsBtn','adminRewardsList','adminRewardsMessage','restartBtn']) show(id,false);
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible'&&activeMatch()&&!busy) void syncMatch();
  });
  window.addEventListener('online',()=>{
    if(needsSync&&!busy&&profileLoaded) void syncMatch();
  });
}

async function init() {
  try{tg?.ready();tg?.expand();}catch{}
  closePromotion();closeRoadmap();show('adminSection',false);
  connectButtons();renderLevels();renderBoard();renderBoards();
  await loadProfile();
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>void init(),{once:true});
else void init();
