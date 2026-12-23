// Child process of the server's settlement study (settle_study.mjs, once_study.mjs): node scripts/settle-study.mjs <folder>.
// Public Gate.io files only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {archiveReader} from '../gate_archives.mjs';
import {runSettleStudy} from '../settle_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: settle-study.mjs <folder>');
 // Three files at a time, each reader at most three in two seconds.
 say(await runSettleStudy({archives:[1,2,3].map(()=>archiveReader({gapMs:700})),dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
