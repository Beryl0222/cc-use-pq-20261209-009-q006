import {type Header} from "../tape/transactions.js";
import {check,digest} from "../tape/lines.js";
import {compare,key,label,list,maxTick,number,object,unique} from "../tape/fields.js";

export interface Phase {
  id:string;
  from:number;
  to:number;
  minMc:number;
  maxMc:number;
  maxMwms:number;
}

export interface Protocol {
  id:string;
  phases:Phase[];
  maxGap:number;
  cap:number;
  minimumPoints:number;
}

export interface Instrument {
  id:string;
  stations:string[];
  capacityMw:number;
  ppm:number;
  biasMw:number;
  validFrom:number;
  validUntil:number;
}

export interface Sample {
  id:string;
  family:string;
  label:string;
  protocols:string[];
}

interface Bench {
  id:string;
  label:string;
  protocols:string[];
}

function identifiers(raw:unknown,size:number){
  return [...unique(list(raw,size).map(k=>key(k)),x=>x,"registry_duplicate").keys()].sort(compare);
}

function phase(raw:unknown):Phase{
  const row=object(raw,["id","from","to","minMc","maxMc","maxMwms"]);
  const from=number(row.from,0,maxTick);
  const minMc=number(row.minMc,-60_000,130_000);
  return {id:key(row.id),from,to:number(row.to,from+1,maxTick),minMc,
    maxMc:number(row.maxMc,minMc,130_000),maxMwms:number(row.maxMwms,1,1_000_000_000_000_000)};
}

function protocol(raw:unknown):Protocol{
  const row=object(raw,["id","phases","maxGap","cap","minimumPoints"]);
  const phases=list(row.phases,32).map(phase).sort((a,b)=>a.from-b.from);
  check(phases.length&&phases[0].from===0,"phase_start",0,"协议须覆盖从零开始的试验");
  unique(phases,f=>f.id,"phase_duplicate");
  for(let i=1;i<phases.length;i++){
    check(phases[i-1].to===phases[i].from,"phase_gap",0,"测量阶段须连续且互不重叠");
  }
  return {id:key(row.id),phases,maxGap:number(row.maxGap,1,3_600_000),
    cap:number(row.cap,1,1_000_000_000_000_000),minimumPoints:number(row.minimumPoints,2,8192)};
}

function meter(raw:unknown):Instrument{
  const row=object(raw,["id","stations","capacityMw","ppm","biasMw","validFrom","validUntil"]);
  const validFrom=number(row.validFrom,0,8_000_000_000_000);
  return {id:key(row.id),stations:identifiers(row.stations,100),capacityMw:number(row.capacityMw,1,2_000_000),
    ppm:number(row.ppm,800_000,1_200_000),biasMw:number(row.biasMw,-25_000,25_000),
    validFrom,validUntil:number(row.validUntil,validFrom+1,8_000_000_100_000)};
}

function sample(raw:unknown):Sample{
  const row=object(raw,["id","family","label","protocols"]);
  return {id:key(row.id),family:key(row.family),label:label(row.label),protocols:identifiers(row.protocols,32)};
}

function bench(raw:unknown):Bench{
  const row=object(raw,["id","label","protocols"]);
  return {id:key(row.id),label:label(row.label),protocols:identifiers(row.protocols,32)};
}

function sorted<T extends {id:string}>(map:Map<string,T>){
  return [...map.values()].sort((a,b)=>compare(a.id,b.id));
}

export class Registry {
  readonly lab:string;
  readonly fingerprint:string;
  private protocols:Map<string,Protocol>;
  private meters:Map<string,Instrument>;
  private samples:Map<string,Sample>;
  private benches:Map<string,Bench>;

  constructor(raw:unknown){
    const row=object(raw,["lab","protocols","meters","samples","benches"]);
    this.lab=key(row.lab);
    this.protocols=unique(list(row.protocols,64).map(protocol),p=>p.id,"protocol");
    this.meters=unique(list(row.meters,200).map(meter),m=>m.id,"meter");
    this.samples=unique(list(row.samples,1500).map(sample),s=>s.id,"sample");
    this.benches=unique(list(row.benches,100).map(bench),b=>b.id,"bench");
    check(this.protocols.size&&this.meters.size&&this.samples.size&&this.benches.size,
      "empty_registry",0,"登记须含完整的试验协议、设备、样品和试验台");
    for(const {protocols} of [...this.samples.values(),...this.benches.values()]){
      check(protocols.length&&protocols.every(p=>this.protocols.has(p)),"protocol_ref",0,"试验台或样品引用未知协议");
    }
    for(const instrument of this.meters.values()){
      check(instrument.stations.length&&instrument.stations.every(b=>this.benches.has(b)),"station_ref",0,"仪器引用未知试验台");
    }
    this.fingerprint=digest(JSON.stringify({lab:this.lab,protocols:sorted(this.protocols),
      meters:sorted(this.meters),samples:sorted(this.samples),benches:sorted(this.benches)}));
  }

  instrument(id:string){return this.meters.get(id);}

  authenticate(header:Header){
    const {bench,specimen,meter,protocol,started}=header;
    const at=header.source.from;
    const station=this.benches.get(bench);
    const device=this.meters.get(meter);
    const sample=this.samples.get(specimen);
    const method=this.protocols.get(protocol);
    check(station&&sample&&method,"identity",at,"试验引用未知区域、样品或协议");
    check(station.protocols.includes(protocol)&&sample.protocols.includes(protocol),
      "status",at,"此试验协议未对试验台和样品同时开放");
    check(device&&device.stations.includes(bench),"meter_station",at,"仪器未登记在此次试验台");
    check(device.validFrom<=started&&started<device.validUntil,"meter_date",at,"仪器在本次开跑日期无有效校准");
    return {station,sample,device,method};
  }

  roster(){
    return {lab:this.lab,protocols:sorted(this.protocols),samples:sorted(this.samples),
      meters:sorted(this.meters),benches:sorted(this.benches),fingerprint:this.fingerprint};
  }
}

export type Assignment=ReturnType<Registry["authenticate"]>;
