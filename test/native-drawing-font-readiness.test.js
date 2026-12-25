import {test} from "node:test";
import assert from "node:assert/strict";
import {ensureNativeDrawingFonts,standaloneNativeMetricsMatch} from "../public/native-drawing-font-readiness.js";
const families={Helvetica:2,Excalifont:5,Cascadia:3};
const text={id:"note",type:"text",text:"I",fontFamily:5,fontSize:22};
const face=family=>({family,status:"loaded"});
function fixture(faces=[face("Excalifont"),face("Xiaolai"),face("Cascadia")]){
 const calls=[];let release;const pending=new Promise(r=>release=r);
 return {calls,release:()=>release(faces),fonts:{[Symbol.iterator]:()=>faces[Symbol.iterator](),load(font,used){calls.push([font,used]);return pending;},ready:Promise.resolve(),check:()=>true}};
}
test("current scene waits for actual selected text and bound-label glyph loads before allowing projection",async()=>{
 const {fonts,calls,release}=fixture();let completed=false;
 const job=ensureNativeDrawingFonts([text,{type:"rectangle",label:{text:"Bound",fontFamily:3,fontSize:18}},{type:"rectangle",label:{text:"Local",fontFamily:2,fontSize:20}}],families,fonts,()=>true).then(v=>{completed=true;return v;});
 while(calls.length<3)await Promise.resolve();
 assert.equal(completed,false);
 assert.deepEqual(calls,[['22px "Excalifont", "Xiaolai", "Segoe UI Emoji"',"I"],['18px "Cascadia", "Segoe UI Emoji"',"Bound"],['20px "Helvetica", "Segoe UI Emoji"',"Local"]]);
 release();assert.equal(await job,true);
});
test("missing/failed actual registry is not a positive native receipt; superseded wait cannot permit projection",async()=>{
 const absent=fixture([]);
 await assert.rejects(ensureNativeDrawingFonts([text],families,absent.fonts,()=>true,{timeoutMs:20,nextFrame:()=>new Promise(r=>setTimeout(r,0))}),/not confirmed ready/);
 const failing=fixture();failing.fonts.load=()=>Promise.reject(Error("face failed"));
 await assert.rejects(ensureNativeDrawingFonts([text],families,failing.fonts,()=>true),/not confirmed ready/);
 const unresolved=fixture();unresolved.fonts.load=()=>new Promise(()=>{});
 await assert.rejects(ensureNativeDrawingFonts([text],families,unresolved.fonts,()=>true,{timeoutMs:20}),/not confirmed ready/);
 const stale=fixture();let current=true;
 const result=ensureNativeDrawingFonts([text],families,stale.fonts,()=>current);
 while(stale.calls.length===0)await Promise.resolve();current=false;stale.release();assert.equal(await result,false);
});
test("a first unmeasured native text receipt compares fresh settled geometry, not only positive bounds",()=>{
 const candidate=[text],native=[{...text,width:5.8544921875,height:27.5}];
 const project=es=>es.map(e=>({...e,width:11.989990234375,height:27.5}));
 assert.equal(standaloneNativeMetricsMatch(candidate,native,project),false);
 assert.equal(standaloneNativeMetricsMatch(candidate,project(candidate),project),true);
 assert.equal(standaloneNativeMetricsMatch(candidate,[{...native[0],width:12.1}],project),false);
 assert.equal(standaloneNativeMetricsMatch(candidate,[],project),false);
});
