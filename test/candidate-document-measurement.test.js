import assert from "node:assert/strict";
import {test} from "node:test";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
import {parseNativeDocument} from "../src/drawing-document.js";
import {applyDotsDrawingBatch} from "../src/dots-drawing.js";
const source=()=>({type:"excalidraw",version:2,elements:[
 {type:"text",id:"note",x:20.125,y:20.375,width:50,height:25,angle:0,fontSize:20,fontFamily:2,text:"Note",originalText:"Note",autoResize:true,textAlign:"left",verticalAlign:"top",boundElements:[{type:"arrow",id:"edge"}]},
 {type:"rectangle",id:"target",x:300.25,y:20.125,width:100.5,height:100,angle:0,boundElements:[{type:"arrow",id:"edge"}]},
 {type:"arrow",id:"edge",x:76,y:35,width:216,height:20,angle:0,points:[[0,0],[216,20]],startArrowhead:null,endArrowhead:"arrow",elbowed:false,startBinding:{elementId:"note",focus:0,gap:8},endBinding:{elementId:"target",focus:0,gap:8}}
],files:{}});
function observe(ws){return new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected candidate native text measurement request"));},2000);
 function listener(raw){const m=JSON.parse(raw.toString());if(m.type==="drawing-document:measure-text"){clearTimeout(timer);ws.off("message",listener);resolve(m);}}
 ws.on("message",listener);
});}
const receipt=(ws,m,extra={})=>ws.send(JSON.stringify({type:"drawing-document:text-measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics:[{id:m.descriptors[0].id,width:50,height:25}],...extra}));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test("candidate document text binding measures validated descriptors once, never trusts source width, and remaps confirmed merge",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
 const first=await connectManualFixture(url),second=await connectManualFixture(url);
 const post=(p,body,proof=first.proof)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"seed",operations:[{type:"add_box",id:"note",x:-1000,y:-1000,width:140,height:100,label:"Old"}]})).status,200);
  const before=await get();
  assert.equal((await post("/api/preso/document-preview",{revision:1,document:source(),metrics:[{id:"note",width:50,height:25}]})).status,400);
  const seen=observe(first.ws),pending=post("/api/preso/document-preview",{revision:1,document:source()}),m=await seen;
  assert.equal(m.descriptors.length,1);assert.equal(m.descriptors[0].id,"note");assert.equal(m.descriptors[0].text,"Note");assert.deepEqual([m.descriptors[0].x,m.descriptors[0].y],[20.125,20.375]);
  assert.ok(!("boundElements" in m.descriptors[0])&&!("width" in m.descriptors[0])&&!("height" in m.descriptors[0]));
  receipt(second.ws,m);receipt(first.ws,m,{revision:0});await sleep(50);
  assert.deepEqual(await get(),before);
  assert.equal((await post("/api/preso/document-preview",{revision:1,document:source()})).status,409);
  receipt(first.ws,m);const response=await pending;assert.equal(response.status,200);const result=await response.json();assert.equal(result.replace.ready,true);assert.equal(result.merge.ready,true);assert.deepEqual(await get(),before);
  const map=Object.fromEntries(result.merge.idMap.elements.map(e=>[e.source,e.id]));assert.notEqual(map.note,"note");
  const accepted=await post("/api/preso/document-confirm",{revision:1,requestId:"confirm",token:result.token,disposition:"merge"});assert.equal(accepted.status,200);
  const current=await get(),edge=current.elements.find(e=>e.id===map.edge);assert.deepEqual([edge.start.id,edge.end.id],[map.note,map.target]);assert.deepEqual(edge.textEndpointDimensions,{[map.note]:{width:50,height:25}});assert.deepEqual(current.elements[0],before.elements[0]);assert.deepEqual([current.elements.find(e=>e.id===map.note).x,current.elements.find(e=>e.id===map.note).y],[20.125,20.375]);
  const invalid=source();invalid.elements[0].width=55;const wrongSeen=observe(first.ws),wrong=post("/api/preso/document-preview",{revision:2,document:invalid});receipt(first.ws,await wrongSeen);assert.notEqual((await wrong).status,200);assert.deepEqual(await get(),current);
  const staleSeen=observe(first.ws),stale=post("/api/preso/document-preview",{revision:2,document:source()}),late=await staleSeen;
  assert.equal((await post("/api/preso/drawing",{revision:2,requestId:"advance",operations:[{type:"move",id:"note",x:-1100,y:-1000}]},second.proof)).status,200);
  assert.equal((await stale).status,409);receipt(first.ws,late);await sleep(50);assert.equal((await get()).revision,3);
 }finally{first.ws.terminate();second.ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("fixed-width endpoint retains native wrapped layout and requires exact actual width, including rebuild",()=>{
 const doc=source(),t=doc.elements[0];
 Object.assign(t,{autoResize:false,width:120,height:50,text:"Note\nsample",originalText:"Note sample"});
 const descriptors=parseNativeDocument(doc,[],{collectTextTargets:true}).candidateText;
 assert.equal(descriptors.length,1);assert.deepEqual([descriptors[0].descriptor.fixedWidth,descriptors[0].descriptor.wrappedText],[120,"Note\nsample"]);
 assert.ok(!("width" in descriptors[0].descriptor)&&!("height" in descriptors[0].descriptor));
 const actual=new Map([["note",{width:120,height:50}]]);
 const {elements}=parseNativeDocument(doc,[],{measuredBySource:actual});
 assert.deepEqual(elements.find(e=>e.id==="edge").textEndpointDimensions,{note:{width:120,height:50}});
 const moved=applyDotsDrawingBatch(elements,[{type:"move",id:"note",x:80,y:90}],actual);
 assert.notDeepEqual(moved.find(e=>e.id==="edge").points,elements.find(e=>e.id==="edge").points);
 assert.throws(()=>applyDotsDrawingBatch(elements,[{type:"move",id:"note",x:80,y:90}],new Map([["note",{width:119,height:50}]])),/dimensions/);
 assert.throws(()=>parseNativeDocument(doc,[],{measuredBySource:new Map([["note",{width:119,height:50}]])}),/dimensions/);
});
