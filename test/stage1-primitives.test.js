import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const shape=(id,kind,x,y,label)=>({type:"add_shape",id,kind,x,y,width:220,height:120,...(label?{label}:{})});
const find=(scene,id)=>scene.find(e=>e.id===id);
const safe=(operations)=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"stage1",operations});
const style={strokeColor:"#3045aa",backgroundColor:"#abcdef",fillStyle:"solid",strokeStyle:"dashed",strokeWidth:2,roughness:0,opacity:80};

test("typed shape, plain text, polyline, arrow and style primitives reject raw or malformed fields",()=>{
  const valid=[{...shape("a","ellipse",0,0,"Alpha"),style,labelStyle:{fontSize:16,fontFamily:2,textAlign:"center"}},
    {type:"add_text",id:"caption",x:0,y:300,text:"Stand-alone",typography:{fontSize:20,fontFamily:2,strokeColor:"#040404"}},
    {type:"add_line",id:"poly",kind:"line",points:[[0,500],[100,520],[130,540]],style:{strokeStyle:"dotted"}},
    {type:"add_line",id:"arrow",kind:"arrow",points:[[300,500],[400,520]],heads:{start:null,end:"triangle"}},
    {type:"set_style",id:"a",style:{opacity:70}},
    {type:"set_label",id:"a",label:"New",labelStyle:{fontSize:18}},
    {type:"set_text",id:"caption",text:"Updated",typography:{fontFamily:3}},
    {type:"resize",id:"a",width:260,height:140},
    {type:"set_arrowheads",id:"arrow",heads:{start:"circle",end:"arrow"}}];
  assert.equal(safe(valid).success,true);
  for(const invalid of [
    {...valid[0],kind:"image"},{...valid[0],customData:{raw:true}},{...valid[0],style:{strokeColor:"url(x)"}},{...valid[0],style:{opacity:101}},
    {...valid[1],typography:{fontFamily:999}},{...valid[1],text:"a\u0000b"},
    {...valid[2],points:[[0,0],[Infinity,0]]},{...valid[2],points:[[0,0]]},
    {...valid[3],heads:{end:"raw"}},{...valid[4],style:{locked:true}},
    {...valid[7],width:-1}]) assert.equal(safe([invalid]).success,false);
});
test("native shape labels, standalone text and paths persist typed styles and geometry",()=>{
  let scene=applyDotsDrawingBatch([],[{...shape("a","ellipse",0,0,"Alpha"),style,labelStyle:{fontSize:16,fontFamily:2}},
    shape("b","diamond",500,150,"Gate"),{type:"connect",id:"edge",from:"a",to:"b",route:"elbow",style:{strokeColor:"#724abc"},heads:{end:"triangle"}},
    {type:"add_text",id:"caption",x:0,y:400,text:"Stand-alone",typography:{fontSize:20,fontFamily:2,strokeColor:"#040404"}},
    {type:"add_line",id:"poly",kind:"line",points:[[300,500],[350,540],[400,510]],style:{strokeStyle:"dotted"}},
    {type:"add_line",id:"arrow",kind:"arrow",points:[[500,500],[600,550]],heads:{start:"circle",end:"triangle"}}]);
  assert.equal(find(scene,"a").type,"ellipse");
  assert.equal(find(scene,"a").backgroundColor,"#abcdef");
  assert.equal(find(scene,"a").label.fontFamily,2);
  assert.equal(find(scene,"b").type,"diamond");
  assert.equal(find(scene,"caption").type,"text");
  assert.equal(find(scene,"caption").fontSize,20);
  assert.deepEqual(find(scene,"poly").points,[[0,0],[50,40],[100,10]]);
  assert.equal(find(scene,"arrow").endArrowhead,"triangle");
  const old=structuredClone(scene); const oldEdge=structuredClone(find(scene,"edge"));
  scene=applyDotsDrawingBatch(scene,[{type:"resize",id:"a",width:260,height:150},{type:"move",id:"b",x:600,y:220},
     {type:"set_label",id:"a",label:"Revised",labelStyle:{fontSize:14}},
     {type:"set_text",id:"caption",text:"Changed",typography:{fontFamily:3}},
     {type:"set_style",id:"poly",style:{strokeWidth:4,opacity:60}},
     {type:"move",id:"poly",x:350,y:550},{type:"set_arrowheads",id:"edge",heads:{start:"circle",end:"bar"}}]);
  assert.deepEqual(old.find(e=>e.id==="a").width,220);
  assert.equal(find(scene,"a").width,260);
  assert.equal(find(scene,"a").label.text,"Revised");
  assert.equal(find(scene,"caption").text,"Changed");
  assert.equal(find(scene,"poly").x,350);
  assert.equal(find(scene,"poly").strokeWidth,4);
  assert.equal(find(scene,"edge").elbowed,true);
  assert.deepEqual(find(scene,"edge").start,{id:"a"});
  assert.deepEqual(find(scene,"edge").end,{id:"b"});
  assert.equal(find(scene,"edge").strokeColor,"#724abc");
  assert.equal(find(scene,"edge").endArrowhead,"bar");
  assert.notDeepEqual(find(scene,"edge").points,oldEdge.points);
  assert.equal(scene.length,6);
  const unchanged=structuredClone(scene);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"set_style",id:"a",style:{opacity:30}},{type:"resize",id:"missing",width:100,height:100}]),/shape/i);
  assert.deepEqual(scene,unchanged,"mixed invalid batch must not mutate input");
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"move",id:"edge",x:12,y:15}]),/bound connector/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"set_style",id:"caption",style:{fillStyle:"solid"}}]),/style/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"add_line",id:"blank",kind:"line",points:[[0,0],[0,0]]}]),/segment/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"move",id:"poly",x:10000,y:10000}]),/bound/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"resize",id:"a",width:64,height:64}]),/label/i);
});

test("mixed invalid stage1 batch rolls back scene and revision over the existing live drawing interface",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(path,body)=>fetch(url+path,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  try {
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    const valid={revision:0,requestId:"initial",operations:[shape("a","rectangle",0,0,"A")]};
    const initial=await post("/api/preso/drawing",valid);
    assert.equal(initial.status,200); assert.equal((await initial.json()).revision,1);
    const snapshot=structuredClone(state.elements);
    const invalid={revision:1,requestId:"mixed",operations:[{type:"set_style",id:"a",style:{opacity:20}},{type:"resize",id:"absent",width:100,height:100}]};
    assert.equal((await post("/api/preso/drawing",invalid)).status,400);
    assert.deepEqual(state.elements,snapshot);
    assert.equal((await (await fetch(url+"/api/preso/drawing")).json()).revision,1);
    const repaired={revision:1,requestId:"repaired",operations:[{type:"set_style",id:"a",style:{opacity:40}},{type:"resize",id:"a",width:260,height:120}]};
    assert.equal((await (await post("/api/preso/drawing",repaired)).json()).revision,2);
    assert.equal(state.elements[0].opacity,40);assert.equal(state.elements[0].width,260);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
