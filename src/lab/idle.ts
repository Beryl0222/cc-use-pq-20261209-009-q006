import {check,digest} from "../tape/lines.js";
import {key,list,maxTick,number,object,unique} from "../tape/fields.js";
import {type Note} from "./calibration.js";
import {correctedMw} from "./calibration.js";
import {type PhaseResult} from "./energy.js";
import {type Assignment,type Instrument,type Registry} from "./registry.js";
import {type Header} from "../tape/transactions.js";

/**
 * 空载测值使用自身绝对起始时刻和相对刻度，由 started 对齐到样机试验刻度。
 * from/to 是样机试验刻度中本条记录声明可解释的扣除段。
 */
export interface IdlePoint {
  tick:number;
  mw:number;
  mc:number;
}

export interface IdleRecord {
  id:string;
  run:string;
  phase:string;
  from:number;
  to:number;
  bench:string;
  meter:string;
  started:number;
  toleranceMw:number;
  points:IdlePoint[];
  signature:string;
}

export interface IdleSlice {
  record:string;
  from:number;
  to:number;
  mw:number;
  intervalMwms:number;
}

export interface IdlePhase {
  id:string;
  rawMwms:number;
  covered:number;
  idleMwms:number|null;
  netMwms:number|null;
  clampedMwms:number|null;
  toleranceMwms:number|null;
  status:"cleared"|"pending";
  reasons:string[];
  intervals:IdleSlice[];
}

export interface IdleRecordView {
  id:string;
  run:string;
  phase:string;
  status:"applied"|"duplicate"|"rejected";
  reasons:string[];
}

export interface IdleReport {
  enabled:true;
  phases:IdlePhase[];
  records:IdleRecordView[];
  rawMwms:number;
  idleMwms:number|null;
  netMwms:number|null;
  toleranceMwms:number|null;
}

function signature(record:Omit<IdleRecord,"signature">){
  return digest(JSON.stringify([record.run,record.phase,record.from,record.to,record.bench,record.meter,
    record.started,record.toleranceMw,record.points.map(p=>[p.tick,p.mw,p.mc])]));
}

/** 解析空载来件。结构错误拒绝整份来件；语义不相容留待逐阶段复核。 */
export function idleRecords(raw:unknown){
  const row=object(raw,["records"]);
  const values=list(row.records,400).map(raw=>{
    const item=object(raw,["id","run","phase","from","to","bench","meter","started","toleranceMw","points"]);
    const from=number(item.from,0,maxTick);
    const points=list(item.points,8192).map(raw=>{
      const point=object(raw,["tick","mw","mc"]);
      return {tick:number(point.tick,0,maxTick),mw:number(point.mw,0,2_000_000),
        mc:number(point.mc,-60_000,130_000)};
    });
    check(points.length>=2,"idle_points",0,"空载测量须含相邻两点");
    for(let i=1;i<points.length;i++){
      check(points[i].tick>points[i-1].tick,"idle_points",0,"空载测值刻度必须递增");
    }
    const value={id:key(item.id),run:key(item.run),phase:key(item.phase),from,
      to:number(item.to,from+1,maxTick),bench:key(item.bench),meter:key(item.meter),
      started:number(item.started,0,8_000_000_000_000),toleranceMw:number(item.toleranceMw,0,2_000_000),
      points};
    return {...value,signature:signature(value)};
  });
  unique(values,record=>record.id,"idle_duplicate");
  return values;
}

function reasonText(reason:string){
  switch(reason){
    case "idle_phase":return "空载记录引用未知阶段";
    case "idle_bench":return "空载记录不属于本试验台";
    case "idle_meter_station":return "空载仪表未登记在本试验台";
    case "idle_calibration":return "空载测量期间仪表校准无效";
    case "idle_meter_basis":return "空载仪表校准与样机测量不相容";
    case "idle_capacity":return "空载原始读数已到量程";
    case "idle_value":return "空载校准后功率为负";
    case "idle_environment":return "空载环境温度与本阶段条件不相容";
    case "idle_segment":return "声明的可扣除区间不在本阶段内";
    case "idle_coverage":return "空载测量未完整覆盖声明的扣除段";
    case "idle_ambiguous":return "存在两种均可能适用的空载记录";
    case "idle_missing":return "本阶段尚未收到可用的空载记录";
    case "idle_negative":return "扣除空载后的负值超出仪器允许误差";
    default:return "空载记录不能适用";
  }
}

function note(code:string,phase:string,from:number,message:string):Note{
  return {code,at:0,tick:from,message:message+"（阶段 "+phase+"）"};
}

/** 空载测值自身所在绝对时刻是否仍在校准有效期内。 */
function clockFits(meter:Instrument,record:IdleRecord){
  for(const point of record.points){
    const at=record.started+point.tick;
    if(!(meter.validFrom<=at&&at<meter.validUntil)) return false;
  }
  return true;
}

interface Checked {
  record:IdleRecord;
  meter:Instrument;
  /** 将样机试验刻度换算为记录自身刻度。 */
  shift:number;
}

type Inspection={reasons:string[];checked:Checked|null};

/** 检查一条记录能否用于某个阶段；reasons 为空表示可用。 */
function checkRecord(record:IdleRecord,assignment:Assignment,header:Header,registry:Registry,phaseId:string):Inspection{
  const phase=assignment.method.phases.find(value=>value.id===phaseId);
  if(!phase) return {reasons:["idle_phase"],checked:null};
  const reasons:string[]=[];
  if(record.bench!==assignment.station.id) reasons.push("idle_bench");
  if(record.from<phase.from||record.to>phase.to) reasons.push("idle_segment");
  const meter=registry.instrument(record.meter);
  if(!meter||!meter.stations.includes(assignment.station.id)) reasons.push("idle_meter_station");
  const shift=record.started-header.started;
  if(meter){
    if(!(meter.validFrom<=header.started&&header.started<meter.validUntil)||
      !clockFits(meter,record)) reasons.push("idle_calibration");
    if(meter.id!==assignment.device.id&&(meter.ppm!==assignment.device.ppm||meter.biasMw!==assignment.device.biasMw)){
      reasons.push("idle_meter_basis");
    }
    for(const point of record.points){
      if(point.mw>=meter.capacityMw) reasons.push("idle_capacity");
      if(correctedMw(point.mw,meter)<0) reasons.push("idle_value");
    }
  }
  // 声明的扣除段必须被空载测值左右两端包住，且跨度不超过规程允许。
  const localFrom=record.from-shift;
  const localTo=record.to-shift;
  if(record.points[0].tick>localFrom||record.points.at(-1)!.tick<localTo) reasons.push("idle_coverage");
  for(let i=1;i<record.points.length;i++){
    const a=record.points[i-1];
    const b=record.points[i];
    if(b.tick<=localFrom||a.tick>=localTo) continue;
    if(b.tick-a.tick>assignment.method.maxGap) reasons.push("idle_coverage");
    if(a.mc<phase.minMc||a.mc>phase.maxMc||b.mc<phase.minMc||b.mc>phase.maxMc){
      reasons.push("idle_environment");
    }
  }
  const uniqueReasons=[...new Set(reasons)];
  if(uniqueReasons.length||!meter) return {reasons:uniqueReasons.length?uniqueReasons:["idle_meter_station"],checked:null};
  return {reasons:[],checked:{record,meter,shift}};
}

/** 在空载自身刻度上按左端校准功率积分 [localFrom,localTo]。 */
export function idleIntegral(points:IdlePoint[],meter:Instrument,localFrom:number,localTo:number){
  const pieces=[];
  let energy=0;
  for(let i=1;i<points.length;i++){
    const lhs=points[i-1];
    const rhs=points[i];
    const from=Math.max(localFrom,lhs.tick);
    const to=Math.min(localTo,rhs.tick);
    if(from>=to) continue;
    const mw=correctedMw(lhs.mw,meter);
    energy+=mw*(to-from);
    pieces.push({from,to,mw});
  }
  return {energy,pieces};
}

interface Accepted {
  checked:Checked;
  duplicate:boolean;
}

function settlePhase(assignment:Assignment,header:Header,registry:Registry,phase:PhaseResult,records:IdleRecord[],
  views:IdleRecordView[]){
  const reasons:string[]=[];
  const accepted:Accepted[]=[];
  const seen=new Map<string,IdleRecord>();
  for(const record of records){
    if(record.phase!==phase.id) continue;
    const view:IdleRecordView={id:record.id,run:record.run,phase:record.phase,status:"rejected",reasons:[]};
    const result=checkRecord(record,assignment,header,registry,phase.id);
    if(!result.checked){
      view.reasons=result.reasons;
      reasons.push(...result.reasons);
      views.push(view);
      continue;
    }
    const prior=seen.get(record.signature);
    if(prior){
      view.status="duplicate";
      view.reasons=["idle_duplicate"];
      views.push(view);
      accepted.push({checked:{...result.checked,record:prior},duplicate:true});
      continue;
    }
    seen.set(record.signature,record);
    view.status="applied";
    views.push(view);
    accepted.push({checked:result.checked,duplicate:false});
  }
  if(!accepted.length) reasons.push("idle_missing");
  const chosen=accepted.filter(item=>!item.duplicate).map(item=>item.checked)
    .sort((a,b)=>a.record.from-b.record.from||a.record.to-b.record.to);
  // 两条声明段互相重叠时，无法判断应扣哪一条。
  for(let i=1;i<chosen.length;i++){
    if(chosen[i].record.from<chosen[i-1].record.to) reasons.push("idle_ambiguous");
  }
  // 必须无缝拼满整个阶段，未补来的区间保持待核。
  let cursor=phase.from;
  let gapAt=phase.from;
  for(const item of chosen){
    if(item.record.from>cursor) break;
    if(item.record.to>cursor){
      cursor=item.record.to;
      gapAt=cursor;
    }
  }
  if(cursor<phase.to) reasons.push("idle_missing");
  const groupReasons=[...new Set(reasons)];
  if(groupReasons.length){
    const at=cursor<phase.to?gapAt:phase.from;
    return {phase:{id:phase.id,rawMwms:phase.mwms,covered:phase.covered,idleMwms:null,netMwms:null,
      clampedMwms:null,toleranceMwms:null,status:"pending" as const,reasons:groupReasons,intervals:[]},
    notes:groupReasons.map(reason=>note(reason,phase.id,at,
      reason==="idle_coverage"?"空载测量未拼满本阶段，区间 "+at+"–"+phase.to+" 待补":reasonText(reason)))};
  }
  const intervals:IdleSlice[]=[];
  let idleMwms=0;
  let toleranceMwms=0;
  for(const row of phase.intervals){
    const item=chosen.find(value=>value.record.from<=row.from&&row.to<=value.record.to);
    if(!item) continue;
    const local=idleIntegral(item.record.points,item.meter,
      row.from-item.shift,row.to-item.shift);
    for(const piece of local.pieces){
      intervals.push({record:item.record.id,from:piece.from+item.shift,to:piece.to+item.shift,mw:piece.mw,
        intervalMwms:piece.mw*(piece.to-piece.from)});
    }
    idleMwms+=local.energy;
    toleranceMwms+=item.record.toleranceMw*(row.to-row.from);
  }
  const net=phase.mwms-idleMwms;
  if(net<0&&-net>toleranceMwms){
    return {phase:{id:phase.id,rawMwms:phase.mwms,covered:phase.covered,idleMwms,netMwms:net,
      clampedMwms:null,toleranceMwms,status:"pending" as const,reasons:["idle_negative"],intervals},
    notes:[note("idle_negative",phase.id,phase.from,
      "扣除空载后为负 "+net+" mW·ms，超出允许误差 "+toleranceMwms+"，留待复核")]};
  }
  const clamped=Math.max(0,net);
  const notes=net<0?[note("idle_negative_within_tolerance",phase.id,phase.from,
    "扣除空载后为负但在仪器精度范围内，按零计且不抵销其它阶段")]:[];
  return {phase:{id:phase.id,rawMwms:phase.mwms,covered:phase.covered,idleMwms,netMwms:net,
    clampedMwms:clamped,toleranceMwms,status:"cleared" as const,reasons:[],intervals},notes};
}

/**
 * 依据明确对应的空载记录结算各阶段。
 * 未收齐、重叠、或仪表/台架/环境不相容的阶段保持待核；
 * 微小负值按零计且不跨阶段抵销；超出允许误差的负值留待复核。
 */
export function settleIdle(assignment:Assignment,header:Header,phases:PhaseResult[],
  records:IdleRecord[],registry:Registry){
  const scope=records.filter(record=>record.run===header.run);
  const views:IdleRecordView[]=[];
  const idlePhases:IdlePhase[]=[];
  const notes:Note[]=[];
  for(const phase of phases){
    const settled=settlePhase(assignment,header,registry,phase,scope,views);
    idlePhases.push(settled.phase);
    notes.push(...settled.notes);
  }
  for(const record of scope){
    if(!assignment.method.phases.some(phase=>phase.id===record.phase)){
      views.push({id:record.id,run:record.run,phase:record.phase,status:"rejected",reasons:["idle_phase"]});
      notes.push(note("idle_phase",record.phase,0,reasonText("idle_phase")));
    }
  }
  const pending=idlePhases.some(phase=>phase.status==="pending");
  const cleared=idlePhases.filter(phase=>phase.status==="cleared");
  const rawMwms=idlePhases.reduce((sum,phase)=>sum+phase.rawMwms,0);
  const report:IdleReport={enabled:true,phases:idlePhases,records:views,rawMwms,
    idleMwms:pending?null:cleared.reduce((sum,phase)=>sum+(phase.idleMwms??0),0),
    netMwms:pending?null:cleared.reduce((sum,phase)=>sum+(phase.clampedMwms??0),0),
    toleranceMwms:pending?null:cleared.reduce((sum,phase)=>sum+(phase.toleranceMwms??0),0)};
  return {report,notes};
}

/**
 * 任意切分下同时复算原始、空载校正与净耗能。
 * 三者对区间长度均为线性，故重复或任意切分求和后判定一致；
 * 负值仅在整阶段范围内按允许误差处置，查询区间不加额外截断。
 */
export function idleSlice(phases:PhaseResult[],report:IdleReport,from:number,to:number){
  let rawMwms=0;
  let idleMwms=0;
  let covered=0;
  const raw=[];
  const idle=[];
  const verdicts=[];
  for(const phase of phases){
    const settled=report.phases.find(item=>item.id===phase.id);
    let phaseRaw=0;
    let phaseIdle=0;
    for(const row of phase.intervals){
      const a=Math.max(from,row.from);
      const b=Math.min(to,row.to);
      if(a<b){
        phaseRaw+=row.mw*(b-a);
        covered+=b-a;
        raw.push({phase:phase.id,from:a,to:b,mw:row.mw});
      }
    }
    for(const row of settled?.intervals??[]){
      const a=Math.max(from,row.from);
      const b=Math.min(to,row.to);
      if(a<b){
        phaseIdle+=row.mw*(b-a);
        idle.push({phase:phase.id,record:row.record,from:a,to:b,mw:row.mw});
      }
    }
    rawMwms+=phaseRaw;
    idleMwms+=phaseIdle;
    if(settled){
      // 部分区间只给出可加的原始/校正/净值；钳零只对整阶段有意义，不能铺到子区间。
      const partial=phaseRaw-phaseIdle;
      verdicts.push({phase:phase.id,status:settled.status,reasons:settled.reasons,
        rawMwms:phaseRaw,idleMwms:phaseIdle,netMwms:partial,
        clampedMwms:partial<0?null:partial,phaseClampedMwms:settled.clampedMwms});
    }
  }
  return {from,to,rawMwms,idleMwms,netMwms:rawMwms-idleMwms,covered,complete:covered===to-from,raw,idle,verdicts};
}
