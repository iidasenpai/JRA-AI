import {strictNumber,parseBodyDelta} from './integrity';
// Raw source and absence reason survive normalization; missing values are never estimated.
export function readSourceIndex(value:any){
 const raw=String(value??'').trim(),text=raw.normalize('NFKC');
 if(/^(未|未経験)$/.test(text))return {value:'',evidence:{status:'no-experience',raw}};
 if(/^(?:-|--|－|―|—)$/.test(raw))return {value:'',evidence:{status:'not-provided',raw}};
 if(!raw)return {value:'',evidence:{status:'source-empty',raw}};
 const n=strictNumber(raw);if(n===null||n< -1000||n>1000)throw Error(`指数列に異常値: ${raw}`);
 return {value:String(n),evidence:{status:'observed',raw}};
}
// Only the current header, never a past-run record or previous mass.
export function readCurrentBody(block:string){
 const header=String(block||'').normalize('NFKC').replace(/[−―]/g,'-').split(/(?:^|\n)\s*\d{1,2}\/\d{1,2}(?=\s|$)/)[0];
 const match=header.match(/(?:馬体重\s*)?(\d{3})\s*(?:kg)?\s*\(\s*([+-]?\d+|初出走|前計不|計不)\s*\)/i);
 if(match){
  const mass=Number(match[1]),delta=parseBodyDelta(match[2]);
  if(mass<200||mass>999||(/^[-+]?\d+$/.test(match[2])&&delta===null))return {bodyWeight:'',bodyChange:'',evidence:{status:'invalid',raw:match[0]}};
  return {bodyWeight:match[1],bodyChange:delta===null?'':String(delta),evidence:{status:delta===null?'no-comparison':'observed',raw:match[0]}};
 }
 return {bodyWeight:'',bodyChange:'',evidence:{status:/未発表|発表前|計測前/.test(header)?'unannounced':'not-found-in-current-header',raw:''}};
}
