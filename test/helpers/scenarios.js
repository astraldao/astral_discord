import {createScenarioSearch} from '../../src/scenario-search.js';
import {recordKeys} from '../../src/scenario-record.js';

export const owner={guild:'15000000000000001',channel:'15000000000000002',user:'15000000000000003'};
export const other={...owner,user:'15000000000000004'};
export const sub={...owner,guild:'15000000000000005'};
export const start=Date.parse('2027-02-15T12:00:00+09:00');
export const yes=async()=>true;
export const link=id=>`https://booth.pm/ja/items/${id}`;
export function item(id=1234,overrides={}){
  return {...Object.fromEntries(recordKeys.map(name=>[name,null])),
    title:'夜風の手紙'+id,circle:'架空出版',system:'CoC',edition:'6版',minPlayers:2,maxPlayers:3,voiceMin:120,voiceMax:180,
    genre:'ミステリー',format:'シティ',setting:'現代日本',summary:'夕暮れどき、駅に届いた一通の手紙を追う。',
    secretHo:true,ho:true,loss:'条件付き',lossCondition:'選択次第',newPC:'推奨',ongoingPC:'可',
    price:600,currency:'JPY',saleUrl:link(id),sourceUrl:link(id),...overrides};
}
export const usage={input_tokens:1000,input_tokens_details:{cached_tokens:100,cache_write_tokens:200,
  cache_write_tokens_details:{ttl_30m_tokens:200,ttl_12h_tokens:0}},output_tokens:200,output_tokens_details:{reasoning_tokens:120},total_tokens:1200};
export function response(body,items=[],changes={}){
  const type=body.text.format.name,web=type==='scenario_web',luna=type==='scenario_luna';
  const data=luna?{message:body.text.format.schema.properties.message.enum.at(-1)}:
    web?{items}:type==='scenario_dialogue'?{action:'ask',question:'mood',numbers:[],filters:[],like:[],avoid:[]}:{order:JSON.parse(body.input).candidates.map(r=>r.index).reverse()};
  const sources=items.flatMap(r=>[r.sourceUrl,r.referenceUrl].filter(Boolean).map(url=>({type:'url',url})));
  return {status:'completed',model:body.model,service_tier:'default',usage:luna?{...usage,output_tokens:26,output_tokens_details:{reasoning_tokens:0},total_tokens:1026}:usage,
    output:[{type:'reasoning',summary:[{text:'PRIVATE_REASONING'}]},
      ...(web?[{type:'web_search_call',status:'completed',action:{type:'search',sources,query:'PRIVATE_QUERY'}}]:[]),
      {type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(data),annotations:[]}]}],
    ...(web?{tool_usage:{web_search:{num_requests:1}}}:{}),...changes};
}
export function fixture(t,{handler=body=>response(body,[item()]),...options}={}){
  let time=start;
  const calls=[];
  const service=createScenarioSearch({path:':memory:',starter:false,apiKey:'SAMPLE-ONLY-KEY',now:()=>time,
    fetcher:async(url,options)=>{
      const body=JSON.parse(options.body);
      calls.push({url,body,options});
      const result=await handler(body,calls.length,options);
      return result instanceof Response?result:Response.json(result);
    },...options});
  t.after(()=>service.close());
  return {calls,service,time:()=>time,advance:ms=>time+=ms,set:ms=>time=ms,
    search:(value='CoC',ctx=owner,options={},auth=yes)=>service.search(ctx,{value,...options},auth),
    stats:(ctx=owner)=>service.stats(ctx)};
}
