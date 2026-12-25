import {id,isShape,isBoundConnector,labelText} from "./drawing-primitives.js";
import {groupIds,assertEditable} from "./drawing-structure.js";
export const occupiedDrawingIds=elements=>new Set(elements.flatMap(e=>[e.id,...groupIds(e),...(e.label?[e.label.id]:[])]));
export function assertLabelNamespace(elements){
 const primary=new Set(elements.map(e=>e.id)),groups=new Set(elements.flatMap(groupIds)),labels=new Set();
 if([...primary].some(i=>groups.has(i)))throw new Error("Drawing and group IDs must be distinct.");
 for(const e of elements.filter(e=>e.label)){
  const name=e.label.id;
  if(name!=="__label_"+e.id&&!id.safeParse(name).success||labels.has(name)||primary.has(name)||groups.has(name))throw new Error("Bound label ID must be reserved and distinct.");
  labels.add(name);
 }
}
function eligibleContainer(e){return isShape(e)||e?.type==="arrow";}
export function bindingLabel(elements,operation){
 const box=elements.find(e=>e.id===operation.id),source=elements.find(e=>e.id===operation.textId);
 if(!eligibleContainer(box)||box.label||source?.type!=="text")throw new Error("Bind an existing standalone text to an empty shape or arrow.");
 assertEditable(elements,source);assertEditable(elements,box);
 if(groupIds(source).length||groupIds(box).length)throw new Error("Ungroup before binding existing text.");
 if((source.frameId??null)!==(box.frameId??null))throw new Error("Text and container must share the same frame scope.");
 if(elements.some(e=>isBoundConnector(e)&&(e.start.id===source.id||e.end.id===source.id)))throw new Error("Existing text endpoint bindings must be explicitly removed before binding text.");
 const parsed=labelText.safeParse(source.text);
 if(!parsed.success)throw new Error("Existing text exceeds native bound label limits.");
 return {box,source,label:{id:source.id,text:parsed.data,fontSize:source.fontSize??20,fontFamily:source.fontFamily??5,
  textAlign:"center",verticalAlign:"middle",wrap:true,strokeColor:source.strokeColor??"#1e1e1e",opacity:source.opacity??100}};
}
export function labelReleaseRequests(elements,operations){
 const releases=operations.filter(o=>o.type==="unbind_label");if(!releases.length)return [];
 if(operations.length!==1)throw new Error("Native unbind measurement requires one operation at the current revision.");
 const op=releases[0],container=elements.find(e=>e.id===op.id);
 if(!eligibleContainer(container)||!container.label)throw new Error("Unbind requires an existing shape or arrow label.");
 assertEditable(elements,container);
 if(groupIds(container).length)throw new Error("Ungroup before unbinding existing text.");
 const source=container.label,original=id.safeParse(source.id).success;
 if(original&&op.newId!==undefined&&op.newId!==source.id)throw new Error("Unbind restores the original standalone text ID.");
 const newId=original?source.id:op.newId;
 if(!id.safeParse(newId).success||!original&&occupiedDrawingIds(elements).has(newId))throw new Error("Generated label unbind requires a new unused standalone text ID.");
 const fontSize=source.fontSize??18;
 if(!Number.isFinite(fontSize)||fontSize<12||fontSize>64)throw new Error("Native label font size is outside bounded text limits.");
 return [{id:newId,containerId:container.id,labelId:source.id,descriptor:{type:"text",id:newId,text:source.text,fontSize,
  fontFamily:source.fontFamily??5,textAlign:source.textAlign??"center",strokeColor:source.strokeColor??container.strokeColor??"#1e1e1e",
  opacity:source.opacity??100,angle:container.angle??0}}];
}
