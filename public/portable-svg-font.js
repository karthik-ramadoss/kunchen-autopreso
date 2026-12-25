import {indicFaces,sha256} from "./noto-indic-profile.js";

import {fontNotice,inspectPinnedNativeFont,PINNED_WOFF2_SOURCE_COUNT} from "./pinned-native-fonts.js";
// User-selected local SFNT and exact pinned native WOFF2 fonts, embedded only in the resulting document.
// No platform font file traversal, remote retrieval, permanent font storage,
// or unverified CSS fallback. Limit to editable/installable embedding rights.
const MAX_FONT_BYTES=2*1024*1024, MAX_SFNT_FONTS=4, MAX_SELECTED_FONT_BYTES=16*1024*1024;
const fail=message=>{throw new Error(message);};

export function inspectPortableFont(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>MAX_FONT_BYTES)fail("Choose a bounded local TTF/OTF font.");
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const within=(offset,length,end=bytes.length)=>Number.isInteger(offset)&&Number.isInteger(length)&&offset>=0&&length>=0&&offset+length<=end;
  const tag=offset=>String.fromCharCode(...bytes.subarray(offset,offset+4));
  const signature=v.getUint32(0),format=signature===0x00010000?"truetype":signature===0x4f54544f?"opentype":null;
  const count=v.getUint16(4);if(!format||!within(12,count*16))fail("Unsupported local font format.");
  const tables=new Map();
  for(let i=0;i<count;i++){
    const p=12+i*16,name=tag(p),offset=v.getUint32(p+8),length=v.getUint32(p+12);
    if(!within(offset,length)||tables.has(name))fail("Invalid local font table.");tables.set(name,{offset,length});
  }
  const os=tables.get("OS/2"),cmap=tables.get("cmap");
  if(!os||os.length<10||!cmap||cmap.length<4)fail("Local font embedding rights or glyph mapping unavailable.");
  const flags=v.getUint16(os.offset+8);
  // Preview/print-only and restricted fonts are not admitted to editable SVG;
  // no-subsetting fonts may be embedded whole, never as a modified font.
  if((flags&~0x108)!==0)fail("Local font embedding rights do not permit this editable SVG.");
  const end=cmap.offset+cmap.length,n=v.getUint16(cmap.offset+2),maps=[];
  if(!within(cmap.offset+4,n*8,end))fail("Invalid local font glyph mapping.");
  for(let i=0;i<n;i++){
    const record=cmap.offset+4+i*8,platform=v.getUint16(record),encoding=v.getUint16(record+2),p=cmap.offset+v.getUint32(record+4);
    if(!(platform===0||platform===3&&(encoding===1||encoding===10))||!within(p,4,end))continue;
    const kind=v.getUint16(p);
    if(kind===12&&within(p,16,end)){
      const length=v.getUint32(p+4),groups=v.getUint32(p+12);
      if(!within(p,length,end)||!within(p+16,groups*12,p+length))continue;
      maps.push(code=>{let lo=0,hi=groups-1;while(lo<=hi){const mid=(lo+hi)>>1,g=p+16+mid*12,start=v.getUint32(g),stop=v.getUint32(g+4);if(code<start)hi=mid-1;else if(code>stop)lo=mid+1;else return v.getUint32(g+8)+code-start>0;}return false;});
    }else if(kind===4&&within(p,16,end)){
      const length=v.getUint16(p+2),segments=v.getUint16(p+6)/2;
      if(!Number.isInteger(segments)||!segments||!within(p,length,end)||!within(p+14,segments*8+2,p+length))continue;
      const ends=p+14,starts=ends+segments*2+2,deltas=starts+segments*2,ranges=deltas+segments*2;
      maps.push(code=>{if(code>0xffff)return false;for(let i=0;i<segments;i++){if(code>v.getUint16(ends+i*2))continue;const first=v.getUint16(starts+i*2);if(code<first)return false;const delta=v.getInt16(deltas+i*2),range=v.getUint16(ranges+i*2);if(!range)return ((code+delta)&0xffff)!==0;const at=ranges+i*2+range+2*(code-first);if(!within(at,2,p+length))return false;const glyph=v.getUint16(at);return glyph!==0&&((glyph+delta)&0xffff)!==0;}return false;});
    }
  }
  if(!maps.length)fail("Local font has no supported Unicode glyph map.");
  return {format,covers:text=>[...text].every(c=>/\s/u.test(c)||maps.some(m=>m(c.codePointAt(0))))};
}

async function inspectSelectedSfnt(bytes){
 const face=inspectPortableFont(bytes),digest=await sha256(bytes);
 const known=indicFaces.get(digest);if(!known)return face;
 return {...face,...known,sha256:digest,indic:true,order:0,weight:"400",covers:text=>[...text].every(c=>c.codePointAt(0)>=known.lo&&c.codePointAt(0)<=known.hi&&face.covers(c))};
}
const nativeLines=text=>String(text??"").replace(/\r\n?/g,"\n").split("\n");
function expectedNativeText(svg,native,appearance){
  const nodes=[...svg.querySelectorAll("text")],actual=nodes.map(n=>n.textContent??"");
  const expected=native.filter(e=>e.type==="text").flatMap(e=>nativeLines(e.text));
  if(appearance.frameRendering.enabled&&appearance.frameRendering.name)for(const e of native.filter(e=>e.type==="frame"))expected.push(...nativeLines(e.name));
  // Do not qualify a native export that dropped/truncated a required visible
  // line or generated frame title. Native text order is not identity.
  if(JSON.stringify([...actual].sort())!==JSON.stringify([...expected].sort()))fail("Native SVG omitted or altered text/frame titles; use PNG or adjust the scene.");
  return nodes;
}
function glyphsMatch(node,alias,doc,geometric=false){
  const text=node.textContent??"",family=node.getAttribute("font-family"),size=Number.parseFloat(node.getAttribute("font-size")),direction=node.getAttribute("direction")??"ltr";
  if(!family||!Number.isFinite(size)||size<=0||size>128||!['ltr','rtl'].includes(direction)||node.children.length||node.getAttribute("font-weight")||node.getAttribute("font-style"))return false;
  const canvas=doc.createElement("canvas"),ctx=canvas.getContext("2d",{willReadFrequently:true});if(!ctx)return false;
  const setFont=f=>{ctx.font=`${size}px ${f}`;ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.direction=direction;if(geometric)ctx.textRendering="geometricPrecision";};
  const metrics=f=>{setFont(f);const m=ctx.measureText(text);return [m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,m.actualBoundingBoxAscent,m.actualBoundingBoxDescent];};
  const a=metrics(family),b=metrics(alias);
  if(a.some((n,i)=>!Number.isFinite(n)||Math.abs(n-b[i])>.001))return false;
  const left=Math.max(0,a[1]),right=Math.max(a[0],a[2]),ascent=Math.max(0,a[3]),descent=Math.max(0,a[4]);
  if(left+right+8>4096||ascent+descent+8>512)return false;
  canvas.width=Math.ceil(left+right+8);canvas.height=Math.ceil(ascent+descent+8);
  const draw=f=>{ctx.clearRect(0,0,canvas.width,canvas.height);setFont(f);ctx.fillStyle="#000";ctx.fillText(text,left+4,ascent+4);return ctx.getImageData(0,0,canvas.width,canvas.height).data;};
  const x=draw(family),y=draw(alias);return x.every((n,i)=>n===y[i]);
}
// Use SVG's own layout for representative native line geometry. Canvas's
// implicit fallback advances can round differently from explicit face names.
function sameSvgPositions(node,stack,doc){
 const svg=doc.createElementNS("http://www.w3.org/2000/svg","svg");
 Object.assign(svg.style,{position:"fixed",left:"-10000px",top:"0",visibility:"hidden",pointerEvents:"none"});
 const native=node.cloneNode(true),portable=node.cloneNode(true);portable.setAttribute("font-family",stack);svg.append(native,portable);doc.body.append(svg);
 try{
   const n=native.getNumberOfChars();if(n!==portable.getNumberOfChars())return false;
   for(let i=0;i<n;i++){
     const a=native.getStartPositionOfChar(i),b=portable.getStartPositionOfChar(i),c=native.getEndPositionOfChar(i),d=portable.getEndPositionOfChar(i);
     if(![a.x-b.x,a.y-b.y,c.x-d.x,c.y-d.y].every(v=>Number.isFinite(v)&&Math.abs(v)<.02))return false;
   }
   return true;
 }finally{svg.remove();}
}
const base64=bytes=>{let value="";for(let i=0;i<bytes.length;i+=16384)value+=String.fromCharCode(...bytes.subarray(i,i+16384));return btoa(value);};

/** Keep actual SVG text elements, anchors, transforms and line contents.
 * Embed only explicit local, permitted faces shown to match all glyph runs.
 * Returns exact owned CSS for the native portable-reference verifier. */

export async function embedPortableText(svg,native,appearance,fontFiles,doc,fontSet,FontFaceClass){
  const nodes=expectedNativeText(svg,native,appearance);
  if(!nodes.length)return {css:"",aliases:new Set()};
  if(!fontFiles?.length||fontFiles.length>PINNED_WOFF2_SOURCE_COUNT+MAX_SFNT_FONTS||fontFiles.filter(f=>!/\.woff2$/i.test(f.name)).length>MAX_SFNT_FONTS||fontFiles.reduce((sum,f)=>sum+f.size,0)>MAX_SELECTED_FONT_BYTES)fail("Choose licensed local fonts within the complete pinned WOFF2 set, up to four TTF/OTF files and 16 MiB total input. Use PNG otherwise.");
  /** @type {Array<{face: FontFace, alias: string, bytes: Uint8Array, format: string, covers: (text:string)=>boolean, family?: string, order?: number, weight?: string, unicodeRange?: string, indic?: boolean}>} */
  const available=[];const used=new Set(),aliases=new Set(),seen=new Set();
  try{
    for(const file of fontFiles){
      if(!/\.(ttf|otf|woff2)$/i.test(file.name)||file.size>MAX_FONT_BYTES||!file.size)fail("Choose bounded local TTF/OTF or exact pinned native WOFF2 fonts only.");
      const bytes=new Uint8Array(await file.arrayBuffer()),info=/\.woff2$/i.test(file.name)?await inspectPinnedNativeFont(bytes):await inspectSelectedSfnt(bytes);
      if(info.sha256&&seen.has(info.sha256))continue;
      if(info.sha256)seen.add(info.sha256);
      if(info.family&&!info.indic&&!nodes.some(n=>n.getAttribute("font-family")?.split(",").map(f=>f.trim().replace(/^['" ]|['" ]$/g,"")).includes(info.family)&&[...(n.textContent??"")].some(c=>info.covers(c))))continue;
      const alias=info.family?"AutoPresoPinned"+info.family.replaceAll(" ","")+info.order:"AutoPresoPortable"+available.length;
      const descriptors=info.family?{unicodeRange:info.unicodeRange,weight:info.weight}:{};
      const face=await new FontFaceClass(alias,bytes.buffer,descriptors).load();
      available.push({...info,face,alias,bytes});
    }
    // Pinned split faces use distinct temporary aliases and native source order, never
    // picker order. Later source faces have precedence on overlapping ranges.
    available.sort((a,b)=>(a.order??0)-(b.order??0));
    for(const f of available)fontSet.add(f.face);
    const groups=new Map();for(const node of nodes){const family=node.getAttribute("font-family");const group=groups.get(family)??[];group.push(node);groups.set(family,group);}
    for(const [family,group] of groups){
      const lines=group.map(n=>n.textContent??"");
      const nativeStack=family?.split(",").map(n=>n.trim().replace(/^['"]|['"]$/g,""))??[];
      // Only exact selected native-family shards may compose a fallback
      // stack. Their source-declared range AND actual cmap must cover each
      // glyph; do not qualify a missing glyph via an implicit system fallback.
      const relevant=available.filter(f=>f.family&&(nativeStack.includes(f.family)||f.indic&&nativeStack[0]==="Excalifont")&&lines.some(line=>[...line].some(c=>f.covers(c))));
      const hasIndic=relevant.some(f=>f.indic);
      const stackOrder=[...nativeStack,...relevant.filter(f=>f.indic).map(f=>f.family)];
      const pinnedStack=stackOrder.flatMap(family=>relevant.filter(f=>f.family===family).slice().reverse().map(f=>f.alias)).join(", ");
      let match=null,stack="";
      if(pinnedStack&&lines.every(line=>[...line].every(c=>relevant.some(f=>f.covers(c))))&&group.every(n=>glyphsMatch(n,pinnedStack,doc,hasIndic)&&(!hasIndic||sameSvgPositions(n,pinnedStack,doc)))){
        match=relevant;stack=pinnedStack;
      }else{
        const single=available.find(f=>!f.family&&!lines.some(line=>/[\u0900-\u097f\u0c00-\u0c7f]/u.test(line))&&group.every(n=>f.covers(n.textContent??"")&&glyphsMatch(n,f.alias,doc)));
        if(single){match=[single];stack=single.alias;}
      }
      if(!match)fail("No selected embeddable local font matches the native text glyphs. No text has been substituted; use PNG or choose the exact font.");
      for(const f of match)used.add(f);aliases.add(stack);for(const node of group)node.setAttribute("font-family",stack);
    }
    const ordered=available.filter(f=>used.has(f));
    const notices=[...new Set(ordered.filter(f=>f.family).map(f=>f.family))].map(family=>"/* "+family+" font notice:\n"+fontNotice(family)+"\n*/");
    const css=[...notices,...ordered.map(f=>`@font-face{font-family:${f.alias};src:url(data:font/${f.format==="truetype"?"ttf":f.format==="woff2"?"woff2":"otf"};base64,${base64(f.bytes)}) format('${f.format}');font-weight:${f.weight??"normal"};font-style:normal;${f.family?"unicode-range:"+f.unicodeRange+";":""}}`)].join("\n");
    const style=svg.ownerDocument.createElementNS(svg.namespaceURI,"style");style.textContent=css;svg.insertBefore(style,svg.firstChild);
    return {css,aliases};
  }finally{for(const f of available)fontSet.delete(f.face);}
}
