import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch} from "../src/dots-drawing.js";
import {fixedTextLayoutRequests} from "../src/fixed-text-layout.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const create={type:"add_text",id:"text",x:200,y:200,text:"Alpha beta gamma delta",fixedWidth:120,typography:{fontFamily:5,fontSize:20}};
const measured={id:"text",width:120,height:50,wrappedText:"Alpha beta\ngamma delta"};
const target={id:"text",width:180,height:75,wrappedText:"Alpha beta\ngamma delta"};
const box={type:"add_box",id:"box",label:"Shape",x:0,y:0,width:160,height:100};
const group={type:"group",groupId:"g",ids:["box","text"]};
const scale={type:"scale_group",groupId:"g",factor:1.5};
test("fixed group scales the authoritative native center, exact integer width/font and newly observed wrap",()=>{
 const text=applyDotsDrawingBatch([], [create],undefined,new Map([["text",measured]]));
 const before=applyDotsDrawingBatch(text,[box,group]),metrics=new Map([["text",{width:120,height:50}]]);
 assert.deepEqual(fixedTextLayoutRequests(before,[scale]),[{id:"text",text:create.text,fixedWidth:180,fontFamily:5,fontSize:30}]);
 assert.throws(()=>applyDotsDrawingBatch(before,[scale],metrics),/fixed-width/i);
 const scaled=applyDotsDrawingBatch(before,[scale],metrics,new Map([["text",target]])),t=scaled.find(e=>e.id==="text"),b=scaled.find(e=>e.id==="box");
 // Old group bounds [0,320]×[0,250], pivot (160,125).
 assert.deepEqual([t.x,t.y,t.fixedWidth,t.fontSize,t.wrappedText],[220,237.5,180,30,target.wrappedText]);
 assert.deepEqual([b.x,b.y,b.width,b.height,b.label.fontSize],[-80,-62.5,240,150,27]);
 assert.throws(()=>applyDotsDrawingBatch(before,[{...scale,factor:1.125}],metrics,new Map([["text",target]])));
 assert.equal(before.find(e=>e.id==="text").fixedWidth,120);
});
test("fixed group request has current dimensions plus separately measured candidate wrap",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const seen=(predicate)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("Expected group wrap observation"));},2000);function listener(raw){const m=JSON.parse(String(raw));if(predicate(m)){clearTimeout(timer);ws.off("message",listener);resolve(m);}}ws.on("message",listener);});
 const report=(m,metrics,layouts)=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics,layouts}));
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  let observation=seen(m=>m.type==="drawing-text:measure"),pending=batch(0,"create",[create]),m=await observation;
  report(m,[],[measured]);assert.equal((await pending).status,200);
  assert.equal((await batch(1,"group",[box,group])).status,200);const before=await get();
  observation=seen(m=>m.type==="drawing-text:measure");pending=batch(2,"bad",[scale]);m=await observation;
  assert.deepEqual(m.ids,["text"]);assert.deepEqual(m.layouts,[{id:"text",text:create.text,fixedWidth:180,fontSize:30,fontFamily:5}]);assert.equal(m.prospective,undefined);
  report(m,[{id:"text",width:120,height:50}],[]);assert.equal((await pending).status,409);assert.deepEqual(await get(),before);
  observation=seen(m=>m.type==="drawing-text:measure");pending=batch(2,"scale",[scale]);m=await observation;
  const update=seen(m=>m.type==="whiteboard:update"&&m.revision===3);report(m,[{id:"text",width:120,height:50}],[target]);assert.equal((await pending).status,200);
  assert.deepEqual((await update).measuredText,[{id:"text",width:180,height:75}]);assert.equal((await get()).elements.find(e=>e.id==="text").fixedWidth,180);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("integrated mixed selection preserves fixed-width measured reflow",()=>{
 const text=applyDotsDrawingBatch([], [create],undefined,new Map([["text",measured]]));
 const before=applyDotsDrawingBatch(text,[box,group,{...box,id:"other",x:500}]);
 const op={type:"scale_selection",ids:["box","text","other"],factor:1.5};
 assert.deepEqual(fixedTextLayoutRequests(before,[op]),[{id:"text",text:create.text,fixedWidth:180,fontFamily:5,fontSize:30}]);
 const result=applyDotsDrawingBatch(before,[op],new Map([["text",{width:120,height:50}]]),new Map([["text",target]]));
 const after=result.find(e=>e.id==="text");assert.equal(after.fixedWidth,180);assert.equal(after.fontSize,30);assert.deepEqual(after.groupIds,["g"]);
 assert.equal(before.find(e=>e.id==="text").fixedWidth,120);
});
