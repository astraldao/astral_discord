import {githubHead,validSha} from './auto-update.js';
import {boundedResponseText} from './bounded-response.js';
export const UPDATER_PROTOCOL='2';
const validVersion=value=>typeof value==='string'&&value.length<=64&&/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value);
export async function githubRelease({fetcher=fetch}={}){
  const sha=await githubHead({fetcher});
  const signal=AbortSignal.timeout(15000);
  const response=await fetcher(`https://raw.githubusercontent.com/astraldao/astral_discord/${sha}/package.json`,{redirect:'error',signal});
  const text=await boundedResponseText(response,{signal});
  const version=JSON.parse(text).version;if(!validVersion(version))throw new Error('バージョン情報が不正です。');
  return {sha,version};
}
// No polling: work begins only after an explicit, checked admin request.
export function createManualUpdater({current,latest=githubRelease,prepare,apply,presence=()=>{},blocked=()=>false,now=Date.now,schedule=setTimeout,cancel=clearTimeout}){
  let candidate=null,checkedAt=null,phase='idle',error=null,checking=false,timer,closed=false;
  const active=()=>['preparing','switching'].includes(phase);
  const expired=()=>checkedAt!==null&&(now()<checkedAt||now()-checkedAt>=600000);
  const status=async()=>({supported:true,current:await current(),latest:candidate,checkedAt,phase,error,checking,expired:expired()});
  function requireCandidate(sha){
    if(closed)throw new Error('Botを停止しています。');
    if(blocked())throw new Error('再起動の処理中です。');
    if(active()||checking)throw new Error('別の更新操作を処理中です。');
    if(!candidate||!validSha(sha)||sha!==candidate.sha||expired())throw new Error('更新を確認し直してください。');
  }
  async function run(sha){
    timer=undefined;
    if(closed)return;
    try{
      const release=await prepare(sha);if(closed)return;
      phase='switching';const result=await apply(release);
      phase=result.rolledBack?'failed':'complete';error=result.rolledBack?'新版の起動に失敗したため、保存データと前の版を復元しました。':null;
    }catch(e){phase=e.code==='UPDATE_BUSY'?'blocked':'failed';error=e.code==='UPDATE_BUSY'?'操作・VC入室・ゲームが進行中です。終了後にもう一度更新してください。':'更新を完了できませんでした。現在の版を確認してください。';}
    finally{presence(false);}
  }
  return {status,get busy(){return active()||checking;},async request(action,sha){
    if(closed)throw new Error('Botを停止しています。');
    if(action==='status')return status();
    if(blocked())throw new Error('再起動の処理中です。');
    if(action==='check'){
      if(active()||checking)return status();
      if(checkedAt!==null&&!expired()&&now()-checkedAt<30000)return status();
      checking=true;
      try{
        const {sha,version}=await latest();
        if(closed||!validSha(sha)||!validVersion(version))throw new Error('更新情報を確認できません。');
        if(sha!==candidate?.sha){phase='idle';error=null;}
        candidate=Object.freeze({sha,version});checkedAt=now();
      }finally{checking=false;}
      return status();
    }
    if(action!=='start')throw new Error('更新操作が不正です。');
    requireCandidate(sha);
    if((await current()).sha===sha)throw new Error('この版はすでに稼働しています。');
    // A new check, shutdown or restart may have won during the disk read.
    requireCandidate(sha);
    phase='preparing';error=null;presence(true);timer=schedule(()=>void run(sha),1500);
    return status();
  },close(){closed=true;if(timer!==undefined)cancel(timer);presence(false);}};
}
