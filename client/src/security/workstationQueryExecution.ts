export const executionModes=["MANUAL","EXECUTE","HIERARCHY"] as const;
export type QueryExecutionMode=typeof executionModes[number];
export const queryExecutionLabels:Record<QueryExecutionMode,string>={MANUAL:"手動執行",EXECUTE:"自動執行查詢",HIERARCHY:"自動開啟多層分頁查詢"};
export function hasRequiredQueryValues(parameters:readonly {name:string;isRequired:boolean;dataType:string}[],values:Record<string,string>){
 return parameters.every(p=>{
  const value=values[p.name]??"";
  if(!value.trim())return !p.isRequired;
  if(p.dataType==="NUMBER")return Number.isFinite(Number(value));
  if(p.dataType==="DATE"){
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
   const date=new Date(value+"T00:00:00Z");return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
  }
  return true;
 });
}
