import {Problem,maxFile,check} from "./tape/lines.js";
import {decimal,key,label,object} from "./tape/fields.js";
import {ingest,loadJson,readRegistry} from "./office/intake.js";
import {evidence,saveNew} from "./office/evidence.js";
import {benchReport,idleSegment,page,preview,publish,scope,segment,summary,verify} from "./office/reports.js";
import {changeLog,queue} from "./office/compare.js";
import {familyReport,meterUse,missing} from "./office/coverage.js";

import {plan,inspect,closePlan,verifyPlan} from "./office/plan.js";
import {demands,windows,compliance} from "./office/quality.js";
import {reviewReference,references,expired} from "./office/calibrationReview.js";
import {idleRecords} from "./lab/idle.js";
import {daily,repeatability} from "./office/statistics.js";

import {convert} from "./tape/import.js";
import {render} from "./office/print.js";
import {rosterReview} from "./office/inventory.js";

const options=["--registry","--input","--chunk","--idle"];
const findings=["--family","--protocol","--label"];
const commands:Record<string,string[]>={
  convert:["--output"],print:[...findings,"--output"],roster:[],
  intake:[],plan:["--request"],"plan-close":["--request","--output"],"plan-verify":["--request","--report"],
  quality:["--request"],compliance:[],reference:["--request"],expired:["--at"],
  daily:["--from","--to"],repeatability:["--specimen","--protocol"],
  registry:[],
  test:["--run"],
  idle:[],
  "idle-check":["--run"],
  missing:["--run"],
  segment:["--run","--from","--to"],
  "idle-segment":["--run","--from","--to"],
  receipts:["--bench","--after","--limit"],
  meters:[],
  benches:[],
  families:[],
  queue:[],
  evidence:["--request"],
  changes:["--other"],
  preview:findings,
  publish:[...findings,"--output"],
  verify:["--report"]
};

const help=[
  "家电耗能试验复核站",
  "",
  "运行：node dist/src/cli.js <命令> --registry 登记.json --input 来件.log [--chunk 字节]",
  "convert --output 来件.log 转换结构化试验数据",
  "print --label 名称 --output 报告.html 打印已核查成绩",
  "roster 查看各样品的协议使用及台位登记",
  "intake 查看收件与解析状态",
  "plan --request 试验计划.json 核查缺项",
  "plan-close --request 计划.json --output 回执.json 核定收件",
  "plan-verify --request 计划.json --report 回执.json 复算核定回执",
  "quality --request 区间.json 查看温度和功率覆盖",
  "compliance 汇总各阶段独立限值核对",
  "reference --request 参考值.json 比较站内参考功率",
  "expired --at 时刻 查询仪表校准状态",
  "daily --from 时刻 --to 时刻 查看办理周期",
  "repeatability --specimen 样品 --protocol 协议 比较重复试验",
  "registry 查看有效的登记与协议",
  "test --run 试验号 查看过程、阶段和原始位置",
  "idle 查看已挂载空载来件及其逐阶段适用情况",
  "idle-check --run 试验号 查看原始、空载校正与净耗能",
  "missing --run 试验号 确定未盖全的采样时间",
  "segment --run 试验号 --from 毫秒 --to 毫秒 复算区间",
  "idle-segment --run 试验号 --from 毫秒 --to 毫秒 同时复算原始、校正与净耗能",
  "receipts [--bench 台号] [--after 字节] [--limit 条数]",
  "meters 查询仪器校准使用及超量程记录",
  "benches 查询试验台最近办理情况",
  "families 查询产品类别的有效试验",
  "queue 按原因查看待复核项目",
  "evidence --request 证据.json 读取已确认的行",
  "changes --other 来件.log 对照两次完整试验来件",
  "preview --label 名称 [--family 类别] [--protocol 协议]",
  "publish --label 名称 --output 报告.json 签发报告",
  "verify --report 报告.json 使用原登记和来件复算"
].join("\n");

class Args {
  private fields=new Map<string,string>();

  constructor(command:string,words:string[]){
    check(Object.hasOwn(commands,command),"command",0,"未知命令");
    const allowed=[...options,...commands[command]];
    for(let i=0;i<words.length;i+=2){
      const field=words[i];
      const value=words[i+1];
      check(allowed.includes(field)&&value&&!value.startsWith("--")&&!this.fields.has(field),
        "option",0,"无效、重复或缺值的参数 "+field);
      this.fields.set(field,value);
    }
  }

  value(field:string){
    const value=this.fields.get(field);
    check(value,"option",0,"需要参数 "+field);
    return value;
  }

  integer(field:string,min:number,max:number, fallback?:number){
    const value=this.fields.get(field);
    if(value===undefined&&fallback!==undefined) return fallback;
    return decimal(this.value(field),min,max);
  }

  id(field:string){return key(this.value(field));}

  optionalId(field:string){
    const value=this.fields.get(field);
    return value?key(value):undefined;
  }

  optional(field:string){return this.fields.get(field);}

  chosen(){
    return scope({family:this.optionalId("--family")??null,protocol:this.optionalId("--protocol")??null,
      label:label(this.value("--label"))});
  }
}

const diagnostics=new Set(["intake","test","idle","idle-check","missing","segment","idle-segment","receipts","meters","benches","families","queue","evidence","preview","plan","quality","compliance","reference","expired","daily","repeatability","roster"]);

async function execute(command:string,raw:string[]){
  const args=new Args(command,raw);
  const registry=await readRegistry(args.value("--registry"));
  if(command==="registry") return registry.roster();
  const path=args.value("--input");
  const chunk=args.integer("--chunk",1,262144,8192);
  const idlePath=args.optional("--idle");
  const idle=idlePath?idleRecords(await loadJson(idlePath,8*1024*1024)):null;
  if(command==="convert"){
    const file=convert(await loadJson(path,8*1024*1024),registry);
    await saveNew(args.value("--output"),file.tape);
    return {sha256:file.sha256,bytes:file.bytes,tests:file.tests};
  }
  const input=await ingest(path,registry,chunk,diagnostics.has(command),idle);
  switch(command){
    case "plan":return inspect(input,plan(await loadJson(args.value("--request"))));
    case "plan-close":{
      const result=closePlan(input,plan(await loadJson(args.value("--request"))));
      await saveNew(args.value("--output"),JSON.stringify(result,null,2)+"\n");
      return {digest:result.digest,count:result.records.length};
    }
    case "plan-verify":return verifyPlan(input,plan(await loadJson(args.value("--request"))),await loadJson(args.value("--report")));
    case "quality":return windows(input,demands(await loadJson(args.value("--request"))));
    case "compliance":return compliance(input);
    case "reference":return reviewReference(input,references(await loadJson(args.value("--request"))));
    case "expired":return expired(input,args.integer("--at",0,8_000_000_100_000));
    case "daily":return daily(input,args.integer("--from",0,8_000_000_100_000),args.integer("--to",0,8_000_000_100_000));
    case "repeatability":return repeatability(input,args.id("--specimen"),args.id("--protocol"));
    case "roster":return rosterReview(input);
    case "print":{
      const output=render(input,args.chosen());
      await saveNew(args.value("--output"),output.content);
      return {documentDigest:output.documentDigest,reportDigest:output.reportDigest,rows:output.rows};
    }
    case "intake":
      return summary(input);
    case "test":
      return input.ledger.result(args.id("--run"));
    case "idle":
      return {enabled:Boolean(input.ledger.idleRecords()),
        records:input.ledger.results().filter(row=>row.state!=="void").map(row=>({run:row.header.run,
          state:row.state,phases:row.idle?.phases??[],records:row.idle?.records??[]}))};
    case "idle-check":{
      const result=input.ledger.result(args.id("--run"));
      return {run:result.header.run,state:result.state,basis:result.basis,rawMwms:result.idle?.rawMwms??null,
        phases:result.idle?.phases??[],records:result.idle?.records??[],notes:result.notes};
    }
    case "missing":
      return missing(input.ledger.result(args.id("--run")));
    case "segment":
      return segment(input.ledger.result(args.id("--run")),args.integer("--from",0,86_400_000),args.integer("--to",1,86_400_000));
    case "idle-segment":{
      const result=input.ledger.result(args.id("--run"));
      check(result.idle,"idle_unavailable",0,"该试验没有可用的空载结算");
      return idleSegment(result,args.integer("--from",0,86_400_000),args.integer("--to",1,86_400_000));
    }
    case "receipts":
      return page(input,args.integer("--after",0,maxFile,0),args.integer("--limit",1,100,20),args.optionalId("--bench"));
    case "meters":
      return meterUse(input);
    case "benches":
      return benchReport(input);
    case "families":
      return familyReport(input);
    case "queue":
      return queue(input);
    case "evidence":{
      const request=object(await loadJson(args.value("--request"),128_000),["lines"]);
      return evidence(path,input,request.lines);
    }
    case "changes":
      return changeLog(input,await ingest(args.value("--other"),registry,chunk));
    case "preview":
      return preview(input,args.chosen());
    case "publish":{
      const report=publish(input,args.chosen());
      await saveNew(args.value("--output"),JSON.stringify(report,null,2)+"\n");
      return {published:report.rows.length,digest:report.digest};
    }
    case "verify":
      return verify(input,await loadJson(args.value("--report"),8*1024*1024));
    default:
      throw new Problem("command",0,"无法选择命令");
  }
}

const [command,...words]=process.argv.slice(2);
if(!command||command==="--help"){
  console.log(help);
}else{
  try{
    const result=await execute(command,words);
    console.log(JSON.stringify(result,null,2));
  }catch(error){
    if(error instanceof Problem){
      console.error(JSON.stringify({error:error.code,at:error.at,message:error.message}));
      process.exitCode=2;
    }else{
      console.error(JSON.stringify({error:"io",message:error instanceof Error?error.message:String(error)}));
      process.exitCode=1;
    }
  }
}
