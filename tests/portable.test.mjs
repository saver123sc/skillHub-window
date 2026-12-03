import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { smokePortable } from '../scripts/smoke.mjs';
test('portable: bundled runtime boots and serves authenticated offline pages without system Node', {timeout:60000}, async()=>{
  const result=await smokePortable(path.resolve(import.meta.dirname,'..'));
  assert.equal(result.version,'1.0.1');assert.ok(result.referenceItems>0);assert.ok(result.recommendations>0);assert.equal(result.unknownVersionsReadOnly,true);assert.equal(result.paidRequests,0);
});
