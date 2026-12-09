import {createHash,type Hash} from "node:crypto";
import {type Line,type Source,check,digest,Problem} from "./lines.js";
import {decimal,hex,key,label,maxTick} from "./fields.js";

export interface Header {
  run:string;
  bench:string;
  specimen:string;
  protocol:string;
  meter:string;
  started:number;
  seq:number;
  source:Source;
}

export interface Point {
  tick:number;
  mw:number;
  mc:number;
  source:Source;
}

export interface Comment {
  text:string;
  source:Source;
}

export interface Transaction {
  header:Header;
  points:Point[];
  comments:Comment[];
  end:Source;
  state:"close"|"void";
  semantic:string;
}

interface Open {
  header:Header;
  points:Point[];
  comments:Comment[];
  integrity:Hash;
}

function origin({body,...source}:Line){
  return source;
}

function arity(columns:string[],n:number,line:Line){
  check(columns.length===n,"columns",line.from,"记录字段数量错误");
}

export class Batches {
  private active:Open|undefined;

  constructor(private accept:(value:Transaction)=>void){}

  push(line:Line){
    const columns=line.body.split("\t");
    const [type,...data]=columns;
    const at=line.from;
    if(type==="R"){
      check(!this.active,"nested",at,"前一个试验还没有结束");
      arity(columns,8,line);
      const [run,bench,specimen,protocol,meter,started,seq]=data;
      const header={run:key(run,at),bench:key(bench,at),specimen:key(specimen,at),protocol:key(protocol,at),
        meter:key(meter,at),started:decimal(started,0,8_000_000_000_000,at),
        seq:decimal(seq,1,1_000_000,at),source:origin(line)};
      const integrity=createHash("sha256").update(line.body).update("\n");
      this.active={header,points:[],comments:[],integrity};
      return;
    }
    const current=this.active;
    check(current,"no_run",at,"记录必须属于打开的试验");
    switch(type){
      case "P":{
        arity(columns,4,line);
        const [tick,mw,mc]=data;
        check(current.points.length<8192,"point_limit",at,"单次试验读数过多");
        const next={tick:decimal(tick,0,maxTick,at),mw:decimal(mw,0,2_000_000,at),
          mc:decimal(mc,-60_000,130_000,at),source:origin(line)};
        check(!current.points.length||next.tick>current.points.at(-1)!.tick,"point_sequence",at,"试验刻度必须递增");
        current.points.push(next);
        current.integrity.update(line.body).update("\n");
        return;
      }
      case "N":
        arity(columns,2,line);
        check(current.comments.length<256,"note_limit",at,"单次试验备注过多");
        current.comments.push({text:label(data[0],at,120),source:origin(line)});
        current.integrity.update(line.body).update("\n");
        return;
      case "C":
      case "V":{
        arity(columns,4,line);
        const [id,count,expected]=data;
        check(key(id,at)===current.header.run,"end_id",at,"结束条与试验编号不符");
        check(decimal(count,0,8192,at)===current.points.length,"end_count",at,"结束条的读数数量不符");
        const checksum=current.integrity.digest("hex");
        check(hex(expected,at)===checksum,"end_digest",at,"试验内容校验失败");
        this.active=undefined;
        this.accept({header:current.header,points:current.points,comments:current.comments,end:origin(line),
          state:type==="C"?"close":"void",semantic:digest(checksum+"|"+type)});
        return;
      }
      default:
        throw new Problem("record_type",at,"未知记录类型");
    }
  }

  finish(position:number){
    check(!this.active,"open_run",position,"到达文件末尾时试验尚未结束");
  }
}

export function encode(header:Omit<Header,"source">,points:Array<Omit<Point,"source">>,notes:string[],state:Transaction["state"]="close",newline="\n"){
  const head=["R",header.run,header.bench,header.specimen,header.protocol,header.meter,header.started,header.seq].join("\t");
  const body=points.map(p=>["P",p.tick,p.mw,p.mc].join("\t"));
  const all=[head,...notes.map(note=>"N\t"+label(note)),...body];
  const sum=digest(all.join("\n")+"\n");
  return Buffer.from([...all,[state==="close"?"C":"V",header.run,points.length,sum].join("\t"),""].join(newline));
}
