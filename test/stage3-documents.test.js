import {parseNativeDocument} from "../src/drawing-document.js";
import {drawingBatchSchema} from "../src/dots-drawing.js";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {test} from "node:test";
import {deflateSync} from "node:zlib";
import {createHash} from "node:crypto";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const shape=(id,x,y)=>({type:"rectangle",id,x,y,width:160,height:100,angle:0,groupIds:[],frameId:null,locked:false,isDeleted:false,strokeColor:"#112233",backgroundColor:"#ffffff",fillStyle:"solid",strokeStyle:"solid",strokeWidth:2,roughness:0,opacity:100,roundness:null,boundElements:[],link:null});
const doc=elements=>({type:"excalidraw",version:2,source:"synthetic",elements,appState:{viewBackgroundColor:"#ffffff"},files:{}});
test("native document preview is nonmutating, explicit replace and merge are one revision, and outcome readback is idempotent",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const initial=await get();
  const preview=await post("/api/preso/document-preview",{revision:0,document:doc([shape("one",0,0)])});
  assert.equal(preview.status,200);const staged=await preview.json();assert.equal(staged.replace.ready,true);assert.deepEqual(await get(),initial);
  const confirm={revision:0,requestId:"replace1",token:staged.token,disposition:"replace"};
  assert.equal((await post("/api/preso/document-confirm",confirm)).status,200);
  const accepted=await get();assert.equal(accepted.revision,1);assert.equal(accepted.elements[0].id,"one");assert.equal(accepted.history.undo,1);
  assert.equal((await(await post("/api/preso/document-confirm",confirm)).json()).duplicate,true);
  assert.equal((await(await post("/api/preso/document-status",{revision:0,requestId:"replace1"})).json()).status,"accepted");
  const preview2=await(await post("/api/preso/document-preview",{revision:1,document:doc([shape("one",400,0)])})).json();
  assert.equal(preview2.merge.ready,true);assert.equal(preview2.merge.remapped,1);assert.equal(preview2.merge.idMap.elements[0].source,"one");assert.notEqual(preview2.merge.idMap.elements[0].id,"one");
  assert.equal((await post("/api/preso/document-confirm",{revision:1,requestId:"merge1",token:preview2.token,disposition:"merge"})).status,200);
  const merged=await get();assert.equal(merged.elements.length,2);assert.notEqual(merged.elements[1].id,"one");assert.equal(merged.revision,2);
  assert.equal((await post("/api/preso/drawing",{revision:2,requestId:"undo",operations:[{type:"undo"}]})).status,200);
  assert.deepEqual((await get()).elements,accepted.elements);
  assert.equal((await post("/api/preso/drawing",{revision:3,requestId:"redo",operations:[{type:"redo"}]})).status,200);
  assert.deepEqual((await get()).elements,merged.elements);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("unqualified native content and stale, discarded or unknown confirmations leave the current drawing intact",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const preview=async(revision,document)=>await post("/api/preso/document-preview",{revision,document});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const initial=await get();
  for(const invalid of [
   doc([{...shape("x",0,0),type:"embeddable"}]),
   doc([{...shape("x",0,0),link:"https://example.invalid"}]),
   doc([{...shape("x",0,0),x:10000.5}]),
   doc([{...shape("x",0,0),boundElements:[{type:"arrow",id:"missing"}]}]),
   {...doc([]),files:{unused:{id:"unused",mimeType:"image/png",dataURL:"data:image/png;base64,AAAA"}}},
   doc([{...shape("x",0,0),type:"image",scale:[1,1],status:"saved",fileId:"absent"}])
  ]){
   assert.equal((await preview(0,invalid)).status,400);
   assert.deepEqual(await get(),initial);
  }
  const stage=await(await preview(0,doc([shape("one",0,0)]))).json();
  assert.equal((await(await post("/api/preso/document-status",{revision:0,requestId:"missing"})).json()).status,"unconfirmed");
  assert.equal((await post("/api/preso/document-discard",{revision:0,token:stage.token})).status,200);
  assert.equal((await post("/api/preso/document-confirm",{revision:0,requestId:"discarded",token:stage.token,disposition:"replace"})).status,409);
  const stage2=await(await preview(0,doc([shape("one",0,0)]))).json();
  assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"draw",operations:[{type:"add_box",id:"box",label:"Existing",x:400,y:0,width:160,height:100}]})).status,200);
  const existing=await get();
  assert.equal((await post("/api/preso/document-confirm",{revision:0,requestId:"stale",token:stage2.token,disposition:"replace"})).status,409);
  assert.equal((await(await post("/api/preso/document-status",{revision:0,requestId:"stale"})).json()).status,"not-accepted");
  assert.deepEqual(await get(),existing);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

function raster(red){
 const crc32=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
 function chunk(type,data){const name=Buffer.from(type),buf=Buffer.alloc(data.length+12);buf.writeUInt32BE(data.length);name.copy(buf,4);data.copy(buf,8);buf.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length);return buf;}
 const header=Buffer.alloc(13);header.writeUInt32BE(2);header.writeUInt32BE(2,4);header[8]=8;header[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),chunk("IDAT",deflateSync(Buffer.from([0,red,0,0,255,0,255,0,255,0,0,0,255,255,255,255,0,255]))),chunk("IEND",Buffer.alloc(0))]);
}
function imageDocument(colors){
 const files={},elements=colors.map((red,i)=>{
  const fileId="native"+i;
  files[fileId]={id:fileId,mimeType:"image/png",dataURL:"data:image/png;base64,"+raster(red).toString("base64")};
  return {type:"image",id:"photo"+i,x:i*100,y:0,width:100,height:100,angle:0,groupIds:[],frameId:null,locked:false,isDeleted:false,fileId,scale:[1,1],crop:null,status:"saved",opacity:100};
 });
 return {...doc(elements),files};
}
test("document assets rehash and deduplicate across source IDs; excess combined capacity rejects atomically",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const stage=await(await post("/api/preso/document-preview",{revision:0,document:imageDocument([1,2,1])})).json();
  assert.equal(stage.replace.ready,true);assert.equal(stage.replace.imageCount,2);
  const confirm={revision:0,requestId:"image-doc",token:stage.token,disposition:"replace"};
  assert.equal((await post("/api/preso/document-confirm",confirm)).status,200);
  const once=await get(),hash=createHash("sha256").update(raster(1)).digest("hex");
  assert.equal(once.elements[0].fileId,hash);assert.equal(once.elements[2].fileId,hash);assert.equal(Object.keys(once.assets).length,2);
  assert.equal(once.assets[hash].dataURL,undefined);
  assert.equal((await post("/api/preso/drawing",{revision:1,requestId:"undo-doc",operations:[{type:"undo"}]})).status,200);assert.deepEqual((await get()).assets,{});
  assert.equal((await(await post("/api/preso/document-status",{revision:0,requestId:"image-doc"})).json()).status,"accepted");
  assert.equal((await post("/api/preso/drawing",{revision:2,requestId:"redo-doc",operations:[{type:"redo"}]})).status,200);assert.deepEqual((await get()).assets,once.assets);
  const before=await get();
  assert.equal((await post("/api/preso/document-preview",{revision:3,document:imageDocument(Array.from({length:33},(_,i)=>i))})).status,400);
  assert.deepEqual(await get(),before);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("native rotated shapes validate final geometry, not transient unrotated overlap or bounds",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const short={...shape("short",0,0),width:100,height:100};
 const rotated={...shape("rotated",0,0),width:400,height:100,angle:Math.PI/2};
 const boundary={...shape("boundary",9700,1000),width:400,height:100,angle:Math.PI/2};
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);const before=await get();
  const stagedResponse=await post("/api/preso/document-preview",{revision:0,document:doc([short,rotated,boundary])});
  assert.equal(stagedResponse.status,200);const staged=await stagedResponse.json();
  assert.deepEqual(staged.replace.idMap.elements,[{source:"short",id:"short"},{source:"rotated",id:"rotated"},{source:"boundary",id:"boundary"}]);
  assert.equal(staged.replace.elements.find(e=>e.id==="rotated").angle,Math.PI/2);
  assert.deepEqual(await get(),before);
  assert.equal((await post("/api/preso/document-confirm",{revision:0,token:staged.token,requestId:"rotatedDoc",disposition:"replace"})).status,200);
  const accepted=await get();assert.equal(accepted.elements[1].angle,Math.PI/2);assert.equal(accepted.elements[2].x,9700);
  const overlapRes=await post("/api/preso/document-preview",{revision:1,document:doc([rotated,{...short,x:150,y:-100}])});
  assert.equal(overlapRes.status,200);const overlap=await overlapRes.json();
  assert.deepEqual(overlap.replace.overlapPairs,[["rotated","short"]]);
  assert.equal(overlap.merge.ready,false);assert.deepEqual(await get(),accepted);
  for(const bad of [
   [{...boundary,x:9800}],
   [{type:"text",id:"badText",x:0,y:0,width:100,height:40,text:"Fixed width",fontSize:20,textAlign:"center",verticalAlign:"top",autoResize:false,angle:0,groupIds:[],frameId:null,locked:false}],
   [{type:"text",id:"badMeasurement",x:0,y:0,width:999,height:40,text:"Too large",fontSize:20,textAlign:"right",verticalAlign:"top",autoResize:true,angle:0,groupIds:[],frameId:null,locked:false}]
  ]){
   assert.equal((await post("/api/preso/document-preview",{revision:1,document:doc(bad)})).status,400);
   assert.deepEqual(await get(),accepted);
  }
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("native center/right text retains top-left positions and exposes measured source expectations without storing native dimensions in canonical state",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const texts=["center","right"].map((textAlign,i)=>({type:"text",id:textAlign,x:100+i*350,y:200,width:140,height:48,text:"Multi\nline text",originalText:"Multi\nline text",fontSize:24,fontFamily:2,textAlign,verticalAlign:"top",autoResize:true,angle:0,groupIds:[],frameId:null,locked:false}));
  const before=await get(),preview=await(await post("/api/preso/document-preview",{revision:0,document:doc(texts)})).json();
  assert.equal(preview.replace.ready,true);assert.deepEqual(preview.replace.sourceTextMeasurements,[{id:"center",width:140,height:48},{id:"right",width:140,height:48}]);assert.deepEqual(await get(),before);
  const message=new Promise(resolve=>{const callback=raw=>{const m=JSON.parse(String(raw));if(m.type==="whiteboard:update"&&m.revision===1){ws.off("message",callback);resolve(m);}};ws.on("message",callback);});
  assert.equal((await post("/api/preso/document-confirm",{revision:0,requestId:"native-text",token:preview.token,disposition:"replace"})).status,200);
  const accepted=await get();assert.deepEqual(accepted.elements.map(e=>[e.id,e.x,e.y,e.textAlign,e.width,e.height]),[["center",100,200,"center",undefined,undefined],["right",450,200,"right",undefined,undefined]]);
  assert.deepEqual((await message).measuredText,preview.replace.sourceTextMeasurements);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("document confirmation supersedes a pending old-revision text measurement without a second scene change",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"initial",operations:[{type:"add_text",id:"oldA",text:"Alpha",x:0,y:0},{type:"add_text",id:"oldB",text:"Beta",x:400,y:100}]})).status,200);
  const staged=await(await post("/api/preso/document-preview",{revision:1,document:doc([shape("replacement",100,100)])})).json();assert.equal(staged.replace.ready,true);
  const measure=new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error("No synthetic measurement request")),1500);const callback=raw=>{const m=JSON.parse(String(raw));if(m.type==="drawing-text:measure"){ws.off("message",callback);clearTimeout(timeout);resolve(m);}};ws.on("message",callback);});
  const pending=post("/api/preso/drawing",{revision:1,requestId:"measure-old",operations:[{type:"align",ids:["oldA","oldB"],mode:"left"}]});
  const observation=await measure;assert.deepEqual(observation.ids,["oldA","oldB"]);
  assert.equal((await post("/api/preso/document-confirm",{revision:1,requestId:"document-wins",token:staged.token,disposition:"replace"})).status,200);
  assert.equal((await pending).status,409);
  const accepted=await get();assert.equal(accepted.revision,2);assert.deepEqual(accepted.elements.map(e=>e.id),["replacement"]);assert.equal(accepted.history.undo,2);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

// Independent synthetic ordinary native v2 fixed lane fixture. Native binder
// shifts the exterior endpoint by 0.5, not the fixed interior segment.
function fixedDocument(dx=0){
 const a=shape("a",dx,0),b=shape("b",dx+500,200);
 a.boundElements=b.boundElements=[{type:"arrow",id:"edge"}];
 const edge={...shape("edge",dx+165,50),type:"arrow",width:330,height:200,elbowed:true,
   points:[[.5,0],[135,0],[135,200],[329.5,200]],fixedSegments:[{index:2,start:[135,0],end:[135,200]}],
   startBinding:{elementId:"a",fixedPoint:[1.03125,.5001],focus:0,gap:0},endBinding:{elementId:"b",fixedPoint:[-.03125,.5001],focus:0,gap:0},
   startIsSpecial:false,endIsSpecial:false,startArrowhead:null,endArrowhead:"triangle",strokeColor:"#123abc"};
 return doc([a,b,edge]);
}
test("single fixed native lane preview preserves coordinate and remaps reciprocal endpoints; unsupported lanes reject atomically",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);const before=await get();
  const response=await post("/api/preso/document-preview",{revision:0,document:fixedDocument()});
  const stage=await response.json();assert.equal(response.status,200,JSON.stringify(stage));
  assert.deepEqual(stage.replace.elements.find(e=>e.id==="edge").fixedLane,{axis:"vertical",coordinate:300});
  assert.deepEqual(await get(),before);
  assert.equal((await post("/api/preso/document-confirm",{revision:0,token:stage.token,requestId:"fixed-replace",disposition:"replace"})).status,200);
  const accepted=await get();assert.deepEqual(accepted.elements.find(e=>e.id==="edge").manualLane,{axis:"vertical",coordinate:300});
  const next=await(await post("/api/preso/document-preview",{revision:1,document:fixedDocument(1000)})).json();assert.equal(next.merge.ready,true);
  const remap=Object.fromEntries(next.merge.idMap.elements.map(m=>[m.source,m.id])),edge=next.merge.elements.find(e=>e.id===remap.edge);
  assert.deepEqual([edge.from,edge.to,edge.fixedLane],[remap.a,remap.b,{axis:"vertical",coordinate:1300}]);assert.notEqual(remap.edge,"edge");
  assert.equal((await post("/api/preso/document-confirm",{revision:1,token:next.token,requestId:"fixed-merge",disposition:"merge"})).status,200);
  const merged=await get();assert.equal(merged.revision,2);assert.deepEqual(merged.elements.find(e=>e.id===remap.edge).manualLane,{axis:"vertical",coordinate:1300});
  const invalid=[
   e=>e.fixedSegments.push(structuredClone(e.fixedSegments[0])),e=>{e.fixedSegments={};},e=>{e.fixedSegments[0].index=1;},
   e=>{e.fixedSegments[0].start[0]+=1;},e=>{e.fixedSegments[0].end=[135,0];},e=>{e.startIsSpecial=true;},
   e=>{e.endBinding.fixedPoint=[0,0];},e=>{e.startBinding.fixedPoint=null;},e=>{e.elbowed=false;},e=>{e.endBinding=null;},
   e=>{e.points[1][0]=e.points[2][0]=e.fixedSegments[0].start[0]=e.fixedSegments[0].end[0]=135.1;},
   e=>{e.points[1][0]=e.points[2][0]=e.fixedSegments[0].start[0]=e.fixedSegments[0].end[0]=1;},
   e=>{e.width+=100;},e=>{e.points[0][0]+=2;},e=>{e.points[0][1]+=5;e.points[1][1]+=5;e.fixedSegments[0].start[1]+=5;}
  ];
  for(const mutate of invalid){const d=fixedDocument();mutate(d.elements[2]);assert.equal((await post("/api/preso/document-preview",{revision:2,document:d})).status,400,mutate.toString());assert.deepEqual(await get(),merged);}
  const missing=fixedDocument();missing.elements[0].boundElements=[];assert.equal((await post("/api/preso/document-preview",{revision:2,document:missing})).status,400);assert.deepEqual(await get(),merged);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("native image document preserves rotated mirrored cropped grouped pose and rejects invalid source geometry",()=>{
 const source=imageDocument([1,1]);
 source.elements[0]={...source.elements[0],x:11.5,y:20.25,width:120.5,height:160.5,angle:Math.PI/2,scale:[-1,1],
  crop:{x:1,y:0,width:1,height:2,naturalWidth:2,naturalHeight:2},opacity:50,roundness:{type:3,value:24.5},groupIds:["photos"]};
 source.elements[1]={...source.elements[1],groupIds:["photos"]};
 const loaded=parseNativeDocument(source);
 const a=loaded.elements[0],b=loaded.elements[1];
 assert.equal(a.fileId,b.fileId);assert.deepEqual([a.x,a.y,a.width,a.height,a.angle],[11.5,20.25,120.5,160.5,Math.PI/2]);
 assert.deepEqual(a.scale,[-1,1]);assert.deepEqual(a.crop,source.elements[0].crop);assert.equal(a.opacity,50);assert.deepEqual(a.roundness,{type:3,value:24.5});assert.deepEqual(a.groupIds,["photos"]);
 for(const invalid of [{scale:[1,0]},{crop:{...a.crop,naturalWidth:3}},{crop:{...a.crop,x:2}},{roundness:{type:3,value:251}},{width:0}]){
  const candidate=structuredClone(source);Object.assign(candidate.elements[0],invalid);
  assert.throws(()=>parseNativeDocument(candidate));
 }
});

test("bounded fractional native final poses preserve typed shape label text frame and vertex geometry",()=>{
 const a={...shape("a",50.125,40.375),width:160.5,height:100.25,angle:Math.PI/6,groupIds:["g"],frameId:"panel",boundElements:[{type:"text",id:"labelA"}]};
 const label={type:"text",id:"labelA",containerId:"a",x:110.5,y:78.375,width:40.25,height:24,angle:a.angle,text:"A",originalText:"A",fontSize:18.5,fontFamily:2,textAlign:"center",verticalAlign:"middle",autoResize:true,groupIds:["g"],frameId:"panel",locked:false};
 const line={...shape("line",40.125,210.375),type:"line",width:80.75,height:30.25,points:[[0,0],[80.75,30.25]],groupIds:["g"],frameId:"panel"};
 const text={type:"text",id:"text",x:330.125,y:200.375,width:55.5,height:24,text:"Text",originalText:"Text",fontSize:20.5,fontFamily:2,textAlign:"right",verticalAlign:"top",autoResize:true,angle:0,groupIds:[],frameId:"panel",locked:false};
 const frame={type:"frame",id:"panel",name:"Panel",x:-20.125,y:-30.375,width:600.5,height:400.75,angle:0,groupIds:[],frameId:null,locked:false};
 const ink={...shape("ink",600.25,100.5),type:"freedraw",width:70.25,height:50.125,points:[[0,0],[35.125,50.125],[70.25,0]],pressures:[.2,.8,.3],simulatePressure:false};
 const unbound={...shape("arrow",650.125,200.375),type:"arrow",width:80.25,height:30.25,points:[[.5,.5],[79.75,29.75]],endArrowhead:"arrow",startArrowhead:null,elbowed:false};
 const native=doc([a,label,line,text,frame,ink,unbound]),loaded=parseNativeDocument(native),byId=id=>loaded.elements.find(e=>e.id===id);
 assert.deepEqual([byId("a").x,byId("a").y,byId("a").width,byId("a").height],[50.125,40.375,160.5,100.25]);
 assert.equal(byId("a").label.fontSize,18.5);assert.ok(Math.abs(byId("a").angle-a.angle)<1e-8);assert.deepEqual(byId("a").groupIds,["g"]);
 assert.deepEqual([byId("text").x,byId("text").y],[330.125,200.375]);assert.equal(byId("text").fontSize,20.5);assert.deepEqual(loaded.textMetrics.get("text"),{width:55.5,height:24});
 assert.deepEqual([byId("panel").x,byId("panel").y,byId("panel").width,byId("panel").height],[-20.125,-30.375,600.5,400.75]);
 assert.deepEqual(byId("panel").children,["a","line","text"]);assert.deepEqual(byId("line").points,[[0,0],[80.75,30.25]]);
 assert.deepEqual(byId("ink").points,ink.points);assert.deepEqual(byId("ink").pressures,[.2,.8,.3]);assert.deepEqual(byId("arrow").points,[[0,0],[80.25,30.25]]);
 const remapped=parseNativeDocument(native,["a","g","panel"]);assert.ok(remapped.remapped>=3);
 for(const operation of [{type:"add_shape",id:"x",kind:"rectangle",x:.5,y:0,width:100,height:100},{type:"add_text",id:"x",x:.5,y:0,text:"X"},{type:"add_line",id:"x",points:[[0,0],[100.5,30]]},{type:"add_freehand",id:"x",points:[[0,0],[10.5,20]]},{type:"add_frame",id:"x",name:"X",x:.5,y:0,width:100,height:100,ids:[]},{type:"set_label",id:"x",label:"X",labelStyle:{fontSize:18.5}}])assert.equal(drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"integer-live",operations:[operation]}).success,false);

 for(const [id,patch] of [["a",{width:63.9}],["text",{x:10000.1}],["line",{points:[[0,0],[0,0]]}],["line",{width:999}],["line",{x:Infinity}],["a",{roundness:{type:3,value:-99}}],["ink",{pressures:[.1,.2]}],["arrow",{points:[[.2,.5],[79.75,29.75]]}],["panel",{width:63.9}],["labelA",{fontSize:64.1}],["text",{fontSize:64.1}],["text",{autoResize:false,width:100}]]){
  const invalid=structuredClone(native);Object.assign(invalid.elements.find(e=>e.id===id),patch);assert.throws(()=>parseNativeDocument(invalid),undefined,String(id));
 }
});
