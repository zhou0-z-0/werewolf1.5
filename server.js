// Werewolf (狼人杀) — Express + Socket.IO (single service)
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_, res) => res.type('text').send('OK'));

const server = http.createServer(app);
const io = new Server(server);

const Roles = { WOLF:'wolf', VILLAGER:'villager', SEER:'seer', WITCH:'witch', GUARD:'guard', HUNTER:'hunter' };
const PHASES = { LOBBY:'lobby', NIGHT:'night', DAY:'day', ENDED:'ended' };
const rooms = new Map();
function genRoomId(){ const c='ABCDEFGHJKMNPQRSTWXYZ23456789';return Array.from({length:4},()=>c[Math.floor(Math.random()*c.length)]).join(''); }
const now = () => Date.now();

function serializePlayerPrivate(room, sid){ const p=room.players.get(sid); if(!p) return null; return { id:p.id,name:p.name,alive:p.alive,role:p.role,seat:p.seat, hasHeal: room.rolesData?.witchHeals?.get(sid)??false, hasPoison: room.rolesData?.witchPoisons?.get(sid)??false } }
function serializePublicState(room){ const players=[...room.players.values()].map(p=>({id:p.id,name:p.name,seat:p.seat,alive:p.alive})).sort((a,b)=>a.seat-b.seat); return {roomId:room.id,hostId:room.hostId,status:room.status,phase:room.phase,dayCount:room.dayCount,players,timers:{phaseEndsAt:room.phaseEndsAt||null},votes:room.phase===PHASES.DAY?Array.from(room.dayVotes.entries()):[]} }
function emitRoomState(room){ for(const [sid] of room.players){ const you=serializePlayerPrivate(room, sid); const pub=serializePublicState(room); io.to(sid).emit('roomUpdate', {...pub, you}); } }

function createRoom(hostSocket, hostName){ const id=genRoomId(); const room={ id, hostId:hostSocket.id, status:'waiting', phase:PHASES.LOBBY, dayCount:0, players:new Map(), seats:[], roleConfig:null, rolesData:null, phaseEndsAt:null, dayVotes:new Map(), nightBuffer:{wolvesTarget:null, tonightGuard:null, tonightCheck:null, tonightSave:false, tonightPoison:null, hunterPending:null}, hunterBlockVote:false }; rooms.set(id,room); joinRoom(room, hostSocket, hostName); return room; }
function joinRoom(room, socket, name){ if(room.phase!==PHASES.LOBBY) throw new Error('游戏已开始，无法加入'); const seat=room.seats.length+1; const p={id:socket.id,name:name||('玩家'+seat),seat,alive:true,role:null,connected:true}; room.players.set(socket.id,p); room.seats.push(socket.id); }
function leaveRoom(room, sid){ const p=room.players.get(sid); if(!p) return; p.connected=false; if(room.phase===PHASES.LOBBY){ room.players.delete(sid); room.seats=room.seats.filter(x=>x!==sid); } if(room.players.size===0) rooms.delete(room.id); }

function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } }
function startGame(room, cfg){ const n={ wolves:cfg?.wolves|0, villagers:cfg?.villagers|0, seer:cfg?.seer|0, witch:cfg?.witch|0, guard:cfg?.guard|0, hunter:cfg?.hunter|0 };
  const total=room.players.size; const sum=n.wolves+n.villagers+n.seer+n.witch+n.guard+n.hunter; if(sum!==total) throw new Error('角色数量与玩家数量不一致');
  const pool=[]; pool.push(...Array(n.wolves).fill(Roles.WOLF)); pool.push(...Array(n.villagers).fill(Roles.VILLAGER)); if(n.seer) pool.push(Roles.SEER); if(n.witch) pool.push(Roles.WITCH); if(n.guard) pool.push(Roles.GUARD); if(n.hunter) pool.push(Roles.HUNTER);
  const sids=[...room.players.keys()]; shuffle(pool); sids.forEach((sid,i)=> room.players.get(sid).role = pool[i]);
  room.rolesData={ witchHeals:new Map(), witchPoisons:new Map(), guardLastTarget:new Map() };
  const witchSid=sids.find(s=>room.players.get(s).role===Roles.WITCH); if(witchSid){ room.rolesData.witchHeals.set(witchSid,true); room.rolesData.witchPoisons.set(witchSid,true); }
  room.status='in-progress'; room.dayCount=0; enterNight(room);
}

const DUR={ NIGHT_MS:60000, DAY_VOTE_MS:45000, HUNTER_MS:15000 };
function getAliveSidsByRole(room, role){ return [...room.players.values()].filter(p=>p.alive && p.role===role).map(p=>p.id); }
function getAliveSidByRole(room, role){ return [...room.players.values()].find(p=>p.alive && p.role===role)?.id||null; }

function enterNight(room){ room.phase=PHASES.NIGHT; room.dayCount+=1; room.dayVotes.clear(); room.nightBuffer={wolvesTarget:null,tonightGuard:null,tonightCheck:null,tonightSave:false,tonightPoison:null,hunterPending:null}; room.hunterBlockVote=false; room.phaseEndsAt=now()+DUR.NIGHT_MS;
  getAliveSidsByRole(room,Roles.WOLF).forEach(sid=> io.to(sid).emit('privateMessage',{text:`【夜晚${room.dayCount}】请选择要袭击的目标`}) );
  const seer=getAliveSidByRole(room,Roles.SEER); if(seer) io.to(seer).emit('privateMessage',{text:`【夜晚${room.dayCount}】请选择要查验的玩家`});
  const guard=getAliveSidByRole(room,Roles.GUARD); if(guard) io.to(guard).emit('privateMessage',{text:`【夜晚${room.dayCount}】请选择要守护的玩家（不可连续两晚守同一人）`});
  const witch=getAliveSidByRole(room,Roles.WITCH); if(witch) io.to(witch).emit('privateMessage',{text:`【夜晚${room.dayCount}】如有人被狼击中，你可选择使用解药（一次）；另可对任意一名玩家使用毒药（一次）`});
  emitRoomState(room); setTimeout(()=>{ if(room.phase===PHASES.NIGHT) computeNight(room); }, DUR.NIGHT_MS);
}

function computeNight(room){ const nb=room.nightBuffer; const deaths=new Set(); if(nb.wolvesTarget && (!nb.tonightGuard || nb.tonightGuard!==nb.wolvesTarget)){ if(!nb.tonightSave) deaths.add(nb.wolvesTarget); } if(nb.tonightPoison) deaths.add(nb.tonightPoison);
  deaths.forEach(sid=>{ const p=room.players.get(sid); if(p) p.alive=false; });
  const seer=getAliveSidByRole(room,Roles.SEER); if(seer && nb.tonightCheck){ const t=room.players.get(nb.tonightCheck); if(t) io.to(seer).emit('privateMessage',{text:`查验结果：${t.name} 是 ${t.role===Roles.WOLF?'【狼人】':'【好人】'}`}); }
  const hunterSid=[...deaths].find(sid=>room.players.get(sid)?.role===Roles.HUNTER); if(hunterSid){ room.nightBuffer.hunterPending=hunterSid; }
  if(deaths.size===0) io.to([...room.players.keys()]).emit('sysMessage',{text:`天亮了，昨晚是平安夜。`}); else { const names=[...deaths].map(sid=>room.players.get(sid)?.name).join('、'); io.to([...room.players.keys()]).emit('sysMessage',{text:`天亮了，昨晚死亡：${names}`}); }
  if(room.nightBuffer.hunterPending){ const hs=room.nightBuffer.hunterPending; const hp=room.players.get(hs); if(hp && !hp.alive){ io.to(hs).emit('privateMessage',{text:`你是猎人，是否选择开枪？15 秒内指定一名目标，否则视为放弃。`}); room.phase=PHASES.DAY; room.phaseEndsAt=now()+DUR.HUNTER_MS; room.hunterBlockVote=true; emitRoomState(room); setTimeout(()=>{ if(room.hunterBlockVote){ room.hunterBlockVote=false; enterDayVoting(room); } }, DUR.HUNTER_MS); return; } }
  enterDayVoting(room);
}

function enterDayVoting(room){ if(checkVictory(room)) return; room.phase=PHASES.DAY; room.dayVotes.clear(); room.phaseEndsAt=now()+DUR.DAY_VOTE_MS; io.to([...room.players.keys()]).emit('sysMessage',{text:`进入白天，请发言并投票（若平票则无人出局）。`}); emitRoomState(room); setTimeout(()=>{ if(room.phase===PHASES.DAY && !room.hunterBlockVote) finishDayVote(room); }, DUR.DAY_VOTE_MS); }

function finishDayVote(room){ const tally=new Map(); for(const [voter,target] of room.dayVotes){ const pv=room.players.get(voter), pt=room.players.get(target); if(!pv?.alive || !pt?.alive) continue; tally.set(target,(tally.get(target)||0)+1); }
  let max=0, top=[]; for(const [t,c] of tally){ if(c>max){max=c; top=[t];} else if(c===max){ top.push(t); } }
  if(max===0 || top.length!==1){ io.to([...room.players.keys()]).emit('sysMessage',{text:`投票结果：无人出局。`}); enterNight(room); return; }
  const outSid=top[0]; const outP=room.players.get(outSid); outP.alive=false; io.to([...room.players.keys()]).emit('sysMessage',{text:`投票出局：${outP.name}`});
  if(outP.role===Roles.HUNTER){ room.hunterBlockVote=true; room.phaseEndsAt=now()+DUR.HUNTER_MS; io.to(outSid).emit('privateMessage',{text:`你是猎人，被公投出局。15 秒内选择是否开枪。`}); emitRoomState(room); setTimeout(()=>{ if(room.hunterBlockVote){ room.hunterBlockVote=false; if(!checkVictory(room)) enterNight(room); } }, DUR.HUNTER_MS); return; }
  if(checkVictory(room)) return; enterNight(room);
}

function checkVictory(room){ const alive=[...room.players.values()].filter(p=>p.alive); const wolves=alive.filter(p=>p.role===Roles.WOLF).length; const good=alive.length-wolves; if(wolves<=0){ endGame(room,'好人阵营胜利'); return true; } if(wolves>=good){ endGame(room,'狼人阵营胜利'); return true; } return false; }
function endGame(room, reason){ room.phase=PHASES.ENDED; room.status='ended'; room.phaseEndsAt=null; io.to([...room.players.keys()]).emit('endGame',{reason}); emitRoomState(room); }

io.on('connection', (socket)=>{
  socket.on('createRoom', ({name})=>{ const room=createRoom(socket, String(name||'房主')); socket.join(room.id); emitRoomState(room); });
  socket.on('joinRoom', ({roomId, name})=>{ const room=rooms.get(String(roomId||'').toUpperCase()); if(!room) return socket.emit('errorMsg',{text:'房间不存在'}); try{ joinRoom(room, socket, name); socket.join(room.id); emitRoomState(room);}catch(e){ socket.emit('errorMsg',{text:e.message}); } });
  socket.on('leaveRoom', ()=>{ const room=findRoomByPlayer(socket.id); if(!room) return; leaveRoom(room, socket.id); socket.leave(room.id); if(room) emitRoomState(room); });
  socket.on('startGame', ({roleConfig})=>{ const room=findRoomByPlayer(socket.id); if(!room) return; if(room.hostId!==socket.id) return socket.emit('errorMsg',{text:'只有房主可以开始游戏'}); try{ startGame(room, roleConfig); io.to(room.id).emit('sysMessage',{text:'游戏开始，天黑请闭眼。'}); emitRoomState(room);}catch(e){ socket.emit('errorMsg',{text:e.message}); } });
  socket.on('chat', ({text})=>{ const room=findRoomByPlayer(socket.id); if(!room) return; const p=room.players.get(socket.id); if(!p) return; io.to(room.id).emit('chat',{from:p.name,text:String(text||'')}); });
  socket.on('voteDay', ({targetId})=>{ const room=findRoomByPlayer(socket.id); if(!room || room.phase!==PHASES.DAY || room.hunterBlockVote) return; const voter=room.players.get(socket.id); const target=room.players.get(String(targetId)); if(!voter?.alive || !target?.alive) return; room.dayVotes.set(socket.id, target.id); emitRoomState(room); });
  socket.on('hunterShoot', ({targetId})=>{ const room=findRoomByPlayer(socket.id); if(!room || !room.hunterBlockVote) return; const hunter=room.players.get(socket.id); if(!hunter || hunter.role!==Roles.HUNTER) return; const target=room.players.get(String(targetId)); if(!target?.alive) return; target.alive=false; io.to(room.id).emit('sysMessage',{text:`猎人 ${hunter.name} 开枪带走了 ${target.name}`}); room.hunterBlockVote=false; if(!checkVictory(room)){ if(room.phase===PHASES.DAY) enterNight(room); else enterDayVoting(room); } });
  socket.on('nightAction', ({type,targetId,use})=>{ const room=findRoomByPlayer(socket.id); if(!room || room.phase!==PHASES.NIGHT) return; const me=room.players.get(socket.id); if(!me?.alive) return; switch(String(type)){
    case 'wolf': { if(me.role!=='wolf') return; const t=room.players.get(String(targetId)); if(!t?.alive) return; room.nightBuffer.wolvesTarget=t.id; getAliveSidsByRole(room,'wolf').forEach(sid=> io.to(sid).emit('privateMessage',{text:`当前狼队指向：${t.name}`})); break; }
    case 'seer': { if(me.role!=='seer') return; const t=room.players.get(String(targetId)); if(!t?.alive) return; room.nightBuffer.tonightCheck=t.id; io.to(socket.id).emit('privateMessage',{text:`你选择查验：${t.name}`}); break; }
    case 'guard': { if(me.role!=='guard') return; const t=room.players.get(String(targetId)); if(!t?.alive) return; const last=room.rolesData.guardLastTarget.get(socket.id); if(last && last===t.id){ io.to(socket.id).emit('privateMessage',{text:'不可连续两晚守护同一人'}); return; } room.nightBuffer.tonightGuard=t.id; room.rolesData.guardLastTarget.set(socket.id,t.id); io.to(socket.id).emit('privateMessage',{text:`你守护了：${t.name}`}); break; }
    case 'witchHeal': { if(me.role!=='witch') return; const has=room.rolesData.witchHeals.get(socket.id); if(!has){ io.to(socket.id).emit('privateMessage',{text:'解药已用完'}); return;} if(use){ room.nightBuffer.tonightSave=true; room.rolesData.witchHeals.set(socket.id,false); io.to(socket.id).emit('privateMessage',{text:'你决定使用了解药'}); } break; }
    case 'witchPoison': { if(me.role!=='witch') return; const has=room.rolesData.witchPoisons.get(socket.id); if(!has){ io.to(socket.id).emit('privateMessage',{text:'毒药已用完'}); return;} const t=room.players.get(String(targetId)); if(!t?.alive) return; room.nightBuffer.tonightPoison=t.id; room.rolesData.witchPoisons.set(socket.id,false); io.to(socket.id).emit('privateMessage',{text:`你毒杀了：${t.name}`}); break; }
  } emitRoomState(room); });
  socket.on('getState', ()=>{ const room=findRoomByPlayer(socket.id); if(!room) return; emitRoomState(room); });
  socket.on('disconnect', ()=>{ const room=findRoomByPlayer(socket.id); if(!room) return; const p=room.players.get(socket.id); if(p) p.connected=false; emitRoomState(room); });
});

function findRoomByPlayer(sid){ for(const r of rooms.values()) if(r.players.has(sid)) return r; return null; }

const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', ()=> console.log('listening on 0.0.0.0:'+port));
