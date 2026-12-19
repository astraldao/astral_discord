import test from 'node:test';
import assert from 'node:assert/strict';
import {freeStartStats,freeStartLine,recordFreeStart,playbackGap,gapStats,gapLine} from '../src/backup-timing.js';
import {backupReaderScreen} from '../src/backup-reader.js';

test('wait-free latency stores only 40 bounded durations, with an inclusive 300ms target',()=>{
  const metrics={started:45};
  for(let n=1;n<=45;n++)recordFreeStart(metrics,n*10);
  for(const bad of [NaN,-1,'PRIVATE',3600001])recordFreeStart(metrics,bad);
  assert.deepEqual(freeStartStats(metrics),{count:40,within:25,median:255,p95:430});
  assert.equal(metrics.freeStarts.length,40);
  assert.equal(metrics.freeStarts[0],60);
  assert.match(freeStartLine(freeStartStats(metrics)),/25\/40件.*300ms.*255ms.*430ms/);
  for(const freeStarts of [null,[],[true],['PRIVATE'],[0,1,-1],Array(41).fill(0)])assert.equal(freeStartStats({started:45,freeStarts}),null);
  assert.equal(freeStartStats({started:0,freeStarts:[1]}),null);
  assert.doesNotMatch(freeStartLine(freeStartStats({started:1,freeStarts:[44]})),/中央値|95%/);
});
test('voice timings exclude the five natural silence frames and skip incomplete or implausible measurements',()=>{
  const resource={silenceRemaining:0,silencePaddingFrames:5,playbackDuration:220,playStream:{readableEnded:true}};
  const state={resource,playbackDuration:320};
  assert.equal(playbackGap(state,resource),0);
  state.playbackDuration=540;assert.equal(playbackGap(state,resource),220);
  assert.equal(playbackGap(state,{}),undefined);
  for(const n of [319,321,65000,NaN,-1,undefined])assert.equal(playbackGap({...state,playbackDuration:n},resource),undefined);
  resource.silenceRemaining=1;assert.equal(playbackGap(state,resource),undefined);
  resource.silenceRemaining=0;resource.playStream.readableEnded=false;assert.equal(playbackGap(state,resource),undefined);
  for(const lastGapMs of [null,'PRIVATE',-1,21,66600])assert.equal(gapStats({lastGapMs}),null);
  assert.match(gapLine(gapStats({lastGapMs:0})),/0ms/);
});
test('a detail view distinguishes time spent queued from direct playback and does not contain raw samples or posts',()=>{
  const metrics={started:6,freeStarts:[150,300,310],overBudget:4,dropped:0,lastMs:1500,lastGapMs:140,
    lastParts:{queuedMs:1300,accessMs:195,firstAudioMs:15,playerMs:5,unused:'PRIVATE'}};
  const s={id:'123456789abc',textId:'text',voiceId:'voice',ready:true,phase:'waiting',queue:[{text:'PRIVATE'}],metrics};
  const describe=details=>backupReaderScreen(s,true,{details}).embeds[0].toJSON().description;
  assert.doesNotMatch(describe(false),/PRIVATE|待ちなし|音声待ち|内訳/);
  const detail=describe(true);
  assert.match(detail,/最長は順番待ち/);assert.match(detail,/待ちなし.*2\/3件/);assert.match(detail,/音声待ち.*140ms/);
  assert.doesNotMatch(detail,/PRIVATE|150,300,310/);
});
