import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const find=(scene,id)=>scene.find(e=>e.id===id);
const shape=(id,x,y)=>({type:"add_shape",id,kind:"rectangle",x,y,width:160,height:100,label:id});
const stroke={type:"add_freehand",id:"ink",points:[[30,250],[40,260],[70,250]],pressures:[0.2,0.8,0.4],style:{strokeColor:"#aabbcc",strokeWidth:3}};
const group={type:"group",groupId:"pair",ids:["a","b"]};
const frame={type:"add_frame",id:"panel",name:"Panel",x:-20,y:-20,width:700,height:400,ids:["a","b","ink"]};
const safe=operations=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"structure",operations});

test("bounded typed structured drawing requests do not admit renderer/native fields",()=>{
  assert.equal(safe([stroke,group,frame,{type:"set_lock",ids:["a"],locked:true},{type:"set_layer",ids:["a","b"],position:"front"},{type:"move_group",groupId:"pair",dx:0,dy:100},{type:"ungroup",groupId:"pair"},{type:"set_frame_members",id:"panel",ids:[]},{type:"rename_frame",id:"panel",name:"Revised"}]).success,true);
  for(const bad of [{...stroke,pressures:[1]},{...stroke,pressures:[1,2,1]},{...stroke,points:[[0,0],[0,0]]},{...stroke,version:1},{...group,ids:["a","a"]},{...frame,children:["a"]},{...frame,width:0},{type:"set_lock",ids:["a"],locked:"yes"}])assert.equal(safe([bad]).success,false);
});
test("native ink geometry, group nesting, whole-group translation and lock enforcement",()=>{
  let scene=applyDotsDrawingBatch([],[shape("a",0,0),shape("b",400,0),stroke,{type:"connect",id:"edge",from:"a",to:"b",route:"elbow"},group,{type:"group",groupId:"outer",ids:["a","b","ink"]}]);
  assert.deepEqual(find(scene,"a").groupIds,["pair","outer"]);
  assert.deepEqual(find(scene,"ink").groupIds,["outer"]);
  assert.deepEqual(find(scene,"ink").points,[[0,0],[10,10],[40,0]]);
  const snap=structuredClone(scene);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"group",groupId:"partial",ids:["a","ink"]}]),/whole|group/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"move",id:"a",x:0,y:100}]),/group/i);
  assert.deepEqual(scene,snap);
  scene=applyDotsDrawingBatch(scene,[{type:"move_group",groupId:"outer",dx:0,dy:100},{type:"set_lock",ids:["edge"],locked:true}]);
  assert.equal(find(scene,"a").y,100);assert.equal(find(scene,"ink").y,350);
  assert.equal(find(scene,"edge").locked,true);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"move_group",groupId:"outer",dx:20,dy:0}]),/locked/i);
  scene=applyDotsDrawingBatch(scene,[{type:"set_lock",ids:["edge"],locked:false},{type:"ungroup",groupId:"outer"},{type:"ungroup",groupId:"pair"},{type:"resize",id:"ink",width:80,height:20}]);
  assert.deepEqual(find(scene,"ink").points,[[0,0],[20,20],[80,0]]);
  assert.deepEqual(find(scene,"ink").pressures,[0.2,0.8,0.4]);
});
test("frame membership, lock, movement, ordering and release preserve canonical IDs",()=>{
  let scene=applyDotsDrawingBatch([],[shape("a",0,0),shape("b",400,0),stroke,{type:"connect",id:"edge",from:"a",to:"b"},group,frame]);
  assert.deepEqual(find(scene,"panel").children,["a","b","ink"]);
  assert.equal(find(scene,"a").frameId,"panel");assert.equal(find(scene,"edge").frameId,"panel");
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"set_frame_members",id:"panel",ids:["a"]}]),/group/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"set_frame_members",id:"panel",ids:["panel"]}]),/frame/i);
  scene=applyDotsDrawingBatch(scene,[{type:"rename_frame",id:"panel",name:"Edited"},{type:"move",id:"panel",x:100,y:100},{type:"set_lock",ids:["panel"],locked:true}]);
  assert.equal(find(scene,"a").x,120);assert.equal(find(scene,"a").y,120);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"set_style",id:"a",style:{strokeColor:"#123abc"}}]),/locked/i);
  scene=applyDotsDrawingBatch(scene,[{type:"set_lock",ids:["panel"],locked:false},{type:"set_layer",ids:["panel"],position:"front"}]);
  assert.equal(find(scene,"panel").name,"Edited");assert.equal(scene.at(-1).id,"panel");
  scene=applyDotsDrawingBatch(scene,[{type:"delete",ids:["panel"]}]);
  assert.equal(scene.length,4);assert.ok(scene.every(e=>!e.frameId));
});
test("structure bounds, namespace and explicit clone/cross-frame policies",()=>{
  const base=applyDotsDrawingBatch([],[shape("a",0,0),shape("b",400,0),shape("c",1000,0),group,
    {type:"connect",id:"cross",from:"b",to:"c"},{...frame,ids:["a","b"]}]);
  assert.equal(find(base,"cross").frameId,undefined);
  assert.throws(()=>applyDotsDrawingBatch(base,[shape("pair",0,600)]),/ID already exists/i);
  assert.throws(()=>applyDotsDrawingBatch(base,[{type:"set_frame_members",id:"panel",ids:["a","b","c"]}]),/contain/i);
  assert.throws(()=>applyDotsDrawingBatch(base,[{type:"duplicate",items:[{id:"panel",newId:"copy"}],dx:0,dy:500}]),/frame/i);
  assert.throws(()=>applyDotsDrawingBatch(base,[{type:"rotate",id:"panel",degrees:45}]),/frame/i);
  const copied=applyDotsDrawingBatch(base,[{type:"duplicate",items:[{id:"a",newId:"copy-a"}],dx:0,dy:500}]);
  assert.equal(find(copied,"copy-a").groupIds,undefined);assert.equal(find(copied,"copy-a").frameId,undefined);
  let nested=base;
  for(let i=1;i<8;i++)nested=applyDotsDrawingBatch(nested,[{type:"group",groupId:"level"+i,ids:["a","b"]}]);
  assert.throws(()=>applyDotsDrawingBatch(nested,[{type:"group",groupId:"overflow",ids:["a","b"]}]),/nesting/i);
});
test("grouped standalone text permits bounded content edits but no alternate geometric resize",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    const initial=[shape("a",20,20),{type:"add_text",id:"caption",x:20,y:145,text:"Note"},{type:"group",groupId:"g",ids:["a","caption"]},{type:"add_frame",id:"panel",name:"Panel",x:0,y:0,width:240,height:200,ids:["a","caption"]}];
    assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"start",operations:initial})).status,200);
    const original=structuredClone(state.elements);
    for(const op of [{type:"set_text",id:"caption",text:"Note",typography:{fontSize:32}},{type:"resize_text",id:"caption",fontSize:32}]){
      const bad=await post("/api/preso/drawing",{revision:1,requestId:op.type,operations:[{type:"rename_frame",id:"panel",name:"Not retained"},op]});
      assert.equal(bad.status,400);assert.match(JSON.stringify(await bad.json()),/group/i);
      assert.deepEqual(state.elements,original);assert.equal((await(await fetch(url+"/api/preso/drawing")).json()).revision,1);
    }
    const edit={type:"set_text",id:"caption",text:"Short",typography:{fontSize:20,strokeColor:"#123abc"}};
    assert.equal((await post("/api/preso/drawing",{revision:1,requestId:"edit",operations:[edit]})).status,200);
    const current=structuredClone(state.elements);
    assert.deepEqual([find(current,"caption").text,find(current,"caption").fontSize,find(current,"caption").strokeColor],["Short",20,"#123abc"]);
    const oversized=await post("/api/preso/drawing",{revision:2,requestId:"too-wide",operations:[{type:"rename_frame",id:"panel",name:"Not retained"},{type:"set_text",id:"caption",text:"This caption is considerably wider than this frame"}]});
    assert.equal(oversized.status,400);assert.match(JSON.stringify(await oversized.json()),/contain/i);
    assert.deepEqual(state.elements,current);assert.equal((await(await fetch(url+"/api/preso/drawing")).json()).revision,2);
    assert.equal((await post("/api/preso/drawing",{revision:2,requestId:"ungroup-and-resize",operations:[{type:"ungroup",groupId:"g"},{type:"set_text",id:"caption",text:"Note",typography:{fontSize:24}}]})).status,200);
    assert.equal(find(state.elements,"caption").fontSize,24);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
test("structure rejects atomic mixed edits and implicit locked clone/cascade",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  try {
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"initial",operations:[shape("a",0,0),shape("b",400,0),{type:"connect",id:"edge",from:"a",to:"b"},{type:"set_lock",ids:["edge"],locked:true}]})).status,200);
    const snapshot=structuredClone(state.elements);
    const invalid=await post("/api/preso/drawing",{revision:1,requestId:"bad",operations:[stroke,{type:"delete",ids:["a"],cascade:true}]});
    assert.equal(invalid.status,400);assert.deepEqual(state.elements,snapshot);
    assert.equal((await(await fetch(url+"/api/preso/drawing")).json()).revision,1);
    const good={revision:1,requestId:"good",operations:[stroke,{type:"set_lock",ids:["edge"],locked:false},group]};
    assert.equal((await(await post("/api/preso/drawing",good)).json()).revision,2);
    assert.equal((await(await post("/api/preso/drawing",good)).json()).duplicate,true);
  } finally {ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
