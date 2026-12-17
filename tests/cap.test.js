// Run with: node tests/cap.test.js
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const ctx={window:{}};vm.createContext(ctx);vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','cap.js'),'utf8'),ctx);const Cap=ctx.window.Cap;
const base={asOf:1000,season:2026,contracts:{
  a:{r:1,L:4,ext:false,from:'sheet'}, b:{r:1,L:5,ext:true,from:'sheet'}, c:{r:1,L:3,ext:false,from:'sheet'},
  d:{r:1,L:2,ext:false,from:'sheet'}, e:{r:2,L:3,ext:false,from:'sheet'}, f:{r:2,L:1,ext:false,from:'sheet'}, old:{r:1,L:4,ext:false,from:'sheet'}}};
const names={a:'Al Four',b:'Bo Five',c:'Cy Three',d:'Di Two',e:'Ed Traded',f:'Fi One',g:'Gus Pickup',h:'Hal Rookie',old:'Old Timer'};
const player=id=>[names[id]||id,'WR','XX'];
const tx=(created,adds,drops,type='free_agent')=>({status:'complete',created,adds,drops,type,leg:15,transaction_id:'t'+created});
const leagues=[{league:{season:'2026'},txs:[
  tx(500,null,{a:1}),                 // before snapshot: ignored
  tx(2000,null,{a:1}),                // drop 4 → 2,1 dead
  tx(2100,null,{b:1}),                // drop 5 → 3,2,1 dead
  tx(2200,null,{c:1}),                // drop 3 → 1 dead
  tx(2300,null,{d:1}),                // drop 2 → none
  tx(2400,{e:1},{e:2},'trade'),       // trade e from 2 → 1 keeps 3
  tx(2500,{g:2},{f:2}),               // pickup g (1yr), drop f (1yr, no dead)
  {status:'failed',created:2600,adds:{x:1},type:'waiver'} ]}];
const rosters=[{roster_id:1,owner_id:'u1',players:['e','h','old'],reserve:['e']},{roster_id:2,owner_id:'u2',players:['g']}];
const cfg={cap:{limit:34,freeAgentYears:1,owners:{u1:{tab:'DR'},u2:{tab:'Miller'}}}};
const ledger=[
  {When:'1970-01-01T00:00:02.700Z',Type:'Contract',Team:'DR',Player:'Hal Rookie',Years:'3',Season:'',Note:'rookie',Id:'e1'},
  {When:'1970-01-01T00:00:02.800Z',Type:'Dead cap',Team:'miller',Player:'',Years:'1',Season:'2027',Note:'late buy-in',Id:'e2'},
  {When:'1970-01-01T00:00:02.900Z',Type:'Clear dead cap',Team:'DR',Player:'Cy Three',Years:'',Season:'',Note:'retired',Id:'e3'},
  {When:'',Type:'Extension',Team:'DR',Player:'Ed Traded',Years:'5',Season:'2027',Note:'',Id:''},  // typed by hand, no date → applied last
  {When:'',Type:'Contract',Team:'Nobody',Player:'X',Years:'1',Season:'',Note:'',Id:''},
  {When:'',Type:'Bogus',Team:'DR',Player:'Hal Rookie',Years:'1',Season:'',Note:'',Id:''}];
const r=Cap.build({cfg,base,leagues,rosters,users:[],player,ledger});
const T1=r.teams[1],T2=r.teams[2], row=(T,id)=>T.rows.find(x=>x.pid===id);
const J=JSON.stringify, eq=(a,b,m)=>assert.strictEqual(J(a),J(b),m);
const deadOf=id=>T1.dead.find(d=>d.pid===id);
eq(deadOf('a').y,{2026:2,2027:1,2028:0,2029:0,2030:0},'4-yr drop');
eq(deadOf('b').y,{2026:3,2027:2,2028:1,2029:0,2030:0},'5-yr drop');
assert.ok(!deadOf('c'),'3-yr dead cap cleared by edit');
assert.ok(!deadOf('d'),'2-yr drop has no dead cap');
eq(row(T1,'e').y,{2026:3,2027:5,2028:4,2029:3,2030:2},'traded player keeps deal; extension starts 2027');
assert.ok(row(T1,'e').ext && row(T1,'e').ir,'extended + IR');
eq(row(T1,'h').y[2026],3,'rookie signed by edit');
eq(row(T2,'g').y,{2026:1,2027:0,2028:0,2029:0,2030:0},'pickup = 1 yr');
eq(T2.dead.map(d=>d.y),[{2026:0,2027:1,2028:0,2029:0,2030:0}],'commish dead cap in 2027');
// team 1 2026: e3 + h3 + old4 + dead a2 + b3 = 15
eq(T1.used[2026],15,'team 1 total'); eq(T2.used[2026],1,'team 2 total');
eq(r.problems.length,2,'two bad rows reported');
assert.ok(!r.unsigned.length,'nobody unsigned');
console.log('ALL ENGINE CHECKS PASS');
console.log(r.log.map(l=>l.r+': '+l.text).join('\n'));
console.log(r.problems.map(p=>p.msg).join('\n'));

// ---- extensions and going over the cap ----
{
  const base2={asOf:1000,season:2026,contracts:{
    cee:{r:1,L:5,ext:true,from:'sheet'},    // extended by team 1 (the "+")
    x:{r:1,L:20,ext:false,from:'sheet'},     // pushes team 1 near the cap
    y:{r:2,L:2,ext:false,from:'sheet'}, z:{r:2,L:2,ext:false,from:'sheet'}}};
  const nm2={cee:'CeeDee Lamb',x:'Big Deal',y:'Why Guy',z:'Zed Guy'};
  const pl2=id=>[nm2[id]||id,'WR','XX'];
  const lg=[{league:{season:'2026'},txs:[ tx(2000,{cee:2},{cee:1},'trade') ]}];      // CeeDee traded to team 2
  const ros=[{roster_id:1,owner_id:'u1',players:['x']},{roster_id:2,owner_id:'u2',players:['cee','y','z']}];
  const led=[
    {When:'1970-01-01T00:00:03Z',Type:'Extension',Team:'Miller',Player:'CeeDee Lamb',Years:'5',Season:'2027',Id:'a'},   // new team: allowed
    {When:'1970-01-01T00:00:04Z',Type:'Extension',Team:'Miller',Player:'Why Guy',Years:'3',Season:'2027',Id:'b'},       // 2nd in 2027: flagged
    {When:'1970-01-01T00:00:05Z',Type:'Extension',Team:'Miller',Player:'CeeDee Lamb',Years:'4',Season:'2028',Id:'c'},   // same team again: flagged
    {When:'1970-01-01T00:00:06Z',Type:'Contract',Team:'DR',Player:'Big Deal',Years:'40',Season:'',Id:'d'}];             // over the cap: allowed
  const r2=Cap.build({cfg,base:base2,leagues:lg,rosters:ros,users:[],player:pl2,ledger:led});
  const msgs=r2.problems.map(p=>p.msg);
  eq(msgs.length,2,'two extension problems flagged: '+msgs.join(' | '));
  assert.ok(msgs.some(m=>m.includes('already used its 2027 extension')),'one per offseason');
  assert.ok(msgs.some(m=>m.includes("can't extend the same player twice")),'same team twice');
  assert.ok(r2.teams[2].rows.find(x=>x.pid==='cee').ext,'shows Extended for new team after it extends');
  assert.ok(!r2.teams[2].canExtend('cee') && r2.teams[2].canExtend('z'),'canExtend per player');
  eq(r2.teams[1].over,6,'team 1 over the cap by 6, not blocked');
  eq(r2.teams[2].over,0,'team 2 not over');
  console.log('EXTENSION + OVER-CAP CHECKS PASS');
}
