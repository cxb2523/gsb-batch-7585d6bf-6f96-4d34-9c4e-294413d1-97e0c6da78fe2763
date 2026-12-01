import type {Actor,GameSnapshot,ObjectiveSite} from './types';
import {wallDistance} from './collision';
import {isAirborne} from './jump';
export const PLANT_SECONDS=3,BOMB_SECONDS=40,DEFUSE_SECONDS=10,KIT_DEFUSE_SECONDS=5;
export const RESCUE_ROUND_SECONDS=180,DEMOLITION_ROUND_SECONDS=120;
type Point={x:number;y?:number;z:number};
/**
 * Strict binding rule for plant/defuse progress. A progress session belongs
 * to exactly one character that, on this tick, is still supplying a hold
 * intent (the simulation's per-tick interaction set) AND remains planted
 * and stationary. Releasing E removes the hold intent; locomotion, jump or
 * a fall (airborne), a weapon switch initiated this tick, or a fresh shot /
 * grenade / melee stamp break the binding. The resolver must clear progress
 * and ownership on every failed check so a half-filled bar can never be
 * inherited by the next actor.
 */
export function bombHoldStable(a:Actor,time:number,dt:number,switchBroken=false):boolean{
 if(a.health<=0||a.moving||isAirborne(a)||switchBroken)return false;
 // A shot/grenade/melee on this tick stamps shotTime with the tick time;
 // the cancel lasts that single tick and the next held tick restarts.
 if(time-a.shotTime<=dt*.9)return false;
 return true;
}
/**
 * Deterministic ranking for the single allowed defuser. A defuse kit shaves
 * 3 m off the effective distance; actor id is the stable tie-break.
 * botObjective and the authoritative tick resolver share this comparator so
 * AI assignment and progress ownership can never select different actors.
 */
export function bombDefuserRank(a:Actor,b:Actor,bomb:Point):number{
 const score=(u:Actor)=>Math.hypot(u.x-bomb.x,u.z-bomb.z)-(u.defuseKit?3:0);
 return score(a)-score(b)||a.id-b.id;
}
export function chooseBombDefuser<T extends Actor>(candidates:readonly T[],bomb:Point):T|null{
 if(candidates.length===0)return null;
 return candidates.reduce((best,a)=>bombDefuserRank(a,best,bomb)<0?a:best,candidates[0]);
}
export function objectiveReachable(a:Point,b:Point,radius:number,height=1.5):boolean{
 const dx=b.x-a.x,dz=b.z-a.z,dy=(b.y??0)-(a.y??0),distance=Math.hypot(dx,dz);
 if(distance>radius||Math.abs(dy)>height)return false;
 const n=Math.hypot(dx,dz,dy);return n<.01||wallDistance(a.x,(a.y??0)+.8,a.z,dx/n,dy/n,dz/n)>=n-.05;
}
export function insideBombSite(a:Point,site:ObjectiveSite):boolean{
 const b=site.bounds;
 return b?a.x>=b.minX&&a.x<=b.maxX&&a.z>=b.minZ&&a.z<=b.maxZ&&(a.y??0)>=b.minY-.15&&(a.y??0)<=b.maxY
  :Math.hypot(a.x-site.x,a.z-site.z)<=site.radius&&Math.abs((a.y??0)-(site.y??0))<1.5;
}
export function objectiveInteraction(s:GameSnapshot,a:Actor):{kind:'rescue'|'wait'|'plant'|'defuse';label:string;hint:string;progress:number;targetId?:number}|null{
 if(a.health<=0||s.phase!=='playing'&&s.phase!=='planted')return null;
 if(s.mode==='hostageRescue'&&s.rescue&&a.faction==='ct'){
  const h=s.rescue.hostages.filter(h=>h.status!=='rescued'&&(h.leaderId===null||h.leaderId===a.id)&&objectiveReachable(a,h,2.2))
   .sort((p,q)=>(p.status==='waiting'?0:1)-(q.status==='waiting'?0:1)||Math.hypot(a.x-p.x,a.z-p.z)-Math.hypot(a.x-q.x,a.z-q.z))[0];
  return h?{kind:h.leaderId===a.id?'wait':'rescue',label:h.leaderId===a.id?'等待':'跟随',hint:h.leaderId===a.id?'按 E 让人质等待':'按 E 让人质跟随，护送至救援区',progress:0,targetId:h.id}:null;
 }
 if(s.mode!=='demolition')return null;
 if(a.faction==='t'&&a.hasBomb&&s.bomb.status==='carried'&&s.sites.some(site=>insideBombSite(a,site)))return {kind:'plant',label:'安放',hint:'按住 E 安放 C4 · 保持静止 3 秒',progress:s.bomb.planterId===a.id?s.bomb.plantProgress??0:0};
 if(a.faction==='ct'&&s.bomb.status==='planted'&&objectiveReachable(a,s.bomb,2.4))return {kind:'defuse',label:'拆除',hint:`按住 E 拆弹 · ${a.defuseKit?5:10} 秒`,progress:s.bomb.defuserId===a.id?s.bomb.progress:0};
 return null;
}
