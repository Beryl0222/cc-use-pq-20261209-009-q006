import test from "node:test";
import assert from "node:assert/strict";
import {LineReader,maxLine,digest,type Line} from "../src/tape/lines.js";
import {Batches,type Transaction} from "../src/tape/transactions.js";
import {header,points,trial,full} from "./fixture.js";

function read(data:Buffer, cuts:number[]){
  const lines:Line[]=[];
  const reader=new LineReader();
  let from=0;
  for(const to of [...cuts,data.length]){
    reader.push(data.subarray(from,to),line=>lines.push(line));
    from=to;
  }
  reader.finish();
  return {lines,parsed:reader.position,peak:reader.peakLine};
}

function run(data:Buffer,cuts:number[]){
  const reader=new LineReader();
  const received:Transaction[]=[];
  const batches=new Batches(next=>received.push(next));
  let start=0;
  let fault:unknown;
  try{
    for(const end of [...cuts,data.length]){
      reader.push(data.subarray(start,end),line=>batches.push(line));
      start=end;
    }
    reader.finish();
    batches.finish(reader.position);
  }catch(error){fault=error;}
  const error=fault as {code:string;at:number}|undefined;
  return {received,position:reader.position,peak:reader.peakLine,error:error?{code:error.code,at:error.at}:null};
}
test("中英文备注和 CRLF 的每一处分块均稳定",()=>{
  const data=trial({},points(),["稳定一轮"],"close","\r\n");
  const all=read(data,[]);
  assert.equal(all.lines.length,8);
  for(let cut=0;cut<data.length;cut++) assert.deepEqual(read(data,[cut]),all);
  const note=all.lines[1];
  assert.equal(note.body,"N\t稳定一轮");
  assert.equal(data.subarray(note.from,note.bodyTo).toString("utf8"),note.body);
  assert.equal(note.sha256,digest(note.body));
  for(let i=1;i<all.lines.length;i++) assert.equal(all.lines[i-1].to,all.lines[i].from);
});

test("规范化换行不影响事务语义，来源坐标仍有区别",()=>{
  const dos=run(trial({},points(),[],"close","\r\n"),[]);
  const unix=run(trial({},points(),[],"close","\n"),[]);
  assert.equal(dos.error,null);
  assert.equal(dos.received[0].semantic,unix.received[0].semantic);
  assert.notEqual(dos.received[0].end.from,unix.received[0].end.from);
  assert.deepEqual(dos.received[0].points.map(p=>p.mw),unix.received[0].points.map(p=>p.mw));
});

test("逐字节整个文件不丢失试验",()=>{
  const data=full();
  const complete=run(data,[]);
  const bytewise=run(data,[...data.keys()]);
  assert.deepEqual(bytewise,complete);
  assert.equal(bytewise.received.length,3);
  assert.equal(bytewise.received[2].state,"void");
  assert.equal(bytewise.position,data.length);
});

test("截断末尾留前面的事务，封尾之前不认第二份",()=>{
  const first=trial();
  const other=trial({run:"Second",seq:2});
  for(const upto of [1,8,other.indexOf(10)+1,other.length-1]){
    const bytes=Buffer.concat([first,other.subarray(0,upto)]);
    const bulk=run(bytes,[]);
    assert.deepEqual(run(bytes,[...bytes.keys()]),bulk);
    assert.equal(bulk.received.length,1);
    assert.equal(bulk.received[0].header.run,"Trial1");
    assert.ok(bulk.error);
  }
});

test("超长行固定在边界内并在任何分割下报相同错误",()=>{
  const bytes=Buffer.from("N\t"+"x".repeat(maxLine)+"\n");
  const large=run(bytes,[]);
  assert.equal(large.error?.code,"line_limit");
  assert.equal(large.position,maxLine);
  assert.equal(large.peak,maxLine);
  assert.deepEqual(large,run(bytes,[...bytes.keys()]));
});

test("裸回车、非法 UTF-8 和空行",()=>{
  const one=Buffer.from("N\t记\r录\n");
  assert.equal(run(one,[]).error?.code,"line_cr");
  const invalid=Buffer.from([78,9,0xe4,0x80,10]);
  const result=run(invalid,[3]);
  assert.equal(result.error?.code,"utf8");
  assert.deepEqual(result,run(invalid,[]));
  assert.equal(run(Buffer.from("\n"),[]).error?.code,"empty_line");
});

test("新开头不能藏在未收口的旧试验内",()=>{
  const raw=trial();
  const head=raw.subarray(0,raw.indexOf(10)+1);
  const result=run(Buffer.concat([head,raw]),[]);
  assert.equal(result.error?.code,"nested");
  assert.equal(result.received.length,0);
  assert.equal(result.error?.at,head.length);
});

test("错误摘要不能采用已出现点",()=>{
  const raw=trial().toString("utf8");
  const invalid=Buffer.from(raw.replace("P\t2000\t500","P\t2000\t550"));
  const result=run(invalid,[1,12,51]);
  assert.equal(result.error?.code,"end_digest");
  assert.equal(result.received.length,0);
  assert.equal(result.error?.at,invalid.indexOf(Buffer.from("C\t")));
});

test("封尾编号及计数必须是当次有效记录",()=>{
  const raw=trial().toString("utf8");
  assert.equal(run(Buffer.from(raw.replace("C\tTrial1","C\tOther")),[]).error?.code,"end_id");
  assert.equal(run(Buffer.from(raw.replace("C\tTrial1\t5","C\tTrial1\t4")),[]).error?.code,"end_count");
  assert.equal(run(Buffer.from(raw.replace("P\t2000\t500","P\t02000\t500")),[]).error?.code,"decimal");
  assert.equal(run(Buffer.from(raw.replace("P\t2000\t500","P\t0\t500")),[]).error?.code,"point_sequence");
});

test("设备备注为一般文本而非命令",()=>{
  const data=trial({},points(),["读取完成，保温 4 秒"]);
  const result=run(data,[]);
  assert.equal(result.error,null);
  assert.equal(result.received[0].comments[0].text,"读取完成，保温 4 秒");
  assert.equal(result.received[0].points.length,5);
});
