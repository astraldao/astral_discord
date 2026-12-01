import {crc32} from 'node:zlib';
const imageError=()=>new Error('PNGまたはJPEGの画像を選んでください。壊れた画像は再保存してアップロードしてください。');
function dimensions(width,height,extension){
  if(!width||!height)throw imageError();
  return {width,height,extension,mime:extension==='png'?'image/png':'image/jpeg',alpha:false};
}
// Inspect bounded image structure without invoking an image decoder or external process.
// Discord still validates decoding when the image is applied.
export function inspectStaticRaster(buffer,maxBytes){
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>maxBytes)throw imageError();
  if(buffer.length>=33&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))){
    let offset=8,info,sawData=false,count=0;
    while(offset+12<=buffer.length&&++count<=4096){
      const length=buffer.readUInt32BE(offset),end=offset+12+length;if(end>buffer.length)throw imageError();
      const kind=buffer.toString('latin1',offset+4,offset+8),data=buffer.subarray(offset+8,end-4);
      if((crc32(buffer.subarray(offset+4,end-4))>>>0)!==buffer.readUInt32BE(end-4))throw imageError();
      if(!info){if(kind!=='IHDR'||length!==13)throw imageError();info=dimensions(data.readUInt32BE(0),data.readUInt32BE(4),'png');info.alpha=[4,6].includes(data[9]);}
      else if(kind==='IHDR'||kind==='acTL')throw imageError();
      if(kind==='tRNS')info.alpha=true;
      if(kind==='IDAT'&&length)sawData=true;
      if(kind==='IEND'){if(length||end!==buffer.length||!sawData)throw imageError();return info;}
      offset=end;
    }
    throw imageError();
  }
  if(buffer.length>=12&&buffer.readUInt16BE(0)===0xffd8&&buffer.readUInt16BE(buffer.length-2)===0xffd9){
    let offset=2,info;
    while(offset+4<=buffer.length){
      if(buffer[offset++]!==255)throw imageError();while(buffer[offset]===255)offset++;
      if(offset+3>buffer.length)throw imageError();
      const marker=buffer[offset++];if(marker===0xda){if(info)return info;throw imageError();}
      if(marker===0xd8||marker===0xd9||marker===0||marker>=0xd0&&marker<=0xd7)throw imageError();
      const length=buffer.readUInt16BE(offset);if(length<2||offset+length>buffer.length)throw imageError();
      if(marker===0xc0||marker===0xc2){if(length<8||buffer[offset+2]!==8||info)throw imageError();info=dimensions(buffer.readUInt16BE(offset+5),buffer.readUInt16BE(offset+3),'jpg');}
      offset+=length;
    }
  }
  throw imageError();
}
