import {z} from "zod";
import {id,position,labelText,style,isBoundConnector,assertElementBounds} from "./drawing-primitives.js";
import {elementBounds} from "./drawing-geometry.js";

const distinctIds=(min)=>z.array(id).min(min).max(32).refine(v=>new Set(v).size===v.length,"IDs must be distinct");
const extent=z.number().int().min(64).max(10000);
const inkPoints=z.array(z.tuple([position,position])).min(2).max(128).refine(v=>v.every((p,i)=>i===0||p[0]!==v[i-1][0]||p[1]!==v[i-1][1]),"Freehand points must differ");
const inkStyle=style.pick({strokeColor:true,strokeWidth:true,opacity:true,roughness:true});
const inkPressure=z.array(z.number().min(0).max(1)).min(2).max(128);
export const addFreehandOperation=z.strictObject({type:z.literal("add_freehand"),id,points:inkPoints,pressures:inkPressure.optional(),style:inkStyle.optional()}).refine(v=>!v.pressures||v.pressures.length===v.points.length,"Pressure count must match points");
export const addFrameOperation=z.strictObject({type:z.literal("add_frame"),id,name:labelText,x:position,y:position,width:extent,height:extent,ids:distinctIds(0)});
export const structureOperations=[
  addFreehandOperation,
  z.strictObject({type:z.literal("group"),groupId:id,ids:distinctIds(2)}),
  z.strictObject({type:z.literal("ungroup"),groupId:id}),
  z.strictObject({type:z.literal("move_group"),allowOverlap:z.boolean().optional(),groupId:id,dx:position,dy:position}),
  z.strictObject({type:z.literal("rotate_group"),allowOverlap:z.boolean().optional(),groupId:id,degrees:z.number().min(-360).max(360)}),
  z.strictObject({type:z.literal("scale_group"),allowOverlap:z.boolean().optional(),groupId:id,factor:z.number().min(0.25).max(4)}),
  z.strictObject({type:z.literal("flip_group"),allowOverlap:z.boolean().optional(),groupId:id,axis:z.enum(["horizontal","vertical"])}),
  z.strictObject({type:z.literal("align_groups"),allowOverlap:z.boolean().optional(),groupIds:distinctIds(2),mode:z.enum(["left","center_x","right","top","center_y","bottom"])}),
  z.strictObject({type:z.literal("distribute_groups"),allowOverlap:z.boolean().optional(),groupIds:distinctIds(3),axis:z.enum(["horizontal","vertical"])}),
  addFrameOperation,
  z.strictObject({type:z.literal("set_frame_members"),id,ids:distinctIds(0)}),
  z.strictObject({type:z.literal("rename_frame"),id,name:labelText}),
  z.strictObject({type:z.literal("set_layer"),ids:distinctIds(1),position:z.enum(["front","back","forward","backward"])}),
  z.strictObject({type:z.literal("set_lock"),ids:distinctIds(1),locked:z.boolean()}),
];

export function createFreehand(operation) {
  const [x,y]=operation.points[0], points=operation.points.map(([px,py])=>[px-x,py-y]);
  const width=Math.max(...points.map(p=>p[0]))-Math.min(...points.map(p=>p[0]));
  const height=Math.max(...points.map(p=>p[1]))-Math.min(...points.map(p=>p[1]));
  const element={type:"freedraw",id:operation.id,x,y,width,height,points,
    pressures:operation.pressures??[],simulatePressure:!operation.pressures,...operation.style};
  assertElementBounds(element);return element;
}
export const groupIds=e=>e?.groupIds??[];
export const isFrame=e=>e?.type==="frame";
export function structureOf(e){return {...(e.groupIds?{groupIds:e.groupIds}:{}),...(e.frameId?{frameId:e.frameId}:{}),...(e.locked!==undefined?{locked:e.locked}:{})};}
export function groupMembers(elements,groupId){const result=elements.filter(e=>groupIds(e).includes(groupId));if(!result.length)throw new Error("Group does not exist.");return result;}
export function requireWholeGroups(elements,ids) {
  const selected=new Set(ids);
  const groups=new Set(elements.filter(e=>selected.has(e.id)).flatMap(groupIds));
  for(const g of groups)if(groupMembers(elements,g).some(e=>!selected.has(e.id)))throw new Error("Select the whole group or explicitly ungroup it.");
}
export function assertEditable(elements,e,{allowUnlock=false}={}) {
  if(e.locked&&!allowUnlock)throw new Error("Drawing element is locked; explicitly unlock it.");
  if(e.frameId&&elements.find(f=>f.id===e.frameId)?.locked)throw new Error("Parent frame is locked; explicitly unlock it.");
}
function frameMembership(elements) {
  const membership=new Map(), byId=new Map(elements.map(e=>[e.id,e]));
  for(const frame of elements.filter(isFrame)){
    assertElementBounds(frame);
    requireWholeGroups(elements,frame.children);
    for(const id of frame.children){
      const e=byId.get(id);
      if(!e||isFrame(e)||isBoundConnector(e))throw new Error("Frame children must be existing non-frame, non-bound-connector elements.");
      if(membership.has(id))throw new Error("Element already belongs to a frame; release it first.");
      const b=elementBounds(e);
      if(b.left<frame.x||b.top<frame.y||b.right>frame.x+frame.width||b.bottom>frame.y+frame.height)throw new Error("Frame must contain its explicit children.");
      membership.set(id,frame.id);
    }
  }
  for(const edge of elements.filter(isBoundConnector)){
    const f=membership.get(edge.start.id);
    if(f&&membership.get(edge.end.id)===f)membership.set(edge.id,f);
  }
  return membership;
}
export function reconcileStructure(elements, previous) {
  const members=frameMembership(elements);
  for(const e of elements){
    const frameId=members.get(e.id);
    if(e.frameId!==frameId){
      const prior=previous.find(p=>p.id===e.id);
      if(prior)assertEditable(previous,prior);
      if(frameId&&elements.find(f=>f.id===frameId)?.locked)throw new Error("Destination frame is locked.");
    }
  }
  // Ensure groups form a hierarchy (deep to shallow), with one frame scope.
  const groups=new Map();
  for(const e of elements)for(const [i,g] of groupIds(e).entries()){
    const suffix=JSON.stringify(groupIds(e).slice(i+1)), frame=members.get(e.id)??null;
    const prior=groups.get(g);
    if(prior&&(prior.suffix!==suffix||prior.frame!==frame))throw new Error("Groups must have one nested hierarchy and frame scope.");
    groups.set(g,{suffix,frame});
  }
  return elements.map(e=>{
    const f=members.get(e.id);
    if(e.frameId===f)return e;
    const copy={...e};if(f)copy.frameId=f;else delete copy.frameId;return copy;
  });
}
export function reorder(elements,ids,position) {
  const selected=new Set(ids), chosen=elements.filter(e=>selected.has(e.id)), others=elements.filter(e=>!selected.has(e.id));
  if(position==="front")return [...others,...chosen];
  if(position==="back")return [...chosen,...others];
  const next=[...elements];
  if(position==="forward"){
    for(let i=next.length-2;i>=0;i--)if(selected.has(next[i].id)&&!selected.has(next[i+1].id))[next[i],next[i+1]]=[next[i+1],next[i]];
  }else{
    for(let i=1;i<next.length;i++)if(selected.has(next[i].id)&&!selected.has(next[i-1].id))[next[i],next[i-1]]=[next[i-1],next[i]];
  }
  return next;
}
