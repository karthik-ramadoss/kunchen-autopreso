import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch,requiredTextMetrics} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const seed=[
 {type:"add_box",id:"box",label:"Box",x:0,y:0,width:160,height:100},
 {type:"add_text",id:"caption",x:200,y:200,text:"Mixed caption",typography:{fontSize:20,fontFamily:2,textAlign:"right"}},
 {type:"group",groupId:"mixed",ids:["box","caption"]}
];
const op={type:"scale_group",groupId:"mixed",factor:1.5};
const current={width:120,height:24},prospective={width:179,height:36};
const measured=new Map([["caption",{...current,prospective}]]);
test("group scaling maps measured text centers through the shared pivot and uses actual prospective dimensions",()=>{
 const initial=applyDotsDrawingBatch([],seed),before=structuredClone(initial);
 assert.deepEqual(requiredTextMetrics(initial,[op]),["caption"]);
 assert.throws(()=>applyDotsDrawingBatch(initial,[op]),/text/i);
 assert.throws(()=>applyDotsDrawingBatch(initial,[op],new Map([["caption",current]])),/prospective/i);
 const scaled=applyDotsDrawingBatch(initial,[op],measured),b=scaled.find(e=>e.id==="box"),t=scaled.find(e=>e.id==="caption");
 // Old group bounds x=0..320,y=0..224, center (160,112).
 assert.deepEqual([b.x,b.y,b.width,b.height],[-80,-56,240,150]);
 const oldCenter=[260,212],newCenter=[310,262];
 assert.equal(t.x+prospective.width/2,newCenter[0]);
 assert.equal(t.y+prospective.height/2,newCenter[1]);
 assert.equal(t.fontSize,30);assert.equal(t.textAlign,"right");
 assert.ok(!Object.hasOwn(t,"width")&&!Object.hasOwn(t,"height"));
 assert.deepEqual(initial,before);
 assert.throws(()=>applyDotsDrawingBatch(initial,[{...op,factor:3.5}],measured));
 assert.throws(()=>applyDotsDrawingBatch(initial,[{...op,factor:1.125}],measured),/integer/i);
});
test("prospective group scale requires separately observed target dimensions and publishes only new receipt dimensions",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const seen=(predicate)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected scale observation"));},1800);function listener(raw){const m=JSON.parse(String(raw));if(predicate(m)){clearTimeout(timer);ws.off("message",listener);resolve(m);}}ws.on("message",listener);});
 const report=(m,metrics)=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics}));
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);assert.equal((await batch(0,"seed",seed)).status,200);const before=await get();
  let observation=seen(m=>m.type==="drawing-text:measure"),pending=batch(1,"missing", [op]);let m=await observation;
  assert.deepEqual(m.ids,["caption"]);assert.deepEqual(m.prospective,[{id:"caption",fontSize:30,fontFamily:2,text:"Mixed caption",textAlign:"right"}]);
  report(m,[{id:"caption",...current}]);assert.equal((await pending).status,409);assert.deepEqual(await get(),before);
  observation=seen(m=>m.type==="drawing-text:measure");pending=batch(1,"unbounded",[op]);m=await observation;
  report(m,[{id:"caption",...current,prospective:{width:100000,height:36}}]);assert.equal((await pending).status,409);assert.deepEqual(await get(),before);
  observation=seen(m=>m.type==="drawing-text:measure");pending=batch(1,"scale",[op]);m=await observation;
  const update=seen(m=>m.type==="whiteboard:update"&&m.revision===2);report(m,[{id:"caption",...current,prospective}]);assert.equal((await pending).status,200);
  assert.deepEqual((await update).measuredText,[{id:"caption",...prospective}]);assert.equal((await get()).elements.find(e=>e.id==="caption").fontSize,30);
  assert.equal((await batch(1,"scale",[op])).status,200);assert.equal((await get()).revision,2);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("scaling a shape group with external text endpoint requests current dimensions without prospective text resize",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,b)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...b})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const see=predicate=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected measurement"));},1800);function listener(raw){const m=JSON.parse(String(raw));if(predicate(m)){clearTimeout(timer);ws.off("message",listener);resolve(m);}}ws.on("message",listener);});
 const report=m=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics:[{id:"external",width:100,height:24}]}));
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await batch(0,"seed-external",[{type:"add_shape",kind:"rectangle",id:"a",x:0,y:0,width:160,height:100},{type:"add_shape",kind:"rectangle",id:"b",x:300,y:200,width:160,height:100},{type:"group",groupId:"shapeGroup",ids:["a","b"]},{type:"add_text",id:"external",x:900,y:100,text:"External endpoint",typography:{fontSize:20}}])).status,200);
  let seen=see(m=>m.type==="drawing-text:measure"),pending=batch(1,"connect-external",[{type:"connect",id:"edge",from:"a",to:"external"}]),m=await seen;assert.deepEqual(m.ids,["external"]);report(m);assert.equal((await pending).status,200);
  seen=see(m=>m.type==="drawing-text:measure");pending=batch(2,"scale-external",[{type:"scale_group",groupId:"shapeGroup",factor:1.2}]);m=await seen;assert.deepEqual(m.ids,["external"]);assert.equal(m.prospective,undefined);
  const update=see(m=>m.type==="whiteboard:update"&&m.revision===3);report(m);assert.equal((await pending).status,200);assert.deepEqual((await update).measuredText,[{id:"external",width:100,height:24}]);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
