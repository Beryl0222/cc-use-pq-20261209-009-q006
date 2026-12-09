import {check} from "../tape/lines.js";
import {compare} from "../tape/fields.js";
import {type Result} from "../lab/ledger.js";
import {type Ingested} from "./intake.js";

function indexed(input:Ingested){
  return new Map(input.ledger.results().map(row=>[row.header.run,row]));
}

function phaseChanges(before:Result, after:Result){
  const a=new Map(before.phases.map(phase=>[phase.id,phase]));
  const b=new Map(after.phases.map(phase=>[phase.id,phase]));
  const phases=new Set([...a.keys(),...b.keys()]);
  const updates=[];
  for(const id of [...phases].sort(compare)){
    const x=a.get(id);
    const y=b.get(id);
    if(x?.mwms!==y?.mwms||x?.covered!==y?.covered){
      updates.push({phase:id,old:x?{energy:x.mwms,coverage:x.covered}:null,
        next:y?{energy:y.mwms,coverage:y.covered}:null});
    }
  }
  return updates;
}

export function changeLog(previous:Ingested,next:Ingested){
  check(!previous.error&&!next.error,"compare_partial",0,"只比较两份完整来件");
  check(previous.ledger.registry.fingerprint===next.ledger.registry.fingerprint,"compare_registry",0,"两次检查采用不同登记");
  const before=indexed(previous);
  const after=indexed(next);
  const ids=new Set([...before.keys(),...after.keys()]);
  const changes=[];
  for(const run of [...ids].sort(compare)){
    const a=before.get(run);
    const b=after.get(run);
    if(!a||!b){
      changes.push({run,kind:a?"missing":"added",old:a?.end??null,next:b?.end??null,phases:[]});
    }else if(a.end.sha256!==b.end.sha256){
      changes.push({run,kind:a.state===b.state?"revised":"changed_state",old:a.end,next:b.end,
        oldStatus:a.state,newStatus:b.state,phases:phaseChanges(a,b)});
    }
  }
  return {first:previous.sha256,second:next.sha256,changes};
}

export function queue(input:Ingested){
  const byCode=new Map<string,{code:string;runs:Set<string>;observations:number}>();
  for(const result of input.ledger.results()){
    if(result.state!=="needs_review") continue;
    for(const note of result.notes){
      const bucket=byCode.get(note.code)??{code:note.code,runs:new Set<string>(),observations:0};
      bucket.runs.add(result.header.run);
      bucket.observations++;
      byCode.set(note.code,bucket);
    }
  }
  return [...byCode.values()].sort((a,b)=>compare(a.code,b.code))
    .map(row=>({code:row.code,observations:row.observations,runs:[...row.runs].sort(compare)}));
}
