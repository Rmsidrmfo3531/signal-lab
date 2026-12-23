// Child process of the server's crash study (crash_study.mjs CrashStudyJob): node scripts/crash-study.mjs <folder>.
// Public Gate.io candle files only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {archiveReader} from '../gate_archives.mjs';
import {runCrashStudy} from '../crash_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: crash-study.mjs <folder>');
 say(await runCrashStudy({archive:archiveReader({gapMs:500}),dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
