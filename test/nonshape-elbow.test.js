import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply,requiredTextMetrics} from "../src/dots-drawing.js";
import {inspectNativeDrawing} from "../public/native-drawing-receipt.js";
const by=(s,id)=>s.find(e=>e.id===id);
const img={type:"add_image",id:"photo",assetId:"a".repeat(64),x:20,y:180,width:100,height:100};
const frame={type:"add_frame",id:"panel",name:"Panel",x:800,y:300,width:180,height:140,ids:[]};
const box={type:"add_shape",id:"node",kind:"rectangle",x:360,y:20,width:100,height:100};
const text={type:"add_text",id:"note",x:1200,y:530,text:"Native note",typography:{fontFamily:2,fontSize:20}};
const dims=new Map([["note",{width:90,height:23}]]);
const lanes=[{axis:"vertical",coordinate:550},{axis:"horizontal",coordinate:200},{axis:"vertical",coordinate:700}];
test("bounded elbow routing supports image/frame and fresh measured text targets and retains manual route on compatible transforms",()=>{
 const s=apply([],[img,frame,box,text,{type:"connect",id:"imageEdge",from:"photo",to:"node",route:"elbow"},{type:"connect",id:"frameEdge",from:"node",to:"panel",route:"elbow"}]);
 assert.equal(by(s,"imageEdge").elbowed,true);assert.equal(by(s,"imageEdge").points.length,4);
 const fixed=apply(s,[{type:"set_elbow_route",id:"frameEdge",lanes}]);assert.deepEqual(by(fixed,"frameEdge").manualRoute,lanes);assert.equal(by(fixed,"frameEdge").fixedSegments.length,3);
 const moved=apply(fixed,[{type:"move",id:"panel",x:820,y:320}]);assert.deepEqual(by(moved,"frameEdge").manualRoute,lanes);
 const connect={type:"connect",id:"textEdge",from:"panel",to:"note",route:"elbow"};assert.deepEqual(requiredTextMetrics(moved,[connect]),["note"]);assert.throws(()=>apply(moved,[connect]),/measured/i);
 const bound=apply(moved,[connect],dims);assert.deepEqual(by(bound,"textEdge").textEndpointDimensions,{note:{width:90,height:23}});
 const set={type:"set_elbow_lane",id:"textEdge",axis:"vertical",coordinate:1100};assert.deepEqual(requiredTextMetrics(bound,[set]),["note"]);assert.throws(()=>apply(bound,[set],new Map([["note",{width:91,height:23}]])),/accepted connector/);const withLane=apply(bound,[set],dims);assert.deepEqual(by(withLane,"textEdge").manualLane,{axis:"vertical",coordinate:1100});
 const release={type:"release_elbow_lane",id:"textEdge"};assert.deepEqual(requiredTextMetrics(withLane,[release]),["note"]);assert.equal(by(apply(withLane,[release],dims),"textEdge").fixedSegments.length,0);
 assert.throws(()=>apply(withLane,[{type:"move",id:"note",x:1000,y:530}],dims));assert.deepEqual(by(withLane,"note").x,1200);
});

test("actual rectangular elbow receipt rejects wrong fixed points, interior path, gap and missing reciprocal link",()=>{
 const scene=apply(apply([],[img,frame,{type:"connect",id:"edge",from:"photo",to:"panel",route:"elbow"}]),[{type:"set_elbow_lane",id:"edge",axis:"vertical",coordinate:450}]);const edge=by(scene,"edge"),asset={id:"a".repeat(64),mimeType:"image/png",dataURL:"synthetic"};
 const binding=(target,point)=>({elementId:target.id,focus:0,gap:0,fixedPoint:[(edge.x+point[0]-target.x)/target.width,(edge.y+point[1]-target.y)/target.height]});
 const native=scene.map((e,i)=>({...e,index:"a"+i,frameId:null,locked:false,groupIds:[],boundElements:e.id==="edge"?[]:[{id:"edge",type:"arrow"}],...(e.id==="edge"?{startBinding:binding(by(scene,"photo"),e.points[0]),endBinding:binding(by(scene,"panel"),e.points.at(-1)),startIsSpecial:false,endIsSpecial:false}:{})}));
 const receipt=n=>inspectNativeDrawing(scene,n,1,{[asset.id]:asset},{[asset.id]:asset}).matches;assert.equal(receipt(native),true);
 for(const mutate of [n=>by(n,"edge").startBinding.fixedPoint[0]+=.2,n=>by(n,"edge").startBinding.gap=8,n=>by(n,"edge").points[1][0]+=10,n=>by(n,"edge").fixedSegments[0].index=3,n=>by(n,"photo").boundElements=[],n=>by(n,"edge").endIsSpecial=true]){const bad=structuredClone(native);mutate(bad);assert.equal(receipt(bad),false);}
});
