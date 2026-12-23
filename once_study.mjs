// A study that the server works out once, from public files, in a child process of its own at the lowest priority: started when nothing else
// of that kind runs, gone on with after a restart, its result files handed to the report repository one time. No keys, no orders.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn as nodeSpawn} from 'node:child_process';

/** Written beside it first: a file that is there is a whole one. */
export const save=(file,data)=>{fs.writeFileSync(file+'.tmp',data);fs.renameSync(file+'.tmp',file)};
export const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}};

export class OnceStudyJob{
 /** name: folder and state file; version: a new one makes it run again; script: the child, given the folder (a JSON line on stdout for its
  * progress, the last one {ok, ...}); outputs: {path in the report repository: file in the folder}. */
 constructor({directory,name,version=1,script,outputs,spawn=nodeSpawn,now=Date.now,enabled=true,busy=()=>false,onDone=()=>{},log=()=>{},maxAttempts=6,heapMb=400,setPriority=(pid,p)=>os.setPriority(pid,p)}){
  if(!/^[a-z][a-z-]{2,30}$/.test(name)||!script||!outputs)throw Error('ONCE_STUDY_OPTIONS');
  Object.assign(this,{name,version,script,outputs,spawn,now,enabled,busy,onDone,log,maxAttempts,heapMb,setPriority});
  this.file=path.join(directory,name+'-state.json');this.dir=path.join(directory,name);this.child=null;this.progress=null;
  const s=read(this.file);this.state=s?.version===version?s:{version,status:'NONE',attempts:0,result:null,error:null};
  // Stopped with the server (an update): goes on from what it has, and that was no failed attempt.
  if(this.state.status==='RUNNING'){this.state.status='INTERRUPTED';this.state.attempts=Math.max(0,this.state.attempts-1)}
 }
 #save(){try{save(this.file,JSON.stringify(this.state))}catch(e){this.log('SAVE_FAILED',e?.message)}}
 tick(){
  const s=this.state;
  if(!this.enabled||this.child||s.status==='DONE'||s.attempts>=this.maxAttempts||this.busy())return false;
  s.attempts++;s.status='RUNNING';s.startedAt??=this.now();s.error=null;this.#save();fs.mkdirSync(this.dir,{recursive:true});
  const child=this.child=this.spawn(process.execPath,[`--max-old-space-size=${this.heapMb}`,this.script,this.dir],{stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'production'}});
  try{if(child.pid)this.setPriority(child.pid,19)}catch{}
  let buf='',err='',last=null;
  child.stdout?.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);try{const x=JSON.parse(line);if(x.ok!==undefined)last=x;else this.progress={...x,at:this.now()}}catch{}}});
  child.stderr?.on('data',d=>{err=(err+d).slice(-1000)});
  const end=code=>{
   if(this.child!==child)return;this.child=null;this.progress=null;
   if(code===0&&last?.ok)Object.assign(s,{status:'DONE',result:last,finishedAt:this.now()});
   else Object.assign(s,{status:'FAILED',error:String(last?.error||err.split('\n').filter(Boolean).at(-1)||'EXIT_'+code).slice(0,200)});
   this.log(s.status,s.error??JSON.stringify(s.result));this.#save();if(s.status==='DONE')try{this.onDone()}catch{}
  };
  child.on('exit',end);child.on('error',e=>{err+=String(e?.message||e);end(-1)});
  this.log('STARTED',s.attempts);return true;
 }
 stop(){try{this.child?.kill('SIGTERM')}catch{}}
 status(){const s=this.state;return {name:this.name,version:s.version,enabled:this.enabled,status:this.child?'RUNNING':s.status,attempts:s.attempts,startedAt:s.startedAt??null,finishedAt:s.finishedAt??null,progress:this.progress,error:s.error??null,result:s.result??null,sentAt:s.sentAt??null}}
 /** For the report repository: the files that are there and have not gone, also while the study goes on (it writes a file when all of it is
  * known), each until it has gone once (sent). */
 files(){
  if(this.state.sentAt)return {};const out={};
  for(const [to,from] of Object.entries(this.outputs))try{const f=path.join(this.dir,from);if(this.state.gone?.[from]!==fs.statSync(f).size)out[to]=fs.readFileSync(f,'utf8')}catch{}
  // Finished with a file missing: nothing is called sent.
  return out;
 }
 sent(names=Object.keys(this.outputs)){
  const gone=this.state.gone??={};for(const to of names){const from=this.outputs[to];try{if(from)gone[from]=fs.statSync(path.join(this.dir,from)).size}catch{}}
  if(this.state.status==='DONE'&&Object.values(this.outputs).every(f=>gone[f]!==undefined))this.state.sentAt??=this.now();this.#save();
 }
}
