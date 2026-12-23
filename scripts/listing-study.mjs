// Child process of the server's listing study (listing_study.mjs, once_study.mjs): node scripts/listing-study.mjs <folder>.
// Public market data of the exchanges only: no keys, no account, no orders. Progress and the result go to stdout, one JSON line each.
import {runListingStudy} from '../listing_study.mjs';
const dir=process.argv[2],say=o=>process.stdout.write(JSON.stringify(o)+'\n');
try{
 if(!dir)throw Error('USAGE: listing-study.mjs <folder>');
 say(await runListingStudy({dir,onProgress:say}));
}catch(e){say({ok:false,error:String(e?.code||e?.message||e).slice(0,200)});process.exitCode=1}
