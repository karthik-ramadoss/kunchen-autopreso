import {isCurvedEvenArrow,curveSeedFor,validCurveSeed} from "./native-arrow-label.js";
// Drawing-mode-only projection of validated semantic operations. Native
// freedraw is passed through by the pinned converter rather than constructed,
// so supply its required renderer-owned defaults explicitly.
function inkSeed(id){let hash=17;for(const c of id)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;return hash||1;}
function inkSkeleton(e){
  return {type:"freedraw",id:e.id,x:e.x,y:e.y,width:e.width,height:e.height,
    points:e.points,pressures:e.pressures,simulatePressure:e.simulatePressure,lastCommittedPoint:null,
    strokeColor:e.strokeColor??"#1e1e1e",strokeWidth:e.strokeWidth??2,opacity:e.opacity??100,roughness:e.roughness??1,
    backgroundColor:"transparent",fillStyle:"solid",strokeStyle:"solid",angle:0,roundness:null,
    groupIds:e.groupIds??[],frameId:e.frameId??null,locked:e.locked??false,index:null,
    seed:inkSeed(e.id),version:1,versionNonce:0,isDeleted:false,boundElements:null,updated:0,link:null};
}
function nativeLabelSkeleton(e){
  if(!e.label)return e;
  const {wrap,curveSeed,...label}=e.label;
  return {...e,label,...(isCurvedEvenArrow(e)?{seed:validCurveSeed(curveSeed)?curveSeed:curveSeedFor(e.id)}:{})};
}
export function projectNativeDrawing(elements,convert,restore){
  const semanticById=new Map(elements.map(e=>[e.id,e]));
  const isRectangularTarget=e=>e?.type==="image"||e?.type==="frame"||e?.type==="text";
  const needsTargetAdapter=e=>e.type==="arrow"&&e.start?.id&&e.end?.id&&
    (isRectangularTarget(semanticById.get(e.start.id))||isRectangularTarget(semanticById.get(e.end.id)));
  const adapted=elements.filter(needsTargetAdapter);
  const skeletons=elements.map(e=>{
    if(needsTargetAdapter(e)){
      // The pinned default skeleton binder cannot construct image/frame
      // endpoints. Render their real native elements separately, then use
      // the same native binder with equivalent rectangular geometry to
      // compute the bounded straight or elbow arrow's reciprocal point bindings.
      const {start,end,textEndpointDimensions,manualLane,manualRoute,...unbound}=structuredClone(e);
      return nativeLabelSkeleton(unbound);
    }
    if(e.type==="freedraw")return inkSkeleton(e);
    if(e.type==="image")return structuredClone(e);
    if(e.type==="text"&&e.fixedWidth!==undefined){
      const {fixedWidth,wrappedText,...semantic}=e;
      return {...semantic,text:wrappedText,autoResize:false};
    }
    if(e.type==="arrow"&&(e.manualLane||e.manualRoute)){
      // Native newArrowElement retains supplied fixedSegments by reference.
      // Keep native points/segment/binding ownership separate from the
      // canonical packet so the later actual geometry receipt is independent.
      const {manualLane,manualRoute,...nativeSkeleton}=structuredClone(e);
      return nativeLabelSkeleton(nativeSkeleton);
    }
    if(["rectangle","ellipse","diamond","arrow"].includes(e.type)){
      const {overlapWith,...nativeSkeleton}=e;
      return nativeLabelSkeleton(nativeSkeleton);
    }
    return e;
  });
  const native=convert(skeletons,{regenerateIds:false});
  const byId=new Map(native.map(e=>[e.id,e]));
  // Restore admitted fixed-width layout before computing native rectangular
  // point bindings. A narrow wrapped string alone is not the actual fixed
  // width bounding rectangle. This uses the same public restoration path
  // for candidate text, standalone rendering and actual bound endpoints.
  for(const semantic of elements){
    const e=byId.get(semantic.id);
    if(semantic.type==="text"&&semantic.fixedWidth!==undefined&&typeof restore==="function"&&e.width<=semantic.fixedWidth+.51){
      try{
        const [fixed]=restore([{...e,width:semantic.fixedWidth,text:semantic.wrappedText,originalText:semantic.text,autoResize:false}],null,{refreshDimensions:true});
        if(fixed?.type==="text")byId.set(semantic.id,fixed);
      }catch{} // Unqualified result remains visible to the negative receipt.
    }
  }
  for(const edge of adapted){
    const proxy=id=>{
      const e=semanticById.get(id);
      // Native typeChecks classifies image/frame as rectangular for point
      // binding geometry. The proxy is not rendered and never enters state.
      const dimensions=e.type==="text"?edge.textEndpointDimensions?.[id]:e;
      if(e.type==="text"){
        const rendered=byId.get(id);
        if(!dimensions||!rendered||Math.abs(rendered.width-dimensions.width)>.01||Math.abs(rendered.height-dimensions.height)>.01)
          throw new Error("Native text endpoint dimensions no longer agree with the accepted connector geometry.");
        if(e.fixedWidth!==undefined&&(rendered.autoResize!==false||rendered.text!==e.wrappedText||rendered.originalText!==e.text))
          throw new Error("Native fixed-width endpoint layout no longer agrees with the accepted text.");
      }
      return {type:isRectangularTarget(e)?"rectangle":e.type,id:e.id,x:e.x,y:e.y,
        width:dimensions.width,height:dimensions.height,angle:e.angle??0,...(e.roundness!==undefined?{roundness:e.roundness}:{})};
    };
    const {textEndpointDimensions,manualLane,manualRoute,...oracleEdge}=structuredClone(edge);
    const oracle=convert([proxy(edge.start.id),proxy(edge.end.id),nativeLabelSkeleton(oracleEdge)],{regenerateIds:false});
    const resolved=oracle.find(e=>e.id===edge.id),actual=byId.get(edge.id);
    if(!actual||!resolved||resolved.startBinding?.elementId!==edge.start.id||resolved.endBinding?.elementId!==edge.end.id)
      throw new Error("Native rectangular target binding was not produced.");
    if(edge.elbowed){
      // The isolated public native converter is authoritative only for this
      // bounded route. Verify the declared world path and fixed segment
      // geometry before transferring its actual native rendering fields.
      const near=(a,b,t=.51)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=t;
      const sameRoute=resolved.elbowed===true&&resolved.points?.length===edge.points.length&&edge.points.every((p,i)=>
        near(edge.x+p[0],resolved.x+resolved.points[i][0],(i===0||i===edge.points.length-1)? .51 : .01)&&
        near(edge.y+p[1],resolved.y+resolved.points[i][1],(i===0||i===edge.points.length-1)? .51 : .01));
      const sameSegments=(resolved.fixedSegments??[]).length===(edge.fixedSegments??[]).length&&(edge.fixedSegments??[]).every((s,i)=>{
        const r=resolved.fixedSegments[i];return r.index===s.index&&["start","end"].every(k=>near(edge.x+s[k][0],resolved.x+r[k][0],.01)&&near(edge.y+s[k][1],resolved.y+r[k][1],.01));
      });
      if(!sameRoute||!sameSegments||resolved.startIsSpecial||resolved.endIsSpecial)throw new Error("Native rectangular elbow route disagrees with canonical bounded geometry.");
      Object.assign(actual,{x:resolved.x,y:resolved.y,width:resolved.width,height:resolved.height,points:structuredClone(resolved.points),
        fixedSegments:structuredClone(resolved.fixedSegments??[]),elbowed:true,startIsSpecial:resolved.startIsSpecial,endIsSpecial:resolved.endIsSpecial});
      if(edge.label){const label=native.find(e=>e.id===edge.label.id&&e.containerId===edge.id),nativeLabel=oracle.find(e=>e.id===edge.label.id&&e.containerId===edge.id);
        if(!label||!nativeLabel)throw new Error("Native rectangular elbow label missing.");
        Object.assign(label,{x:nativeLabel.x,y:nativeLabel.y,width:nativeLabel.width,height:nativeLabel.height,angle:nativeLabel.angle,text:nativeLabel.text,originalText:nativeLabel.originalText});
      }
    }
    actual.startBinding=resolved.startBinding;actual.endBinding=resolved.endBinding;
    for(const target of [edge.start.id,edge.end.id]){
      const e=byId.get(target);
      if(!e)throw new Error("Native rectangular binding target missing.");
      e.boundElements=[...(e.boundElements??[]).filter(b=>b.id!==edge.id),{id:edge.id,type:"arrow"}];
    }
  }
  const labels=new Map(native.filter(e=>e.type==="text"&&e.containerId).map(e=>[e.containerId,e]));
  const ordered=[];
  // The native converter expands labels after the elements and may implicitly
  // attach arrows of one endpoint to a frame. Canonical membership and layer
  // order are explicit; project them, preserving native bindings and geometry.
  for(const semantic of elements){
    let e=byId.get(semantic.id);
    if(!e)continue;
    const structure={groupIds:semantic.groupIds??[],frameId:semantic.frameId??null,locked:semantic.locked??false};
    // The native text constructor interprets center/right x as an anchor.
    // Our typed semantic positions are always the top-left of the unrotated
    // text rectangle. Keep native measured dimensions and typography.
    ordered.push({...e,...structure,...(semantic.type==="frame"?{name:semantic.name,x:semantic.x,y:semantic.y,width:semantic.width,height:semantic.height}:semantic.type==="text"?{x:semantic.x,y:semantic.y}:{})});
    const label=labels.get(semantic.id);
    if(label)ordered.push({...label,...structure});
  }
  // Leave unexpected native elements visible to the verification gate, not
  // silently discard them. A valid projection must include exactly its inputs.
  const known=new Set(ordered.map(e=>e.id));
  ordered.push(...native.filter(e=>!known.has(e.id)));
  const indices=native.map(e=>e.index);
  // Pinned converter generates ordered fractional indices. Reassign the
  // generated tokens in array order after putting labels next to containers.
  if(indices.length===ordered.length&&indices.every((x,i)=>typeof x==="string"&&(i===0||indices[i-1]<x)))
    return ordered.map((e,i)=>({...e,index:indices[i]}));
  return ordered;
}
