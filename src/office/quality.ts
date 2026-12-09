import {type Ingested} from "./intake.js";
import {compare,key,list,number,object,unique} from "../tape/fields.js";
import {check,type Source} from "../tape/lines.js";

interface Demand {
  run:string;
  phase:string;
  from:number;
  to:number;
}

export function demands(raw:unknown){
  const row=object(raw,["demands"]);
  const selections=list(row.demands,200).map(raw=>{
    const item=object(raw,["run","phase","from","to"]);
    const from=number(item.from,0,86_400_000);
    return {run:key(item.run),phase:key(item.phase),from,to:number(item.to,from+1,86_400_000)};
  });
  unique(selections,r=>[r.run,r.phase,r.from,r.to].join("/"),"demand_repeat");
  return selections;
}

export function windows(input:Ingested,values:Demand[]){
  return values.map(selection=>{
    const result=input.ledger.result(selection.run);
    check(result.state!=="void","quality_void",0,"作废的试验没有可审查样本");
    const {from,to,phase:id}=selection;
    const phase=result.phases.find(value=>value.id===id);
    check(phase&&phase.from<=from&&to<=phase.to,"quality_range",0,"核对区间须在登记阶段内");
    const supply=new Map<number,Source>();
    let covered=0;
    let energy=0;
    let maxPower:number|null=null;
    let minPower:number|null=null;
    let weightedTemperature=0;
    for(const item of phase.intervals){
      const start=Math.max(item.from,from);
      const finish=Math.min(item.to,to);
      if(start>=finish) continue;
      const width=finish-start;
      covered+=width;
      energy+=item.mw*width;
      weightedTemperature+=item.mc*width;
      maxPower=maxPower===null?item.mw:Math.max(maxPower,item.mw);
      minPower=minPower===null?item.mw:Math.min(minPower,item.mw);
      supply.set(item.source.from,item.source);
    }
    return {selection,sourceState:result.state,covered,complete:covered===to-from,
      energy,minimumMw:minPower,maximumMw:maxPower,
      temperature:covered?Math.round(weightedTemperature/covered):null,sources:[...supply.values()].sort((a,b)=>a.from-b.from)};
  });
}

export function compliance(input:Ingested){
  const efficiencies=[];
  for(const protocol of input.ledger.registry.roster().protocols){
    const rows=input.ledger.results().filter(result=>result.header.protocol===protocol.id&&result.state!=="void");
    const ranges=protocol.phases.map(phase=>{
      const trials=rows.flatMap(row=>{
        const result=row.phases.find(p=>p.id===phase.id);
        if(!result) return [];
        return [{run:row.header.run,covered:result.covered,mwms:result.mwms,receipt:row.end}];
      });
      const complete=trials.filter(t=>t.covered===phase.to-phase.from);
      const partial=trials.filter(t=>t.covered!==phase.to-phase.from);
      const low=complete.filter(t=>t.mwms<=phase.maxMwms).map(t=>t.run);
      const high=complete.filter(t=>t.mwms>phase.maxMwms).map(t=>t.run);
      return {phase:phase.id,complete:complete.length,partial:partial.map(r=>r.run),withinLimit:low,overLimit:high,
        maximum:complete.length?Math.max(...complete.map(t=>t.mwms)):null,
        minimum:complete.length?Math.min(...complete.map(t=>t.mwms)):null};
    });
    efficiencies.push({protocol:protocol.id,trials:rows.length,ranges});
  }
  return efficiencies.sort((a,b)=>compare(a.protocol,b.protocol));
}
