import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { z } from "zod";
import { id, position, size } from "./drawing-primitives.js";
const MAX_BYTES=512*1024,MAX_TOTAL=4*1024*1024,MAX_ASSETS=32;
// Source-pixel rectangle, never a new file or destructive raster operation.
const px=z.number().int().min(0).max(1024),pixelSize=z.number().int().min(1).max(1024);
export const imageCropSchema=z.strictObject({x:px,y:px,width:pixelSize,height:pixelSize,naturalWidth:pixelSize,naturalHeight:pixelSize}).refine(c=>c.x+c.width<=c.naturalWidth&&c.y+c.height<=c.naturalHeight,"Crop must fit the source raster.");
export function assertImageCropAsset(crop,asset){
 if(crop&&(!asset||crop.naturalWidth!==asset.width||crop.naturalHeight!==asset.height))throw new Error("Crop source dimensions must match the admitted image.");
}
const round=n=>Math.round(n*1e6)/1e6;
function boundedImageSize(width,height){
 if(!Number.isFinite(width)||!Number.isFinite(height)||width<64||height<64||width>1000||height>1000)throw new Error("Image dimensions must be 64 to 1000.");
}
export function cropImage(element,crop,placement="center"){
 if(element.type!=="image")throw new Error("Crop requires an image.");
 if(!crop&&!element.crop)return element;
 if(crop&&element.crop&&(crop.naturalWidth!==element.crop.naturalWidth||crop.naturalHeight!==element.crop.naturalHeight))throw new Error("Crop source dimensions cannot change.");
 const prior=element.crop??{x:0,y:0,width:crop.naturalWidth,height:crop.naturalHeight};
 const next=crop??{x:0,y:0,width:prior.naturalWidth,height:prior.naturalHeight};
 // Retain current pixels-to-scene scale independently on both axes,
 // including deliberate aspect distortion. Default preserves scene center.
 const sx=element.width/prior.width,sy=element.height/prior.height;
 const width=round(sx*next.width),height=round(sy*next.height);
 boundedImageSize(width,height);
 let cx=element.x+element.width/2,cy=element.y+element.height/2;
 if(placement==="source"){
  // Native draws the source rectangle in local coordinates, then applies
  // mirror signs followed by rotation. Preserve the same world location
  // of each retained source pixel by transforming the source-center delta.
  const dx=(next.x+next.width/2-prior.x-prior.width/2)*sx*element.scale[0];
  const dy=(next.y+next.height/2-prior.y-prior.height/2)*sy*element.scale[1];
  const a=element.angle??0,c=Math.cos(a),s=Math.sin(a);
  cx+=dx*c-dy*s;cy+=dx*s+dy*c;
 }
 return {...element,x:round(cx-width/2),y:round(cy-height/2),width,height,crop:crop?{...crop}:null};
}
export function resizeImageProportionally(element,operation,asset){
 if(element.type!=="image")throw new Error("Proportional resize requires an image.");
 if(!asset)throw new Error("Admitted image dimensions are unavailable.");
 assertImageCropAsset(element.crop,asset);
 const region=operation.aspect==="source"?(element.crop??asset):element;
 const ratio=region.width/region.height;
 const width=operation.axis==="width"?operation.size:round(operation.size*ratio);
 const height=operation.axis==="height"?operation.size:round(operation.size/ratio);
 boundedImageSize(width,height);
 // Same explicit semantic x/y anchor as the existing two-axis resize.
 return {...element,width,height};
}
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
const crc32=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
export const selectedImageSchema=z.strictObject({generation:z.uuid(),connectionId:z.uuid(),sessionId:z.number().int().nonnegative(),revision:z.number().int().nonnegative(),requestId:z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),id,x:position,y:position,width:size,height:size,data:z.string().min(1).max(Math.ceil(MAX_BYTES/3)*4)});
// Picker normalizes an explicitly selected raster to PNG. Validate the actual
// normalized bytes, bounded decoded size and filter rows, and retain only the
// critical raster chunks. No path, URL, script, or arbitrary native file data.
export function admitSelectedPng(data){
 const bytes=Buffer.from(data,"base64");
 if(bytes.length>MAX_BYTES||bytes.toString("base64")!==data||!bytes.subarray(0,8).equals(signature))throw new Error("Invalid or oversized normalized PNG.");
 let offset=8,width=0,height=0,channels=0,ended=false,seenData=false,dataEnded=false;const chunks=[],parts=[];
 while(offset+12<=bytes.length){
  const length=bytes.readUInt32BE(offset),end=offset+12+length;
  if(end>bytes.length)throw new Error("Invalid PNG chunk length.");
  const type=bytes.toString("latin1",offset+4,offset+8),part=bytes.subarray(offset+8,end-4);
  if(!/^[A-Za-z]{4}$/.test(type)||crc32(bytes.subarray(offset+4,end-4))!==bytes.readUInt32BE(end-4))throw new Error("Invalid PNG chunk.");
  if(offset===8){
   if(type!=="IHDR"||length!==13)throw new Error("PNG header required.");
   width=part.readUInt32BE(0);height=part.readUInt32BE(4);channels=part[9]===6?4:part[9]===2?3:0;
   if(!width||!height||width>1024||height>1024||part[8]!==8||!channels||part[10]||part[11]||part[12])throw new Error("Only bounded normalized RGB/RGBA PNG is accepted.");
   chunks.push(bytes.subarray(offset,end));
  }else if(type==="IDAT"){
   if(dataEnded||ended)throw new Error("Invalid PNG raster order.");seenData=true;parts.push(part);chunks.push(bytes.subarray(offset,end));
  }else if(type==="IEND"){
   if(length!==0||!seenData||end!==bytes.length)throw new Error("Invalid PNG termination.");ended=true;chunks.push(bytes.subarray(offset,end));offset=end;break;
  }else{
   if(type[0]===type[0].toUpperCase()||["acTL","fcTL","fdAT","tRNS"].includes(type))throw new Error("Unsupported normalized PNG chunk.");
   if(seenData)dataEnded=true;
  }
  offset=end;
 }
 if(!ended||offset!==bytes.length)throw new Error("Incomplete PNG.");
 const row=width*channels+1,expected=row*height;
 const decoded=inflateSync(Buffer.concat(parts),{maxOutputLength:expected});
 if(decoded.length!==expected)throw new Error("PNG decoded size does not match header.");
 for(let y=0;y<height;y++)if(decoded[y*row]>4)throw new Error("Invalid PNG row filter.");
 const normalized=Buffer.concat([signature,...chunks]);const hash=createHash("sha256").update(normalized).digest("hex");
 return {id:hash,mimeType:"image/png",dataURL:"data:image/png;base64,"+normalized.toString("base64"),width,height,bytes:normalized.length,created:Date.now()};
}
export function createImageRegistry(){
 const entries=new Map();
 const referenced=(elements)=>new Set(elements.filter(e=>e.type==="image").map(e=>e.fileId));
 return {
  dimensions(id,candidate){const asset=entries.get(id)??(candidate?.id===id?candidate:null);return asset?{width:asset.width,height:asset.height}:null;},
  check(elements,candidate){this.checkMany(elements,candidate?[candidate]:[]);},
  checkMany(elements,candidates){
   const additions=new Map(candidates.filter(e=>!entries.has(e.id)).map(e=>[e.id,e]));
   for(const e of elements.filter(e=>e.type==="image")){
    const asset=entries.get(e.fileId)??additions.get(e.fileId);
    if(!asset)throw new Error("Image asset must be admitted by the local file picker first.");
    assertImageCropAsset(e.crop,asset);
   }
   if(entries.size+additions.size>MAX_ASSETS||[...entries.values(),...additions.values()].reduce((n,e)=>n+e.bytes,0)>MAX_TOTAL)throw new Error("Local presentation image capacity reached.");
  },
  add(candidate){if(candidate&&!entries.has(candidate.id))entries.set(candidate.id,candidate);},
  addMany(candidates){for(const e of candidates)this.add(e);},
  current(elements,includeBytes=false){const result={};for(const id of referenced(elements)){const e=entries.get(id);if(e){const {dataURL,...metadata}=e;result[id]=includeBytes?e:metadata;}}return result;},
  prune(scenes){const keep=new Set(scenes.flatMap(elements=>[...referenced(elements)]));for(const id of entries.keys())if(!keep.has(id))entries.delete(id);},
  clear(){entries.clear();},
 };
}
