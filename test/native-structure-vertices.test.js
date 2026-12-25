import assert from "node:assert/strict";
import {test} from "node:test";
import {parseNativeDocument} from "../src/drawing-document.js";
import {randomUUID} from "node:crypto";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
const by=(scene,id)=>scene.find(e=>e.id===id);
const apply=(s,ops)=>{
 const parsed=drawingBatchSchema.parse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"fixture",operations:ops});
 return applyDotsDrawingBatch(s,parsed.operations);
};
const shape=(id,x,y)=>({type:"add_shape",id,kind:"rectangle",x,y,width:140,height:90,label:id.slice(0,4)});
const path={type:"add_line",id:"path",kind:"arrow",points:[[20,180],[80,220],[130,180]],heads:{start:"circle",end:"triangle"},style:{strokeColor:"#123abc",strokeWidth:3}};
test("explicit unbound path vertex replacement preserves identity, appearance, and validates atomic bounds",()=>{
 const original=apply([],[path]);
 const edit={type:"set_path_points",id:"path",points:[[30,200],[0,220],[140,260],[180,200]]};
 const next=apply(original,[edit]);const a=by(next,"path");
 assert.deepEqual([a.x,a.y,a.width,a.height,a.points],[30,200,180,60,[[0,0],[-30,20],[110,60],[150,0]]]);
 assert.deepEqual([a.type,a.startArrowhead,a.endArrowhead,a.strokeColor,a.strokeWidth],["arrow","circle","triangle","#123abc",3]);
 assert.deepEqual(by(original,"path").points,[[0,0],[60,40],[110,0]]);
 for(const bad of [
  {...edit,points:[[0,0],[0,0]]},{...edit,points:[[0,0],[10001,0]]},{...edit,points:[[0,0],[1.1,0]]},{...edit,raw:{}}])
  assert.throws(()=>apply(original,[bad]));
 const locked=apply(original,[{type:"set_lock",ids:["path"],locked:true}]);assert.throws(()=>apply(locked,[edit]),/locked/i);
 const ink=apply(original,[{type:"add_freehand",id:"ink",points:[[1,2],[3,4]]}]);
 assert.throws(()=>apply(ink,[{...edit,id:"ink"}]),/unbound/i);
 const bound=apply(original,[shape("a",0,0),shape("b",300,30),{type:"connect",id:"e",from:"a",to:"b"}]);
 assert.throws(()=>apply(bound,[{...edit,id:"e"}]),/unbound/i);
 const grouped=apply(original,[shape("a",0,0),{type:"group",groupId:"g",ids:["a","path"]}]);
 assert.throws(()=>apply(grouped,[edit]),/group/i);
 const framed=apply(original,[{type:"add_frame",id:"f",name:"F",x:0,y:150,width:160,height:80,ids:["path"]}]);
 assert.throws(()=>apply(framed,[edit]),/contain/i);
});
const fixture=()=>apply([],[shape("a",20,20),shape("b",320,70),path,{type:"connect",id:"edge",from:"a",to:"b",route:"elbow"},{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:240},{type:"group",groupId:"inner",ids:["a","b"]},{type:"group",groupId:"outer",ids:["a","b","path"]},{type:"add_frame",id:"panel",name:"Panel",x:0,y:0,width:500,height:260,ids:["a","b","path"]},shape("external",800,20),{type:"connect",id:"outside",from:"b",to:"external"}]);
const clone={type:"duplicate_structure",items:["a","b","path","edge","panel"].map(id=>({id,newId:"copy_"+id})),groups:["inner","outer"].map(id=>({id,newId:"copy_"+id})),dx:0,dy:500};
test("complete explicit frame/group clone remaps nested groups, children, labels, connector lane and preserves original ordering",()=>{
 const original=fixture(),snapshot=structuredClone(original),next=apply(original,[{...clone,items:[...clone.items].reverse()}]);
 assert.deepEqual(next.slice(0,original.length),snapshot);
 assert.deepEqual(next.slice(original.length).map(e=>e.id),["copy_a","copy_b","copy_path","copy_edge","copy_panel"]);
 assert.deepEqual(by(next,"copy_a").groupIds,["copy_inner","copy_outer"]);
 assert.equal(by(next,"copy_a").label.id,"__label_copy_a");
 assert.deepEqual(by(next,"copy_panel").children,["copy_a","copy_b","copy_path"]);
 assert.equal(by(next,"copy_a").frameId,"copy_panel");assert.equal(by(next,"copy_edge").frameId,"copy_panel");
 assert.deepEqual([by(next,"copy_edge").start.id,by(next,"copy_edge").end.id,by(next,"copy_edge").manualLane.coordinate],["copy_a","copy_b",240]);
 assert.deepEqual([by(next,"copy_a").x,by(next,"copy_a").y],[20,520]);
 assert.equal(next.filter(e=>e.id==="outside").length,1);
 assert.ok(next.slice(original.length).every(e=>!e.locked));
 const groupOnly=apply(original,[{...clone,items:clone.items.filter(i=>i.id!=="panel"),dy:500}]);
 assert.equal(by(groupOnly,"copy_a").frameId,undefined);assert.deepEqual(by(groupOnly,"copy_a").groupIds,["copy_inner","copy_outer"]);
});
test("structure clones reject partial maps, missing internal edges, external edge maps, locked source and collisions atomically",()=>{
 const original=fixture(),snapshot=structuredClone(original);
 for(const bad of [
  {...clone,items:clone.items.filter(i=>i.id!=="path")},{...clone,items:clone.items.filter(i=>i.id!=="edge")},
  {...clone,groups:clone.groups.slice(1)}, {...clone,groups:[...clone.groups,{id:"unknown",newId:"copy_unknown"}]},
  {...clone,items:[...clone.items,{id:"outside",newId:"copy_outside"}]},
  {...clone,groups:[{id:"inner",newId:"copy_a"},clone.groups[1]]}, {...clone,dx:0,dy:0}
 ])assert.throws(()=>apply(original,[bad]));
 assert.deepEqual(original,snapshot);
 for(const id of ["a","panel","edge"]){const locked=apply(original,[{type:"set_lock",ids:[id],locked:true}]);assert.throws(()=>apply(locked,[clone]),/locked/i);}
});


test("re-import of native unbound arrow restores just the pinned converter's half-pixel terminal adjustment",()=>{
 const native={type:"arrow",id:"path",x:30,y:180,width:180,height:60,angle:0,points:[[.5,-.5],[-30,40],[110,60],[149.5,.5]],startBinding:null,endBinding:null,boundElements:[],startArrowhead:"circle",endArrowhead:"triangle",strokeColor:"#123abc",strokeWidth:3};
 const doc=e=>({type:"excalidraw",version:2,elements:[e],files:{}});
 const imported=parseNativeDocument(doc(native)).elements[0];
 assert.deepEqual([imported.x,imported.y,imported.points],[30,180,[[0,0],[-30,40],[110,60],[150,0]]]);
 assert.throws(()=>parseNativeDocument(doc({...native,points:[[.25,-.5],[-30,40],[110,60],[149.5,.5]]})));
 assert.throws(()=>parseNativeDocument(doc({...native,points:[[-.5,-.5],[-30,40],[110,60],[150.5,.5]]})));
 assert.throws(()=>parseNativeDocument(doc({...native,points:[[.5,-.5],[-30.5,40],[110,60],[149.5,.5]]})));
});

test("structured copy remaps confirmed internal overlap exceptions but never grants overlap against originals",()=>{
 const original=apply([],[shape("aa",0,0),{...shape("bb",50,20),allowOverlap:true},{type:"group",groupId:"inside",ids:["aa","bb"]}]);
 const op={type:"duplicate_structure",items:[{id:"aa",newId:"caa"},{id:"bb",newId:"cbb"}],groups:[{id:"inside",newId:"cinside"}],dx:0,dy:500};
 const copied=apply(original,[op]);assert.ok(by(copied,"cbb").overlapWith.includes("caa"));assert.ok(!by(copied,"cbb").overlapWith.includes("aa"));assert.throws(()=>apply(original,[{...op,dy:0}]));
});
