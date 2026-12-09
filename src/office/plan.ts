import {check,digest} from "../tape/lines.js";
import {compare,hex,key,label,list,object,unique} from "../tape/fields.js";
import {type Ingested} from "./intake.js";

interface Expected {
  run:string;
  specimen:string;
  bench:string;
  protocol:string;
}

export function plan(raw:unknown){
  const row=object(raw,["name","runs"]);
  const runs=list(row.runs,1200).map(raw=>{
    const value=object(raw,["run","specimen","bench","protocol"]);
    return {run:key(value.run),specimen:key(value.specimen),bench:key(value.bench),protocol:key(value.protocol)};
  });
  check(runs.length,"plan_empty",0,"试验计划中没有项目");
  unique(runs,r=>r.run,"plan_repeat");
  return {name:label(row.name),runs:runs.sort((a,b)=>compare(a.run,b.run))};
}

function difference(a:Expected,b:Expected){
  const result=[];
  if(a.specimen!==b.specimen) result.push("specimen");
  if(a.bench!==b.bench) result.push("bench");
  if(a.protocol!==b.protocol) result.push("protocol");
  return result;
}

export function inspect(input:Ingested,expected:ReturnType<typeof plan>){
  const roster=input.ledger.registry.roster();
  const benches=new Map(roster.benches.map(row=>[row.id,row]));
  const samples=new Map(roster.samples.map(row=>[row.id,row]));
  for(const row of expected.runs){
    check(benches.get(row.bench)?.protocols.includes(row.protocol)&&samples.get(row.specimen)?.protocols.includes(row.protocol),
      "plan_scope",0,"计划引用未登记在此试验台的样品或方案");
  }
  const pending=new Map(expected.runs.map(row=>[row.run,row]));
  const records=[];
  for(const result of input.ledger.results()){
    const {run,specimen,bench,protocol}=result.header;
    const given=pending.get(run);
    const changes=given?difference(given,{run,specimen,bench,protocol}):["unplanned"];
    if(result.state==="void") changes.push("void");
    if(result.state==="needs_review") changes.push("needs_review");
    records.push({run,expected:given??null,actual:{run,specimen,bench,protocol,state:result.state,receipt:result.end},changes});
    pending.delete(run);
  }
  for(const item of pending.values()){
    records.push({run:item.run,expected:item,actual:null,changes:["missing"]});
  }
  records.sort((a,b)=>compare(a.run,b.run));
  return {name:expected.name,complete:!input.error&&records.every(row=>!row.changes.length),records};
}

export function closePlan(input:Ingested,expected:ReturnType<typeof plan>){
  const report=inspect(input,expected);
  check(report.complete,"plan_pending",0,"试验计划与实收材料尚有差异");
  const signed={schema:1,lab:input.ledger.registry.lab,registry:input.ledger.registry.fingerprint,
    input:input.sha256,plan:digest(JSON.stringify(expected)),...report};
  return {...signed,digest:digest(JSON.stringify(signed))};
}

export function verifyPlan(input:Ingested,expected:ReturnType<typeof plan>,raw:unknown){
  const row=object(raw,["schema","lab","registry","input","plan","name","complete","records","digest"]);
  const official=closePlan(input,expected);
  check(row.digest===hex(row.digest)&&JSON.stringify(official)===JSON.stringify(row),"plan_proof",0,"计划核定回执不能复算");
  return {verified:true,count:official.records.length,digest:official.digest};
}
