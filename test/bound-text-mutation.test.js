import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch,requiredTextMetrics} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";

const dims=(width,height,prospective)=>({width,height,...(prospective?{prospective}:{})});
const op=(type,fields)=>({type,...fields});
const raw=()=>applyDotsDrawingBatch([],[
  op("add_text",{id:"a",x:0,y:0,text:"A",typography:{fontFamily:5,fontSize:20}}),
  op("add_text",{id:"b",x:400,y:100,text:"B",typography:{fontFamily:5,fontSize:20}}),
  op("add_shape",{kind:"rectangle",id:"box",x:0,y:180,width:120,height:100})
]);
const bind=elements=>applyDotsDrawingBatch(elements,[op("connect",{id:"edge",from:"a",to:"b"})],new Map([["a",dims(15,25)],["b",dims(15,25)]]));
const edge=elements=>elements.find(e=>e.id==="edge");

test("bound content, font and width edits require prospective native dimensions and preserve other endpoint",()=>{
 const scene=bind(raw()),change=op("set_text",{id:"a",text:"Longer text",typography:{fontSize:22,fontFamily:2,textAlign:"center"}});
 assert.deepEqual(new Set(requiredTextMetrics(scene,[change])),new Set(["a","b"]));
 const current=new Map([["a",dims(15,25)],["b",dims(15,25)]]);
 assert.throws(()=>applyDotsDrawingBatch(scene,[change],current),/prospective|dimensions/i);
 const observed=new Map([["a",dims(15,25,{width:120,height:27.5})],["b",dims(15,25)]]);
 assert.throws(()=>applyDotsDrawingBatch(scene,[change],new Map([["a",dims(16,25,{width:120,height:27.5})],["b",dims(15,25)]])),/Current native text endpoint dimensions/);
 const changed=applyDotsDrawingBatch(scene,[change],observed);
 assert.deepEqual(edge(changed).textEndpointDimensions,{a:{width:120,height:27.5},b:{width:15,height:25}});
 assert.notDeepEqual(edge(changed).points,edge(scene).points);
 const sized=applyDotsDrawingBatch(changed,[op("resize_text",{id:"a",fontSize:24})],new Map([["a",dims(120,27.5,{width:135,height:30})],["b",dims(15,25)]]));
 assert.equal(edge(sized).textEndpointDimensions.a.width,135);
 const wrap=op("resize_text_width",{id:"b",width:120}),layouts=new Map([["b",{id:"b",width:120,height:25,wrappedText:"B"}]]);
 const fixed=applyDotsDrawingBatch(sized,[wrap],new Map([["a",dims(135,30)],["b",dims(15,25)]]),layouts);
 assert.deepEqual(edge(fixed).textEndpointDimensions.b,{width:120,height:25});
 assert.equal(fixed.find(e=>e.id==="b").fixedWidth,120);
 const locked=applyDotsDrawingBatch(scene,[op("set_lock",{ids:["edge"],locked:true})]);
 assert.throws(()=>applyDotsDrawingBatch(locked,[change],observed),/lock/i);
 assert.deepEqual(scene,bind(raw()));
});

test("mixed text group scale rebuilds changed internal endpoint and preserves measured external endpoint",()=>{
 let scene=bind(raw());
 scene=applyDotsDrawingBatch(scene,[op("group",{groupId:"g",ids:["a","box"]})]);
 const scale=op("scale_group",{groupId:"g",factor:1.2});
 const actual=new Map([["a",dims(15,25,{width:19,height:30})],["b",dims(15,25)]]);
 const result=applyDotsDrawingBatch(scene,[scale],actual);
 assert.deepEqual(edge(result).textEndpointDimensions,{a:{width:19,height:30},b:{width:15,height:25}});
 assert.equal(result.find(e=>e.id==="a").fontSize,24);
 assert.deepEqual(result.find(e=>e.id==="b"),scene.find(e=>e.id==="b"));
 assert.throws(()=>applyDotsDrawingBatch(scene,[scale],new Map([["a",dims(15,25)],["b",dims(15,25)]])),/prospective|dimensions/i);
});

test("bound mutation requests exact server-derived candidate text and admits only correlated complete metrics",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true}),{ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const next=()=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ws.off("message",listen);reject(new Error("No current measurement"));},2200);
  function listen(raw){const m=JSON.parse(String(raw));if(m.type==="drawing-text:measure"){clearTimeout(timer);ws.off("message",listen);resolve(m);}}
  ws.on("message",listen);
 });
 const report=(m,metrics)=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics}));
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await batch(0,"seed",[
    op("add_text",{id:"a",x:0,y:0,text:"A",typography:{fontSize:20,fontFamily:5}}),
    op("add_text",{id:"b",x:400,y:100,text:"B",typography:{fontSize:20,fontFamily:5}})
  ])).status,200);
  const current=[{id:"a",width:15,height:25},{id:"b",width:15,height:25}];
  let seen=next(),pending=batch(1,"connect",[op("connect",{id:"edge",from:"a",to:"b"})]),m=await seen;
  report(m,current);assert.equal((await pending).status,200);
  const original=await get(),operation=op("set_text",{id:"a",text:"Longer text",typography:{fontSize:22,fontFamily:2,textAlign:"center"}});
  seen=next();pending=batch(2,"missing",[operation]);m=await seen;
  assert.deepEqual(m.ids,["a","b"]);assert.deepEqual(m.prospective,[{id:"a",text:"Longer text",fontSize:22,fontFamily:2,textAlign:"center"}]);
  report(m,current);assert.equal((await pending).status,409);assert.deepEqual(await get(),original);
  seen=next();pending=batch(2,"invalid",[operation]);m=await seen;report(m,[{...current[0],prospective:{width:10000,height:27.5}},current[1]]);assert.equal((await pending).status,409);assert.deepEqual(await get(),original);
  seen=next();pending=batch(2,"accepted",[operation]);m=await seen;report(m,[{...current[0],prospective:{width:120,height:27.5}},current[1]]);assert.equal((await pending).status,200);
  assert.deepEqual((await get()).elements.find(e=>e.id==="edge").textEndpointDimensions,{a:{width:120,height:27.5},b:{width:15,height:25}});
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
