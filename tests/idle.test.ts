import test from "node:test";
import assert from "node:assert/strict";
import {Registry} from "../src/lab/registry.js";
import {Ledger} from "../src/lab/ledger.js";
import {idleRecords,idleSlice} from "../src/lab/idle.js";
import {Batches} from "../src/tape/transactions.js";
import {LineReader} from "../src/tape/lines.js";
import {ingest} from "../src/office/intake.js";
import {idleSegment,preview,publish,verify} from "../src/office/reports.js";
import {configuration,registry,trial,points,header,selected,temporary,put,idle,idleFile} from "./fixture.js";

function submit(data:Buffer,model=registry(),ledger=new Ledger(model),records:object[]|null=null){
  if(records) ledger.attachIdle(idleRecords({records}));
  const reader=new LineReader();
  const batches=new Batches(packet=>ledger.submit(packet));
  reader.push(data,line=>batches.push(line));
  reader.finish();
  batches.finish(reader.position);
  return ledger;
}

/** 两个阶段均给出 50 mW 空载，声明各自的完整区间。 */
function complete(){
  return [
    idle({id:"I1",phase:"Warm",from:0,to:4000,mw:50}),
    idle({id:"I2",phase:"Steady",from:4000,to:8000,mw:50,ticks:[4000,6000,8000]})
  ];
}

test("空载按相同条件逐阶段扣除，报告同时给出原始、校正与净耗能",()=>{
  const ledger=submit(trial(),registry(),new Ledger(registry()),complete());
  const result=ledger.result("Trial1");
  assert.equal(result.state,"eligible");
  assert.equal(result.idle?.rawMwms,4_000_000);
  assert.equal(result.idle?.idleMwms,400_000);
  assert.equal(result.idle?.netMwms,3_600_000);
  assert.equal(result.mwms,3_600_000);
  assert.deepEqual(result.idle?.phases.map(p=>[p.id,p.status,p.rawMwms,p.idleMwms,p.clampedMwms]),
    [["Warm","cleared",2_000_000,200_000,1_800_000],["Steady","cleared",2_000_000,200_000,1_800_000]]);
  // 未挂空载时同一份样机材料的原始耗能仍是 four million，原始身份不变。
  const plain=submit(trial());
  assert.equal(plain.result("Trial1").mwms,4_000_000);
  assert.equal(result.basis,plain.result("Trial1").basis);
});

test("空载测值用相同仪表校准计入，不能用未校准的原始读数",()=>{
  const raw=configuration();
  raw.meters[0].biasMw=100;
  const result=submit(trial(),new Registry(raw),new Ledger(new Registry(raw)),complete()).result("Trial1");
  // 样机读数 500 校准为 600，空载 50 同样校准为 150，每阶段扣 150*4000。
  assert.equal(result.idle?.phases[0].idleMwms,600_000);
  assert.equal(result.idle?.phases[1].idleMwms,600_000);
  assert.equal(result.idle?.rawMwms,4_800_000);
  assert.equal(result.mwms,3_600_000);
});

test("另一支仪器若校准基准不同则不能混用，但同基准可办校准",()=>{
  const base=configuration();
  base.meters.push({id:"MeterC",stations:["BenchA"],capacityMw:10_000,ppm:1_000_000,biasMw:0,
    validFrom:0,validUntil:100_000});
  const same=submit(trial(),new Registry(base),new Ledger(new Registry(base)),
    [idle({id:"I9",meter:"MeterC",mw:50}),complete()[1]]).result("Trial1");
  assert.equal(same.state,"eligible");
  assert.equal(same.idle?.netMwms,3_600_000);
  const differing=configuration();
  differing.meters.push({id:"MeterC",stations:["BenchA"],capacityMw:10_000,ppm:1_100_000,biasMw:0,
    validFrom:0,validUntil:100_000});
  const mixed=submit(trial(),new Registry(differing),new Ledger(new Registry(differing)),
    [idle({id:"I9",meter:"MeterC",mw:50}),complete()[1]]).result("Trial1");
  assert.equal(mixed.state,"needs_review");
  assert.ok(mixed.notes.some(n=>n.code==="idle_meter_basis"));
});

test("台架、环境与声明区间必须与样机测量相容",()=>{
  const wrongBench=submit(trial(),registry(),new Ledger(registry()),
    [idle({id:"I1",bench:"BenchB"}),complete()[1]]).result("Trial1");
  assert.equal(wrongBench.state,"needs_review");
  assert.ok(wrongBench.notes.some(n=>n.code==="idle_bench"));
  const hot=idle({id:"I1"});
  hot.points[1].mc=31000;
  const mismatch=submit(trial(),registry(),new Ledger(registry()),[hot,complete()[1]]).result("Trial1");
  assert.equal(mismatch.state,"needs_review");
  assert.ok(mismatch.notes.some(n=>n.code==="idle_environment"));
  const outside=submit(trial(),registry(),new Ledger(registry()),
    [idle({id:"I1",to:4500}),complete()[1]]).result("Trial1");
  assert.equal(outside.state,"needs_review");
  assert.ok(outside.notes.some(n=>n.code==="idle_segment"));
});

test("空载自身测量也必须处在仪表校准有效期内",()=>{
  const raw=configuration();
  raw.meters[0].validUntil=6000;
  // 样机在 1000 开跑有效，但空载测值延伸到绝对 1000+8000=9000，已过期。
  const result=submit(trial(),new Registry(raw),new Ledger(new Registry(raw)),complete()).result("Trial1");
  assert.equal(result.state,"needs_review");
  assert.ok(result.notes.some(n=>n.code==="idle_calibration"));
});

test("尚未收齐空载的其它阶段保持待核",()=>{
  const result=submit(trial(),registry(),new Ledger(registry()),[complete()[0]]).result("Trial1");
  assert.equal(result.state,"needs_review");
  assert.equal(result.idle?.phases[0].status,"cleared");
  assert.equal(result.idle?.phases[0].clampedMwms,1_800_000);
  assert.equal(result.idle?.phases[1].status,"pending");
  assert.ok(result.idle?.phases[1].reasons.includes("idle_missing"));
  assert.equal(result.idle?.netMwms,null);
  assert.equal(result.mwms,null);
  assert.equal(result.idle?.rawMwms,4_000_000);
});

test("两种均可能适用的空载记录保持待核，重复收件不算冲突",()=>{
  const overlap=submit(trial(),registry(),new Ledger(registry()),
    [complete()[0],idle({id:"I3",phase:"Warm",from:2000,to:4000,mw:100,ticks:[2000,3000,4000]}),complete()[1]]).result("Trial1");
  assert.equal(overlap.state,"needs_review");
  assert.ok(overlap.notes.some(n=>n.code==="idle_ambiguous"));
  // 重复收件只保留一份，不累计。
  const repeated=submit(trial(),registry(),new Ledger(registry()),
    [complete()[0],{...complete()[0],id:"I1copy"},complete()[1]]).result("Trial1");
  assert.equal(repeated.state,"eligible");
  assert.deepEqual(repeated.idle?.records.map(r=>r.status),["applied","duplicate","applied"]);
  assert.equal(repeated.mwms,3_600_000);
});

test("允许误差内的微小负值按零计，超差负值留待复核",()=>{
  // 每阶段原始 2_000_000；空载 500 mW 恰使两阶段各为 -0，整段仍成立。
  const boundary=submit(trial(),registry(),new Ledger(registry()),
    [idle({id:"I1",phase:"Warm",mw:500}),idle({id:"I2",phase:"Steady",from:4000,to:8000,mw:500,ticks:[4000,6000,8000]})])
    .result("Trial1");
  assert.equal(boundary.state,"eligible");
  assert.deepEqual(boundary.idle?.phases.map(p=>[p.netMwms,p.clampedMwms]),[[0,0],[0,0]]);
  // 低功率段原始 40_000 mW·ms（10 mW × 4000 ms），空载 20 mW 扣成 -40_000，
  // 未超过 10 mW × 4000 ms 的容差，按零计。
  const lowPower=[{tick:0,mw:10,mc:21000},{tick:2000,mw:10,mc:21000},{tick:4000,mw:10,mc:21000},
    {tick:6000,mw:900,mc:21000},{tick:8000,mw:900,mc:21000}];
  const raw=configuration();
  const small=submit(trial({},lowPower),new Registry(raw),new Ledger(new Registry(raw)),
    [idle({id:"I1",phase:"Warm",mw:20}),idle({id:"I2",phase:"Steady",from:4000,to:8000,mw:100,ticks:[4000,6000,8000]})])
    .result("Trial1");
  const warm=small.idle!.phases[0];
  assert.equal(warm.status,"cleared");
  assert.equal(warm.netMwms,-40_000);
  assert.equal(warm.clampedMwms,0);
  assert.ok(small.notes.some(n=>n.code==="idle_negative_within_tolerance"),JSON.stringify(warm.reasons));
  // 不能把低功率段钳出来的 0 当负电量去抵销另一个阶段：第二阶段独立结算。
  assert.equal(small.idle!.phases[1].netMwms,1_420_000);
  assert.equal(small.idle!.netMwms,1_420_000);
  assert.equal(small.mwms,1_420_000);
  // 同一段若空载更大，负值超出容差，整阶段待复核。
  const over=submit(trial({},lowPower),new Registry(raw),new Ledger(new Registry(raw)),
    [idle({id:"I1",phase:"Warm",mw:30}),idle({id:"I2",phase:"Steady",from:4000,to:8000,mw:100,ticks:[4000,6000,8000]})])
    .result("Trial1");
  assert.equal(over.state,"needs_review");
  assert.equal(over.idle?.phases[0].status,"pending");
  assert.ok(over.notes.some(n=>n.code==="idle_negative"));
});

test("原始耗能、校正区间与净耗能可按任意切分及重复求和复算",()=>{
  const ledger=submit(trial(),registry(),new Ledger(registry()),complete());
  const result=ledger.result("Trial1");
  const whole=idleSlice(result.phases,result.idle!,0,8000);
  assert.equal(whole.rawMwms,4_000_000);
  assert.equal(whole.idleMwms,400_000);
  assert.equal(whole.netMwms,3_600_000);
  const parts=[idleSlice(result.phases,result.idle!,0,1000),idleSlice(result.phases,result.idle!,1000,3500),
    idleSlice(result.phases,result.idle!,3500,8000)];
  assert.equal(parts.reduce((n,p)=>n+p.rawMwms,0),whole.rawMwms);
  assert.equal(parts.reduce((n,p)=>n+p.idleMwms,0),whole.idleMwms);
  assert.equal(parts.reduce((n,p)=>n+p.netMwms,0),whole.netMwms);
  // 重复查询同一区间再求和仍是自身两倍，不产生额外判定差异。
  assert.equal([idleSlice(result.phases,result.idle!,0,4000),idleSlice(result.phases,result.idle!,0,4000)]
    .reduce((n,p)=>n+p.netMwms,0),2*1_800_000);
  assert.equal(idleSegment(result,0,4000).idle.length,2);
});

test("空载来件可补来，签发后仍用原登记与原件复算",()=>temporary(async root=>{
  const path=await put(root,"trial.log",trial());
  const idlePath=await put(root,"idle.json",idleFile(...complete()));
  const before=await ingest(path,registry(),8192,true);
  assert.equal(before.ledger.result("Trial1").mwms,4_000_000);
  assert.equal(preview(before,selected).ready,true);
  const after=await ingest(path,registry(),8192,false,idleRecords(JSON.parse(await (await import("node:fs/promises")).readFile(idlePath,"utf8"))));
  const report=publish(after,selected);
  assert.equal(report.rows[0].mwms,3_600_000);
  assert.equal(report.rows[0].idle.netMwms,3_600_000);
  assert.equal(verify(after,report).verified,true);
  // 空载未收齐时不能签发。
  const partial=await ingest(path,registry(),8192,true,
    idleRecords({records:complete().slice(0,1)}));
  assert.equal(preview(partial,selected).ready,false);
  assert.throws(()=>publish(partial,selected),{code:"review_pending"});
}));

test("空载来件结构非法时拒绝整份材料",()=>{
  assert.throws(()=>idleRecords({records:[{id:"I",run:"Trial1"}]}),{code:"fields"});
  assert.throws(()=>idleRecords({records:[idle({points:[{tick:4000,mw:50,mc:21000},{tick:3000,mw:50,mc:21000}]})]}),
    {code:"idle_points"});
  const repeated=complete();
  repeated.push({...repeated[0],id:"I1"});
  assert.throws(()=>idleRecords({records:repeated}),{code:"idle_duplicate"});
});
