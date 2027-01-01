// Every fast move the score model is asked about (SCORE_DETECT: 2.5 % in seven 5m bars, 1.5 ATR, a turning bar), for coins in the top 200 of that hour.
// The same settings as the sig.mjs of the 2026-12-26 study, read from the kept bars. node sig5.mjs SRC OUT part parts   (OUT has names.json, rank.u8)
import fs from 'node:fs';
import {detectSymbolSignals} from '../../../long_backtest.mjs';
const [,,SRC,OUT,PART,PARTS]=process.argv,B5=3e5,H0=1601510400000,OFF=26496,S=JSON.parse(fs.readFileSync(OUT+'/names.json')),N=S.length,rk=fs.readFileSync(OUT+'/rank.u8'),HN=rk.length/N;
function npz(file){const b=fs.readFileSync(file);let e=b.length-22;while(b.readUInt32LE(e)!==0x06054b50)e--;let n=b.readUInt16LE(e+10),p=b.readUInt32LE(e+16);const o={};while(n--){let us=b.readUInt32LE(p+24),off=b.readUInt32LE(p+42);const nl=b.readUInt16LE(p+28),el=b.readUInt16LE(p+30),cl=b.readUInt16LE(p+32),name=b.toString('latin1',p+46,p+46+nl);let q=p+46+nl;const qe=q+el;while(q<qe){const id=b.readUInt16LE(q),z=b.readUInt16LE(q+2);let r=q+4;if(id===1){if(us===0xffffffff){us=Number(b.readBigUInt64LE(r));r+=8}if(b.readUInt32LE(p+20)===0xffffffff)r+=8;if(off===0xffffffff)off=Number(b.readBigUInt64LE(r))}q+=4+z}
 if(b.readUInt16LE(p+10)!==0)throw Error('compressed '+file);const s=off+30+b.readUInt16LE(off+26)+b.readUInt16LE(off+28),h=b.readUInt16LE(s+8),head=b.toString('latin1',s+10,s+10+h),a=b.buffer.slice(b.byteOffset+s+10+h,b.byteOffset+s+us);if(head.includes("'fortran_order': True"))throw Error('fortran '+file);o[name.replace('.npy','')]=head.includes('<i4')?new Int32Array(a):new Float32Array(a);p+=46+nl+el+cl}return o}
const from=Date.UTC(2021,0,1),to=Date.UTC(2026,11,25),out=[],t1=Date.now();
const settings={minMovePct:2.5,minMoveAtr:1.5,climaxVolume:0,rsiExtreme:50,wickShare:.35,maxRetracedBeforeEntry:.5,retracements:[.382,.5,.618],stopAtr:.25};
for(let k=+PART;k<N;k+=+PARTS){let any=false;for(let h=0;h<HN;h+=6)if(rk[h*N+k]<200){any=true;break}if(!any)continue;
 const z=npz(`${SRC}/c/${S[k]}.npz`),n=z.t.length;if(n<400)continue;const c={n,t:new Float64Array(n)};for(const [q,j] of [['o',0],['h',1],['l',2],['c',3],['v',4]]){c[q]=new Float64Array(n);for(let i=0;i<n;i++)c[q][i]=+z.x[5*i+j].toPrecision(7)}
 for(let i=0;i<n;i++){c.t[i]=H0+(z.t[i]+OFF)*B5;c.v[i]=c.c[i]>0?c.v[i]/c.c[i]:0}
 for(const s of detectSymbolSignals({symbol:S[k].replace('_',''),cols:c,from,to,detect:{zoneSignals:false,settings},trendAt:()=>null,btcTrendAt:()=>null})){const h=Math.floor((s.at-H0)/36e5);if(rk[h*N+k]<200)out.push(k+','+(s.at-H0)/B5)}}
fs.writeFileSync(`${OUT}/sig5_${PART}.csv`,out.join('\n')+(out.length?'\n':''));console.log('signals',PART,out.length,Math.round((Date.now()-t1)/1e3)+'s');
