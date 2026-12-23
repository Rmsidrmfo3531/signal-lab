// Child process of the server's index study (mark_study.mjs, once_study.mjs): node scripts/mark-study.mjs <folder>.
// Public Gate.io files only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {runMarkStudy} from '../mark_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: mark-study.mjs <folder>');
 say(await runMarkStudy({dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
