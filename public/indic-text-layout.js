// Narrow host-local Hindi/Devanagari and Telugu fixed-width admission.
// Exact native rendering remains the source of line layout. No font loading,
// OS access, embedding, custom line breaking, or generic script promotion.
const devanagari=/[\u0900-\u097f]/u,telugu=/[\u0c00-\u0c7f]/u;
export const containsIndicText=text=>typeof text==="string"&&(devanagari.test(text)||telugu.test(text));
const scripts=[
 {name:"deva",range:devanagari,faces:[
  {name:"Noto Sans Devanagari",coverage:"900-97F"},
  {name:"Nirmala UI",coverage:"900-97F"},
 ]},
 {name:"telu",range:telugu,faces:[
  {name:"Noto Sans Telugu",coverage:"C00-C0C,C0E-C10,C12-C28,C2A-C39,C3D-C44,C46-C48,C4A-C4D,C55-C56,C58-C5A,C60-C63,C66-C6F,C77-C7E"},
  {name:"Nirmala UI",coverage:"C00-C0C,C0E-C10,C12-C28,C2A-C39,C3C-C44,C46-C48,C4A-C4D,C55-C56,C58-C5A,C5D,C60-C63,C66-C6F,C77-C7F"},
 ]},
];
const graphemes=text=>[...new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text)].map(x=>x.segment);
// An Indic grapheme is in exactly one admitted script block and has an
// actual leading letter/number/punctuation. Reject orphan dependent signs,
// mixed-script clusters, controls/ZWJ, unassigned and unsupported symbols.
function indicGraphemeScript(segment){
 const touched=scripts.filter(s=>s.range.test(segment));
 if(!touched.length)return undefined;
 if(touched.length!==1)return null;
 const script=touched[0],chars=[...segment];
 if(chars.some(c=>!script.range.test(c)||!/^[\p{L}\p{M}\p{N}\p{P}]$/u.test(c))||
    !/^[\p{L}\p{N}\p{P}]$/u.test(chars[0])||chars.length>1&&/^\p{P}$/u.test(chars[0]))return null;
 return script;
}
function indicRuns(text){
 if(!containsIndicText(text)||text.normalize("NFC")!==text)return null;
 const runs=[],clusters=new Map();
 let current=null;
 for(const segment of graphemes(text)){
  const script=indicGraphemeScript(segment);
  if(script===null)return null;
  if(!script){current=null;continue;}
  if(current&&current.script===script)current.text+=segment;
  else {current={script,text:segment};runs.push(current);}
  const set=clusters.get(script)??new Set();set.add(segment);clusters.set(script,set);
 }
 return {runs,clusters};
}
export const qualifiedIndicText=text=>!!indicRuns(text);
function covers(coverage,cp){
 return coverage.split(",").some(section=>{
  const [lo,hi=lo]=section.split("-").map(s=>parseInt(s,16));
  return cp>=lo&&cp<=hi;
 });
}
// Actual host identity proof and native fallback shaping proof. A CSS
// FontFaceSet.check alone is vacuously true for missing platform fonts.
// The numeric sentinel is in each audited regular face's cmap and must
// produce the same pixels across different fallback controls, while
// differing from the generic controls. The original native font stack
// then has to produce exactly the same shaped Indic runs and graphemes.
// Exact local cmap range metadata limits the admitted face, not OS-wide
// discovery or a generic claim about all installed fonts.
export function qualifiedLocalIndicFonts(text,fontSize,doc){
 const inputs=indicRuns(text);
 if(!inputs||!Number.isInteger(fontSize)||fontSize<12||fontSize>64)return false;
 const canvas=doc?.createElement?.("canvas"),ctx=canvas?.getContext?.("2d",{willReadFrequently:true});
 if(!ctx)return false;
 const native='Excalifont, Xiaolai, "Segoe UI Emoji"';
 function rendered(value,stack,size=fontSize){
  // Chrome's default fallback path rounds glyph advances differently from
  // an explicitly named local face, even for the same actual font. Use
  // identical geometric-precision mode on this offscreen identity probe;
  // the native converter still owns its original default layout metrics.
  ctx.font=size+"px "+stack;ctx.textRendering="geometricPrecision";
  if(ctx.textRendering!=="geometricPrecision")return null;
  const m=ctx.measureText(value);
  if(!Number.isFinite(m.width)||m.width<=0||m.width>4000||
     !Number.isFinite(m.actualBoundingBoxLeft)||!Number.isFinite(m.actualBoundingBoxRight)||
     m.actualBoundingBoxLeft>30||m.actualBoundingBoxRight>m.width+30)return null;
  canvas.width=Math.ceil(m.width)+64;canvas.height=256;
  ctx.font=size+"px "+stack;ctx.textRendering="geometricPrecision";ctx.textAlign="left";ctx.textBaseline="alphabetic";
  ctx.fillStyle="#000";ctx.fillText(value,32,128);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  if(!pixels.some((v,i)=>i%4===3&&v>0))return null;
  return {width:m.width,pixels};
 }
 const same=(a,b)=>!!a&&!!b&&Math.abs(a.width-b.width)<.001&&a.pixels.length===b.pixels.length&&a.pixels.every((v,i)=>v===b.pixels[i]);
 const sentinel="0123456789?.,-",a=rendered(sentinel,"serif",20),b=rendered(sentinel,"monospace",20);
 if(!a||!b)return false;
 try{
  for(const [script,clusters] of inputs.clusters){
   const runs=inputs.runs.filter(r=>r.script===script).map(r=>r.text);
   const values=[...new Set([...clusters,...runs])];
   const found=script.faces.some(face=>{
    if(values.some(value=>[...value].some(c=>!covers(face.coverage,c.codePointAt(0)))))return false;
    const name=JSON.stringify(face.name),serif=name+", serif",mono=name+", monospace";
    const sa=rendered(sentinel,serif,20),sb=rendered(sentinel,mono,20);
    if(!same(sa,sb)||same(sa,a)||same(sa,b))return false;
    const missing=[rendered("\u0378",serif),rendered("\ufffd",serif)].filter(Boolean);
    return values.every(value=>{
     const expected=rendered(value,serif),other=rendered(value,mono),actual=rendered(value,native);
     return same(expected,other)&&same(expected,actual)&&!missing.some(m=>same(m,expected));
    });
   });
   if(!found)return false;
  }
  return true;
 }catch{return false;}
}
