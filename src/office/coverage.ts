import {type Source} from "../tape/lines.js";
import {compare} from "../tape/fields.js";
import {type Result} from "../lab/ledger.js";
import {type Ingested} from "./intake.js";

export function missing(result:Result){
  return result.phases.map(phase=>{
    const gaps=[];
    let current=phase.from;
    let previous:Source|null=null;
    for(const range of phase.intervals){
      if(current<range.from){
        gaps.push({from:current,to:range.from,before:previous,after:range.source});
      }
      current=range.to;
      previous=range.source;
    }
    if(current<phase.to){
      gaps.push({from:current,to:phase.to,before:previous,after:null});
    }
    return {phase:phase.id,gaps,covered:phase.covered,required:phase.to-phase.from,
      first:phase.intervals[0]?.source??null,last:phase.intervals.at(-1)?.source??null};
  });
}

export function meterUse(input:Ingested){
  const configured=input.ledger.registry.roster().meters;
  const work=new Map<string,Result[]>();
  for(const result of input.ledger.results()){
    const meter=result.header.meter;
    const values=work.get(meter)??[];
    values.push(result);
    work.set(meter,values);
  }
  return configured.map(meter=>{
    const trials=work.get(meter.id)??[];
    const faults=trials.flatMap(row=>row.notes.filter(n=>n.code==="sensor_range"||n.code==="calibration_ended")
      .map(n=>({run:row.header.run,bench:row.header.bench,tick:n.tick,code:n.code,position:n.at})));
    const data=trials.filter(row=>row.bounds!==null);
    return {meter:meter.id,capacityMw:meter.capacityMw,stationCount:meter.stations.length,trials:trials.length,faults,
      smallestMw:data.length?Math.min(...data.map(row=>row.bounds!.minPower)):null,
      largestMw:data.length?Math.max(...data.map(row=>row.bounds!.maxPower)):null,
      validFrom:meter.validFrom,validUntil:meter.validUntil};
  });
}

export function familyReport(input:Ingested){
  const report=new Map<string,{family:string;samples:Set<string>;accepted:string[];rejected:string[];missing:string[]}>();
  for(const result of input.ledger.results()){
    const family=result.family;
    const row=report.get(family)??{family,samples:new Set<string>(),accepted:[],rejected:[],missing:[]};
    row.samples.add(result.header.specimen);
    if(result.state==="eligible"){
      row.accepted.push(result.header.run);
    }else if(result.state==="over_limit"){
      row.rejected.push(result.header.run);
    }else if(result.state==="needs_review"){
      row.missing.push(result.header.run);
    }
    report.set(family,row);
  }
  return [...report.values()].sort((a,b)=>compare(a.family,b.family)).map(row=>({...row,samples:[...row.samples].sort(compare)}));
}
