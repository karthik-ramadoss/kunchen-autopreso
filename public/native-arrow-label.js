/** Pinned Excalidraw 0.18.0 LinearElementEditor::getBoundTextElementPosition
 * midpoint for sharp paths and two-point/odd-vertex paths. Even rounded
 * multi-segment paths use a native Bézier midpoint not represented here. */
export function arrowLabelCenter(arrow){
  const points=arrow.points;
  if(!Array.isArray(points)||points.length<2||!Number.isFinite(arrow.x)||!Number.isFinite(arrow.y)||(arrow.angle??0)!==0)return null;
  const i=Math.floor(points.length/2);
  let p;
  if(points.length%2)p=points[i];
  else{
    if(points.length>2&&arrow.roundness)return null;
    p=points[i-1]&&points[i]?[(points[i-1][0]+points[i][0])/2,(points[i-1][1]+points[i][1])/2]:null;
  }
  return Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)?[arrow.x+p[0],arrow.y+p[1]]:null;
}
export const arrowLabelMaxWidth=(arrow,fontSize)=>Math.max(.7*arrow.width,11*fontSize);

// Curved even-point placement is owned by the renderer's RoughJS/Bézier
// midpoint. Keep a deterministic renderer seed, never approximate midpoint.
export const isCurvedEvenArrow=e=>e?.type==="arrow"&&Array.isArray(e.points)&&e.points.length>2&&e.points.length%2===0&&!!e.roundness;
export const validCurveSeed=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
export function curveSeedFor(id){
  let hash=17;for(const c of id)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
  return hash%2147483647||1;
}
export function captureCurveLabelGeometry(semantic,native){
  const result=new Map();
  for(const e of semantic.filter(e=>isCurvedEvenArrow(e)&&e.label)){
    const arrow=native.find(n=>n.id===e.id),label=native.find(n=>n.type==="text"&&n.containerId===e.id);
    if(!arrow||!label||!validCurveSeed(arrow.seed))continue;
    result.set(e.id,{id:label.id,seed:arrow.seed,x:label.x,y:label.y,width:label.width,height:label.height});
  }
  return result;
}
