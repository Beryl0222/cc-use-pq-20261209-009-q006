import {type Ingested} from "./intake.js";
import {publish,type Scope} from "./reports.js";
import {digest} from "../tape/lines.js";

function html(value:unknown){
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

function number(value:number|null){
  return value===null?"无有效计量":html(value);
}

const statuses={eligible:"合格",over_limit:"超过限值",needs_review:"需复核",void:"作废"};

export function render(source:Ingested,filter:Scope){
  const report=publish(source,filter);
  const header=[
    "<!doctype html>",
    '<html lang="zh"><head><meta charset="utf-8">',
    "<title>"+html(filter.label)+"</title></head>",
    "<body><h1>"+html(filter.label)+"</h1>",
    "<p>试验报告摘要："+html(report.digest)+"</p>",
    "<p>原件摘要："+html(report.tape.sha256)+"</p>",
    "<table><caption>样品耗能复核</caption><thead>",
    "<tr><th>试验号</th><th>样品</th><th>结果</th><th>电量（mW·ms）</th></tr></thead><tbody>"
  ];
  for(const row of report.rows){
    header.push("<tr><td>"+html(row.run)+"</td><td>"+html(row.label)+"</td><td>"+
      html(statuses[row.state])+"</td><td>"+number(row.mwms)+"</td></tr>");
  }
  header.push("</tbody></table>");
  for(const row of report.rows){
    header.push("<section><h2>"+html(row.run)+"</h2><ul>");
    if(row.idle.enabled){
      header.push("<li>原始耗能："+number(row.idle.rawMwms)+"，空载校正："+
        number(row.idle.idleMwms)+"，净耗能："+number(row.idle.netMwms)+"</li>");
    }
    for(const phase of row.phases){
      header.push("<li>"+html(phase.phase)+"："+number(phase.mwms)+"，覆盖 "+number(phase.covered)+" 毫秒</li>");
    }
    if(row.idle.enabled){
      for(const phase of row.idle.phases){
        const label={cleared:"已校准",pending:"待核"}[phase.status];
        header.push("<li>空载 "+html(phase.phase)+"："+html(label)+"，原始 "+number(phase.rawMwms)+
          "，校正 "+number(phase.idleMwms)+"，净 "+number(phase.clampedMwms)+
          (phase.reasons.length?"，原因 "+html(phase.reasons.join("、")):"")+"</li>");
      }
    }
    for(const note of row.notes){
      header.push("<li>"+html(note.message)+"</li>");
    }
    header.push("</ul></section>");
  }
  header.push("</body></html>");
  const content=header.join("\n")+"\n";
  return {content,documentDigest:digest(content),reportDigest:report.digest,rows:report.rows.length};
}
