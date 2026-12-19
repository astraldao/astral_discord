import {randomUUID} from 'node:crypto';

const writes=new Set(['check','start','restart-start']);
export function createUpdateClient({channel=process,supported=process.env.ASTRAL_UPDATER_PROTOCOL==='2',version='',timeout=35000}={}){
  const pending=new Map();
  let closed=false,writing=null;
  const unavailable={supported:false,current:{version,sha:null},latest:null,phase:'unavailable'};
  function take(id){
    const job=pending.get(id);if(!job)return;
    pending.delete(id);clearTimeout(job.timer);if(writing===id)writing=null;
    return job;
  }
  function receive(m){
    if(m?.type!=='update-rpc-result')return;
    const job=take(m.id);if(!job)return;
    if(m.error)job.reject(new Error('更新プロセスが操作を受け付けませんでした。'));else job.resolve(m.data);
  }
  function disconnect(){
    for(const id of pending.keys())take(id).reject(new Error('更新プロセスとの接続が切れました。'));
  }
  channel.on('message',receive);channel.on('disconnect',disconnect);
  return {request(action,sha){
    if(closed||!supported||!channel.connected)return action==='status'?Promise.resolve(unavailable):Promise.reject(new Error('更新用の起動環境を一度再導入してください。'));
    // One client serves both guilds, including while an older supervisor is still running.
    if(pending.size>=64||writing&&writes.has(action))return Promise.reject(new Error('別の操作を処理中です。'));
    return new Promise((resolve,reject)=>{
      const id=randomUUID();
      const fail=message=>take(id)?.reject(new Error(message));
      const timer=setTimeout(()=>fail('更新プロセスの応答がありません。'),timeout);
      pending.set(id,{resolve,reject,timer});if(writes.has(action))writing=id;
      const sent=error=>{if(error)fail('更新プロセスに接続できません。');};
      try{channel.send({type:'update-rpc',id,action,sha},sent);}catch{sent(true);}
    });
  },close(){closed=true;channel.off('message',receive);channel.off('disconnect',disconnect);disconnect();}};
}
