import assert from "node:assert/strict";
import test from "node:test";
import { decodeDatasetApprovalRevision } from "./datasetManagementApproval.revision.js";

test("Dataset approval reads the native ROWVERSION as 16 exact hex digits", () => {
  assert.equal(
    decodeDatasetApprovalRevision(Buffer.from("00000000000000af", "hex")),
    "00000000000000af",
  );
  assert.equal(
    decodeDatasetApprovalRevision(Buffer.from("ffffffffffffffff", "hex")),
    "ffffffffffffffff",
  );
});

test("Dataset approval rejects VARCHAR, null and non-8-byte revisions", () => {
  for (const value of [null, undefined, 1, "00000000000000af", "0x00000000000000af",
    Buffer.alloc(7), Buffer.alloc(9), new Uint8Array(8)]) {
    assert.equal(decodeDatasetApprovalRevision(value), null);
  }
});

import {matchesOperationalRevisionProof} from "./datasetManagerDesignPreview.repository.js";
const anchor={approvalDecisionId:"10",approvedDefinitionVersion:"0000000000000001",dataSourceId:3,sourceConfigurationVersion:"0000000000000009"};
const proof={...anchor,previousDefinitionVersion:"0000000000000001",definitionVersion:"0000000000000002",previousMaxRows:100,maxRows:50};
test("operational revision proof binds the exact original approval, source and non-expanding cap",()=>{
 assert.equal(matchesOperationalRevisionProof(proof,anchor,proof.definitionVersion,50),true);
 for(const change of [{maxRows:101},{approvalDecisionId:"11"},{sourceConfigurationVersion:"0000000000000010"},{dataSourceId:4},{approvedDefinitionVersion:"0000000000000000"},{previousDefinitionVersion:"0000000000000003"},{definitionVersion:"0000000000000003"},{unexpected:true}])
  assert.equal(matchesOperationalRevisionProof({...proof,...change},anchor,proof.definitionVersion,50),false);
 assert.equal(matchesOperationalRevisionProof(proof,anchor,proof.definitionVersion,100),false);
});
