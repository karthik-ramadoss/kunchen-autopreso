import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {randomUUID} from "node:crypto";
import {startServer} from "../src/server.js";
import {connectManualFixture} from "./manual-input-helpers.js";
const box=(id,x,y,width=160,height=100)=>({type:"add_shape",kind:"rectangle",id,x,y,width,height});
const find=(scene,id)=>scene.find(e=>e.id===id);
const coord=(scene,id)=>{const e=find(scene,id);return [e.x,e.y];};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+" != "+b);
const sample=()=>[box("a",0,0),box("aa",300,100,160,120),box("b",700,350),box("bb",940,450),
 box("s",1500,900),{type:"group",groupId:"gA",ids:["a","aa"]},{type:"group",groupId:"gB",ids:["b","bb"]},
 {type:"connect",id:"edge",from:"aa",to:"s",route:"straight"}];
const ids=["a","aa","b","bb","s"];
test("explicit mixed complete groups and standalone units align/distribute rigidly without group tearing",()=>{
 const scene=applyDotsDrawingBatch([],sample());
 const distributed=applyDotsDrawingBatch(scene,[{type:"distribute",ids,axis:"vertical"}]);
 assert.deepEqual(["a","aa","b","bb","s"].map(id=>coord(distributed,id)),[[0,0],[300,100],[700,460],[940,560],[1500,900]]);
 const aligned=applyDotsDrawingBatch(distributed,[{type:"align",ids,mode:"center_x"}]);
 assert.deepEqual(["a","aa","b","bb","s"].map(id=>coord(aligned,id)),[[600,0],[900,100],[630,460],[870,560],[750,900]]);
 assert.deepEqual(find(aligned,"a").groupIds,["gA"]);assert.deepEqual(find(aligned,"b").groupIds,["gB"]);
 assert.deepEqual([find(aligned,"edge").start.id,find(aligned,"edge").end.id],["aa","s"]);assert.notDeepEqual(find(aligned,"edge").points,find(scene,"edge").points);
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align",ids:["a","s"],mode:"left"}]),/whole group/i);
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align",ids:["a","aa"],mode:"left"}]),/units/i);
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"distribute",ids:["a","aa","s"],axis:"vertical"}]),/units/i);
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align",ids:["edge","s"],mode:"left"}]),/both endpoints/i);
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"align",ids:["a","missing"],mode:"left"}]),/Drawing element does not exist/);
 const dependent=applyDotsDrawingBatch(scene,[{type:"align",ids:[...ids,"edge"],mode:"left"}]);
 assert.deepEqual(find(dependent,"edge").start.id,"aa");
 assert.equal(find(scene,"a").x,0);
});

test("mixed selected groups and standalone share pivot, translation, scaling and reflection",()=>{
 const scene=applyDotsDrawingBatch([],sample());
 const rotated=applyDotsDrawingBatch(scene,[{type:"rotate_selection",ids:[...ids,"edge"],degrees:90}]);
 assert.deepEqual(coord(rotated,"a"),[1200,-300]);assert.deepEqual(coord(rotated,"s"),[300,1200]);
 close(find(rotated,"a").angle,Math.PI/2);assert.equal(find(rotated,"edge").start.id,"aa");
 const scaled=applyDotsDrawingBatch(rotated,[{type:"scale_selection",ids,factor:1.5}]);
 assert.deepEqual([find(scaled,"a").width,find(scaled,"a").height],[240,150]);
 assert.deepEqual(find(scaled,"aa").groupIds,["gA"]);assert.deepEqual(find(scaled,"edge").end.id,"s");
 const flip={type:"flip",ids,axis:"horizontal"};
 const flipped=applyDotsDrawingBatch(scaled,[flip]);const twice=applyDotsDrawingBatch(flipped,[flip]);
 for(const id of ids){assert.deepEqual(coord(twice,id),coord(scaled,id));close(find(twice,id).angle,find(scaled,id).angle);}
 const moved=applyDotsDrawingBatch(twice,[{type:"move_selection",ids,dx:50,dy:-40}]);
 for(const id of ids){assert.deepEqual(coord(moved,id),[find(twice,id).x+50,find(twice,id).y-40]);}
 assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"rotate_selection",ids:["a","s"],degrees:90}]),/whole group/i);
 const textScene=applyDotsDrawingBatch([], [box("a",0,0),{type:"add_text",id:"t",text:"Text",x:260,y:50},{type:"group",groupId:"g",ids:["a","t"]},box("s",600,300)]);
 const selected=["a","t","s"],scaling={type:"scale_selection",ids:selected,factor:1.5};
 assert.throws(()=>applyDotsDrawingBatch(textScene,[scaling]),/native measured/);
 const metrics=new Map([["t",{width:40,height:20,prospective:{width:60,height:30}}]]);
 const resized=applyDotsDrawingBatch(textScene,[scaling],metrics);assert.equal(find(resized,"t").fontSize,30);assert.deepEqual(coord(resized,"t"),[200,-25]);
 assert.throws(()=>applyDotsDrawingBatch(textScene,[scaling,{type:"move",id:"s",x:800,y:300}],metrics),/single operation/);
});

test("overlapping projection distribution uses native center spacing only with explicit consent",()=>{
 const scene=applyDotsDrawingBatch([], [box("a",0,0,200,100),box("b",50,300,200,100),box("c",200,600,200,100)]);
 const op={type:"distribute",ids:["a","b","c"],axis:"horizontal"};
 assert.throws(()=>applyDotsDrawingBatch(scene,[op]),/no free space/);
 const updated=applyDotsDrawingBatch(scene,[{...op,allowOverlap:true}]);
 assert.deepEqual(["a","b","c"].map(id=>coord(updated,id)),[[0,0],[100,300],[200,600]]);
 assert.equal(find(scene,"b").x,50);
});

test("mixed frame closure move/reflect and delete preserve owned groups, locks and explicit cascade",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await op(0,"seed",[...sample(),{type:"add_frame",id:"frame",name:"Panel",x:-50,y:-50,width:530,height:300,ids:["a","aa"]}])).status,200);
  const initial=await get();
  for(const [n,operation] of [
   {type:"align",ids:["frame","s"],mode:"left"},{type:"rotate_selection",ids:["frame","s"],degrees:90},{type:"scale_selection",ids:["frame","s"],factor:1.5},
   {type:"move_selection",ids:["a","s"],dx:40,dy:30},{type:"move_selection",ids:["a","aa","s"],dx:1000,dy:0}
  ].entries()){assert.equal((await op(1,"bad"+n,[operation])).status,400);assert.deepEqual(await get(),initial);}
  assert.equal((await op(1,"lock",[{type:"set_lock",ids:["edge"],locked:true}])).status,200);const locked=await get();
  assert.equal((await op(2,"locked-move",[{type:"move_selection",ids:["frame","s"],dx:40,dy:30}])).status,400);
  assert.equal((await op(2,"locked-delete",[{type:"delete",ids:["frame","s"],cascade:true}])).status,400);assert.deepEqual(await get(),locked);
  assert.equal((await op(2,"move",[{type:"set_lock",ids:["edge"],locked:false},{type:"move_selection",ids:["frame","s","edge"],dx:40,dy:30}])).status,200);
  const moved=await get();assert.deepEqual(coord(moved.elements,"frame"),[-10,-20]);assert.deepEqual(coord(moved.elements,"a"),[40,30]);assert.deepEqual(coord(moved.elements,"aa"),[340,130]);
  assert.equal((await op(3,"reflect",[{type:"flip",ids:["frame","s","edge"],axis:"horizontal"}])).status,200);
  const reflected=await get();assert.deepEqual(coord(reflected.elements,"frame"),[1170,-20]);assert.deepEqual(coord(reflected.elements,"a"),[1490,30]);assert.deepEqual(coord(reflected.elements,"aa"),[1190,130]);assert.deepEqual(coord(reflected.elements,"s"),[-10,930]);
  assert.equal(find(reflected.elements,"frame").name,"Panel");assert.equal(find(reflected.elements,"aa").frameId,"frame");
  assert.equal((await op(4,"mixed-delete-no-cascade",[{type:"delete",ids:["frame","s"]}])).status,400);assert.deepEqual(await get(),reflected);
  assert.equal((await op(4,"mixed-delete",[{type:"delete",ids:["frame","s"],cascade:true}])).status,200);
  const deleted=await get();assert.equal(find(deleted.elements,"frame"),undefined);assert.equal(find(deleted.elements,"edge"),undefined);
  assert.deepEqual(find(deleted.elements,"a").groupIds,["gA"]);assert.equal(find(deleted.elements,"a").frameId,undefined);
  assert.equal((await op(5,"undo",[{type:"undo"}])).status,200);assert.deepEqual((await get()).elements,reflected.elements);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
