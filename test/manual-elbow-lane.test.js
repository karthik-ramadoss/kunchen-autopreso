import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
import {inspectNativeDrawing} from "../public/native-drawing-receipt.js";
import {projectNativeDrawing} from "../public/native-drawing-projection.js";
const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:80});
const connect=(route="elbow")=>({type:"connect",id:"edge",from:"a",to:"b",route,style:{strokeColor:"#123abc"},heads:{end:"triangle"}});
const set=(coordinate,axis="vertical",id="edge")=>({type:"set_elbow_lane",id,axis,coordinate});
const release=(id="edge")=>({type:"release_elbow_lane",id});
const edge=(scene,id="edge")=>scene.find(e=>e.id===id);
const seed=(x=500,y=200)=>applyDotsDrawingBatch([],[box("a",0,0),box("b",x,y),connect()]);
function assertLane(e,axis,c){
 assert.deepEqual(e.manualLane,{axis,coordinate:c});assert.equal(e.points.length,4);
 assert.deepEqual(e.fixedSegments,[{index:2,start:e.points[1],end:e.points[2]}]);
 for(const p of [e.points[1],e.points[2]])assert.equal(axis==="vertical"?e.x+p[0]:e.y+p[1],c);
 assert.equal(e.strokeColor,"#123abc");assert.equal(e.endArrowhead,"triangle");
}
test("manual elbow lane typed input is narrow and validates both axes",()=>{
 const identity={generation:randomUUID(),connectionId:randomUUID(),sessionId:0,revision:0,requestId:"lane"};
 const valid=op=>drawingBatchSchema.safeParse({...identity,operations:[op]}).success;
 assert.equal(valid(set(300)),true);assert.equal(valid(set(250,"horizontal")),true);assert.equal(valid(release()),true);
 for(const op of [set(0.5),set(10001),set(300,"diagonal"),{...set(300),fixedSegments:[]},{...set(300),points:[[0,0]]},{...release(),coordinate:0}])assert.equal(valid(op),false);
});
test("one fixed lane stays absolute through compatible endpoint edits and explicitly translates only with duplicate",()=>{
 let s=seed();s=applyDotsDrawingBatch(s,[set(300)]);assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[{type:"move",id:"b",x:560,y:240},{type:"resize",id:"a",width:200,height:100}]);assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[{type:"rotate",id:"b",degrees:15}]);assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[{type:"route_connector",id:"edge",route:"elbow"}]);assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[{type:"duplicate",items:[{id:"a",newId:"aa"},{id:"b",newId:"bb"},{id:"edge",newId:"ee"}],dx:100,dy:600}]);
 assertLane(edge(s,"ee"),"vertical",400);assert.deepEqual(edge(s,"ee").start,{id:"aa"});assert.deepEqual(edge(s,"ee").end,{id:"bb"});
 assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[{type:"group",groupId:"endpoints",ids:["a","b"]},{type:"move_group",groupId:"endpoints",dx:20,dy:30}]);assertLane(edge(s),"vertical",300);
 s=applyDotsDrawingBatch(s,[release()]);assert.equal(edge(s).manualLane,undefined);assert.deepEqual(edge(s).fixedSegments,[]);
 s=applyDotsDrawingBatch(s,[{type:"route_connector",id:"edge",route:"straight"}]);assert.equal(edge(s).elbowed??false,false);
 const h=applyDotsDrawingBatch(seed(120,500),[set(280,"horizontal")]);assertLane(edge(h),"horizontal",280);
 const negative=applyDotsDrawingBatch(seed(-500,200),[set(-140)]);assertLane(edge(negative),"vertical",-140);
});
test("incompatible, locked and invalid lanes reject atomically without silently releasing",()=>{
 const s=applyDotsDrawingBatch(seed(),[set(300)]),before=structuredClone(s);
 for(const ops of [
  [set(300,"horizontal")],[set(185)],[set(495)],
  [{type:"move",id:"b",x:260,y:600}],
  [{type:"move",id:"b",x:500,y:0}],
  [{type:"route_connector",id:"edge",route:"straight"}],
  [{type:"duplicate",items:[{id:"edge",newId:"copy"}],dx:10,dy:10}],
  [{type:"set_lock",ids:["edge"],locked:true},set(320)],
  [{type:"set_lock",ids:["edge"],locked:true},release()]
 ]){assert.throws(()=>applyDotsDrawingBatch(s,ops));assert.deepEqual(s,before);}
 assert.throws(()=>applyDotsDrawingBatch(seed(500,0),[set(300)]),/four|lane|compatible/i);
 const straight=applyDotsDrawingBatch([],[box("a",0,0),box("b",500,200),connect("straight")]);
 assert.throws(()=>applyDotsDrawingBatch(straight,[set(300)]),/elbow/i);
 const framed=applyDotsDrawingBatch(seed(),[{type:"add_frame",id:"f",name:"Panel",x:-50,y:-50,width:800,height:450,ids:["a","b"]},{type:"set_lock",ids:["f"],locked:true}]);
 assert.equal(edge(framed).frameId,"f");assert.throws(()=>applyDotsDrawingBatch(framed,[set(300)]),/locked/i);

});
test("manual lane native receipt requires actual interior fixed segment and path, not just orthogonal binding",()=>{
 const s=applyDotsDrawingBatch(seed(),[set(300)]);
 const n=s.map((e,i)=>({...structuredClone(e),index:"a"+i,...(e.type==="rectangle"?{boundElements:[{type:"arrow",id:"edge"}]}:{startBinding:{elementId:"a",fixedPoint:[1,0.5]},endBinding:{elementId:"b",fixedPoint:[0,0.5]}})}));
 // Use unlabelled native shape elements for the independent receipt seam.
 const semantic=s.map(e=>{const copy={...e};delete copy.label;return copy;});
 for(const e of n)delete e.label;
 assert.equal(inspectNativeDrawing(semantic,n,1).matches,true);
 for(const mutate of [
  e=>{e.fixedSegments=[];},e=>{e.fixedSegments=[null];},e=>{e.fixedSegments[0].index=1;},
  e=>{e.fixedSegments[0].start=[e.fixedSegments[0].start[0]+5,e.fixedSegments[0].start[1]];},
  e=>{e.points[1][0]+=8;e.points[2][0]+=8;},
  e=>{e.startIsSpecial=true;}
 ]){const copy=structuredClone(n);mutate(edge(copy));assert.equal(inspectNativeDrawing(semantic,copy,1).matches,false);}
});
test("lane lifecycle is one revision per edit, undo/redo restores native skeleton and invalid batch is unchanged",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await op(0,"seed",[box("a",0,0),box("b",500,200),connect()])).status,200);
  assert.equal((await op(1,"lane",[set(300)])).status,200);const fixed=await get();assertLane(edge(fixed.elements),"vertical",300);
  assert.equal((await op(2,"bad",[{type:"move",id:"a",x:10,y:10},set(1000)])).status,400);assert.deepEqual(await get(),fixed);
  assert.equal((await op(2,"release",[release()])).status,200);assert.equal(edge((await get()).elements).manualLane,undefined);
  assert.equal((await op(3,"undo",[{type:"undo"}])).status,200);assert.deepEqual((await get()).elements,fixed.elements);
  assert.equal((await op(4,"redo",[{type:"redo"}])).status,200);assert.equal(edge((await get()).elements).manualLane,undefined);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("native fixed-segment constructor input cannot mutate the authoritative semantic path",()=>{
 const semantic=applyDotsDrawingBatch(seed(),[set(300)]),before=structuredClone(semantic);
 const projected=projectNativeDrawing(semantic,skeletons=>{
   const e=edge(skeletons);
   // Simulate native constructor/renderer ownership of the supplied arrays.
   e.fixedSegments[0].start[0]+=20;e.points[1][0]+=20;
   e.start.id="different";
   assert.equal("manualLane" in e,false);
   return skeletons.map((item,index)=>({...item,index:"a"+index}));
 });
 assert.deepEqual(semantic,before);
 assert.notDeepEqual(edge(projected).fixedSegments,edge(semantic).fixedSegments);
 assert.notDeepEqual(edge(projected).points,edge(semantic).points);
});
