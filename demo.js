// Made-up sample league used only when the app is opened with ?demo (for previews and testing).
(() => {
  const names = [
    ['Gridiron Goblins','mike_t'],['Taco Tuesday','jess88'],['Bench Warmers','dre'],['Fourth & Wrong','sam.k'],
    ['Waiver Wire Wizards','lou'],['The Commish Kids','commish'],['Hail Murray','pat'],['Tush Push Mafia','nate_g'],
    ['Kickers Anonymous','ari'],['Sunday Scaries','bex']];
  const P = {
    '4984':['Josh Allen','QB','BUF'],'4046':['Patrick Mahomes','QB','KC'],'6904':['Jalen Hurts','QB','PHI'],'7564':['Lamar Jackson','QB','BAL'],
    '9509':['Bijan Robinson','RB','ATL'],'8155':['Breece Hall','RB','NYJ'],'4866':['Saquon Barkley','RB','PHI'],'6813':['Jonathan Taylor','RB','IND'],
    '9221':['Jahmyr Gibbs','RB','DET'],'8138':['Kenneth Walker','RB','SEA'],'7528':['De\'Von Achane','RB','MIA'],'5850':['Josh Jacobs','RB','GB'],
    '6794':['Justin Jefferson','WR','MIN'],'7547':['Ja\'Marr Chase','WR','CIN'],'8146':['Garrett Wilson','WR','NYJ'],'9488':['Puka Nacua','WR','LAR'],
    '6786':['CeeDee Lamb','WR','DAL'],'7564w':['Amon-Ra St. Brown','WR','DET'],'5859':['A.J. Brown','WR','PHI'],'9997':['Nico Collins','WR','HOU'],
    '4881':['Travis Kelce','TE','KC'],'8130':['Trey McBride','TE','ARI'],'9480':['Sam LaPorta','TE','DET'],'5022':['Mark Andrews','TE','BAL'],
    '4195':['Harrison Butker','K','KC'],'7839':['Brandon Aubrey','K','DAL']
  };
  const ids = Object.keys(P), defs = ['BAL','SF','DAL','PIT','NYJ','CLE','BUF','MIA','DET','KC'];
  const rnd = s => () => (s = (s*9301+49297)%233280)/233280;
  const rosters = names.map((n,i)=>{
    const r = rnd(i+7), pick = k => ids.filter(id=>P[id][1]===k).sort(()=>r()-.5);
    const starters = [pick('QB')[0],...pick('RB').slice(0,2),...pick('WR').slice(0,2),pick('TE')[0],pick('RB')[2],pick('K')[0],defs[i]];
    const bench = [pick('WR')[3],pick('RB')[3],pick('QB')[1],pick('TE')[1]].filter(x=>!starters.includes(x));
    const w = [10,9,9,8,7,7,6,5,4,4][i];
    return { roster_id:i+1, owner_id:'u'+i, starters, players:[...starters,...bench], reserve:[], taxi:[],
      settings:{wins:w,losses:14-w,ties:0,fpts:1720-i*37+Math.round(r()*30),fpts_decimal:Math.round(r()*99),fpts_against:1600+Math.round(r()*140),fpts_against_decimal:12} };
  });
  const players = {}; for (const [id,[n,pos,team]] of Object.entries(P)) players[id] = {full_name:n,position:pos,team};
  const matchups = w => rosters.map((r,i)=>{ const g = rnd(w*31+i), sp = r.starters.map(()=>Math.round(g()*2200)/100);
    return {roster_id:r.roster_id, matchup_id:Math.floor(i/2)+1, starters:r.starters, starters_points:sp, points:sp.reduce((a,b)=>a+b,0)}; });
  const now = Date.now();
  const tx = [
    {type:'trade',status:'complete',created:now-36e5*20,adds:{'9488':3,'4866':6},drops:{'9488':6,'4866':3},roster_ids:[3,6],draft_picks:[{season:'2027',round:2,owner_id:6}]},
    {type:'waiver',status:'complete',created:now-36e5*40,adds:{'7839':1},drops:{'4195':1},roster_ids:[1],settings:{waiver_bid:7}},
    {type:'free_agent',status:'complete',created:now-36e5*30,adds:{'5022':8},drops:null,roster_ids:[8]}];
  const map = {
    '/state/nfl':{week:15,display_week:15,season:'2026',season_type:'regular'},
    '/league/demo':{name:'The Homebrew League',season:'2026',settings:{playoff_week_start:15,playoff_teams:6},
      roster_positions:['QB','RB','RB','WR','WR','TE','FLEX','K','DEF','BN','BN','BN','BN']},
    '/league/demo/users':names.map(([t,d],i)=>({user_id:'u'+i,display_name:d,avatar:null,metadata:{team_name:t}})),
    '/league/demo/rosters':rosters,
    '/players/nfl':players
  };
  window.DEMO_DATA = async path => {
    let m;
    if ((m = path.match(/matchups\/(\d+)/))) return matchups(+m[1]);
    if ((m = path.match(/transactions\/(\d+)/))) return +m[1]===15 ? tx : [];
    return structuredClone(map[path]);
  };
})();
