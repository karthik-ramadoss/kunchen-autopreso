import {test} from "node:test";
import assert from "node:assert/strict";
import {checkDocumentProfile,PORTABLE_INDIC_PROFILE as portable,hasIndicElements} from "../public/noto-indic-profile.js";
import {parseNativeDocument} from "../src/drawing-document.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";

const standalone=(extra={})=>({type:"text",id:"note",x:100,y:100,width:422,height:45,angle:0,fontSize:36,fontFamily:5,autoResize:true,text:"Latin क्षेत्र शिक्षा తెలుగు క్షేత్రం",originalText:"Latin क्षेत्र शिक्षा తెలుగు క్షేత్రం",textAlign:"left",verticalAlign:"top",...extra});
const shape={type:"rectangle",id:"box",x:0,y:0,width:300,height:180,angle:0,groupIds:[],frameId:null,locked:false,boundElements:[{type:"text",id:"label"}]};
const label=(extra={})=>standalone({id:"label",containerId:"box",x:120,y:75,width:60,height:30,fontSize:20,text:"क्षेत्र",originalText:"क्षेत्र",textAlign:"center",verticalAlign:"middle",groupIds:[],frameId:null,locked:false,...extra});
const doc=(e,tag)=>({type:"excalidraw",version:2,elements:e,files:{},...(tag?{autoPresoTextProfile:tag}:{})});
const variants=(builder)=>{
 const out=[];
 for(const extra of [{},{fontFamily:undefined},{fontFamily:undefined,originalText:undefined}]){
  const item=builder(extra);
  out.push(JSON.parse(JSON.stringify(item)));
 }
 return out;
};
const sources=[...variants(standalone).map(e=>[e]),...variants(label).map(e=>[shape,e])];
test("profile detection follows actual native default-family import for standalone and bound text",()=>{
 for(const elements of sources){
  const imported=parseNativeDocument(doc(elements)).elements[0];
  const rendered=imported.type==="text"?imported:imported.label;
  assert.equal(rendered.fontFamily??5,5);
  assert.equal(hasIndicElements(elements),true);
  checkDocumentProfile(doc(elements),null);
  checkDocumentProfile(doc(elements,portable),portable);
  assert.throws(()=>checkDocumentProfile(doc(elements),portable),/Indic text profile differs/);
  assert.throws(()=>checkDocumentProfile(doc(elements,portable),null),/Indic text profile differs/);
 }
});
test("profile gate considers both original and visible content, but does not restyle explicit other families",()=>{
 for(const subset of [{text:"क्षेत्र",originalText:"Latin"},{text:"Latin",originalText:"తెలుగు"}]){
  for(const family of [5,undefined])for(const tag of [null,portable]){
   assert.throws(()=>checkDocumentProfile(doc([standalone({...subset,fontFamily:family})],tag),tag?null:portable),/Indic text profile differs/);
  }
 }
 for(const family of [1,2,3,6,7,8,9]){
  const elements=[standalone({fontFamily:family})];
  assert.equal(hasIndicElements(elements),false);
  for(const profile of [null,portable])checkDocumentProfile(doc(elements),profile);
 }
 for(const family of [5,undefined]){
  const elements=[standalone({fontFamily:family,text:"Ordinary Latin",originalText:"Ordinary Latin"})];
  assert.equal(hasIndicElements(elements),false);checkDocumentProfile(doc(elements),portable);
 }
 for(const family of [4,null,"5"]){
  const elements=[standalone({fontFamily:family})];
  assert.throws(()=>parseNativeDocument(doc(elements),[],{collectTextTargets:true}),/bounded native final pose/);
 }
 assert.throws(()=>checkDocumentProfile(doc([standalone()],"unsupported-profile"),null),/Unknown AutoPreso text profile/);
});
test("actual document-preview rejects conflicting source before native measurement or mutation",async()=>{
 for(const profile of [null,portable]){
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true,portableIndic:profile===portable});
  const {ws,proof}=await connectManualFixture(url);
  const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
  let measures=0;ws.on("message",raw=>{if(JSON.parse(String(raw)).type==="drawing-document:measure-text")measures++;});
  try{
   assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
   assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"seed",operations:[{type:"add_box",id:"keep",x:500,y:500,width:150,height:100,label:"Keep"}]})).status,200);
   const before=await get();
   for(const elements of sources){
    const opposite=profile?null:portable;
    const result=await post("/api/preso/document-preview",{revision:1,document:doc(elements,opposite)});
    assert.equal(result.status,400);assert.match((await result.json()).error,/Indic text profile differs/);
    assert.deepEqual(await get(),before);assert.equal(measures,0);
   }
   const latin=standalone({text:"Ordinary Latin",originalText:"Ordinary Latin"});
   delete latin.fontFamily;
   const admitted=await post("/api/preso/document-preview",{revision:1,document:doc([latin])});
   assert.equal(admitted.status,200);assert.equal((await admitted.json()).replace.ready,true);
   assert.deepEqual(await get(),before);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
 }
});
