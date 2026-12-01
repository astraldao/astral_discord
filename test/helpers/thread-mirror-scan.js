import {createDeflate,crc32} from 'node:zlib';
import {Readable} from 'node:stream';

function chunk(type,data){
 const header=Buffer.alloc(8),checksum=Buffer.alloc(4);
 header.writeUInt32BE(data.length);header.write(type,4);
 checksum.writeUInt32BE(crc32(data,crc32(header.subarray(4))));
 return Buffer.concat([header,data,checksum]);
}

// A reproducible paper-sized RGB scan with fine lines and textured bands.
// Generate rows progressively so building the 600 dpi fixture needs no 100 MiB raster.
export async function scanFixture(dpi){
 const high=dpi===600,width=high?4961:2480,height=high?7016:3508,stride=width*3+1;
 const plain=Buffer.alloc(stride,246),line=Buffer.alloc(stride,46);plain[0]=line[0]=0;
 let state=5564;
 function* rows(){
  for(let y=0;y<height;y++){
   if(y%(high?8:2)!==0){yield y%103===0?line:plain;continue;}
   const row=Buffer.from(plain),end=stride-(high?900:120);
   for(let x=1;x<end;x++){state^=state<<13;state^=state>>>17;state^=state<<5;row[x]=state&255;}
   yield row;
  }
 }
 const blocks=[];
 for await(const bytes of Readable.from(rows()).pipe(createDeflate({level:3})))blocks.push(bytes);
 const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
 const density=Buffer.alloc(9);density.writeUInt32BE(Math.round(dpi/.0254));density.writeUInt32BE(density.readUInt32BE(0),4);density[8]=1;
 const parts=[Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('pHYs',density),chunk('IDAT',Buffer.concat(blocks))];
 const filler=13211697-parts.reduce((total,p)=>total+p.length,0)-24;
 if(filler<0||filler>1024*1024)throw new Error('Fixture size drifted');
 return Buffer.concat([...parts,chunk('rpAd',Buffer.alloc(filler)),chunk('IEND',Buffer.alloc(0))]);
}
