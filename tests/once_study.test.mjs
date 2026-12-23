// The server's job around a study that is worked out once in a child process (once_study.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {OnceStudyJob} from '../once_study.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'once-'));
test('the job: lowest priority, no keys, once; a stop by the server is not a failed try; the files go into the report when done',()=>{
 const dir=tmp(),kids=[],prio=[];let busy=true;
 const spawn=(cmd,args,opts)=>{const c=Object.assign(new EventEmitter(),{pid:100+kids.length,stdout:new EventEmitter(),stderr:new EventEmitter(),killed:null,kill(s){this.killed=s}});kids.push({c,args,opts});return c};
 const make=(o={})=>new OnceStudyJob({directory:dir,name:'some-study',version:2,script:'child.mjs',outputs:{'scalp-gate/some-study/a.json':'a.json','scalp-gate/some-study/b.jsonl':'b.jsonl'},spawn,setPriority:(...a)=>prio.push(a),busy:()=>busy,now:()=>5,...o});
 let job=make();assert.equal(job.tick(),false,'another study is running');busy=false;assert.equal(make({enabled:false}).tick(),false);
 assert.equal(job.tick(),true);assert.equal(job.tick(),false);assert.deepEqual(prio,[[100,19]]);assert.deepEqual(Object.keys(kids[0].opts.env).sort(),['HOME','NODE_ENV','PATH']);assert.ok(kids[0].args[0].startsWith('--max-old-space-size='));
 kids[0].c.stdout.emit('data',Buffer.from('{"done":3,"total":9}\n{"do'));assert.equal(job.status().progress.done,3);assert.equal(job.status().status,'RUNNING');job.stop();assert.equal(kids[0].c.killed,'SIGTERM');
 job=make();assert.equal(job.status().status,'INTERRUPTED');assert.equal(job.status().attempts,0);assert.equal(job.tick(),true);
 kids[1].c.stdout.emit('data',Buffer.from('{"ok":false,"error":"COINS_NOT_READ 9"}\n'));kids[1].c.emit('exit',1);assert.equal(job.status().status,'FAILED');assert.match(job.status().error,/COINS_NOT_READ/);assert.deepEqual(job.files(),{});
 let told=0;job=make({onDone:()=>told++});assert.equal(job.tick(),true);kids[2].c.stdout.emit('data',Buffer.from('{"ok":true,"signals":4}\n'));kids[2].c.emit('exit',0);assert.equal(told,1);assert.equal(job.status().status,'DONE');assert.equal(job.tick(),false);
 fs.writeFileSync(path.join(dir,'some-study','a.json'),'{}');fs.writeFileSync(path.join(dir,'some-study','b.jsonl'),'\n');
 assert.deepEqual(Object.keys(make().files()),['scalp-gate/some-study/a.json','scalp-gate/some-study/b.jsonl']);assert.equal(make().tick(),false,'never twice');
 assert.equal(make({version:3}).status().status,'NONE','a new version runs again');assert.throws(()=>make({name:'../x'}),/ONCE_STUDY_OPTIONS/);
 job=make();job.sent(['scalp-gate/some-study/a.json']);assert.equal(job.status().sentAt,null);assert.deepEqual(Object.keys(make().files()),['scalp-gate/some-study/b.jsonl'],'one file that has gone does not go again');
 job=make();job.sent();assert.equal(job.status().sentAt,5);assert.deepEqual(make().files(),{},'once in the report repository is enough');
});
test('files that are there while the study goes on are handed over, each once, and again when they have changed',()=>{
 const dir=tmp(),make=()=>new OnceStudyJob({directory:dir,name:'long-study-x',script:'child.mjs',outputs:{'r/1.jsonl':'1.jsonl','r/2.jsonl':'2.jsonl'},spawn:()=>Object.assign(new EventEmitter(),{pid:0,stdout:new EventEmitter(),stderr:new EventEmitter(),kill(){}}),now:()=>7});
 const job=make();assert.deepEqual(job.files(),{});job.tick();fs.writeFileSync(path.join(dir,'long-study-x','1.jsonl'),'a\n');assert.deepEqual(job.files(),{'r/1.jsonl':'a\n'});job.sent(['r/1.jsonl']);assert.deepEqual(job.files(),{});assert.equal(job.status().sentAt,null);
 fs.writeFileSync(path.join(dir,'long-study-x','1.jsonl'),'ab\n');assert.deepEqual(make().files(),{'r/1.jsonl':'ab\n'});
 job.child.stdout.emit('data',Buffer.from('{"ok":true}\n'));job.child.emit('exit',0);job.sent(['r/1.jsonl']);assert.equal(job.status().sentAt,null,'finished, one file still to go');fs.writeFileSync(path.join(dir,'long-study-x','2.jsonl'),'c\n');assert.deepEqual(Object.keys(job.files()),['r/2.jsonl']);job.sent(['r/2.jsonl']);assert.equal(job.status().sentAt,7);assert.deepEqual(make().files(),{});
});
