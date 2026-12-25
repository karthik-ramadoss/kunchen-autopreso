import {matchingWrappedContent} from "./wrapped-text-content.js";
import {arrowLabelCenter,arrowLabelMaxWidth,isCurvedEvenArrow,validCurveSeed} from "./native-arrow-label.js";
/** Compare the authoritative bounded semantic scene to actual native elements
 * after Excalidraw conversion and updateScene. No scene mutations or pixels. */
const shapeTypes = new Set(["rectangle","ellipse","diamond"]);
const styleKeys = ["strokeColor","backgroundColor","fillStyle","strokeStyle","strokeWidth","roughness","opacity"];
const textKeys = ["fontSize","fontFamily","textAlign","strokeColor","opacity"];
const near = (a,b,tolerance=0.01)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tolerance;
const matchesAngle=(expected,actual)=>{const e=expected.angle??0,a=actual.angle??0;return Number.isFinite(e)&&Number.isFinite(a)&&Math.abs(Math.atan2(Math.sin(a-e),Math.cos(a-e)))<0.001;};
const has = (object,key)=>Object.prototype.hasOwnProperty.call(object,key);
const matchesProperties=(expected,actual,keys)=>keys.every(k=>!has(expected,k)||expected[k]===actual[k]);
const matchesRoundness=(expected,actual)=>expected===null?actual===null:
  actual?.type===expected?.type&&Object.keys(actual??{}).length===Object.keys(expected??{}).length&&
  (!has(expected,"value")||has(actual,"value")&&actual.value===expected.value);
const matchesStyle=(expected,actual)=>matchesProperties(expected,actual,styleKeys)&&
  (!has(expected,"roundness")||matchesRoundness(expected.roundness,actual.roundness));
const isFixedPoint=value=>Array.isArray(value)&&value.length===2&&value.every(Number.isFinite);
const isOrthogonal=points=>Array.isArray(points)&&points.length>=2&&points.every((p,i)=>isFixedPoint(p)&&
  (i===0||near(p[0],points[i-1][0])||near(p[1],points[i-1][1])));
const isBent=points=>points.some((p,i)=>i>0&&!near(p[0],points[i-1][0]))&&points.some((p,i)=>i>0&&!near(p[1],points[i-1][1]));
const isBound=e=>e.type==="arrow"&&(e.start?.id||e.startBinding?.elementId)&&(e.end?.id||e.endBinding?.elementId);
const pathGeometry=(expected,actual,tolerance)=>actual.points?.length===expected.points?.length&&expected.points.every((p,i)=>
  near(expected.x+p[0],actual.x+actual.points[i][0],tolerance)&&near(expected.y+p[1],actual.y+actual.points[i][1],tolerance));
const arrowheads=(expected,actual)=>matchesProperties(expected,actual,["startArrowhead","endArrowhead"]);
// A fixed segment is native local geometry; validate its actual world-space
// position against the semantic absolute lane and actual visible path.
function actualFixedRoute(e){
 const segments=e.fixedSegments??[];
 if(!Array.isArray(segments)||!(segments.length>=1&&segments.length<=29&&segments.length%2===1)||e.points?.length!==segments.length+3)return null;
 const route=[];for(let i=0;i<segments.length;i++){
   const s=segments[i];if(!s||typeof s!=="object"||s.index!==i+2||!isFixedPoint(s.start)||!isFixedPoint(s.end))return null;
   if(near(s.start[0],s.end[0])&&!near(s.start[1],s.end[1]))route.push({axis:"vertical",coordinate:e.x+s.start[0]});
   else if(near(s.start[1],s.end[1])&&!near(s.start[0],s.end[0]))route.push({axis:"horizontal",coordinate:e.y+s.start[1]});
   else return null;
 }return route;
}
function actualLane(e){const route=actualFixedRoute(e);return route?.length===1?route[0]:null;}
function matchesLane(expected,actual){
 const lanes=expected.manualRoute??(expected.manualLane?[expected.manualLane]:null);
 if(!lanes)return Array.isArray(actual.fixedSegments??[])&&(actual.fixedSegments??[]).length===0;
 const route=actualFixedRoute(actual);
 if(!route||route.length!==lanes.length||!route.every((lane,i)=>lane.axis===lanes[i].axis&&near(lane.coordinate,lanes[i].coordinate))||
    actual.startIsSpecial||actual.endIsSpecial||actual.points?.length!==lanes.length+3||!pathGeometry(expected,actual,0.51))return false;
 return actual.fixedSegments.every((segment,k)=>[segment.start,segment.end].every((p,i)=>isFixedPoint(actual.points[k+i+1])&&
   near(p[0],actual.points[k+i+1][0])&&near(p[1],actual.points[k+i+1][1])&&
   near(actual.x+p[0],expected.x+expected.points[k+i+1][0])&&near(actual.y+p[1],expected.y+expected.points[k+i+1][1])));
}
const positiveBounds=e=>Number.isFinite(e.width)&&e.width>0&&Number.isFinite(e.height)&&e.height>0;
const summaryStyle = e=>Object.fromEntries([...styleKeys,"roundness",...textKeys].filter(k=>has(e,k)).map(k=>[k,e[k]]));
const groupIds=e=>e.groupIds??[];
const equalList=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const structure=e=>({groupIds:groupIds(e),frameId:e.frameId??null,locked:!!e.locked});
const matchesStructure=(expected,actual)=>equalList(groupIds(expected),groupIds(actual))&&(expected.frameId??null)===(actual.frameId??null)&&Boolean(expected.locked)===Boolean(actual.locked);

// Pinned Excalidraw 0.18.0 element/textElement.ts inscribed bounds and padding.
export function matchesBoundLabelLayout(shape,label,expected){
  if(!label||!positiveBounds(label))return false;
  const alignment=expected.verticalAlign??"middle",horizontal=expected.textAlign??"center";
  if(label.verticalAlign!==alignment||label.textAlign!==horizontal||label.autoResize===false)return false;
  const ratio=shape.type==="ellipse"?Math.SQRT1_2:shape.type==="diamond"?0.5:1;
  const width=Math.round(shape.width*ratio)-10,height=Math.round(shape.height*ratio)-10;
  const left=shape.x+5+shape.width*(1-ratio)/2,top=shape.y+5+shape.height*(1-ratio)/2;
  if(label.width>width+1||label.height>height+1)return false;
  const x=left+(horizontal==="left"?0:horizontal==="right"?width-label.width:(width-label.width)/2);
  const y=top+(alignment==="top"?0:alignment==="bottom"?height-label.height:(height-label.height)/2);
  return near(label.x,x,1)&&near(label.y,y,1);
}
export function matchesWrappedLabelText(expected,label){
  return label.originalText===expected&&matchingWrappedContent(expected,label.text);
}

export function matchesCurveSourceBounds(arrow,label,expected){
  return !!label&&isCurvedEvenArrow(arrow)&&validCurveSeed(arrow.seed)&&positiveBounds(label)&&
    label.autoResize!==false&&label.textAlign==="center"&&label.verticalAlign==="middle"&&matchesAngle(arrow,label)&&
    label.width<=arrowLabelMaxWidth(arrow,label.fontSize??18)+1&&
    (expected.wrap?matchesWrappedLabelText(expected.text,label):expected.text===label.text)&&
    Number.isFinite(label.x)&&Number.isFinite(label.y)&&label.x>=-10000&&label.y>=-10000&&
    label.x+label.width<=10000&&label.y+label.height<=10000;
}
export function matchesArrowLabelLayout(arrow,label,expected,projected){
  if(isCurvedEvenArrow(arrow)){
    // Independent scalar snapshot from fresh native conversion, never
    // current scene geometry reused as its own oracle.
    return matchesCurveSourceBounds(arrow,label,expected)&&!!projected&&
      projected.id===label.id&&projected.seed===arrow.seed&&
      ["x","y","width","height"].every(k=>near(label[k],projected[k],.01));
  }
  const center=arrowLabelCenter(arrow);
  if(!center||!label||!positiveBounds(label)||label.autoResize===false||
     label.textAlign!=="center"||label.verticalAlign!=="middle"||!matchesAngle(arrow,label)||
     label.width>arrowLabelMaxWidth(arrow,label.fontSize??18)+1)return false;
  if(!(expected.wrap?matchesWrappedLabelText(expected.text,label):expected.text===label.text))return false;
  return near(label.x+label.width/2,center[0],1)&&near(label.y+label.height/2,center[1],1)&&
    label.x>=-10000&&label.y>=-10000&&label.x+label.width<=10000&&label.y+label.height<=10000;
}

export function inspectNativeDrawing(elements,native,revision,assets={},nativeFiles={},curveLabels=new Map()) {
  const shapes=elements.filter(e=>shapeTypes.has(e.type)), nativeShapes=native.filter(e=>shapeTypes.has(e.type));
  const connectors=elements.filter(isBound), nativeConnectors=native.filter(isBound);
  const paths=elements.filter(e=>(e.type==="line"||e.type==="arrow")&&!isBound(e));
  const nativePaths=native.filter(e=>(e.type==="line"||e.type==="arrow")&&!isBound(e));
  const texts=elements.filter(e=>e.type==="text"), nativeTexts=native.filter(e=>e.type==="text"&&!e.containerId);
  const inks=elements.filter(e=>e.type==="freedraw"),nativeInks=native.filter(e=>e.type==="freedraw");
  const images=elements.filter(e=>e.type==="image"),nativeImages=native.filter(e=>e.type==="image");
  const frames=elements.filter(e=>e.type==="frame"),nativeFrames=native.filter(e=>e.type==="frame");
  const labels=native.filter(e=>e.type==="text"&&e.containerId);
  const labelOf=e=>labels.find(t=>t.containerId===e.id);
  const hasReciprocal=(targetId,arrowId)=>[...nativeShapes,...nativeImages,...nativeFrames,...nativeTexts].some(box=>box.id===targetId&&box.boundElements?.some(b=>b.type==="arrow"&&b.id===arrowId));
  const baseMatch=(expected,actual)=>expected.id===actual.id&&expected.type===actual.type&&matchesStyle(expected,actual)&&matchesAngle(expected,actual)&&matchesStructure(expected,actual);
  function matchesShape(expected,actual) {
    if(!baseMatch(expected,actual)||!near(expected.x,actual.x)||!near(expected.y,actual.y)||
       !near(expected.width,actual.width)||!near(expected.height,actual.height))return false;
    const label=labelOf(actual);
    if(!expected.label)return !label;
    return !!label&&(expected.label.wrap?matchesWrappedLabelText(expected.label.text,label):label.text===expected.label.text)&&
      (!(expected.label.wrap||expected.label.verticalAlign)||matchesBoundLabelLayout(actual,label,expected.label))&&(!expected.label.id||label.id===expected.label.id)&&
      matchesProperties(expected.label,label,textKeys)&&matchesAngle(expected,label)&&positiveBounds(label)&&matchesStructure(expected,label)&&
      label.x>=actual.x-1&&label.y>=actual.y-1&&label.x+label.width<=actual.x+actual.width+1&&label.y+label.height<=actual.y+actual.height+1&&
      actual.boundElements?.some(b=>b.type==="text"&&b.id===label.id);
  }
  function matchesArrowLabel(expected,actual){
    const label=labelOf(actual);
    if(!expected.label)return !label;
    return actual.type==="arrow"&&!!label&&label.id===expected.label.id&&
      matchesProperties(expected.label,label,textKeys)&&matchesStructure(expected,label)&&
      near(expected.width,actual.width,1)&&near(expected.height,actual.height,1)&&
      matchesArrowLabelLayout(actual,label,expected.label,curveLabels.get(expected.id))&&
      actual.boundElements?.some(b=>b.type==="text"&&b.id===label.id);
  }
  function matchesConnector(expected,actual) {
    if(!baseMatch(expected,actual)||!matchesArrowLabel(expected,actual)||!arrowheads(expected,actual)||actual.startBinding?.elementId!==expected.start?.id||
       actual.endBinding?.elementId!==expected.end?.id||!hasReciprocal(expected.start?.id,expected.id)||
       !hasReciprocal(expected.end?.id,expected.id)||Boolean(actual.elbowed)!==Boolean(expected.elbowed))return false;
    const nonShapeTarget=id=>[...images,...frames,...texts].some(e=>e.id===id);
    if([expected.start.id,expected.end.id].some(nonShapeTarget)&&
      [actual.startBinding,actual.endBinding].some(b=>!Number.isFinite(b.focus)||!Number.isFinite(b.gap)||(expected.elbowed?b.gap!==0:b.gap<=0)))
      return false;
    for(const id of [expected.start.id,expected.end.id].filter(id=>texts.some(t=>t.id===id))){
      const metric=expected.textEndpointDimensions?.[id],element=nativeTexts.find(t=>t.id===id);
      if(!metric||!element||!near(metric.width,element.width)||!near(metric.height,element.height))return false;
    }
    if(expected.elbowed&&[expected.start.id,expected.end.id].some(nonShapeTarget)){
      // A finite fixed point alone is not a verified binding. Compare its
      // unrotated native target ratio, transformed into world coordinates,
      // to the actual rendered terminal (including the native half-pixel inset).
      if(actual.startIsSpecial||actual.endIsSpecial||actual.points?.length!==expected.points.length||
        !expected.points.every((p,i)=>near(expected.x+p[0],actual.x+actual.points[i][0],(i===0||i===expected.points.length-1)?.51:.01)&&near(expected.y+p[1],actual.y+actual.points[i][1],(i===0||i===expected.points.length-1)?.51:.01)))return false;
      const fixedAt=(binding,point)=>{
        const target=[...nativeShapes,...nativeImages,...nativeFrames,...nativeTexts].find(e=>e.id===binding?.elementId);
        if(!target||!isFixedPoint(binding.fixedPoint)||binding.focus!==0||binding.gap!==0)return false;
        const [u,v]=binding.fixedPoint,dx=(u-.5)*target.width,dy=(v-.5)*target.height,a=target.angle??0;
        const x=target.x+target.width/2+dx*Math.cos(a)-dy*Math.sin(a),y=target.y+target.height/2+dx*Math.sin(a)+dy*Math.cos(a);
        return near(x,actual.x+point[0],.51)&&near(y,actual.y+point[1],.51);
      };
      if(!fixedAt(actual.startBinding,actual.points[0])||!fixedAt(actual.endBinding,actual.points.at(-1)))return false;
    }
    if(expected.elbowed)return isFixedPoint(actual.startBinding?.fixedPoint)&&isFixedPoint(actual.endBinding?.fixedPoint)&&
       isOrthogonal(actual.points)&&(!isBent(expected.points)||isBent(actual.points))&&matchesLane(expected,actual);
    return pathGeometry(expected,actual,1);
  }
  function matchesPath(expected,actual) {
    return baseMatch(expected,actual)&&matchesArrowLabel(expected,actual)&&!actual.startBinding&&!actual.endBinding&&
      (!expected.elbowed&&!actual.elbowed)&&arrowheads(expected,actual)&&pathGeometry(expected,actual,expected.type==="arrow"?0.51:0.01);
  }
  function matchesText(expected,actual) {
    return baseMatch(expected,actual)&&matchesTargetArrows(expected,actual)&&near(expected.x,actual.x)&&near(expected.y,actual.y)&&positiveBounds(actual)&&
      (expected.fixedWidth!==undefined?
        actual.autoResize===false&&near(expected.fixedWidth,actual.width)&&expected.text===actual.originalText&&expected.wrappedText===actual.text:
        actual.autoResize!==false&&expected.text===actual.text)&&matchesProperties(expected,actual,textKeys);
  }
  function matchesInk(expected,actual){
    return baseMatch(expected,actual)&&pathGeometry(expected,actual,0.01)&&near(expected.width,actual.width)&&near(expected.height,actual.height)&&
      expected.simulatePressure===actual.simulatePressure&&equalList(expected.pressures,actual.pressures??[]);
  }
  const expectedTargetArrows=id=>connectors.filter(e=>e.start?.id===id||e.end?.id===id).map(e=>e.id).sort();
  const matchesTargetArrows=(expected,actual)=>equalList(expectedTargetArrows(expected.id),
    (actual.boundElements??[]).filter(b=>b.type==="arrow").map(b=>b.id).sort());
  function matchesImage(expected,actual){
    const asset=assets[expected.fileId],file=nativeFiles[expected.fileId];
    return baseMatch(expected,actual)&&matchesTargetArrows(expected,actual)&&near(expected.x,actual.x)&&near(expected.y,actual.y)&&near(expected.width,actual.width)&&near(expected.height,actual.height)&&
      expected.fileId===actual.fileId&&actual.status==="saved"&&equalList(expected.scale,actual.scale??[])&&((!actual.crop&&!expected.crop)||!!actual.crop&&!!expected.crop&&["x","y","width","height","naturalWidth","naturalHeight"].every(k=>actual.crop[k]===expected.crop[k]))&&!!asset&&!!file&&
      file.mimeType===asset.mimeType&&file.dataURL===asset.dataURL;
  }
  function matchesFrame(expected,actual){
    return baseMatch(expected,actual)&&matchesTargetArrows(expected,actual)&&expected.name===actual.name&&near(expected.x,actual.x)&&near(expected.y,actual.y)&&near(expected.width,actual.width)&&near(expected.height,actual.height);
  }
  const nativeOrder=native.filter(e=>!e.containerId).map(e=>e.id);
  const ordered=equalList(elements.map(e=>e.id),nativeOrder);
  const indicesValid=native.every((e,i)=>typeof e.index==="string"&&(i===0||native[i-1].index<e.index));
  const labelOrder=labels.every(label=>native.indexOf(label)===native.findIndex(e=>e.id===label.containerId)+1);
  const matches=shapes.length===nativeShapes.length&&connectors.length===nativeConnectors.length&&paths.length===nativePaths.length&&texts.length===nativeTexts.length&&
    inks.length===nativeInks.length&&frames.length===nativeFrames.length&&images.length===nativeImages.length&&
    labels.length===elements.filter(s=>(shapeTypes.has(s.type)||s.type==="arrow")&&s.label).length&&native.length===nativeShapes.length+nativeConnectors.length+nativePaths.length+nativeTexts.length+labels.length+nativeInks.length+nativeFrames.length+nativeImages.length&&
    ordered&&indicesValid&&labelOrder&&
    shapes.every(e=>nativeShapes.some(n=>matchesShape(e,n)))&&connectors.every(e=>nativeConnectors.some(n=>matchesConnector(e,n)))&&
    paths.every(e=>nativePaths.some(n=>matchesPath(e,n)))&&texts.every(e=>nativeTexts.some(n=>matchesText(e,n)))&&
    inks.every(e=>nativeInks.some(n=>matchesInk(e,n)))&&frames.every(e=>nativeFrames.some(n=>matchesFrame(e,n)))&&images.every(e=>nativeImages.some(n=>matchesImage(e,n)));
  const arrowLabelSummary=e=>{const label=labelOf(e);return label?{label:label.text,labelId:label.id,labelStyle:summaryStyle(label),
    labelLayout:{x:label.x,y:label.y,width:label.width,height:label.height,verticalAlign:label.verticalAlign,originalText:label.originalText}}:{};};
  const summary={
    revision, matches,order:nativeOrder,indicesValid,labelOrder,
    structure:native.filter(e=>!e.containerId).map(e=>({id:e.id,...structure(e)})),
    labelStructure:labels.map(e=>({id:e.id,containerId:e.containerId,...structure(e)})),
    inks:nativeInks.map(e=>({id:e.id,x:e.x,y:e.y,width:e.width,height:e.height,points:e.points,pressures:e.pressures,simulatePressure:e.simulatePressure,style:summaryStyle(e)})),
    images:nativeImages.map(e=>({id:e.id,fileId:e.fileId,x:e.x,y:e.y,width:e.width,height:e.height,angle:e.angle,status:e.status,scale:e.scale,crop:e.crop??null,style:summaryStyle(e),boundArrows:(e.boundElements??[]).filter(b=>b.type==="arrow").map(b=>b.id),assetMatched:!!assets[e.fileId]&&nativeFiles[e.fileId]?.dataURL===assets[e.fileId].dataURL})),
    frames:nativeFrames.map(e=>({id:e.id,name:e.name,x:e.x,y:e.y,width:e.width,height:e.height,boundArrows:(e.boundElements??[]).filter(b=>b.type==="arrow").map(b=>b.id),children:native.filter(c=>c.frameId===e.id&&!c.containerId).map(c=>c.id)})),
    boxes:nativeShapes.map(e=>({id:e.id,type:e.type,x:e.x,y:e.y,width:e.width,height:e.height,angle:e.angle,label:labelOf(e)?.text??null,
      labelId:labelOf(e)?.id??null,labelLayout:labelOf(e)?{x:labelOf(e).x,y:labelOf(e).y,width:labelOf(e).width,height:labelOf(e).height,verticalAlign:labelOf(e).verticalAlign,originalText:labelOf(e).originalText}:null,labelAngle:labelOf(e)?.angle??null,labelStyle:labelOf(e)?summaryStyle(labelOf(e)):null,style:summaryStyle(e),boundArrows:(e.boundElements??[]).filter(b=>b.type==="arrow").map(b=>b.id)})),
    connectors:nativeConnectors.map(e=>({...arrowLabelSummary(e),id:e.id,from:e.startBinding?.elementId??null,to:e.endBinding?.elementId??null,x:e.x,y:e.y,points:e.points,
      elbowed:e.elbowed===true,fixedSegments:e.fixedSegments??[],fixedLane:actualLane(e),...(e.fixedSegments?.length>1?{fixedRoute:actualFixedRoute(e)}:{}),startFixedPoint:e.startBinding?.fixedPoint??null,endFixedPoint:e.endBinding?.fixedPoint??null,
      startArrowhead:e.startArrowhead,endArrowhead:e.endArrowhead,style:summaryStyle(e)})),
    paths:nativePaths.map(e=>({...arrowLabelSummary(e),id:e.id,type:e.type,x:e.x,y:e.y,points:e.points,width:e.width,height:e.height,angle:e.angle,startArrowhead:e.startArrowhead,endArrowhead:e.endArrowhead,style:summaryStyle(e)})),
    texts:nativeTexts.map(e=>({id:e.id,x:e.x,y:e.y,width:e.width,height:e.height,angle:e.angle,text:e.text,boundArrows:(e.boundElements??[]).filter(b=>b.type==="arrow").map(b=>b.id),style:summaryStyle(e)})),
  };
  return {matches,summary};
}
