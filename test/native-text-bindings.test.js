import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch,requiredTextMetrics} from "../src/dots-drawing.js";
import {inspectNativeDrawing} from "../public/native-drawing-receipt.js";
const by=(s,id)=>s.find(e=>e.id===id);
const text={type:"add_text",id:"note",x:20,y:20,text:"Note",typography:{fontSize:20}};
const shape={type:"add_shape",id:"box",kind:"rectangle",x:300,y:20,width:100,height:100};
const metrics=new Map([["note",{width:50,height:25}]]);
const connect={type:"connect",id:"edge",from:"note",to:"box"};
test("measured text endpoint is explicit and rebuilds only with fresh current metrics",()=>{
 const s=applyDotsDrawingBatch([],[text,shape]);
 assert.deepEqual(requiredTextMetrics(s,[connect]),["note"]);
 assert.throws(()=>applyDotsDrawingBatch(s,[connect]),/measured/i);
 assert.throws(()=>applyDotsDrawingBatch(s,[connect,{type:"move",id:"box",x:400,y:20}],metrics),/single operation/i);
 const bound=applyDotsDrawingBatch(s,[connect],metrics),edge=by(bound,"edge");
 assert.deepEqual(edge.textEndpointDimensions,{note:{width:50,height:25}});
 assert.deepEqual(requiredTextMetrics(bound,[{type:"move",id:"box",x:400,y:20}]),["note"]);
 assert.throws(()=>applyDotsDrawingBatch(bound,[{type:"move",id:"box",x:400,y:20}]),/measured/i);
 const moved=applyDotsDrawingBatch(bound,[{type:"move",id:"box",x:400,y:20}],new Map([["note",{width:52,height:25}]]));
 assert.deepEqual(by(moved,"edge").textEndpointDimensions,{note:{width:52,height:25}});
 assert.notDeepEqual(by(moved,"edge").points,edge.points);
 assert.equal(by(moved,"note").width,undefined);
 assert.throws(()=>applyDotsDrawingBatch(bound,[{type:"resize_text",id:"note",fontSize:25}]),/bound/i);
 assert.throws(()=>applyDotsDrawingBatch(bound,[{type:"set_text",id:"note",text:"Different"}]),/bound/i);
 const elbow=by(applyDotsDrawingBatch(bound,[{type:"route_connector",id:"edge",route:"elbow"}],metrics),"edge");assert.equal(elbow.elbowed,true);assert.deepEqual(elbow.textEndpointDimensions,{note:{width:50,height:25}});
 assert.throws(()=>applyDotsDrawingBatch(bound,[{type:"duplicate",items:[{id:"note",newId:"n2"},{id:"box",newId:"b2"},{id:"edge",newId:"e2"}],dx:500,dy:500}],metrics),/text.*bound|bound.*text/i);
 const after=applyDotsDrawingBatch(bound,[{type:"delete",ids:["edge"]},{type:"set_text",id:"note",text:"Updated"}]);assert.equal(by(after,"note").text,"Updated");
});
test("text endpoint receipt requires measured dimensions and reciprocal arrow refs",()=>{
 const s=applyDotsDrawingBatch([],[text,shape]);const scene=applyDotsDrawingBatch(s,[connect],metrics);
 const native=scene.map((e,i)=>({...e,index:"a"+i,groupIds:[],frameId:null,locked:false,boundElements:scene.filter(a=>a.start?.id===e.id||a.end?.id===e.id).map(a=>({id:a.id,type:"arrow"})),...(e.id==="note"?{width:50,height:25}:{}),...(e.start?{startBinding:{elementId:e.start.id,focus:0,gap:8},endBinding:{elementId:e.end.id,focus:0,gap:8}}:{})}));
 assert.equal(inspectNativeDrawing(scene,native,1).matches,true);
 for(const mutate of [a=>{by(a,"note").width=55;},a=>{by(a,"note").boundElements=[];},a=>{by(a,"note").boundElements.push({id:"phantom",type:"arrow"});}]){const bad=structuredClone(native);mutate(bad);assert.equal(inspectNativeDrawing(scene,bad,1).matches,false);}
});

test("integrated explicit selection measures external text endpoint and preserves bound geometry",()=>{
 const scene=applyDotsDrawingBatch(applyDotsDrawingBatch([],[text,shape]),[connect],metrics);
 const op={type:"move_selection",ids:["box"],dx:100,dy:30};assert.deepEqual(requiredTextMetrics(scene,[op]),["note"]);
 const moved=applyDotsDrawingBatch(scene,[op],metrics);assert.deepEqual(by(moved,"edge").textEndpointDimensions,{note:{width:50,height:25}});assert.notDeepEqual(by(moved,"edge").points,by(scene,"edge").points);
 const scale={type:"scale_selection",ids:["note"],factor:1.5};
 assert.throws(()=>applyDotsDrawingBatch(scene,[scale],metrics),/prospective/i);
 const observed=new Map([["note",{width:50,height:25,prospective:{width:75,height:37.5}}]]);
 const scaled=applyDotsDrawingBatch(scene,[scale],observed);assert.deepEqual(by(scaled,"edge").textEndpointDimensions,{note:{width:75,height:37.5}});assert.equal(by(scaled,"note").fontSize,30);
 assert.deepEqual(by(scene,"edge").textEndpointDimensions,{note:{width:50,height:25}});
});
