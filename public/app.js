// app.js（内联工具函数版，无需 /ui.js）
function ringLayout(container, players){ const N=players.length; const R=container.clientWidth/2-70; players.forEach((p,i)=>{ const deg=(360/N)*i-90, rad=deg*Math.PI/180; const x=container.clientWidth/2+R*Math.cos(rad), y=container.clientHeight/2+R*Math.sin(rad); p.style.left=x+'px'; p.style.top=y+'px'; }); }
function stepper(el,onChange){ const minus=el.querySelector('[data-act="-"]'), plus=el.querySelector('[data-act="+"]'), val=el.querySelector('[data-val]'); const read=()=>parseInt(val.textContent||'0',10)||0; const write=n=>{ val.textContent=String(Math.max(0,n)); onChange?.(read()); }; minus?.addEventListener('click',()=>write(read()-1)); plus?.addEventListener('click',()=>write(read()+1)); }
function setProgress(bar,current,total){ const p=total>0?Math.min(100,Math.max(0,current/total*100)):0; if(bar) bar.style.width=p+'%'; }

const socket = io({ withCredentials: true });
socket.on('connect',()=> socket.emit('getState'));

const state = { roomId:'-', you:{ id:null, name:'玩家', role:null, alive:true }, players:[], phase:'lobby', dayCount:0, roleCounts:{ wolf:2, villager:3, seer:1, witch:1, guard:1, hunter:0 }, votes:new Map(), timers:{ phaseEndsAt:null }, isHost(){ return this.you && this.you.id && this.hostId===this.you.id; } };

const timerEl=document.getElementById('timer'); let timerTick=null; function startCountdown(ts){ if(timerTick) clearInterval(timerTick); if(!ts){ timerEl.textContent='-'; return;} const tick=()=>{ const left=Math.max(0,ts-Date.now()); timerEl.textContent=Math.ceil(left/1000)+'s'; if(left<=0) clearInterval(timerTick); }; tick(); timerTick=setInterval(tick,300); }

const appEl=document.getElementById('app'); function mount(html){ appEl.innerHTML=html; }

function renderConfig(){ const players=state.players.length; const canStart=(state.isHost() && players>=6 && (state.roleCounts.wolf||0)>=1 && players===Object.values(state.roleCounts).reduce((a,b)=>a+b,0));
  mount(`<div class="card"><div class="h1">游戏配置</div>
  <div class="row"><button id="create" class="btn btn--primary">创建房间</button>
  <input id="rid" class="input" placeholder="房间号" style="width:120px">
  <input id="nm" class="input" placeholder="昵称" style="width:140px">
  <button id="join" class="btn">加入房间</button></div>
  <div class="row"><span class="badge">房间：${state.roomId||'-'}</span><span class="badge">玩家：${players}</span>
  <button id="start" class="btn btn--primary" ${canStart?'':'disabled'}>开始游戏</button></div></div>`);
  document.getElementById('create').onclick=()=>{ const nm=document.getElementById('nm').value||'房主'; socket.emit('createRoom',{name:nm}); };
  document.getElementById('join').onclick=()=>{ const nm=document.getElementById('nm').value||'玩家'; const rid=(document.getElementById('rid').value||'').toUpperCase(); if(!rid) return alert('请输入房间号'); socket.emit('joinRoom',{roomId:rid,name:nm}); };
  document.getElementById('start').onclick=()=> socket.emit('startGame',{ roleConfig: state.roleCounts });
}

socket.on('roomUpdate',(data)=>{ Object.assign(state,{ roomId:data.roomId||'-', hostId:data.hostId, you:data.you||state.you, players:data.players||[], phase:data.phase||'lobby', dayCount:data.dayCount||0, timers:data.timers||{phaseEndsAt:null}, votes:new Map(Array.isArray(data.votes)?data.votes:[]) }); startCountdown(state.timers.phaseEndsAt);
  if(state.phase==='lobby') renderConfig();
  else if(state.phase==='night') mount(`<div class="card"><div class="h1">夜晚行动中…</div><div>你的身份：${roleName(state.you.role)||'未知'}</div></div>`);
  else if(state.phase==='day')   mount(`<div class="card"><div class="h1">白天投票中…</div></div>`);
  else if(state.phase==='ended') mount(`<div class="card"><div class="h1">游戏结束</div></div>`);
});

function roleName(key){ return ({wolf:'狼人', villager:'平民', seer:'预言家', witch:'女巫', guard:'守卫', hunter:'猎人'})[key]||key; }
