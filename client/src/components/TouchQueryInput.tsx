import {useEffect,useId,useRef,useState} from "react";
import "./TouchQueryInput.css";

type Props={label:string;ariaLabel?:string;value:string;onChange:(value:string)=>void;kind?:"text"|"number"|"date"|"datetime";required?:boolean;disabled?:boolean;maxLength?:number;placeholder?:string};
const pad=(n:number)=>String(n).padStart(2,"0");
const today=()=>{const d=new Date();return String(d.getFullYear()).padStart(4,"0")+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());};
const datePart=(v:string)=>/^\d{4}-\d{2}-\d{2}/.test(v)?v.slice(0,10):"";
const timePart=(v:string)=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)?v.slice(11,19):"00:00";
function utcDate(year:number,month:number,day:number){
 const date=new Date(0);date.setUTCFullYear(year,month-1,day);date.setUTCHours(0,0,0,0);return date;
}
export function TouchQueryInput({label,ariaLabel,value,onChange,kind="text",required,disabled,maxLength,placeholder}:Props){
 const id=useId(),panelId=useId(),root=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
 const [open,setOpen]=useState(false),[numeric,setNumeric]=useState(false),[upper,setUpper]=useState(true);
 const [month,setMonth]=useState(1),[year,setYear]=useState(2026);
 const selection=useRef({start:0,end:0});
 const isDate=kind==="date"||kind==="datetime";
 const isNumber=kind==="number";
 const active=open&&!disabled;
 const numberPad=isNumber||(!isDate&&numeric);
 function rememberSelection(){
  const el=input.current;if(!el||isDate)return;
  selection.current={start:el.selectionStart??value.length,end:el.selectionEnd??value.length};
 }
 function show(){
  if(disabled)return;
  if(isDate){const d=datePart(value)||today();setYear(Number(d.slice(0,4)));setMonth(Number(d.slice(5,7)));}
  else {rememberSelection();setNumeric(false);}
  setOpen(true);
 }
 useEffect(()=>{
  if(!active)return;
  const outside=(e:MouseEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};
  const key=(e:KeyboardEvent)=>{if(e.key==="Escape"){setOpen(false);}};
  document.addEventListener("click",outside,true);document.addEventListener("keydown",key);
  return()=>{document.removeEventListener("click",outside,true);document.removeEventListener("keydown",key);};
 },[active]);
 useEffect(()=>{if(disabled)setOpen(false);},[disabled]);
 function edit(key:string){
  if(disabled)return;
  const a=Math.min(selection.current.start,value.length),b=Math.min(selection.current.end,value.length);
  let next=value,caret=a;
  if(key==="清除"){next="";caret=0;}
  else if(key==="⌫"){const start=a===b?Math.max(0,a-1):a;next=value.slice(0,start)+value.slice(b);caret=start;}
  else if(isNumber&&key==="±"){const negative=value.startsWith("-");next=negative?value.slice(1):"-"+value;caret=Math.max(0,Math.min(next.length,a+(negative?-1:1)));}
  else {const k=key==="空白"?" ":key;next=value.slice(0,a)+k+value.slice(b);caret=a+k.length;}
  // Allow intermediate minus/decimal while editing; native pattern checks final value.
  if(isNumber&&!/^-?(?:[0-9]*(?:\.[0-9]*)?)$/.test(next))return;
  if(maxLength!==undefined&&next.length>maxLength)return;
  selection.current={start:caret,end:caret};onChange(next);
  // Keep the caret for subsequent hardware input without forcing focus or opening
  // a second OS keyboard when an on-screen key is tapped.
  if(input.current===document.activeElement)requestAnimationFrame(()=>{try{input.current?.setSelectionRange(caret,caret);}catch{}});
 }
 function pickDate(d:string){
  if(disabled)return;
  onChange(d?(kind==="datetime"?d+"T"+timePart(value):d):"");
  if(kind==="date"||!d)setOpen(false);
 }
 function shiftMonth(delta:number){
  const d=utcDate(year,month+delta,1),y=d.getUTCFullYear();if(y<1||y>9999)return;
  setYear(y);setMonth(d.getUTCMonth()+1);
 }
 const keys=numberPad?["1","2","3","4","5","6","7","8","9","清除","0","⌫"]:Array.from(upper?"QWERTYUIOPASDFGHJKLZXCVBNM":"qwertyuiopasdfghjklzxcvbnm");
 const symbols=["-","_",".","/","@","+",":",",","#","(",")"];
 const first=utcDate(year,month,1).getUTCDay(),days=utcDate(year,month+1,0).getUTCDate();
 const years=Array.from({length:201},(_,i)=>1900+i);if(!years.includes(year))years.push(year);years.sort((a,b)=>a-b);
 const inputType=kind==="date"?"date":kind==="datetime"?"datetime-local":"text";
 return <div ref={root} className="touch-query-field" onKeyDown={e=>{if(active&&e.key==="Escape"){e.preventDefault();e.stopPropagation();setOpen(false);}}}>
  <label htmlFor={id}>{label}</label>
  <div className="touch-query-input-row">
   <input ref={input} id={id} aria-label={ariaLabel??label} aria-controls={active?panelId:undefined} type={inputType}
    inputMode={isNumber?"decimal":isDate?undefined:"text"} pattern={isNumber?"-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)":undefined}
    step={kind==="datetime"?1:undefined} value={kind==="datetime"?value.slice(0,19):value} required={required} disabled={disabled} maxLength={maxLength} placeholder={placeholder}
    autoComplete="off" onClick={show} onSelect={rememberSelection} onKeyUp={rememberSelection}
    onChange={e=>{onChange(e.target.value);selection.current={start:e.target.selectionStart??e.target.value.length,end:e.target.selectionEnd??e.target.value.length};}}/>
   <button type="button" className="secondary-button touch-query-toggle" disabled={disabled} aria-expanded={active} aria-controls={active?panelId:undefined}
    aria-label={(isDate?"日期選擇":"觸控鍵盤")+"："+(ariaLabel??label)} onClick={()=>active?setOpen(false):show()}>{isDate?"日曆":"鍵盤"}</button>
  </div>
  {active&&<div id={panelId} className={"touch-query-panel"+(numberPad?" touch-query-number-panel":"")} role="group" aria-label={(isDate?"觸控日曆":"觸控鍵盤")+"："+(ariaLabel??label)}>
   {isDate?<><div className="touch-query-calendar-heading">
    <button type="button" className="secondary-button" aria-label="上個月" onClick={()=>shiftMonth(-1)}>‹</button>
    <select aria-label="選擇年份" value={year} onChange={e=>setYear(Number(e.target.value))}>{years.map(y=><option key={y} value={y}>{y} 年</option>)}</select>
    <select aria-label="選擇月份" value={month} onChange={e=>setMonth(Number(e.target.value))}>{Array.from({length:12},(_,i)=><option key={i+1} value={i+1}>{i+1} 月</option>)}</select>
    <button type="button" className="secondary-button" aria-label="下個月" onClick={()=>shiftMonth(1)}>›</button>
   </div><div className="touch-query-calendar">
    {["日","一","二","三","四","五","六"].map(d=><span key={d} className="touch-query-weekday">{d}</span>)}
    {Array.from({length:first},(_,i)=><span key={"blank"+i} aria-hidden="true"/>)}
    {Array.from({length:days},(_,i)=>{const d=String(year).padStart(4,"0")+"-"+pad(month)+"-"+pad(i+1);return <button type="button" key={d} className="secondary-button touch-query-day" aria-label={d} aria-pressed={datePart(value)===d} onClick={()=>pickDate(d)}>{i+1}</button>;})}
   </div>{kind==="datetime"&&<label className="touch-query-time">時間<input type="time" step={1} aria-label="選擇時間" value={timePart(value)} onChange={e=>{if(e.target.value)onChange((datePart(value)||today())+"T"+e.target.value);}}/></label>}
   <div className="touch-query-actions"><button type="button" className="secondary-button" onClick={()=>{const d=today();setYear(Number(d.slice(0,4)));setMonth(Number(d.slice(5,7)));pickDate(d);}}>今天</button><button type="button" className="secondary-button" onClick={()=>pickDate("")}>清除</button><button type="button" className="primary-button" onClick={()=>setOpen(false)}>完成</button></div></>:<>
    {isNumber?<div className="touch-query-number-heading"><strong>數字輸入</strong><button type="button" className="secondary-button" aria-label="關閉數字鍵盤" onClick={()=>setOpen(false)}>×</button></div>:<div className="touch-query-actions"><button type="button" className="secondary-button" aria-pressed={!numeric} onClick={()=>setNumeric(false)}>英文字母</button><button type="button" className="secondary-button" aria-pressed={numeric} onClick={()=>setNumeric(true)}>數字／符號</button>{!numeric&&<button type="button" className="secondary-button" aria-pressed={upper} onClick={()=>setUpper(v=>!v)}>大小寫</button>}</div>}
    {numberPad?<>
    <div className="touch-query-keys numeric">{keys.map(k=><button type="button" className={"secondary-button"+(k==="清除"||k==="⌫"?" touch-query-number-edit":"")} key={k} aria-label={k==="⌫"?"退格":undefined} onPointerDown={e=>e.preventDefault()} onClick={()=>edit(k)}>{k}</button>)}</div>
    {isNumber?<div className="touch-query-number-footer"><button type="button" className="secondary-button" aria-label="切換正負號" onPointerDown={e=>e.preventDefault()} onClick={()=>edit("±")}>±</button><button type="button" className="secondary-button" aria-label="小數點" onPointerDown={e=>e.preventDefault()} onClick={()=>edit(".")}>.</button><button type="button" className="primary-button" onClick={()=>setOpen(false)}>完成</button></div>:<>
      <div className="touch-query-symbols" role="group" aria-label="其他符號">{symbols.map(k=><button type="button" className="secondary-button" key={k} onPointerDown={e=>e.preventDefault()} onClick={()=>edit(k)}>{k}</button>)}</div>
      <div className="touch-query-number-footer text-number-footer"><button type="button" className="secondary-button" onPointerDown={e=>e.preventDefault()} onClick={()=>edit("空白")}>空白</button><button type="button" className="primary-button" onClick={()=>setOpen(false)}>完成</button></div>
    </>}
    </>:<>
    <div className="touch-query-keys">{keys.map(k=><button type="button" className="secondary-button" key={k} onPointerDown={e=>e.preventDefault()} onClick={()=>edit(k)}>{k}</button>)}</div>
    <div className="touch-query-actions"><button type="button" className="secondary-button" onPointerDown={e=>e.preventDefault()} onClick={()=>edit("空白")}>空白</button><button type="button" className="secondary-button" aria-label="退格" onPointerDown={e=>e.preventDefault()} onClick={()=>edit("⌫")}>⌫</button><button type="button" className="secondary-button" onClick={()=>edit("清除")}>清除</button><button type="button" className="primary-button" onClick={()=>setOpen(false)}>完成</button></div>
    </>}
    {!isNumber&&<small>中文請使用裝置原生輸入法；亦可使用實體鍵盤。</small>}
   </>}
  </div>}
 </div>;
}
