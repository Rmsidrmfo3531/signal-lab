// Child process of the server's multi-year factor study (long_study.mjs LongStudyJob):
// node scripts/long-study.mjs <input> <output> <workDir>. Reads the payload (the Gate.io real-account replay settings, no
// keys), runs the study on public Binance candles (chunk results kept in workDir, so a new start goes on from them) and
// writes the report as JSON. Progress goes to stdout, one JSON line at a time. When the server writes <workDir>/pause.flag
// (the nightly backtest or the one-year replay is running) it stops at a safe point with exit code 75 (started again after). Replay only: no orders, no account reads.
import fs from 'node:fs';
import path from 'node:path';
import {pacedGet,runLongStudy,PAUSE_EXIT_CODE,LONG_STUDY_PAUSE_FILE} from '../long_study.mjs';

const [input,output,workDir]=process.argv.slice(2);
const write=obj=>{fs.writeFileSync(output+'.tmp',JSON.stringify(obj));fs.renameSync(output+'.tmp',output)};
const shouldPause=()=>{try{return Boolean(workDir)&&fs.existsSync(path.join(workDir,LONG_STUDY_PAUSE_FILE))}catch{return false}};
try{
 if(!input||!output||!workDir)throw Error('USAGE: long-study.mjs <input> <output> <workDir>');
 const payload=JSON.parse(fs.readFileSync(input,'utf8'));
 const get=pacedGet({gapMs:payload?.options?.gapMs});
 const say=p=>{try{process.stdout.write(JSON.stringify(p)+'\n')}catch{}};
 const report=await runLongStudy({get,payload,workDir,onProgress:say,shouldPause,log:(...x)=>say({phase:'LOG',msg:x.join(' ')})});
 write(report);
 process.exitCode=0;
}catch(e){
 if(e?.code==='PAUSE'){process.exitCode=PAUSE_EXIT_CODE}
 else{
  try{if(output)write({ok:false,error:String(e?.code||e?.message||e).slice(0,300)})}catch{}
  process.exitCode=1;
 }
}
