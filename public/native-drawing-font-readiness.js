// Drawing-only preflight using the renderer's existing registered/native
// font stack. No inferred dimensions, font installation, or new export
// qualification. Never acknowledge an obsolete scene.
export async function ensureNativeDrawingFonts(elements,families,fontSet,current,{timeoutMs=1800,nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve))}={}){
 const requests=new Map(),required=new Set();
 for(const e of elements){
  const source=e.type==="text"?e:e.label;
  if(!source||typeof source.text!=="string"||!source.text)continue;
  const family=Object.keys(families).find(k=>families[k]===(source.fontFamily??5));
  if(!family)throw Error("Native drawing font not confirmed ready.");
  const fontSize=source.fontSize??(e.type==="text"?20:18);
  const stack=family==="Excalifont"?[family,"Xiaolai","Segoe UI Emoji"]:[family,"Segoe UI Emoji"];
  if(family!=="Helvetica")required.add(family);
  if(family==="Excalifont")required.add("Xiaolai");
  const font=fontSize+"px "+stack.map(f=>JSON.stringify(f)).join(", ");
  requests.set(font,(requests.get(font)??"")+source.text);
 }
 if(!requests.size)return current();
 if(!fontSet?.load||!fontSet?.check)throw Error("Native drawing font not confirmed ready.");
 let expired=false,timer;
 const active=()=>!expired&&current();
 const run=async()=>{
  // The pinned renderer registers faces during native mount. On a fresh
  // empty canvas, do not treat a vacuous check as registration.
  while(active()){
   const registered=new Set([...fontSet].map(f=>f.family.replace(/^["']|["']$/g,"")));
   if([...required].every(f=>registered.has(f)))break;
   await nextFrame();
  }
  if(!active())return false;
  // Load only glyphs from the admitted scene with its exact native CSS
  // stack before conversion. Native local fonts/fallbacks retain their
  // existing meaning; portable export retains its stricter exact-face gate.
  const loaded=await Promise.all([...requests].map(([font,chars])=>fontSet.load(font,chars)));
  await fontSet.ready;
  if(!active())return false;
  if(loaded.some(faces=>!Array.isArray(faces)||faces.some(f=>f.status!=="loaded"))||
     [...requests].some(([font,chars])=>!fontSet.check(font,chars)))throw Error("Native drawing font not confirmed ready.");
  return true;
 };
 try{
  return await Promise.race([run(),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error("Native drawing font not confirmed ready."));},timeoutMs);})]);
 }catch{throw Error("Native drawing font not confirmed ready.");}
 finally{clearTimeout(timer);expired=true;}
}

// The first auto-size packet may not yet carry server measurement bounds.
// Its positive receipt must still agree with the same fresh native geometry
// used by the subsequent strict measurement. Fixed-width and bound labels
// retain their existing separate native layout receipts.
export function standaloneNativeMetricsMatch(elements,native,project){
 const texts=elements.filter(e=>e.type==="text"&&e.fixedWidth===undefined);
 if(!texts.length)return true;
 try{
  const fresh=new Map(project(texts).map(e=>[e.id,e]));
  return texts.every(e=>{
   const actual=native.find(n=>n.id===e.id&&n.type==="text"&&!n.containerId),expected=fresh.get(e.id);
   return !!actual&&expected?.type==="text"&&Number.isFinite(expected.width)&&Number.isFinite(expected.height)&&
    Math.abs(actual.width-expected.width)<.01&&Math.abs(actual.height-expected.height)<.01;
  });
 }catch{return false;}
}
