import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// user 2026-12-06 "크라임 자동 매매 ... 정지시켜줘": live crime-radar auto-entry is off unless CRIME_RADAR_AUTO_ENTRY=on.
test('crime-radar live auto-entry defaults to off',()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/process\.env\.CRIME_RADAR_AUTO_ENTRY\|\|'off'/);
 assert.doesNotMatch(src,/process\.env\.CRIME_RADAR_AUTO_ENTRY\|\|'on'/);
});
