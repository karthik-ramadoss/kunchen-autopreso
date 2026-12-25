import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply,requiredTextMetrics,prospectiveTextRequests} from "../src/dots-drawing.js";
import {styleTextProspects} from "../src/drawing-primitives.js";
import {fixedTextLayoutRequests} from "../src/fixed-text-layout.js";
const add=(id,text,x,typography={})=>({type:"add_text",id,text,x,y:20,typography});
const source={fontSize:30,fontFamily:5,textAlign:"right",strokeColor:"#123456",opacity:63};
const copy=(sourceId,ids)=>({type:"apply_style_from",sourceId,ids});
/** @returns {Map<string,{width:number,height:number,prospective?:{width:number,height:number}}>} */
const observed=(...ids)=>new Map(ids.map(id=>[id,{width:52,height:25,prospective:{width:70,height:37.5}}]));
const fixed={type:"text",id:"fixed",text:"One two three",x:400,y:20,fontSize:20,fontFamily:5,fixedWidth:140,wrappedText:"One two three"};
const currentFixed={width:140,height:25};
const fixedLayout={id:"fixed",width:140,height:75,wrappedText:"One two\nthree"};
test("standalone style plan derives target content, source typography and actual prospective geometry",()=>{
 const scene=apply([],[add("source","Not copied",0,source),add("target","Keep me",200,{fontFamily:2,textAlign:"left"}),add("other","Other",600)]);
 const before=structuredClone(scene),op=copy("source",["target","other"]);
 assert.deepEqual(requiredTextMetrics(scene,[op]),["target","other"]);
 assert.deepEqual(styleTextProspects(scene,op),[{id:"target",text:"Keep me",fontSize:30,fontFamily:5,textAlign:"right"},{id:"other",text:"Other",fontSize:30,fontFamily:5,textAlign:"right"}]);
 assert.throws(()=>apply(scene,[op]),/current native/);
 assert.throws(()=>apply(scene,[op],new Map([["target",{width:50,height:25}]])),/prospective native/);
 assert.throws(()=>apply(scene,[op],new Map([["target",{width:50,height:25,prospective:{width:99999,height:25}}]])),/prospective native/);
 const result=apply(scene,[op],observed("target","other"));
 assert.deepEqual(result[0],before[0]);
 for(let i=1;i<3;i++){
  const after=result[i],old=scene[i];assert.deepEqual([after.id,after.text,after.x,after.y,after.angle,after.groupIds,after.frameId],[old.id,old.text,old.x,old.y,old.angle,old.groupIds,old.frameId]);
  for(const [key,value] of Object.entries(source))assert.equal(after[key],value);
  assert.ok(!Object.hasOwn(after,"width")&&!Object.hasOwn(after,"height"));
 }
 assert.deepEqual(scene,before);
 assert.throws(()=>apply(scene,[op,{type:"delete",ids:["source"]}],observed("target","other")),/single operation/);
});
test("fixed-width style reflow uses actual target layout without copying size kind or original content",()=>{
 const scene=[...apply([],[add("source","Other text",0,source),add("auto","Keep me",800)]),fixed];
 const op=copy("source",["fixed","auto"]),metrics=observed("auto");metrics.set("fixed",currentFixed);
 assert.deepEqual(requiredTextMetrics(scene,[op]),["fixed","auto"]);
 assert.deepEqual(fixedTextLayoutRequests(scene,[op]),[{id:"fixed",text:fixed.text,fixedWidth:140,fontSize:30,fontFamily:5}]);
 assert.throws(()=>apply(scene,[op],metrics),/actual native-metric wrap/);
 assert.throws(()=>apply(scene,[op],metrics,new Map([["fixed",{...fixedLayout,wrappedText:"Wrong text"}]])),/actual native-metric wrap/);
 const result=apply(scene,[op],metrics,new Map([["fixed",fixedLayout]])),got=result.find(e=>e.id==="fixed");
 assert.deepEqual([got.text,got.wrappedText,got.fixedWidth,got.x,got.y],[fixed.text,fixedLayout.wrappedText,140,400,20]);
 assert.deepEqual(Object.fromEntries(Object.keys(source).map(k=>[k,got[k]])),source);
 assert.equal(result.find(e=>e.id==="auto").fixedWidth,undefined);
 const unchangedFont={...scene[0],fontSize:20};const sameFontScene=[unchangedFont,fixed];
 assert.deepEqual(fixedTextLayoutRequests(sameFontScene,[copy("source",["fixed"])]),[]);
 const aligned=apply(sameFontScene,[copy("source",["fixed"])],new Map([["fixed",currentFixed]]))[1];
 assert.equal(aligned.wrappedText,fixed.wrappedText);assert.equal(aligned.textAlign,"right");
 const localFont=[{...scene[0],fontFamily:2},fixed];
 assert.equal(fixedTextLayoutRequests(localFont,[copy("source",["fixed"])])[0].fontFamily,2);
 assert.throws(()=>apply(localFont,[copy("source",["fixed"])],new Map([["fixed",currentFixed]])),/actual native-metric wrap/);
 const unsupported=[{...scene[0],fontFamily:2},{...fixed,text:"\u4e2d\u6587"}];
 assert.throws(()=>apply(unsupported,[copy("source",["fixed"])],new Map([["fixed",currentFixed]])),/not qualified/);
});
test("copy defaults reset appearance and reject mixed, locked, grouped and out-of-bounds targets atomically",()=>{
 let scene=apply([],[add("src","Plain",0),add("target","Keep me",200,source),{type:"add_shape",id:"shape",kind:"rectangle",x:500,y:0,width:200,height:150}]);
 const m=new Map([["target",{width:70,height:37.5,prospective:{width:45,height:25}}]]);const op=copy("src",["target"]);
 const result=apply(scene,[op],m),t=result.find(e=>e.id==="target");
 assert.deepEqual([t.fontSize,t.fontFamily,t.textAlign,t.strokeColor,t.opacity],[20,5,"left","#1e1e1e",100]);
 assert.throws(()=>apply(scene,[copy("src",["target","shape"])],m),/compatible/);
 const locked=apply(scene,[{type:"set_lock",ids:["target"],locked:true}]);
 assert.throws(()=>apply(locked,[op],m),/locked/);
 const grouped=apply(scene,[{type:"group",groupId:"g",ids:["target","shape"]}]);
 assert.throws(()=>apply(grouped,[op],m),/whole group/);
 const bound=apply(scene,[{type:"connect",id:"edge",from:"target",to:"shape"}],m);
 assert.equal(apply(bound,[op],m).find(e=>e.id==="edge").textEndpointDimensions.target.width,45);
 const nearLimit=[{...scene[0],fontSize:64},{...scene[1],x:9800,fontSize:12,text:"Ten letters"}];
 assert.throws(()=>apply(nearLimit,[op],m),/bounds/);
});

test("connector-bound style copy uses fresh candidate target dimensions and unchanged incident text endpoint, not stale rectangle",()=>{
 const raw=apply([],[add("src","Style",0,source),add("a","Keep",250),add("b","Other",600)]);
 /** @type {Map<string,{width:number,height:number,prospective?:{width:number,height:number}}>} */
 const current=new Map([["a",{width:45,height:25}],["b",{width:50,height:25}]]);
 const scene=apply(raw,[{type:"connect",id:"edge",from:"a",to:"b"}],current),op=copy("src",["a"]);
 assert.deepEqual(requiredTextMetrics(scene,[op]),["a","b"]);
 assert.deepEqual(prospectiveTextRequests(scene,[op]),[{id:"a",text:"Keep",fontSize:30,fontFamily:5,textAlign:"right"}]);
 assert.throws(()=>apply(scene,[op],observed("a")),/Current native.*dimensions/i);
 assert.throws(()=>apply(scene,[op],new Map([["a",{width:44,height:25,prospective:{width:70,height:37.5}}],["b",{width:50,height:25}]])),/Current native text endpoint/);
 current.set("a",{width:45,height:25,prospective:{width:70,height:37.5}});
 const result=apply(scene,[op],current),edge=result.find(e=>e.id==="edge");
 assert.deepEqual(edge.textEndpointDimensions,{a:{width:70,height:37.5},b:{width:50,height:25}});
 assert.deepEqual(result.find(e=>e.id==="b"),scene.find(e=>e.id==="b"));
 const locked=apply(scene,[{type:"set_lock",ids:["edge"],locked:true}]);
 assert.throws(()=>apply(locked,[op],current),/locked/);
 // Source same geometry, distinct color/opacity; locked connector unchanged.
 const color=[{...locked[0],fontSize:20,fontFamily:5,textAlign:"left"},...locked.slice(1)];
 const recolored=apply(color,[op],new Map([["a",{width:45,height:25,prospective:{width:45,height:25}}]]));
 assert.deepEqual(recolored.find(e=>e.id==="edge"),locked.find(e=>e.id==="edge"));
});
