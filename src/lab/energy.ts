import {type Corrected,type Note} from "./calibration.js";
import {type Phase,type Protocol} from "./registry.js";

export interface Slice {
  from:number;
  to:number;
  mw:number;
  mc:number;
  intervalMwms:number;
  source:Corrected["source"];
}

export interface PhaseResult {
  id:string;
  from:number;
  to:number;
  covered:number;
  mwms:number;
  cap:number;
  intervals:Slice[];
}

function finish(result:PhaseResult,notes:Note[]){
  if(result.covered!==result.to-result.from){
    notes.push({code:"missing_coverage",at:0,tick:result.from,message:"本阶段缺少可用计量跨度"});
  }
  if(result.mwms>result.cap){
    notes.push({code:"phase_limit",at:0,tick:result.from,message:"此阶段累计电量超过协议限值"});
  }
}

function fresh(phase:Phase):PhaseResult{
  return {id:phase.id,from:phase.from,to:phase.to,covered:0,mwms:0,cap:phase.maxMwms,intervals:[]};
}

function add(result:PhaseResult, phase:Phase, lhs:Corrected, rhs:Corrected, maxGap:number, notes:Note[]){
  const from=Math.max(lhs.tick,phase.from);
  const to=Math.min(rhs.tick,phase.to);
  if(to<=from) return;
  if(rhs.tick-lhs.tick>maxGap){
    notes.push({code:"gap",at:lhs.source.from,tick:from,message:"相邻读数之间缺少可承认的计量覆盖"});
    return;
  }
  if(lhs.mc<phase.minMc||lhs.mc>phase.maxMc||rhs.mc<phase.minMc||rhs.mc>phase.maxMc){
    notes.push({code:"temperature",at:lhs.source.from,tick:from,message:"相邻测值未同时落入本阶段温度范围"});
    return;
  }
  const intervalMwms=lhs.mw*(to-from);
  result.covered+=to-from;
  result.mwms+=intervalMwms;
  result.intervals.push({from,to,mw:lhs.mw,mc:lhs.mc,intervalMwms,source:lhs.source});
}

export function integrate(windows:Corrected[][], method:Protocol){
  const phases=method.phases.map(fresh);
  const notes:Note[]=[];
  for(const points of windows){
    let phaseIndex=0;
    for(let i=1;i<points.length;i++){
      const lhs=points[i-1];
      const rhs=points[i];
      while(phaseIndex<phases.length&&phases[phaseIndex].to<=lhs.tick) phaseIndex++;
      for(let j=phaseIndex;j<phases.length&&phases[j].from<rhs.tick;j++){
        add(phases[j],method.phases[j],lhs,rhs,method.maxGap,notes);
      }
    }
  }
  for(const result of phases) finish(result,notes);
  const mwms=phases.reduce((sum,p)=>sum+p.mwms,0);
  if(windows.reduce((total,points)=>total+points.length,0)<method.minimumPoints){
    notes.push({code:"point_minimum",at:0,tick:null,message:"有效读数少于规程规定"});
  }
  if(mwms>method.cap){
    notes.push({code:"total_limit",at:0,tick:null,message:"总电量超过整次试验限值"});
  }
  return {phases,mwms,notes,powerUnit:"mW",durationUnit:"ms",energyUnit:"mW·ms"};
}

export function locateEnergy(phases:PhaseResult[],from:number,to:number){
  const matching=[];
  let energy=0;
  for(const phase of phases){
    if(phase.from>=to||phase.to<=from) continue;
    for(const row of phase.intervals){
      const a=Math.max(from,row.from);
      const b=Math.min(to,row.to);
      if(a<b){
        energy+=(b-a)*row.mw;
        matching.push({phase:phase.id,from:a,to:b,mw:row.mw,source:row.source});
      }
    }
  }
  return {from,to,energy,matching};
}
