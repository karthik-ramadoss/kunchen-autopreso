import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply,drawingBatchSchema} from "../src/dots-drawing.js";
const style={strokeColor:"#335599",backgroundColor:"#ddecff",fillStyle:"hachure",strokeStyle:"dashed",strokeWidth:4,roughness:0,opacity:72,roundness:"round"};
const shape=(id,kind,x,extras={})=>({type:"add_shape",id,kind,x,y:0,width:260,height:200,...extras});
const safe=operations=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"copyStyles",operations});
const copy=(sourceId,ids)=>({type:"apply_style_from",sourceId,ids});

test("explicit native-compatible style copy preserves target geometry, labels and state",()=>{
 let scene=apply([],[shape("src","rectangle",0,{style,label:"Source",labelStyle:{fontSize:21,fontFamily:2,textAlign:"left",strokeColor:"#112233",opacity:80}}),
  shape("a","diamond",400,{label:"Gate",labelStyle:{fontSize:16,verticalAlign:"bottom",wrap:true}}),
  shape("b","ellipse",800),{type:"connect",id:"edge",from:"a",to:"b"}]);
 const before=structuredClone(scene);
 const op=copy("src",["a","b"]);assert.equal(safe([op]).success,true);
 scene=apply(scene,[op]);const a=scene.find(e=>e.id==="a"),b=scene.find(e=>e.id==="b");
 assert.deepEqual(scene[0],before[0]);assert.deepEqual(scene.at(-1),before.at(-1));
 for(const x of [a,b]){
   assert.equal(x.strokeColor,style.strokeColor);assert.equal(x.backgroundColor,style.backgroundColor);
   assert.equal(x.fillStyle,style.fillStyle);assert.equal(x.roughness,0);assert.equal(x.opacity,72);
 }
 assert.deepEqual([a.x,a.y,a.width,a.height],[400,0,260,200]);assert.deepEqual(a.roundness,{type:2});assert.equal(b.roundness,null);
 assert.deepEqual(a.label,{id:"__label_a",text:"Gate",fontSize:21,fontFamily:2,textAlign:"left",strokeColor:"#112233",opacity:80,verticalAlign:"bottom",wrap:true});
 assert.equal(b.label,undefined);
 assert.equal(safe([copy("src",["src"])]).success,false);
 assert.equal(safe([{...op,rawStyle:{}}]).success,false);
});
test("defaults reset styled targets but preserve unpaired label and nonappearance state",()=>{
 const scene=apply([],[shape("src","rectangle",0),shape("t","rectangle",400,{style,label:"Keep"}),
  {type:"add_shape",id:"f",kind:"rectangle",x:800,y:0,width:80,height:80,label:"A"},
  {type:"add_text",id:"text",x:0,y:400,text:"Untouched"},
  {type:"set_lock",ids:["src"],locked:true}]);
 const before=structuredClone(scene);
 const copyResult=apply(scene,[copy("src",["t"])]),t=copyResult.find(e=>e.id==="t");
 assert.deepEqual([t.strokeColor,t.backgroundColor,t.fillStyle,t.strokeStyle,t.strokeWidth,t.roughness,t.opacity,t.roundness],["#1e1e1e","transparent","solid","solid",2,1,100,null]);
 assert.equal(t.label.text,"Keep");assert.equal(t.label.strokeColor,"#335599");
 assert.throws(()=>apply(scene,[copy("src",["t","text"])]),/compatible/);
 assert.deepEqual(scene,before);
 const locked=apply(scene,[{type:"set_lock",ids:["t"],locked:true}]);
 assert.throws(()=>apply(locked,[copy("src",["t"])]),/locked/);
 const large=apply(scene,[shape("big","rectangle",1200,{label:"X",labelStyle:{fontSize:50}})]);
 assert.throws(()=>apply(large,[copy("big",["t","f"])]),/Label does not fit/);
 assert.equal(large.find(e=>e.id==="t").label.fontSize,18);
});
test("linear and ink appearance copy is compatible and leaves paths and binding geometry unchanged",()=>{
 const scene=apply([],[shape("a","rectangle",0),shape("b","rectangle",500),
  {type:"connect",id:"bound",from:"a",to:"b",route:"straight"},
  {type:"add_line",kind:"arrow",id:"src",points:[[0,400],[100,450],[200,410]],style:{strokeColor:"#6789ab",strokeWidth:5,strokeStyle:"dotted",roughness:2,opacity:68,roundness:"round"},heads:{start:"circle",end:null}},
  {type:"add_line",kind:"line",id:"line",points:[[300,400],[500,400]]},
  {type:"add_freehand",id:"ink",points:[[0,600],[30,610],[60,601]],style:{strokeColor:"#345678",strokeWidth:3,roughness:0,opacity:54}},
  {type:"add_freehand",id:"ink2",points:[[300,600],[330,610],[360,601]]}]);
 const got=apply(scene,[copy("src",["bound","line"]),copy("ink",["ink2"])]);
 for(const id of ["bound","line","ink2"]){
   const a=got.find(e=>e.id===id),b=scene.find(e=>e.id===id);
   assert.deepEqual([a.x,a.y,a.width,a.height,a.points],[b.x,b.y,b.width,b.height,b.points]);
 }
 const bound=got.find(e=>e.id==="bound"),line=got.find(e=>e.id==="line"),ink=got.find(e=>e.id==="ink2");
 assert.deepEqual([bound.start,bound.end],[{id:"a"},{id:"b"}]);assert.equal(bound.startArrowhead,"circle");assert.equal(bound.endArrowhead,null);
 assert.equal(line.endArrowhead,undefined);assert.equal(line.strokeStyle,"dotted");
 assert.equal(ink.strokeColor,"#345678");assert.equal(ink.opacity,54);assert.equal(ink.strokeStyle,undefined);
 assert.throws(()=>apply(scene,[copy("src",["ink2"])]),/compatible/);
});
