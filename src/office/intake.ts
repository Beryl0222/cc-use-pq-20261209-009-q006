import {constants,type Stats} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {LineReader,Problem,check,maxFile} from "../tape/lines.js";
import {decoded,json,number} from "../tape/fields.js";
import {Batches} from "../tape/transactions.js";
import {Ledger} from "../lab/ledger.js";
import {type IdleRecord} from "../lab/idle.js";
import {Registry} from "../lab/registry.js";

export function same(a:Stats,b:Stats,length:number){
  return a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===length&&
    b.size===length&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}

export const safeOpen=(path:string)=>open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);

export async function loadJson(path:string,limit=1024*1024){
  const input=await safeOpen(path);
  try{
    const before=await input.stat();
    check(before.isFile()&&before.size<=limit,"document_size",0,"登记文件须为容量受限的普通文件");
    const data=Buffer.alloc(before.size+1);
    let position=0;
    while(position<data.length){
      const {bytesRead}=await input.read(data,position,data.length-position,position);
      if(!bytesRead) break;
      position+=bytesRead;
    }
    const after=await input.stat();
    check(same(before,after,position),"document_changed",position,"读取期间登记发生变化");
    return json(decoded(data.subarray(0,position)));
  }finally{
    await input.close();
  }
}

export interface Ingested {
  ledger:Ledger;
  bytes:number;
  parsed:number;
  sha256:string;
  peakLine:number;
  error:{code:string;at:number;message:string}|null;
}

export async function ingest(path:string,registry:Registry,chunk=8192,diagnostic=false,
  idle:IdleRecord[]|null=null):Promise<Ingested>{
  const width=number(chunk,1,256*1024);
  const handle=await safeOpen(path);
  try{
    const before=await handle.stat();
    check(before.isFile()&&before.size<=maxFile,"input_size",0,"来件须为不超过容量的普通文件");
    const ledger=new Ledger(registry);
    const reader=new LineReader();
    const blocks=new Batches(packet=>ledger.submit(packet));
    const hash=createHash("sha256");
    const buffer=Buffer.alloc(width);
    let offset=0;
    let error:Ingested["error"]=null;
    function report(reason:unknown){
      if(!diagnostic||!(reason instanceof Problem)) throw reason;
      error={code:reason.code,at:reason.at,message:reason.message};
    }
    for(;;){
      const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);
      if(!bytesRead) break;
      offset+=bytesRead;
      check(offset<=maxFile,"input_size",offset,"来件增长超过容量");
      const piece=buffer.subarray(0,bytesRead);
      hash.update(piece);
      if(!error){
        try{
          reader.push(piece,line=>blocks.push(line));
        }catch(reason){
          report(reason);
        }
      }
    }
    if(!error){
      try{
        reader.finish();
        blocks.finish(reader.position);
      }catch(reason){
        report(reason);
      }
    }
    const after=await handle.stat();
    check(same(before,after,offset),"input_changed",offset,"读取期间来件发生变化");
    if(idle&&!error) ledger.attachIdle(idle);
    return {ledger,bytes:offset,parsed:reader.position,sha256:hash.digest("hex"),peakLine:reader.peakLine,error};
  }finally{
    await handle.close();
  }
}

export async function readRegistry(path:string){
  return new Registry(await loadJson(path));
}
