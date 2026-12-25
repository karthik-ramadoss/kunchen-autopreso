import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply,requiredTextMetrics,prospectiveTextRequests} from "../src/dots-drawing.js";
const note=(id,x,y=0)=>({type:"add_text",id,x,y,text:"Native endpoint",typography:{fontFamily:2,fontSize:20,textAlign:"center"}});
const box=(id,x,y=0)=>({type:"add_box",id,x,y,width:180,height:90,label:id});
const connect={type:"connect",id:"edge",from:"note",to:"box"};
const current=new Map([["note",{width:140,height:25}]]);
const dup={type:"duplicate",items:[{id:"note",newId:"note2"},{id:"box",newId:"box2"},{id:"edge",newId:"edge2"}],dx:0,dy:400};
const cloneMetrics=new Map([["note",{width:140,height:25,prospective:{cloneId:"note2",width:140,height:25}}]]);
test("duplicate bound standalone endpoint requires fresh current and exact remapped native clone observation",()=>{
 let scene=apply([],[note("note",0),box("box",400)]);scene=apply(scene,[connect],current);
 scene=apply(scene,[{type:"set_label",id:"edge",label:"Reference",labelStyle:{fontSize:18,strokeColor:"#335588"}}]);
 assert.deepEqual(requiredTextMetrics(scene,[dup]),["note"]);
 const [request]=prospectiveTextRequests(scene,[dup]);assert.deepEqual([request.id,request.cloneId,request.x,request.y],["note","note2",0,400]);
 assert.throws(()=>apply(scene,[dup]),/measurement|measured/);
 assert.throws(()=>apply(scene,[dup],new Map([["note",{width:141,height:25,prospective:{cloneId:"note2",width:140,height:25}}]])),/do not agree|disagree|agree/);
 const copied=apply(scene,[dup],cloneMetrics),edge=copied.find(e=>e.id==="edge2");
 assert.deepEqual([edge.start.id,edge.end.id],["note2","box2"]);assert.deepEqual(edge.textEndpointDimensions,{note2:{width:140,height:25}});
 assert.equal(edge.label.id,"__label_edge2");assert.equal(edge.label.text,"Reference");
 assert.equal(copied.find(e=>e.id==="note2").text,"Native endpoint");assert.equal(copied.find(e=>e.id==="note2").fontFamily,2);
});
test("whole structure copy clones only complete internal connectors and keeps original text and source label IDs",()=>{
 const fixed={type:"text",id:"fixed",x:450,y:0,text:"Fixed endpoint text",fontSize:20,fontFamily:2,textAlign:"left",fixedWidth:110,wrappedText:"Fixed\nendpoint text"};
 let scene=[{type:"text",id:"note",x:0,y:0,text:"Native endpoint",fontSize:20,fontFamily:2,textAlign:"center"},fixed];
 scene=apply(scene,[box("external",950)]);
 const dims=new Map([["note",{width:140,height:25}],["fixed",{width:110,height:50}]]);
 scene=apply(scene,[{type:"connect",id:"edge",from:"note",to:"fixed"}],dims);
 scene=apply(scene,[{type:"connect",id:"outside",from:"fixed",to:"external"}],dims);
 scene=apply(scene,[note("edgeNote",0,200),{type:"bind_text",id:"edge",textId:"edgeNote"},{type:"group",ids:["note","fixed"],groupId:"g"},{type:"add_frame",id:"frame",x:-40,y:-40,width:700,height:200,name:"Source",ids:["note","fixed"]}]);
 const operation={type:"duplicate_structure",items:["note","fixed","edge","frame"].map(id=>({id,newId:"copy_"+id})),groups:[{id:"g",newId:"copy_g"}],dx:0,dy:500};
 const observations=new Map([["note",{width:140,height:25,prospective:{width:140,height:25,cloneId:"copy_note"}}],["fixed",{width:110,height:50,prospective:{width:110,height:50,cloneId:"copy_fixed"}}]]);
 const before=structuredClone(scene);const copy=apply(scene,[operation],observations);
 assert.deepEqual(scene,before);assert.deepEqual(copy.find(e=>e.id==="copy_fixed").wrappedText,fixed.wrappedText);
 assert.deepEqual(copy.find(e=>e.id==="copy_frame").children,["copy_note","copy_fixed"]);
 assert.deepEqual(copy.find(e=>e.id==="copy_fixed").groupIds,["copy_g"]);
 assert.equal(copy.find(e=>e.id==="copy_edge").frameId,"copy_frame");
 assert.equal(copy.find(e=>e.id==="edge").label.id,"edgeNote");assert.equal(copy.find(e=>e.id==="copy_edge").label.id,"__label_copy_edge");
 assert.equal(copy.find(e=>e.id==="copy_outside"),undefined);assert.equal(copy.find(e=>e.id==="outside").start.id,"fixed");
 assert.throws(()=>apply(scene,[{...operation,items:operation.items.filter(i=>i.id!=="edge")}],observations),/every internal connector/);
 assert.throws(()=>apply(scene,[{...operation,items:operation.items.filter(i=>i.id!=="fixed")}],observations),/both endpoints|whole group/);
 const wrong=new Map(observations);wrong.set("fixed",{width:110,height:50,prospective:{width:110,height:52,cloneId:"copy_fixed"}});
 assert.throws(()=>apply(scene,[operation],wrong),/clone measurements/);
 const locked=apply(scene,[{type:"set_lock",ids:["frame"],locked:true}]);assert.throws(()=>apply(locked,[operation],observations),/locked/);
});
test("duplicating only a previously bound standalone text observes the clone without copying its outside edge",()=>{
 let scene=apply([],[note("note",0),box("box",400)]);scene=apply(scene,[connect],current);
 const operation={type:"duplicate",items:[{id:"note",newId:"note2"}],dx:0,dy:400};
 assert.deepEqual(requiredTextMetrics(scene,[operation]),["note"]);
 const copy=apply(scene,[operation],cloneMetrics);
 assert.equal(copy.find(e=>e.id==="note2").text,"Native endpoint");
 assert.equal(copy.filter(e=>e.type==="arrow").length,1);
 assert.equal(copy.find(e=>e.id==="edge").start.id,"note");
 const wrong=new Map([["note",{width:140,height:25,prospective:{cloneId:"alien",width:140,height:25}}]]);
 assert.throws(()=>apply(scene,[operation],wrong),/remapped native clone measurements/);
});
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
test("clone measurement handshake rejects substituted destination or dimensions before any revision mutation",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true}),{ws,proof}=await connectManualFixture(url);
 const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const next=()=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ws.off("message",listen);reject(new Error("No native measurement"));},2200);
  function listen(raw){const m=JSON.parse(String(raw));if(m.type==="drawing-text:measure"){clearTimeout(timer);ws.off("message",listen);resolve(m);}}ws.on("message",listen);
 });
 const report=(m,metrics)=>ws.send(JSON.stringify({type:"drawing-text:measured",generation:m.generation,sessionId:m.sessionId,revision:m.revision,requestId:m.requestId,measureId:m.measureId,metrics}));
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await batch(0,"seed",[note("note",0),box("box",400)])).status,200);
  let seen=next(),pending=batch(1,"connect",[connect]),m=await seen;report(m,[{id:"note",width:140,height:25}]);assert.equal((await pending).status,200);
  const before=await get();
  for(const [rid,cloneId,w] of [["wrong-id","wrong",140],["wrong-size","note2",142]]){
   seen=next();pending=batch(2,rid,[dup]);m=await seen;
   assert.deepEqual(m.prospective,[{id:"note",text:"Native endpoint",fontSize:20,fontFamily:2,textAlign:"center",cloneId:"note2",x:0,y:400}]);
   report(m,[{id:"note",width:140,height:25,prospective:{cloneId,width:w,height:25}}]);
   assert.equal((await pending).status,409);assert.deepEqual(await get(),before);
  }
  seen=next();pending=batch(2,"good",[dup]);m=await seen;report(m,[{id:"note",width:140,height:25,prospective:{cloneId:"note2",width:140,height:25}}]);
  assert.equal((await pending).status,200);assert.deepEqual((await get()).elements.find(e=>e.id==="edge2").textEndpointDimensions,{note2:{width:140,height:25}});
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
