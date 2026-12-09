import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join} from "node:path";
import {configuration,full,idle,idleFile,temporary,put} from "./fixture.js";
const run=promisify(execFile);
await temporary(async root=>{
  const config=await put(root,"registry.json",JSON.stringify(configuration()));
  const input=await put(root,"measure.log",full());
  const params=["--registry",config,"--input",input];
  const command=async (name:string,width:number,extra:string[]=[])=>{
    const child=await run(process.execPath,["dist/src/cli.js",name,...params,"--chunk",String(width),...extra]);
    return JSON.parse(child.stdout);
  };
  const small=await command("intake",1);
  const large=await command("intake",8192);
  assert.deepEqual(small,large);
  assert.equal(large.received,3);
  const trial=await command("test",7,["--run","Trial1"]);
  assert.equal(trial.mwms,4000000);
  const idlePath=await put(root,"idle.json",idleFile(
    idle({id:"I1",phase:"Warm",from:0,to:4000,mw:50}),
    idle({id:"I2",phase:"Steady",from:4000,to:8000,mw:50,ticks:[4000,6000,8000]})));
  const idleParams=[...params,"--idle",idlePath];
  const withIdle=async (name:string,width:number,extra:string[]=[])=>{
    const child=await run(process.execPath,["dist/src/cli.js",name,...idleParams,"--chunk",String(width),...extra]);
    return JSON.parse(child.stdout);
  };
  const checked=await withIdle("idle-check",1,["--run","Trial1"]);
  assert.equal(checked.rawMwms,4000000);
  assert.deepEqual(checked.phases.map((p:{id:string;status:string;idleMwms:number|null;clampedMwms:number|null})=>
    [p.id,p.status,p.idleMwms,p.clampedMwms]),
  [["Warm","cleared",200000,1800000],["Steady","cleared",200000,1800000]]);
  const sliced=await withIdle("idle-segment",8192,["--run","Trial1","--from","0","--to","4000"]);
  assert.equal(sliced.rawMwms,2000000);
  assert.equal(sliced.idleMwms,200000);
  assert.equal(sliced.netMwms,1800000);
  assert.equal(sliced.complete,true);
  const request=await put(root,"evidence.json",JSON.stringify({lines:[trial.header.source,trial.end]}));
  const evidence=await command("evidence",4,["--request",request]);
  assert.equal(evidence.length,2);
  const reportPath=join(root,"report.json");
  const report=await command("publish",32768,["--label","合成审核","--output",reportPath]);
  const verify=await command("verify",1,["--report",reportPath]);
  assert.equal(verify.digest,report.digest);
  assert.equal(verify.rows,3);
  console.log(JSON.stringify({received:large.received,valid:verify.verified,rows:verify.rows,energy:trial.mwms,digest:verify.digest}));
});
