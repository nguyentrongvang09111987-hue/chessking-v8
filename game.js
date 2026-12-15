
import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm';

const $ = id => document.getElementById(id);

const LEVELS = [
 {n:'Lv1 Beginner',reward:5,time:60,depth:0},
 {n:'Lv2 Attacker',reward:15,time:45,depth:1},
 {n:'Lv3 Defender',reward:30,time:30,depth:2},
 {n:'Lv4 Tactician',reward:60,time:20,depth:3},
 {n:'Lv5 Grandmaster',reward:120,time:10,depth:4}
];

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
let started = false;
let moveCount = 0;

function readInt(k,d) {
 const n = parseInt(localStorage.getItem(k)||'',10);
 return Number.isFinite(n) ? n : d;
}

/* SVG 3D CHESS PIECES */

function pieceSVG(color,type,square) {
 const white = color === 'w';
 const id = 'p' + square;
 const main = white ? '#fff0cf' : '#263343';
 const light = white ? '#fff9e9' : '#718092';
 const dark = white ? '#b9874d' : '#080e18';
 const stroke = white ? '#956b3c' : '#080d16';

 let shape = '';

 const base = `
 <ellipse cx="50" cy="88" rx="34" ry="8" fill="${dark}"/>
 <path d="M18 80 Q20 73 31 72 L69 72 Q80 73 82 80
 Q79 91 50 92 Q21 91 18 80Z"
 fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
 <ellipse cx="50" cy="78" rx="29" ry="5" fill="${light}" opacity=".65"/>
 `;

 if(type==='p') {
  shape = `
  <path d="M34 75 Q35 65 42 61 L42 55 Q32 50 35 42
  Q38 31 50 31 Q62 31 65 42 Q68 50 58 55
  L58 61 Q65 65 66 75Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <circle cx="50" cy="40" r="11" fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <ellipse cx="46" cy="36" rx="4" ry="2" fill="${light}" opacity=".8"/>
  `;
 }

 if(type==='r') {
  shape = `
  <path d="M28 72 L31 35 L69 35 L72 72Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <path d="M27 35 L27 20 L39 20 L39 28 L46 28 L46 20
  L55 20 L55 28 L63 28 L63 20 L74 20 L73 35Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <path d="M37 42 L63 42 M37 53 L63 53" stroke="${light}" stroke-width="3" opacity=".65"/>
  `;
 }

 if(type==='n') {
  shape = `
  <path d="M25 73 Q29 61 39 54 Q31 42 39 27
  Q45 17 56 15 Q52 27 66 32 Q77 40 70 57
  L77 73Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2.5"/>
  <path d="M42 30 Q51 35 59 39 Q50 39 43 36Z"
  fill="${dark}"/>
  <circle cx="57" cy="27" r="2.8" fill="${white?'#49321d':'#ffffff'}"/>
  <path d="M43 51 Q55 57 68 51" stroke="${light}" stroke-width="3" fill="none"/>
  `;
 }

 if(type==='b') {
  shape = `
  <path d="M32 73 Q34 61 42 54 Q35 44 39 32
  Q43 19 50 13 Q57 19 61 32 Q65 44 58 54
  Q66 61 68 73Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <path d="M50 18 L45 39 L55 39Z" fill="${dark}" opacity=".75"/>
  <path d="M42 56 Q50 61 58 56" stroke="${light}" stroke-width="3" fill="none"/>
  <circle cx="50" cy="12" r="4" fill="${light}"/>
  `;
 }

 if(type==='q') {
  shape = `
  <path d="M27 72 L32 39 L40 49 L50 28 L60 49 L68 39 L73 72Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <path d="M32 39 L25 25 L40 34 L50 17 L60 34 L75 25 L68 39"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <circle cx="25" cy="23" r="5" fill="${light}"/>
  <circle cx="50" cy="15" r="5" fill="${light}"/>
  <circle cx="75" cy="23" r="5" fill="${light}"/>
  <path d="M37 55 L63 55" stroke="${light}" stroke-width="3"/>
  `;
 }

 if(type==='k') {
  shape = `
  <path d="M32 73 L36 48 Q50 38 64 48 L68 73Z"
  fill="url(#${id}g)" stroke="${stroke}" stroke-width="2"/>
  <path d="M50 12 L50 39 M39 23 L61 23"
  stroke="${light}" stroke-width="7" stroke-linecap="round"/>
  <path d="M50 12 L50 39 M39 23 L61 23"
  stroke="${dark}" stroke-width="2" stroke-linecap="round"/>
  <path d="M39 51 Q50 57 61 51" stroke="${light}" stroke-width="3" fill="none"/>
  `;
 }

 return `
 <svg class="piece-svg ${white?'piece-white':'piece-black'}"
 viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"
 aria-label="${color==='w'?'White':'Black'} ${type}">
 <defs>
  <linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1">
   <stop offset="0%" stop-color="${light}"/>
   <stop offset="38%" stop-color="${main}"/>
   <stop offset="72%" stop-color="${white?'#d5a66b':'#263343'}"/>
   <stop offset="100%" stop-color="${dark}"/>
  </linearGradient>
 </defs>
 <ellipse cx="50" cy="94" rx="30" ry="4" fill="#000" opacity=".28"/>
 ${base}
 ${shape}
 </svg>`;
}

/* SOUND */

function note(freq,dur=.1,delay=0,type='sine') {
 if(!soundOn)return;
 try {
  if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();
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
 } catch(e){}
}

function toggleSound() {
 soundOn=!soundOn;
 localStorage.setItem('ck_sound',soundOn?'on':'off');
 $('soundBtn').textContent=soundOn?'🔊 Sound: On':'🔇 Sound: Off';
 if(soundOn)note(523,.2);
}

/* TIMER */

function stopTimer() {
 if(timerInterval)clearInterval(timerInterval);
 timerInterval=null;
}

function updateTimer() {
 $('timer').textContent=timeLeft+'s';
 $('timer').className=timeLeft<=10?'danger':'';
 $('timerLabel').textContent=LEVELS[level-1].n+': '+LEVELS[level-1].time+'s / move';
}

function startTimer() {
 stopTimer();
 if(!started||gameOver||game.turn()!=='w'||thinking)return;
 timeLeft=LEVELS[level-1].time;
 updateTimer();

 timerInterval=setInterval(()=>{
  if(gameOver||game.turn()!=='w'||!started){
   stopTimer();
   return;
  }
  timeLeft--;
  updateTimer();
  if(timeLeft<=5&&timeLeft>0)note(880,.08);
  if(timeLeft<=0){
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
 $('turn').textContent='⏰ TIME OUT! Boss gets 2 moves.';
 note(220,.3,0,'square');
 setTimeout(()=>botMove(true),350);
}

function setTurn(t) {
 const fen=game.fen().split(' ');
 fen[1]=t;
 game.load(fen.join(' '));
}

/* LEVELS */

function renderLevels() {
 $('levels').innerHTML='';
 LEVELS.forEach((L,i)=>{
  const b=document.createElement('button');
  b.className='lv'+(i+1===level?' active':'')+(i+1>unlocked?' locked':'');
  b.textContent=(i+1>unlocked?'🔒 ':'')+L.n+' (+'+L.reward+')';
  b.onclick=()=>{
   if(i+1>unlocked){
    alert('🔒 Win '+LEVELS[unlocked-1].n+' to unlock next level.');
    return;
   }
   level=i+1;
   resetGame();
  };
  $('levels').appendChild(b);
 });
 $('myToken').textContent=myToken;
 $('soundBtn').textContent=soundOn?'🔊 Sound: On':'🔇 Sound: Off';
 $('currentLevel').textContent='LV'+level;
 $('nextReward').textContent='+'+LEVELS[level-1].reward+' Token';
 updateTimer();
}

/* BOARD */

function squareName(r,c) {
 return 'abcdefgh'[c]+(8-r);
}

function render() {
 const board=$('board');
 board.innerHTML='';
 const matrix=game.board();

 for(let r=0;r<8;r++){
  for(let c=0;c<8;c++){
   const sq=squareName(r,c);
   const cell=document.createElement('div');
   cell.className='cell '+((r+c)%2===0?'light':'dark');

   if(selected===sq)cell.classList.add('selected');
   if(lastMove&&(lastMove.from===sq||lastMove.to===sq))cell.classList.add('last');

   const target=legalTargets.find(m=>m.to===sq);
   if(target)cell.classList.add(matrix[r][c]?'capture':'hint');

   const p=matrix[r][c];
   if(p)cell.innerHTML=pieceSVG(p.color,p.type,sq);

   cell.onclick=()=>clickSquare(sq);
   board.appendChild(cell);
  }
 }

 $('moveStatus').textContent='Moves: '+moveCount;

 if(gameOver)return;
 if(!started){
  $('turn').textContent='Press START GAME to play';
 }else if(thinking){
  $('turn').textContent='Boss is thinking…';
 }else if(game.turn()==='w'){
  $('turn').textContent=game.isCheck()?'⚠️ Your King is in check!':'Your turn (White)';
 }else{
  $('turn').textContent='Boss turn (Black)';
 }
}

/* PLAYER MOVES */

function clickSquare(sq) {
 if(!started||gameOver||thinking||game.turn()!=='w')return;
 const piece=game.get(sq);

 if(selected){
  const moves=legalTargets.filter(m=>m.to===sq);
  if(moves.length){
   if(moves.some(m=>m.promotion)){
    pendingPromotion={from:selected,to:sq};
    $('promotionBox').style.display='flex';
    return;
   }
   makePlayerMove(selected,sq);
   return;
  }
 }

 if(piece&&piece.color==='w'){
  selected=sq;
  legalTargets=game.moves({square:sq,verbose:true});
 }else{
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

function makePlayerMove(from,to,promotion) {
 try{
  const m=game.move({from,to,...(promotion?{promotion}:{})});
  if(!m)return;
  moveCount++;
  lastMove=m;
  selected=null;
  legalTargets=[];
  note(m.captured?620:440,.09);
  stopTimer();
  if(checkGameEnd())return;
  render();
  setTimeout(()=>botMove(false),250);
 }catch(e){console.error(e);}
}

/* BOSS AI */

function pieceValue(p) {
 return ({p:100,n:320,b:335,r:500,q:900,k:20000})[p.type]||0;
}

function evaluate(g) {
 if(g.isCheckmate())return g.turn()==='b'?-100000:100000;
 if(g.isDraw())return 0;
 let score=0;
 const b=g.board();

 for(let r=0;r<8;r++){
  for(let c=0;c<8;c++){
   const p=b[r][c];
   if(!p)continue;
   let v=pieceValue(p);
   const center=3.5-(Math.abs(3.5-r)+Math.abs(3.5-c))/2;
   if(p.type==='n'||p.type==='b')v+=center*(p.type==='n'?12:7);
   if(p.type==='p')v+=(p.color==='b'?r:7-r)*7+(c>=2&&c<=5?8:0);
   if(p.type==='q')v+=center*2;
   score+=(p.color==='b'?v:-v);
  }
 }
 if(g.isCheck())score+=(g.turn()==='w'?45:-45);
 return score;
}

function moveOrder(moves) {
 return moves.sort((a,b)=>{
  const score=m=>{
   let s=0;
   if(m.captured)s+=10*pieceValue({type:m.captured})-pieceValue({type:m.piece});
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
 const moves=moveOrder(g.moves({verbose:true}));

 if(maximizing){
  let best=-Infinity;
  for(const m of moves){
   g.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})});
   const s=minimax(g,depth-1,alpha,beta);
   g.undo();
   best=Math.max(best,s);
   alpha=Math.max(alpha,best);
   if(beta<=alpha)break;
  }
  return best;
 }

 let best=Infinity;
 for(const m of moves){
  g.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})});
  const s=minimax(g,depth-1,alpha,beta);
  g.undo();
  best=Math.min(best,s);
  beta=Math.min(beta,best);
  if(beta<=alpha)break;
 }
 return best;
}

function chooseBotMove() {
 const moves=moveOrder(game.moves({verbose:true}));
 if(!moves.length)return null;
 const depth=LEVELS[level-1].depth;
 if(depth===0)return moves[Math.floor(Math.random()*moves.length)];

 let best=-Infinity;
 let bestMoves=[];

 for(const m of moves){
  game.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})});
  const score=minimax(game,depth-1,-Infinity,Infinity);
  game.undo();

  const jitter=Math.random()*(level===2?35:level===3?8:level===4?2:.3);
  const total=score+jitter;
  if(total>best){
   best=total;
   bestMoves=[m];
  }else if(Math.abs(total-best)<.001){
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
  if(gameOver||game.turn()!=='b'){
   thinking=false;
   return;
  }

  const m=chooseBotMove();
  if(!m){
   thinking=false;
   checkGameEnd();
   return;
  }

  const played=game.move({from:m.from,to:m.to,...(m.promotion?{promotion:m.promotion}:{})});
  if(!played){
   thinking=false;
   return;
  }

  moveCount++;
  lastMove=played;
  note(played.captured?330:260,.09);
  thinking=false;

  if(checkGameEnd())return;

  if(extra&&timeoutExtra){
   timeoutExtra=false;
   setTurn('b');
   render();
   setTimeout(()=>botMove(false),250);
   return;
  }

  selected=null;
  legalTargets=[];
  render();
  startTimer();
 },100);
}

/* END GAME */

function checkGameEnd() {
 if(!game.isGameOver())return false;
 gameOver=true;
 stopTimer();
 thinking=false;

 if(game.isCheckmate()){
  if(game.turn()==='b'){
   const reward=LEVELS[level-1].reward;
   myToken+=reward;
   localStorage.setItem('ck_token',String(myToken));
   $('myToken').textContent=myToken;
   $('turn').textContent='🏆 CHECKMATE! You win! +'+reward+' Token';
   showFireworks();
   unlockNext();
  }else{
   $('turn').textContent='😢 Boss wins! Checkmate.';
   note(196,.4);
  }
 }else if(game.isStalemate()){
  $('turn').textContent='🤝 Draw by stalemate.';
 }else if(game.isThreefoldRepetition()){
  $('turn').textContent='🤝 Draw by repetition.';
 }else if(game.isInsufficientMaterial()){
  $('turn').textContent='🤝 Draw: insufficient material.';
 }else if(game.isDraw()){
  $('turn').textContent='🤝 Draw game.';
 }
 render();
 return true;
}

function unlockNext() {
 if(level===unlocked&&unlocked<5){
  unlocked++;
  localStorage.setItem('ck_unlock',String(unlocked));
  renderLevels();
  setTimeout(()=>alert('🔓 UNLOCKED Lv'+unlocked+'! '+LEVELS[unlocked-1].n),500);
 }else{
  renderLevels();
 }
}

/* WIN EFFECT */

function showFireworks() {
 const fw=$('fireworks');
 fw.innerHTML='<div class="win-box"><div class="big">🎉🏆🎉</div><div class="txt">WIN! +'+LEVELS[level-1].reward+' Token!</div><div class="sub">You win '+LEVELS[level-1].n+'</div></div>';
 fw.classList.add('show');
 const emojis=['🎉','🎊','⭐','✨','🎆','💥','🏆','🪙'];
 if(fwTimer)clearInterval(fwTimer);
 fwTimer=setInterval(()=>{
  for(let i=0;i<7;i++){
   const s=document.createElement('div');
   s.className='confetti';
   s.textContent=emojis[Math.floor(Math.random()*emojis.length)];
   s.style.left=Math.random()*100+'%';
   s.style.animationDuration=(2+Math.random()*2)+'s';
   fw.appendChild(s);
   setTimeout(()=>s.remove(),4000);
  }
 },300);
 try{window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success');}catch(e){}
 [523,659,784,1047,784,1047,1319].forEach((f,i)=>note(f,.28,i*.13));
}

function stopFireworks() {
 const fw=$('fireworks');
 fw.classList.remove('show');
 fw.innerHTML='';
 if(fwTimer)clearInterval(fwTimer);
 fwTimer=null;
}

/* BUTTONS */

function startGame() {
 if(gameOver){
  resetGame();
 }
 started=true;
 $('startBtn').textContent='▶ PLAY AGAIN';
 $('playerStatus').textContent='Playing';
 render();
 startTimer();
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
 started=false;
 moveCount=0;
 timeLeft=LEVELS[level-1].time;
 $('promotionBox').style.display='none';
 $('startBtn').textContent='▶ START GAME';
 $('playerStatus').textContent='Ready';
 renderLevels();
 render();
 updateTimer();
}

function showRoadmap() {
 $('roadmapBox').classList.remove('hidden');
 $('roadmapBox').style.display='block';
}

function closeRoadmap() {
 $('roadmapBox').classList.add('hidden');
 $('roadmapBox').style.display='none';
}

$('startBtn').addEventListener('click',startGame);
$('restartBtn').addEventListener('click',resetGame);
$('soundBtn').addEventListener('click',toggleSound);
$('roadmapBtn').addEventListener('click',showRoadmap);
$('closeRoadmapBtn').addEventListener('click',closeRoadmap);

document.querySelectorAll('[data-piece]').forEach(b=>{
 b.addEventListener('click',()=>choosePromotion(b.dataset.piece));
});

window.showRoadmap=showRoadmap;
window.closeRoadmap=closeRoadmap;
window.resetGame=resetGame;
window.toggleSound=toggleSound;
window.choosePromotion=choosePromotion;

try{
 window.Telegram?.WebApp?.ready();
 window.Telegram?.WebApp?.expand();
}catch(e){}

renderLevels();
render();
updateTimer();
