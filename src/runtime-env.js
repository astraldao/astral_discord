import {readBoundedFile,replacePrivateFile} from './private-file.js';

export const runtimeVariables=[
  {key:'ASTRAL_BACKUP_TTS',label:'バックアップ読み上げ',default:'0',choices:['0','1'],help:'ONにする前にDiscord Developer PortalでMessage Content Intentを有効にしてください。'},
  {key:'VOICEVOX_BACKUP_THREADS',label:'合成スレッド上限',default:'2',choices:['1','2','3','4'],help:'既定は2。実行時はCPUの割り当てに合わせて制限します。'},
];
const valid=(item,value)=>item.choices.includes(value);
export function runtimeValueLabel(key,value){
  const item=runtimeVariables.find(v=>v.key===key);
  if(!item||!valid(item,value))return '未確認';
  return key==='ASTRAL_BACKUP_TTS'?value==='1'?'ON':'OFF':`${value}スレッド`;
}
export function validateRuntimeValues(values,{allowReset=false}={}){
  if(!values||typeof values!=='object'||Array.isArray(values)||![null,Object.prototype].includes(Object.getPrototypeOf(values)))throw new Error('起動設定の形式が不正です。');
  for(const [key,value] of Object.entries(values)){
    const item=runtimeVariables.find(d=>d.key===key);
    if(!item||!(allowReset&&value===null)&&!valid(item,value))throw new Error('許可されていない起動設定または値です。');
  }
  return values;
}
const different=(left,right)=>runtimeVariables.some(({key})=>left[key]!==right[key]);
export function projectRuntime(state,changes){
  const values={...state.values};
  for(const [key,value] of Object.entries(validateRuntimeValues(changes,{allowReset:true}))){
    if(value===null)delete values[key];else values[key]=value;
  }
  const effective={...state.base,...values};
  return {values,effective,pending:different(effective,state.running)};
}
export class RuntimeChanged extends Error{
  constructor(external=false){super('別の操作で設定が変わりました。最新の画面から選び直してください。');this.external=external;}
}
async function readValues(file){
  let bytes;
  try{bytes=await readBoundedFile(file,16384);}catch(e){if(e.code==='ENOENT')return {};throw e;}
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(data.version!==1||Object.keys(data).some(k=>!['version','values'].includes(k)))throw new Error('起動設定の形式が不正です。');
  return validateRuntimeValues(data.values);
}
export class RuntimeEnvStore{
  values={};tail=Promise.resolve();
  constructor(file,{base=process.env}={}){
    this.file=file;
    this.base=Object.fromEntries(runtimeVariables.map(d=>[d.key,valid(d,base[d.key])?base[d.key]:d.default]));
  }
  async load(){
    try{this.values=await readValues(this.file);}catch{throw new Error('保存済みの起動設定を確認できません。');}
    this.original={...this.values};this.running={...this.base,...this.values};return this;
  }
  apply(env){for(const {key} of runtimeVariables)env[key]=this.running[key];}
  snapshot(){
    const effective={...this.base,...this.values};
    return {values:{...this.values},original:{...this.original},base:{...this.base},effective,running:{...this.running},
      revision:JSON.stringify(this.values),pending:different(effective,this.running),changed:different(this.original,this.values)};
  }
  save(key,value,expected,check){
    if(typeof key!=='string')return Promise.reject(new Error('起動設定の項目が不正です。'));
    return this.saveChanges({[key]:value},expected,check);
  }
  async saveChanges(changes,expected,check=async()=>{}){
    const requested={...validateRuntimeValues(changes,{allowReset:true})};
    const task=this.tail.then(async()=>{
      const state=this.snapshot();
      if(state.revision!==expected)throw new RuntimeChanged();
      const {values}=projectRuntime(state,requested);
      if(await check()===false)throw new Error('設定を変更できません。');
      if(!different(values,this.values))return this.snapshot();
      await this.#write(values,async()=>{
        // An out-of-band edit must not be overwritten by an old control.
        if(expected!==JSON.stringify(await readValues(this.file)))throw new RuntimeChanged(true);
        if(expected!==this.snapshot().revision)throw new RuntimeChanged();
        return check();
      });
      return this.snapshot();
    });
    this.tail=task.catch(()=>{});return task;
  }
  async #write(values,verify){
    const bytes=JSON.stringify({version:1,values:validateRuntimeValues(values)},null,2)+'\n';
    await replacePrivateFile(this.file,bytes,verify);this.values={...values};
  }
  async restoreRunning(values){
    validateRuntimeValues(values);
    if(runtimeVariables.some(d=>!Object.hasOwn(values,d.key)))throw new Error('起動設定の復元情報が不足しています。');
    await this.#write({...values},()=>true);
  }
}
