// Child process of the server's second-by-second scalp study (scalp_study.mjs, once_study.mjs): node scripts/scalp-study.mjs <folder>.
// Public Gate.io files only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {runScalpStudy} from '../scalp_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: scalp-study.mjs <folder>');
 say(await runScalpStudy({dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
