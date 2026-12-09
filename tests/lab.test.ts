import test from "node:test";
import assert from "node:assert/strict";
import {Registry} from "../src/lab/registry.js";
import {Ledger} from "../src/lab/ledger.js";
import {Batches} from "../src/tape/transactions.js";
import {LineReader} from "../src/tape/lines.js";
import {locateEnergy} from "../src/lab/energy.js";
import {configuration,registry,trial,full,points} from "./fixture.js";

function submit(data:Buffer,model=registry(),ledger=new Ledger(model)){
  const reader=new LineReader();
  const batches=new Batches(packet=>ledger.submit(packet));
  reader.push(data,line=>batches.push(line));
  reader.finish();
  batches.finish(reader.position);
  return ledger;
}
test("整次试验覆盖两个阶段，超限和作废分别呈现",()=>{
  const result=submit(full());
  assert.deepEqual(result.results().map(r=>[r.header.run,r.state,r.mwms]),
    [["Trial1","eligible",4_000_000],["Trial2","over_limit",6_400_000],["Trial3","void",null]]);
  const trial=result.result("Trial1");
  assert.deepEqual(trial.phases.map(p=>[p.id,p.covered,p.mwms]),[["Warm",4000,2_000_000],["Steady",4000,2_000_000]]);
  assert.equal(trial.bounds?.minTemperature,21000);
  assert.equal(trial.rawPoints,5);
  assert.equal(trial.acceptedPoints,5);
});

test("登记阶段边界相交时直接拒绝，不受声明顺序影响",()=>{
  const raw=configuration();
  const second=structuredClone(raw);
  second.protocols[0].phases.reverse();
  second.meters.reverse();
  second.samples.reverse();
  assert.equal(new Registry(raw).fingerprint,new Registry(second).fingerprint);
  raw.protocols[0].phases[1].from=3999;
  assert.throws(()=>new Registry(raw),{code:"phase_gap"});
});

test("设备必须在此台登记且校准时间有效",()=>{
  assert.throws(()=>submit(trial({bench:"BenchB"})),{code:"meter_station"});
  assert.throws(()=>submit(trial({started:100_000})),{code:"meter_date"});
  assert.throws(()=>submit(trial({protocol:"Other"})),{code:"identity"});
  const unavailable=configuration();
  unavailable.samples[0].protocols=["Unknown"];
  assert.throws(()=>new Registry(unavailable),{code:"protocol_ref"});
});

test("阶段边界落在一对读数中间时仍按各阶段累计",()=>{
  const measure=[
    {tick:0,mw:300,mc:21000},
    {tick:2000,mw:500,mc:21000},
    {tick:3800,mw:700,mc:21000},
    {tick:5000,mw:400,mc:21000},
    {tick:8000,mw:900,mc:21000}
  ];
  const result=submit(trial({},measure)).result("Trial1");
  assert.deepEqual(result.phases.map(p=>[p.covered,p.mwms]),[[4000,1_640_000],[4000,1_900_000]]);
  assert.equal(result.mwms,3_540_000);
  assert.equal(locateEnergy(result.phases,3800,5000).energy,840_000);
  assert.equal(locateEnergy(result.phases,3800,5000).matching.length,2);
});

test("校准在整数毫瓦上按登记的精度应用",()=>{
  const raw=configuration();
  raw.meters[0].ppm=1_100_000;
  raw.meters[0].biasMw=-20;
  const result=submit(trial({},points(501)),new Registry(raw)).result("Trial1");
  assert.equal(result.bounds?.maxPower,531);
  assert.equal(result.mwms,4_248_000);
  assert.equal(result.state,"eligible");
});

test("测量期间校准到期不当成合法后续跨度",()=>{
  const raw=configuration();
  raw.meters[0].validUntil=6000;
  const result=submit(trial(),new Registry(raw)).result("Trial1");
  assert.equal(result.acceptedPoints,3);
  assert.deepEqual(result.phases.map(p=>p.covered),[4000,0]);
  assert.equal(result.state,"needs_review");
  assert.ok(result.notes.some(n=>n.code==="calibration_ended"));
});

test("中间一处量程故障不会把左右邻点连起来",()=>{
  const measure=points();
  measure[2].mw=10000;
  const result=submit(trial({},measure)).result("Trial1");
  assert.deepEqual(result.phases.map(p=>p.covered),[2000,2000]);
  assert.equal(result.acceptedPoints,4);
  assert.equal(result.state,"needs_review");
  assert.ok(result.notes.some(n=>n.code==="sensor_range"));
  assert.equal(result.mwms,2_000_000);
});

test("缺点跨度或阶段温度不成立不能出合格结论",()=>{
  const missing=[points()[0],points()[2],points()[3],points()[4]];
  const gap=submit(trial({},missing)).result("Trial1");
  assert.equal(gap.state,"needs_review");
  assert.equal(gap.phases[0].covered,0);
  assert.ok(gap.notes.some(n=>n.code==="gap"));
  const unstable=points();
  unstable[3].mc=30000;
  const next=submit(trial({},unstable)).result("Trial1");
  assert.equal(next.state,"needs_review");
  assert.equal(next.phases[1].covered,0);
  assert.ok(next.notes.some(n=>n.code==="temperature"));
});

test("负的校正值隔绝计量区间",()=>{
  const raw=configuration();
  raw.meters[0].biasMw=-300;
  const measure=points();
  measure[1].mw=100;
  const result=submit(trial({},measure),new Registry(raw)).result("Trial1");
  assert.equal(result.state,"needs_review");
  assert.equal(result.phases[0].covered,0);
  assert.equal(result.phases[1].covered,4000);
  assert.ok(result.notes.some(n=>n.code==="correction_negative"));
});

test("语义重复保留首份计量，不能拿同编号重算",()=>{
  const a=trial();
  const b=trial({},points(),["计量稳定"],"close","\r\n");
  const ledger=submit(Buffer.concat([a,b]));
  assert.equal(ledger.results().length,1);
  assert.deepEqual(ledger.history().map(r=>r.status),["accepted","duplicate"]);
  assert.equal(ledger.history()[1].original.from,0);
  assert.equal(ledger.history()[1].source.from,a.length);
  assert.throws(()=>submit(trial({},points(510)),registry(),ledger),{code:"run_conflict"});
  assert.throws(()=>submit(trial({run:"Next",seq:3}),registry(),ledger),{code:"run_sequence"});
  assert.equal(ledger.history().length,2);
});

test("台位的试验编号独立，作废仍消耗一个正式编号",()=>{
  const ledger=submit(trial({},[],[],"void"));
  assert.equal(ledger.result("Trial1").state,"void");
  submit(trial({run:"Next",seq:2}),registry(),ledger);
  submit(trial({run:"Another",bench:"BenchB",meter:"MeterB"}),registry(),ledger);
  assert.deepEqual(ledger.history().map(r=>[r.bench,r.seq]),[["BenchA",1],["BenchA",2],["BenchB",1]]);
  assert.throws(()=>submit(trial({run:"Back",seq:3,started:1}),registry(),ledger),{code:"run_sequence"});
});
