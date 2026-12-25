import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const find=(scene,id)=>scene.find(e=>e.id===id);
const box=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:160,height:100});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+" != "+b);
const sample=()=>[box("a",0,0),box("b",400,150),{type:"add_freehand",id:"ink",points:[[0,250],[40,290],[80,250]],pressures:[0.2,0.8,0.4]},
  {type:"connect",id:"edge",from:"a",to:"b",route:"elbow",style:{strokeColor:"#123abc"},heads:{end:"triangle"}},
  {type:"group",groupId:"pair",ids:["a","b"]},{type:"group",groupId:"outer",ids:["a","b","ink"]}];
const safe=operations=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"group-geometry",operations});
test("bounded group operations are explicit, and rotate scale flip preserve member geometry, labels and connector identity",()=>{
  const valid=[{type:"rotate_group",groupId:"outer",degrees:90},{type:"scale_group",groupId:"outer",factor:1.5},{type:"flip_group",groupId:"outer",axis:"horizontal"},{type:"align_groups",groupIds:["outer","g2"],mode:"left"},{type:"distribute_groups",groupIds:["outer","g2","g3"],axis:"vertical"}];
  assert.equal(safe(valid).success,true);
  for(const invalid of [{...valid[0],degrees:361},{...valid[1],factor:0},{...valid[1],factor:4.1},{...valid[2],axis:"diagonal"},{...valid[3],groupIds:["outer","outer"]},{...valid[4],groupIds:["outer","g2"]},{...valid[0],raw:1}])assert.equal(safe([invalid]).success,false);
  const scene=applyDotsDrawingBatch([],sample());
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"rotate_group",groupId:"pair",degrees:90}]),/group/i);
  const rotated=applyDotsDrawingBatch(scene,[valid[0]]);
  assert.deepEqual([find(rotated,"a").x,find(rotated,"a").y,find(rotated,"b").x,find(rotated,"b").y],[295,-105,145,295]);
  close(find(rotated,"a").angle,Math.PI/2);
  assert.deepEqual(find(rotated,"a").groupIds,["pair","outer"]);
  assert.deepEqual(find(rotated,"ink").pressures,[0.2,0.8,0.4]);
  assert.deepEqual([find(rotated,"edge").start.id,find(rotated,"edge").end.id,find(rotated,"edge").elbowed,find(rotated,"edge").endArrowhead],["a","b",true,"triangle"]);
  const scaled=applyDotsDrawingBatch(rotated,[valid[1]]);
  assert.deepEqual([find(scaled,"a").width,find(scaled,"a").height,find(scaled,"a").label.fontSize],[240,150,27]);
  close(find(scaled,"ink").width,60);close(find(scaled,"ink").height,120);
  const flipped=applyDotsDrawingBatch(scaled,[valid[2]]);
  close(find(flipped,"a").angle,Math.PI*1.5);assert.equal(find(flipped,"a").label.text,"a");
  assert.equal(find(flipped,"edge").strokeColor,"#123abc");
  assert.deepEqual(find(flipped,"ink").pressures,[0.2,0.8,0.4]);
  const vertical=applyDotsDrawingBatch(flipped,[{type:"flip_group",groupId:"outer",axis:"vertical"}]);
  close(find(vertical,"a").angle,Math.PI/2);assert.notDeepEqual(find(vertical,"ink").points,find(flipped,"ink").points);
  assert.equal(find(scene,"a").x,0);
});
test("align and distribute groups as rigid units, never split nested membership",()=>{
  const initial=[box("a",20,0),box("b",220,0),box("c",100,400),box("d",300,400),box("e",80,1000),box("f",280,1000),
    {type:"group",groupId:"g1",ids:["a","b"]},{type:"group",groupId:"g2",ids:["c","d"]},{type:"group",groupId:"g3",ids:["e","f"]}];
  const scene=applyDotsDrawingBatch([],initial);
  const aligned=applyDotsDrawingBatch(scene,[{type:"align_groups",groupIds:["g1","g2","g3"],mode:"left"},{type:"distribute_groups",groupIds:["g1","g2","g3"],axis:"vertical"}]);
  assert.deepEqual(["a","c","e"].map(id=>find(aligned,id).x),[20,20,20]);
  assert.deepEqual(["a","c","e"].map(id=>find(aligned,id).y),[0,500,1000]);
  assert.deepEqual(["b","d","f"].map(id=>find(aligned,id).x),[220,220,220]);
  assert.deepEqual(["b","d","f"].map(id=>find(aligned,id).y),[0,500,1000]);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align_groups",groupIds:["g1","g2","g3"],mode:"top"}]),/distinct/i);
  const horizontal=applyDotsDrawingBatch([], [box("a",0,20),box("b",0,220),box("c",500,100),box("d",500,300),box("e",1200,80),box("f",1200,280),
    {type:"group",groupId:"g1",ids:["a","b"]},{type:"group",groupId:"g2",ids:["c","d"]},{type:"group",groupId:"g3",ids:["e","f"]}]);
  const arranged=applyDotsDrawingBatch(horizontal,[{type:"align_groups",groupIds:["g3","g1","g2"],mode:"center_y"},{type:"distribute_groups",groupIds:["g3","g1","g2"],axis:"horizontal"}]);
  assert.deepEqual(["a","c","e"].map(id=>find(arranged,id).x),[0,600,1200]);
  assert.deepEqual(["a","c","e"].map(id=>find(arranged,id).y),[60,60,60]);
  assert.deepEqual(["b","d","f"].map(id=>find(arranged,id).y),[260,260,260]);
});
test("group geometry validates whole-frame containment, locks and text/scale bounds atomically",async()=>{
  const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
  const {ws,proof}=await connectManualFixture(url);
  const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
  const batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
  try{
    assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
    assert.equal((await batch(0,"initial",[...sample(),{type:"add_frame",id:"frame",name:"Frame",x:-20,y:-20,width:600,height:330,ids:["a","b","ink"]},{type:"set_lock",ids:["edge"],locked:true}])).status,200);
    const original=structuredClone(state.elements);
    for(const op of [{type:"rotate_group",groupId:"outer",degrees:90},{type:"scale_group",groupId:"outer",factor:0.25},{type:"move_group",groupId:"outer",dx:20,dy:0}]){
      assert.equal((await batch(1,"bad-"+op.type,[{type:"rename_frame",id:"frame",name:"Not retained"},op])).status,400);
      assert.deepEqual(state.elements,original);assert.equal((await(await fetch(url+"/api/preso/drawing")).json()).revision,1);
    }
    assert.equal((await batch(1,"unlock",[{type:"set_lock",ids:["edge"],locked:false}])).status,200);
    const unlocked=structuredClone(state.elements);
    assert.equal((await batch(2,"outside",[{type:"rotate_group",groupId:"outer",degrees:90}])).status,400);
    assert.deepEqual(state.elements,unlocked);
    const textGroup=applyDotsDrawingBatch([], [box("a",0,0),{type:"add_text",id:"caption",text:"Text",x:0,y:200},{type:"group",groupId:"g",ids:["a","caption"]}]);
    assert.throws(()=>applyDotsDrawingBatch(textGroup,[{type:"scale_group",groupId:"g",factor:1.5}]),/text/i);
    assert.equal(find(applyDotsDrawingBatch(textGroup,[{type:"move_group",groupId:"g",dx:20,dy:0}]),"caption").x,20);
    const locked=applyDotsDrawingBatch([], [...sample(),{type:"set_lock",ids:["a"],locked:true}]);
    assert.throws(()=>applyDotsDrawingBatch(locked,[{type:"flip_group",groupId:"outer",axis:"vertical"}]),/locked/i);
  }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
