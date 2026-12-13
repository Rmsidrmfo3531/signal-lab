// Local public research worker. No .env, private client, account or order code.
import fs from 'node:fs';
import path from 'node:path';
import {collectGateHistory,readCache,saveCache} from '../gate_history.mjs';
const dir=process.argv[2],output=path.join(dir,'result.json');
const progress=p=>process.stdout.write(JSON.stringify(p)+'\n');
const paused=()=>fs.existsSync(path.join(dir,'pause.flag'));
try{
 const input=readCache(path.join(dir,'input.json'));
 if(!input?.window)throw Error('WINDOW_MISSING');
 const {coverage}=await collectGateHistory({dir,window:input.window,size:input.size,
  onProgress:progress,shouldPause:paused});
 saveCache(output,{coverage});
}catch(e){
 const error=String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
 saveCache(output,{error});process.exitCode=e.code==='PAUSED'?75:1;
}
