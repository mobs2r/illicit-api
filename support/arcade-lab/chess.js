import {Chess} from './chess-engine.js';
import {root,notice} from './app.js';
import {pieceSVG} from './pieces.js';
export function mount(){
 const game=new Chess();let selected=null,flipped=false,pending=null,generation=0,thinking=false;
 root.innerHTML='<header><div><h1>Chess</h1><small>Free play · No skins or wagers</small></div><div class="controls"><label class="sr-only" for="opponent">Opponent</label><select id="opponent"><option value="computer">Computer</option><option value="local">Two players · same device</option></select><button id="flip">Flip board</button><button id="newGame">New game</button></div></header><div class="layout"><div id="board" class="chess-board" role="group" aria-label="Chess board"></div><aside class="panel"><div id="chessStatus" role="status" aria-live="polite"></div><div id="promotion" hidden aria-label="Choose promotion"></div><p class="muted">Select a piece, then a highlighted square. Tab and Enter work too.</p><h2>Moves</h2><ol id="moves"></ol><button id="resign">Resign</button><p id="result" class="muted"></p></aside></div>';
 const board=document.getElementById('board'),opponent=document.getElementById('opponent');let resigned=false;
 const names={p:'pawn',r:'rook',n:'knight',b:'bishop',q:'queen',k:'king'};
 const status=()=>resigned?'Game ended by resignation.':game.isCheckmate()?`${game.turn()==='w'?'Black':'White'} wins by checkmate.`:game.isStalemate()?'Draw by stalemate.':game.isThreefoldRepetition()?'Draw by repetition.':game.isInsufficientMaterial()?'Draw: insufficient material.':game.isDraw()?'Draw.':`${game.turn()==='w'?'White':'Black'} to move${game.isCheck()?' · Check':''}${thinking?' · Thinking…':''}`;
 function render(){
  const focus=document.activeElement?.dataset.square;
  board.replaceChildren();const history=game.history({verbose:true}),last=history.at(-1);
  const legal=selected?game.moves({square:selected,verbose:true}):[];
  for(let row=0;row<8;row++)for(let col=0;col<8;col++){
   const file=flipped?7-col:col,rank=flipped?row+1:8-row,square=String.fromCharCode(97+file)+rank,piece=game.get(square);
   const button=document.createElement('button');button.className='square'+((file+rank)%2===0?' dark':'');button.dataset.square=square;
   button.classList.toggle('selected',selected===square);button.classList.toggle('legal',legal.some(move=>move.to===square));button.classList.toggle('last',last?.from===square||last?.to===square);
   button.classList.toggle('in-check',!!piece&&piece.type==='k'&&piece.color===game.turn()&&game.isCheck());
   button.setAttribute('aria-label',square+(piece?` ${piece.color==='w'?'White':'Black'} ${names[piece.type]}`:' empty'));
   button.innerHTML=(piece?pieceSVG(piece.type,piece.color):'')+`<small>${square}</small>`;
   button.addEventListener('click',()=>pick(square));
   button.addEventListener('keydown',event=>{const dir={ArrowLeft:-1,ArrowRight:1,ArrowUp:-8,ArrowDown:8}[event.key];if(dir){event.preventDefault();board.children[Math.max(0,Math.min(63,row*8+col+dir))].focus();}});
   board.append(button);
  }
  if(focus)[...board.children].find(el=>el.dataset.square===focus)?.focus({preventScroll:true});
  document.getElementById('chessStatus').textContent=status();
  const list=document.getElementById('moves');list.replaceChildren();const moves=game.history();
  for(let i=0;i<moves.length;i+=2){const line=document.createElement('li');line.textContent=moves[i]+'  '+(moves[i+1]||'');list.append(line);}
  list.scrollTop=list.scrollHeight;document.getElementById('resign').disabled=resigned||game.isGameOver();
 }
 function commit(move){try{game.move(move);selected=null;pending=null;document.getElementById('promotion').hidden=true;render();queueBot();}catch{notice('That move is not legal.');}}
 function pick(square){
  if(resigned||thinking||game.isGameOver()||pending)return;
  if(opponent.value==='computer'&&game.turn()==='b')return;
  if(selected){const moves=game.moves({square:selected,verbose:true}).filter(move=>move.to===square);if(moves.length){
   if(moves.some(move=>move.promotion)){pending={from:selected,to:square};const choices=document.getElementById('promotion');choices.replaceChildren();choices.hidden=false;
    for(const type of ['q','r','b','n']){const b=document.createElement('button');b.innerHTML=pieceSVG(type,game.turn());b.style.width='48px';b.setAttribute('aria-label','Promote to '+names[type]);b.onclick=()=>commit({...pending,promotion:type});choices.append(b);}choices.firstElementChild.focus();return;
   }commit({from:selected,to:square});return;
  }}
  selected=game.get(square)?.color===game.turn()?square:null;render();
 }
 function evaluate(){if(game.isCheckmate())return game.turn()==='w'?-100000:100000;if(game.isDraw())return 0;const values={p:100,n:320,b:330,r:500,q:900,k:0};return game.board().flat().filter(Boolean).reduce((score,p)=>score+(p.color==='w'?1:-1)*values[p.type],0);}
 function queueBot(){
  if(opponent.value!=='computer'||game.turn()!=='b'||game.isGameOver()||resigned)return;
  thinking=true;render();const turn=++generation;
  setTimeout(()=>{
   if(turn!==generation)return;
   let best=null,bestScore=Infinity;
   const moves=game.moves({verbose:true}).filter(move=>!move.promotion||move.promotion==='q');
   for(const move of moves){game.move(move);let score=evaluate();if(!game.isGameOver()){
    let replyScore=-Infinity;for(const reply of game.moves()){game.move(reply);replyScore=Math.max(replyScore,evaluate());game.undo();}score=replyScore;
   }game.undo();if(score<bestScore){bestScore=score;best=move;}}
   thinking=false;if(best)game.move(best);render();
  },180);
 }
 function reset(){generation++;thinking=false;resigned=false;selected=null;pending=null;game.reset();document.getElementById('promotion').hidden=true;notice('');render();}
 document.getElementById('newGame').onclick=reset;opponent.onchange=reset;
 document.getElementById('flip').onclick=()=>{flipped=!flipped;render();};
 document.getElementById('resign').onclick=()=>{generation++;thinking=false;resigned=true;render();};render();
}
