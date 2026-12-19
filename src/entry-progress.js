import {setTimeout as delay} from 'node:timers/promises';

// One private reply per reservation. Coalesce intermediate edits while a
// previous one is in flight. Only the final edit needs to wait for delivery.
export function entryProgress(send){
  let pending,flushing,closed=false;
  async function flush(){
    try{
      while(pending){
        const render=pending;pending=undefined;
        try{
          const message=render();
          if(message!=null)await send(message);
        }catch{/* A private status update must not replay a Discord operation. */}
      }
    }finally{flushing=undefined;}
  }
  function publish(render,final=false){
    if(closed)return flushing??Promise.resolve();
    pending=render;closed=final;
    return flushing??=Promise.resolve().then(flush);
  }
  return {show:render=>publish(render),finish:render=>publish(render,true),get idle(){return flushing??Promise.resolve();}};
}

export const secondsLeft=(deadline,at=performance.now())=>Math.max(0,Math.ceil((deadline-at)/1000));
// Count from the public announcement. Slow private replies never lengthen
// the countdown, and a stalled event loop skips obsolete numbers.
export async function entryCountdown({deadline,signal,validate,show,now=()=>performance.now(),wait=delay}){
  let previous=Infinity;
  while(now()<deadline){
    signal.throwIfAborted();
    await validate();
    signal.throwIfAborted();
    const remaining=secondsLeft(deadline,now());
    if(!remaining)break;
    if(remaining<previous){previous=remaining;show(remaining);}
    const next=deadline-(remaining-1)*1000;
    await wait(Math.max(1,Math.ceil(next-now())),undefined,{signal});
  }
  signal.throwIfAborted();
}
