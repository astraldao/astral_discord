import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {BoundedBytes} from './bounded-bytes.js';
import {SerialQueue} from './queue.js';

// Oversized mirror posts reserve this before downloading. The workshop uses the same native-image slot.
const queue=new SerialQueue();
export const imageWorkerBusy=()=>queue.size>0;
export function withImageWorker(operation,signal){
 const job=queue.add(operation,{signal});
 // Acquire an idle slot before returning so a workshop abort can immediately reach the child.
 void queue.pump();return job;
}

export function runImageWorker(script,input,{args=[],prefix,maxOutput,timeoutMs,signal,launcher=spawn}){
 const failure=(workerExit,timedOut=false)=>Object.assign(new Error('画像を変換できませんでした。'),{workerExit,timedOut});
 return new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(failure());return;}
  const bytes=new BoundedBytes(maxOutput);
  let child,stopped=false,settled=false,timedOut=false,timer;
  const stop=()=>{if(!stopped){stopped=true;child?.kill('SIGKILL');}};
  const finish=(success,exitCode)=>{
   if(settled)return;
   settled=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);
   if(success&&!stopped&&bytes.length)resolve(bytes.finish());else reject(failure(exitCode,timedOut));
   bytes.dispose();
  };
  try{
   child=launcher(process.execPath,['--max-old-space-size=64',fileURLToPath(script),...args],{
    stdio:['pipe','pipe','ignore'],env:{NODE_ENV:'production',UV_THREADPOOL_SIZE:'1',VIPS_CONCURRENCY:'1',MALLOC_ARENA_MAX:'2'},
   });
  }catch{finish(false);return;}
  timer=setTimeout(()=>{timedOut=true;stop();},timeoutMs);
  signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
  child.once('error',()=>finish(false));child.once('close',code=>finish(code===0,code));
  child.stdin.on('error',stop);child.stdout.on('error',stop);
  child.stdout.on('data',chunk=>{if(stopped||settled)return;try{bytes.append(chunk);}catch{stop();}});
  if(prefix)child.stdin.write(prefix);
  child.stdin.end(input);
 });
}
