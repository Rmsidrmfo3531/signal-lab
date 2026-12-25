// fault_guard.mjs (audit 2026-12-25): a background job that fails is written down and the server goes on; an error outside a promise, or at the start, still ends it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {FaultGuard,faultPlace} from '../fault_guard.mjs';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),guard=JSON.stringify(new URL('../fault_guard.mjs',import.meta.url).href);
const run=(code,on=true)=>{const r=spawnSync(process.execPath,['--input-type=module','-e',(on?`import {FaultGuard} from ${guard};globalThis.faults=new FaultGuard({log:()=>{}}).install();`:'')+code],{encoding:'utf8'});return {code:r.status,out:r.stdout.trim()}};

test('a promise nobody caught ends a process without it, and does not with it',()=>{
 const code="Promise.reject(Object.assign(Error('no answer'),{code:'HTTP_502'}));setTimeout(()=>console.log('still here',globalThis.faults?.status().count??''),50)";
 assert.notEqual(run(code,false).code,0);const r=run(code);assert.deepEqual([r.code,r.out],[0,'still here 1']);
 // Whatever is thrown, also what is no error at all.
 assert.equal(run("Promise.reject();Promise.reject('text');Promise.reject(null);Promise.reject({get message(){throw Error('x')}});setTimeout(()=>console.log('still here'),50)").out,'still here');
});
test('an error outside a promise, or while the server starts, still ends the process',()=>{
 assert.notEqual(run("setTimeout(()=>{throw Error('x')},5);setTimeout(()=>console.log('no'),80)").code,0);
 const r=run("await Promise.reject(Error('start'));console.log('no')");assert.notEqual(r.code,0);assert.equal(r.out,'');
});
test('what is kept: how often and where, the same one once, twenty at most, never a key or a token',()=>{
 let now=1000;const said=[],g=new FaultGuard({now:()=>now,log:(...a)=>said.push(a.join(' '))}),make=(m,code)=>Object.assign(Error(m),code?{code}:{}),same=make('read ECONNRESET','ECONNRESET');
 for(let i=0;i<5;i++){now+=1000;g.note(same)}
 assert.equal(g.status().count,5);assert.equal(g.status().last.length,1);assert.deepEqual((({n,what,firstAt,at})=>[n,what,firstAt,at])(g.status().last[0]),[5,'ECONNRESET',2000,6000]);assert.match(g.status().last[0].place,/^fault_guard\.test\.mjs:\d+$/);
 assert.equal(said.length,1,'one that comes again and again does not fill the log');now+=600_000;g.note(same);assert.equal(said.length,2);assert.match(said[1],/6번째/);
 g.note(make('request to https://api.telegram.org/bot123456:AA-secret_token/sendMessage failed, key 0123456789abcdef0123456789abcdef bot99:zz'));const kept=JSON.stringify(g.status())+said.join('');
 assert.doesNotMatch(kept,/secret|0123456789abcdef|123456:|bot99/);assert.match(kept,/request to url# failed/);
 for(let i=0;i<40;i++){now+=1;g.note(make('m'+i))}assert.equal(g.list.length,20);assert.equal(g.status().last.length,10);assert.equal(g.status().last[0].message,'m39');
 assert.equal(faultPlace({stack:'Error: x\n    at node:internal/process:1:2\n    at Object.f (/srv/app/node_modules/a/b.js:3:4)\n    at async GateListingPaper.tick (file:///srv/app/gate_listing_paper.mjs:143:22)'}),'gate_listing_paper.mjs:143');assert.equal(faultPlace(null),null);
});
test('the server has it before anything else runs, the report shows it, it is shipped; the runners and ledgers catch their own as well',()=>{
 const src=read('server.mjs');assert.ok(src.indexOf('new FaultGuard().install()')>0&&src.indexOf('new FaultGuard().install()')<src.indexOf('const storage=prepareData('));
 assert.match(src,/registerSection\('faults',\(\)=>faults\.status\(\)\)/);assert.match(read('updater.mjs'),/'fault_guard\.mjs'/);
 for(const name of ['gateNetLive','gateNetPaper','gateListingPaper','gateWeakLive','gatePaper']){const calls=[...src.matchAll(new RegExp(name+'\\.(?:tick|check)\\(\\)([^;\\n]{0,8})','g'))];assert.ok(calls.length,name);assert.ok(calls.every(m=>m[1].startsWith('.catch(')),name)}
});
