// Child process of the server's statistics study (stats_study.mjs, once_study.mjs): node scripts/stats-study.mjs <folder>.
// Public Gate.io statistics only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {runStatsStudy} from '../stats_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: stats-study.mjs <folder>');
 say(await runStatsStudy({dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
