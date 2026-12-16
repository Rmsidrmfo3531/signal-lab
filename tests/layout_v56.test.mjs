import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
// The BingX 테스트넷 (실매매) page was removed on 2026-12-16 (Gate only); its layout tests went with it.
test('the removed BingX testnet slots stay gone and the news summary and sidebar caption are removed',()=>{
 for(const id of ['liveModeBadge','liveStatus','livePositions','liveSummary','liveClosed','liveSkipped','testnetSummarySection','liveArm'])assert.doesNotMatch(html,new RegExp(`id="${id}"`));
 for(const removed of ['structureList','structurePager','historyList','historyPager','scanRecentList','scanRecentPager','showWatchButton','scanPageControls','scanPageInfo'])assert.doesNotMatch(html,new RegExp(`id="${removed}"`));
 assert.doesNotMatch(html,/id="marketCommentary"|class="sidebar-footnote"/);
});
