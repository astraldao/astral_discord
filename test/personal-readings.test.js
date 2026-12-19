import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,stat,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalReadingsStore} from '../src/personal-readings.js';
import {readBoundedFile,replacePrivateFile} from '../src/private-file.js';

async function location(t){
  const dir=await mkdtemp(join(tmpdir(),'astral-readings-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,path:join(dir,'names.json')};
}
const user=i=>String(10000000000000000000n+BigInt(i)),value='ア'.repeat(40);

test('maximum legacy version 1 personal readings survive replacement, deletion, and a cold restart',async t=>{
  const {path}=await location(t);
  await writeFile(path,JSON.stringify({version:1,items:Array.from({length:1000},(_,i)=>({userId:user(i),reading:value}))}));
  assert.ok((await stat(path)).size>128*1024);
  let store=await new PersonalReadingsStore(path).load();
  assert.equal(store.get(user(999)),value);
  await assert.rejects(store.set(user(1000),value,null),/1000/);
  await store.set(user(1),null,value);
  await store.set(user(1000),'い'.repeat(40),null);
  store=await new PersonalReadingsStore(path).load();
  assert.equal(store.get(user(1)),null);
  assert.equal(store.get(user(1000)),'イ'.repeat(40));
  assert.equal(store.get(user(0)),value);
  assert.equal((await stat(path)).mode&0o777,0o600);
});
test('last authorization runs with a private complete temp file and leaves the old file intact on refusal',async t=>{
  const {dir,path}=await location(t),store=await new PersonalReadingsStore(path).load();
  await store.set(user(0),'もと',null);
  const before=await readFile(path);
  for(const next of ['あと',null]){
    let attempts=0,seen;
    await assert.rejects(store.set(user(0),next,'モト',async()=>{
      if(++attempts===1)return;
      const name=(await readdir(dir)).find(item=>item.endsWith('.tmp'));
      const copy=join(dir,name);
      seen={private:(await stat(copy)).mode&0o777,data:JSON.parse(await readFile(copy,'utf8'))};
      return false;
    }),/権限/);
    assert.equal(attempts,2);assert.equal(seen.private,0o600);
    assert.deepEqual(seen.data.items,next===null?[]:[{userId:user(0),reading:'アト'}]);
    assert.deepEqual(await readdir(dir),['names.json']);assert.deepEqual(await readFile(path),before);
    assert.equal(store.get(user(0)),'モト');
  }
  await store.set(user(0),'つぎ','モト');
  assert.equal(store.get(user(0)),'ツギ');
});
test('malformed, oversize, unnormalized and duplicate data never replace a good reading or appear in errors',async t=>{
  const {path}=await location(t),store=await new PersonalReadingsStore(path).load();
  const item={userId:user(17),reading:'カナ'};
  await store.set(item.userId,item.reading,null);
  for(const raw of ['PRIVATE',' '.repeat(192*1024+1),...[null,[null],[item,item],[{...item,reading:'かな'}],[{...item,userId:17}]].map(items=>JSON.stringify({version:1,items}))]){
    await writeFile(path,raw);
    await assert.rejects(store.load(),e=>!e.message.includes('PRIVATE')&&!e.message.includes(path));
    assert.equal(store.get(item.userId),'カナ');
  }
});
test('private files refuse unexpected input, retain a previous file on rollback and never follow cache links',async t=>{
  const {dir,path}=await location(t);
  await replacePrivateFile(path,'あ',()=>true);
  assert.equal((await readBoundedFile(path,3)).toString(),'あ');
  await assert.rejects(readBoundedFile(path,2));await assert.rejects(readBoundedFile(dir,1024*1024));
  await assert.rejects(replacePrivateFile(path,'OTHER',()=>false));
  assert.equal(await readFile(path,'utf8'),'あ');
  if(process.platform!=='win32'){
    const link=join(dir,'link');await symlink(path,link);
    await assert.rejects(readBoundedFile(link,32));
  }
});
