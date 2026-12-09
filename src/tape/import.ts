import {type Header,type Point,type Transaction,encode} from "./transactions.js";
import {Batches} from "./transactions.js";
import {LineReader,check,digest,maxFile} from "./lines.js";
import {key,label,list,maxTick,number,object} from "./fields.js";
import {type Registry} from "../lab/registry.js";
import {Ledger} from "../lab/ledger.js";

export function packet(raw:unknown){
  const row=object(raw,["header","points","comments","state"]);
  const h=object(row.header,["run","bench","specimen","protocol","meter","started","seq"]);
  const header:Omit<Header,"source">={run:key(h.run),bench:key(h.bench),specimen:key(h.specimen),
    protocol:key(h.protocol),meter:key(h.meter),started:number(h.started,0,8_000_000_000_000),
    seq:number(h.seq,1,1_000_000)};
  const points:Array<Omit<Point,"source">>=list(row.points,8192).map(raw=>{
    const point=object(raw,["tick","mw","mc"]);
    return {tick:number(point.tick,0,maxTick),mw:number(point.mw,0,2_000_000),mc:number(point.mc,-60_000,130_000)};
  });
  const comments=list(row.comments,256).map(value=>label(value,0,120));
  check(row.state==="close"||row.state==="void","packet_state",0,"试验需要明确办结或作废");
  const state:Transaction["state"]=row.state;
  return {header,points,comments,state};
}

export function convert(raw:unknown,registry:Registry){
  const rows=list(raw,1500).map(packet);
  check(rows.length,"packet_empty",0,"没有要转换的试验报告");
  const reader=new LineReader();
  const ledger=new Ledger(registry);
  const records=new Batches(result=>ledger.submit(result));
  const buffers:Buffer[]=[];
  let length=0;
  for(const row of rows){
    const content=encode(row.header,row.points,row.comments,row.state);
    length+=content.length;
    check(length<=maxFile,"input_size",0,"转换结果超过来件容量");
    reader.push(content,line=>records.push(line));
    buffers.push(content);
  }
  reader.finish();
  records.finish(reader.position);
  const data=Buffer.concat(buffers);
  return {tape:data.toString("utf-8"),sha256:digest(data),bytes:data.length,receipts:ledger.history().length,
    tests:ledger.results().map(r=>({run:r.header.run,state:r.state}))};
}
