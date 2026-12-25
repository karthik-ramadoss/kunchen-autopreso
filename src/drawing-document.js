// Convert bounded native .excalidraw v2 objects into the existing typed
// semantic reducer. Native metadata, links and arbitrary element fields are
// never passed into canonical state. Unsupported semantic features fail whole.
import {applyDotsDrawingBatch,drawingBatchSchema,validateCombinedDrawing,authorizeDocumentShapeGaps,addShapeOperation,addTextOperation,addLineOperation,setLabelOperation} from "./dots-drawing.js";
import {createShape,createText,createPath,applyStyle,customRadius,labelTypography,typography,labelText,textValue} from "./drawing-primitives.js";
import {addFreehandOperation,addFrameOperation,createFreehand} from "./drawing-structure.js";
import {rotateGeometry,normalizeAngle,textElementMetricsBound} from "./drawing-geometry.js";
import {admitSelectedPng,imageCropSchema,assertImageCropAsset} from "./drawing-images.js";
import {z} from "zod";
import {matchingWrappedContent,qualifiedTypedText} from "./fixed-text-layout.js";
import {containsIndicText} from "../public/indic-text-layout.js";
const shapes=new Set(["rectangle","ellipse","diamond"]);
const types=new Set([...shapes,"text","line","arrow","freedraw","frame","image"]);
const connectorTargets=new Set([...shapes,"image","frame","text"]);
const safeId=/^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const uuid="00000000-0000-4000-8000-000000000001";
const styleKeys=["strokeColor","backgroundColor","fillStyle","strokeStyle","strokeWidth","roughness","opacity"];
import {matchesBoundLabelLayout,matchesWrappedLabelText,matchesArrowLabelLayout,matchesCurveSourceBounds} from "../public/native-drawing-receipt.js";
import {isCurvedEvenArrow} from "../public/native-arrow-label.js";
const textKeys=["fontSize","fontFamily","textAlign","strokeColor","opacity"];
const pick=(e,keys)=>Object.fromEntries(keys.filter(k=>e[k]!==undefined).map(k=>[k,e[k]]));
const fail=message=>{throw new Error(message);};
const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
// Document-only bounded final scene pose. The live operation union retains
// integer coordinates and font input. Preserve finite native floats rather
// than quantizing measured text origins or geometry emitted by prior transforms.
const finalPosition=z.number().min(-10000).max(10000);
const finalSize=z.number().min(64).max(1000),finalExtent=z.number().min(64).max(10000);
const finalPoint=z.tuple([finalPosition,finalPosition]);
const finalVertices=max=>z.array(finalPoint).min(2).max(max).refine(v=>v.every((p,i)=>i===0||p[0]!==v[i-1][0]||p[1]!==v[i-1][1]),"Native path vertices must differ.");
const finalLabelTypography=labelTypography.extend({fontSize:z.number().min(12).max(64).optional()});
const nativeShape=addShapeOperation.extend({x:finalPosition,y:finalPosition,width:finalSize,height:finalSize,labelStyle:finalLabelTypography.optional()});
const finalTextTypography=typography.extend({fontSize:z.number().min(12).max(64).optional()});
const nativeText=addTextOperation.extend({x:finalPosition,y:finalPosition,typography:finalTextTypography.optional()});
const nativeLine=addLineOperation.extend({points:finalVertices(32)});
const nativeInk=addFreehandOperation.safeExtend({points:finalVertices(128)});
const nativeFrame=addFrameOperation.extend({x:finalPosition,y:finalPosition,width:finalExtent,height:finalExtent});
const nativeLabel=setLabelOperation.extend({labelStyle:finalLabelTypography.optional()});
function finalPose(schema,input){
 const result=schema.safeParse(input);
 if(!result.success)fail("Document contains geometry or properties outside the bounded native final pose: "+input.type+".");
 return result.data;
}

// Live operation schemas normalize plain text. A document is a visible native
// artifact, not a request to edit strings: reject transformations that would
// silently change its exact source content. Only admitted soft wraps can differ.
function exactNativeString(schema,value,description){
 const checked=schema.safeParse(value);
 if(!checked.success||checked.data!==value)fail(description+" is outside the exact canonical text contract.");
 return checked.data;
}
function nativeTextContent(e,schema,description,allowWrapped){
 if(typeof e.text!=="string"||e.originalText!==undefined&&typeof e.originalText!=="string")fail(description+" requires visible source text.");
 const original=e.originalText??e.text;
 exactNativeString(schema,original,description);
 if(!allowWrapped&&e.text!==original)fail(description+" must match visible and original source text.");
 return original;
}

function nativeRoundnessStyle(e){
 if(e.roundness===undefined)return undefined;
 if(e.roundness===null)return "sharp";
 const adaptive=["rectangle","image"].includes(e.type);
 const proportional=["diamond","line","arrow"].includes(e.type)&&!e.elbowed;
 if(!object(e.roundness)||!adaptive&&!proportional||e.roundness.type!==(adaptive?3:2))
   fail("Unsupported native roundness or custom radius for this element type.");
 const keys=Object.keys(e.roundness);
 if(keys.length===1)return "round";
 if(adaptive&&keys.length===2&&Object.hasOwn(e.roundness,"value")&&customRadius.safeParse({radius:e.roundness.value}).success)
   return {radius:e.roundness.value};
 fail("Unsupported native roundness or custom radius value.");
}
function nativeStyle(e,keys=styleKeys){
 const result=pick(e,keys);
 const roundness=nativeRoundnessStyle(e);
 if(roundness!==undefined&&e.type!=="freedraw")result.roundness=roundness;
 return result;
}
function globalPoints(e){
 if(!Array.isArray(e.points))fail("Native path points required.");
 return e.points.map(p=>{if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))fail("Unsupported native path point.");return [e.x+p[0],e.y+p[1]];});
}
// Pinned native transform applies a half-pixel terminal adjustment even to
// unbound arrows. Reverse exactly that known signature on own-style exports;
// reverse the verified inset without quantizing fractional final vertices.
function unboundPathPoints(e){
 const points=globalPoints(e);
 if(e.type!=="arrow"||e.startBinding||e.endBinding||e.elbowed||points.length<2)return points;
 const first=e.points[0],last=points.length-1;
 if(!first.some(n=>!Number.isInteger(n))){
  if(points.some(p=>p.some(n=>!Number.isInteger(n))))fail("Fractional native unbound arrow must have the supported terminal adjustment.");
  return points;
 }
 if(!first.every(n=>n===0||Math.abs(n)===.5))fail("Unsupported native fractional arrow vertex.");
 const restored=points.map(p=>[...p]);
 for(let axis=0;axis<2;axis++){
  restored[0][axis]-=first[axis];restored[last][axis]+=first[axis];
  // The converter shifts the first and last points by opposite half steps
  // according to the final segment heading; require the exact signature.
  if(Math.sign(restored[last][axis]-restored[last-1][axis])!==Math.sign(first[axis]))
    fail("Unsupported native terminal adjustment.");
 }
 return restored;
}
// Native fixed segments use local coordinates and the END-point index.
// Admit precisely the typed fixed-route geometry, never native segment arrays.
const near=(a,b,tolerance=.01)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tolerance;
const pair=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
const samePoint=(a,b,tolerance=.01)=>pair(a)&&pair(b)&&a.every((n,i)=>near(n,b[i],tolerance));
function validatePathFinalPose(source,semantic){
 if(!near(source.x,semantic.x,1e-6)||!near(source.y,semantic.y,1e-6)||
    !near(source.width,semantic.width,1e-6)||!near(source.height,semantic.height,1e-6))
   fail("Native path origin or extents do not match the supported final vertices.");
}

function fixedRoute(e){
 const segments=e.fixedSegments??[];
 if(!Array.isArray(segments))fail("Invalid native fixed segment list.");
 if(!segments.length)return null;
 if(e.elbowed!==true||!e.startBinding||!e.endBinding||!(segments.length>=1&&segments.length<=29&&segments.length%2===1)||e.points.length!==segments.length+3||
    (e.startIsSpecial!==undefined&&e.startIsSpecial!==false)||(e.endIsSpecial!==undefined&&e.endIsSpecial!==false))
   fail("Only a compatible ordinary fixed elbow route with an odd count of up to 29 contiguous interior segments is qualified.");
 // Each leg must advance along exactly one axis; canonical reconstruction
 // establishes supported endpoint headings and monotonic major-axis order.
 for(let i=1;i<e.points.length;i++)if(near(e.points[i-1][0],e.points[i][0])===near(e.points[i-1][1],e.points[i][1]))
   fail("Fixed elbow path must have nonzero orthogonal points.");
 return segments.map((segment,i)=>{
  if(!object(segment)||segment.index!==i+2||!samePoint(segment.start,e.points[i+1])||!samePoint(segment.end,e.points[i+2]))
    fail("Native fixed segment must match the visible interior path and ordered index.");
  const axis=near(segment.start[0],segment.end[0])?"vertical":"horizontal",dim=axis==="vertical"?0:1;
  const coordinate=(dim===0?e.x:e.y)+segment.start[dim],integer=Math.round(coordinate);
  if(!near(coordinate,integer,1e-8))fail("Fixed elbow lane coordinate must be an integer.");
  return {axis,coordinate:integer};
 });
}
function validateFixedBinding(binding,shape,canonicalPoint){
 if(!pair(binding.fixedPoint)||binding.focus!==0||binding.gap!==0)fail("Native fixed elbow endpoint binding is not qualified.");
 // The pinned binder stores normalized, *unrotated* fixed point ratios. A
 // native center coordinate may be normalized to 0.5001, and ratios outside
 // [0,1] are normal for binding gaps. Reconstruct the world point instead
 // of clipping the ratio or accepting arbitrary endpoint metadata.
 const [u,v]=binding.fixedPoint,dx=(u-.5)*shape.width,dy=(v-.5)*shape.height,a=angle(shape);
 const actual=[shape.x+shape.width/2+dx*Math.cos(a)-dy*Math.sin(a),shape.y+shape.height/2+dx*Math.sin(a)+dy*Math.cos(a)];
 if(!samePoint(actual,canonicalPoint,.51))fail("Native fixed point does not match the supported endpoint geometry.");
}
function heading(e){return e.type==="arrow"?{start:e.startArrowhead??null,end:e.endArrowhead??null}:undefined;}
function angle(e){const a=e.angle??0;if(!Number.isFinite(a)||a<0||a>Math.PI*2+1e-8)fail("Unsupported native angle.");return a;}
function sourceId(value){if(typeof value!=="string"||!value.length||value.length>128)fail("Invalid native ID.");return value;}
export const MAX_DOCUMENT_BYTES=768*1024;
export function parseNativeDocument(document,reserved=[],{collectTextTargets=false,measuredBySource=null}={}){
 if(!object(document)||document.type!=="excalidraw"||document.version!==2||!Array.isArray(document.elements)||document.elements.length>256||Buffer.byteLength(JSON.stringify(document))>MAX_DOCUMENT_BYTES)
  fail("Choose a bounded native Excalidraw v2 document (up to 768 KiB).");
 if(document.files!==undefined&&!object(document.files))fail("Invalid native binary file collection.");
 const records=document.elements;
 const raw=new Map();
 for(const e of records){
  if(!object(e)||!types.has(e.type)||e.isDeleted||e.link||e.customData||e.embeddable||e.type==="iframe")fail("Unsupported native element, deleted content, link or embedded data.");
  if(!Number.isFinite(e.x)||!Number.isFinite(e.y))fail("Native coordinates required.");
  // Validate non-null rounding even for records otherwise handled by text,
  // freehand or frame constructors; never silently discard source values.
  if(e.roundness!=null)nativeRoundnessStyle(e);
  sourceId(e.id);if(raw.has(e.id))fail("Duplicate native element ID.");raw.set(e.id,e);
  if(e.groupIds!==undefined&&(!Array.isArray(e.groupIds)||e.groupIds.length>8||new Set(e.groupIds).size!==e.groupIds.length))fail("Invalid native group hierarchy.");
  if(e.locked!==undefined&&typeof e.locked!=="boolean")fail("Invalid native lock.");
  if(e.fixedSegments!=null&&(!Array.isArray(e.fixedSegments)||e.fixedSegments.length&&!(e.type==="arrow"&&e.startBinding&&e.endBinding)))fail("Invalid or unsupported native fixed segment list.");
 }
 const primary=records.filter(e=>!(e.type==="text"&&e.containerId));
 if(primary.length>128)fail("Document exceeds the 128 element semantic limit.");
 const labels=new Map(),curveLabelMetrics=new Map();
 for(const e of records.filter(e=>e.type==="text"&&e.containerId)){
  const parent=raw.get(e.containerId);
  if(!parent||!(shapes.has(parent.type)||parent.type==="arrow")||labels.has(parent.id))fail("Only one bound shape or arrow label is supported.");
  if(e.frameId!==parent.frameId||JSON.stringify(e.groupIds??[])!==JSON.stringify(parent.groupIds??[])||Boolean(e.locked)!==Boolean(parent.locked))fail("Bound label structure must match its shape.");
  if(!parent.boundElements?.some(b=>b.type==="text"&&b.id===e.id))fail("Missing reciprocal label binding.");
  if(Math.abs(angle(e)-angle(parent))>0.001||e.autoResize===false||e.verticalAlign&&!["top","middle","bottom"].includes(e.verticalAlign))fail("Native label angle or fixed layout is not qualified.");
  nativeTextContent(e,labelText,"Native label text",true);
  const wrapped=e.originalText!==undefined&&e.originalText!==e.text;
  const expected={...pick(e,textKeys),verticalAlign:e.verticalAlign??"middle"};
  if(wrapped&&!matchesWrappedLabelText(e.originalText,e))fail("Native wrapped label text changed its contents.");
  if(parent.type==="arrow"){
    const labelExpected={text:e.originalText??e.text,wrap:wrapped};
    if(!(isCurvedEvenArrow(parent)?matchesCurveSourceBounds(parent,e,labelExpected):matchesArrowLabelLayout(parent,e,labelExpected)))
      fail("Native arrow label layout is not qualified.");
  }else if(!matchesBoundLabelLayout(parent,e,expected))fail("Native shape label layout is not qualified.");
  labels.set(parent.id,e);
 }
 // Every native declared binding must be understood. Do not silently discard
 // unrecognized label links, external endpoints or unattached bound children.
 for(const e of records){
  if(e.boundElements!=null&&(!Array.isArray(e.boundElements)||new Set(e.boundElements.map(b=>b?.id)).size!==e.boundElements.length))fail("Invalid native binding list.");
  for(const binding of e.boundElements??[]){
   const target=raw.get(binding?.id);
   if(!target||!((shapes.has(e.type)||e.type==="arrow")&&binding.type==="text"&&target.type==="text"&&target.containerId===e.id||
      connectorTargets.has(e.type)&&!e.containerId&&binding.type==="arrow"&&target.type==="arrow"&&(target.startBinding?.elementId===e.id||target.endBinding?.elementId===e.id)))
     fail("Native binding relationship is not supported.");
  }
 }
 const used=new Set(reserved),ids=new Map(),groups=new Map();let remapped=0,nextId=1;
 function allocate(original,count=true){
  let value=sourceId(original);
  if(!safeId.test(value)||used.has(value)){do{value="import_"+nextId++;}while(used.has(value));if(count)remapped++;}
  used.add(value);return value;
 }
 for(const e of primary)ids.set(e.id,allocate(e.id));
 for(const e of primary)for(const g of e.groupIds??[]){
  if(raw.has(g))fail("Native group/element IDs overlap.");
  if(!groups.has(g))groups.set(g,allocate(g));
 }
 const labelIds=new Map([...labels].map(([parent,label])=>[parent,safeId.test(label.id)?allocate(label.id,false):"__label_"+ids.get(parent)]));
 const textMetrics=new Map(),assets=new Map(),nativeFiles=object(document.files)?document.files:{};
 function asset(e){
  const key=sourceId(e.fileId);
  if(!Object.hasOwn(nativeFiles,key))fail("Image binary file missing.");
  const file=nativeFiles[key];
  if(!object(file)||file.id!==key||file.mimeType!=="image/png"||typeof file.dataURL!=="string"||!file.dataURL.startsWith("data:image/png;base64,"))fail("Only embedded bounded normalized PNG is supported.");
  const value=admitSelectedPng(file.dataURL.slice("data:image/png;base64,".length));assets.set(key,value);return value;
 }
 let scene=[];
 function validated(op){
  const valid=drawingBatchSchema.safeParse({generation:uuid,connectionId:uuid,sessionId:0,revision:0,requestId:"import",operations:[op]});
  if(!valid.success)fail("Document contains geometry or properties outside the typed drawing limits: "+op.type+".");
  return valid.data.operations[0];
 }
 const connectorMetrics=new Map();
 function apply(op){scene=applyDotsDrawingBatch(scene,[validated(op)],connectorMetrics);}
 const bound=e=>e.type==="arrow"&&(e.startBinding||e.endBinding);
 for(const e of primary.filter(e=>e.type!=="frame"&&!bound(e))){
  const id=ids.get(e.id),pos={id,x:e.x,y:e.y},geometry={...pos,width:e.width,height:e.height};
  if(shapes.has(e.type)){
   const label=labels.get(e.id);
   // Native document geometry is a final pose, not an interactive sequence.
   // Build the typed shape and final angle before any spatial validation;
   // validating an imaginary unrotated predecessor could reject valid imports.
   const add=finalPose(nativeShape,{type:"add_shape",kind:e.type,...geometry,style:nativeStyle(e),...(label?{label:label.originalText??label.text,labelStyle:{...pick(label,textKeys),...(label.verticalAlign&&label.verticalAlign!=="middle"?{verticalAlign:label.verticalAlign}:{}),...(label.originalText!==undefined&&(label.originalText!==label.text||safeId.test(label.id))?{wrap:true}:{})}}:{})});
   if(add.type!=="add_shape")fail("Invalid shape.");
   const shape=createShape(add),a=angle(e);
   if(shape.label)shape.label.id=labelIds.get(e.id);
   if(a){
    const rotation=validated({type:"rotate",id,degrees:a*180/Math.PI});
    if(rotation.type==="rotate")scene.push(rotateGeometry(shape,rotation.degrees));
    else throw new Error("Invalid rotation.");
   }else scene.push(shape);
  }else if(e.type==="text"){
   if(e.verticalAlign&&e.verticalAlign!=="top")fail("Vertically positioned native text is not qualified.");
   if(e.autoResize!==undefined&&typeof e.autoResize!=="boolean")fail("Native auto-size text has an unsupported resize mode.");
   const content=nativeTextContent(e,textValue,e.autoResize===false?"Native fixed-width text":"Native auto-size text",e.autoResize===false);
   const add=finalPose(nativeText,{type:"add_text",...pos,text:content,typography:pick(e,textKeys)});
   let fixedLayout;
   if(e.autoResize===false){
    // Preserve already-observed fixed width/line breaks, never derive reflow.
    // Widths stay integer because the currently qualified native reflow
    // protocol requires integer fixed-width descriptors.
    if(containsIndicText(content)&&(!qualifiedTypedText(content)||(add.typography?.fontFamily??5)!==5))
      fail("Native Hindi/Telugu fixed-width text requires the bounded qualified script and font.");
    if(!matchingWrappedContent(e.originalText,e.text)||!Number.isInteger(e.width)||e.width<64||e.width>1000||!Number.isInteger(add.typography?.fontSize??20))
      fail("Only bounded already-wrapped native text with matching original content is qualified.");
    fixedLayout={fixedWidth:e.width,wrappedText:e.text};
   }
   const text=createText(add,{angle:normalizeAngle(angle(e)),...fixedLayout}),bound=textElementMetricsBound(text);
   if(!Number.isFinite(e.width)||!Number.isFinite(e.height)||e.width<=0||e.height<=0||e.width>bound.width||e.height>bound.height)fail("Native standalone text dimensions are outside the bounded measurement contract.");
   textMetrics.set(id,{width:e.width,height:e.height});scene.push(text);
  }else if(e.type==="image"){
   // Import final pose, without replaying crop or transform geometry. Admit
   // only bounded typed fields and the confirmed raster backing the crop.
   const source=asset(e);
   const pose=z.strictObject({x:z.number().min(-10000).max(10000),y:z.number().min(-10000).max(10000),
     width:z.number().min(64).max(1000),height:z.number().min(64).max(1000),
     scale:z.tuple([z.union([z.literal(-1),z.literal(1)]),z.union([z.literal(-1),z.literal(1)])]),
     crop:imageCropSchema.nullable(),opacity:z.number().int().min(0).max(100)}).safeParse({x:e.x,y:e.y,width:e.width,height:e.height,scale:e.scale,crop:e.crop??null,opacity:e.opacity??100});
   if(!pose.success||e.status!=="saved")fail("Unsupported native image geometry or opacity.");
   assertImageCropAsset(pose.data.crop,source);
   scene.push(applyStyle({type:"image",id,fileId:source.id,status:"saved",angle:angle(e),...pose.data},
     {roundness:nativeRoundnessStyle(e)??"sharp"}));
  }else if(e.type==="freedraw"){
   if(angle(e))fail("Rotated raw freehand is not qualified.");
   const ink=createFreehand(finalPose(nativeInk,{type:"add_freehand",id,points:globalPoints(e),...(e.simulatePressure?{}:{pressures:e.pressures}),style:pick(e,["strokeColor","strokeWidth","roughness","opacity"])}));
   validatePathFinalPose(e,ink);scene.push(ink);
  }else{
   if(angle(e)||e.elbowed||e.startBinding||e.endBinding)fail("Raw rotated/bound path is not qualified.");
   const path=createPath(finalPose(nativeLine,{type:"add_line",id,kind:e.type,points:unboundPathPoints(e),style:nativeStyle(e,["strokeColor","strokeWidth","roughness","opacity","strokeStyle"]),heads:heading(e)}));
   validatePathFinalPose(e,path);scene.push(path);
  }
 }
 // All final shape poses must satisfy the original bounds/gap rules before
 // constructing connectors or structure. No transient geometry is accepted.
 scene=validateCombinedDrawing(authorizeDocumentShapeGaps(scene));
 const groupEntries=[...groups.keys()].map(g=>({g,members:primary.filter(e=>e.groupIds?.includes(g)),depth:0}));
 for(const entry of groupEntries){
  const suffix=entry.members[0].groupIds.slice(entry.members[0].groupIds.indexOf(entry.g)+1);
  if(entry.members.some(e=>JSON.stringify(e.groupIds.slice(e.groupIds.indexOf(entry.g)+1))!==JSON.stringify(suffix)))fail("Inconsistent native group hierarchy.");
  entry.depth=suffix.length;
 }
 for(const {g,members} of groupEntries.sort((a,b)=>b.depth-a.depth))apply({type:"group",groupId:groups.get(g),ids:members.map(e=>ids.get(e.id))});
 for(const e of primary.filter(e=>e.type==="frame")){
  if(angle(e)||e.frameId||e.groupIds?.length)fail("Nested/rotated native frames are not qualified.");
  const frame=finalPose(nativeFrame,{type:"add_frame",id:ids.get(e.id),name:exactNativeString(labelText,e.name,"Native frame name"),x:e.x,y:e.y,width:e.width,height:e.height,
    ids:primary.filter(child=>child.frameId===e.id&&!bound(child)).map(child=>ids.get(child.id))});
  scene.push({type:"frame",id:frame.id,name:frame.name,x:frame.x,y:frame.y,width:frame.width,height:frame.height,children:frame.ids});
 }
 scene=validateCombinedDrawing(scene);
 // Descriptors come solely from validated typed semantic text, never the
 // source file's width/height or native binding data. Measure once under
 // replace IDs; the server remaps the observed results through source IDs.
 const candidateText=[];
 for(const e of primary.filter(e=>e.type==="text"&&(e.boundElements?.some(b=>b.type==="arrow")||e.autoResize===false&&containsIndicText(e.originalText??e.text)))){
  // Ordinary fixed-width Indic standalones need the target host's actual
  // native wrap/ready-face proof as well as connector endpoint texts.
  const endpoint=e.boundElements?.some(b=>b.type==="arrow");
  const descriptor=scene.find(item=>item.id===ids.get(e.id));
  candidateText.push({source:e.id,descriptor});
  if(!collectTextTargets){
   const measured=measuredBySource?.get(e.id),expected=textMetrics.get(descriptor.id);
   if(!measured||!near(measured.width,expected.width)||!near(measured.height,expected.height))
    fail("Native candidate text dimensions do not agree with the selected source document.");
   if(endpoint)connectorMetrics.set(descriptor.id,measured);
  }
 }
 if(collectTextTargets)return {candidateText,elements:[],assets:[],remapped:0,idMap:null,textMetrics};
 for(const e of primary.filter(bound)){
  const from=raw.get(e.startBinding?.elementId),to=raw.get(e.endBinding?.elementId);
  if(!from||!to||from.containerId||to.containerId||!connectorTargets.has(from.type)||!connectorTargets.has(to.type)||angle(e)||e.groupIds?.length||
     !from.boundElements?.some(b=>b.type==="arrow"&&b.id===e.id)||!to.boundElements?.some(b=>b.type==="arrow"&&b.id===e.id))
    fail("Only reciprocal supported two-target connector bindings are supported.");
  const connectorPoints=globalPoints(e),lanes=fixedRoute(e);
  if(connectorPoints.length<2||(!e.elbowed&&connectorPoints.length!==2)||connectorPoints.length>(lanes?lanes.length+3:5)||
     (e.elbowed&&connectorPoints.some((p,i)=>i>0&&Math.abs(p[0]-connectorPoints[i-1][0])>0.01&&Math.abs(p[1]-connectorPoints[i-1][1])>0.01)))
    fail("Manual or nonorthogonal connector waypoints are not qualified.");
  const id=ids.get(e.id);
  apply({type:"connect",id,from:ids.get(from.id),to:ids.get(to.id),route:e.elbowed?"elbow":"straight",style:nativeStyle(e,["strokeColor","strokeWidth","roughness","opacity","strokeStyle"]),heads:heading(e)});
  if(lanes){
   // Reconstruct through the existing typed lane reducer before restoring locks; frame and group
   // targets already exist. Source path/metadata is evidence, not state.
   apply(lanes.length===1?{type:"set_elbow_lane",id,...lanes[0]}:{type:"set_elbow_route",id,lanes});
  }
  // Non-shape ordinary elbows are admitted only through the same bounded
  // native route contract as their projection; no silent source detour or
  // special native endpoint flag. Existing shape-only automatic routes keep
  // their previously documented recomputation behavior.
  if(lanes||e.elbowed&&(!shapes.has(from.type)||!shapes.has(to.type))){
   const canonicalEdge=scene.find(item=>item.id===id),canonical=globalPoints(canonicalEdge);
   if(e.startIsSpecial||e.endIsSpecial||!near(e.width,canonicalEdge.width,.51)||!near(e.height,canonicalEdge.height,.51)||canonical.length!==connectorPoints.length||!canonical.every((p,i)=>samePoint(p,connectorPoints[i],(i===0||i===canonical.length-1)? .51 : .01)))
     fail(lanes?"Native fixed elbow path does not match the supported canonical lane.":"Native rectangular elbow path does not match the supported canonical route.");
   const observedPose=rawTarget=>rawTarget.type==="text"?{...rawTarget,...connectorMetrics.get(ids.get(rawTarget.id))}:rawTarget;
   validateFixedBinding(e.startBinding,observedPose(from),canonical[0]);validateFixedBinding(e.endBinding,observedPose(to),canonical.at(-1));
  }
 }
 for(const e of primary.filter(e=>e.type==="arrow"&&labels.has(e.id))){
  const label=labels.get(e.id);
  scene=applyDotsDrawingBatch(scene,[finalPose(nativeLabel,{type:"set_label",id:ids.get(e.id),label:label.originalText??label.text,
    labelStyle:{...pick(label,textKeys),wrap:true}})],connectorMetrics);
  const target=ids.get(e.id);scene=scene.map(item=>item.id===target?{...item,label:{...item.label,id:labelIds.get(e.id)}}:item);
  if(isCurvedEvenArrow(e)){
    // Source seed is one bounded renderer appearance scalar, not geometry.
    // Source rectangle is evidence for the exact import revision only.
    scene=scene.map(item=>item.id===target?{...item,label:{...item.label,curveSeed:e.seed}}:item);
    curveLabelMetrics.set(target,{labelId:labelIds.get(e.id),seed:e.seed,x:label.x,y:label.y,width:label.width,height:label.height});
  }
 }
 for(const e of primary){
  const item=scene.find(x=>x.id===ids.get(e.id));
  if((item.frameId??null)!==(e.frameId?ids.get(e.frameId):null))fail("Unsupported or missing native frame membership.");
  if(JSON.stringify(item.groupIds??[])!==JSON.stringify((e.groupIds??[]).map(g=>groups.get(g))))fail("Native group scope is not representable.");
 }
 // Lock children before their containing frames. No changes to current scene.
 for(const e of primary.filter(e=>e.locked&&e.type!=="frame"))apply({type:"set_lock",ids:[ids.get(e.id)],locked:true});
 for(const e of primary.filter(e=>e.locked&&e.type==="frame"))apply({type:"set_lock",ids:[ids.get(e.id)],locked:true});
 if(Object.keys(nativeFiles).some(k=>!assets.has(k)))fail("Document contains unreferenced binary files.");
 const idMap={elements:[...ids].map(([source,id])=>({source,id})),groups:[...groups].map(([source,id])=>({source,id})),
  labels:[...labels].map(([shape,label])=>({source:label.id,id:labelIds.get(shape)})),
  assets:[...assets].map(([source,a])=>({source,id:a.id}))};
 remapped+=idMap.labels.filter(m=>m.source!==m.id).length;
 return {candidateText,elements:primary.map(e=>scene.find(x=>x.id===ids.get(e.id))),assets:[...new Map([...assets.values()].map(a=>[a.id,a])).values()],remapped,idMap,textMetrics,curveLabelMetrics};
}
