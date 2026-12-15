
import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

const $ = id => document.getElementById(id);

const LEVELS = [
 {n:'Lv1 Beginner',reward:5,time:60,depth:0},
 {n:'Lv2 Attacker',reward:15,time:45,depth:1},
 {n:'Lv3 Defender',reward:30,time:30,depth:2},
 {n:'Lv4 Tactician',reward:60,time:20,depth:3},
 {n:'Lv5 Grandmaster',reward:120,time:10,depth:3}
];

const GLYPH = {
 wk:'♔',wq:'♕',wr:'♖',wb:'♗',wn:'♘',wp:'♙',
 bk:'♚',bq:'♛',br:'♜',bb:'♝',bn:'♞',bp:'♟'
};

let game = new Chess();
let level = 1;
let selected = null;
let legalTargets = [];
let lastMove = null;

let myToken = readInt('ck_token',0);
let unlocked = Math.min(5,Math.max(1,readInt('ck_unlock',1)));

let timeLeft = 60;
let timerInterval = null;
let fwTimer = null;
let soundOn = localStorage.getItem('ck_sound') !== 'off';

let audioCtx = null;
let thinking = false;
let pendingPromotion = null;
let timeoutExtra = false;
let gameOver = false;

function readInt(k,d) {
 const n = parseInt(localStorage.getItem(k)||'',10);
 return Number.isFinite(n) ? n : d;
}

function setTurn(t) {
 const fen = game.fen().split(' ');
 fen[1] = t;
 game.load(fen.join(' '));
}

function showRoadmap() {
 $('roadmapBox').style.display='block';
}

function closeRoadmap() {
 $('roadmapBox').style.display='none';
}

window.showRoadmap=showRoadmap;
window.closeRoadmap=closeRoadmap;

function note(freq,dur=.1,delay=0,type='sine') {
 if(!soundOn)return;
 try {
  if(!audioCtx) audioCtx=new(window.AudioContext||window.webkitAudioContext)();
  if(audioCtx.state==='suspended')audioCtx.resume();

  const o=audioCtx.createOscillator();
  const g=audioCtx.createGain();

  o.type=type;
  o.frequency.value=freq;
  g.gain.setValueAtTime(.12,audioCtx.currentTime+delay);
  g.gain.exponentialRampToValueAtTime(.001,audioCtx.currentTime+delay+dur);

  o.connect(g);
  g.connect(audioCtx.destination);

  o.start(audioCtx.currentTime+delay);
  o.stop(audioCtx.currentTime+delay+dur);
 } catch(e) {}
}

function toggleSound() {
 soundOn=!soundOn;
 localStorage.setItem('ck_sound',soundOn?'on':'off');
 $('soundBtn').textContent=soundOn?'🔊 Sound: On':'🔇 Sound: Off';
 if(soundOn)note(523,.2);
}

window.toggleSound=toggleSound;

function stopTimer() {
 if(timerInterval) {
  clearInterval(timerInterval);
  timerInterval=null;
 }
}

function updateTimer() {
 const t=$('timer');
 t.textContent=timeLeft+'s';
 t.className=timeLeft<=10?'danger':'';
 $('timerLabel').textContent=LEVELS[level-1].n+': '+LEVELS[level-1].time+'s / move';
}

function startTimer() {
 stopTimer();

 if(gameOver||game.turn()!=='w'||thinking)return;

 timeLeft=LEVELS[level-1].time;
 updateTimer();

 timerInterval=setInterval(()=>{
  if(gameOver||game.turn()!=='w') {
   stopTimer();
   return;
  }

  timeLeft--;
  updateTimer();

  if(timeLeft<=5&&timeLeft>0)note(880,.08);

  if(timeLeft<=0) {
   stopTimer();
   onTimeout();
  }
 },1000);
}

function onTimeout() {
 if(gameOver||game.turn()!=='w')return;

 timeoutExtra=true;
 setTurn('b');

 $('timer').textContent='TIME OUT!';
 $('timer').className='timeout';
 $('turn').textContent='⏰ TIME OUT! Bot gets 2 moves.';

 note(220,.3,0,'square');

 setTimeout(()=>botMove(true),350);
}

function renderLevels() {
 $('levels').innerHTML='';

 LEVELS.forEach((L,i)=>{
  const b=document.createElement('button');

  b.className='lv'+
   (i+1===level?' active':'')+
   (i+1>unlocked?' locked':'');

  b.textContent=(i+1>unlocked?'🔒 ':'')+
   L.n+' (+'+L.reward+')';

  b.onclick=()=>{
   if(i+1>unlocked) {
    alert('🔒 Win '+LEVELS[unlocked-1].n+' to unlock the next level.');
    return;
   }

   level=i+1;
   resetGame();
  };

  $('levels').appendChild(b);
 });

 $('myToken').textContent=myToken;
 $('soundBtn').textContent=soundOn?'🔊 Sound: On':'🔇 Sound: Off';

 updateTimer();
}

function squareName(r,c) {
 return 'abcdefgh'[c]+(8-r);
}

function render() {
 const board=$('board');
 board.innerHTML='';

 const matrix=game.board();

 for(let r=0;r<8;r++) {
  for(let c=0;c<8;c++) {
   const sq=squareName(r,c);
   const cell=document.createElement('div');

   cell.className='cell '+((r+c)%2===0?'light':'dark');

   if(selected===sq)cell.classList.add('selected');

   if(lastMove&&(lastMove.from===sq||lastMove.to===sq))
    cell.classList.add('last');

   const target=legalTargets.find(m=>m.to===sq);

   if(target)
    cell.classList.add(matrix[r][c]?'capture':'hint');

   const p=matrix[r][c];

   if(p) {
    const span=document.createElement('span');
    span.className='piece '+(p.color==='w'?'white':'black');
    span.textContent=GLYPH[p.color+p.type];
    cell.appendChild(span);
   }

   cell.onclick=()=>clickSquare(sq);
   board.appendChild(cell);
  }
 }

 if(gameOver)return;

 if(thinking)
  $('turn').textContent='Bot turn (Black) · thinking…';
 else if(game.turn()==='w')
  $('turn').textContent=game.isCheck()?'⚠️ Your King is in check!':'Your turn (White) · '+LEVELS[level-1].n;
 else
  $('turn').textContent='Bot turn (Black)';
}

function clickSquare(sq) {
 if(gameOver||thinking||game.turn()!=='w')return;

 const piece=game.get(sq);

 if(selected) {
  const moves=legalTargets.filter(m=>m.to===sq);

  if(moves.length) {
   const promotion=moves.find(m=>m.promotion);

   if(promotion) {
    pendingPromotion={from:selected,to:sq};
    $('promotionBox').style.display='flex';
    return;
   }

   makePlayerMove(selected,sq);
   return;
  }
 }

 if(piece&&piece.color==='w') {
  selected=sq;
  legalTargets=game.moves({square:sq,verbose:true});
 } else {
  selected=null;
  legalTargets=[];
 }

 render();
}

function choosePromotion(type) {
 $('promotionBox').style.display='none';

 if(!pendingPromotion)return;

 const p=pendingPromotion;
 pendingPromotion=null;

 makePlayerMove(p.from,p.to,type);
}

window.choosePromotion=choosePromotion;

function makePlayerMove(from,to,promotion) {
 try {
  const m=game.move({
   from,
   to,
   ...(promotion?{promotion}:{})
  });

  if(!m)return;

  lastMove=m;
  selected=null;
  legalTargets=[];

  note(m.captured?620:440,.09);
  stopTimer();

  if(checkGameEnd())return;

  render();
  setTimeout(()=>botMove(false),250);
 } catch(e) {
  console.error(e);
 }
}

function pieceValue(p) {
 return ({p:100,n:320,b:335,r:500,q:900,k:20000})[p.type]||0;
}

function evaluate(g) {
 if(g.isCheckmate())return g.turn()==='b'?-100000:100000;
 if(g.isDraw())return 0;

 let score=0;
 const b=g.board();

 for(let r=0;r<8;r++) {
  for(let c=0;c<8;c++) {
   const p=b[r][c];
   if(!p)continue;

   let v=pieceValue(p);

   const center=3.5-
    (Math.abs(3.5-r)+Math.abs(3.5-c))/2;

   if(p.type==='n'||p.type==='b')
    v+=center*(p.type==='n'?12:7);

   if(p.type==='p')
    v+=(p.color==='b'?r:7-r)*7+(c>=2&&c<=5?8:0);

   if(p.type==='q')v+=center*2;

   score+=(p.color==='b'?v:-v);
  }
 }

 if(g.isCheck())score+=(g.turn()==='w'?45:-45);

 return score;
}

function moveOrder(g,moves) {
 return moves.sort((a,b)=>{
  const score=m=>{
   let s=0;

   if(m.captured)
    s+=10*pieceValue({type:m.captured})-pieceValue({type:m.piece});

   if(m.promotion)s+=800;
   if(m.san.includes('+'))s+=35;
   if(m.san.includes('#'))s+=100000;

   return s;
  };

  return score(b)-score(a);
 });
}

function minimax(g,depth,alpha,beta) {
 if(depth===0||g.isGameOver())return evaluate(g);

 const maximizing=g.turn()==='b';
 let moves=moveOrder(g,g.moves({verbose:true}));

 if(maximizing) {
  let best=-Infinity;

  for(const m of moves) {
   g.move(m);
   const s=minimax(g,depth-1,alpha,beta);
   g.undo();

   best=Math.max(best,s);
   alpha=Math.max(alpha,best);

   if(beta<=alpha)break;
  }

  return best;
 }

 let best=Infinity;

 for(const m of moves) {
  g.move(m);
  const s=minimax(g,depth-1,alpha,beta);
  g.undo();

  best=Math.min(best,s);
  beta=Math.min(beta,best);

  if(beta<=alpha)break;
 }

 return best;
}

function chooseBotMove() {
 const moves=moveOrder(game,game.moves({verbose:true}));

 if(!moves.length)return null;

 const depth=LEVELS[level-1].depth;

 if(depth===0)
  return moves[Math.floor(Math.random()*moves.length)];

 let best=-Infinity;
 let bestMoves=[];

 for(const m of moves) {
  game.move(m);

  const s=minimax(game,depth-1,-Infinity,Infinity);

  game.undo();

  const jitter=Math.random()*
   (level===2?35:level===3?8:level===4?2:.3);

  const total=s+jitter;

  if(total>best) {
   best=total;
   bestMoves=[m];
  } else if(Math.abs(total-best)<.001) {
   bestMoves.push(m);
  }
 }

 return bestMoves[Math.floor(Math.random()*bestMoves.length)]||moves[0];
}

function botMove(extra=false) {
 if(gameOver||game.turn()!=='b')return;

 thinking=true;
 render();

 setTimeout(()=>{
  if(gameOver||game.turn()!=='b') {
   thinking=false;
   return;
  }

  const m=chooseBotMove();

  if(!m) {
   thinking=false;
   checkGameEnd();
   return;
  }

  const played=game.move({
   from:m.from,
   to:m.to,
   ...(m.promotion?{promotion:m.promotion}:{})
  });

  lastMove=played;
  note(played.captured?330:260,.09);

  thinking=false;

  if(checkGameEnd())return;

  if(extra&&timeoutExtra) {
   timeoutExtra=false;
   setTurn('b');
   render();
   setTimeout(()=>botMove(false),220);
   return;
  }

  selected=null;
  legalTargets=[];
  render();
  startTimer();

 },100);
}

function checkGameEnd() {
 if(!game.isGameOver())return false;

 gameOver=true;
 stopTimer();
 thinking=false;

 if(game.isCheckmate()) {
  if(game.turn()==='b') {
   const reward=LEVELS[level-1].reward;

   myToken+=reward;
   localStorage.setItem('ck_token',String(myToken));
   $('myToken').textContent=myToken;

   $('turn').textContent='🏆 CHECKMATE! You win! +'+reward+' Token';

   showFireworks();
   unlockNext();
  } else {
   $('turn').textContent='😢 Bot wins! Checkmate.';
   note(196,.4);
  }
 } else if(game.isStalemate())
  $('turn').textContent='🤝 Draw by stalemate.';
 else if(game.isThreefoldRepetition())
  $('turn').textContent='🤝 Draw by repetition.';
 else if(game.isInsufficientMaterial())
  $('turn').textContent='🤝 Draw: insufficient material.';
 else if(game.isDraw())
  $('turn').textContent='🤝 Draw game.';

 render();
 return true;
}

function unlockNext() {
 if(level===unlocked&&unlocked<5) {
  unlocked++;
  localStorage.setItem('ck_unlock',String(unlocked));
  renderLevels();

  setTimeout(()=>{
   alert('🔓 UNLOCKED Lv'+unlocked+'! '+LEVELS[unlocked-1].n);
  },500);
 } else {
  renderLevels();
 }
}

function showFireworks() {
 const fw=$('fireworks');

 fw.innerHTML=
  '<div class="win-box"><div class="big">🎉🏆🎉</div>'+
  '<div class="txt">WIN! +'+LEVELS[level-1].reward+' Token!</div>'+
  '<div class="sub">You win '+LEVELS[level-1].n+'</div></div>';

 fw.classList.add('show');

 const emojis=['🎉','🎊','⭐','✨','🎆','💥','🏆','🪙'];

 if(fwTimer)clearInterval(fwTimer);

 fwTimer=setInterval(()=>{
  for(let i=0;i<7;i++) {
   const s=document.createElement('div');

   s.className='confetti';
   s.textContent=emojis[Math.floor(Math.random()*emojis.length)];
   s.style.left=Math.random()*100+'%';
   s.style.animationDuration=(2+Math.random()*2)+'s';

   fw.appendChild(s);
   setTimeout(()=>s.remove(),4000);
  }
 },300);

 try {
  window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');
 } catch(e) {}

 [523,659,784,1047,784,1047,1319].forEach((f,i)=>note(f,.28,i*.13));
}

function stopFireworks() {
 const fw=$('fireworks');

 fw.classList.remove('show');
 fw.innerHTML='';

 if(fwTimer) {
  clearInterval(fwTimer);
  fwTimer=null;
 }
}

function resetGame() {
 stopFireworks();
 stopTimer();

 game=new Chess();
 selected=null;
 legalTargets=[];
 lastMove=null;
 thinking=false;
 gameOver=false;
 timeoutExtra=false;
 pendingPromotion=null;

 $('promotionBox').style.display='none';

 timeLeft=LEVELS[level-1].time;

 renderLevels();
 render();
 startTimer();
}

window.resetGame=resetGame;

renderLevels();
render();
startTimer();
