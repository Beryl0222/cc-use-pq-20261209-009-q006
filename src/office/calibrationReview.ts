import {type Ingested} from "./intake.js";
import {compare,number,key,object,list,unique} from "../tape/fields.js";
import {check} from "../tape/lines.js";

interface Reference {
  meter:string;
  run:string;
  point:number;
  nominal:number;
  tolerance:number;
}

export function references(raw:unknown){
  const row=object(raw,["checks"]);
  const values=list(row.checks,200).map(raw=>{
    const item=object(raw,["meter","run","point","nominal","tolerance"]);
    return {meter:key(item.meter),run:key(item.run),point:number(item.point,0,86_400_000),
      nominal:number(item.nominal,0,3_000_000),tolerance:number(item.tolerance,0,2_000_000)};
  });
  unique(values,r=>r.meter+"/"+r.run+"/"+r.point,"reference_repeat");
  return values;
}

export function reviewReference(input:Ingested,values:Reference[]){
  const checks=values.map(reference=>{
    const result=input.ledger.result(reference.run);
    check(result.header.meter===reference.meter,"reference_meter",0,"参考值与试验仪器不符");
    const readings=result.phases.flatMap(phase=>phase.intervals)
      .filter(interval=>interval.from<=reference.point&&reference.point<interval.to);
    check(readings.length<=1,"reference_interval",0,"重复计量区间");
    const value=readings[0];
    const deviation=value?value.mw-reference.nominal:null;
    return {reference,actual:value?.mw??null,delta:deviation,source:value?.source??null,
      status:deviation===null?"not_covered":Math.abs(deviation)>reference.tolerance?"outside":"within"};
  });
  const summary=new Map<string,{meter:string;within:number;outside:number;not_covered:number}>();
  for(const item of checks){
    const meter=item.reference.meter;
    const row=summary.get(meter)??{meter,within:0,outside:0,not_covered:0};
    switch(item.status){
      case "within":row.within++;break;
      case "outside":row.outside++;break;
      default:row.not_covered++;break;
    }
    summary.set(meter,row);
  }
  return {checks,meters:[...summary.values()].sort((a,b)=>compare(a.meter,b.meter))};
}

export function expired(input:Ingested,at:number){
  const registry=input.ledger.registry.roster();
  return registry.meters.map(device=>{
    const records=input.ledger.results().filter(row=>row.header.meter===device.id);
    const last=records.reduce<number|null>((previous,row)=>previous===null?row.header.started:Math.max(previous,row.header.started),null);
    return {device:device.id,lastTrial:last,validFrom:device.validFrom,validUntil:device.validUntil,
      status:at<device.validFrom?"not_started":at>=device.validUntil?"expired":"valid",
      waiting:records.filter(row=>row.state==="needs_review").map(row=>row.header.run)};
  });
}
