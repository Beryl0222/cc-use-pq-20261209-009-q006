import {type Ingested} from "./intake.js";
import {compare} from "../tape/fields.js";
import {check} from "../tape/lines.js";

export function daily(input:Ingested,from:number,to:number){
  check(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from<to,"period",0,"时间段必须有效");
  const results=input.ledger.results().filter(r=>from<=r.header.started&&r.header.started<to);
  const groups=new Map<string,{bench:string;processed:number;eligible:number;overLimit:number;pending:number;void:number;energy:bigint;specimens:Set<string>}>();
  for(const run of results){
    const bench=run.header.bench;
    const row=groups.get(bench)??{bench,processed:0,eligible:0,overLimit:0,pending:0,void:0,energy:0n,specimens:new Set<string>()};
    row.processed++;
    row.specimens.add(run.header.specimen);
    if(run.state==="eligible"){
      row.eligible++;
      row.energy+=BigInt(run.mwms!);
    }else if(run.state==="over_limit"){
      row.overLimit++;
      row.energy+=BigInt(run.mwms!);
    }else if(run.state==="needs_review"){
      row.pending++;
    }else{
      row.void++;
    }
    groups.set(bench,row);
  }
  return {from,to,complete:input.error===null,rows:[...groups.values()].sort((a,b)=>compare(a.bench,b.bench))
    .map(r=>({...r,energy:r.energy.toString(),specimens:[...r.specimens].sort(compare)}))};
}

export function repeatability(input:Ingested,specimen:string,protocol:string){
  const trials=input.ledger.results().filter(result=>
    result.header.specimen===specimen&&result.header.protocol===protocol);
  check(trials.length,"repeat_empty",0,"未有此样品的有效登记试验");
  const cleared=trials.filter(result=>result.state==="eligible"||result.state==="over_limit");
  const waiting=trials.filter(result=>result.state==="needs_review").map(row=>row.header.run);
  const values=cleared.map(row=>({run:row.header.run,mwms:row.mwms!,receipt:row.end}));
  const sorted=values.map(row=>row.mwms).sort((a,b)=>a-b);
  const minimum=sorted[0]??null;
  const maximum=sorted.at(-1)??null;
  const total=sorted.reduce((n,value)=>n+BigInt(value),0n);
  const average=sorted.length?Number(total/BigInt(sorted.length)):null;
  const range=minimum===null||maximum===null?null:maximum-minimum;
  return {specimen,protocol,minimum,maximum,average,range,values,waiting,
    void:trials.filter(r=>r.state==="void").map(r=>r.header.run)};
}
