// The browser reads only the File explicitly chosen by its user. Bound the
// compressed input and dimensions before decoding; re-encode as plain PNG.
const MAX_INPUT=8*1024*1024;
function dimensions(bytes,type){
 const b=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(type==="image/png"){
  if(bytes.length<24||![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v)||b.getUint32(12)!==0x49484452)throw new Error("Invalid PNG selection.");
  return [b.getUint32(16),b.getUint32(20)];
 }
 if(type!=="image/jpeg"||bytes[0]!==255||bytes[1]!==216)throw new Error("Choose a local PNG or JPEG image.");
 for(let i=2;i+4<bytes.length;){
  if(bytes[i++]!==255)break;
  while(bytes[i]===255)i++;
  const marker=bytes[i++];if(marker===0xd9||marker===0xda)break;
  if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
  const length=b.getUint16(i);if(length<2||i+length>bytes.length)break;
  if([0xc0,0xc1,0xc2].includes(marker)&&length>=8)return [b.getUint16(i+5),b.getUint16(i+3)];
  i+=length;
 }
 throw new Error("Unsupported JPEG header.");
}
export async function normalizeSelectedRaster(file){
 if(!file||!['image/png','image/jpeg'].includes(file.type)||file.size<1||file.size>MAX_INPUT)throw new Error("Choose one PNG or JPEG up to 8 MiB.");
 const bytes=new Uint8Array(await file.arrayBuffer());const [w,h]=dimensions(bytes,file.type);
 if(!w||!h||w>4096||h>4096||w*h>8*1024*1024)throw new Error("Image exceeds the bounded input dimensions.");
 const bitmap=await createImageBitmap(file);
 try{
  if(!bitmap.width||!bitmap.height||bitmap.width>4096||bitmap.height>4096||bitmap.width*bitmap.height>8*1024*1024)throw new Error("Decoded image is too large.");
  const fit=Math.min(1,1024/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(bitmap.width*fit));canvas.height=Math.max(1,Math.round(bitmap.height*fit));
  const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Raster normalization unavailable.");ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
  const displayScale=Math.max(64/Math.min(canvas.width,canvas.height),Math.min(1,400/Math.max(canvas.width,canvas.height)));
  const width=Math.round(canvas.width*displayScale),height=Math.round(canvas.height*displayScale);
  if(width>1000||height>1000)throw new Error("Image aspect ratio exceeds permitted display geometry.");
  const data=canvas.toDataURL("image/png").split(",")[1];
  if(!data||data.length>Math.ceil(512*1024/3)*4)throw new Error("Normalized PNG exceeds 512 KiB. Choose a smaller image.");
  return {data,width,height};
 }finally{bitmap.close();}
}
