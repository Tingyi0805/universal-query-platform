import test from "node:test";
import assert from "node:assert/strict";
import {buildManagerPublicCandidate,evaluateManagerPublicDecision,managerPublicReceiptDigest} from "./datasetManagerPublicDisplay.repository.js";
const version="0000000000000001";
function input():Parameters<typeof buildManagerPublicCandidate>[0]{
 return {dataset:{datasetId:9,definitionVersion:version,sensitivityVersion:"0",patientAuditVersion:"0",policy:null,
 patientAudit:{configured:false,enabled:false,patientKeyColumn:null},
 managerApproval:{decisionId:"10",approvedBy:"2",dataSourceId:4,sourceConfigurationVersion:version}},
 columns:[{name:"TOTAL",dataType:"NUMBER",ordinal:0}],parameters:[],
 queries:[{id:21,receipt:{approval:{scope:"INTERNAL_SOURCE_MINIMIZED",datasetId:9,definitionVersion:version,dataSourceId:4,sourceConfigurationVersion:version,approvedBy:2,auditLogId:11,columns:["TOTAL"]},publicationStamp:"synthetic",datasetDecisionId:"10"}}]};
}
function decision(fingerprint:string,approve=true){
 return {DecisionId:"12",ActorId:"2",EventType:approve?"DATASET_MANAGER_PUBLIC_DISPLAY_APPROVED":"DATASET_MANAGER_PUBLIC_DISPLAY_REVOKED",
 ParametersJson:JSON.stringify({scope:"PUBLIC_NON_IDENTIFYING_SQL_V1",approved:approve,fingerprint,requestId:"e0392745-1d5c-4911-af4e-9d04b10dc823",confirmedNonIdentifying:approve})};
}
test("public review is independent of internal approval and bound to exact publication",()=>{
 const f=input(),candidate=buildManagerPublicCandidate(f);
 assert.equal(evaluateManagerPublicDecision(candidate).status,"UNAPPROVED");
 assert.equal(candidate.queryProofs["21"],managerPublicReceiptDigest(f.queries[0]!.receipt));
 const row=decision(candidate.fingerprint);
 assert.equal(evaluateManagerPublicDecision(candidate,row).status,"APPROVED");
 const changed=input();changed.queries[0]!.receipt.publicationStamp="synthetic-new";
 assert.equal(evaluateManagerPublicDecision(buildManagerPublicCandidate(changed),row).status,"STALE");
 assert.equal(evaluateManagerPublicDecision(candidate,decision(candidate.fingerprint,false)).status,"UNAPPROVED");
});
test("metadata, parameter and usage approval changes do not retain public approval",()=>{
 const candidate=buildManagerPublicCandidate(input()),row=decision(candidate.fingerprint);
 const type=input();type.columns[0]!.dataType="VARCHAR2";
 const params=input();params.parameters=[{name:"D",dataType:"DATE"}];
 const newUsage=input();newUsage.dataset={...newUsage.dataset,managerApproval:{...newUsage.dataset.managerApproval,decisionId:"20"}};newUsage.queries[0]!.receipt.datasetDecisionId="20";
 for(const change of [type,params,newUsage])assert.equal(evaluateManagerPublicDecision(buildManagerPublicCandidate(change),row).status,"STALE");
});
test("missing, ambiguous or unapproved column manifests and forged decision evidence fail closed",()=>{
 const bad=input();bad.columns.push({name:"EXTRA",dataType:"NUMBER",ordinal:1});
 assert.throws(()=>buildManagerPublicCandidate(bad),/MANAGER_PUBLIC_DISPLAY_NOT_READY/);
 const missing=input();missing.queries=[];
 assert.throws(()=>buildManagerPublicCandidate(missing),/MANAGER_PUBLIC_DISPLAY_NOT_READY/);
 const candidate=buildManagerPublicCandidate(input()),row=decision(candidate.fingerprint);
 const forged={...row,ParametersJson:JSON.stringify({...JSON.parse(row.ParametersJson),confirmedNonIdentifying:false})};
 assert.throws(()=>evaluateManagerPublicDecision(candidate,forged),/MANAGER_PUBLIC_DISPLAY_EVIDENCE_INVALID/);
 assert.throws(()=>evaluateManagerPublicDecision(candidate,{...row,EventType:"DATASET_USAGE_APPROVED"}),/MANAGER_PUBLIC_DISPLAY_EVIDENCE_INVALID/);
});
