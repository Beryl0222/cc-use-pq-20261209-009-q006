import {digest,check} from "../tape/lines.js";
import {compare,key,label,number,object} from "../tape/fields.js";
import {type Result} from "../lab/ledger.js";
import {locateEnergy} from "../lab/energy.js";
import {idleSlice} from "../lab/idle.js";
import {type Ingested} from "./intake.js";

export interface Scope {
  family:string|null;
  protocol:string|null;
  label:string;
}

export function scope(raw:unknown):Scope{
  const row=object(raw,["family","protocol","label"]);
  const {family,protocol}=row;
  return {family:family===null?null:key(family),protocol:protocol===null?null:key(protocol),label:label(row.label)};
}

export function summary(source:Ingested){
  const states={eligible:0,over_limit:0,needs_review:0,void:0};
  const receipts=source.ledger.history();
  for(const result of source.ledger.results()) states[result.state]++;
  return {lab:source.ledger.registry.lab,input:{bytes:source.bytes,parsed:source.parsed,sha256:source.sha256,peakLine:source.peakLine,error:source.error},
    received:receipts.length,retransmissions:receipts.filter(row=>row.status==="duplicate").length,states};
}

function publicRow(r:Result){
  const {bench,run,specimen,protocol,started,meter}=r.header;
  const idle=r.idle?{enabled:true as const,rawMwms:r.idle.rawMwms,idleMwms:r.idle.idleMwms,
    netMwms:r.idle.netMwms,toleranceMwms:r.idle.toleranceMwms,records:r.idle.records,
    phases:r.idle.phases.map(p=>({phase:p.id,status:p.status,reasons:p.reasons,rawMwms:p.rawMwms,
      idleMwms:p.idleMwms,netMwms:p.netMwms,clampedMwms:p.clampedMwms,toleranceMwms:p.toleranceMwms,
      intervals:p.intervals}))}:{enabled:false as const,rawMwms:null,idleMwms:null,netMwms:null,
    toleranceMwms:null,records:[],phases:[]};
  return {bench,run,specimen,protocol,started,meter,label:r.specimenLabel,family:r.family,
    state:r.state,mwms:r.mwms,acceptedPoints:r.acceptedPoints,basis:r.basis,
    receipt:r.end,phases:r.phases.map(p=>({phase:p.id,covered:p.covered,required:p.to-p.from,mwms:p.mwms,limit:p.cap})),
    idle,notes:r.notes};
}

export function preview(input:Ingested,filter:Scope){
  const registry=input.ledger.registry.roster();
  check(!filter.family||registry.samples.some(sample=>sample.family===filter.family),"family",0,"没有该样品类别");
  check(!filter.protocol||registry.protocols.some(p=>p.id===filter.protocol),"protocol",0,"没有该协议");
  const rows=input.ledger.results().filter(r=>
    (!filter.family||r.family===filter.family)&&(!filter.protocol||r.header.protocol===filter.protocol));
  return {filter,rows:rows.map(publicRow),ready:rows.length>0&&!input.error&&!rows.some(row=>row.state==="needs_review")};
}

export function publish(input:Ingested,filter:Scope){
  const current=preview(input,filter);
  check(!input.error,"input_partial",input.parsed,"残缺的来件不能出具试验报告");
  check(current.ready,"review_pending",0,"尚无试验或部分结果待复核");
  const output={version:1,registry:input.ledger.registry.fingerprint,tape:{bytes:input.bytes,sha256:input.sha256},...current};
  return {...output,digest:digest(JSON.stringify(output))};
}

export function verify(input:Ingested,raw:unknown){
  const supplied=object(raw,["version","registry","tape","filter","rows","ready","digest"]);
  const tape=object(supplied.tape,["bytes","sha256"]);
  check(tape.bytes===input.bytes&&tape.sha256===input.sha256,"input_identity",0,"原始来件与报告不同");
  check(supplied.registry===input.ledger.registry.fingerprint,"registry_identity",0,"报告采用不同登记");
  const rebuilt=publish(input,scope(supplied.filter));
  check(rebuilt.digest===supplied.digest&&JSON.stringify(rebuilt)===JSON.stringify(supplied),
    "certificate",0,"报告内容不能由原件复算");
  return {verified:true,rows:rebuilt.rows.length,digest:rebuilt.digest};
}

export function segment(result:Result,from:number,to:number){
  check(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&to>from,"interval",0,"选择合法计量区间");
  const values=locateEnergy(result.phases,from,to);
  const covered=values.matching.reduce((n,r)=>n+r.to-r.from,0);
  return {...values,covered,complete:covered===to-from,state:result.state};
}

/** 同时给出原始耗能、空载校正区间与净耗能；重复或任意切分求和结果相同。 */
export function idleSegment(result:Result,from:number,to:number){
  check(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&to>from,"interval",0,"选择合法计量区间");
  return idleSlice(result.phases,result.idle!,from,to);
}

export function page(input:Ingested,start:number,cap:number,bench?:string){
  number(start,0,input.bytes);
  number(cap,1,100);
  const all=input.ledger.history().filter(row=>row.from>=start&&(!bench||row.bench===bench));
  return {items:all.slice(0,cap),next:all[cap]?.from??null};
}

export function benchReport(input:Ingested){
  const index=new Map<string,{bench:string;eligible:number;over_limit:number;needs_review:number;void:number;last:number}>();
  for(const result of input.ledger.results()){
    const bench=result.header.bench;
    const row=index.get(bench)??{bench,eligible:0,over_limit:0,needs_review:0,void:0,last:0};
    row[result.state]++;
    row.last=Math.max(row.last,result.header.seq);
    index.set(bench,row);
  }
  return [...index.values()].sort((a,b)=>compare(a.bench,b.bench));
}
