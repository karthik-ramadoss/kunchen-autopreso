import { z } from "zod";
import {arrowLabelCenter,arrowLabelMaxWidth,isCurvedEvenArrow,validCurveSeed} from "../public/native-arrow-label.js";
import {elementBounds,textMetricsBound} from "./drawing-geometry.js";

export const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
export const position = z.number().int().min(-10000).max(10000);
export const size = z.number().int().min(64).max(1000);
export const route = z.enum(["straight","elbow"]);
const plain = (max) => z.string().trim().min(1).max(max).transform(s=>s.replace(/\r\n/g,"\n")).refine(s=>!/[\u0000-\u0009\u000b-\u001f\u007f]/.test(s) && s.split("\n").length<=8,"Bounded plain text only");
export const labelText=plain(80);
export const textValue=plain(160);
const color=z.string().regex(/^#[0-9a-fA-F]{6}$/).transform(s=>s.toLowerCase());
const fontFamily=z.union([z.literal(1),z.literal(2),z.literal(3),z.literal(5),z.literal(6),z.literal(7),z.literal(8),z.literal(9)]);
export const typography=z.strictObject({
  fontSize:z.number().int().min(12).max(64).optional(),
  fontFamily:fontFamily.optional(),
  textAlign:z.enum(["left","center","right"]).optional(),
  strokeColor:color.optional(),
  opacity:z.number().int().min(0).max(100).optional(),
});
export const labelTypography=typography.extend({verticalAlign:z.enum(["top","middle","bottom"]).optional(),wrap:z.boolean().optional()});
// Native adaptive radius is a pixel cap, not a percentage. The pinned
// renderer uses min(radius, min-side / 4). Rectangles and images alone
// support it; native proportional radius ignores the value field.
// The 250px maximum corresponds to the existing 1000px shape-size limit.
export const customRadius=z.strictObject({radius:z.number().min(0).max(250)});
const roundnessStyle=z.union([z.enum(["sharp","round"]),customRadius]);
export const style=z.strictObject({
  strokeColor:color.optional(), backgroundColor:z.union([color,z.literal("transparent")]).optional(),
  fillStyle:z.enum(["solid","hachure","cross-hatch","zigzag"]).optional(), strokeStyle:z.enum(["solid","dashed","dotted"]).optional(),
  strokeWidth:z.number().int().min(1).max(8).optional(), roughness:z.union([z.literal(0),z.literal(1),z.literal(2)]).optional(),
  opacity:z.number().int().min(0).max(100).optional(), roundness:roundnessStyle.optional(),
});
const arrowhead=z.enum(["arrow","bar","circle","circle_outline","triangle","triangle_outline","diamond","diamond_outline","crowfoot_one","crowfoot_many","crowfoot_one_or_many"]).nullable();
export const heads=z.strictObject({start:arrowhead.optional(),end:arrowhead.optional()}).refine(v=>Object.keys(v).length>0,"Specify an arrowhead");
export const points=z.array(z.tuple([position,position])).min(2).max(32).refine(v=>v.every((p,i)=>i===0||p[0]!==v[i-1][0]||p[1]!==v[i-1][1]),"Path contains a zero-length segment");
export const shapeKind=z.enum(["rectangle","ellipse","diamond"]);
const primitiveTypes=new Set(["rectangle","ellipse","diamond"]);
export function isShape(element) {return primitiveTypes.has(element?.type);}
export function isPath(element) {return element?.type==="line" || element?.type==="arrow" || element?.type==="freedraw";}
export function isBoundConnector(element) {return element?.type==="arrow" && !!element.start?.id && !!element.end?.id;}

const styleKeys=["strokeColor","backgroundColor","fillStyle","strokeStyle","strokeWidth","roughness","opacity","roundness"];
export function styleOf(element) {
  return Object.fromEntries(styleKeys.filter(key=>element[key]!==undefined).map(key=>[key,element[key]]));
}
export function applyStyle(element, patch = {}) {
  const allowed=isShape(element)?styleKeys:element.type==="image"?["opacity","roundness"]:element.type==="freedraw"?["strokeColor","strokeWidth","roughness","opacity"]:isPath(element)?["strokeColor","strokeStyle","strokeWidth","roughness","opacity","roundness"]:["strokeColor","opacity"];
  for(const key of Object.keys(patch)) if(!allowed.includes(key)) throw new Error("Style is not supported for this element type.");
  const result={...element,...patch};
  if(patch.roundness!==undefined){
    const adaptive=["rectangle","image"].includes(element.type);
    if(typeof patch.roundness==="object"){
      if(!adaptive||!customRadius.safeParse(patch.roundness).success)throw new Error("Custom radius requires rectangle or image and a finite pixel value in [0, 250].");
      result.roundness={type:3,value:patch.roundness.radius};
    }else{
      if(patch.roundness==="round" && (element.type==="ellipse"||element.elbowed)) throw new Error("Roundness is not supported for this element type.");
      result.roundness=patch.roundness==="sharp"?null:{type:adaptive?3:2};
    }
  }
  return result;
}
// Excalidraw 0.18.0's constructor defaults are explicit here so copying
// a source that omitted a property still resets a styled target correctly.
// Copy only typed, meaningful appearance properties, never source geometry.
const nativeStyleDefaults={strokeColor:"#1e1e1e",backgroundColor:"transparent",fillStyle:"solid",
  strokeStyle:"solid",strokeWidth:2,roughness:1,opacity:100};
const copyFamily=e=>isShape(e)?"shape":e.type==="freedraw"?"ink":isPath(e)?"line":e.type==="text"?"text":null;
export function copyAppearance(source,target){
  const family=copyFamily(source);
  if(!family||copyFamily(target)!==family)throw new Error("Copy appearance requires compatible shapes, linear elements, freehand strokes or standalone text.");
  if(family==="text")return {...target,fontSize:source.fontSize??20,fontFamily:source.fontFamily??5,
    textAlign:source.textAlign??"left",strokeColor:source.strokeColor??nativeStyleDefaults.strokeColor,opacity:source.opacity??100};
  const keys=family==="shape"?Object.keys(nativeStyleDefaults):family==="line"?["strokeColor","strokeStyle","strokeWidth","roughness","opacity"]:["strokeColor","strokeWidth","roughness","opacity"];
  const patch=Object.fromEntries(keys.map(k=>[k,source[k]??nativeStyleDefaults[k]]));
  if(family!=="ink"){
    patch.roundness=source.roundness&&target.type!=="ellipse"&&!target.elbowed?"round":"sharp";
    if(patch.roundness==="round"&&source.roundness?.type===3&&source.roundness.value!==undefined&&target.type==="rectangle")
      patch.roundness={radius:source.roundness.value};
  }
  let candidate=applyStyle(target,patch);
  if(source.type==="arrow"&&target.type==="arrow")candidate=applyHeads(candidate,{
    start:source.startArrowhead??null,end:source.endArrowhead===undefined?"arrow":source.endArrowhead});
  if((family==="shape"||source.type==="arrow"&&target.type==="arrow")&&target.label){
    if(source.label){
      // Native paste copies bound-label typography but retains target content,
      // alignment on the vertical axis and wrapping constraints.
      candidate.label={...target.label,fontSize:source.label.fontSize??18,fontFamily:source.label.fontFamily??5,
        textAlign:source.label.textAlign??"center",strokeColor:source.label.strokeColor??source.strokeColor??nativeStyleDefaults.strokeColor,
        opacity:source.label.opacity??100};
    }else{
      // No bound source label: native paste does not alter the target label.
      // Materialize its prior inherited stroke color before changing container.
      candidate.label={...target.label,strokeColor:target.label.strokeColor??target.strokeColor??nativeStyleDefaults.strokeColor};
    }
    if(candidate.type==="arrow"){candidate.label.textAlign="center";assertArrowLabelFits(candidate);}else assertLabelFits(candidate);
  }
  return candidate;
}
// Geometry candidates are derived from admitted canonical elements, not caller
// dimensions. Preserve target content and its existing auto/fixed-width intent.
export function textStyleCopyTargets(elements,operation){
  if(operation.type!=="apply_style_from")return [];
  const source=elements.find(e=>e.id===operation.sourceId);
  if(source?.type!=="text")return [];
  return operation.ids.map(id=>{
    const target=elements.find(e=>e.id===id);
    if(!target||target.type!=="text"||id===source.id)throw new Error("Copy appearance requires distinct compatible standalone text targets.");
    return copyAppearance(source,target);
  });
}
export function styleTextProspects(elements,operation){
  return textStyleCopyTargets(elements,operation).filter(e=>e.fixedWidth===undefined).map(e=>({
    id:e.id,text:e.text,fontSize:e.fontSize,fontFamily:e.fontFamily,textAlign:e.textAlign}));
}
export function changesTextFont(before,after){
  return (before.fontSize??20)!==after.fontSize||(before.fontFamily??5)!==after.fontFamily;
}
export function applyHeads(element,value={}) {
  if(Object.keys(value).length && element.type!=="arrow") throw new Error("Arrowheads require an arrow.");
  return {...element,...("start" in value?{startArrowhead:value.start}:{}),...("end" in value?{endArrowhead:value.end}:{})};
}
export function preserveConnectorAppearance(old, geometry) {
  if(geometry.elbowed && old.roundness) throw new Error("Set sharp roundness before changing to elbow.");
  return {...geometry,...styleOf(old),...(old.label?{label:{...old.label,id:old.id===geometry.id?old.label.id:"__label_"+geometry.id}}:{}),...(old.startArrowhead!==undefined?{startArrowhead:old.startArrowhead}:{}),...(old.endArrowhead!==undefined?{endArrowhead:old.endArrowhead}:{})};
}

export function labelFor(shapeId,text,appearance = {}) {
  return {id:"__label_"+shapeId,text,fontSize:18,...appearance};
}
function wrappedMetricsBound(text,fontSize,maxWidth){
  const box=textMetricsBound(text,fontSize);
  const capacity=Math.floor(maxWidth/(fontSize*1.15));
  if(capacity<1)return {width:Infinity,height:Infinity};
  let lines=0;
  for(const line of text.split("\n")){
    let current=0;lines++;
    for(const word of line.split(/ +/)){
      if(current&&current+1+word.length>capacity){lines++;current=0;}
      if(current)current++;
      current+=word.length;
      while(current>capacity){lines++;current-=capacity;}
    }
  }
  return {width:Math.min(box.width,capacity*fontSize*1.15),height:lines*fontSize*1.5};
}
export function assertLabelFits(shape) {
  if(!shape.label) return;
  const fontSize=shape.label.fontSize??18;
  // Keep intended dimensions authoritative: conservatively fit a text box
  // in the padded inscribed rectangle, avoiding implicit native expansion.
  const ratio=shape.type==="diamond"?0.5:shape.type==="ellipse"?Math.SQRT1_2:1;
  const width=shape.width*ratio-12,height=shape.height*ratio-12;
  const box=shape.label.wrap?wrappedMetricsBound(shape.label.text,fontSize,width):textMetricsBound(shape.label.text,fontSize);
  if(box.width>width||box.height>height) throw new Error("Label does not fit this shape; increase its dimensions or reduce the font/text.");
}
export function assertArrowLabelFits(arrow){
  if(!arrow.label)return;
  const label=arrow.label,fontSize=label.fontSize??18;
  if(label.verticalAlign&&label.verticalAlign!=="middle"||label.textAlign&&label.textAlign!=="center")throw new Error("Arrow label alignment is native center/middle.");
  const center=arrowLabelCenter(arrow);
  if(!center&&!isCurvedEvenArrow(arrow))throw new Error("Arrow label geometry is not qualified.");
  if(label.curveSeed!==undefined&&!validCurveSeed(label.curveSeed))throw new Error("Invalid native curve seed.");
  const maxWidth=arrowLabelMaxWidth(arrow,fontSize),box=label.wrap?wrappedMetricsBound(label.text,fontSize,maxWidth-2):textMetricsBound(label.text,fontSize);
  // For native curved placement, bound the request with a conservative
  // envelope, rather than inventing an exact Bézier center in Node. The
  // native projected scalar receipt is independently checked after rendering.
  const b=center?{left:center[0],right:center[0],top:center[1],bottom:center[1]}:elementBounds(arrow);
  const margin=center?0:Math.max(arrow.width,arrow.height);
  if(!Number.isFinite(box.height)||box.width>maxWidth||b.left-margin-box.width/2< -10000||b.right+margin+box.width/2>10000||b.top-margin-box.height/2< -10000||b.bottom+margin+box.height/2>10000)
    throw new Error("Arrow label does not fit bounded drawing geometry.");
}
export function createShape(operation) {
  const element={type:operation.kind,id:operation.id,x:operation.x,y:operation.y,width:operation.width,height:operation.height,
    ...(operation.label?{label:labelFor(operation.id,operation.label,operation.labelStyle)}:{})};
  if(operation.labelStyle&&!operation.label) throw new Error("Label style requires a label.");
  const candidate=applyStyle(element,operation.style);
  assertLabelFits(candidate);
  return candidate;
}
/** @param {any} operation @param {{angle?:number,fixedWidth?:number,wrappedText?:string}} [finalPose] */
export function createText(operation,{angle=0,fixedWidth,wrappedText}={}) {
  const result={type:"text",id:operation.id,x:operation.x,y:operation.y,text:operation.text,fontSize:20,...operation.typography,
    ...(angle?{angle}:{}),...(fixedWidth!==undefined?{fixedWidth,wrappedText}:{})};
  assertElementBounds(result);
  return result;
}
export function createPath(operation) {
  const [x,y]=operation.points[0], relative=operation.points.map(([px,py])=>[px-x,py-y]);
  const xs=relative.map(p=>p[0]),ys=relative.map(p=>p[1]);
  if(relative.some((p,i)=>i>0&&p[0]===relative[i-1][0]&&p[1]===relative[i-1][1])) throw new Error("Path contains a zero-length segment.");
  let element={type:operation.kind??"line",id:operation.id,x,y,width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys),points:relative};
  element=applyStyle(element,operation.style);
  if(element.type==="arrow") element={...element,endArrowhead:"arrow",elbowed:false};
  element=applyHeads(element,operation.heads);
  assertElementBounds(element);
  return element;
}
export function assertElementBounds(element) {
  if(element.type==="arrow")assertArrowLabelFits(element);
  const b=elementBounds(element);
  if(Object.values(b).some(p=>!Number.isFinite(p)||p < -10000||p>10000)) throw new Error("Element exceeds the drawing bounds.");
}
