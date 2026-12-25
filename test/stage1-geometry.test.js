import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const find=(scene,id)=>scene.find(e=>e.id===id);
const shape=(id,x,y,kind="rectangle")=>({type:"add_shape",id,kind,x,y,width:160,height:100,label:id});
const safe=(operations)=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"geometry",operations});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6, a+" != "+b);

test("bounded geometry operation language, explicit IDs and no hidden selection",()=>{
  const good=[{type:"rotate",id:"a",degrees:90},{type:"flip",ids:["a","b"],axis:"horizontal"},
    {type:"resize",id:"path",width:200,height:100},{type:"resize_text",id:"t",fontSize:30},
    {type:"delete",ids:["a"],cascade:true},{type:"duplicate",items:[{id:"a",newId:"copy-a"}],dx:0,dy:400},
    {type:"align",ids:["a","b"],mode:"left"},{type:"distribute",ids:["a","b","c"],axis:"horizontal"}];
  assert.equal(safe(good).success,true);
  for(const bad of [{...good[0],degrees:Infinity},{...good[0],angle:1},{...good[1],ids:["a","a"]},
    {...good[4],ids:[]},{...good[5],items:[{id:"a",newId:"a"}]},{...good[5],dx:10001},
    {...good[6],mode:"raw"},{...good[7],ids:["a","b"]}])assert.equal(safe([bad]).success,false);
});
test("rotate bound shape, resize and flip geometry, preserve route and style, readable text size",()=>{
  let scene=applyDotsDrawingBatch([],[shape("a",0,0,"ellipse"),shape("b",420,190,"diamond"),
    {type:"connect",id:"edge",from:"a",to:"b",route:"straight",style:{strokeColor:"#123abc"},heads:{end:"triangle"}},
    {type:"add_line",id:"path",kind:"arrow",points:[[0,500],[100,550]],heads:{end:"bar"}},
    {type:"add_text",id:"t",x:400,y:500,text:"read me"}]);
  const old=structuredClone(scene);
  scene=applyDotsDrawingBatch(scene,[{type:"rotate",id:"a",degrees:45},{type:"resize",id:"b",width:200,height:130},
    {type:"resize",id:"path",width:200,height:100},{type:"flip",ids:["path"],axis:"horizontal"},
    {type:"rotate",id:"path",degrees:90},{type:"resize_text",id:"t",fontSize:30}]);
  assert.equal(find(scene,"a").angle,Math.PI/4);
  assert.equal(find(scene,"b").width,200);
  assert.notDeepEqual(find(scene,"edge").points,find(old,"edge").points);
  assert.deepEqual([find(scene,"edge").start.id,find(scene,"edge").end.id],["a","b"]);
  assert.equal(find(scene,"edge").strokeColor,"#123abc");
  assert.equal(find(scene,"edge").endArrowhead,"triangle");
  close(find(scene,"path").width,100);close(find(scene,"path").height,200);
  assert.equal(find(scene,"path").endArrowhead,"bar");
  assert.equal(find(scene,"t").fontSize,30);
  assert.deepEqual(old.find(e=>e.id==="a").angle,undefined);
  const snapshot=structuredClone(scene);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"rotate",id:"a",degrees:20},{type:"resize",id:"b",width:1,height:100}]),/dimensions/i);
  assert.deepEqual(scene,snapshot);
});
test("duplicate internal references explicitly; delete cascade explicit and atomic",()=>{
  let scene=applyDotsDrawingBatch([],[shape("a",0,0),shape("b",400,0),{type:"connect",id:"edge",from:"a",to:"b",route:"elbow"}]);
  const snapshot=structuredClone(scene);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"duplicate",items:[{id:"edge",newId:"x"}],dx:0,dy:300}]),/endpoint/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"delete",ids:["a"]}]),/connector/i);
  assert.deepEqual(scene,snapshot);
  scene=applyDotsDrawingBatch(scene,[{type:"duplicate",items:[{id:"a",newId:"a2"},{id:"b",newId:"b2"},{id:"edge",newId:"edge2"}],dx:0,dy:300}]);
  assert.equal(scene.length,6);assert.deepEqual([find(scene,"edge2").start.id,find(scene,"edge2").end.id],["a2","b2"]);assert.equal(find(scene,"edge2").elbowed,true);
  assert.equal(find(scene,"a2").label.id,"__label_a2");
  scene=applyDotsDrawingBatch(scene,[{type:"delete",ids:["a2"],cascade:true}]);
  assert.equal(scene.length,4);assert.equal(find(scene,"a2"),undefined);assert.equal(find(scene,"edge2"),undefined);assert.ok(find(scene,"edge"));
});
test("deterministic align/distribute and collective flip use explicit selection, no partial mutation",()=>{
  let scene=applyDotsDrawingBatch([],[shape("a",20,0),shape("b",100,300),shape("c",40,700)]);
  scene=applyDotsDrawingBatch(scene,[{type:"align",ids:["a","b","c"],mode:"left"},{type:"distribute",ids:["a","b","c"],axis:"vertical"}]);
  assert.deepEqual(scene.map(e=>e.x),[20,20,20]);
  assert.deepEqual(scene.map(e=>e.y),[0,350,700]);
  scene=applyDotsDrawingBatch(scene,[{type:"flip",ids:["a","b","c"],axis:"vertical"}]);
  assert.deepEqual(scene.map(e=>e.y),[700,350,0]);
  assert.equal(find(scene,"a").label.text,"a");
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align",ids:["a","b","c"],mode:"top"}]),/distinct/i);
  assert.deepEqual(scene.map(e=>e.y),[700,350,0]);
});

test("geometry authority rejects invalid duplicate/delete mixed batch without scene or revision mutation",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  try {
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    const first=await post("/api/preso/drawing",{revision:0,requestId:"initial",operations:[shape("a",0,0),shape("b",400,0),{type:"connect",id:"edge",from:"a",to:"b"}]});
    assert.equal(first.status,200);
    const snapshot=structuredClone(state.elements);
    const invalid=await post("/api/preso/drawing",{revision:1,requestId:"invalid",operations:[{type:"delete",ids:["a"],cascade:true},{type:"duplicate",items:[{id:"missing",newId:"copy"}],dx:0,dy:300}]});
    assert.equal(invalid.status,400);assert.deepEqual(state.elements,snapshot);
    assert.equal((await (await fetch(url+"/api/preso/drawing")).json()).revision,1);
    const good={revision:1,requestId:"good",operations:[{type:"duplicate",items:[{id:"a",newId:"a2"},{id:"b",newId:"b2"},{id:"edge",newId:"edge2"}],dx:0,dy:300}]};
    assert.equal((await (await post("/api/preso/drawing",good)).json()).revision,2);
    assert.equal((await (await post("/api/preso/drawing",good)).json()).duplicate,true);
    assert.equal(state.elements.length,6);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("path resize preserves zero-axis intent and rejects boundary/segment collapse atomically",()=>{
  const scene=applyDotsDrawingBatch([],[{type:"add_line",id:"line",kind:"line",points:[[0,0],[100,0]]},{type:"add_text",id:"caption",x:9900,y:9800,text:"A"}]);
  const changed=applyDotsDrawingBatch(scene,[{type:"resize",id:"line",width:200,height:0}]);
  assert.deepEqual(find(changed,"line").points,[[0,0],[200,0]]);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"resize",id:"line",width:200,height:100}]),/axis/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"resize",id:"line",width:0,height:0}]),/collapse|axis/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"move",id:"line",x:9950,y:0}]),/bounds/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"resize_text",id:"caption",fontSize:64},{type:"rotate",id:"caption",degrees:90},{type:"move",id:"caption",x:9990,y:9990}]),/bounds/i);
  assert.equal(find(scene,"line").width,100);assert.equal(find(scene,"caption").fontSize,20);
});
