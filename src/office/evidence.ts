import {open,link,unlink} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {basename,dirname,join} from "node:path";
import {LineReader,Problem,check,maxLine,type Line,type Source} from "../tape/lines.js";
import {hex,list,number,object} from "../tape/fields.js";
import {type Ingested,safeOpen,same} from "./intake.js";

function requested(raw:unknown, fileSize:number):Source{
  const row=object(raw,["from","to","bodyTo","line","sha256"]);
  const from=number(row.from,0,fileSize);
  const to=number(row.to,from+2,fileSize);
  check(to-from<=maxLine+1,"range",from,"原始行超出容量");
  return {from,to,bodyTo:number(row.bodyTo,from+1,to-1),line:number(row.line,1,maxLine*1000),sha256:hex(row.sha256,from)};
}

export async function evidence(path:string,report:Ingested,input:unknown){
  const queries=list(input,200).map(row=>requested(row,report.bytes));
  const file=await safeOpen(path);
  try{
    const before=await file.stat();
    check(before.isFile()&&before.size===report.bytes,"proof_size",0,"原件与已接收的长度不一致");
    const result=[];
    for(const item of queries){
      const saved=report.ledger.source(item.from);
      check(saved&&saved.to===item.to&&saved.bodyTo===item.bodyTo&&saved.line===item.line&&saved.sha256===item.sha256,
        "proof_unknown",item.from,"该范围并非复核站已登记的原文");
      const bytes=Buffer.alloc(item.to-item.from);
      let used=0;
      while(used<bytes.length){
        const {bytesRead}=await file.read(bytes,used,bytes.length-used,item.from+used);
        check(bytesRead,"proof_short",item.from,"原件已被截短");
        used+=bytesRead;
      }
      const reader=new LineReader();
      const lines:Line[]=[];
      reader.push(bytes,line=>lines.push(line));
      reader.finish();
      const [line]=lines;
      check(lines.length===1&&line.sha256===item.sha256&&line.bodyTo+item.from===item.bodyTo,
        "proof_mismatch",item.from,"原件该行已变化");
      result.push({source:saved,body:line.body});
    }
    check(same(before,await file.stat(),report.bytes),"proof_changed",0,"复核原件的过程中内容发生变化");
    return result;
  }finally{
    await file.close();
  }
}

export async function saveNew(path:string,content:string){
  const parent=dirname(path);
  const pending=join(parent,"."+basename(path)+"."+randomUUID()+".pending");
  const handle=await open(pending,"wx",0o600);
  try{
    try{
      await handle.writeFile(content,"utf-8");
      await handle.sync();
    }finally{
      await handle.close();
    }
    try{
      await link(pending,path);
    }catch(error){
      if((error as NodeJS.ErrnoException).code==="EEXIST") throw new Problem("exists",0,"不要覆盖已存在的报告");
      throw error;
    }
    const folder=await open(parent,"r");
    try{
      await folder.sync();
    }finally{
      await folder.close();
    }
  }finally{
    await unlink(pending);
  }
}
