// Explicit rendered export controls. Selection is an observation of the
// currently verified native view, not edit authority or a second scene.
export const MAX_RENDERED_SIDE=4096;
export const MAX_RENDERED_PIXELS=MAX_RENDERED_SIDE*MAX_RENDERED_SIDE;
export const DEFAULT_RENDERED_OPTIONS={scope:"whole",scale:1,padding:10,background:true,frame:{}};

/** @param {{scope?:string,scale?:number,padding?:number,background?:boolean,frame?:Record<string,boolean>}} options */
export function normalizeRenderedExportOptions(options={}){
 const {scope="whole",scale=1,padding=10,background=true,frame={}}=options;
 if(!["whole","selected","frame"].includes(scope)||![1,2,3].includes(scale)||!Number.isSafeInteger(padding)||padding<0||padding>MAX_RENDERED_SIDE/2||typeof background!=="boolean"||
    !frame||typeof frame!=="object"||Array.isArray(frame)||Object.entries(frame).some(([k,v])=>!["enabled","outline","name","clip"].includes(k)||typeof v!=="boolean"))throw new Error("Invalid rendered export options.");
 // Native exportingFrame owns zero padding and suppresses its title/outline.
 return {scope,scale,padding:scope==="frame"?0:padding,background,frame:scope==="frame"?{enabled:true,name:false,outline:false,clip:true}:{...frame}};
}

/** Selection follows native bound-label/frame-child inclusion. Explicit
 * owner-only frame content excludes unrelated overlapping objects; keep the
 * original order and connector endpoints, never mutate the document. */
export function selectRenderedContent(native,selectedIds,scope){
 if(scope==="whole")return {elements:native,frameId:null,selection:[]};
 if(!["selected","frame"].includes(scope)||!Array.isArray(selectedIds)||!selectedIds.length||new Set(selectedIds).size!==selectedIds.length)throw new Error("Select explicit drawing objects for this export scope.");
 const byId=new Map(native.map(e=>[e.id,e]));
 if(selectedIds.some(id=>!byId.has(id)||byId.get(id).containerId))throw new Error("Select canonical drawing objects, not generated bound labels.");
 const selection=[...selectedIds].sort(),wanted=new Set(selection);
 let frameId=null;
 if(scope==="frame"){
  if(selection.length!==1||byId.get(selection[0]).type!=="frame")throw new Error("Select exactly one frame to export its owned contents.");
  frameId=selection[0];
 }
 const selectedFrames=new Set(selection.filter(id=>byId.get(id).type==="frame"));
 for(const e of native)if(e.frameId&&selectedFrames.has(e.frameId))wanted.add(e.id);
 for(const e of native)if(e.containerId&&wanted.has(e.containerId))wanted.add(e.id);
 const elements=native.filter(e=>wanted.has(e.id));
 if(frameId&&!elements.some(e=>e.id!==frameId&&!e.containerId))throw new Error("Selected frame has no owned drawing content.");
 for(const e of elements)if(e.type==="arrow"&&(e.startBinding||e.endBinding)&&!(wanted.has(e.startBinding?.elementId)&&wanted.has(e.endBinding?.elementId)))throw new Error("Select both endpoints with any selected bound connector.");
 return {elements,frameId,selection};
}
