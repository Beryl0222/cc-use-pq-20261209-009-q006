import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {Registry} from "../src/lab/registry.js";
import {encode} from "../src/tape/transactions.js";

export function configuration(){
  return {
    lab:"HomeLab",
    protocols:[{id:"Standard",phases:[
      {id:"Warm",from:0,to:4000,minMc:15000,maxMc:30000,maxMwms:3_000_000},
      {id:"Steady",from:4000,to:8000,minMc:18000,maxMc:26000,maxMwms:2_500_000}
    ],maxGap:3000,cap:4_800_000,minimumPoints:4}],
    meters:[
      {id:"MeterA",stations:["BenchA"],capacityMw:10_000,ppm:1_000_000,biasMw:0,validFrom:0,validUntil:100_000},
      {id:"MeterB",stations:["BenchA","BenchB"],capacityMw:20_000,ppm:1_000_000,biasMw:0,validFrom:0,validUntil:100_000}
    ],
    samples:[
      {id:"Cooler1",family:"Cooling",label:"立式样机甲",protocols:["Standard"]},
      {id:"Cooler2",family:"Cooling",label:"立式样机乙",protocols:["Standard"]},
      {id:"Pump1",family:"Pump",label:"循环泵样机",protocols:["Standard"]}
    ],
    benches:[
      {id:"BenchA",label:"甲试验台",protocols:["Standard"]},
      {id:"BenchB",label:"乙试验台",protocols:["Standard"]}
    ]
  };
}
export const registry=()=>new Registry(configuration());
export const selected={family:null,protocol:null,label:"合成试验报告"};
export function header(overrides:object={}){
  return {run:"Trial1",bench:"BenchA",specimen:"Cooler1",protocol:"Standard",meter:"MeterA",started:1000,seq:1,...overrides};
}
export function points(mw=500,mc=21000){
  return [0,2000,4000,6000,8000].map(tick=>({tick,mw,mc}));
}
export function trial(overrides:object={},measure=points(),notes=["计量稳定"],state:"void"|"close"="close",newline="\n"){
  return encode(header(overrides),measure,notes,state,newline);
}
export function full(){
  return Buffer.concat([
    trial(),
    trial({run:"Trial2",specimen:"Cooler2",seq:2,started:10000},points(800)),
    trial({run:"Trial3",bench:"BenchB",meter:"MeterB",specimen:"Pump1",started:12000},[],[],"void")
  ]);
}
export async function temporary<T>(body:(root:string)=>Promise<T>){
  const root=await mkdtemp(join(tmpdir(),"meter-test-"));
  try{return await body(root);}
  finally{await rm(root,{recursive:true,force:true});}
}
export async function put(root:string,name:string,contents:string|Uint8Array){
  const path=join(root,name);
  await writeFile(path,contents);
  return path;
}

export function idle(overrides:Record<string,unknown>={}, mw=50, ticks=[0,2000,4000,6000,8000], mc=21000){
  const {mw:power=50,ticks:scales=ticks,mc:temperature=mc,...fields}=overrides as {mw?:number;ticks?:number[];mc?:number};
  return {id:"Idle1",run:"Trial1",phase:"Warm",from:0,to:4000,bench:"BenchA",meter:"MeterA",
    started:1000,toleranceMw:10,points:(scales as number[]).map(tick=>({tick,mw:power,mc:temperature})),...fields};
}
export function idleFile(...records:object[]){
  return Buffer.from(JSON.stringify({records}));
}
