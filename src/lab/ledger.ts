import {check,digest,type Source} from "../tape/lines.js";
import {compare} from "../tape/fields.js";
import {type Header,type Transaction} from "../tape/transactions.js";
import {type Registry} from "./registry.js";
import {calibrate,spread,type Note,type Corrected} from "./calibration.js";
import {integrate,type PhaseResult} from "./energy.js";
import {settleIdle,type IdleRecord,type IdleReport} from "./idle.js";

export interface Result {
  header:Header;
  state:"eligible"|"over_limit"|"needs_review"|"void";
  end:Source;
  lines:Source[];
  phases:PhaseResult[];
  notes:Note[];
  mwms:number|null;
  rawPoints:number;
  acceptedPoints:number;
  bounds:ReturnType<typeof spread>;
  family:string;
  specimenLabel:string;
  /** 原始耗能指纹，供空载重算后仍能核对同一份样机材料。 */
  basis:string|null;
  idle:IdleReport|null;
}

export interface Receipt {
  run:string;
  bench:string;
  seq:number;
  status:"accepted"|"duplicate"|"void";
  from:number;
  to:number;
  source:Source;
  original:Source;
}

function build(packet:Transaction,registry:Registry,idle:IdleRecord[]|null):Result{
  const {header,points,comments,end}=packet;
  const assignment=registry.authenticate(header);
  const base={header,end,lines:[header.source,...points.map(p=>p.source),...comments.map(c=>c.source),end]
    .sort((a,b)=>a.from-b.from),rawPoints:points.length, family:assignment.sample.family,
    specimenLabel:assignment.sample.label};
  if(packet.state==="void"){
    return {...base,state:"void",phases:[],notes:[],mwms:null,acceptedPoints:0,bounds:null,basis:null,idle:null};
  }
  const {values,notes:calibrationNotes}=calibrate(packet,assignment);
  const blocked=new Set(calibrationNotes.map(note=>note.tick));
  // Keep invalid observations as boundaries. A measurement on either side is
  // insufficient to infer the power during an excluded stretch.
  const windows:Corrected[][]=[[]];
  let remaining=0;
  for(const point of points){
    if(blocked.has(point.tick)){
      if(windows.at(-1)!.length) windows.push([]);
    }else{
      windows.at(-1)!.push(values[remaining++]);
    }
  }
  const accounted=integrate(windows,assignment.method);
  const {phases,mwms:energy}=accounted;
  const notes=[...calibrationNotes,...accounted.notes];
  const basis=digest(JSON.stringify([packet.semantic,energy,phases.map(p=>[p.id,p.covered,p.mwms])]));
  if(!idle){
    const state=notes.some(note=>note.code!=="total_limit"&&note.code!=="phase_limit")?
      "needs_review":notes.length?"over_limit":"eligible";
    return {...base,state,phases,notes,mwms:energy,acceptedPoints:values.length,bounds:spread(values),
      basis,idle:null};
  }
  const settled=settleIdle(assignment,header,phases,idle,registry);
  const combined=[...calibrationNotes,...accounted.notes,...settled.notes];
  const pending=settled.report.phases.some(phase=>phase.status==="pending");
  // 判定以扣除空载后的净耗能为准；原始阶段限值仅作诊断保留，不能单凭夹具功耗定案。
  const perPhase=settled.report.phases.some(phase=>{
    const spec=assignment.method.phases.find(item=>item.id===phase.id)!;
    return phase.status==="cleared"&&(phase.clampedMwms??0)>spec.maxMwms;
  });
  const total=settled.report.netMwms!==null&&settled.report.netMwms>assignment.method.cap;
  const blocking=combined.some(note=>note.code!=="total_limit"&&note.code!=="phase_limit"&&
    note.code!=="idle_negative_within_tolerance");
  const state=pending||blocking?"needs_review":perPhase||total?"over_limit":"eligible";
  return {...base,state,phases,notes:combined,mwms:settled.report.netMwms,
    acceptedPoints:values.length,bounds:spread(values),basis,idle:settled.report};
}

export class Ledger {
  private readonly byRun=new Map<string,{semantic:string;result:Result}>();
  private readonly byBench=new Map<string,{sequence:number;start:number}>();
  private readonly receipts:Receipt[]=[];
  private readonly indexedLines=new Map<number,Source>();
  private points=0;
  private idle:IdleRecord[]|null=null;
  private readonly packets=new Map<string,Transaction>();

  constructor(readonly registry:Registry){}

  /** 挂载空载来件后重算，原始样机材料和阶段结构保持不变。 */
  attachIdle(records:IdleRecord[]){
    check(records.length,"idle_empty",0,"空载来件中没有记录");
    this.idle=records;
    for(const [run,{semantic}] of this.byRun){
      const packet=this.packets.get(run);
      if(packet&&packet.state!=="void") this.byRun.set(run,{semantic,result:build(packet,this.registry,this.idle)});
    }
  }

  idleRecords(){return this.idle;}

  submit(packet:Transaction){
    const {run,bench,seq,started,source}=packet.header;
    check(this.receipts.length<1500,"run_limit",source.from,"单份来件包含过多试验");
    const prior=this.byRun.get(run);
    if(prior){
      check(prior.semantic===packet.semantic,"run_conflict",source.from,"同编号试验与此前记录不同");
      const original=prior.result.header.source;
      this.receipts.push({run,bench,seq,status:"duplicate",from:source.from,to:packet.end.to,source,original});
      this.indexedLines.set(source.from,source);
      return;
    }
    const last=this.byBench.get(bench);
    check(seq===(last?.sequence??0)+1&&(!last||last.start<=started),"run_sequence",source.from,"试验台编号或时间不连续");
    check(this.points+packet.points.length<=65_536,"point_total",source.from,"来件读数超过总容量");
    const result=build(packet,this.registry,this.idle);
    this.byRun.set(run,{semantic:packet.semantic,result});
    this.packets.set(run,packet);
    this.byBench.set(bench,{sequence:seq,start:started});
    this.receipts.push({run,bench,seq,status:result.state==="void"?"void":"accepted",from:source.from,
      to:packet.end.to,source,original:source});
    this.points+=packet.points.length;
    for(const item of result.lines) this.indexedLines.set(item.from,item);
  }

  results(){
    return [...this.byRun.values()].map(row=>row.result)
      .sort((a,b)=>compare(a.header.bench,b.header.bench)||a.header.seq-b.header.seq);
  }

  result(id:string){
    const known=this.byRun.get(id)?.result;
    check(known,"run_unknown",0,"没有已受理的此项试验");
    return known;
  }

  history(){return [...this.receipts];}
  source(from:number){return this.indexedLines.get(from);}
}
