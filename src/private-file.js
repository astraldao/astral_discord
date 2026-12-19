import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rename,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';

// Check the opened descriptor, then read at most the observed length plus
// one byte. Never allocate according to an untrusted or growing file.
export async function readBoundedFile(path,maxBytes){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await file.stat(),size=info.size;
    if(!info.isFile()||size>maxBytes)throw new Error('ファイルの種類または容量を確認してください。');
    const bytes=Buffer.allocUnsafeSlow(size+1);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,null);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset!==size)throw new Error('読み込み中にファイルが変わりました。');
    return bytes.subarray(0,size);
  }finally{await file.close();}
}

// The caller serializes writes and validates again *after* slow disk I/O.
export async function replacePrivateFile(path,bytes,verify){
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  const temp=`${path}.${randomUUID()}.tmp`;
  const file=await open(temp,'wx',0o600);
  try{
    try{await file.writeFile(bytes);}finally{await file.close();}
    if(await verify()===false)throw new Error('変更を保存できませんでした。');
    await rename(temp,path);
  }catch(error){await unlink(temp).catch(()=>{});throw error;}
}
