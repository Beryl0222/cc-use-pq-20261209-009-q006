import {type Source} from "../tape/lines.js";
import {type Point,type Transaction} from "../tape/transactions.js";
import {type Assignment} from "./registry.js";

export interface Corrected {
  tick:number;
  mw:number;
  mc:number;
  rawMw:number;
  source:Source;
}

export interface Note {
  code:string;
  at:number;
  tick:number|null;
  message:string;
}

export function correctedMw(mw:number,scale:Assignment["device"]){
  return Math.floor((mw*scale.ppm+500_000)/1_000_000)+scale.biasMw;
}

export function adjust(point:Point,scale:Assignment["device"]){
  const {mw,tick,mc,source}=point;
  const corrected:Corrected={tick,mc,rawMw:mw,source,
    mw:correctedMw(mw,scale)};
  return corrected;
}

function measure(issue:string,point:Point,message:string):Note{
  return {code:issue,at:point.source.from,tick:point.tick,message};
}

export function calibrate(tape:Transaction, assignment:Assignment){
  const values:Corrected[]=[];
  const notes:Note[]=[];
  const {device}=assignment;
  const stop=assignment.method.phases.at(-1)!.to;
  let minimum=Infinity;
  let maximum=-Infinity;
  for(const point of tape.points){
    const corrected=adjust(point,device);
    if(point.tick>stop){
      notes.push(measure("outside_phase",point,"读数发生在登记试验时段之外"));
    }else if(tape.header.started+point.tick>=device.validUntil){
      notes.push(measure("calibration_ended",point,"测量期间仪器校准有效期结束"));
    }else if(point.mw>=device.capacityMw){
      notes.push(measure("sensor_range",point,"仪器原始读数已到量程"));
    }else if(corrected.mw<0){
      notes.push(measure("correction_negative",point,"校准后的功率为负"));
    }else{
      minimum=Math.min(minimum,corrected.mw);
      maximum=Math.max(maximum,corrected.mw);
      values.push(corrected);
    }
  }
  return {values,notes,minimum:values.length?minimum:null,maximum:values.length?maximum:null};
}

export function spread(points:Corrected[]){
  const [a]=points;
  if(!a) return null;
  let minTemperature=a.mc;
  let maxTemperature=a.mc;
  let minPower=a.mw;
  let maxPower=a.mw;
  for(const p of points.slice(1)){
    minTemperature=Math.min(minTemperature,p.mc);
    maxTemperature=Math.max(maxTemperature,p.mc);
    minPower=Math.min(minPower,p.mw);
    maxPower=Math.max(maxPower,p.mw);
  }
  return {minTemperature,maxTemperature,minPower,maxPower};
}
