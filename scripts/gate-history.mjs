// Local public research worker. No .env, private client, account or order code.
import fs from 'node:fs';
import path from 'node:path';
import {archiveReader} from '../gate_archives.mjs';
import {collectGateHistory,readCache,saveCache,gateReader} from '../gate_history.mjs';
const dir=process.argv[2],output=path.join(dir,'result.json');
const progress=p=>process.stdout.write(JSON.stringify(p)+'\n');
const paused=()=>fs.existsSync(path.join(dir,'pause.flag'));
try{
 const input=readCache(path.join(dir,'input.json'));
 if(!input?.window)throw Error('WINDOW_MISSING');
 const get=gateReader();get.archive=archiveReader();
 const data=await collectGateHistory({dir,get,window:input.window,size:input.size,
  onProgress:progress,shouldPause:paused});
 const {gateVenueStudy}=await import('../gate_venue_study.mjs');
 const result=await gateVenueStudy({dir,data,input,get,onProgress:progress,shouldPause:paused});
 saveCache(output,result);
}catch(e){
 const error=String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
 saveCache(output,{error});process.exitCode=e.code==='PAUSED'?75:1;
}
