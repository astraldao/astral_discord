import {planTurn,dialogueQuery,interpretTurn,modelContext,chooseTurn,nextQuestion} from './scenario-dialogue.js';
import {ScenarioStore,authorizeScope} from './scenario-store.js';
import {ScenarioBudget,readScenarioLimits} from './scenario-budget.js';
import {createScenarioAPI} from './scenario-openai.js';
import {invalidScenario} from './scenario-record.js';
import {parseScenarioQuery,similarQuery} from './scenario-query.js';

export const staleAfter=7*86400000;
const jst=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export const resetTime=ms=>jst.format(Math.ceil(ms/1000)*1000);
const stock={
  minute:'検索が続いたので、ひと息おいてくださいね。',user:'今日のあなたのWeb調査は上限に達しました。',
  guild:'このサーバーの今日のWeb調査は上限に達しました。',busy:'ただいま検索が混み合っています。',
  outage:'外部処理の不調を検知し、一時停止しています。',budget:'今月の残り予算では、安全に次の調査を始められません。',
  offline:'Web調査はお休み中です。',scope:'ここでは公開されたTRPGシナリオを探せます。例「CoCで2人、現代日本」や、作品名を「 」で囲んでお試しください。',
};
function limitNote(limit,phrase){
  const {reason,reset}=limit;
  if(reason==='scope')return stock.scope;
  const when=reset?`${resetTime(reset)}（日本時間）以降に再試行できます。`:reason==='busy'?'検索が終わり次第、再開できます。':'';
  const local=reason==='minute'?'再開後は「DBのみ」も使えます。':reason==='busy'?'お急ぎなら「DBのみ」をどうぞ。':'「DBのみ」で登録済みの作品を探せます。';
  return [phrase??stock[reason],when,local].filter(Boolean).join(' ');
}
const scope=ctx=>{
  if(!ctx.channel)throw invalidScenario();
  authorizeScope(ctx.guild,ctx.user,ctx.channel);
};
async function verify(authorize){if(await authorize()!==true)throw invalidScenario();}

export function createScenarioSearch({path,config,apiKey,privateStrings,fetcher,now=Date.now,timeout,starter=true}){
  const store=new ScenarioStore(path,{starter});
  const budget=new ScenarioBudget(store.db,config);
  const limits=budget.config,api=createScenarioAPI({budget,apiKey,privateStrings,fetcher,now,timeout});
  const notices=new Map();
  let active=0;
  async function notice(ctx,limit,authorize,local){
    if(!local&&api.enabled&&['minute','user','guild','busy'].includes(limit.reason)){
      const cached=notices.get(limit.reason);
      if(cached&&cached.until>now())return limitNote(limit,cached.phrase);
      if(active<limits.concurrent){
        active++;
        try{
          const reply=await api.request('luna',ctx,limit,authorize);
          if(reply.answer){
            notices.set(limit.reason,{phrase:reply.answer,until:now()+limits.noticeCooldownSeconds*1000});
            return limitNote(limit,reply.answer);
          }
        }finally{active--;}
      }
    }
    return limitNote(limit);
  }
  async function search(ctx,{value,previous={},local=false,similar,retry},authorize){
    scope(ctx);await verify(authorize);
    const {guild,user}=ctx;
    const limit=budget.admit(guild,user,now());
    if(limit)return {note:await notice(ctx,limit,authorize,local),blocked:true};
    const query=retry?{filters:retry.filters,similar:retry.example,latest:retry.latest,buzz:retry.buzz}:
      similar?similarQuery(similar,previous):parseScenarioQuery(value,previous);
    if(!query)return {note:stock.scope,blocked:true};
    return lookup(ctx,query,local,authorize);
  }
  async function lookup(ctx,query,local,authorize){
    const {guild}=ctx;
    // The local result is also the fallback, even on a failed refresh.
    let rows=store.find(guild,query),note='',source='DB';
    const web=query.latest||rows.length<limits.minimumResults||rows.some(r=>now()-r.checkedAt>=staleAfter);
    const rank=rows.length>1&&!query.filters.popular;
    let denied,checkedWeb=false;
    if(!local&&(web||rank)){
      if(!api.enabled){if(web)note=limitNote({reason:'offline'});}
      else if(active>=limits.concurrent)denied={reason:'busy'};
      else{
        active++;
        try{
          const result=await api.request(web?'web':'rank',ctx,{query,rows},authorize);
          if(result.reason)denied=result;
          else{
            await verify(authorize);
            if(web){
              checkedWeb=true;
              const {items,skipped}=result.answer;
              if(items.length){
                store.upsert(guild,items,now());
                rows=store.find(guild,query);
                source='DB＋Web';
                if(skipped)note=`出典や内容を確認できなかった${skipped}件は除外しました。`;
              }else if(rows.length)note='公式ページで確認できる追加情報は見つかりませんでした。';
            }else{rows=result.answer;source='DB · 条件順';}
          }
        }finally{active--;}
      }
    }
    if(denied)note=await notice(ctx,denied,authorize,local);
    let advisory='';
    if(query.buzz)advisory+=' 最近の話題性を裏付ける時系列データはありません。話題順には並べていません。';
    if(query.filters.popular)advisory+=' 公開お気に入り数を確認できた作品だけを比較します。最近の話題順ではありません。';
    await verify(authorize);
    const interrupted=denied?(web?'web':'rank'):null;
    const retryAt=denied?.reason==='outage'?denied.reset:denied?.reason==='busy'?0:null;
    return {filters:query.filters,rows,local,note:(note+advisory).trim(),advisory:advisory.trim(),source,similar:!!query.similar,interrupted,checkedWeb,retryAt,
      example:query.similar,latest:query.latest,buzz:query.buzz};
  }
  async function save(ctx,record,enabled,authorize){
    scope(ctx);await verify(authorize);
    return store.save(ctx.guild,ctx.user,record.sourceUrl,enabled,now());
  }
  async function turn(ctx,value,state,local,authorize){
    scope(ctx);await verify(authorize);
    let plan=planTurn(value,state,api.enabled&&!local&&!state.dbOnly);
    const dbOnly=state.dbOnly||plan.dbOnly;
    local=local||!!dbOnly;
    const message=(kind,more={})=>{
      const reply={kind,state,...more};
      if(dbOnly&&!reply.state.dbOnly)reply.state={...reply.state,dbOnly:true};
      return reply;
    };
    const retry=plan.action==='retry';
    if(retry&&!state.current)return message('question');
    // A reminder during the pause reuses the screen. It is not a new search.
    if(retry&&!local&&state.current.retryAt>now())return message('results');
    const limited=async limit=>message('notice',{note:await notice(ctx,limit,authorize,local)});
    if(retry||['search','interpret','similar','other','skip'].includes(plan.action)){
      const limit=budget.admit(ctx.guild,ctx.user,now());
      if(limit)return limited(limit);
    }
    if(plan.action==='interpret'){
      if(active>=limits.concurrent)return limited({reason:'busy'});
      active++;
      let response;
      try{response=await api.request('dialogue',ctx,modelContext(plan,state),authorize);}
      finally{active--;}
      if(response.reason){
        const result=await limited(response);
        result.note='今回の希望は読み取れませんでした。検索条件は変更していません。\n'+result.note;
        return result;
      }
      await verify(authorize);
      plan=interpretTurn(plan,state,response.answer);
    }
    const {action}=plan;
    if(action==='decline')return message('notice',{note:stock.scope});
    if(['help','shelf','end'].includes(action))return message(action);
    if(action==='reset'||action==='ask'){
      const asking=action==='reset'?'players':nextQuestion(state.current??{filters:{}},state.current?.rows??[],null,plan.question);
      return message('question',{state:{...(action==='reset'?{}:state),asking}});
    }
    if(action==='back'){
      const current=state.previous;
      if(!current)return message('notice',{note:'まだ前の検索はありません。'});
      return message('results',{state:{current,previous:state.current,asking:current.asking}});
    }
    if(action==='list')return state.current?message('results'):message('question');
    if(retry||['search','similar','other','skip'].includes(action)){
      const query=dialogueQuery(plan,state);
      if(!query)return message('number');
      const result=await lookup(ctx,query,local,authorize);
      const asking=result.interrupted&&!result.rows.length?null:nextQuestion(query,result.rows,plan.skipSlot);
      const current={...result,index:0,taste:query.taste,exclude:query.exclude,asking};
      return message('results',{state:{current,previous:plan.clear?null:retry?state.previous:state.current,asking}});
    }
    const choice=chooseTurn(plan,state);
    if(!choice)return message('number');
    if(action==='compare')return message('compare',{rows:choice.picks});
    const {base,selected,index}=choice;
    if(action==='save'||action==='remove'){
      const done=await save(ctx,selected,action==='save',authorize);
      return message('notice',{note:!done?'保存は50作品までです。':action==='save'?'この作品をあなたの候補に保存しました。':'この作品の保存を解除しました。'});
    }
    const next={...state,current:{...base,index},previous:base===state.current?state.previous:state.current,asking:null};
    return message(action==='details'?'details':'focus',{state:next,recommend:action==='recommend',facet:plan.facet});
  }
  return {
    search,turn,save,get online(){return api.enabled;},get busy(){return active>0;},
    list(ctx){scope(ctx);return store.list(ctx.guild,ctx.user);},
    stats(ctx){scope(ctx);return {...budget.stats(ctx.guild,ctx.user,now()),limits,active,online:api.enabled};},
    close(){store.close();},
  };
}

// Both registered guilds use one process-wide reserve, but disjoint catalogs,
// bookmarks and daily guild counters. Invalid settings never enable spending.
export async function loadScenarioSearch(env){
  const options={path:'data/scenarios.sqlite'};
  let config;
  try{config=await readScenarioLimits('data/scenario-search.json');}
  catch{console.warn('シナリオ検索の上限設定を確認してください。外部調査を停止しました。');}
  try{return createScenarioSearch({...options,config,apiKey:config?env.OPENAI_API_KEY:undefined,
    privateStrings:[env.DISCORD_TOKEN,env.BEATAPI_API_KEY]});}
  catch{console.warn('シナリオ検索の保存先を確認してください。検索を停止しました。');return null;}
}
