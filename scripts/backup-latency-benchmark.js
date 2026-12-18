// Run this same script on both revisions. Real warm synthesis, Opus and player.
// Permission checks have a fixed delay. No tokens, Discord or user inputs.
import {setTimeout as delay} from 'node:timers/promises';
import {createAudioPlayer,NoSubscriberBehavior} from '@discordjs/voice';
import {createPersistentVoice} from '../src/persistent-voice.js';
import {createSpeechEncoder} from '../src/opus-encoder.js';
import {createBackupReader} from '../src/backup-reader.js';
import {backupPlayerBehaviors,playBackupAudio} from '../src/backup-audio.js';

const accessMs=100,rows=[],calls=[];
const start={user:{id:'owner'},channelId:'text',customId:'read:start',async deferReply(){this.deferred=true;},async editReply(){},async reply(){}};
const player=createAudioPlayer({behaviors:{...backupPlayerBehaviors,noSubscriber:NoSubscriberBehavior.Play}});
let fault,worker,group,received,lastEnd,checks=0;
player.on('error',error=>{fault=error;});
const reader=createBackupReader({
  guild:{id:'local'},enabled:true,
  resolveTargets:async()=>({voice:{id:'voice'},text:{send:async()=>({async edit(){}})}}),
  authorize:async()=>{checks++;await delay(accessMs);},
  worker(){
    worker=createPersistentVoice();
    return {ready:worker.ready,close:worker.close,async stream(text,signal,receive,options){
      const call={group,parts:0,bytes:0};calls.push(call);
      await worker.stream(text,signal,wav=>{call.parts++;call.bytes+=wav.length-44;receive(wav);},options);
      call.cpuMs=worker.diagnostics.synthesisCpuMs;
    }};
  },
  async speaker(voice,signal){
    const encoder=createSpeechEncoder({signal});await encoder.ready;
    return {healthy:()=>!fault,close(){player.stop(true);encoder.close();},async play(source,options){
      const row={group};rows.push(row);
      await playBackupAudio(player,source,{...options,onStart(){
        const now=performance.now();options.onStart();
        row.startMs=Math.round(now-received);
        if(lastEnd!==undefined)row.gapMs=Math.round(now-lastEnd);
        Object.assign(row,reader.state.metrics.lastParts);
      }},()=>fault,encoder);
      lastEnd=performance.now();row.endMs=Math.round(lastEnd-received);
    }};
  },
});
async function post(kind,...messages){
  group=kind;received=performance.now();lastEnd=undefined;
  const previous=rows.length;
  for(const content of messages)reader.onMessage({guildId:'local',channelId:'text',author:{bot:false},content});
  await reader.idle();
  if(!reader.active||rows.length-previous!==messages.length||rows.at(-1).endMs===undefined)throw Error('incomplete playback');
}
try{
  await reader.handle(start);if(!reader.state?.ready)throw Error('reader not ready');
  checks=0;
  const greetings=['はい','こんにちは','よろしくお願いします。'];
  for(const text of greetings)await post('first',text);
  for(const text of greetings)await post('repeat',text);
  await post('queue','次の予定は午後八時からなのだ。','了解です。','ありがとう。');
  if(checks!==rows.length)throw Error('missing access checks');
  console.log(JSON.stringify({node:process.version,threads:worker.diagnostics.threads,engine:worker.diagnostics.engine,accessMs,checks,rows,calls},null,2));
}finally{await reader.close();player.stop(true);}
