import {z} from 'zod';
import {summarize} from './summary.mjs';
import {resolveFranchise} from '../src/mfl/league.ts';
import {toArray, nameMatches, num} from '../src/mfl/normalize.ts';
import {describeTransaction} from '../src/tools/activity.ts';
import {target, readOnly, leagueArgs, safe, respond} from '../src/tools/common.ts';

const base = {league:leagueArgs.league, season:leagueArgs.season};
const position=z.enum(['QB','RB','WR','TE','PK','DE','DT','DL','LB','S','CB','DB']);
const franchise=z.string().trim().min(1).max(100).optional().describe('One team name or ID. Omit only with a configured default.');
const at=(p,pos)=>!pos||p?.position===pos||(pos==='DL'&&['DE','DT'].includes(p?.position))||(pos==='DB'&&['CB','S'].includes(p?.position));
const reply=(text)=>respond('markdown',{},()=>text);
const rosterList = raw=>toArray(raw.rosters?.franchise);
function getTeam(a,t,info){
  const f=resolveFranchise(a.franchise,t,info,'mine');
  if(!f)throw Error('Select a single franchise.');
  return f;
}
function roster(raw,fr){
  const team=rosterList(raw).find(f=>f.id===fr.id);
  if(!team || !team.player) throw Error('No player data returned for '+fr.name+'.');
  return toArray(team.player);
}
async function tradeSet(ctx,t){
  const raw=await ctx.client.league(t,'transactions',{TRANS_TYPE:'TRADE',COUNT:500});
  if(!raw.transactions)throw Error('No transaction report returned.');
  return toArray(raw.transactions.transaction).filter(tx=>tx.type==='TRADE');
}
export function analyses(server,ctx){
  function add(name,description,inputSchema,fn){
    server.registerTool(name,{title:name.slice(4).replaceAll('_',' '),description,annotations:readOnly,inputSchema:{...base,...inputSchema}},
      safe(async a=>{const t=target(ctx,a.league,a.season),info=await ctx.leagues.get(t);
        return reply(t.alias+' '+t.season+' · '+await fn(a,t,info));}));
  }
  add('mfl_cap_scenario','Get estimated cap room, status and raw contract years. Simulate absolute salary or remaining-term changes and cuts without making moves. Penalties, credits and special bylaws are excluded.',{
    franchise, changes:z.array(z.strictObject({id:z.string().regex(/^\d+$/).describe('Player ID from roster'),
      salary:z.number().nonnegative().max(1e11).optional(),contractYear:z.number().int().min(0).max(100).optional(),remove:z.boolean().optional()
    })).max(60).default([]).describe('Proposed replacements in dollars and years, or remove:true alone.')},
    async(a,t,info)=>{
      const fr=getTeam(a,t,info);
      const rows=roster(await ctx.client.league(t,'rosters',{FRANCHISE:fr.id}),fr);
      return fr.name+'\n'+summarize(info.raw,rows,a.changes,fr.id);
    });
  add('mfl_trade_comparables','Find actual trades by position, player or participating team in one MFL season. Call separately for other seasons. Includes draft picks and both sides. No inferred values.',{
    franchise:franchise.describe('Optional team on either side. All teams by default.'),position:position.optional(),
    player:z.string().trim().min(1).max(80).optional(),limit:z.number().int().min(1).max(60).default(12),offset:z.number().int().min(0).default(0)},
    async(a,t,info)=>{
      const fr=resolveFranchise(a.franchise,t,info,'all');
      const txs=await tradeSet(ctx,t), db=await ctx.players.byId(t.season);
      const hits=txs.filter(tx=>{
        if(fr&&![tx.franchise,tx.franchise1,tx.franchise2].includes(fr.id))return false;
        if(!a.position&&!a.player)return true;
        return [tx.franchise1_gave_up,tx.franchise2_gave_up].flatMap(s=>(s||'').split(',')).some(id=>{
          const p=db.get(id.trim());return p&&at(p,a.position)&&(!a.player||nameMatches(p.name,a.player));});
      }).sort((x,y)=>Number(y.timestamp)-Number(x.timestamp));
      return [hits.length+' matching trades in '+txs.length+' retrieved (up to 500). Offset '+a.offset,
        ...hits.slice(a.offset,a.offset+a.limit).map(tx=>{const r=describeTransaction(tx,db,info);return (r.timestamp||'').slice(0,10)+' '+r.summary;})].join('\n');
    });
  add('mfl_trade_partners','Screen other teams by active depth at the position you want and the position you offer, salary and trade activity. Counts are not a valuation.',{
    franchise,want:position,offer:position.optional(),limit:z.number().int().min(1).max(32).default(8)},
    async(a,t,info)=>{
      const selected=getTeam(a,t,info);
      const raw=await ctx.client.league(t,'rosters'),db=await ctx.players.byId(t.season);
      const txs=await tradeSet(ctx,t).catch(()=>null);
      const result=rosterList(raw).filter(f=>f.id!==selected.id).map(f=>{
        const team=info.franchises.find(x=>x.id===f.id)?.name||f.id;
        const active=toArray(f.player).filter(p=>p.status==='ROSTER');
        const have=active.filter(p=>at(db.get(p.id),a.want));
        const received=a.offer?active.filter(p=>at(db.get(p.id),a.offer)).length:0;
        const deals=txs?.filter(x=>[x.franchise,x.franchise1,x.franchise2].includes(f.id)).length;
        const names=have.map(p=>db.get(p.id).name+(p.salary?' $'+p.salary:'')).join(', ');
        return {count:have.length,received,deals,label:team+' · '+a.want+' '+have.length+(a.offer?' · '+a.offer+' '+received:'')+' · trades '+(deals??'?')+' · '+names};
      }).filter(x=>x.count).sort((x,y)=>y.count-x.count||x.received-y.received||(y.deals||0)-(x.deals||0));
      return [selected.name+' · Active depth, then fewest at offered position, then trades (up to 500 league trades).', ...result.slice(0,a.limit).map(x=>x.label)].join('\n');
    });
  add('mfl_compare_waivers','Show top available players and a selected roster at a position, including grouped DB and DL, using this league’s YTD points. Includes salary when reported. No projections.',{
    position,franchise,limit:z.number().int().min(1).max(30).default(6)},
    async(a,t,info)=>{
      const fr=getTeam(a,t,info), raw=await ctx.client.league(t,'rosters');
      const db=await ctx.players.byId(t.season), owned=new Set(rosterList(raw).flatMap(f=>toArray(f.player).map(p=>p.id)));
      const free=await ctx.client.league(t,'freeAgents');
      const scores=await ctx.client.league(t,'playerScores',{W:'YTD',RULES:1});
      const points=new Map(toArray(scores.playerScores?.playerScore).map(s=>[s.id,num(s.score)]));
      const rows=toArray(free.freeAgents?.leagueUnit).flatMap(x=>toArray(x.player));
      if(!rows.length||!points.size) throw Error('Incomplete free agent or scoring report.');
      const show=(list,n)=>list.filter(p=>at(db.get(p.id),a.position))
        .sort((x,y)=>(points.get(y.id)??-Infinity)-(points.get(x.id)??-Infinity)).slice(0,n).map(p=>{
          const meta=db.get(p.id);return [p.id,meta.name,meta.position,meta.team,points.get(p.id)??'unreported',p.salary?'$'+p.salary:'',p.status||''].filter(v=>v!=='').join(' ');
        }).join('\n')||'None matched';
      return fr.name+' · '+a.position+' · YTD points (not projections)\n'+show(roster(raw,fr),100)+'\nAvailable\n'+show(rows.filter(x=>!owned.has(x.id)),a.limit);
    });
}
