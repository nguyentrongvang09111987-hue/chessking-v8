"use strict";

/* ChessKing V8 Phase 1 — server-authoritative Boss AI.
   Requires Node >=18, express, pg and chess.js 1.4.0.
   Deploy together with the Phase 1 frontend (apiVersion: 2).
   No blockchain, NFT minting or withdrawals are enabled. */

const crypto = require("crypto");
const path = require("path");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");
const { Chess } = require("chess.js");

const LEVELS = [
  { name: "Beginner",    reward: 10000,   time: 60, depth: 1 },
  { name: "Attacker",    reward: 50000,   time: 45, depth: 3 },
  { name: "Defender",    reward: 100000,  time: 30, depth: 4 },
  { name: "Tactician",   reward: 500000,  time: 20, depth: 5 },
  { name: "Grandmaster", reward: 1000000, time: 10, depth: 6 }
];
const BOARDS = [
  { code: "classic", name: "Classic Board", price: "0", tier: 0 },
  { code: "bronze", name: "Bronze Board", price: "5000000", tier: 1 },
  { code: "silver", name: "Silver Board", price: "20000000", tier: 2 },
  { code: "gold", name: "Gold Board", price: "50000000", tier: 3 },
  { code: "diamond", name: "Diamond Board", price: "100000000", tier: 4 }
];
const API_VERSION = 2;
const CAMPAIGNS = new Map([
  ["telegram","Telegram groups"],
  ["facebook","Facebook groups"],
  ["tgapp","TG.app"],
  ["reddit","Reddit"],
  ["discord","Discord"],
  ["telegram_ads","Telegram Ads"],
  ["facebook_ads","Facebook Ads"],
  ["other","Other campaign"]
]);
const UNKNOWN_SOURCE = "unknown";
const CAMPAIGN_TTL_SECONDS = 7*24*60*60;
function campaignCode(value) {
  return typeof value==="string" && value.startsWith("src_") &&
    CAMPAIGNS.has(value.slice(4)) ? value.slice(4) : UNKNOWN_SOURCE;
}
// The signed launch code carries no Telegram ID. The server binds its signature
// to the authenticated user and does not use the campaign for game rewards.
function campaignSignature(botToken,userId,source,issued) {
  return crypto.createHmac("sha256",botToken)
    .update("ChessKing campaign v1|"+String(userId)+"|"+source+"|"+String(issued))
    .digest("hex");
}
function makeCampaignLaunchCode(botToken,userId,source,issued=Math.floor(Date.now()/1000)) {
  if(!botToken||!CAMPAIGNS.has(source)||!Number.isSafeInteger(userId)||userId<=0) return "";
  return source+"."+issued+"."+campaignSignature(botToken,userId,source,issued);
}
function verifyCampaignLaunchCode(botToken,userId,code,now=Math.floor(Date.now()/1000)) {
  if(!botToken||typeof code!=="string"||code.length>130) return UNKNOWN_SOURCE;
  const m=/^([a-z_]+)\.([0-9]{1,12})\.([0-9a-f]{64})$/.exec(code);
  if(!m||!CAMPAIGNS.has(m[1])) return UNKNOWN_SOURCE;
  const issued=Number(m[2]);
  if(!Number.isSafeInteger(issued)||issued>now+60||now-issued>CAMPAIGN_TTL_SECONDS) return UNKNOWN_SOURCE;
  const expected=campaignSignature(botToken,userId,m[1],issued);
  return crypto.timingSafeEqual(Buffer.from(m[3],"hex"),Buffer.from(expected,"hex"))
    ? m[1] : UNKNOWN_SOURCE;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SQUARE = /^[a-h][1-8]$/;
const PIECE_VALUE = { p:100, n:320, b:335, r:500, q:900, k:20000 };

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new ApiError(status, message); }

function inputMove(input) {
  if (!input || typeof input !== "object" ||
      typeof input.from !== "string" || typeof input.to !== "string" ||
      !SQUARE.test(input.from) || !SQUARE.test(input.to) ||
      (input.promotion !== undefined && !["q","r","b","n"].includes(input.promotion))) {
    fail(400, "Invalid chess move");
  }
  return { from: input.from, to: input.to, ...(input.promotion ? {promotion: input.promotion} : {}) };
}
function compactMove(move) {
  return { from: move.from, to: move.to, ...(move.promotion ? {promotion: move.promotion} : {}) };
}
function playMove(chess, input) {
  try {
    const move = chess.move(inputMove(input));
    if (!move) fail(400, "Illegal move");
    return compactMove(move);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, "Illegal move");
  }
}
function replay(moves) {
  const chess = new Chess();
  const count = new Map();
  const note = () => {
    const key = chess.fen().split(" ").slice(0,4).join(" ");
    count.set(key, (count.get(key) || 0) + 1);
    return count.get(key);
  };
  let repetitions = note();
  for (const move of moves) {
    playMove(chess, move);
    repetitions = note();
  }
  return { chess, repetitions, note: () => { repetitions = note(); return repetitions; } };
}
function halfmoves(chess) { return Number(chess.fen().split(" ")[4]); }
function claimable(chess, repetitions) {
  return repetitions >= 3 || halfmoves(chess) >= 100;
}
function boardResult(chess, repetitions) {
  // Checkmate takes precedence over automatic move-count draws.
  if (chess.isCheckmate()) return { result: chess.turn() === "b" ? "win" : "loss", reason: "checkmate" };
  if (chess.isStalemate()) return { result: "draw", reason: "stalemate" };
  if (chess.isInsufficientMaterial()) return { result: "draw", reason: "insufficient_material" };
  if (repetitions >= 5) return { result: "draw", reason: "fivefold_repetition" };
  if (halfmoves(chess) >= 150) return { result: "draw", reason: "75_move_rule" };
  return null;
}
function timeoutResult(chess) {
  // Proven common no-mate cases. A lone king can never deliver mate.
  // chess.js detects common dead material configurations; a complete proof
  // for every unusual blocked position is outside this engine's scope.
  const bossHasNonKing = chess.board().flat().some(p => p && p.color === "b" && p.type !== "k");
  return chess.isInsufficientMaterial() || !bossHasNonKing
    ? { result: "draw", reason: "timeout_no_mate" }
    : { result: "loss", reason: "timeout" };
}

// LV1 retains the existing beginner AI. All search runs in a worker.
function evaluate(chess) {
  if (chess.isCheckmate()) return chess.turn() === "b" ? -100000 : 100000;
  if (chess.isStalemate() || chess.isInsufficientMaterial()) return 0;
  let score = 0;
  const matrix = chess.board();
  for (let row=0; row<8; row++) for (let col=0; col<8; col++) {
    const p = matrix[row][col];
    if (!p) continue;
    let value = PIECE_VALUE[p.type];
    const center = 3.5 - (Math.abs(3.5-row)+Math.abs(3.5-col))/2;
    if (p.type === "n" || p.type === "b") value += center * (p.type === "n" ? 12 : 7);
    if (p.type === "p") {
      value += (p.color === "b" ? row : 7-row)*7;
      if (col>=2 && col<=5) value += 8;
    }
    if (p.type === "q") value += center*2;
    score += p.color === "b" ? value : -value;
  }
  if (chess.isCheck()) score += chess.turn() === "w" ? 45 : -45;
  return score;
}
function ordered(chess) {
  const score = m => (m.captured ? 10*PIECE_VALUE[m.captured]-PIECE_VALUE[m.piece] : 0) +
    (m.promotion ? 800 : 0) + (m.san.includes("#") ? 100000 : m.san.includes("+") ? 35 : 0);
  return chess.moves({verbose:true}).sort((a,b)=>score(b)-score(a));
}
function legacyBossSearch(fen, level) {
  const chess = new Chess(fen);
  const roots = ordered(chess);
  if (!roots.length) return null;
  const end = Date.now() + [300,600,1100,1600,2200][level-1];
  const limit = Math.min(LEVELS[level-1].depth, 3);
  const jitter = [100,35,8,2,0.3][level-1];
  const random = roots.map(()=>Math.random()*jitter);
  const stopped = Symbol("budget");
  function minimax(depth, alpha, beta) {
    if (Date.now()>end) throw stopped;
    if (!depth || chess.isCheckmate() || chess.isStalemate() || chess.isInsufficientMaterial()) return evaluate(chess);
    const max = chess.turn()==="b";
    let best = max ? -Infinity : Infinity;
    for (const m of ordered(chess)) {
      chess.move(compactMove(m));
      let result;
      try { result = minimax(depth-1, alpha, beta); }
      finally { chess.undo(); }
      if (max) { best=Math.max(best,result); alpha=Math.max(alpha,best); }
      else { best=Math.min(best,result); beta=Math.min(beta,best); }
      if (beta<=alpha) break;
    }
    return best;
  }
  let bestMove = roots[0];
  for (let depth=1; depth<=limit; depth++) {
    let bestScore = -Infinity, candidate = bestMove;
    try {
      for (let i=0; i<roots.length; i++) {
        chess.move(compactMove(roots[i]));
        let score;
        try { score = minimax(depth-1,-Infinity,Infinity) + random[i]; }
        finally { chess.undo(); }
        if (score>bestScore) { bestScore=score; candidate=roots[i]; }
      }
      bestMove=candidate;
    } catch (error) {
      if (error!==stopped) throw error;
      break;
    }
  }
  return compactMove(bestMove);
}
// Stronger Boss AI for LV2–LV5. chess.js 1.4.0 exposes its fast internal
// legal-move generator and reversible moves; the public API remains the
// authority for all actual game moves. No additional package is required.
const BOSS_SEARCH = {
  2: { depth: 3, ms: 950, nodes: 45000, qDepth: 4 },
  3: { depth: 4, ms: 1650, nodes: 100000, qDepth: 5 },
  4: { depth: 5, ms: 2500, nodes: 180000, qDepth: 6 },
  5: { depth: 6, ms: 3500, nodes: 280000, qDepth: 7 }
};
const ADV_VALUE = {p:100,n:320,b:335,r:505,q:950,k:0};
const ADV_PHASE = {p:0,n:1,b:1,r:2,q:4,k:0};
const MATE = 30000;
const KNIGHT_STEPS = [-33,-31,-18,-14,14,18,31,33];
const DIAGONALS = [-17,-15,15,17];
const STRAIGHTS = [-16,-1,1,16];
const QUEEN_STEPS = [...DIAGONALS,...STRAIGHTS];
const ATTACK_WEIGHT = {p:2,n:4,b:4,r:5,q:7,k:0};
function kingPressure(board, king, attacker) {
  let pressure=0, attackers=0;
  const near=s=>Math.abs((s&7)-(king&7))<=1 && Math.abs((s>>4)-(king>>4))<=1;
  for(let i=0;i<120;i++){
    if(i&0x88){i+=7;continue;}
    const p=board[i];
    if(!p||p.color!==attacker||p.type==="k")continue;
    let hits=0;
    if(p.type==="p"){
      const d=attacker==="w"?-16:16;
      for(const offset of [d-1,d+1]){
        const to=i+offset;
        if(!(to&0x88)&&near(to))hits++;
      }
    }else{
      const steps=p.type==="n"?KNIGHT_STEPS:p.type==="b"?DIAGONALS:p.type==="r"?STRAIGHTS:QUEEN_STEPS;
      for(const d of steps){
        for(let to=i+d;!(to&0x88);to+=d){
          if(near(to))hits++;
          if(board[to]||p.type==="n")break;
        }
      }
    }
    if(hits){attackers++;pressure+=hits*ATTACK_WEIGHT[p.type];}
  }
  return Math.min(110, Math.round(pressure*(1+Math.max(0,attackers-1)*0.2)));
}
function fastCompatible(c) {
  return typeof c._moves==="function" && typeof c._makeMove==="function" &&
    typeof c._undoMove==="function" && Array.isArray(c._board) &&
    typeof c._hash==="bigint" && typeof c._halfMoves==="number";
}
function fastSquare(i) { return String.fromCharCode(97+(i&7))+(8-(i>>4)); }
function fastCompact(m) {
  return {from:fastSquare(m.from),to:fastSquare(m.to),...(m.promotion?{promotion:m.promotion}:{})};
}
function fastKey(m) { return m ? m.from+":"+m.to+":"+(m.promotion||"") : ""; }

// Tapered positional evaluation: king shelter in middlegame, active king in
// endgames, development, center control, pawn structure, passed pawns,
// bishop pair, open rook files and basic mating conversion.
function advancedEvaluate(c) {
  const board=c._board;
  const files=[new Int8Array(8),new Int8Array(8)];
  const bishops=[0,0], pawns=[], rooks=[], kings=[0,0], material=[0,0];
  let middle=0, ending=0, phase=0;
  for(let i=0;i<120;i++) {
    if(i&0x88){i+=7;continue;}
    const p=board[i]; if(!p) continue;
    const side=p.color==="w"?0:1, sign=side===0?1:-1;
    const x=i&7,y=i>>4, rank=side===0?7-y:y;
    const center=7-(Math.abs(3.5-x)+Math.abs(3.5-y));
    const fileCenter=3.5-Math.abs(3.5-x);
    let mg=ADV_VALUE[p.type],eg=mg;
    phase+=ADV_PHASE[p.type]; material[side]+=mg;
    switch(p.type) {
      case "p":
        files[side][x]++;
        pawns.push([side,x,rank]);
        mg+=rank*5+fileCenter*3+(rank>=3&&rank<=4&&x>=2&&x<=5?16:0);
        eg+=rank*10+fileCenter*2;
        break;
      case "n":
        mg+=center*13-45+(rank===0?-12:0);
        eg+=center*10-35;
        break;
      case "b":
        bishops[side]++;
        mg+=center*7-20+(rank===0?-14:0);
        eg+=center*6-15;
        break;
      case "r":
        rooks.push([side,x,rank]);
        mg+=rank===6?23:0;
        eg+=rank===6?35:0;
        break;
      case "q":
        mg+=center*3-(rank>=3?8:0);
        eg+=center*5;
        break;
      case "k":
        kings[side]=i;
        mg+=-center*12+(rank===0&&(x<=2||x>=6)?30:0);
        eg+=center*13-35;
        break;
    }
    middle+=sign*mg; ending+=sign*eg;
  }
  for(const [side,x,rank] of pawns) {
    const sign=side===0?1:-1;
    let isolated=true, passed=true;
    for(let f=Math.max(0,x-1);f<=Math.min(7,x+1);f++) {
      if(f!==x && files[side][f]) isolated=false;
    }
    // A passed pawn has no enemy pawn ahead on this file or adjacent files.
    for(let r=rank+1;r<=6&&passed;r++) {
      const row=side===0?7-r:r;
      for(let f=Math.max(0,x-1);f<=Math.min(7,x+1);f++) {
        const p=board[row*16+f];
        if(p?.type==="p"&&p.color!==(side===0?"w":"b")) {passed=false;break;}
      }
    }
    if(isolated){middle-=sign*11;ending-=sign*9;}
    if(passed){middle+=sign*(5+rank*rank*2);ending+=sign*(10+rank*rank*5);}
    const row=side===0?7-rank:rank;
    const behind=row+(side===0?1:-1);
    if(behind>=0&&behind<8) for(const f of [x-1,x+1]) {
      if(f<0||f>7) continue;
      const p=board[behind*16+f];
      if(p?.type==="p"&&p.color===(side===0?"w":"b")){middle+=sign*7;ending+=sign*9;break;}
    }
  }
  for(let side=0;side<2;side++) {
    const sign=side===0?1:-1;
    if(bishops[side]>=2){middle+=sign*28;ending+=sign*42;}
    for(let f=0;f<8;f++) if(files[side][f]>1) {
      middle-=sign*(files[side][f]-1)*14;ending-=sign*(files[side][f]-1)*19;
    }
    const k=kings[side], row=k>>4,x=k&7;
    const shield=row+(side===0?-1:1);
    if(shield>=0&&shield<8) for(let f=Math.max(0,x-1);f<=Math.min(7,x+1);f++){
      const p=board[shield*16+f];
      if(p?.type==="p"&&p.color===(side===0?"w":"b"))middle+=sign*11;
      if(!files[side][f])middle-=sign*13;
    }
  }
  for(const [side,x] of rooks)if(!files[side][x]){
    const bonus=files[side^1][x]?14:25,sign=side===0?1:-1;
    middle+=sign*bonus;ending+=sign*bonus;
  }
  if(phase<=4&&Math.abs(material[0]-material[1])>=450) {
    const winner=material[0]>material[1]?0:1, loser=winner^1;
    const a=kings[winner],b=kings[loser];
    const distance=Math.max(Math.abs((a>>4)-(b>>4)),Math.abs((a&7)-(b&7)));
    const edge=Math.abs(3.5-(b>>4))+Math.abs(3.5-(b&7));
    ending+=(winner===0?1:-1)*(edge*13+(7-distance)*9);
  }
  phase=Math.min(24,phase);
  if(phase>=8) {
    middle+=kingPressure(board,kings[1],"w")-kingPressure(board,kings[0],"b");
  }
  const white=(middle*phase+ending*(24-phase))/24;
  return Math.round((c.turn()==="w"?white:-white)+8);
}

function advancedBossSearch(fen,level,onProgress,history) {
  const c=new Chess(fen), cfg=BOSS_SEARCH[level];
  if(!fastCompatible(c))return legacyBossSearch(fen,level);
  const started=Date.now(), deadline=started+cfg.ms, stop=Symbol("search-budget");
  let nodes=0, bestScore=-Infinity;
  const repetitions=new Map(history||[]);
  if(!repetitions.has(c._hash)) repetitions.set(c._hash,1);
  const roots=c._moves();
  if(!roots.length)return null;
  const tt=new Map(), killers=[], historyOrder=new Map();
  function checkBudget(){
    if(++nodes>cfg.nodes||((nodes&63)===0&&Date.now()>=deadline))throw stop;
  }
  function make(m){
    c._makeMove(m);
    repetitions.set(c._hash,(repetitions.get(c._hash)||0)+1);
  }
  function undo(){
    const h=c._hash, n=repetitions.get(h)||1;
    if(n===1)repetitions.delete(h);else repetitions.set(h,n-1);
    c._undoMove();
  }
  function draw(){
    return c._halfMoves>=100||(repetitions.get(c._hash)||0)>=3||c.isInsufficientMaterial();
  }
  function ranked(moves,priority,ply){
    const k=killers[ply]||[];
    return moves.map(m=>{
      const key=fastKey(m);
      let value=key===priority?10000000:0;
      if(m.captured)value+=100000+16*ADV_VALUE[m.captured]-ADV_VALUE[m.piece];
      if(m.promotion)value+=90000+ADV_VALUE[m.promotion];
      if(!m.captured&&!m.promotion) {
        if(key===k[0])value+=80000;
        else if(key===k[1])value+=70000;
        value+=historyOrder.get(m.color+key)||0;
        const central=s=>7-Math.abs(3.5-(s&7))-Math.abs(3.5-(s>>4));
        value+=(central(m.to)-central(m.from))*5;
      }
      return {m,value};
    }).sort((a,b)=>b.value-a.value).map(x=>x.m);
  }
  function quiescence(alpha,beta,ply,left){
    checkBudget();
    const check=c.isCheck(), legal=c._moves();
    if(!legal.length)return check?-MATE+ply:0;
    if(draw())return 0;
    // Never treat standing still while in check as a legal option; a
    // bounded extra check extension keeps tactical search from exploding.
    if(left<=-3)return advancedEvaluate(c);
    if(!check){
      const stand=advancedEvaluate(c);
      if(stand>=beta)return stand;
      alpha=Math.max(alpha,stand);
      if(left<=0)return alpha;
    }
    const list=check?legal:legal.filter(m=>m.captured||m.promotion);
    for(const m of ranked(list,"",ply)){
      make(m);
      let score;
      try{score=-quiescence(-beta,-alpha,ply+1,left-1);}
      finally{undo();}
      if(score>=beta)return score;
      if(score>alpha)alpha=score;
    }
    return alpha;
  }
  function search(depth,alpha,beta,ply){
    if(depth<=0)return quiescence(alpha,beta,ply,cfg.qDepth);
    checkBudget();
    const check=c.isCheck(), legal=c._moves();
    if(!legal.length)return check?-MATE+ply:0;
    if(draw())return 0;
    const hash=c._hash, originalAlpha=alpha;
    // Mate distances are normalized before caching. A position near a draw
    // or already repeated is searched directly instead of reusing a score.
    const cacheable=c._halfMoves<90&&(repetitions.get(hash)||0)===1;
    const entry=cacheable?tt.get(hash):null;
    if(entry&&entry.half===c._halfMoves&&entry.depth>=depth){
      const value=entry.score>MATE-100?entry.score-ply:entry.score<-MATE+100?entry.score+ply:entry.score;
      if(entry.bound==="exact"||(entry.bound==="lower"&&value>=beta)||(entry.bound==="upper"&&value<=alpha))return value;
    }
    const list=ranked(legal,entry?.key||"",ply);
    let best=-Infinity, bestKey="";
    for(let i=0;i<list.length;i++){
      const m=list[i], key=fastKey(m);
      make(m);
      let score;
      try{
        // Principal variation search: first move gets a full window;
        // other moves are re-searched only if they can improve the result.
        if(i===0)score=-search(depth-1,-beta,-alpha,ply+1);
        else{
          // Carefully reduce late quiet branches only at the highest levels.
          // Every possible improvement is verified at full depth.
          const reduce=level>=4&&depth>=3&&i>=6&&!check&&!c.isCheck()&&
            !m.captured&&!m.promotion&&!(killers[ply]||[]).includes(key);
          score=-search(depth-(reduce?2:1),-alpha-1,-alpha,ply+1);
          if(reduce&&score>alpha)score=-search(depth-1,-alpha-1,-alpha,ply+1);
          if(score>alpha&&score<beta)score=-search(depth-1,-beta,-alpha,ply+1);
        }
      }finally{undo();}
      if(score>best){best=score;bestKey=key;}
      if(score>alpha)alpha=score;
      if(alpha>=beta){
        if(!m.captured&&!m.promotion){
          const old=killers[ply]||[];
          if(old[0]!==key)killers[ply]=[key,old[0]];
          const hk=m.color+key;
          historyOrder.set(hk,Math.min(50000,(historyOrder.get(hk)||0)+depth*depth*12));
        }
        break;
      }
    }
    if(cacheable){
      if(tt.size>=30000)tt.clear();
      const existing=tt.get(hash);
      if(!existing||existing.depth<=depth){
        const score=best>MATE-100?best+ply:best<-MATE+100?best-ply:best;
        const bound=best<=originalAlpha?"upper":best>=beta?"lower":"exact";
        tt.set(hash,{depth,score,bound,key:bestKey,half:c._halfMoves});
      }
    }
    return best;
  }
  // Return a legal move even on a very slow host. Publish each fully
  // completed iteration so the parent can retain it if the worker runs out.
  let best=ranked(roots,"",0)[0];
  for(let depth=1;depth<=cfg.depth;depth++){
    if(Date.now()>=deadline)break;
    let candidate=best, alpha=-Infinity;
    try{
      const rootList=ranked(roots,fastKey(best),0);
      for(let i=0;i<rootList.length;i++){
        checkBudget();
        const m=rootList[i];
        make(m);
        let score;
        try{
          if(i===0)score=-search(depth-1,-Infinity,Infinity,1);
          else{
            score=-search(depth-1,-alpha-1,-alpha,1);
            if(score>alpha)score=-search(depth-1,-Infinity,-alpha,1);
          }
        }finally{undo();}
        if(score>alpha){
          alpha=score;candidate=m;

        }
      }
      best=candidate; bestScore=alpha;
      if(onProgress)onProgress(fastCompact(best),{depth,nodes,score:bestScore,ms:Date.now()-started});
      if(bestScore>MATE-100)break;
    }catch(error){if(error!==stop)throw error;break;}
  }
  return fastCompact(best);
}

function bossSearch(fen,level,onProgress,history) {
  return level>=2 ? advancedBossSearch(fen,level,onProgress,history) : legacyBossSearch(fen,level);
}
const configuredWorkers=Number(process.env.BOSS_MAX_WORKERS||2);
const maxBossWorkers=Number.isInteger(configuredWorkers)
  ? Math.min(4,Math.max(1,configuredWorkers)) : 2;
let activeBossWorkers=0;
const bossQueue=[];
function pumpBossQueue(){
  while(activeBossWorkers<maxBossWorkers && bossQueue.length){
    activeBossWorkers++;
    const job=bossQueue.shift();
    job().finally(()=>{activeBossWorkers--;pumpBossQueue();});
  }
}
function chooseBossMove(chess, level) {
  // Snapshot once. Validate every worker result with the public chess.js API.
  const legal=ordered(chess).map(compactMove);
  if(!legal.length)return Promise.resolve(null);
  const fen=chess.fen();
  const history=level>=2&&chess._positionCount instanceof Map?[...chess._positionCount]:undefined;
  const valid=move=>move&&legal.some(m=>m.from===move.from&&m.to===move.to&&m.promotion===move.promotion);
  return new Promise(resolve=>{
    bossQueue.push(async()=>{
      let worker, done=false, timer, latest=legal[0];
      await new Promise(release=>{
        const finish=move=>{
          if(done)return;
          done=true;clearTimeout(timer);
          resolve(valid(move)?move:latest);
          if(worker)worker.terminate().catch(()=>{}).finally(release);
          else release();
        };
        try{
          worker=new Worker(__filename,{
            workerData:{fen,level,history},
            resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:16,stackSizeMb:4}
          });
          worker.on("message",message=>{
            if(message?.partial===true){if(valid(message.move))latest=message.move;}
            else finish(message?.move);
          });
          worker.once("error",()=>finish(null));
          worker.once("exit",()=>finish(null));
          timer=setTimeout(()=>finish(null),level>=2?BOSS_SEARCH[level].ms+1200:1500);
        }catch{finish(null);}
      });
    });
    pumpBossQueue();
  });
}

if (!isMainThread) {
  const move=bossSearch(workerData.fen,workerData.level,
    move=>parentPort.postMessage({partial:true,move}),workerData.history);
  parentPort.postMessage({move});
} else if (require.main === module) {
  main().catch(error=>{ console.error("Server startup failed:",error.message); process.exit(1); });
}
module.exports = { LEVELS, BOARDS, inputMove, replay, boardResult, timeoutResult, claimable, bossSearch, chooseBossMove };

async function main() {
  const express = require("express");
  const {Pool} = require("pg");
  const app = express();
  const PORT = process.env.PORT || 3000;
  const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const GAME_URL = process.env.WEB_APP_URL;
  const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID;
  const COMMUNITY_CHAT_ID = process.env.COMMUNITY_CHAT_ID;
  if (!ADMIN_TELEGRAM_ID) throw new Error("Missing ADMIN_TELEGRAM_ID");
  if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
  if (!BOT_TOKEN) console.warn("TELEGRAM_BOT_TOKEN is not configured");

  const pool = new Pool({
    connectionString:process.env.DATABASE_URL,
    ssl:process.env.DATABASE_URL.includes("localhost") ? false : {rejectUnauthorized:false}
  });
  app.disable("x-powered-by");
  const allowedOrigins = new Set(["https://chessking-v8.onrender.com"]);
  if (GAME_URL) { try { allowedOrigins.add(new URL(GAME_URL).origin); } catch {} }
  app.use((req,res,next)=>{
    const origin=req.get("Origin");
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin",origin);
      res.setHeader("Vary","Origin");
      res.setHeader("Access-Control-Allow-Headers","Content-Type, X-Telegram-Init-Data");
      res.setHeader("Access-Control-Allow-Methods","GET, POST, OPTIONS");
    }
    if (req.method==="OPTIONS") return res.sendStatus(!origin || allowedOrigins.has(origin) ? 204 : 403);
    if (req.path.startsWith("/api/")) res.setHeader("Cache-Control","no-store");
    next();
  });
  app.use(express.json({limit:"100kb"}));

  const route = handler => (req,res,next) => Promise.resolve(handler(req,res,next)).catch(next);
  async function tx(fn) {
    const db=await pool.connect();
    try {
      await db.query("BEGIN");
      const value=await fn(db);
      await db.query("COMMIT");
      return value;
    } catch(error) {
      await db.query("ROLLBACK").catch(()=>{});
      throw error;
    } finally { db.release(); }
  }
  async function initDatabase() {
    await tx(async db=>{
      await db.query(`
        CREATE TABLE IF NOT EXISTS players (
          telegram_id TEXT PRIMARY KEY,
          first_name TEXT NOT NULL DEFAULT '',
          token BIGINT NOT NULL DEFAULT 0,
          unlocked INTEGER NOT NULL DEFAULT 1,
          legacy_imported BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE players ADD COLUMN IF NOT EXISTS selected_board TEXT NOT NULL DEFAULT 'classic';
        ALTER TABLE players ADD COLUMN IF NOT EXISTS acquisition_source TEXT NOT NULL DEFAULT 'unknown';
        DO $migration$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema=current_schema() AND table_name='players'
              AND column_name='token' AND data_type<>'bigint'
          ) THEN
            ALTER TABLE players ALTER COLUMN token TYPE BIGINT;
          END IF;
        END;
        $migration$;
        CREATE TABLE IF NOT EXISTS game_sessions (
          id UUID PRIMARY KEY,
          telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
          level INTEGER NOT NULL,
          completed BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE game_sessions
          ADD COLUMN IF NOT EXISTS protocol_version INTEGER NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS moves JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS deadline TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS result TEXT NOT NULL DEFAULT 'playing',
          ADD COLUMN IF NOT EXISTS reason TEXT,
          ADD COLUMN IF NOT EXISTS reward_paid BIGINT NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS game_sessions_player_idx
          ON game_sessions (telegram_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS game_sessions_created_at_idx
          ON game_sessions(created_at);
        -- Daily unique players: no client-supplied ID or duplicate visits.
        CREATE TABLE IF NOT EXISTS player_daily_activity (
          telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
          activity_day DATE NOT NULL,
          played BOOLEAN NOT NULL DEFAULT FALSE,
          PRIMARY KEY(telegram_id,activity_day)
        );
        ALTER TABLE player_daily_activity ADD COLUMN IF NOT EXISTS campaign_source TEXT NOT NULL DEFAULT 'unknown';
        CREATE INDEX IF NOT EXISTS player_daily_activity_day_idx
          ON player_daily_activity(activity_day);
        CREATE UNIQUE INDEX IF NOT EXISTS game_sessions_one_active_v2
          ON game_sessions(telegram_id)
          WHERE protocol_version = 2 AND completed = FALSE;
        CREATE TABLE IF NOT EXISTS player_boards (
          telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
          board_code TEXT NOT NULL,
          price_paid BIGINT NOT NULL CHECK(price_paid >= 0),
          acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY(telegram_id,board_code)
        );
        CREATE TABLE IF NOT EXISTS arena_progress (
          telegram_id TEXT PRIMARY KEY REFERENCES players(telegram_id),
          bronze_wins INTEGER NOT NULL DEFAULT 0 CHECK(bronze_wins >= 0),
          silver_wins INTEGER NOT NULL DEFAULT 0 CHECK(silver_wins >= 0)
        );
        CREATE TABLE IF NOT EXISTS collectibles (
          id UUID PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES players(telegram_id),
          piece TEXT NOT NULL CHECK(piece IN ('p','n','b','r','q','k')),
          source TEXT NOT NULL DEFAULT 'p2e',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS collectibles_owner_idx ON collectibles(owner_id,created_at DESC);
        CREATE TABLE IF NOT EXISTS collectible_listings (
          id UUID PRIMARY KEY,
          asset_id UUID NOT NULL REFERENCES collectibles(id),
          seller_id TEXT NOT NULL REFERENCES players(telegram_id),
          buyer_id TEXT REFERENCES players(telegram_id),
          price BIGINT NOT NULL CHECK(price > 0 AND price <= 1000000000000),
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','sold','cancelled')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          finished_at TIMESTAMPTZ,
          CHECK ((status = 'sold' AND buyer_id IS NOT NULL AND buyer_id <> seller_id) OR
                 (status <> 'sold' AND buyer_id IS NULL))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS collectible_one_open_listing ON collectible_listings(asset_id) WHERE status='open';
        CREATE INDEX IF NOT EXISTS collectible_market_idx ON collectible_listings(status,created_at DESC);
        CREATE INDEX IF NOT EXISTS collectible_seller_idx ON collectible_listings(seller_id,status);
        CREATE INDEX IF NOT EXISTS collectible_buyer_idx ON collectible_listings(buyer_id,status);
      `);
      // Retain the legacy gift records and finish already-placed orders.
      // No table is dropped, no previous balance is reset.
      await db.query(`
        CREATE TABLE IF NOT EXISTS reward_catalog (
          id SERIAL PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '', cost INTEGER NOT NULL CHECK(cost>0),
          active BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS redemption_orders (
          id BIGSERIAL PRIMARY KEY,
          telegram_id TEXT NOT NULL REFERENCES players(telegram_id),
          reward_id INTEGER NOT NULL REFERENCES reward_catalog(id),
          reward_name TEXT NOT NULL, cost INTEGER NOT NULL CHECK(cost>0),
          status TEXT NOT NULL DEFAULT 'pending',
          player_note TEXT NOT NULL DEFAULT '', admin_note TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ
        );
        ALTER TABLE redemption_orders ADD COLUMN IF NOT EXISTS recipient_name TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS recipient_phone TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS recipient_address TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS shipping_carrier TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS tracking_number TEXT NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
        CREATE INDEX IF NOT EXISTS redemption_orders_player_idx ON redemption_orders(telegram_id,created_at DESC);
        CREATE INDEX IF NOT EXISTS redemption_orders_status_idx ON redemption_orders(status,created_at DESC);
        UPDATE reward_catalog SET active=FALSE, updated_at=NOW() WHERE active=TRUE;
      `);
    });
  }

  function requireTelegram(req,res,next) {
    try {
      if (!BOT_TOKEN) throw Error("Bot unavailable");
      const p=new URLSearchParams(req.get("X-Telegram-Init-Data") || "");
      const hash=p.get("hash"), authDate=Number(p.get("auth_date"));
      const now=Math.floor(Date.now()/1000);
      if (!hash || !/^[0-9a-f]{64}$/i.test(hash) || !Number.isSafeInteger(authDate) ||
          now-authDate>86400 || authDate>now+60) throw Error("Invalid credentials");
      if (new Set([...p.keys()]).size!==[...p.keys()].length) throw Error("Duplicate fields");
      const check=[...p.entries()].filter(([k])=>k!=="hash").map(([k,v])=>k+"="+v).sort().join("\n");
      const secret=crypto.createHmac("sha256","WebAppData").update(BOT_TOKEN).digest();
      const actual=crypto.createHmac("sha256",secret).update(check).digest();
      if (!crypto.timingSafeEqual(actual,Buffer.from(hash,"hex"))) throw Error("Invalid signature");
      const user=JSON.parse(p.get("user") || "null");
      if (!user || !Number.isSafeInteger(user.id) || user.id<=0) throw Error("Invalid user");
      req.telegramUser=user;
      // Can also support the signed start_param for a configured direct Mini App.
      req.telegramCampaign=campaignCode(p.get("start_param"));
      next();
    } catch { res.status(401).json({error:"Telegram authentication failed. Reopen ChessKing from Telegram."}); }
  }
  function requireAdmin(req,res,next) {
    if (String(req.telegramUser.id)!==String(ADMIN_TELEGRAM_ID)) return res.status(403).json({error:"Admin access denied"});
    next();
  }
  const uid=req=>String(req.telegramUser.id);
  async function getPlayer(db,user,source=UNKNOWN_SOURCE) {
    const result=await db.query(`
      INSERT INTO players(telegram_id,first_name,acquisition_source)
      VALUES($1,$2,$3)
      ON CONFLICT(telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name,updated_at=NOW()
      RETURNING telegram_id,first_name,token,unlocked,legacy_imported,selected_board
    `,[String(user.id),String(user.first_name || "ChessKing Player").slice(0,100),
      CAMPAIGNS.has(source)?source:UNKNOWN_SOURCE]);
    return result.rows[0];
  }

  // Count authenticated visits/start requests and accepted legal moves once per
  // Telegram account per Vietnam calendar day. No IP, device or wallet data.
  async function recordDailyActivity(db,telegramId,played=false,source=UNKNOWN_SOURCE) {
    // Keep the first identified campaign each day. Unknown can be upgraded,
    // but ordinary game requests never erase an attributed visit.
    await db.query(`
      INSERT INTO player_daily_activity(telegram_id,activity_day,played,campaign_source)
      VALUES($1,(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,$2,$3)
      ON CONFLICT(telegram_id,activity_day) DO UPDATE SET
        played=player_daily_activity.played OR EXCLUDED.played,
        campaign_source=CASE WHEN player_daily_activity.campaign_source='unknown'
          THEN EXCLUDED.campaign_source ELSE player_daily_activity.campaign_source END
      WHERE (EXCLUDED.played AND NOT player_daily_activity.played)
         OR (player_daily_activity.campaign_source='unknown' AND EXCLUDED.campaign_source<>'unknown')
    `,[telegramId,played,CAMPAIGNS.has(source)?source:UNKNOWN_SOURCE]);
  }

  async function shopState(db,player) {
    const data=await db.query("SELECT board_code,acquired_at FROM player_boards WHERE telegram_id=$1",[player.telegram_id]);
    const owned=new Map(data.rows.map(row=>[row.board_code,row.acquired_at]));
    const selected="classic";
    return {
      token:String(player.token), selectedBoard:selected,
      boards:BOARDS.map(b=>({...b,owned:b.code==="classic" || owned.has(b.code),
        equipped:selected===b.code,acquiredAt:owned.get(b.code) || null})),
      playToEarnEnabled:false
    };
  }
  app.get("/api/profile",requireTelegram,route(async(req,res)=>{
    let source=req.telegramCampaign;
    if(source===UNKNOWN_SOURCE) source=verifyCampaignLaunchCode(
      BOT_TOKEN,req.telegramUser.id,req.query.ck_ref);
    const player=await tx(async db=>{
      const p=await getPlayer(db,req.telegramUser,source);
      await recordDailyActivity(db,p.telegram_id,false,source);
      return p;
    });
    res.json({apiVersion:API_VERSION,token:String(player.token),unlocked:player.unlocked,firstName:player.first_name,
      legacyImported:player.legacy_imported,selectedBoard:"classic",levels:LEVELS,playToEarnEnabled:false});
  }));
  // Preserve the old one-time legacy import, capped at 5 points. Client
  // localStorage is never the authoritative source of the KING balance.
  app.post("/api/profile/import-legacy",requireTelegram,route(async(req,res)=>{
    const data=await tx(async db=>{
      const player=await getPlayer(db,req.telegramUser);
      if (player.legacy_imported) return {success:true,imported:false,token:String(player.token)};
      const old=Number(req.body?.legacyToken);
      const amount=Number.isFinite(old)?Math.max(0,Math.min(5,Math.floor(old))):0;
      const updated=await db.query(
        "UPDATE players SET token=token+$2::bigint,legacy_imported=TRUE,updated_at=NOW() WHERE telegram_id=$1 RETURNING token",
        [player.telegram_id,amount]
      );
      return {success:true,imported:true,token:String(updated.rows[0].token)};
    });
    res.json(data);
  }));
  app.get("/api/boards",requireTelegram,route(async(req,res)=>{
    const player=await getPlayer(pool,req.telegramUser);
    res.json({success:true,...await shopState(pool,player)});
  }));
  // Retain the old records, but do not sell or equip colored boards anymore.
  app.post(["/api/boards/buy","/api/boards/equip"],requireTelegram,(req,res)=>
    res.status(410).json({error:"Board sales are closed. Reopen ChessKing for NFT Shop."}));
  // NFT Shop means server-owned, unique in-game collectibles only.
  // No wallet, blockchain, withdrawal, or player mint endpoint exists.
  const marketPieces = ["p","n","b","r","q","k"];
  const maxPrice = 1000000000000n;
  function uuidValue(value,label) {
    if (typeof value!=="string" || !UUID.test(value)) fail(400,"Invalid "+label);
    return value;
  }
  function kingPrice(value) {
    if (typeof value!=="string" || !/^[1-9][0-9]{0,12}$/.test(value) || BigInt(value)>maxPrice)
      fail(400,"Price must be 1 to 1,000,000,000,000 KING");
    return value;
  }
  async function lockPlayers(db,ids) {
    // Always lock all affected accounts in the same order before assets/listings.
    const ordered=[...new Set(ids)].sort();
    const result=await db.query("SELECT * FROM players WHERE telegram_id=ANY($1::text[]) ORDER BY telegram_id FOR UPDATE",[ordered]);
    if (result.rowCount!==ordered.length) fail(404,"Player not found");
    return new Map(result.rows.map(p=>[p.telegram_id,p]));
  }
  async function arenaState(db,player) {
    const progress=await db.query(`
      SELECT
        EXISTS(SELECT 1 FROM game_sessions WHERE telegram_id=$1 AND protocol_version=2 AND completed=TRUE AND level=5 AND result='win') AS boss_passed,
        COALESCE((SELECT MAX(CASE board_code WHEN 'bronze' THEN 1 WHEN 'silver' THEN 2 WHEN 'gold' THEN 3 WHEN 'diamond' THEN 3 ELSE 0 END)
          FROM player_boards WHERE telegram_id=$1),0)::int AS legacy_tier,
        COALESCE((SELECT bronze_wins FROM arena_progress WHERE telegram_id=$1),0)::int AS bronze_wins,
        COALESCE((SELECT silver_wins FROM arena_progress WHERE telegram_id=$1),0)::int AS silver_wins
    `,[player.telegram_id]);
    const p=progress.rows[0], balance=BigInt(player.token);
    return {
      enabled:false,bossPassed:p.boss_passed,legacyTier:p.legacy_tier,
      bronzeWins:p.bronze_wins,silverWins:p.silver_wins,
      tiers:[
        {code:"bronze",threshold:"5000000",eligible:balance>=5000000n||p.boss_passed||p.legacy_tier>=1||p.bronze_wins>0||p.silver_wins>0},
        {code:"silver",threshold:"20000000",eligible:balance>=20000000n||p.legacy_tier>=2||p.bronze_wins>=10||p.silver_wins>0},
        {code:"gold",threshold:"50000000",eligible:balance>=50000000n||p.legacy_tier>=3||p.silver_wins>=20}
      ]
    };
  }
  app.get("/api/market",requireTelegram,route(async(req,res)=>{
    const player=await getPlayer(pool,req.telegramUser);
    const piece=req.query.piece===undefined||req.query.piece==="all"?null:req.query.piece;
    if(piece!==null&&!marketPieces.includes(piece)) fail(400,"Invalid collectible type");
    const after=Number(req.query.page||0);
    if(!Number.isSafeInteger(after)||after<0||after>10000) fail(400,"Invalid market page");
    const data=await tx(async db=>{
      // A read-only response snapshot is consistent with concurrent trade settlements.
      await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const p=(await db.query("SELECT * FROM players WHERE telegram_id=$1",[player.telegram_id])).rows[0];
      const listings=await db.query(`
        SELECT l.id,l.asset_id,l.price::text,l.created_at,a.piece,
          (l.seller_id=$1) AS mine, s.first_name AS seller_name
        FROM collectible_listings l
        JOIN collectibles a ON a.id=l.asset_id AND a.owner_id=l.seller_id
        JOIN players s ON s.telegram_id=l.seller_id
        WHERE l.status='open' AND ($2::text IS NULL OR a.piece=$2)
        ORDER BY l.created_at DESC,l.id DESC LIMIT 25 OFFSET $3
      `,[p.telegram_id,piece,after*24]);
      const assets=await db.query(`
        SELECT a.id,a.piece,a.created_at,a.source,l.id AS listing_id,l.price::text
        FROM collectibles a LEFT JOIN collectible_listings l ON l.asset_id=a.id AND l.status='open'
        WHERE a.owner_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT 500
      `,[p.telegram_id]);
      const history=await db.query(`
        SELECT l.id,l.price::text,a.piece,l.finished_at,
          CASE WHEN l.seller_id=$1 THEN 'sold' ELSE 'bought' END AS direction
        FROM collectible_listings l JOIN collectibles a ON a.id=l.asset_id
        WHERE l.status='sold' AND (l.seller_id=$1 OR l.buyer_id=$1)
        ORDER BY l.finished_at DESC LIMIT 30
      `,[p.telegram_id]);
      const legacy=await db.query("SELECT board_code,price_paid::text,acquired_at FROM player_boards WHERE telegram_id=$1 ORDER BY acquired_at",[p.telegram_id]);
      return {success:true,token:String(p.token),arena:await arenaState(db,p),listings:listings.rows.slice(0,24),page:after,hasMore:listings.rowCount>24,
        assets:assets.rows,history:history.rows,legacyBoards:legacy.rows};
    });
    res.json(data);
  }));
  app.post("/api/market/list",requireTelegram,route(async(req,res)=>{
    const assetId=uuidValue(req.body?.assetId,"asset ID"),price=kingPrice(req.body?.price);
    const player=await getPlayer(pool,req.telegramUser),id=player.telegram_id;
    const result=await tx(async db=>{
      const players=await lockPlayers(db,[id]);
      const asset=(await db.query("SELECT * FROM collectibles WHERE id=$1 FOR UPDATE",[assetId])).rows[0];
      if(!asset||asset.owner_id!==id) fail(403,"You do not own this collectible");
      const existing=(await db.query("SELECT id FROM collectible_listings WHERE asset_id=$1 AND status='open'",[assetId])).rows[0];
      if(existing) fail(409,"This collectible is already listed");
      const openCount=await db.query("SELECT COUNT(*)::int AS total FROM collectible_listings WHERE seller_id=$1 AND status='open'",[id]);
      if(openCount.rows[0].total>=100) fail(409,"Listing limit reached");
      const listingId=crypto.randomUUID();
      await db.query("INSERT INTO collectible_listings(id,asset_id,seller_id,price) VALUES($1,$2,$3,$4)",[listingId,assetId,id,price]);
      return {success:true,listingId,token:String(players.get(id).token),message:"Collectible listed"};
    });
    res.json(result);
  }));
  app.post("/api/market/cancel",requireTelegram,route(async(req,res)=>{
    const listingId=uuidValue(req.body?.listingId,"listing ID");
    const player=await getPlayer(pool,req.telegramUser),id=player.telegram_id;
    const result=await tx(async db=>{
      const p=(await lockPlayers(db,[id])).get(id);
      const first=(await db.query("SELECT asset_id,seller_id FROM collectible_listings WHERE id=$1",[listingId])).rows[0];
      if(!first||first.seller_id!==id) fail(403,"Listing is not yours");
      await db.query("SELECT id FROM collectibles WHERE id=$1 FOR UPDATE",[first.asset_id]);
      const changed=await db.query("UPDATE collectible_listings SET status='cancelled',finished_at=NOW() WHERE id=$1 AND seller_id=$2 AND status='open' RETURNING id",[listingId,id]);
      if(!changed.rowCount) fail(409,"Listing is no longer available");
      return {success:true,token:String(p.token),message:"Listing cancelled"};
    });
    res.json(result);
  }));
  app.post("/api/market/buy",requireTelegram,route(async(req,res)=>{
    const listingId=uuidValue(req.body?.listingId,"listing ID"),expectedPrice=kingPrice(req.body?.expectedPrice);
    const buyer=await getPlayer(pool,req.telegramUser),buyerId=buyer.telegram_id;
    const result=await tx(async db=>{
      const initial=(await db.query("SELECT seller_id,asset_id FROM collectible_listings WHERE id=$1",[listingId])).rows[0];
      if(!initial) fail(404,"Listing unavailable");
      if(initial.seller_id===buyerId) fail(400,"You cannot buy your own collectible");
      const players=await lockPlayers(db,[buyerId,initial.seller_id]);
      const asset=(await db.query("SELECT * FROM collectibles WHERE id=$1 FOR UPDATE",[initial.asset_id])).rows[0];
      const listing=(await db.query("SELECT * FROM collectible_listings WHERE id=$1 FOR UPDATE",[listingId])).rows[0];
      // A duplicate purchase retry returns success, without applying payment a second time.
      if(listing.status==="sold"&&listing.buyer_id===buyerId)
        return {success:true,token:String(players.get(buyerId).token),alreadyPurchased:true,message:"Collectible already purchased"};
      if(listing.status!=="open"||!asset||asset.owner_id!==listing.seller_id) fail(409,"Listing is no longer available");
      if(String(listing.price)!==expectedPrice) fail(409,"Price changed. Refresh the market.");
      const price=BigInt(listing.price);
      if(BigInt(players.get(buyerId).token)<price) fail(409,"Not enough KING");
      if(BigInt(players.get(listing.seller_id).token)+price>9223372036854775807n) fail(409,"Seller balance limit reached");
      const debit=await db.query("UPDATE players SET token=token-$2::bigint,updated_at=NOW() WHERE telegram_id=$1 AND token >= $2::bigint RETURNING token",[buyerId,String(price)]);
      if(!debit.rowCount) fail(409,"Not enough KING");
      const credit=await db.query("UPDATE players SET token=token+$2::bigint,updated_at=NOW() WHERE telegram_id=$1 RETURNING telegram_id",[listing.seller_id,String(price)]);
      const transfer=await db.query("UPDATE collectibles SET owner_id=$2 WHERE id=$1 AND owner_id=$3 RETURNING id",[asset.id,buyerId,listing.seller_id]);
      const settlement=await db.query("UPDATE collectible_listings SET status='sold',buyer_id=$2,finished_at=NOW() WHERE id=$1 AND status='open' RETURNING id",[listingId,buyerId]);
      if(!credit.rowCount||!transfer.rowCount||!settlement.rowCount) throw Error("Trade settlement failed");
      return {success:true,token:String(debit.rows[0].token),message:"Collectible purchased"};
    });
    res.json(result);
  }));

  // All match mutations lock the player first, then the session. The
  // server generates Boss moves and stores every legal move and deadline.
  async function getSession(db,player,sessionId) {
    if (typeof sessionId!=="string" || !UUID.test(sessionId)) fail(400,"Invalid session ID");
    const r=await db.query("SELECT * FROM game_sessions WHERE id=$1 AND telegram_id=$2 AND protocol_version=2 FOR UPDATE",
      [sessionId,player.telegram_id]);
    if (!r.rowCount) fail(404,"Session unavailable. Start a new Phase 1 game.");
    return r.rows[0];
  }
  async function settle(db,player,session,moves,outcome) {
    if (session.completed) return {player,session};
    const reward=outcome.result==="win" ? LEVELS[session.level-1].reward : 0;
    const r=await db.query(`
      UPDATE game_sessions SET completed=TRUE,moves=$2::jsonb,result=$3,reason=$4,
        reward_paid=$5,deadline=NULL,finished_at=NOW() WHERE id=$1 AND completed=FALSE RETURNING *
    `,[session.id,JSON.stringify(moves),outcome.result,outcome.reason,reward]);
    if (!r.rowCount) fail(409,"Match already settled");
    if (reward) {
      const u=await db.query(`
        UPDATE players SET token=token+$2::bigint,unlocked=LEAST(5,GREATEST(unlocked,$3)),updated_at=NOW()
        WHERE telegram_id=$1 RETURNING *
      `,[player.telegram_id,reward,session.level+1]);
      player=u.rows[0];
    }
    return {player,session:r.rows[0]};
  }
  function matchState(player,session) {
    const {chess,repetitions}=replay(session.moves);
    return {
      success:true,apiVersion:API_VERSION,sessionId:session.id,level:session.level,
      fen:chess.fen(),moves:session.moves,ply:session.moves.length,
      turn:chess.turn(),isCheck:chess.isCheck(),completed:session.completed,
      result:session.result,reason:session.reason,reward:Number(session.reward_paid),
      token:String(player.token),unlocked:player.unlocked,selectedBoard:"classic",
      deadline:session.deadline ? new Date(session.deadline).getTime() : null,
      serverTime:Date.now(),
      canClaimDraw:!session.completed && chess.turn()==="w" && claimable(chess,repetitions)
    };
  }
  async function expire(db,player,session,receivedAt) {
    if (!session.completed && session.deadline && receivedAt>=new Date(session.deadline).getTime()) {
      const {chess}=replay(session.moves);
      return settle(db,player,session,session.moves,timeoutResult(chess));
    }
    return {player,session};
  }
  app.post("/api/game/start",requireTelegram,route(async(req,res)=>{
    if (req.body?.apiVersion!==API_VERSION) fail(426,"ChessKing update required. Reopen Phase 1.");
    const level=req.body.level;
    if (!Number.isInteger(level) || level<1 || level>5) fail(400,"Invalid level");
    const result=await tx(async db=>{
      let player=await getPlayer(db,req.telegramUser);
      if (level>player.unlocked) fail(403,"Level locked");
      await recordDailyActivity(db,player.telegram_id);
      const active=await db.query(`
        SELECT * FROM game_sessions WHERE telegram_id=$1 AND protocol_version=2 AND completed=FALSE FOR UPDATE
      `,[player.telegram_id]);
      if (active.rowCount) {
        let session=active.rows[0];
        ({player,session}=await expire(db,player,session,Date.now()));
        if (!session.completed) {
          if (req.body.abandonPrevious!==true) return matchState(player,session);
          ({player,session}=await settle(db,player,session,session.moves,{result:"abandoned",reason:"abandoned"}));
        }
      }
      const id=crypto.randomUUID();
      const created=await db.query(`
        INSERT INTO game_sessions(id,telegram_id,level,protocol_version,deadline)
        VALUES($1,$2,$3,2,clock_timestamp()+($4::int*interval '1 second')) RETURNING *
      `,[id,player.telegram_id,level,LEVELS[level-1].time]);
      return matchState(player,created.rows[0]);
    });
    res.json(result);
  }));
  app.post("/api/game/state",requireTelegram,route(async(req,res)=>{
    const data=await tx(async db=>{
      let player=await getPlayer(db,req.telegramUser),session=await getSession(db,player,req.body?.sessionId);
      ({player,session}=await expire(db,player,session,Date.now()));
      return matchState(player,session);
    });
    res.json(data);
  }));
  app.post("/api/game/move",requireTelegram,route(async(req,res)=>{
    const receivedAt=Date.now();
    const move=inputMove(req.body?.move);
    const expectedPly=req.body?.expectedPly;
    if (!Number.isSafeInteger(expectedPly) || expectedPly<0) fail(400,"Invalid move sequence");
    const data=await tx(async db=>{
      let player=await getPlayer(db,req.telegramUser);
      let session=await getSession(db,player,req.body?.sessionId);
      if (session.completed) return matchState(player,session);
      ({player,session}=await expire(db,player,session,receivedAt));
      if (session.completed || expectedPly!==session.moves.length) return matchState(player,session);
      const moves=[...session.moves];
      const record=replay(moves), chess=record.chess;
      if (chess.turn()!=="w") fail(409,"Not player turn");
      moves.push(playMove(chess,move));
      // Mark an actual player move only after server validation; transaction
      // rollback also rolls back analytics if the match update fails.
      await recordDailyActivity(db,player.telegram_id,true);
      let repetitions=record.note();
      let outcome=boardResult(chess,repetitions);
      // Boss can claim a threefold/50-move draw when it is its turn.
      if (!outcome && claimable(chess,repetitions)) outcome={result:"draw",reason:repetitions>=3?"threefold_repetition":"50_move_rule"};
      if (!outcome) {
        const bossMove=await chooseBossMove(chess,session.level);
        if (!bossMove) throw Error("Boss has no legal move");
        moves.push(playMove(chess,bossMove));
        repetitions=record.note();
        outcome=boardResult(chess,repetitions);
      }
      if (outcome) {
        ({player,session}=await settle(db,player,session,moves,outcome));
      } else {
        const r=await db.query(`
          UPDATE game_sessions SET moves=$2::jsonb,deadline=clock_timestamp()+($3::int*interval '1 second')
          WHERE id=$1 RETURNING *
        `,[session.id,JSON.stringify(moves),LEVELS[session.level-1].time]);
        session=r.rows[0];
      }
      return matchState(player,session);
    });
    res.json(data);
  }));
  app.post("/api/game/draw",requireTelegram,route(async(req,res)=>{
    const receivedAt=Date.now();
    const data=await tx(async db=>{
      let player=await getPlayer(db,req.telegramUser),session=await getSession(db,player,req.body?.sessionId);
      ({player,session}=await expire(db,player,session,receivedAt));
      if (session.completed) return matchState(player,session);
      const record=replay(session.moves);
      if (record.chess.turn()!=="w") fail(409,"Not player turn");
      let repetitions=record.repetitions;
      // Optional intended legal move for a claim before playing it.
      if (req.body?.move) {
        playMove(record.chess,req.body.move);
        repetitions=record.note();
      }
      if (!claimable(record.chess,repetitions)) fail(409,"No valid draw claim");
      ({player,session}=await settle(db,player,session,session.moves,
        {result:"draw",reason:repetitions>=3?"threefold_repetition":"50_move_rule"}));
      return matchState(player,session);
    });
    res.json(data);
  }));
  app.post("/api/game/finish",requireTelegram,route(async(req,res)=>{
    // No submitted move history can award points. Reward is already paid
    // atomically on a server-observed checkmate; repeated calls are safe.
    const data=await tx(async db=>{
      let player=await getPlayer(db,req.telegramUser),session=await getSession(db,player,req.body?.sessionId);
      ({player,session}=await expire(db,player,session,Date.now()));
      return matchState(player,session);
    });
    res.json(data);
  }));

  // ADMIN: keep the existing statistics and player list.
  app.get("/api/admin/check",requireTelegram,requireAdmin,(req,res)=>res.json({success:true,isAdmin:true,message:"ChessKing Admin access granted"}));
  app.get("/api/admin/stats",requireTelegram,requireAdmin,route(async(req,res)=>{
    const r=await pool.query(`
      WITH day AS (
        SELECT (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today
      ), bounds AS (
        SELECT today,
          today::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AS start_today,
          (today+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AS end_today
        FROM day
      ), sessions_today AS (
        SELECT COUNT(DISTINCT telegram_id)::int AS started_players_today,
          COUNT(*)::int AS games_today
        FROM game_sessions CROSS JOIN bounds
        WHERE created_at>=start_today AND created_at<end_today
      ), activity_today AS (
        SELECT COUNT(*)::int AS visitors_today,
          (COUNT(*) FILTER (WHERE played))::int AS played_players_today
        FROM player_daily_activity CROSS JOIN bounds
        WHERE activity_day=today
      ), source_daily AS (
        SELECT campaign_source AS source, COUNT(*)::int AS visitors_today,
          (COUNT(*) FILTER (WHERE played))::int AS played_today
        FROM player_daily_activity CROSS JOIN bounds
        WHERE activity_day=today GROUP BY campaign_source
      ), source_acquisition AS (
        SELECT acquisition_source AS source,
          COUNT(*)::int AS total_registered,
          (COUNT(*) FILTER (WHERE created_at>=start_today AND created_at<end_today))::int AS new_today
        FROM players CROSS JOIN bounds GROUP BY acquisition_source
      ), source_rows AS (
        SELECT COALESCE(d.source,a.source) AS source,
          COALESCE(d.visitors_today,0) AS visitors_today,
          COALESCE(d.played_today,0) AS played_today,
          COALESCE(a.new_today,0) AS new_today,
          COALESCE(a.total_registered,0) AS total_registered
        FROM source_daily d FULL OUTER JOIN source_acquisition a ON d.source=a.source
      )
      SELECT (SELECT COUNT(*)::int FROM players) AS total_players,
        (SELECT COUNT(*)::int FROM players,bounds
          WHERE players.created_at>=bounds.start_today AND players.created_at<bounds.end_today) AS new_players_today,
        sessions_today.started_players_today AS active_players_today,
        sessions_today.started_players_today, sessions_today.games_today,
        activity_today.visitors_today, activity_today.played_players_today,
        (SELECT COUNT(*)::int FROM game_sessions) AS total_games,
        COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM source_rows s),'[]'::jsonb) AS source_counts
      FROM sessions_today CROSS JOIN activity_today
    `);
    const {source_counts,...stats}=r.rows[0];
    const countsBySource=new Map(source_counts.map(row=>[row.source,row]));
    const sources=[...CAMPAIGNS,[UNKNOWN_SOURCE,"Direct / unknown"]].map(([source,label])=>{
      const c=countsBySource.get(source)||{};
      return {source,label,link:source===UNKNOWN_SOURCE?null:
        "https://t.me/Chesskinggamebot?start=src_"+source,
        visitors_today:c.visitors_today??0,played_today:c.played_today??0,
        new_today:c.new_today??0,total_registered:c.total_registered??0};
    });
    res.json({success:true,...stats,sources});
  }));
  app.get("/api/admin/players",requireTelegram,requireAdmin,route(async(req,res)=>{
    const r=await pool.query("SELECT telegram_id,first_name,token,unlocked,created_at,selected_board FROM players ORDER BY created_at DESC LIMIT 100");
    res.json({success:true,total:r.rowCount,players:r.rows});
  }));

  // Physical gifts: no new orders, no new catalog items. Preserve the old
  // order history and admin tools for fulfilling or refunding existing orders.
  app.get("/api/rewards",requireTelegram,(req,res)=>res.json({success:true,rewards:[],closed:true}));
  app.post("/api/redemptions",requireTelegram,(req,res)=>res.status(410).json({error:"Physical gift redemption has closed."}));
  app.get("/api/admin/rewards",requireTelegram,requireAdmin,route(async(req,res)=>{
    const r=await pool.query("SELECT id,code,name,description,cost,active FROM reward_catalog ORDER BY id");
    res.json({success:true,rewards:r.rows,closed:true});
  }));
  app.post(["/api/admin/rewards","/api/admin/rewards/:id/update"],requireTelegram,requireAdmin,
    (req,res)=>res.status(410).json({error:"The physical gift catalog is closed"}));
  app.get("/api/redemptions/mine",requireTelegram,route(async(req,res)=>{
    const r=await pool.query(`
      SELECT id,reward_name,cost,status,player_note,shipping_carrier,tracking_number,shipped_at,
        delivered_at,admin_note,created_at,processed_at
      FROM redemption_orders WHERE telegram_id=$1 ORDER BY created_at DESC LIMIT 100
    `,[uid(req)]);
    res.json({success:true,orders:r.rows});
  }));
  app.get("/api/admin/redemptions",requireTelegram,requireAdmin,route(async(req,res)=>{
    const status=req.query.status==="all" || !req.query.status ? null : req.query.status;
    if (status!==null && !["pending","approved","rejected","cancelled","shipped","delivered","completed"].includes(status)) fail(400,"Invalid order status");
    const r=await pool.query(`
      SELECT r.*,p.first_name FROM redemption_orders r LEFT JOIN players p ON p.telegram_id=r.telegram_id
      WHERE ($1::text IS NULL OR r.status=$1) ORDER BY r.created_at DESC LIMIT 100
    `,[status]);
    res.json({success:true,orders:r.rows});
  }));
  function orderId(req) {
    const id=Number(req.params.id);
    if (!Number.isSafeInteger(id)||id<1) fail(400,"Invalid order ID");
    return id;
  }
  app.post("/api/admin/redemptions/:id/decision",requireTelegram,requireAdmin,route(async(req,res)=>{
    const id=orderId(req), decision=req.body?.decision, note=String(req.body?.adminNote||"").trim();
    if (!["approved","rejected"].includes(decision)||note.length>500) fail(400,"Invalid order decision");
    const result=await tx(async db=>{
      const r=await db.query(`
        UPDATE redemption_orders SET status=$2,admin_note=$3,processed_at=NOW()
        WHERE id=$1 AND status='pending' RETURNING telegram_id,cost
      `,[id,decision,note]);
      if (!r.rowCount) fail(409,"Order cannot be processed");
      const order=r.rows[0];
      if (decision==="rejected") await db.query("UPDATE players SET token=token+$1,updated_at=NOW() WHERE telegram_id=$2",[order.cost,order.telegram_id]);
      const balance=await db.query("SELECT token FROM players WHERE telegram_id=$1",[order.telegram_id]);
      return {success:true,message:decision==="approved"?"Order approved":"Order rejected and KING refunded",orderId:id,status:decision,token:String(balance.rows[0].token)};
    });
    res.json(result);
  }));
  app.post("/api/admin/redemptions/:id/cancel",requireTelegram,requireAdmin,route(async(req,res)=>{
    const id=orderId(req);
    const data=await tx(async db=>{
      const r=await db.query(`
        UPDATE redemption_orders SET status='cancelled',processed_at=NOW(),admin_note='Cancelled by admin'
        WHERE id=$1 AND status='approved' RETURNING telegram_id,cost
      `,[id]);
      if (!r.rowCount) fail(409,"Order cannot be cancelled");
      const order=r.rows[0];
      const u=await db.query("UPDATE players SET token=token+$1,updated_at=NOW() WHERE telegram_id=$2 RETURNING token",[order.cost,order.telegram_id]);
      return {success:true,message:"Đã hủy đơn và hoàn lại KING",refunded:order.cost,token:String(u.rows[0].token)};
    });
    res.json(data);
  }));
  async function sendTelegramMessage(chatId,message,keyboard=null) {
    if (!BOT_TOKEN) return false;
    try {
      const response=await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/sendMessage",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({chat_id:chatId,text:message,...(keyboard?{reply_markup:keyboard}:{})}),
        signal:AbortSignal.timeout(8000)
      });
      const data=await response.json();
      return response.ok && data.ok===true;
    } catch { return false; }
  }
  app.post("/api/admin/redemptions/:id/ship",requireTelegram,requireAdmin,route(async(req,res)=>{
    const id=orderId(req);
    const carrier=String(req.body?.shippingCarrier||"").trim(),tracking=String(req.body?.trackingNumber||"").trim();
    if (!carrier||!tracking||carrier.length>100||tracking.length>100) fail(400,"Invalid shipping information");
    const r=await pool.query(`
      UPDATE redemption_orders SET status='shipped',shipping_carrier=$2,tracking_number=$3,shipped_at=NOW()
      WHERE id=$1 AND status='approved' AND TRIM(recipient_name)<>'' AND TRIM(recipient_phone)<>'' AND TRIM(recipient_address)<>''
      RETURNING id,status,telegram_id,shipping_carrier,tracking_number,shipped_at
    `,[id,carrier,tracking]);
    if (!r.rowCount) fail(409,"Order cannot be shipped");
    const notificationSent=await sendTelegramMessage(r.rows[0].telegram_id,
      "CHESSKING — Đơn hàng cũ #"+id+" đã gửi.\nĐơn vị vận chuyển: "+carrier+"\nMã vận đơn: "+tracking);
    res.json({success:true,notificationSent,message:notificationSent?"Đã gửi hàng và thông báo Telegram.":"Đã gửi hàng nhưng chưa thông báo Telegram.",order:r.rows[0]});
  }));
  app.post("/api/redemptions/:id/receive",requireTelegram,route(async(req,res)=>{
    const id=orderId(req);
    const r=await pool.query(`
      UPDATE redemption_orders SET status='completed',delivered_at=NOW()
      WHERE id=$1 AND telegram_id=$2 AND status='shipped'
      RETURNING id,status,delivered_at,reward_name
    `,[id,uid(req)]);
    if (!r.rowCount) fail(409,"Order cannot be confirmed");
    if (COMMUNITY_CHAT_ID && req.body?.shareToCommunity===true) {
      await sendTelegramMessage(COMMUNITY_CHAT_ID,"ChessKing: "+req.telegramUser.first_name+" đã nhận đơn hàng cũ thành công.");
    }
    res.json({success:true,message:"Đã xác nhận nhận quà thành công.",order:r.rows[0]});
  }));

  app.get("/health",route(async(req,res)=>{
    await pool.query("SELECT 1");
    res.json({status:"online",game:"ChessKing V8 NFT Market",marketVersion:1,analyticsVersion:2,apiVersion:API_VERSION,database:"connected",telegram:BOT_TOKEN?"configured":"not configured"});
  }));
  app.get("/",(req,res)=>res.sendFile(path.join(__dirname,"index.html")));
  // Only public UI files are exposed, not backend source, package files or secrets.
  app.use("/assets",express.static(path.join(__dirname,"assets"),{dotfiles:"deny",index:false}));
  app.get(/^\/(?:[a-zA-Z0-9_-]+)\.(?:html|css|js|png|webp|jpg|ico)$/, (req,res,next)=>{
    const name=req.path.slice(1);
    if (/^(server|package|config|test|secret|worker|database|migration)([._-]|$)/i.test(name)) return res.sendStatus(404);
    res.sendFile(path.join(__dirname,name),error=>{if(error) next(error);});
  });
  app.use("/api",(req,res)=>res.status(404).json({error:"API not found"}));
  app.use((error,req,res,next)=>{
    if (res.headersSent) return next(error);
    if (error instanceof ApiError) return res.status(error.status).json({error:error.message});
    if (error.status===400 || error.status===413 || error.status===404) return res.status(error.status).json({error:"Invalid request or missing file"});
    console.error("Server error:",error.code || error.name || "Error");
    res.status(500).json({error:"Server request failed. Please retry."});
  });

  let lastUpdateId=0;
  async function telegramPolling() {
    if (!BOT_TOKEN || !GAME_URL) return;
    while (true) {
      try {
        const response=await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/getUpdates?offset="+(lastUpdateId+1)+"&timeout=25",
          {signal:AbortSignal.timeout(35000)});
        const data=await response.json();
        if (!data.ok) throw Error("Telegram polling error");
        for (const u of data.result||[]) {
          lastUpdateId=u.update_id;
          const msg=u.message;
          if (!msg || typeof msg.text!=="string") continue;
          const text=msg.text.trim(), chatId=msg.chat.id;
          if (text==="/groupid" || text==="/groupid@Chesskinggamebot") {
            if (String(msg.from?.id)===String(ADMIN_TELEGRAM_ID) && ["group","supergroup"].includes(msg.chat.type))
              await sendTelegramMessage(chatId,"CHESSKING COMMUNITY\nChat ID: "+chatId);
          } else if (text==="/start" || text.startsWith("/start ")) {
            let playUrl=GAME_URL;
            const source=campaignCode(text.split(/\s+/)[1]);
            if(msg.chat.type==="private"&&CAMPAIGNS.has(source)) {
              const code=makeCampaignLaunchCode(BOT_TOKEN,msg.from?.id,source);
              if(code) {
                const url=new URL(GAME_URL);
                url.searchParams.set("ck_ref",code);
                playUrl=url.toString();
              }
            }
            await sendTelegramMessage(chatId,
              "♟ Welcome "+(msg.from?.first_name||"Player")+"!\n\nChallenge 5 Bosses, earn KING Points and unlock boards.",
              {inline_keyboard:[[{text:"▶️ Play Now",web_app:{url:playUrl}}]]});
          }
        }
      } catch {
        console.warn("Telegram polling retry");
        await new Promise(resolve=>setTimeout(resolve,5000));
      }
    }
  }
  await initDatabase();
  app.listen(PORT,"0.0.0.0",()=>console.log("ChessKing V8 Phase 1 running on port "+PORT));
  void telegramPolling();
}
