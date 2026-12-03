import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { smokePortable } from '../scripts/smoke.mjs';
test('portable: bundled runtime boots and serves authenticated offline pages without system Node', {timeout:60000}, async()=>{
  const root=path.resolve(import.meta.dirname,'..');
  await promisify(execFile)(process.execPath,['--check',path.join(root,'public','app.js')],{windowsHide:true});
  const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const result=await smokePortable(root);
  assert.equal(result.version,version);assert.ok(result.referenceItems>0);assert.ok(result.recommendations>0);assert.equal(result.unknownVersionsReadOnly,true);assert.equal(result.paidRequests,0);
});
