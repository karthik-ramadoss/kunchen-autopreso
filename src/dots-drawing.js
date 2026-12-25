import { z } from "zod";
import { applyWhiteboardEditOperations } from "./whiteboard-tools.js";
import { normalizeWhiteboardElements } from "./whiteboard-elements.js";
import {imageCropSchema,cropImage,assertImageCropAsset,resizeImageProportionally} from "./drawing-images.js";
import {occupiedDrawingIds,assertLabelNamespace,bindingLabel,labelReleaseRequests} from "./label-identity.js";
import {fixedTextLayoutRequests,withFixedTextLayout} from "./fixed-text-layout.js";

import {id,position,size,route,labelText,textValue,typography,labelTypography,style,heads,points,shapeKind,isShape,isPath,isBoundConnector,applyStyle,copyAppearance,textStyleCopyTargets,styleTextProspects,changesTextFont,applyHeads,preserveConnectorAppearance,labelFor,assertLabelFits,assertArrowLabelFits,createShape,createText,createPath,assertElementBounds} from "./drawing-primitives.js";

import {elementBounds,groupBounds,rayFraction,textElementMetricsBound,translate,rotateGeometry,resizePath,flipGeometry,alignGeometry,distributeGeometry,rotateGroupGeometry,scaleGroupGeometry,scaledTextFontSize} from "./drawing-geometry.js";
import {structureOperations,createFreehand,groupIds,isFrame,structureOf,groupMembers,requireWholeGroups,assertEditable,reconcileStructure,reorder} from "./drawing-structure.js";

const ids=(minimum)=>z.array(id).min(minimum).max(32).refine(values=>new Set(values).size===values.length,"Selection IDs must be unique");
const dimension=z.number().int().min(0).max(10000);
const cloneMap=(minimum)=>z.array(z.strictObject({id,newId:id})).min(minimum).max(32)
  .refine(items=>items.every(i=>i.id!==i.newId)&&new Set(items.map(i=>i.id)).size===items.length&&new Set(items.map(i=>i.newId)).size===items.length,"Duplicate mapping must be one-to-one with new IDs");
// Match the existing ordinary path limit of 32 vertices: fixed interior
// lanes consume one fewer than vertex count minus two exterior legs.
export const addShapeOperation=z.strictObject({ type: z.literal("add_shape"),allowOverlap:z.boolean().optional(), id, kind:shapeKind, x:position,y:position,width:size,height:size,label:labelText.optional(),labelStyle:labelTypography.optional(),style:style.optional()});
export const addTextOperation=z.strictObject({ type: z.literal("add_text"), id,x:position,y:position,text:textValue,typography:typography.optional(),fixedWidth:size.optional()});
export const addLineOperation=z.strictObject({ type: z.literal("add_line"), id,kind:z.enum(["line","arrow"]).optional(),points,style:style.optional(),heads:heads.optional()});
export const setLabelOperation=z.strictObject({ type: z.literal("set_label"), id,label:labelText.nullable(),labelStyle:labelTypography.optional() });
const op = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("add_box"),allowOverlap:z.boolean().optional(), id, label: labelText, x: position, y: position, width: size, height: size }),
  addShapeOperation,
  addTextOperation,
  z.strictObject({type:z.literal("add_image"),id,assetId:z.string().regex(/^[a-f0-9]{64}$/),x:position,y:position,width:size,height:size}),
  z.strictObject({type:z.literal("set_image_crop"),id,crop:imageCropSchema.nullable(),placement:z.enum(["center","source"]).optional()}),
  z.strictObject({type:z.literal("resize_image"),id,axis:z.enum(["width","height"]),size,aspect:z.enum(["current","source"])}),
  addLineOperation,
  z.strictObject({type:z.literal("set_path_points"),id,points}),
  z.strictObject({ type: z.literal("connect"), id, from: id, to: id, route: route.optional(),style:style.optional(),heads:heads.optional() }),
  z.strictObject({ type: z.literal("route_connector"), id, route }),
  z.strictObject({type:z.literal("set_elbow_lane"),id,axis:z.enum(["horizontal","vertical"]),coordinate:position}),
  z.strictObject({type:z.literal("release_elbow_lane"),id}),
  z.strictObject({type:z.literal("set_elbow_route"),id,lanes:z.array(z.strictObject({axis:z.enum(["horizontal","vertical"]),coordinate:position})).min(1).max(29).refine(v=>v.length%2===1,"Use an odd number of interior lanes")}),
  z.strictObject({ type: z.literal("move"),allowOverlap:z.boolean().optional(), id, x: position, y: position }),
  z.strictObject({ type: z.literal("resize"),allowOverlap:z.boolean().optional(), id,width:dimension,height:dimension }),
  z.strictObject({ type:z.literal("resize_text"),id,fontSize:z.number().int().min(12).max(64) }),
  z.strictObject({type:z.literal("resize_text_width"),id,width:size}),
  z.strictObject({ type:z.literal("rotate"),allowOverlap:z.boolean().optional(),id,degrees:z.number().min(-360).max(360) }),
  z.strictObject({type:z.literal("move_selection"),allowOverlap:z.boolean().optional(),ids:ids(1),dx:position,dy:position}),
  z.strictObject({type:z.literal("rotate_selection"),allowOverlap:z.boolean().optional(),ids:ids(1),degrees:z.number().min(-360).max(360)}),
  z.strictObject({type:z.literal("scale_selection"),allowOverlap:z.boolean().optional(),ids:ids(1),factor:z.number().min(0.25).max(4)}),
  z.strictObject({ type:z.literal("flip"),allowOverlap:z.boolean().optional(),ids:ids(1),axis:z.enum(["horizontal","vertical"]) }),
  z.strictObject({ type:z.literal("delete"),ids:ids(1),cascade:z.boolean().optional() }),
  z.strictObject({ type:z.literal("duplicate"),allowOverlap:z.boolean().optional(),items:z.array(z.strictObject({id,newId:id})).min(1).max(32).refine(items=>items.every(i=>i.id!==i.newId)&&new Set(items.map(i=>i.id)).size===items.length&&new Set(items.map(i=>i.newId)).size===items.length,"Duplicate mapping must be one-to-one with new IDs"),dx:position,dy:position }),
  z.strictObject({type:z.literal("duplicate_structure"),items:cloneMap(1),groups:cloneMap(0),dx:position,dy:position}),
  z.strictObject({ type:z.literal("align"),allowOverlap:z.boolean().optional(),ids:ids(2),mode:z.enum(["left","center_x","right","top","center_y","bottom"]) }),
  z.strictObject({ type:z.literal("distribute"),allowOverlap:z.boolean().optional(),ids:ids(3),axis:z.enum(["horizontal","vertical"]) }),
  z.strictObject({type:z.literal("apply_style_from"),sourceId:id,ids:ids(1)}).refine(v=>!v.ids.includes(v.sourceId),"Style source must not be a target"),
  z.strictObject({ type: z.literal("set_style"), id,style:style.refine(v=>Object.keys(v).length>0,"Specify at least one style") }),
  z.strictObject({type:z.literal("bind_text"),id,textId:id}),
  z.strictObject({type:z.literal("unbind_label"),id,newId:id.optional()}),
  setLabelOperation,
  z.strictObject({ type: z.literal("set_text"), id,text:textValue,typography:typography.optional() }),
  z.strictObject({ type: z.literal("set_arrowheads"), id,heads }),
  z.strictObject({type:z.literal("undo")}),
  z.strictObject({type:z.literal("redo")}),
  z.strictObject({type:z.literal("set_view"),ids:ids(0).optional(),
    scrollX:z.number().min(-20000).max(20000).optional(),scrollY:z.number().min(-20000).max(20000).optional(),
    zoom:z.number().min(0.1).max(3).optional(),theme:z.enum(["light","dark"]).optional(),
    background:z.string().regex(/^#[0-9a-fA-F]{6}$/).transform(s=>s.toLowerCase()).optional(),grid:z.boolean().optional()
  }).refine(v=>Object.keys(v).length>1,"Specify a view change"),
  z.strictObject({type:z.literal("fit_view"),ids:ids(1).optional()}),
  ...structureOperations,
]);

export const drawingBatchSchema = z.strictObject({
  generation: z.uuid(),
  connectionId: z.uuid(),
  sessionId: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  operations: z.array(op).min(1).max(32).refine(ops=>ops.length===1||!ops.some(o=>["undo","redo","set_view","fit_view"].includes(o.type)),"History or view operations must be the single operation."),
});

const MAX_ELEMENTS = 128;
const GAP = 8;



function boxAt(elements, id) {
  const element = elements.find((item) => item.id === id);
  if (!isShape(element)) throw new Error("A connector or resize must reference an existing shape.");
  return element;
}

// Intentional gap exceptions are pair-scoped and expire when separated.
function gapConflict(a,b){
  const x=elementBounds(a),y=elementBounds(b);
  return x.left<y.right+16&&x.right+16>y.left&&x.top<y.bottom+16&&x.bottom+16>y.top;
}
function hasGapPermission(a,b){return a.overlapWith?.includes(b.id)||b.overlapWith?.includes(a.id);}
function allowShapeGaps(shape,elements){
  const ids=elements.filter(e=>isShape(e)&&e.id!==shape.id&&gapConflict(shape,e)).map(e=>e.id);
  return ids.length?{...shape,overlapWith:ids}:shape;
}
function pruneShapeGaps(elements){
  return elements.map(e=>{
    if(!isShape(e)||!e.overlapWith)return e;
    const ids=e.overlapWith.filter(id=>elements.some(other=>isShape(other)&&other.id===id&&other.id!==e.id&&gapConflict(e,other)));
    if(ids.length===e.overlapWith.length)return e;
    const {overlapWith,...shape}=e;
    return ids.length?{...shape,overlapWith:ids}:shape;
  });
}
export function authorizeDocumentShapeGaps(elements){
  return elements.map(e=>isShape(e)?allowShapeGaps(e,elements):e);
}
export function drawingOverlapPairs(elements){
  const shapes=elements.filter(isShape);
  return shapes.flatMap((a,i)=>shapes.slice(i+1).filter(b=>gapConflict(a,b)).map(b=>[a.id,b.id]));
}
const isConnectorTarget=e=>isShape(e)||e?.type==="image"||e?.type==="text"||isFrame(e);
function endpointAt(elements,id,metrics){
 const target=elements.find(e=>e.id===id);
 if(!isConnectorTarget(target))throw new Error("Connector target must be a shape, image, frame or measured standalone text.");
 if(target.type!=="text")return target;
 const m=metrics?.get(id),limit=textElementMetricsBound(target);
 if(!m||!Number.isFinite(m.width)||!Number.isFinite(m.height)||m.width<=0||m.height<=0||m.width>limit.width||m.height>limit.height||
    target.fixedWidth!==undefined&&Math.abs(m.width-target.fixedWidth)>.01)
   throw new Error("Text connector target requires current native measured dimensions.");
 return {...target,width:m.width,height:m.height};
}
function assertBounds(box, elements) {
  assertElementBounds(box);
  for (const other of elements) {
    if (other.id === box.id || !isShape(other)) continue;
    if(gapConflict(box,other)&&!hasGapPermission(box,other))
      throw new Error("Shapes must remain distinct with a visible gap unless overlap is explicitly authorized.");
  }
}

/** Native Excalidraw elbow skeleton. Facing edges are chosen on the dominant
 * available separation axis, with a mid-gap orthogonal dogleg. The original
 * converter supplies actual fixed-point endpoint bindings. No caller points
 * or raw element data are accepted. This is not a global obstacle router. */
function elbowConnector(id, from, to, fixed=null) {
  const gap = 5; // Excalidraw 0.18 fixed-point binding distance.
  const a=elementBounds(from,from.type==="text"?from:undefined),b=elementBounds(to,to.type==="text"?to:undefined);
  const horizontal=Math.max(b.left-a.right,a.left-b.right),vertical=Math.max(b.top-a.bottom,a.top-b.bottom);
  const ax=from.x+from.width/2, ay=from.y+from.height/2;
  const bx=to.x+to.width/2, by=to.y+to.height/2;
  let global,majorAxis;
  if (horizontal >= vertical && horizontal > 2*gap) {
    majorAxis="vertical";
    const sign=Math.sign(bx-ax);
    const x=ax+sign*(rayFraction(from,sign,0)+gap), endX=bx-sign*(rayFraction(to,-sign,0)+gap);
    const middle=(x+endX)/2;
    global = [[x,ay],[middle,ay],[middle,by],[endX,by]];
  } else if (vertical > 2*gap) {
    majorAxis="horizontal";
    const sign=Math.sign(by-ay);
    const y=ay+sign*(rayFraction(from,0,sign)+gap), endY=by-sign*(rayFraction(to,0,-sign)+gap);
    const middle=(y+endY)/2;
    global = [[ax,y],[ax,middle],[bx,middle],[bx,endY]];
  } else {
    throw new Error("There is not enough space for an elbow connector.");
  }
  // Positional bounds and nonzero segments are derived solely from the
  // validated boxes. Collapse redundant points for aligned boxes.
  let compact=global.filter((point,index)=>index===0||point[0]!==global[index-1][0]||point[1]!==global[index-1][1]);
  const lanes=Array.isArray(fixed)?fixed:fixed?[fixed]:null;
  if(lanes){
    if(!(lanes.length>=1&&lanes.length<=29&&lanes.length%2===1)||lanes.some((lane,i)=>lane.axis!==(i%2===0?majorAxis:majorAxis==="vertical"?"horizontal":"vertical")||!Number.isInteger(lane.coordinate)||Math.abs(lane.coordinate)>10000))
      throw new Error("Manual elbow lane orientation is incompatible with current endpoints.");
    const start=global[0],end=global[3],major=majorAxis==="vertical"?0:1,cross=1-major,sign=Math.sign(end[major]-start[major]);
    // Ordered major-axis lanes remain strictly between endpoint headings;
    // alternating cross-axis coordinates create native editable waypoints.
    // Monotonic main-axis traversal prevents self-crossing or reversing the
    // endpoint heading. Cross-axis detours may extend beyond endpoint centers.
    if(lanes.length===1&&compact.length!==4)throw new Error("Manual elbow lane requires a compatible four-point elbow.");
    let previous=start[major];for(const lane of lanes.filter((_,i)=>i%2===0)){
      if((lane.coordinate-previous)*sign<gap||(end[major]-lane.coordinate)*sign<gap)throw new Error("Manual elbow lane must remain inside the compatible endpoint gap in route order.");
      previous=lane.coordinate;
    }
    const waypoint=(majorCoord,crossCoord)=>major===0?[majorCoord,crossCoord]:[crossCoord,majorCoord];
    const majorCoords=lanes.filter((_,i)=>i%2===0).map(l=>l.coordinate),crossCoords=[start[cross],...lanes.filter((_,i)=>i%2===1).map(l=>l.coordinate),end[cross]];
    compact=[start];for(let i=0;i<majorCoords.length;i++){
      if(lanes.length>1&&Math.abs(crossCoords[i+1]-crossCoords[i])<gap)throw new Error("Manual elbow route cannot contain collapsed or short interior legs.");
      compact.push(waypoint(majorCoords[i],crossCoords[i]),waypoint(majorCoords[i],crossCoords[i+1]));
    }compact.push(end);
  }
  const [x,y]=compact[0];
  const points=compact.map(([px,py])=>[px-x,py-y]);
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return {type:"arrow",id,x,y,width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys),points,
    elbowed:true,fixedSegments:lanes?lanes.map((_,i)=>({index:i+2,start:[...points[i+1]],end:[...points[i+2]]})):[],
    ...(lanes?lanes.length===1?{manualLane:{...lanes[0]}}:{manualRoute:lanes.map(lane=>({...lane}))}:{}),endArrowhead:"arrow",start:{id:from.id},end:{id:to.id},
    ...([from,to].some(e=>e.type==="text")?{textEndpointDimensions:Object.fromEntries([from,to].filter(e=>e.type==="text").map(e=>[e.id,{width:e.width,height:e.height}]))}:{})};
}

function connector(id, from, to, routing = "straight",fixed=null) {
  if (routing === "elbow") return elbowConnector(id,from,to,fixed);
  if(fixed)throw new Error("Release the fixed elbow lane before switching to straight routing.");
  const ax = from.x + from.width / 2, ay = from.y + from.height / 2;
  const bx = to.x + to.width / 2, by = to.y + to.height / 2;
  const dx = bx - ax, dy = by - ay, distance = Math.hypot(dx, dy);
  const edge = box=>rayFraction(box,dx,dy);
  const startFraction = edge(from) + GAP / distance;
  const endFraction = 1 - edge(to) - GAP / distance;
  if (!(startFraction < endFraction)) throw new Error("There is not enough space for this connector.");
  const x = ax + dx * startFraction, y = ay + dy * startFraction;
  const w = dx * (endFraction - startFraction), h = dy * (endFraction - startFraction);
  return {
    type: "arrow", id, x, y, width: Math.abs(w), height: Math.abs(h),
    points: [[0, 0], [w, h]], endArrowhead: "arrow",
    // Excalidraw 0.18's skeleton converter resolves these stable IDs into
    // actual startBinding/endBinding objects when rendering native elements.
    start: {id: from.id}, end: {id: to.id},
    ...([from,to].some(e=>e.type==="text")?{textEndpointDimensions:Object.fromEntries([from,to].filter(e=>e.type==="text").map(e=>[e.id,{width:e.width,height:e.height}]))}:{}),
  };
}

/** Build a complete candidate without mutating the current scene. The app's
 * original line-numbered edit reducer owns each insert/replace operation. */
// Only existing standalone text in precision layout operations needs a native
// measurement. A measured operation is deliberately a single-operation batch,
// so the observed text descriptor cannot be changed by an earlier operation.
function expandedSelectionIds(elements,ids,includeFrameChildren=false){
  const selected=new Set(ids);
  if(includeFrameChildren)for(const e of elements)if(isFrame(e)&&selected.has(e.id))for(const id of e.children)selected.add(id);
  return selected;
}
const textDescriptor=e=>({id:e.id,text:e.text,fontSize:e.fontSize??20,fontFamily:e.fontFamily??5,textAlign:e.textAlign??"left"});
const textGeometryChanged=(a,b)=>a.text!==b.text||(a.fontSize??20)!==(b.fontSize??20)||(a.fontFamily??5)!==(b.fontFamily??5)||(a.textAlign??"left")!==(b.textAlign??"left")||a.fixedWidth!==b.fixedWidth||a.wrappedText!==b.wrappedText;
const styleBindingGeometryChanged=(a,b)=>changesTextFont(a,b)||a.fixedWidth===undefined&&(a.textAlign??"left")!==b.textAlign;
const hasTextBinding=(elements,id)=>elements.some(e=>isBoundConnector(e)&&(e.start.id===id||e.end.id===id));
// A cloned text endpoint is measured in its exact translated native pose,
// with both source and prospective destination identity in one request.
// Uncopied external connectors are not part of a clone operation.
function duplicateTextRequests(elements,operation){
 if(!["duplicate","duplicate_structure"].includes(operation.type))return [];
 const mapped=new Map(operation.items.map(i=>[i.id,i.newId])),byId=new Map(elements.map(e=>[e.id,e])),sources=new Set();
 for(const edge of elements.filter(isBoundConnector)){
   if(mapped.has(edge.id)&&(!mapped.has(edge.start.id)||!mapped.has(edge.end.id)))throw new Error("Duplicate connector requires explicit copies of both endpoints.");
   for(const id of [edge.start.id,edge.end.id])if(mapped.has(id)&&byId.get(id)?.type==="text"){
     if(!edge.textEndpointDimensions?.[id])throw new Error("Existing bound text endpoint lacks accepted native dimensions.");
     sources.add(id);
   }
 }
 return [...sources].map(id=>{
   const source=byId.get(id),copy=translate(source,operation.dx,operation.dy);
   return {...textDescriptor(source),cloneId:mapped.get(id),x:copy.x,y:copy.y};
 });
}
function measuredDuplicateEndpoints(elements,operation,metrics){
 const requests=duplicateTextRequests(elements,operation),clones=new Map();
 for(const r of requests){
   const original=elements.find(e=>e.id===r.id),m=metrics?.get(r.id),n=m?.prospective,bounds=textElementMetricsBound(original);
   if(!m||!n||n.cloneId!==r.cloneId||![m.width,m.height,n.width,n.height].every(Number.isFinite)||
      m.width<=0||m.height<=0||n.width<=0||n.height<=0||m.width>bounds.width||m.height>bounds.height||
      Math.abs(m.width-n.width)>.01||Math.abs(m.height-n.height)>.01)
     throw new Error("Text-bound connector duplication requires current and exact remapped native clone measurements.");
   clones.set(r.cloneId,{width:n.width,height:n.height});
 }
 return clones;
}
export function prospectiveTextRequests(elements,operations){
 const result=[];
 for(const operation of operations){
  if(["duplicate","duplicate_structure"].includes(operation.type)){
   result.push(...duplicateTextRequests(elements,operation));
  }else if(operation.type==="apply_style_from"){
   result.push(...styleTextProspects(elements,operation));
  }else if(operation.type==="scale_group"||operation.type==="scale_selection"){
   for(const e of elements.filter(e=>e.type==="text"&&e.fixedWidth===undefined&&(operation.type==="scale_selection"?operation.ids.includes(e.id):(e.groupIds??[]).includes(operation.groupId))))
    result.push(textDescriptor({...e,fontSize:scaledTextFontSize(e,operation.factor)}));
  }else if(operation.type==="resize_text"||operation.type==="set_text"){
   const e=elements.find(e=>e.id===operation.id&&e.type==="text");
   if(!e||e.fixedWidth!==undefined||!hasTextBinding(elements,e.id))continue;
   const candidate=operation.type==="resize_text"?{...e,fontSize:operation.fontSize}:{...e,...operation.typography,text:operation.text};
   if(textGeometryChanged(e,candidate))result.push(textDescriptor(candidate));
  }
 }
 return result;
}
export function requiredTextMetrics(elements,operations) {
  const result=new Set();
  for(const op of operations){
    if(["duplicate","duplicate_structure"].includes(op.type)){
      for(const request of duplicateTextRequests(elements,op))result.add(request.id);
    }else if(op.type==="apply_style_from"){
      for(const target of textStyleCopyTargets(elements,op))result.add(target.id);
    }else if(["align","distribute","flip","rotate_selection","scale_selection"].includes(op.type)){
      const selected=expandedSelectionIds(elements,op.ids,op.type==="flip");
      for(const e of elements)if(e.type==="text"&&selected.has(e.id))result.add(e.id);
    }else if(["rotate_group","scale_group","flip_group","align_groups","distribute_groups"].includes(op.type)){
      const selected=op.groupIds??[op.groupId];
      for(const e of elements)if(e.type==="text"&&groupIds(e).some(g=>selected.includes(g)))result.add(e.id);
    }
  }
  const byId=new Map(elements.map(e=>[e.id,e]));
  let edges=elements.filter(isBoundConnector);
  const collect=id=>{if(byId.get(id)?.type==="text")result.add(id);};
  for(const op of operations){
    // Preserve the already-qualified delete-then-edit batch for text that
    // no longer has any binding. Any later measured operation still requires
    // its own current-revision single operation.
    if(op.type==="delete"){
      const removed=new Set(op.ids);
      edges=edges.filter(e=>!removed.has(e.id)&&!removed.has(e.start.id)&&!removed.has(e.end.id));
      continue;
    }
    if(op.type==="connect"){collect(op.from);collect(op.to);continue;}
    if(op.type==="apply_style_from"){
      const changed=new Set(textStyleCopyTargets(elements,op).filter(e=>styleBindingGeometryChanged(byId.get(e.id),e)).map(e=>e.id));
      for(const edge of edges)if(changed.has(edge.start.id)||changed.has(edge.end.id)){collect(edge.start.id);collect(edge.end.id);}
      continue;
    }
    if(!["move","resize","rotate","flip","align","distribute","route_connector","move_group","rotate_group","scale_group","flip_group","align_groups","distribute_groups","set_image_crop","resize_image","resize_text","resize_text_width","set_text","move_selection","rotate_selection","scale_selection","set_elbow_lane","set_elbow_route","release_elbow_lane"].includes(op.type))continue;
    if(op.type==="set_text"){
      const e=byId.get(op.id);
      if(e?.type==="text"&&e.fixedWidth===undefined&&!textGeometryChanged(e,{...e,...op.typography,text:op.text}))continue;
    }
    const touched=new Set(op.ids??(op.id?[op.id]:[]));
    if(op.type==="move"&&isFrame(byId.get(op.id)))for(const e of elements)if(e.frameId===op.id)touched.add(e.id);
    if(op.type==="move_selection"||op.type==="flip")for(const e of elements)if(e.frameId&&touched.has(e.frameId))touched.add(e.id);
    const groups=op.groupIds??(op.groupId?[op.groupId]:[]);
    for(const e of elements)if(groupIds(e).some(g=>groups.includes(g)))touched.add(e.id);
    for(const edge of edges)if(touched.has(edge.id)||touched.has(edge.start.id)||touched.has(edge.end.id)){
      collect(edge.start.id);collect(edge.end.id);
    }
  }
  if(result.size&&operations.length!==1)throw new Error("Native measured text layout requires a single operation at the current revision.");
  return [...result];
}
export function applyDotsDrawingBatch(elements,operations,metrics,layouts,imageDimensions) {
  const required=requiredTextMetrics(elements,operations);
  // An already accepted text binding is also an independent expectation for
  // the current measured rectangle: don't use a conflicting observation to
  // position a group, even if a new prospective rectangle is valid.
  const prospectiveEdit=operations.some(op=>["resize_text","resize_text_width","set_text","scale_group","scale_selection","set_elbow_lane","set_elbow_route","release_elbow_lane","duplicate","duplicate_structure"].includes(op.type)||
    op.type==="apply_style_from"&&textStyleCopyTargets(elements,op).some(e=>hasTextBinding(elements,e.id)&&styleBindingGeometryChanged(elements.find(p=>p.id===e.id),e)));
  for(const edge of prospectiveEdit?elements.filter(isBoundConnector):[])for(const id of [edge.start.id,edge.end.id]){
    const prior=edge.textEndpointDimensions?.[id];
    if(!prior||!required.includes(id))continue;
    const actual=metrics?.get(id);
    if(!actual||!Number.isFinite(actual.width)||!Number.isFinite(actual.height))
      throw new Error("Bound text edit requires current native measured dimensions.");
    if(Math.abs(actual.width-prior.width)>.01||Math.abs(actual.height-prior.height)>.01)
      throw new Error("Current native text endpoint dimensions do not agree with the accepted connector.");
  }
  const layoutRequests=fixedTextLayoutRequests(elements,operations),labelReleases=labelReleaseRequests(elements,operations);
  let next = [...elements];
  const insert = (element,afterLine=next.length) => {
    if(element.type==="arrow")assertArrowLabelFits(element);
    if (occupiedDrawingIds(next).has(element.id)) throw new Error("Drawing or group ID already exists.");
    if (next.length >= MAX_ELEMENTS) throw new Error("Drawing element limit reached.");
    next = applyWhiteboardEditOperations(next, [{type: "insert_after", line: afterLine, element}]);
  };
  const replace = (element,allowUnlock=false) => {
    if(element.type==="arrow")assertArrowLabelFits(element);
    const index = next.findIndex((item) => item.id === element.id);
    if(index<0)throw new Error("Drawing element does not exist.");
    assertEditable(next,next[index],{allowUnlock});
    next = applyWhiteboardEditOperations(next, [{type: "replace", line: index + 1, element}]);
  };
  function getElement(elementId,missing="Drawing element does not exist.") {
    const element=next.find(item=>item.id===elementId);
    if(!element) throw new Error(missing);
    return element;
  }
  function rebuildAffected(shapeIds,endpointMetrics=metrics) {
    const ids=new Set(shapeIds);
    const edges=next.filter(el=>isBoundConnector(el)&&(ids.has(el.start.id)||ids.has(el.end.id)));
    for(const edge of edges) replace({...preserveConnectorAppearance(edge,connector(edge.id,endpointAt(next,edge.start.id,endpointMetrics),endpointAt(next,edge.end.id,endpointMetrics),edge.elbowed?"elbow":"straight",edge.manualRoute??edge.manualLane)),...structureOf(edge)});
  }
  function applyTransforms(transformed,allowOverlap=false) {
    const endpointMetrics=new Map(metrics??[]);
    // Preserve current measurements for unrelated endpoints, but use only an
    // observed prospective rectangle for any transformed bound text whose
    // semantic content/layout/font changed. Never substitute old dimensions.
    for(const e of transformed.filter(e=>e.type==="text"&&hasTextBinding(next,e.id))){
      const original=getElement(e.id);
      if(!textGeometryChanged(original,e))continue;
      const observed=e.fixedWidth!==undefined?layouts?.get(e.id):metrics?.get(e.id)?.prospective;
      if(!observed||!metrics?.get(e.id))throw new Error("Bound text edit requires current and prospective native measured dimensions.");
      endpointMetrics.set(e.id,{width:observed.width,height:observed.height});
    }
    // Validate after all positions are installed: avoid false failures from
    // transient overlaps while transforming a selection atomically.
    for(const element of transformed) replace(element);
    if(allowOverlap)for(const element of transformed.filter(isShape))replace(allowShapeGaps(element,next));
    for(const element of transformed) {
      if(isShape(element))assertBounds(getElement(element.id),next);else assertElementBounds(element);
    }
    rebuildAffected(transformed.filter(isConnectorTarget).map(e=>e.id),endpointMetrics);
  }
  function selection(selectedIds,{includeFrameChildren=false}={}){
    // Frame move/reflection explicitly means its complete owned children;
    // otherwise a frame container is not an alignment or rotation unit.
    const selected=expandedSelectionIds(next,selectedIds,includeFrameChildren);
    const elements=[...selected].map(id=>getElement(id));
    requireWholeGroups(next,[...selected]);
    for(const e of elements.filter(isBoundConnector)){
      if(!selected.has(e.start.id)||!selected.has(e.end.id))throw new Error("A selected bound connector requires both endpoints; it cannot transform independently.");
    }
    const primary=elements.filter(e=>!isBoundConnector(e));
    if(primary.some(e=>!isShape(e)&&e.type!=="text"&&e.type!=="image"&&!isPath(e)&&!(includeFrameChildren&&isFrame(e))))throw new Error("Selection geometry supports shapes, images, measured text and unbound paths; frame containers are not supported for this operation.");
    if(!primary.length)throw new Error("Selection must include drawable units.");
    return primary;
  }
  function textHasBinding(id){return next.some(e=>isBoundConnector(e)&&(e.start.id===id||e.end.id===id));}
  function requireIndependentGeometry(element){
    if(groupIds(element).length)throw new Error("Move the whole group or explicitly ungroup before changing individual geometry.");
  }
  function groupUnit(groupId,{translationOnly=false}={}){
    const members=groupMembers(next,groupId);
    requireWholeGroups(next,members.map(e=>e.id));
    if(members.some(e=>groupIds(e).at(-1)!==groupId))throw new Error("Select the complete outermost group.");
    if(!translationOnly&&members.some(e=>!isShape(e)&&e.type!=="text"&&e.type!=="image"&&!(isPath(e)&&!isBoundConnector(e))))
      throw new Error("Group layout and transforms require shapes, images, measured text and unbound paths.");
    return members;
  }
  function layoutUnits(operation,membersByUnit){
    const align=operation.type==="align_groups"||operation.type==="align";
    if(membersByUnit.size<(align?2:3))throw new Error("Select at least "+(align?2:3)+" distinct rigid layout units.");
    const units=[...membersByUnit].map(([id,members])=>{
      const bounds=groupBounds(members,metrics);
      return {members,proxy:{id,type:"rectangle",x:bounds.left,y:bounds.top,width:bounds.right-bounds.left,height:bounds.bottom-bounds.top}};
    });
    const proxies=units.map(u=>u.proxy);
    const moved=align?alignGeometry(proxies,operation.mode):distributeGeometry(proxies,operation.axis,undefined,operation.allowOverlap);
    const transformed=units.flatMap(u=>{
      const target=moved.find(p=>p.id===u.proxy.id);
      return u.members.map(e=>translate(e,target.x-u.proxy.x,target.y-u.proxy.y));
    });
    applyTransforms(transformed,operation.allowOverlap);
  }
  function layoutGroups(operation){
    layoutUnits(operation,new Map(operation.groupIds.map(id=>[id,groupUnit(id)])));
  }
  function layoutSelection(operation){
    const elements=selection(operation.ids),units=new Map();
    for(const e of elements){
      const key=groupIds(e).at(-1)??e.id;
      const members=units.get(key)??[];members.push(e);units.set(key,members);
    }
    // Preserve the established native-metric path for independent elements.
    if(units.size===elements.length&&elements.every(e=>!groupIds(e).length)){
      if(units.size<(operation.type==="align"?2:3))throw new Error("Select enough distinct rigid layout units.");
      applyTransforms(operation.type==="align"?alignGeometry(elements,operation.mode,metrics):distributeGeometry(elements,operation.axis,metrics,operation.allowOverlap),operation.allowOverlap);
    }else layoutUnits(operation,units);
  }
  function deleteElements(operation) {
    const selected=new Set(operation.ids);
    for(const id of selected)getElement(id);
    requireWholeGroups(next,[...selected]);
    const incident=next.filter(e=>isBoundConnector(e)&&(selected.has(e.start.id)||selected.has(e.end.id))&&!selected.has(e.id));
    if(incident.length&&!operation.cascade)throw new Error("Delete references a bound connector; select it or explicitly cascade.");
    for(const edge of incident)selected.add(edge.id);
    for(const id of selected)assertEditable(next,getElement(id));
    // Deleting a frame releases its children rather than destroying them.
    // Removing a child from a retained frame explicitly updates membership.
    for(const frame of next.filter(isFrame)){
      if(selected.has(frame.id))for(const child of next.filter(e=>e.frameId===frame.id))assertEditable(next,child);
      else if(frame.children.some(id=>selected.has(id)))replace({...frame,children:frame.children.filter(id=>!selected.has(id))});
    }
    const lines=next.map((e,i)=>selected.has(e.id)?i+1:null).filter(n=>n!==null).reverse();
    next=applyWhiteboardEditOperations(next,lines.map(line=>({type:"delete",line})));
  }
  function translatedFixedRoute(source,operation){
    const offsetLane=lane=>({...lane,coordinate:lane.coordinate+(lane.axis==="vertical"?operation.dx:operation.dy)});
    return source.manualRoute?source.manualRoute.map(offsetLane):source.manualLane?offsetLane(source.manualLane):null;
  }
  function duplicateElements(operation) {
    const map=new Map(operation.items.map(item=>[item.id,item.newId]));
    const originals=operation.items.map(item=>getElement(item.id)),copyMetrics=measuredDuplicateEndpoints(next,operation,metrics);
    for(const source of originals){assertEditable(next,source);if(isFrame(source))throw new Error("Duplicate explicit frame children as independent copies; frame duplication is not implicit.");}
    for(const item of operation.items)if(occupiedDrawingIds(next).has(item.newId))throw new Error("Duplicate target ID already exists.");
    const cloned=[];
    for(const source of originals) {
      if(isBoundConnector(source)){
        if(!map.has(source.start.id)||!map.has(source.end.id))throw new Error("Duplicate connector requires explicit copies of both endpoints.");
        continue;
      }
      let clone={...translate(structuredClone(source),operation.dx,operation.dy),id:map.get(source.id)};
      delete clone.groupIds;delete clone.frameId;delete clone.locked;delete clone.overlapWith;
      if(clone.label)clone.label={...clone.label,id:"__label_"+clone.id};
      insert(clone);cloned.push(clone);
    }
    if(operation.allowOverlap)for(const element of cloned.filter(isShape))replace(allowShapeGaps(element,next));
    for(const element of cloned){if(isShape(element))assertBounds(getElement(element.id),next);else assertElementBounds(element);}
    for(const source of originals.filter(isBoundConnector)){
      const lane=translatedFixedRoute(source,operation);
      const geometry=connector(map.get(source.id),endpointAt(next,map.get(source.start.id),copyMetrics),endpointAt(next,map.get(source.end.id),copyMetrics),source.elbowed?"elbow":"straight",lane);
      insert(preserveConnectorAppearance(source,geometry));
    }
  }
  function duplicateStructure(operation) {
    const map=new Map(operation.items.map(i=>[i.id,i.newId]));
    const groups=new Map(operation.groups.map(i=>[i.id,i.newId]));
    for(const sourceId of map.keys())getElement(sourceId);
    const originals=next.filter(e=>map.has(e.id));
    requireWholeGroups(next,[...map.keys()]);
    const originalGroups=new Set(originals.flatMap(groupIds));
    if(groups.size!==originalGroups.size||[...originalGroups].some(g=>!groups.has(g)))
      throw new Error("Structure duplication requires an exact map of every selected group.");
    if(!originalGroups.size&&!originals.some(isFrame))throw new Error("Structure duplication requires a complete frame or group.");
    const occupied=occupiedDrawingIds(next);
    const destinations=[...map.values(),...groups.values()];
    if(new Set(destinations).size!==destinations.length||destinations.some(i=>occupied.has(i)))
      throw new Error("Duplicate element and group target IDs must be unique and unused.");
    for(const source of originals){
      assertEditable(next,source);
      if(isFrame(source)&&source.children.some(i=>!map.has(i)))
        throw new Error("Duplicate frame requires explicit maps of every child.");
      if(isBoundConnector(source)&&(!map.has(source.start.id)||!map.has(source.end.id)))
        throw new Error("Duplicate connector requires explicit maps of both endpoints.");
    }
    for(const edge of next.filter(isBoundConnector)){
      if(map.has(edge.start.id)&&map.has(edge.end.id)&&!map.has(edge.id))
        throw new Error("Structure duplication requires every internal connector map.");
    }
    const copies=new Map(),copyMetrics=measuredDuplicateEndpoints(next,operation,metrics);
    for(const source of originals.filter(e=>!isBoundConnector(e))){
      const copy={...translate(structuredClone(source),operation.dx,operation.dy),id:map.get(source.id)};
      delete copy.frameId;delete copy.locked;
      // Preserve only the source's already-confirmed internal shape overlap
      // pairs with the copied IDs; never grant permission against originals.
      if(copy.overlapWith){const ids=copy.overlapWith.filter(id=>map.has(id)).map(id=>map.get(id));delete copy.overlapWith;if(ids.length)copy.overlapWith=ids;}
      if(copy.groupIds)copy.groupIds=copy.groupIds.map(g=>groups.get(g));
      if(isFrame(copy))copy.children=copy.children.map(i=>map.get(i));
      if(copy.label)copy.label={...copy.label,id:"__label_"+copy.id};
      copies.set(source.id,copy);
    }
    for(const source of originals.filter(isBoundConnector)){
      const lane=translatedFixedRoute(source,operation);
      const geometry=connector(map.get(source.id),endpointAt([...copies.values()],map.get(source.start.id),copyMetrics),endpointAt([...copies.values()],map.get(source.end.id),copyMetrics),source.elbowed?"elbow":"straight",lane);
      copies.set(source.id,preserveConnectorAppearance(source,geometry));
    }
    // Source order, not caller-map order; new frame membership is reconciled
    // from remapped explicit children and remapped internal connector endpoints.
    const cloned=originals.map(e=>copies.get(e.id));
    const combined=[...next,...cloned];
    for(const copy of cloned){if(isShape(copy))assertBounds(copy,combined);else assertElementBounds(copy);}
    for(const copy of cloned)insert(copy);
  }
  for (const operation of operations) {
    const previous=next;
    if (operation.type === "add_box") {
      let box = { type: "rectangle", id: operation.id, x: operation.x, y: operation.y,
        width: operation.width, height: operation.height, label: labelFor(operation.id,operation.label),
        backgroundColor: "#e7f5ff", fillStyle: "solid", strokeColor: "#1e1e1e" };
      if(operation.allowOverlap)box=allowShapeGaps(box,next);
      assertBounds(box, next);
      insert(box);
    } else if (operation.type === "add_shape") {
      let shape=createShape(operation); if(operation.allowOverlap)shape=allowShapeGaps(shape,next); assertBounds(shape,next); insert(shape);
    } else if (operation.type === "add_text") {
      if(operation.fixedWidth!==undefined){
        const text=withFixedTextLayout({type:"text",id:operation.id,x:operation.x,y:operation.y,text:operation.text,...operation.typography},layoutRequests,layouts);
        assertElementBounds(text);insert(text);
      }else insert(createText(operation));
    } else if(operation.type==="set_image_crop"){
      const original=getElement(operation.id);requireIndependentGeometry(original);
      assertImageCropAsset(operation.crop,imageDimensions?.(original.fileId));
      applyTransforms([cropImage(original,operation.crop,operation.placement)]);
    } else if(operation.type==="resize_image"){
      const original=getElement(operation.id);requireIndependentGeometry(original);
      applyTransforms([resizeImageProportionally(original,operation,imageDimensions?.(original.fileId))]);
    } else if(operation.type==="add_image"){
      const image={type:"image",id:operation.id,fileId:operation.assetId,x:operation.x,y:operation.y,width:operation.width,height:operation.height,scale:[1,1],status:"saved",crop:null};
      assertElementBounds(image);insert(image);
    } else if (operation.type === "add_line") {
      insert(createPath(operation));
    } else if(operation.type==="set_path_points"){
      const original=getElement(operation.id);
      if((original.type!=="line"&&original.type!=="arrow")||isBoundConnector(original)||original.elbowed)
        throw new Error("Path vertex editing requires an unbound line or arrow.");
      requireIndependentGeometry(original);
      const path=createPath({id:original.id,kind:original.type,points:operation.points});
      applyTransforms([{...original,x:path.x,y:path.y,width:path.width,height:path.height,points:path.points,angle:0}]);
    } else if(operation.type==="add_freehand"){
      insert(createFreehand(operation));
    } else if(operation.type==="group"){
      const selected=operation.ids.map(getElement);
      requireWholeGroups(next,operation.ids);
      if(occupiedDrawingIds(next).has(operation.groupId))throw new Error("Group ID already exists.");
      if(selected.some(e=>isFrame(e)||isBoundConnector(e)))throw new Error("Select drawable elements, not frames or bound connectors.");
      if(selected.some(e=>groupIds(e).length>=8))throw new Error("Group nesting is limited to eight levels.");
      if(new Set(selected.map(e=>e.frameId??null)).size!==1)throw new Error("Groups must share one frame scope.");
      for(const e of selected)replace({...e,groupIds:[...groupIds(e),operation.groupId]});
    } else if(operation.type==="ungroup"){
      for(const e of groupMembers(next,operation.groupId))replace({...e,groupIds:groupIds(e).filter(g=>g!==operation.groupId)});
    } else if(operation.type==="move_group"){
      const members=groupUnit(operation.groupId,{translationOnly:true});
      applyTransforms(members.map(e=>translate(e,operation.dx,operation.dy)),operation.allowOverlap);
    } else if(operation.type==="rotate_group"||operation.type==="scale_group"||operation.type==="flip_group"){
      const members=groupUnit(operation.groupId);
      const bounds=groupBounds(members,metrics);
      const transformed=members.map(e=>{
        if(operation.type==="rotate_group")return rotateGroupGeometry(e,operation.degrees,bounds,metrics);
        if(operation.type==="flip_group")return flipGeometry(e,operation.axis,bounds,metrics);
        if(e.type==="text"&&e.fixedWidth!==undefined){
          const target=withFixedTextLayout(e,layoutRequests,layouts);
          return scaleGroupGeometry(e,operation.factor,bounds,metrics,target,layouts.get(e.id));
        }
        return scaleGroupGeometry(e,operation.factor,bounds,metrics);
      });
      if(operation.type==="scale_group")for(const e of transformed.filter(isShape))assertLabelFits(e);
      applyTransforms(transformed,operation.allowOverlap);
    } else if(operation.type==="align_groups"||operation.type==="distribute_groups"){
      layoutGroups(operation);
    } else if(operation.type==="add_frame"){
      insert({type:"frame",id:operation.id,name:operation.name,x:operation.x,y:operation.y,width:operation.width,height:operation.height,children:operation.ids});
    } else if(operation.type==="set_frame_members"||operation.type==="rename_frame"){
      const frame=getElement(operation.id);
      if(!isFrame(frame))throw new Error("Frame operation requires a frame.");
      replace({...frame,...(operation.type==="set_frame_members"?{children:operation.ids}:{name:operation.name})});
    } else if(operation.type==="set_layer"){
      const selected=operation.ids.map(getElement);
      requireWholeGroups(next,operation.ids);
      for(const e of selected)assertEditable(next,e);
      next=reorder(next,operation.ids,operation.position);
    } else if(operation.type==="set_lock"){
      for(const e of operation.ids.map(getElement))replace({...e,locked:operation.locked},true);
    } else if (operation.type === "connect") {
      if (operation.from === operation.to) throw new Error("A connector must join two distinct supported targets.");
      if (next.some(el => isBoundConnector(el) && el.start.id === operation.from && el.end.id === operation.to)) {
        throw new Error("This directed connection already exists.");
      }
      const from=endpointAt(next,operation.from,metrics),to=endpointAt(next,operation.to,metrics);
      assertEditable(next,from);assertEditable(next,to);
      const edge=connector(operation.id,from,to,operation.route);
      insert(applyHeads(applyStyle(edge,operation.style),operation.heads));
    } else if (operation.type === "route_connector") {
      const edge=next.find(el=>el.id===operation.id && isBoundConnector(el));
      if (!edge) throw new Error("Route must reference an existing bound connector.");
      replace({...preserveConnectorAppearance(edge,connector(edge.id,endpointAt(next,edge.start.id,metrics),endpointAt(next,edge.end.id,metrics),operation.route,edge.manualRoute??edge.manualLane)),...structureOf(edge)});
    } else if(operation.type==="set_elbow_lane"||operation.type==="set_elbow_route"||operation.type==="release_elbow_lane"){
      const edge=next.find(e=>e.id===operation.id&&isBoundConnector(e)&&e.elbowed);
      if(!edge)throw new Error("Manual lane requires an existing bound elbow connector.");
      if(operation.type==="release_elbow_lane"&&!edge.manualLane&&!edge.manualRoute)throw new Error("This elbow has no fixed lane to release.");
      if(operation.type==="set_elbow_lane"&&edge.points.length!==4)throw new Error("Manual lane requires a compatible four-point elbow.");
      const lane=operation.type==="set_elbow_route"?operation.lanes:operation.type==="set_elbow_lane"?{axis:operation.axis,coordinate:operation.coordinate}:null;
      const geometry=connector(edge.id,endpointAt(next,edge.start.id,metrics),endpointAt(next,edge.end.id,metrics),"elbow",lane);
      assertElementBounds(geometry);
      replace({...preserveConnectorAppearance(edge,geometry),...structureOf(edge)});
    } else if (operation.type === "move") {
      const original=getElement(operation.id);
      if(isBoundConnector(original)) throw new Error("Move the endpoints of a bound connector instead.");
      const element={...original,x:operation.x,y:operation.y};
      if(isFrame(original)){
        const dx=operation.x-original.x,dy=operation.y-original.y;
        applyTransforms([element,...next.filter(e=>e.frameId===original.id&&!isBoundConnector(e)).map(e=>translate(e,dx,dy))],operation.allowOverlap);
      }else{requireIndependentGeometry(original);applyTransforms([element],operation.allowOverlap);}
    } else if (operation.type === "resize") {
      const original=getElement(operation.id,"Resize must reference an existing shape or unbound path.");
      requireIndependentGeometry(original);
      if(isShape(original)){
        if(operation.width<64||operation.height<64||operation.width>1000||operation.height>1000)throw new Error("Shape dimensions must be 64 to 1000.");
        const shape={...original,width:operation.width,height:operation.height};assertLabelFits(shape);applyTransforms([shape],operation.allowOverlap);
      }else if(original.type==="image"){
        if(operation.width<64||operation.height<64||operation.width>1000||operation.height>1000)throw new Error("Image dimensions must be 64 to 1000.");
        applyTransforms([{...original,width:operation.width,height:operation.height}]);
      }else if(isFrame(original)){
        if(operation.width<64||operation.height<64)throw new Error("Frame dimensions must be at least 64.");
        applyTransforms([{...original,width:operation.width,height:operation.height}]);
      }else if(isPath(original)&&!isBoundConnector(original)) applyTransforms([resizePath(original,operation.width,operation.height)]);
      else throw new Error("Resize a shape or unbound path; use resize_text for text and move/resize bound connector endpoints.");
    } else if(operation.type==="resize_text"){
      const original=getElement(operation.id);
      if(original.type!=="text")throw new Error("Text resize requires standalone text.");
      requireIndependentGeometry(original);
      applyTransforms([original.fixedWidth===undefined?{...original,fontSize:operation.fontSize}:withFixedTextLayout(original,layoutRequests,layouts)]);
    } else if(operation.type==="resize_text_width"){
      const original=getElement(operation.id);
      if(original.type!=="text")throw new Error("Text width resize requires standalone text.");
      requireIndependentGeometry(original);
      applyTransforms([withFixedTextLayout(original,layoutRequests,layouts)]);
    } else if(operation.type==="rotate"){
      const original=getElement(operation.id);
      if(isBoundConnector(original))throw new Error("Rotate bound shapes instead of their connector.");
      if(isFrame(original))throw new Error("Frame rotation is not supported.");
      requireIndependentGeometry(original);
      applyTransforms([rotateGeometry(original,operation.degrees)],operation.allowOverlap);
    } else if(operation.type==="move_selection"){
      const selected=selection(operation.ids,{includeFrameChildren:true});
      applyTransforms(selected.map(e=>translate(e,operation.dx,operation.dy)),operation.allowOverlap);
    } else if(operation.type==="rotate_selection"||operation.type==="scale_selection"||operation.type==="flip"){
      const selected=selection(operation.ids,{includeFrameChildren:operation.type==="flip"}),bounds=groupBounds(selected,metrics);
      const transformed=selected.map(e=>{
        if(operation.type==="rotate_selection")return rotateGroupGeometry(e,operation.degrees,bounds,metrics);
        if(operation.type==="flip")return flipGeometry(e,operation.axis,bounds,metrics);
        if(e.type==="text"&&e.fixedWidth!==undefined){const target=withFixedTextLayout(e,layoutRequests,layouts);return scaleGroupGeometry(e,operation.factor,bounds,metrics,target,layouts.get(e.id));}
        return scaleGroupGeometry(e,operation.factor,bounds,metrics);
      });
      if(operation.type==="scale_selection")for(const e of transformed.filter(isShape))assertLabelFits(e);
      applyTransforms(transformed,operation.allowOverlap);
    } else if(operation.type==="align"){
      layoutSelection(operation);
    } else if(operation.type==="distribute"){
      layoutSelection(operation);
    } else if(operation.type==="delete"){
      deleteElements(operation);
    } else if(operation.type==="duplicate"){
      duplicateElements(operation);
    } else if(operation.type==="duplicate_structure"){
      duplicateStructure(operation);
    } else if(operation.type==="apply_style_from"){
      const source=getElement(operation.sourceId);
      if(operation.ids.includes(source.id))throw new Error("Style source must not be a target.");
      const candidates=operation.ids.map(id=>copyAppearance(source,getElement(id)));
      const changedBound=[];
      for(let candidate of candidates){
        if(candidate.type==="text"){
          const original=getElement(candidate.id),fontChanged=changesTextFont(original,candidate);
          if(fontChanged)requireIndependentGeometry(original);
          const observed=metrics?.get(original.id);
          if(!observed||!Number.isFinite(observed.width)||!Number.isFinite(observed.height)||observed.width<=0||observed.height<=0)
            throw new Error("Standalone text style copy requires actual current native measurement.");
          if(original.fixedWidth!==undefined&&fontChanged)candidate=withFixedTextLayout(candidate,layoutRequests,layouts);
          else if(original.fixedWidth===undefined){
            const bound=textElementMetricsBound(candidate),m=observed.prospective;
            if(!m||!Number.isFinite(m.width)||!Number.isFinite(m.height)||m.width<=0||m.height<=0||m.width>bound.width||m.height>bound.height)
              throw new Error("Standalone text style copy requires actual prospective native measurement.");
          }
          assertElementBounds(candidate);
          if(textHasBinding(original.id)&&styleBindingGeometryChanged(original,candidate)){
            changedBound.push(candidate);continue;
          }
        }
        replace(candidate);
      }
      if(changedBound.length)applyTransforms(changedBound);
    } else if (operation.type === "set_style") {
      const element=getElement(operation.id);
      if(isFrame(element))throw new Error("Frame appearance is native; rename, move or resize the frame instead.");
      replace(applyStyle(element,operation.style));
    } else if(operation.type==="bind_text"){
      const {box,source,label}=bindingLabel(next,operation),candidate={...box,label};
      if(candidate.type==="arrow")assertArrowLabelFits(candidate);else assertLabelFits(candidate);
      deleteElements({ids:[source.id]});replace(candidate);
    } else if(operation.type==="unbind_label"){
      const request=labelReleases[0],container=getElement(operation.id),observed=metrics?.get(request.id);
      if(!observed||observed.labelId!==request.labelId||observed.containerId!==container.id||
         ![observed.x,observed.y,observed.width,observed.height].every(Number.isFinite)||observed.width<=0||observed.height<=0)
        throw new Error("Current native label placement and prospective standalone text dimensions are required.");
      const candidate={...request.descriptor,x:observed.x,y:observed.y};
      const bounds=textElementMetricsBound(candidate);
      if(observed.width>bounds.width||observed.height>bounds.height)throw new Error("Unbound native text dimensions exceed bounded text.");
      assertElementBounds(candidate);
      // A bound native label paints immediately after its container. Release
      // it into that same paint slot rather than raising it above unrelated
      // foreground elements. Frame membership remains explicit.
      const {label,...without}=container;replace(without);insert(candidate,next.findIndex(e=>e.id===container.id)+1);
      if(container.frameId){
        const frame=getElement(container.frameId),children=[...frame.children],anchor=children.indexOf(container.id);
        children.splice(anchor<0?children.length:anchor+1,0,candidate.id);replace({...frame,children});
      }
    } else if (operation.type === "set_label") {
      const shape={...getElement(operation.id)};
      if(!isShape(shape)&&shape.type!=="arrow")throw new Error("Labels require a shape or arrow.");
      if(operation.label===null){
        if(operation.labelStyle) throw new Error("Label style requires a label.");
        delete shape.label;
      }else{
        const style={...(shape.type==="arrow"?{wrap:true,textAlign:"center",verticalAlign:"middle"}:{}),...shape.label,...operation.labelStyle};
        shape.label=labelFor(shape.id,operation.label,style);
        // Normalize text and internal reserved ID after preserving typography.
        shape.label.text=operation.label; shape.label.id=style.id??"__label_"+shape.id;
        if(shape.type==="arrow")assertArrowLabelFits(shape);else assertLabelFits(shape);
      }
      replace(shape);
    } else if (operation.type === "set_text") {
      const original=getElement(operation.id);
      if(original.type!=="text") throw new Error("Standalone text edit requires a text element.");
      // The font-size field must not provide a second route around grouped
      // geometry restrictions. Equal/omitted size is an ordinary text edit.
      if(operation.typography?.fontSize!==undefined&&operation.typography.fontSize!==(original.fontSize??20))requireIndependentGeometry(original);
      let text={...original,...operation.typography,text:operation.text};
      if(original.fixedWidth!==undefined)text=withFixedTextLayout(text,layoutRequests,layouts);
      if(textHasBinding(original.id)&&textGeometryChanged(original,text))applyTransforms([text]);
      else{assertElementBounds(text);replace(text);}
    } else if (operation.type === "set_arrowheads") {
      replace(applyHeads(getElement(operation.id),operation.heads));
    } else {
      throw new Error("Unsupported drawing operation.");
    }
    next=reconcileStructure(pruneShapeGaps(next),previous);
    assertLabelNamespace(next);
  }
  return normalizeWhiteboardElements(next);
}


// Import combines already-validated typed semantic scenes. Preserve their
// order, IDs and structure; recheck the cross-scene geometry and global cap.
export function validateCombinedDrawing(elements){
 if(elements.length>MAX_ELEMENTS||new Set(elements.map(e=>e.id)).size!==elements.length)throw new Error("Combined drawing exceeds limits or contains duplicate IDs.");
 assertLabelNamespace(elements);
 for(const e of elements){assertElementBounds(e);if(isShape(e))assertBounds(e,elements);}
 return reconcileStructure(elements,elements);
}
