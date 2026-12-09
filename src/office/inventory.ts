import {type Ingested} from "./intake.js";
import {compare} from "../tape/fields.js";

export function rosterReview(input:Ingested){
  const registry=input.ledger.registry.roster();
  const runs=input.ledger.results();
  const samples=registry.samples.map(specimen=>{
    const tests=runs.filter(r=>r.header.specimen===specimen.id);
    const methods=specimen.protocols.map(protocol=>{
      const rows=tests.filter(r=>r.header.protocol===protocol);
      const final=rows.filter(r=>r.state==="eligible"||r.state==="over_limit");
      const valid=final.filter(r=>r.state==="eligible");
      return {protocol,completed:final.length,passing:valid.length,
        waiting:rows.filter(r=>r.state==="needs_review").map(r=>r.header.run),
        absent:!rows.length,void:rows.filter(r=>r.state==="void").map(r=>r.header.run),
        documents:final.map(r=>({run:r.header.run,receipt:r.end}))};
    });
    return {specimen:specimen.id,family:specimen.family,label:specimen.label,methods};
  });
  const benches=registry.benches.map(bench=>{
    const methods=bench.protocols.map(protocol=>({
      protocol,
      devices:registry.meters.filter(m=>m.stations.includes(bench.id)).map(m=>m.id).sort(compare),
      samples:registry.samples.filter(s=>s.protocols.includes(protocol)).map(s=>s.id).sort(compare),
      observed:runs.filter(row=>row.header.protocol===protocol&&row.header.bench===bench.id).map(row=>row.header.run)
    }));
    return {bench:bench.id,label:bench.label,methods};
  });
  return {lab:registry.lab,registry:registry.fingerprint,samples,benches};
}
