// Child process of the server's long backtest (long_backtest.mjs LongBacktestJob): node scripts/long-backtest.mjs <input> <output>.
// Reads the payload (the Gate.io real-account replay settings, no keys), runs the replay on public Binance candles and
// writes the report as JSON. Progress goes to stdout, one JSON line at a time. Replay only: no orders, no account reads.
import fs from 'node:fs';
import {binanceGet,runLongBacktest} from '../long_backtest.mjs';

const [input,output]=process.argv.slice(2);
const write=obj=>{fs.writeFileSync(output+'.tmp',JSON.stringify(obj));fs.renameSync(output+'.tmp',output)};
try{
 if(!input||!output)throw Error('USAGE: long-backtest.mjs <input> <output>');
 const payload=JSON.parse(fs.readFileSync(input,'utf8'));
 const get=binanceGet({gapMs:payload?.options?.gapMs});
 const report=await runLongBacktest({get,payload,onProgress:p=>{try{process.stdout.write(JSON.stringify(p)+'\n')}catch{}}});
 write(report);
 process.exitCode=0;
}catch(e){
 try{if(output)write({ok:false,error:String(e?.code||e?.message||e).slice(0,300)})}catch{}
 process.exitCode=1;
}
