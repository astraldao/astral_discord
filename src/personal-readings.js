import {readBoundedFile,replacePrivateFile} from './private-file.js';

export class PersonalReadingError extends Error{}
export function personalReading(value){
  const reading=String(value).normalize('NFKC').trim().replace(/[ぁ-ゖ]/g,c=>String.fromCharCode(c.charCodeAt(0)+0x60));
  if(!/^[ァ-ヴー]{1,40}$/.test(reading))throw new PersonalReadingError('読み方は40文字以内のひらがな・カタカナ・長音で入力してください。');
  return reading;
}
const userId=value=>typeof value==='string'&&/^\d{17,20}$/.test(value);
// 1000 entries with a 20-digit ID and 40 full-width kana need ~164 KiB.
const maxBytes=192*1024,maxItems=1000;
export class PersonalReadingsStore{
  #items=new Map();
  tail=Promise.resolve();
  constructor(path){this.path=path;}
  async load(){
    try{
      const raw=await readBoundedFile(this.path,maxBytes),data=JSON.parse(raw.toString('utf8'));
      const items=new Map();
      if(data?.version!==1||!Array.isArray(data.items)||data.items.length>maxItems)throw new Error();
      for(const item of data.items){
        if(!userId(item?.userId)||items.has(item.userId)||typeof item.reading!=='string'||personalReading(item.reading)!==item.reading)throw new Error();
        items.set(item.userId,item.reading);
      }
      this.#items=items;
    }catch(e){if(e.code!=='ENOENT')throw new Error('本人用読み方データを読み込めません。');}
    return this;
  }
  get(id){return this.#items.get(id)??null;}
  set(id,value,expected,check=()=>{}){
    if(!userId(id))return Promise.reject(new PersonalReadingError('ユーザーIDを確認できません。'));
    const reading=value===null?null:personalReading(value);
    const verify=async()=>{
      if(await check()===false)throw new PersonalReadingError('権限を確認してから開き直してください。');
      if(expected!==undefined&&this.get(id)!==expected)throw new PersonalReadingError('読み方が変更されました。開き直してください。');
    };
    const run=this.tail.then(async()=>{
      await verify();
      if(this.get(id)===reading)return;
      const next=new Map(this.#items);
      if(reading===null)next.delete(id);else next.set(id,reading);
      if(next.size>maxItems)throw new PersonalReadingError('本人用の読み方は1000人まで登録できます。');
      const items=Array.from(next,([userId,reading])=>({userId,reading}));
      const bytes=JSON.stringify({version:1,items});
      if(Buffer.byteLength(bytes)>maxBytes)throw new PersonalReadingError('本人用読み方データの容量が上限を超えています。');
      await replacePrivateFile(this.path,bytes,verify);
      this.#items=next;
    });
    this.tail=run.catch(()=>{});return run;
  }
}
