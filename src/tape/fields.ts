import {Problem,check} from "./lines.js";

export const maxTick=86_400_000;

export function key(value:unknown,at=0){
  check(typeof value==="string"&&/^[A-Za-z][a-zA-Z0-9_-]{0,47}$/u.test(value),
    "id",at,"使用以字母开头的登记编号");
  return value;
}

export function number(value:unknown,min:number,max:number,at=0){
  check(typeof value==="number"&&Number.isSafeInteger(value)&&value>=min&&value<=max,"number",at,"整数超出协议范围");
  return value;
}

export function decimal(value:string,min:number,max:number,at=0){
  check(/^-?(?:0|[1-9]\d{0,15})$/u.test(value)&&value!=="-0","decimal",at,"数值须为规范十进制整数");
  return number(Number(value),min,max,at);
}

export function label(value:unknown,at=0,max=160){
  check(typeof value==="string"&&value.trim()&&Array.from(value).length<=max&&
    !/[\u0000-\u001f\u007f]/u.test(value)&&value===value.normalize("NFC"),"label",at,"说明文字为空、过长或含控制字符");
  return value;
}

export function hex(value:unknown,at=0){
  check(typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value),"digest",at,"摘要须是小写 SHA-256");
  return value;
}

export function object(raw:unknown,keys:string[],at=0){
  check(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"object",at,"该项须是登记对象");
  const row=raw as Record<string,unknown>;
  check(Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key)),"fields",at,"录入字段与约定不符");
  return row;
}

export function list(raw:unknown,cap:number,at=0){
  check(Array.isArray(raw)&&raw.length<=cap,"list",at,"清单不是数组或内容过多");
  return raw as unknown[];
}

export function unique<T>(rows:T[],id:(row:T)=>string,code:string){
  const map=new Map<string,T>();
  for(const row of rows){
    const k=id(row);
    check(!map.has(k),code,0,"登记编号出现重复");
    map.set(k,row);
  }
  return map;
}

export function json(text:string,at=0):unknown{
  try{return JSON.parse(text);}
  catch{throw new Problem("json",at,"登记不是有效 JSON");}
}

export function decoded(bytes:Uint8Array,at=0){
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch{throw new Problem("utf8",at,"登记文件不是 UTF-8");}
}

export const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
