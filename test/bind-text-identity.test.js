import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply} from "../src/dots-drawing.js";
const shape=(id,x)=>({type:"add_shape",id,kind:"rectangle",x,y:0,width:280,height:180});
const text=(id,x,extra={})=>({type:"add_text",id,x,y:280,text:"Original note",typography:{fontSize:20,fontFamily:2,strokeColor:"#224466",opacity:75},...extra});
test("bind existing standalone text preserves identity and reserves it through label edits and copies",()=>{
 let scene=apply([],[shape("box",0),text("note",0),{type:"bind_text",id:"box",textId:"note"}]);
 assert.equal(scene.length,1);assert.equal(scene[0].label.id,"note");assert.equal(scene[0].label.text,"Original note");assert.equal(scene[0].label.fontFamily,2);assert.equal(scene[0].label.strokeColor,"#224466");
 assert.throws(()=>apply(scene,[text("note",400)]),/ID already exists/);
 scene=apply(scene,[{type:"set_label",id:"box",label:"Edited note"}]);assert.equal(scene[0].label.id,"note");
 scene=apply(scene,[{type:"duplicate",items:[{id:"box",newId:"copy"}],dx:400,dy:0}]);assert.equal(scene[1].label.id,"__label_copy");
 const removed=apply(scene,[{type:"set_label",id:"box",label:null},text("note",800)]);assert.equal(removed.at(-1).id,"note");
});
test("unbind needs current native label observation and restores same ID, measured position and typography",()=>{
 let scene=apply([],[shape("box",0),text("note",0),{type:"bind_text",id:"box",textId:"note"}]);
 assert.throws(()=>apply(scene,[{type:"unbind_label",id:"box"}]),/Current native label placement/);
 assert.throws(()=>apply(scene,[{type:"unbind_label",id:"box",newId:"different"}]),/original standalone text ID/);
 const m=new Map([["note",{containerId:"box",labelId:"note",x:88.56238747,y:70.125,width:110,height:25}]]);
 scene=apply(scene,[{type:"unbind_label",id:"box"}],m);
 const note=scene.find(e=>e.id==="note");assert.equal(scene[0].label,undefined);assert.deepEqual([note.x,note.y],[88.56238747,70.125]);assert.equal(note.text,"Original note");assert.equal(note.fontFamily,2);assert.equal(note.strokeColor,"#224466");
 const generated=apply([],[{type:"add_box",id:"box",x:0,y:0,width:250,height:180,label:"Generated"}]);
 assert.throws(()=>apply(generated,[{type:"unbind_label",id:"box"}]),/new unused standalone text ID/);
 const g=apply(generated,[{type:"unbind_label",id:"box",newId:"generated"}],new Map([["generated",{containerId:"box",labelId:"__label_box",x:80,y:75,width:90,height:25}]]));
 assert.equal(g[1].id,"generated");
});
test("bind rejects existing endpoint, occupied/locked container and namespace collisions without mutation",()=>{
 let scene=apply([],[shape("box",0),shape("b",650),text("note",0)]);
 assert.throws(()=>apply(apply(scene,[{type:"set_lock",ids:["note"],locked:true}]),[{type:"bind_text",id:"box",textId:"note"}]),/locked/);
 const withEdge=apply(scene,[{type:"connect",id:"fromText",from:"note",to:"b"}],new Map([["note",{width:110,height:25}]]));
 assert.throws(()=>apply(withEdge,[{type:"bind_text",id:"box",textId:"note"}]),/endpoint bindings/);
 const bound=apply(scene,[{type:"bind_text",id:"box",textId:"note"}]);
 assert.throws(()=>apply(bound,[{type:"group",groupId:"note",ids:["box","b"]}]),/Group ID already exists/);
 assert.throws(()=>apply(bound,[{type:"duplicate",items:[{id:"b",newId:"note"}],dx:400,dy:0}]),/Duplicate target ID already exists/);
});
import {parseNativeDocument} from "../src/drawing-document.js";
test("native document retains safe label identity and remaps only real namespace collision",()=>{
 const doc={type:"excalidraw",version:2,source:"fixture",files:{},elements:[
  {type:"rectangle",id:"a",x:0,y:0,width:300,height:180,angle:0,groupIds:[],frameId:null,locked:false,boundElements:[{id:"note",type:"text"}]},
  {type:"text",id:"note",containerId:"a",x:100,y:75,width:100,height:30,angle:0,groupIds:[],frameId:null,locked:false,text:"Note",originalText:"Note",fontFamily:2,fontSize:20,textAlign:"center",verticalAlign:"middle",autoResize:true}
 ]};
 const parsed=parseNativeDocument(doc);assert.equal(parsed.elements[0].label.id,"note");assert.deepEqual(parsed.idMap.labels,[{source:"note",id:"note"}]);
 const remap=parseNativeDocument(doc,["note"]);assert.notEqual(remap.elements[0].label.id,"note");assert.equal(remap.remapped,1);
});

test("unbind preserves the former native label paint slot and explicit frame membership",()=>{
 const scene=apply([],[{type:"add_shape",kind:"rectangle",id:"back",x:0,y:0,width:320,height:200,label:"Layer"},
  {type:"add_shape",kind:"rectangle",id:"front",x:90,y:60,width:150,height:100,allowOverlap:true},
  {type:"add_frame",id:"panel",name:"Panel",x:-60,y:-60,width:460,height:340,ids:["back","front"]}]);
 const before=structuredClone(scene),metrics=new Map([["note",{containerId:"back",labelId:"__label_back",x:120,y:90,width:80,height:25}]]);
 const after=apply(scene,[{type:"unbind_label",id:"back",newId:"note"}],metrics);
 assert.deepEqual(after.map(e=>e.id),["back","note","front","panel"]);assert.deepEqual(after.find(e=>e.id==="panel").children,["back","note","front"]);
 assert.equal(after[1].frameId,"panel");assert.deepEqual(scene,before);
 const raised=apply(after,[{type:"set_layer",ids:["note"],position:"front"}]);assert.equal(raised.at(-1).id,"note");assert.equal(raised.at(-1).frameId,"panel");
});
