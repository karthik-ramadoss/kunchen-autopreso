// Canonical semantic geometry, never raw renderer-scene manipulation.
const TWO_PI=2*Math.PI;
const shapeTypes=new Set(["rectangle","ellipse","diamond"]);
const isShape=e=>shapeTypes.has(e.type);
const isPath=e=>e.type==="line"||e.type==="arrow"||e.type==="freedraw";
const snap=n=>Math.abs(n)<1e-9?0:Math.round(n*1e6)/1e6;
export const normalizeAngle=a=>{const value=a%TWO_PI;return value<0?value+TWO_PI:value;};
export function textMetricsBound(text,fontSize) {
  const lines=text.split(/\r?\n/);
  return {width:Math.max(...lines.map(line=>Array.from(line).length))*fontSize*1.15,height:lines.length*fontSize*1.5};
}
// Fixed text has an explicitly preserved native line layout; the width is
// intent, not a font estimate. Until a native reflow operation is qualified,
// keep the conservative height envelope based on those observed lines.
export function textElementMetricsBound(e,fontSize=e.fontSize??20){
  return e.fixedWidth===undefined?textMetricsBound(e.text,fontSize):{
    width:e.fixedWidth,height:e.wrappedText.split("\n").length*fontSize*1.5
  };
}
function boundsFromPoints(points) {
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return {left:Math.min(...xs),top:Math.min(...ys),right:Math.max(...xs),bottom:Math.max(...ys)};
}
export function globalPath(e) {return e.points.map(([x,y])=>[e.x+x,e.y+y]);}
function transformAround(p,c,rotation) {
  const dx=p[0]-c[0],dy=p[1]-c[1],cos=Math.cos(rotation),sin=Math.sin(rotation);
  return [snap(c[0]+dx*cos-dy*sin),snap(c[1]+dx*sin+dy*cos)];
}
export function elementBounds(e,measured) {
  if(isPath(e))return boundsFromPoints(globalPath(e));
  const {width,height}=e.type==="text"?(measured??textElementMetricsBound(e)):e;
  const cx=e.x+width/2,cy=e.y+height/2,a=width/2,b=height/2;
  const angle=e.angle??0, c=Math.cos(angle),s=Math.sin(angle);
  if(e.type==="text"&&!measured&&angle!==0){
    // Font metrics are renderer-owned. Bound actual dimensions by the
    // conservative estimate and take the envelope of all dimension extremes,
    // because the native rotation center depends on the measured text size.
    const corners=[];
    for(const w of [0,width])for(const h of [0,height]){
      const center=[e.x+w/2,e.y+h/2];
      for(const dx of [-w/2,w/2])for(const dy of [-h/2,h/2]){
        corners.push([center[0]+dx*c-dy*s,center[1]+dx*s+dy*c]);
      }
    }
    return boundsFromPoints(corners);
  }
  let rx,ry;
  if(e.type==="ellipse"){rx=Math.hypot(a*c,b*s);ry=Math.hypot(a*s,b*c);}
  else if(e.type==="diamond"){rx=Math.max(Math.abs(a*c),Math.abs(b*s));ry=Math.max(Math.abs(a*s),Math.abs(b*c));}
  else{rx=Math.abs(a*c)+Math.abs(b*s);ry=Math.abs(a*s)+Math.abs(b*c);}
  return {left:snap(cx-rx),right:snap(cx+rx),top:snap(cy-ry),bottom:snap(cy+ry)};
}
function measuredDimensions(e,metrics){
  if(e.type!=="text")return e;
  const m=metrics?.get(e.id),bound=textElementMetricsBound(e);
  if(!m||!Number.isFinite(m.width)||!Number.isFinite(m.height)||m.width<=0||m.height<=0||m.width>bound.width||m.height>bound.height)
    throw new Error("Standalone text layout requires current native measured dimensions.");
  return m;
}
function layoutBounds(e,metrics){return elementBounds(e,e.type==="text"?measuredDimensions(e,metrics):undefined);}
export function groupBounds(elements,metrics) {
  const all=elements.map(e=>layoutBounds(e,metrics));
  return {left:Math.min(...all.map(b=>b.left)),right:Math.max(...all.map(b=>b.right)),top:Math.min(...all.map(b=>b.top)),bottom:Math.max(...all.map(b=>b.bottom))};
}
export function rayFraction(box,dx,dy) {
  const angle=box.angle??0,c=Math.cos(angle),s=Math.sin(angle);
  const rx=Math.abs(dx*c+dy*s)/(box.width/2),ry=Math.abs(-dx*s+dy*c)/(box.height/2);
  if(box.type==="ellipse")return 1/Math.hypot(rx,ry);
  if(box.type==="diamond")return 1/(rx+ry);
  return Math.min(rx===0?Infinity:1/rx,ry===0?Infinity:1/ry);
}
export function translate(e,dx,dy) {return {...e,x:snap(e.x+dx),y:snap(e.y+dy)};}
function fromGlobalPath(e,points) {
  if(points.some((p,i)=>i>0&&p[0]===points[i-1][0]&&p[1]===points[i-1][1]))throw new Error("Geometry would collapse a path segment.");
  const [x,y]=points[0],relative=points.map(([px,py])=>[snap(px-x),snap(py-y)]),bounds=boundsFromPoints(relative);
  return {...e,x,y,points:relative,width:snap(bounds.right-bounds.left),height:snap(bounds.bottom-bounds.top),angle:0};
}
export function rotateGeometry(e,degrees) {
  const amount=degrees*Math.PI/180;
  if(!isPath(e)) return {...e,angle:normalizeAngle((e.angle??0)+amount)};
  const b=elementBounds(e),center=[(b.left+b.right)/2,(b.top+b.bottom)/2];
  return fromGlobalPath(e,globalPath(e).map(p=>transformAround(p,center,amount)));
}
function boundsCenter(b){return [(b.left+b.right)/2,(b.top+b.bottom)/2];}
export function rotateGroupGeometry(e,degrees,bounds,metrics){
  const amount=degrees*Math.PI/180,center=boundsCenter(bounds);
  if(isPath(e))return fromGlobalPath(e,globalPath(e).map(point=>transformAround(point,center,amount)));
  if(!isShape(e)&&e.type!=="text"&&e.type!=="image")throw new Error("Group rotation requires measured shape, image, text or path geometry.");
  const {width,height}=measuredDimensions(e,metrics);
  const current=[e.x+width/2,e.y+height/2],rotated=transformAround(current,center,amount);
  return {...translate(e,rotated[0]-current[0],rotated[1]-current[1]),angle:normalizeAngle((e.angle??0)+amount)};
}
// Keep the existing typed font-size contract: exact integer size, not
// an unannounced rounded approximation of the requested uniform scale.
export function scaledTextFontSize(e,factor){
  const size=snap((e.fontSize??20)*factor);
  if(!Number.isInteger(size)||size<12||size>64)throw new Error("Scaled standalone text font size must be an integer from 12 to 64.");
  return size;
}
export function scaleGroupGeometry(e,factor,bounds,metrics,fixedTarget,fixedObservation){
  // Uniform scaling keeps rotated shapes representable without affine shear.
  const [cx,cy]=boundsCenter(bounds);
  const scale=([x,y])=>[snap(cx+(x-cx)*factor),snap(cy+(y-cy)*factor)];
  if(isPath(e))return fromGlobalPath(e,globalPath(e).map(scale));
  if(e.type==="text"){
    const fontSize=scaledTextFontSize(e,factor),old=measuredDimensions(e,metrics);
    const target=fixedObservation??old.prospective,bound=fixedTarget?textElementMetricsBound(fixedTarget):textMetricsBound(e.text,fontSize);
    if(!target||!Number.isFinite(target.width)||!Number.isFinite(target.height)||target.width<=0||target.height<=0||target.width>bound.width||target.height>bound.height)
      throw new Error("Group scaling requires prospective native measured text dimensions.");
    // Font metrics are native; use the actual prospective rectangle about
    // the scaled current center, not an assumed width * factor.
    const [x,y]=scale([e.x+old.width/2,e.y+old.height/2]);
    return {...(fixedTarget??e),x:snap(x-target.width/2),y:snap(y-target.height/2),fontSize};
  }
  if(!isShape(e)&&e.type!=="image")throw new Error("Group scaling requires measured shape, image, text or path geometry.");
  const width=snap(e.width*factor),height=snap(e.height*factor);
  if(width<64||width>1000||height<64||height>1000)throw new Error("Scaled shape dimensions must be 64 to 1000.");
  const [x,y]=scale([e.x,e.y]);
  let label=e.label;
  if(label){
    const fontSize=snap((label.fontSize??18)*factor);
    if(fontSize<12||fontSize>64)throw new Error("Scaled label font size must be 12 to 64.");
    label={...label,fontSize};
  }
  return {...e,x,y,width,height,...(label?{label}:{})};
}
export function resizePath(e,width,height) {
  const b=elementBounds(e),ow=b.right-b.left,oh=b.bottom-b.top;
  if((ow===0)!==(width===0)||(oh===0)!==(height===0)||width===0&&height===0)throw new Error("Path resize cannot create or collapse a point-axis extent.");
  const sx=ow===0?1:width/ow,sy=oh===0?1:height/oh;
  return fromGlobalPath(e,globalPath(e).map(([x,y])=>[snap(b.left+(x-b.left)*sx),snap(b.top+(y-b.top)*sy)]));
}
export function flipGeometry(e,axis,group,metrics) {
  const mid=axis==="horizontal"?(group.left+group.right)/2:(group.top+group.bottom)/2;
  if(isPath(e))return fromGlobalPath(e,globalPath(e).map(([x,y])=>axis==="horizontal"?[snap(2*mid-x),y]:[x,snap(2*mid-y)]));
  // Frame outlines remain axis-aligned. Reflect the frame center while
  // retaining its width/height/name; the selected owned children are
  // reflected separately about the same shared pivot.
  if(e.type==="frame")return translate(e,axis==="horizontal"?2*(mid-e.x-e.width/2):0,axis==="vertical"?2*(mid-e.y-e.height/2):0);
  if(!isShape(e)&&e.type!=="text"&&e.type!=="image")throw new Error("Flip only supports shapes, images, measured text and unbound paths.");
  const {width,height}=measuredDimensions(e,metrics);
  const cx=e.x+width/2,cy=e.y+height/2;
  return {...translate(e,axis==="horizontal"?2*(mid-cx):0,axis==="vertical"?2*(mid-cy):0),
    // Reflection of a symmetric shape has the same geometry modulo PI.
    // Use the readable reflected angle rather than mirroring bound text.
    angle:normalizeAngle(-(e.angle??0)),...(e.type==="image"?{scale:[e.scale[0]*(axis==="horizontal"?-1:1),e.scale[1]*(axis==="vertical"?-1:1)]}:{})};
}
export function alignGeometry(elements,mode,metrics) {
  const group=groupBounds(elements,metrics);
  return elements.map(e=>{
    const b=layoutBounds(e,metrics);let dx=0,dy=0;
    if(mode==="left")dx=group.left-b.left;
    else if(mode==="right")dx=group.right-b.right;
    else if(mode==="center_x")dx=(group.left+group.right-b.left-b.right)/2;
    else if(mode==="top")dy=group.top-b.top;
    else if(mode==="bottom")dy=group.bottom-b.bottom;
    else dy=(group.top+group.bottom-b.top-b.bottom)/2;
    return translate(e,dx,dy);
  });
}
export function distributeGeometry(elements,axis,metrics,allowOverlap=false) {
  const horizontal=axis==="horizontal", start=horizontal?"left":"top",end=horizontal?"right":"bottom";
  const sorted=elements.map(e=>({e,b:layoutBounds(e,metrics)})).sort((a,b)=>a.b[start]-b.b[start]||(a.e.id<b.e.id?-1:a.e.id>b.e.id?1:0));
  const first=sorted[0].b[start],last=Math.max(...sorted.map(item=>item.b[end]));
  const total=sorted.reduce((n,item)=>n+item.b[end]-item.b[start],0);
  const gap=(last-first-total)/(sorted.length-1);
  if(gap<0){
    if(!allowOverlap)throw new Error("Selection has no free space for non-overlapping distribution.");
    // Native distribute.ts uses center spacing when the projection cannot
    // fit equal nonnegative gaps. Keep the extreme units fixed; existing
    // explicit shape-pair overlap validation still owns actual conflicts.
    const mid=item=>(item.b[start]+item.b[end])/2;
    const centered=[...sorted].sort((a,b)=>mid(a)-mid(b)||(a.e.id<b.e.id?-1:a.e.id>b.e.id?1:0));
    const startUnit=centered.find(item=>item.b[start]===first),endUnit=centered.find(item=>item.b[end]===last);
    const step=(mid(endUnit)-mid(startUnit))/(centered.length-1);
    let cursor=mid(startUnit);
    return centered.map(item=>{
      if(item===startUnit||item===endUnit)return item.e;
      cursor+=step;const delta=cursor-mid(item);
      return translate(item.e,horizontal?delta:0,horizontal?0:delta);
    });
  }
  let cursor=first;
  return sorted.map(item=>{
    const delta=cursor-item.b[start];
    cursor+=item.b[end]-item.b[start]+gap;
    return translate(item.e,horizontal?delta:0,horizontal?0:delta);
  });
}
