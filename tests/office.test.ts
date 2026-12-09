import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {ingest} from "../src/office/intake.js";
import {evidence,saveNew} from "../src/office/evidence.js";
import {benchReport,page,preview,publish,segment,summary,verify} from "../src/office/reports.js";
import {changeLog,queue} from "../src/office/compare.js";
import {missing,meterUse,familyReport} from "../src/office/coverage.js";
import {plan,inspect,closePlan,verifyPlan} from "../src/office/plan.js";
import {windows,demands,compliance} from "../src/office/quality.js";
import {references,reviewReference,expired} from "../src/office/calibrationReview.js";
import {daily,repeatability} from "../src/office/statistics.js";
import {convert} from "../src/tape/import.js";
import {render} from "../src/office/print.js";
import {rosterReview} from "../src/office/inventory.js";
import {configuration,registry,selected,header,points,trial,full,temporary,put} from "./fixture.js";

test("逐字节读入与整块读入结果及公告相同",()=>temporary(async root=>{
  const file=await put(root,"input.log",full());
  const small=await ingest(file,registry(),1);
  const large=await ingest(file,registry(),8192);
  assert.deepEqual(summary(small),summary(large));
  assert.deepEqual(publish(small,selected),publish(large,selected));
  const report=publish(small,selected);
  assert.equal(verify(large,report).verified,true);
  assert.equal(report.rows.length,3);
  assert.deepEqual(summary(large).states,{eligible:1,over_limit:1,needs_review:0,void:1});
  assert.equal(benchReport(large)[0].last,2);
}));

test("半个试验只能查询完整前缀，不能签发",()=>temporary(async root=>{
  const second=trial({run:"Trial2",seq:2});
  const data=Buffer.concat([trial(),second.subarray(0,-1)]);
  const path=await put(root,"partial.log",data);
  const first=await ingest(path,registry(),7,true);
  const other=await ingest(path,registry(),1,true);
  assert.deepEqual(summary(first),summary(other));
  assert.equal(first.error?.code,"partial_line");
  assert.equal(first.ledger.results().length,1);
  assert.throws(()=>publish(first,selected),{code:"input_partial"});
  await assert.rejects(ingest(path,registry(),512),{code:"partial_line"});
}));

test("已签发材料依赖当时的登记及真实来件",()=>temporary(async root=>{
  const path=await put(root,"full.log",full());
  const original=await ingest(path,registry());
  const report=publish(original,selected);
  const changed=structuredClone(report);
  changed.rows[0].mwms=1;
  assert.throws(()=>verify(original,changed),{code:"certificate"});
  const later=await ingest(await put(root,"later.log",Buffer.concat([full(),trial()])),registry());
  assert.throws(()=>verify(later,report),{code:"input_identity"});
  assert.equal(verify(original,report).digest,report.digest);
}));

test("原始行证明必须对应已收语义及绝对字节",()=>temporary(async root=>{
  const path=await put(root,"original.log",trial());
  const source=await ingest(path,registry(),1);
  const result=source.ledger.result("Trial1");
  const interval=result.phases[0].intervals[0];
  const bytes=await evidence(path,source,[interval.source,result.end]);
  assert.equal(bytes[0].body,"P\t0\t500\t21000");
  assert.ok(bytes[1].body.startsWith("C\tTrial1"));
  await assert.rejects(evidence(path,source,[{...interval.source,sha256:"1".repeat(64)}]),{code:"proof_unknown"});
  const altered=Buffer.from(trial());
  altered[interval.source.from+4]^=1;
  await put(root,"original.log",altered);
  await assert.rejects(evidence(path,source,[interval.source]),{code:"proof_mismatch"});
}));

test("待复核状态触发缺口、仪器和计划的联动",()=>temporary(async root=>{
  const measure=points();
  measure[2].mw=10000;
  const report=await ingest(await put(root,"gap.log",trial({},measure)),registry());
  assert.equal(preview(report,selected).ready,false);
  assert.throws(()=>publish(report,selected),{code:"review_pending"});
  assert.deepEqual(missing(report.ledger.result("Trial1")).map(x=>x.gaps.map(g=>[g.from,g.to])),[[[2000,4000]],[[4000,6000]]]);
  assert.equal(meterUse(report)[0].faults[0].code,"sensor_range");
  assert.deepEqual(familyReport(report)[0].missing,["Trial1"]);
  assert.ok(queue(report).some(x=>x.code==="sensor_range"));
  const expected=plan({name:"计划",runs:[{run:"Trial1",specimen:"Cooler1",bench:"BenchA",protocol:"Standard"}]});
  assert.deepEqual(inspect(report,expected).records[0].changes,["needs_review"]);
  assert.throws(()=>closePlan(report,expected),{code:"plan_pending"});
}));

test("计划缺少独立试验时不能关闭，齐全后复算",()=>temporary(async root=>{
  const expected=plan({name:"计划",runs:[
    {run:"Trial1",specimen:"Cooler1",bench:"BenchA",protocol:"Standard"},
    {run:"Trial2",specimen:"Cooler2",bench:"BenchA",protocol:"Standard"}
  ]});
  const single=await ingest(await put(root,"one",trial()),registry());
  assert.deepEqual(inspect(single,expected).records.map(r=>r.changes),[[],["missing"]]);
  const combined=await ingest(await put(root,"two",Buffer.concat([trial(),trial({run:"Trial2",seq:2,specimen:"Cooler2"})])),registry());
  const closed=closePlan(combined,expected);
  assert.equal(verifyPlan(combined,expected,closed).count,2);
  assert.throws(()=>verifyPlan(single,expected,closed),{code:"plan_pending"});
}));

test("阶段窗口给出真实覆盖和各读数依据",()=>temporary(async root=>{
  const report=await ingest(await put(root,"window",trial()),registry());
  const data=windows(report,demands({demands:[{run:"Trial1",phase:"Warm",from:1000,to:3500}]}))[0];
  assert.equal(data.covered,2500);
  assert.equal(data.energy,1_250_000);
  assert.equal(data.temperature,21000);
  assert.equal(data.sources.length,2);
  const interval=segment(report.ledger.result("Trial1"),3500,4500);
  assert.equal(interval.energy,500000);
  assert.equal(interval.matching.length,2);
  assert.equal(interval.complete,true);
  assert.equal(compliance(report)[0].ranges[0].withinLimit[0],"Trial1");
}));

test("校准对照和日统计不混入待复核电量",()=>temporary(async root=>{
  const report=await ingest(await put(root,"full",full()),registry());
  const checked=reviewReference(report,references({checks:[
    {run:"Trial1",meter:"MeterA",point:1000,nominal:510,tolerance:10},
    {run:"Trial2",meter:"MeterA",point:1000,nominal:500,tolerance:20}
  ]}));
  assert.deepEqual(checked.checks.map(r=>r.status),["within","outside"]);
  assert.equal(expired(report,100000)[0].status,"expired");
  assert.equal(daily(report,0,20000).rows[0].energy,"10400000");
  assert.equal(repeatability(report,"Cooler1","Standard").average,4000000);
}));

test("来件对照和翻页保持正式试验身份",()=>temporary(async root=>{
  const first=await ingest(await put(root,"first",trial()),registry());
  const changed=await ingest(await put(root,"changed",trial({},points(800))),registry());
  assert.equal(changeLog(first,changed).changes[0].kind,"changed_state");
  const many=await ingest(await put(root,"many",full()),registry());
  const p1=page(many,0,1);
  assert.equal(p1.items[0].run,"Trial1");
  assert.equal(page(many,p1.next!,2).items[0].run,"Trial2");
  assert.deepEqual(rosterReview(many).samples.map(r=>[r.specimen,r.methods[0].completed]),[["Cooler1",1],["Cooler2",1],["Pump1",0]]);
}));

test("转换正常入口和报告保存",()=>temporary(async root=>{
  const items=[{header:header(),points:points(),comments:["计量稳定"],state:"close"}];
  const output=convert(items,registry());
  const report=await ingest(await put(root,"converted",output.tape),registry());
  assert.equal(report.sha256,output.sha256);
  const html=render(report,{...selected,label:"试验 <甲>"});
  assert.ok(html.content.includes("试验 &lt;甲&gt;"));
  const path=await put(root,"existing","保留");
  await assert.rejects(saveNew(path,html.content),{code:"exists"});
  assert.equal(await readFile(path,"utf8"),"保留");
  assert.throws(()=>convert([{...items[0],points:[{tick:0,mw:3,mc:21000},{tick:0,mw:3,mc:21000}]}],registry()),{code:"point_sequence"});
}));
