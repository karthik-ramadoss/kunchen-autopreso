// Native Excalidraw 0.18.0 rendered export only; no editable scene payload,
// external resources, arbitrary file paths or viewport screenshot fallback.
import {embedPortableText} from "./portable-svg-font.js";
import {containsIndicText} from "./indic-text-layout.js";
import {qualifiedWrapFonts} from "./native-fixed-text-layout.js";
import {MAX_RENDERED_SIDE,MAX_RENDERED_PIXELS,normalizeRenderedExportOptions} from "./rendered-export-scope.js";

const MAX_SIDE=MAX_RENDERED_SIDE,MAX_PIXELS=MAX_RENDERED_PIXELS;
const PNG_SIGNATURE=[137,80,78,71,13,10,26,10];
const SVG_NS="http://www.w3.org/2000/svg";

export function renderedExportAppearance(appState,options={}){
  const normalized=normalizeRenderedExportOptions(options);
  const frame=appState.frameRendering??{};
  if(!/^#[0-9a-f]{6}$/i.test(appState.viewBackgroundColor)||!['light','dark'].includes(appState.theme))throw new Error("Current drawing export appearance is not qualified.");
  return {exportBackground:normalized.background,viewBackgroundColor:appState.viewBackgroundColor,exportWithDarkMode:appState.theme==="dark",exportEmbedScene:false,exportScale:normalized.scale,
    frameRendering:{enabled:frame.enabled!==false,outline:frame.outline!==false,name:frame.name!==false,clip:frame.clip!==false,...normalized.frame}};
}
function dimensions(width,height,scale=1){
  if(![1,2,3].includes(scale))throw new Error("Unsupported native export scale.");
  const w=Math.ceil(width*scale),h=Math.ceil(height*scale);
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0||w>MAX_SIDE||h>MAX_SIDE||w*h>MAX_PIXELS)
    throw new Error("Natural export bounds exceed the 4096px / 16-megapixel local limit. No automatic rescaling.");
  return {width:w,height:h,scale};
}
function currentOrThrow(current){if(!current())throw new Error("Current drawing or export appearance changed (including the selected objects). Retry the current revision.");}
function hasVisibleText(native,appearance){
  return native.some(e=>e.type==="text")||appearance.frameRendering.enabled&&appearance.frameRendering.name&&native.some(e=>e.type==="frame");
}
// Pinned native Fonts.loadElementsFonts uses unique originalText glyphs and
// the same 16px family/fallback check before loading. Require already-ready
// registered bundled faces; never explicitly fetch or load font resources.
async function requireReadyFonts(native,fontSet,fontFamilies,fontDocument){
  const characters=new Map();
  for(const e of native.filter(e=>e.type==="text")){
    if(typeof e.originalText!=="string")throw new Error("Native text font readiness is unconfirmed.");
    const chars=characters.get(e.fontFamily)??new Set();for(const c of e.originalText)chars.add(c);characters.set(e.fontFamily,chars);
  }
  if(!characters.size)return;
  if(fontSet.status!=="loaded")throw new Error("The current native renderer font is not already ready; no additional font download will be attempted.");
  await fontSet.ready;
  if(fontSet.status!=="loaded")throw new Error("Native text font readiness is unconfirmed.");
  for(const e of native.filter(e=>e.type==="text"&&e.autoResize===false&&containsIndicText(e.originalText))){
    const family=Object.keys(fontFamilies).find(k=>fontFamilies[k]===e.fontFamily);
    if(!family||!qualifiedWrapFonts(fontSet,family,e.fontSize,e.originalText,fontDocument))
      throw new Error("The current native Hindi/Telugu font is not already ready; no additional font download will be attempted.");
  }
  const registered=new Set([...fontSet].map(f=>f.family.replace(/^['"]|['"]$/g,"")));
  for(const [id,chars] of characters){
    const family=Object.keys(fontFamilies).find(k=>fontFamilies[k]===id);
    const stack=family==="Excalifont"?`${family}, Xiaolai, Segoe UI Emoji`:`${family}, Segoe UI Emoji`;
    const required=family==="Excalifont"?[family,"Xiaolai"]:family==="Helvetica"?[]:[family];
    if(!family||required.some(name=>!registered.has(name))||!fontSet.check(`16px ${stack}`,[...chars].join("")))
      throw new Error("The current native renderer font is not already ready; no additional font download will be attempted.");
  }
}
async function verifyPng(blob,expected){
  if(!(blob instanceof Blob)||blob.type!=="image/png"||blob.size>MAX_PIXELS*4+1024*1024||blob.size<33||!expected)throw new Error("Native PNG output was not qualified.");
  const a=new Uint8Array(await blob.arrayBuffer()),v=new DataView(a.buffer);
  if(!PNG_SIGNATURE.every((n,i)=>a[i]===n)||String.fromCharCode(...a.slice(12,16))!=="IHDR"||v.getUint32(16)!==expected.width||v.getUint32(20)!==expected.height)throw new Error("Native PNG dimensions do not match the natural export.");
  let pos=8,ended=false;
  while(pos+12<=a.length){const length=v.getUint32(pos),type=String.fromCharCode(...a.slice(pos+4,pos+8)),next=pos+12+length;
    if(next>a.length||["tEXt","iTXt","zTXt"].includes(type))throw new Error("Native PNG contains unqualified metadata or invalid structure.");
    pos=next;if(type==="IEND"){ended=length===0&&pos===a.length;break;}
  }
  if(!ended)throw new Error("Native PNG output is incomplete.");
}
// Excalidraw 0.18.0 staticSvgScene.ts emits the image clip-path in
// the SVG element namespace (rather than an unqualified presentation
// attribute), and its cropped image clip rect lacks the existing native
// crop mask origin. Normalize only these exact generated structures. All
// actual radius, pose, raster, mask and rotation remain native-owned.
function normalizeNativeImageClips(svg,native){
 const rounded=native.filter(e=>e.type==="image"&&e.roundness);
 if(!rounded.length)return;
 const nodes=[...svg.querySelectorAll("*")];
 const unsupported=()=>{throw new Error("Native rounded image SVG clipping could not be qualified. Use PNG.");};
 const unique=(predicate)=>{const matches=nodes.filter(predicate);if(matches.length!==1)unsupported();return matches[0];};
 const near=(n,key,expected)=>n.hasAttribute(key)&&Number.isFinite(Number(n.getAttribute(key)))&&Math.abs(Number(n.getAttribute(key))-expected)<1e-6;
 const rect=(node)=>{if(node.namespaceURI!==SVG_NS||node.children.length!==1||node.firstElementChild.localName!=="rect"||node.firstElementChild.namespaceURI!==SVG_NS)unsupported();return node.firstElementChild;};
 for(const image of rounded){
  const clipId="image-clipPath-"+image.id,reference="url(#"+clipId+")";
  const clip=unique(n=>n.id===clipId);
  if(clip.localName!=="clipPath"||clip.hasAttribute("transform")||clip.hasAttribute("clipPathUnits"))unsupported();
  const shape=rect(clip);
  if(!near(shape,"width",image.width)||!near(shape,"height",image.height)||!shape.hasAttribute("rx")||!shape.hasAttribute("ry"))unsupported();
  // Exact pinned adaptive radius: preserve the native value and verify
  // the emitted clip geometry, including its size-dependent cutoff.
  const effective=Math.min(Math.min(image.width,image.height)*0.25,image.roundness.value??32);
  if(image.roundness.type!==3||!Number.isFinite(effective)||effective<0||!near(shape,"rx",effective)||!near(shape,"ry",effective))unsupported();
  const useGroup=unique(n=>n.getAttributeNS(SVG_NS,"clip-path")===reference||n.getAttribute("clip-path")===reference);
  if(useGroup.localName!=="g"||useGroup.namespaceURI!==SVG_NS||useGroup.children.length!==1||useGroup.firstElementChild.localName!=="use")unsupported();
  if(image.crop){
   const maskId="mask-image-crop-"+image.id;
   if(useGroup.getAttribute("mask")!=="url(#"+maskId+")")unsupported();
   const mask=unique(n=>n.id===maskId);
   if(mask.localName!=="mask")unsupported();
   const cropRect=rect(mask);
   // Same origin produced by native getUncroppedWidthAndHeight and mask.
   const x=image.crop.x*image.width/image.crop.width,y=image.crop.y*image.height/image.crop.height;
   if(!near(cropRect,"x",x)||!near(cropRect,"y",y)||!near(cropRect,"width",Math.round(image.width))||!near(cropRect,"height",Math.round(image.height)))unsupported();
   shape.setAttribute("x",cropRect.getAttribute("x"));shape.setAttribute("y",cropRect.getAttribute("y"));
  }else if(useGroup.hasAttribute("mask"))unsupported();
  useGroup.removeAttributeNS(SVG_NS,"clip-path");useGroup.setAttribute("clip-path",reference);
 }
}
function verifySvg(svg,files,portable={css:"",aliases:new Set()},scale=1){
  if(svg?.namespaceURI!==SVG_NS||svg.localName!=="svg")throw new Error("Native SVG output was not qualified.");
  const view=svg.getAttribute("viewBox")?.trim().split(/\s+/).map(Number)??[];
  const width=Number(svg.getAttribute("width")),height=Number(svg.getAttribute("height"));
  if(view.length!==4||view[0]!==0||view[1]!==0||!Number.isFinite(width)||!Number.isFinite(height)||Math.abs(width-view[2]*scale)>1e-8||Math.abs(height-view[3]*scale)>1e-8)throw new Error("Native SVG dimensions do not match natural bounds and requested scale.");
  dimensions(view[2],view[3],scale);
  if(svg.querySelector("foreignObject")||[...svg.querySelectorAll("text")].some(n=>!portable.aliases.has(n.getAttribute("font-family")))||[...svg.querySelectorAll("metadata")].some(n=>n.childNodes.length))throw new Error("Native SVG contains unqualified text or embedded scene information outside portable scope.");
  const ownedStyles=[...svg.querySelectorAll("style")].filter(n=>n.textContent?.trim());
  if(portable.css?ownedStyles.length!==1||ownedStyles[0].textContent!==portable.css:ownedStyles.length!==0)throw new Error("Native SVG font or stylesheet is outside the portable scope.");
  const nodes=[svg,...svg.querySelectorAll("*")],ids=new Set(nodes.map(n=>n.id).filter(Boolean));
  const images=new Set(Object.values(files).map(f=>f.dataURL)),seenImages=new Set();
  const localRef=value=>value.startsWith("#")&&ids.has(value.slice(1));
  const urlsClosed=value=>[...value.matchAll(/url\(\s*(['"]?)([^)]+?)\1\s*\)/gi)].every(m=>localRef(m[2]));
  for(const n of nodes){
    for(const attr of n.attributes){
      if(attr.localName==="href"){
        if(n.localName==="image"&&images.has(attr.value))seenImages.add(attr.value);
        else if(!localRef(attr.value))throw new Error("Native SVG resource is not self-contained.");
      }else if(!urlsClosed(attr.value))throw new Error("Native SVG resource is not self-contained.");
    }
  }
  if([...images].some(data=>!seenImages.has(data)))throw new Error("Native SVG omitted an admitted image resource.");
}

/** Render one already verified snapshot with the pinned public native export
 * functions. Authorization and exact current-packet check remain with the UI.
 * Returns only the rendered Blob, never a path or serialized editable scene. */
export async function createRenderedExport({format,native,files,appearance,current,portableFontFiles=[],padding=10,exportingFrame=null},{exportToBlob,exportToSvg,getCommonBounds,fontSet,fontFamilies,serializeSvg,fontDocument=globalThis.document,FontFaceClass=globalThis.FontFace}){
  if(!["png","svg"].includes(format))throw new Error("Unknown rendered export format.");
  currentOrThrow(current);
  if(!native.length)throw new Error("Empty drawing; add content before exporting.");
  const scale=appearance.exportScale??1;
  if(!Number.isSafeInteger(padding)||padding<0||padding>MAX_SIDE/2||exportingFrame&&padding!==0)throw new Error("Invalid native export padding.");
  const [x1,y1,x2,y2]=getCommonBounds(exportingFrame?[exportingFrame]:native);dimensions(x2-x1+2*padding,y2-y1+2*padding,scale);
  const textSvg=format==="svg"&&hasVisibleText(native,appearance);
  if(textSvg&&!portableFontFiles.length)throw new Error("Portable SVG with text, bound labels or rendered frame names requires matching local embeddable fonts. Use PNG or choose the exact fonts.");
  if(format==="png"||textSvg)await requireReadyFonts(native,fontSet,fontFamilies,fontDocument);
  currentOrThrow(current);
  // No additional uncontrolled options; native whole-scene export owns the
  // content bounds, and no maxWidthOrHeight auto-downscale is supplied.
  const opts={elements:native,files,appState:appearance,exportPadding:padding,exportingFrame};
  let blob;
  if(format==="png"){
    let actual;
    blob=await exportToBlob({...opts,mimeType:"image/png",getDimensions:(w,h)=>(actual=dimensions(w,h,scale))});
    await verifyPng(blob,actual);
  }else{
    // Never use the remote native font inliner. Text-bearing output must retain
    // every native text line and embed only actual selected local glyph matches.
    const svg=await exportToSvg({...opts,renderEmbeddables:false,skipInliningFonts:true});
    normalizeNativeImageClips(svg,native);
    const portable=textSvg?await embedPortableText(svg,native,appearance,portableFontFiles,fontDocument,fontSet,FontFaceClass):undefined;
    verifySvg(svg,files,portable,scale);
    blob=new Blob([serializeSvg(svg)],{type:"image/svg+xml"});
    if(!blob.size||blob.size>16*1024*1024)throw new Error("Native SVG output exceeds the local byte limit.");
  }
  currentOrThrow(current);return blob;
}
