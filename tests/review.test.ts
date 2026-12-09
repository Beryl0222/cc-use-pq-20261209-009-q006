import test from "node:test";
import assert from "node:assert/strict";
import {Registry} from "../src/lab/registry.js";
import {ingest} from "../src/office/intake.js";
import {publish,verify} from "../src/office/reports.js";
import {daily,repeatability} from "../src/office/statistics.js";
import {configuration,registry,trial,points,selected,temporary,put} from "./fixture.js";

test("校准登记改变时旧公告只能用原登记核对",()=>temporary(async root=>{
  const path=await put(root,"trial.log",trial());
  const baseline=await ingest(path,registry());
  const report=publish(baseline,selected);
  const updated=configuration();
  updated.meters[0].biasMw=100;
  const replay=await ingest(path,new Registry(updated));
  assert.notEqual(replay.ledger.result("Trial1").mwms,baseline.ledger.result("Trial1").mwms);
  assert.throws(()=>verify(replay,report),{code:"registry_identity"});
  assert.equal(verify(baseline,report).verified,true);
}));

test("未决试验和作废不计入累计有效电量与平均",()=>temporary(async root=>{
  const faulty=points();
  faulty[3].mc=70000;
  const data=Buffer.concat([trial(),trial({run:"Trial2",seq:2},faulty),
    trial({run:"Trial3",seq:3},[],[],"void")]);
  const report=await ingest(await put(root,"full",data),registry(),19);
  const aggregate=daily(report,0,20000).rows[0];
  assert.equal(aggregate.processed,3);
  assert.equal(aggregate.energy,"4000000");
  assert.equal(aggregate.pending,1);
  assert.equal(aggregate.void,1);
  const check=repeatability(report,"Cooler1","Standard");
  assert.deepEqual(check.waiting,["Trial2"]);
  assert.deepEqual(check.void,["Trial3"]);
  assert.equal(check.average,4000000);
}));
