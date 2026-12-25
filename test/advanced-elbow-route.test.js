import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";
import {inspectNativeDrawing} from "../public/native-drawing-receipt.js";
import {parseNativeDocument} from "../src/drawing-document.js";
import {projectNativeDrawing} from "../public/native-drawing-projection.js";
const box=(id,x,y)=>({type:"add_shape",kind:"rectangle",id,x,y,width:180,height:80});
const connect={type:"connect",id:"edge",from:"a",to:"b",route:"elbow",style:{strokeColor:"#123abc"},heads:{end:"triangle"}};
const edge=(s,id="edge")=>s.find(e=>e.id===id);
const lane=(axis,coordinate)=>({axis,coordinate});
const route=[lane("vertical",240),lane("horizontal",-80),lane("vertical",400)];
const op=(lanes=route,id="edge")=>({type:"set_elbow_route",id,lanes});
const seed=(x=500,y=200)=>applyDotsDrawingBatch([],[box("a",0,0),box("b",x,y),connect]);
const global=e=>e.points.map(([x,y])=>[e.x+x,e.y+y]);
test("typed multiple elbow route generates ordered native editable waypoints and remains fixed through compatible edit and copy",()=>{
 const input={generation:randomUUID(),connectionId:randomUUID(),sessionId:0,revision:0,requestId:"route",operations:[op()]};
 assert.equal(drawingBatchSchema.safeParse(input).success,true);
 const initial=seed(),fixed=applyDotsDrawingBatch(initial,[op()]);
 assert.deepEqual(global(edge(fixed)),[[185,40],[240,40],[240,-80],[400,-80],[400,240],[495,240]]);
 assert.deepEqual(edge(fixed).manualRoute,route);assert.deepEqual(edge(fixed).fixedSegments.map(s=>s.index),[2,3,4]);
 assert.deepEqual(edge(fixed).fixedSegments.map(s=>[s.start,s.end]),edge(fixed).points.slice(1,-1).slice(1).map((p,i)=>[edge(fixed).points[i+1],p]));
 assert.equal(edge(fixed).strokeColor,"#123abc");assert.equal(edge(fixed).endArrowhead,"triangle");
 const moved=applyDotsDrawingBatch(fixed,[{type:"move",id:"b",x:580,y:230},{type:"resize",id:"a",width:200,height:100}]);
 assert.deepEqual(edge(moved).manualRoute,route);assert.deepEqual(global(edge(moved)),[[205,50],[240,50],[240,-80],[400,-80],[400,270],[575,270]]);
 const copied=applyDotsDrawingBatch(moved,[{type:"duplicate",items:[{id:"a",newId:"aa"},{id:"b",newId:"bb"},{id:"edge",newId:"ee"}],dx:100,dy:1000}]);
 assert.deepEqual(edge(copied,"ee").manualRoute,[lane("vertical",340),lane("horizontal",920),lane("vertical",500)]);assert.deepEqual(edge(copied,"ee").start,{id:"aa"});assert.deepEqual(edge(copied,"ee").end,{id:"bb"});
 assert.deepEqual(edge(copied).manualRoute,route);
 const edited=applyDotsDrawingBatch(fixed,[op([lane("vertical",250),lane("horizontal",-120),lane("vertical",420)])]);assert.equal(edge(edited).manualRoute[1].coordinate,-120);
 const single=applyDotsDrawingBatch(edited,[op([lane("vertical",300)])]);assert.deepEqual(edge(single).manualLane,lane("vertical",300));assert.equal(edge(single).manualRoute,undefined);
 const release=applyDotsDrawingBatch(fixed,[{type:"release_elbow_lane",id:"edge"}]);assert.equal(edge(release).manualRoute,undefined);assert.deepEqual(edge(release).fixedSegments,[]);
});
test("noncanonical multiple fixed routes, locks, incompatible endpoint moves and raw arrays reject atomically",()=>{
 const fixed=applyDotsDrawingBatch(seed(),[op()]),before=structuredClone(fixed);
 for(const operations of [
  [op([lane("vertical",400),lane("horizontal",-80),lane("vertical",240)])],
  [op([lane("vertical",240),lane("vertical",300),lane("vertical",400)])],
  [op([lane("horizontal",100),lane("vertical",300),lane("horizontal",200)])],
  [op([lane("vertical",240),lane("horizontal",40),lane("vertical",400)])],
  [op([lane("vertical",185),lane("horizontal",-80),lane("vertical",400)])],
  [{type:"move",id:"b",x:280,y:600}], [{type:"route_connector",id:"edge",route:"straight"}],
  [{type:"set_lock",ids:["edge"],locked:true},op(route)], [{type:"duplicate",items:[{id:"edge",newId:"copy"}],dx:0,dy:0}]
 ]){assert.throws(()=>applyDotsDrawingBatch(fixed,operations));assert.deepEqual(fixed,before);}
 const schema=operation=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:0,revision:0,requestId:"route",operations:[operation]}).success;
 for(const operation of [op([]),op(route.slice(0,2)),op(Array.from({length:31},(_,i)=>lane(i%2?"horizontal":"vertical",200+i*20))),op([lane("vertical",240.5),...route.slice(1)]),{...op(),points:[[0,0]]},{...op(),fixedSegments:[]}])assert.equal(schema(operation),false);
});

test("native projected advanced route keeps canonical geometry independent and receipt checks every actual fixed segment",()=>{
 const fixed=applyDotsDrawingBatch(seed(),[op()]),before=structuredClone(fixed);
 const native=projectNativeDrawing(fixed,skeletons=>skeletons.map((e,i)=>({...structuredClone(e),index:"a"+i,...(e.type==="rectangle"?{boundElements:[{id:"edge",type:"arrow"}]}:{startBinding:{elementId:"a",fixedPoint:[1.02,.5001]},endBinding:{elementId:"b",fixedPoint:[-.02,.5001]}})})));
 assert.equal(inspectNativeDrawing(fixed,native,2).matches,true);assert.deepEqual(inspectNativeDrawing(fixed,native,2).summary.connectors[0].fixedRoute,route);
 for(const mutate of [
  e=>e.fixedSegments.splice(1,1),e=>{e.fixedSegments[2].index=3;},e=>{e.fixedSegments[1].end[0]+=10;},
  e=>{e.points[2][1]+=10;},e=>{e.startIsSpecial=true;},e=>{e.fixedSegments.reverse();}
 ]){const copy=structuredClone(native);mutate(edge(copy));assert.equal(inspectNativeDrawing(fixed,copy,2).matches,false);}
 projectNativeDrawing(fixed,s=>{const e=edge(s);assert.equal("manualRoute" in e,false);e.points[2][0]+=5;e.fixedSegments[1].start[1]+=8;e.start.id="wrong";return s.map((e,i)=>({...e,index:"a"+i}));});
 assert.deepEqual(fixed,before);
});

test("advanced routes use both travel axes, reverse ordering, and can return to aligned endpoints without a collapsed interior leg",()=>{
 const reverse=applyDotsDrawingBatch(seed(120,-500),[op([lane("horizontal",-100),lane("vertical",-100),lane("horizontal",-350)])]);
 assert.deepEqual(global(edge(reverse)),[[90,-5],[90,-100],[-100,-100],[-100,-350],[210,-350],[210,-415]]);
 const aligned=applyDotsDrawingBatch(seed(500,0),[op()]);assert.deepEqual(global(edge(aligned)),[[185,40],[240,40],[240,-80],[400,-80],[400,40],[495,40]]);
});

test("native advanced waypoint import reconstructs typed route and remaps all endpoints, rejecting partial and unordered segments",()=>{
 const shape=(id,x,y)=>({type:"rectangle",id,x,y,width:180,height:80,angle:0,groupIds:[],frameId:null,locked:false,isDeleted:false,boundElements:[{id:"edge",type:"arrow"}]});
 const a=shape("a",0,0),b=shape("b",500,200);
 const connector={type:"arrow",id:"edge",x:185,y:40,width:310,height:320,angle:0,groupIds:[],frameId:null,locked:false,isDeleted:false,elbowed:true,strokeColor:"#123abc",endArrowhead:"triangle",
  points:[[.5,0],[55,0],[55,-120],[215,-120],[215,200],[309.5,200]],fixedSegments:[{index:2,start:[55,0],end:[55,-120]},{index:3,start:[55,-120],end:[215,-120]},{index:4,start:[215,-120],end:[215,200]}],
  startBinding:{elementId:"a",fixedPoint:[1+5/180,.5001],focus:0,gap:0},endBinding:{elementId:"b",fixedPoint:[-5/180,.5001],focus:0,gap:0},startIsSpecial:false,endIsSpecial:false};
 const doc={type:"excalidraw",version:2,elements:[a,b,connector],files:{}};
 const imported=parseNativeDocument(doc,["a","b","edge"]),ids=Object.fromEntries(imported.idMap.elements.map(m=>[m.source,m.id]));
 assert.deepEqual(edge(imported.elements,ids.edge).manualRoute,route);assert.deepEqual(edge(imported.elements,ids.edge).start,{id:ids.a});assert.deepEqual(edge(imported.elements,ids.edge).end,{id:ids.b});assert.deepEqual(global(edge(imported.elements,ids.edge)),[[185,40],[240,40],[240,-80],[400,-80],[400,240],[495,240]]);
 for(const mutate of [
  e=>e.fixedSegments.splice(1,1),e=>e.fixedSegments.reverse(),e=>{e.fixedSegments[1].index=4;},e=>{e.fixedSegments[1].end[1]+=50;},e=>{e.points[3][1]+=50;},e=>{e.endIsSpecial=true;},e=>{e.endBinding.fixedPoint=[0,0];},e=>{e.width+=10;}
 ]){const copy=structuredClone(doc);mutate(copy.elements[2]);assert.throws(()=>parseNativeDocument(copy));}
});

// Integration: prospective text-group geometry must traverse the same
// connector rebuild path and must never silently discard an ordered route.
test("prospective text-containing group scale preserves compatible advanced bound route or rejects atomically",()=>{
 const fixed=applyDotsDrawingBatch(seed(),[op(),{type:"add_text",id:"note",x:260,y:-200,text:"Scale note",typography:{fontFamily:2,fontSize:20}},{type:"group",groupId:"group",ids:["a","b","note"]}]);
 const before=structuredClone(fixed),metrics=new Map([["note",{width:100,height:24,prospective:{width:120,height:28.8}}]]);
 const scaled=applyDotsDrawingBatch(fixed,[{type:"scale_group",groupId:"group",factor:1.2}],metrics);assert.deepEqual(edge(scaled).manualRoute,route);assert.equal(scaled.find(e=>e.id==="note").fontSize,24);assert.deepEqual(edge(scaled).fixedSegments.map(s=>s.index),[2,3,4]);
 assert.deepEqual(fixed,before);
 assert.throws(()=>applyDotsDrawingBatch(fixed,[{type:"scale_group",groupId:"group",factor:.5}],new Map([["note",{width:100,height:24,prospective:{width:50,height:12}}]])));assert.deepEqual(fixed,before);
});

test("complete structured copy retains every fixed interior lane and remaps its internal edge",()=>{
 const original=applyDotsDrawingBatch(seed(),[op(),{type:"group",groupId:"g",ids:["a","b"]},{type:"add_frame",id:"f",name:"Frame",x:-100,y:-200,width:900,height:600,ids:["a","b"]}]);
 const before=structuredClone(original),copy=applyDotsDrawingBatch(original,[{type:"duplicate_structure",items:["a","b","edge","f"].map(id=>({id,newId:"c_"+id})),groups:[{id:"g",newId:"c_g"}],dx:100,dy:1000}]);
 assert.deepEqual(original,before);assert.deepEqual(edge(copy,"c_edge").manualRoute,[lane("vertical",340),lane("horizontal",920),lane("vertical",500)]);assert.equal(edge(copy,"c_edge").frameId,"c_f");assert.deepEqual(edge(copy,"c_edge").start,{id:"c_a"});assert.deepEqual(edge(copy,"c_edge").end,{id:"c_b"});assert.deepEqual(edge(copy,"c_edge").fixedSegments.map(s=>s.index),[2,3,4]);
});

test("typed style copy preserves multi-waypoint connector geometry and endpoint references",()=>{
 const source=applyDotsDrawingBatch(seed(),[op(),{type:"add_line",kind:"arrow",id:"styleArrow",points:[[100,700],[300,700]],style:{strokeColor:"#445566",strokeWidth:4},heads:{end:"diamond"}}]);
 const before=edge(source),after=edge(applyDotsDrawingBatch(source,[{type:"apply_style_from",sourceId:"styleArrow",ids:["edge"]}]));
 for(const key of ["x","y","points","fixedSegments","manualRoute","start","end"])assert.deepEqual(after[key],before[key]);assert.equal(after.strokeColor,"#445566");assert.equal(after.strokeWidth,4);assert.equal(after.endArrowhead,"diamond");
});
