// Excalidraw 0.18.0 public converter (MIT, Copyright (c) 2020 Excalidraw),
// pinned source 817d8c553c3389650f8b4503984a6d4a5d2f0c11:
// data/transform.ts::bindTextToContainer -> redrawTextBoundingBox -> wrapText.
// Its native rectangular bound text width is rectangle width minus 10. The
// detached rectangle is ONLY a measurement oracle; it never enters a canvas,
// canonical scene, history, export or caller-controlled input.
import {projectNativeDrawing} from "./native-drawing-projection.js";
import {matchingWrappedContent} from "./wrapped-text-content.js";
import {containsIndicText,qualifiedLocalIndicFonts} from "./indic-text-layout.js";
import {PINNED_NATIVE_FONTS} from "./pinned-native-fonts.js";

const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3001-\u303f\uff01-\uff60]/u;
const expandedPrimary=/[\p{Script=Greek}\p{Script=Cyrillic}\u00c0-\u024f]/u;
function rangeIntervals(range){
 const pairs=String(range).split(",").flatMap(raw=>{
   const part=raw.trim().match(/^U\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/i);
   if(!part)return [];
   return [[parseInt(part[1].replace(/\?/g,"0"),16),parseInt(part[2]??part[1].replace(/\?/g,"F"),16)]];
 }).sort((a,b)=>a[0]-b[0]);
 const combined=[];
 for(const [lo,hi] of pairs){
   const last=combined.at(-1);
   if(last&&last[1]+1>=lo)last[1]=Math.max(last[1],hi);else combined.push([lo,hi]);
 }
 return combined;
}
const rangesContain=(ranges,codepoint)=>ranges.some(([lo,hi])=>codepoint>=lo&&codepoint<=hi);
const broad=ranges=>ranges.length===1&&ranges[0][0]===0&&ranges[0][1]===0x10ffff;
const rangeContains=(range,codepoint)=>{const r=rangeIntervals(range);return !broad(r)&&rangesContain(r,codepoint);};
const weightOf=w=>w==="normal"?"400":String(w);
const faceFamily=f=>f.family.replace(/^["']|["']$/g,"");

// Single unsharded native faces use a default full Unicode range; that
// descriptor alone does not prove glyph coverage. Bind loaded face ranges
// and weights to the existing exact pinned native font identities and use
// the actual cmap range, never just a nominal CSS family.
function registeredPrimaryReady(faces,family,text){
 const records=PINNED_NATIVE_FONTS.filter(r=>r.family===family);
 if(!records.length)return false;
 const loaded=faces.filter(f=>faceFamily(f)===family).map(f=>({range:rangeIntervals(f.unicodeRange),weight:f.weight}));
 return [...text].filter(c=>!/\s/u.test(c)).every(c=>{
  const cp=c.codePointAt(0);
  return records.some(r=>{
   const declared=rangeIntervals(r.unicodeRange);
   return rangesContain(declared,cp)&&rangesContain(rangeIntervals(r.cmapRange),cp)&&loaded.some(f=>
    weightOf(f.weight)===weightOf(r.weight)&&rangesContain(f.range,cp)&&
    (JSON.stringify(f.range)===JSON.stringify(declared)||records.length===1&&broad(f.range)));
  });
 });
}

// Native font ID2 is intentionally a platform local family (Helvetica on
// Mac, Arial on Windows). FontFaceSet.check can be vacuously true for a
// missing local family. Confirm an actual local face via matching glyph
// pixels despite alternate generic fallbacks and match the native stack.
// Use an offscreen disposable canvas only; no font discovery, file reads,
// font download or installation. This local path is bounded Latin, Greek and Cyrillic.
function localHelveticaReady(text,doc){
 const canvas=doc?.createElement?.("canvas");const ctx=canvas?.getContext("2d",{willReadFrequently:true});
 if(!ctx)return false;
 canvas.width=4096;canvas.height=64;
 const sample="AaWwm iI1 09?"+[...new Set([...text].filter(c=>!/\s/u.test(c)))].join("");
 function measure(stack){
  ctx.clearRect(0,0,canvas.width,canvas.height);ctx.font="20px "+stack;
  ctx.textAlign="left";ctx.textBaseline="alphabetic";
  const m=ctx.measureText(sample);
  if(!Number.isFinite(m.width)||m.width<=0||m.width>4080)return null;
  ctx.fillStyle="#000";ctx.fillText(sample,8,40);
  return {width:m.width,pixels:ctx.getImageData(0,0,Math.ceil(m.width)+16,64).data};
 }
 const same=(a,b)=>!!a&&!!b&&Math.abs(a.width-b.width)<.001&&a.pixels.length===b.pixels.length&&a.pixels.every((x,i)=>x===b.pixels[i]);
 const native=measure('Helvetica, "Segoe UI Emoji"'),serif=measure("serif"),mono=measure("monospace");
 return ["Arial","Helvetica"].some(f=>{
   const a=measure(f+", serif"),b=measure(f+", monospace");
   return same(a,b)&&same(a,native)&&!same(a,serif)&&!same(a,mono);
 });
}
export function qualifiedWrapFonts(fontSet,family,fontSize,text,doc=globalThis.document){
 if(fontSet.status!=="loaded"||!fontSet.check(fontSize+'px "'+family+'"',text))return false;
 const faces=[...fontSet].filter(f=>f.status==="loaded");
 if(family!=="Excalifont"){
  // The pinned native stack uses Xiaolai exclusively for Excalifont. Never
  // qualify other fonts via a coincident OS CJK or emoji fallback.
  if(cjk.test(text)||!(/^[\x20-\x7e\u00c0-\u024f\p{Script=Greek}\p{Script=Cyrillic}\n]+$/u.test(text)))return false;
  if(family==="Helvetica")return localHelveticaReady(text,doc);
  return registeredPrimaryReady(faces,family,text);
 }
 if(containsIndicText(text)&&!qualifiedLocalIndicFonts(text,fontSize,doc))return false;
 for(const [pattern,expectedFamily] of [[cjk,"Xiaolai"],[expandedPrimary,family]]){
   const chars=[...text].filter(c=>pattern.test(c));
   if(!chars.length)continue;
   const contents=chars.join("");
   if(!fontSet.check(fontSize+'px "'+expectedFamily+'"',contents))return false;
   if(chars.some(char=>!faces.some(f=>faceFamily(f)===expectedFamily&&rangeContains(f.unicodeRange,char.codePointAt(0)))))return false;
 }
 return true;
}

export function observeFixedTextLayout(request,convert,restore,fontSet,fontFamilies){
 const {id,text,fontSize,fontFamily,fixedWidth}=request;
 const family=Object.keys(fontFamilies).find(k=>fontFamilies[k]===fontFamily);
 if(!family||!qualifiedWrapFonts(fontSet,family,fontSize,text))
  throw new Error("The qualified native fixed-width text font is not ready.");
 const rectangleId="native-wrap-measurement";
 const oracle=convert([{type:"rectangle",id:rectangleId,x:0,y:0,width:fixedWidth+10,
  height:Math.max(1000,32*fontSize*1.5+10),label:{text,fontSize,fontFamily}}],{regenerateIds:false});
 const rectangle=oracle.find(e=>e.id===rectangleId&&e.type==="rectangle");
 const label=oracle.find(e=>e.type==="text"&&e.containerId===rectangleId);
 if(!rectangle||rectangle.width!==fixedWidth+10||!label||label.originalText!==text||
   label.fontSize!==fontSize||label.fontFamily!==fontFamily||
   !Number.isFinite(label.height)||label.height<=0||!Number.isFinite(label.width)||label.width>fixedWidth+.51||
   !matchingWrappedContent(text,label.text))
  throw new Error("The native text wrapping oracle did not confirm bounded source content and width.");
 const wrappedText=label.text;
 const lines=wrappedText.split("\n");
 if(lines.length>32||wrappedText.length>192)
  throw new Error("Native fixed-width line layout exceeds the bounded adapter scope.");
 // No clipping, inferred glyph dimensions, non-native normalization or
 // stale copied layout. Each observed line must fit the selected width.
 for(const line of lines.filter(Boolean)){
  const [observed]=convert([{type:"text",id:"measure",x:0,y:0,text:line,fontSize,fontFamily}],{regenerateIds:false});
  if(!observed||!Number.isFinite(observed.width)||observed.width<=0||observed.width>fixedWidth+.51)
   throw new Error("Native text line exceeds the bounded fixed width.");
 }
 const [candidate]=projectNativeDrawing([{type:"text",id,x:0,y:0,text,fontSize,fontFamily,fixedWidth,wrappedText}],convert,restore);
 if(!candidate||candidate.type!=="text"||candidate.autoResize!==false||candidate.width!==fixedWidth||candidate.text!==wrappedText||
    candidate.originalText!==text||!Number.isFinite(candidate.height)||candidate.height<=0||Math.abs(candidate.height-label.height)>.01)
  throw new Error("The public native fixed-width projection is not confirmed.");
 return {id,width:candidate.width,height:candidate.height,wrappedText};
}
