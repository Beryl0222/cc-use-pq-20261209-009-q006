import {createHash} from "node:crypto";

export const maxLine=4096;
export const maxFile=32*1024*1024;
export const digest=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");

export class Problem extends Error {
  constructor(readonly code:string,readonly at:number,message:string){
    super(message);
  }
}

export function check(value:unknown,code:string,at:number,message:string):asserts value{
  if(!value) throw new Problem(code,at,message);
}

export interface Source {
  from:number;
  to:number;
  bodyTo:number;
  line:number;
  sha256:string;
}

export interface Line extends Source {
  body:string;
}

const utf8=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});

export class LineReader {
  private data=Buffer.alloc(maxLine);
  private used=0;
  private start=0;
  private cursor=0;
  private number=1;
  private closed=false;
  private peak=0;

  get position(){return this.cursor;}
  get peakLine(){return this.peak;}

  private append(chunk:Buffer){
    const accepted=Math.min(chunk.length,maxLine-this.used);
    chunk.copy(this.data,this.used,0,accepted);
    this.used+=accepted;
    this.cursor+=accepted;
    this.peak=Math.max(this.peak,this.used);
    check(accepted===chunk.length,"line_limit",this.start,"记录超过单行容量");
  }

  private emit(consume:(line:Line)=>void){
    const raw=this.data.subarray(0,this.used);
    const body=raw.at(-1)===13?raw.subarray(0,-1):raw;
    check(!body.includes(13),"line_cr",this.start,"回车仅允许位于换行前");
    check(body.length,"empty_line",this.start,"计量记录不能有空行");
    let decoded:string;
    try{
      decoded=utf8.decode(body);
    }catch{
      throw new Problem("utf8",this.start,"记录不是完整的 UTF-8 文字");
    }
    const received={from:this.start,to:this.cursor,bodyTo:this.start+body.length,line:this.number,sha256:digest(body),body:decoded};
    this.start=this.cursor;
    this.used=0;
    this.number++;
    consume(received);
  }

  push(chunk:Buffer,consume:(line:Line)=>void){
    check(!this.closed,"reader_closed",this.cursor,"已结束读入");
    try{
      let begin=0;
      for(;;){
        const lf=chunk.indexOf(10,begin);
        if(lf<0){
          const tail=chunk.subarray(begin);
          this.append(tail);
          return;
        }
        this.append(chunk.subarray(begin,lf));
        this.cursor++;
        this.emit(consume);
        begin=lf+1;
      }
    }catch(error){
      this.closed=true;
      throw error;
    }
  }

  finish(){
    check(!this.closed,"reader_closed",this.cursor,"已结束读入");
    this.closed=true;
    check(!this.used,"partial_line",this.start,"最后一行没有完整换行");
  }
}
