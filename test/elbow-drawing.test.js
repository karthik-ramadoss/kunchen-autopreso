import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {applyDotsDrawingBatch,drawingBatchSchema} from "../src/dots-drawing.js";

const add=(id,x,y)=>({type:"add_box",id,label:id,x,y,width:180,height:80});
const connect=(route)=>({type:"connect",id:"link",from:"first",to:"second",...(route ? {route} : {})});
const link=scene=>scene.find(e=>e.id==="link");
function orthogonal(arrow, bent=true) {
  assert.equal(arrow.elbowed,true);
  assert.deepEqual(arrow.start,{id:"first"});
  assert.deepEqual(arrow.end,{id:"second"});
  assert.ok(arrow.points.length >= (bent?3:2));
  assert.ok(arrow.points.every(([x,y])=>Number.isFinite(x)&&Number.isFinite(y)));
  for(let i=1;i<arrow.points.length;i++){
    const [x,y]=arrow.points[i], [px,py]=arrow.points[i-1];
    assert.ok((x===px)!==(y===py),"each segment is straight, nonzero and axis-aligned");
  }
}

test("typed explicit elbow route accepts only bounded known routing choices",()=>{
  const identity={generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"route"};
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[connect("elbow")]}).success,true);
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[connect("straight")]}).success,true);
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[connect()]}).success,true);
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[connect("custom")]}).success,false);
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[{...connect("elbow"),points:[[0,0]]}]}).success,false);
  assert.equal(drawingBatchSchema.safeParse({...identity,operations:[{type:"route_connector",id:"link",route:"elbow"}]}).success,true);
});

test("native elbow skeleton uses orthogonal facing edges and preserves routing through moves",()=>{
  let scene=applyDotsDrawingBatch([],[add("first",0,0),add("second",360,200),connect("elbow")]);
  let old=structuredClone(link(scene));
  orthogonal(old);
  for(const [x,y] of [[-390,240],[20,300],[400,-270],[400,0]]){
    scene=applyDotsDrawingBatch(scene,[{type:"move",id:"second",x,y}]);
    orthogonal(link(scene),y!==0);
    assert.notDeepEqual(link(scene).points,old.points);
    old=structuredClone(link(scene));
  }
  // Convert the same connector without duplicating or changing identity.
  scene=applyDotsDrawingBatch(scene,[{type:"route_connector",id:"link",route:"straight"}]);
  assert.equal(link(scene).elbowed??false,false);
  assert.equal(link(scene).points.length,2);
  assert.equal(scene.length,3);
  scene=applyDotsDrawingBatch(scene,[{type:"route_connector",id:"link",route:"elbow"}]);
  orthogonal(link(scene),false);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"route_connector",id:"first",route:"elbow"}]),/connector/i);
  assert.throws(()=>applyDotsDrawingBatch(scene,[{type:"route_connector",id:"missing",route:"elbow"}]),/connector/i);
});

test("omitted route remains the prior straight connector and preserves original move behavior",()=>{
  let scene=applyDotsDrawingBatch([],[add("first",0,0),add("second",360,200),connect()]);
  assert.equal(link(scene).elbowed??false,false);
  assert.equal(link(scene).points.length,2);
  scene=applyDotsDrawingBatch(scene,[{type:"move",id:"second",x:380,y:-200}]);
  assert.equal(link(scene).elbowed??false,false);
  assert.equal(link(scene).points.length,2);
});
