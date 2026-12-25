import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply} from "../src/dots-drawing.js";
import {parseNativeDocument} from "../src/drawing-document.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const source=(roundness)=>({type:"excalidraw",version:2,source:"synthetic",files:{},elements:[{type:"rectangle",id:"box",x:0,y:0,width:300,height:160,roundness,angle:0,groupIds:[],frameId:null,locked:false,boundElements:[]}]});
test("default and explicit adaptive native radii are preserved exactly",()=>{
 const native=parseNativeDocument(source({type:3}));assert.deepEqual(native.elements[0].roundness,{type:3});
 for(const value of [0,3,24,50,24.5,250])assert.deepEqual(parseNativeDocument(source({type:3,value})).elements[0].roundness,{type:3,value});
 for(const value of [-1,251,Infinity,null,"24"])assert.throws(()=>parseNativeDocument(source({type:3,value})),/radius/);
 for(const roundness of [{type:2,value:24},{type:1,value:24},{type:3,value:24,other:1}])assert.throws(()=>parseNativeDocument(source(roundness)),/radius/);
 const unsupported=source({type:3,value:24});unsupported.elements[0].type="diamond";assert.throws(()=>parseNativeDocument(unsupported),/radius/);

});
test("unsupported radius fails staged document preview without changing current drawing",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);const before=await get();
  const result=await post("/api/preso/document-preview",{revision:0,document:source({type:3,value:-3})});assert.equal(result.status,400);assert.match((await result.json()).error,/radius/);assert.deepEqual(await get(),before);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("typed explicit adaptive radius, copy, duplicate, resize and sharp/default reset preserve intent",()=>{
 const box=(id,x,roundness)=>({type:"add_shape",id,kind:"rectangle",x,y:0,width:160,height:160,style:{roundness}});
 const scene=apply([],[box("box",0,{radius:24}),box("target",400,"round")]);
 assert.deepEqual(scene[0].roundness,{type:3,value:24});
 const next=apply(scene,[{type:"apply_style_from",sourceId:"box",ids:["target"]},{type:"duplicate",items:[{id:"box",newId:"copy"}],dx:800,dy:0},{type:"resize",id:"box",width:64,height:64}]);
 for(const id of ["box","target","copy"])assert.deepEqual(next.find(e=>e.id===id).roundness,{type:3,value:24});
 assert.deepEqual(apply(next,[{type:"resize",id:"box",width:160,height:160}])[0].roundness,{type:3,value:24});
 assert.equal(apply(next,[{type:"set_style",id:"box",style:{roundness:"sharp"}}])[0].roundness,null);
 assert.deepEqual(apply(next,[{type:"set_style",id:"box",style:{roundness:"round"}}])[0].roundness,{type:3});
 for(const kind of ["ellipse","diamond"]){assert.throws(()=>apply(scene,[{...box("unsupported",1000,{radius:24}),kind}]),/radius|Roundness/);}
 assert.throws(()=>apply(scene,[{type:"add_line",id:"line",kind:"arrow",points:[[0,500],[160,500]],style:{roundness:{radius:24}}}]),/radius|Roundness/);
 const bound=apply(scene,[{type:"connect",id:"edge",from:"box",to:"target",route:"elbow"}]);
 assert.throws(()=>apply(bound,[{type:"set_style",id:"edge",style:{roundness:{radius:24}}}]),/radius|Roundness/);
});
test("wrapped native label content mismatch is rejected in staged preview, legitimate boundary wrap retained",async()=>{
 const labelDoc=text=>{const d=source(null);d.elements[0].boundElements=[{id:"note",type:"text"}];return {...d,elements:[...d.elements,{type:"text",id:"note",containerId:"box",x:122,y:55,width:56,height:50,angle:0,groupIds:[],frameId:null,locked:false,text,originalText:"Start Stop",fontFamily:2,fontSize:20,textAlign:"center",verticalAlign:"middle",autoResize:true}]};};
 assert.equal(parseNativeDocument(labelDoc("Start\nStop")).elements[0].label.text,"Start Stop");
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 try{assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);const before=await get();
  for(const text of ["S tartStop","Start\tStop"]){const result=await post("/api/preso/document-preview",{revision:0,document:labelDoc(text)});assert.equal(result.status,400);assert.match((await result.json()).error,/wrapped label text/);assert.deepEqual(await get(),before);}
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
