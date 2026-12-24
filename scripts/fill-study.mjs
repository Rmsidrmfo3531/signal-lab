// Child process of the server's study of the scalp's order types (fill_study.mjs, once_study.mjs): node scripts/fill-study.mjs <folder>.
// Public Gate.io files only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {runFillStudy} from '../fill_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: fill-study.mjs <folder>');
 say(await runFillStudy({dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
