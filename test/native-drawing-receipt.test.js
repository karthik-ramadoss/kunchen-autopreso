import assert from "node:assert/strict";
import {test} from "node:test";
import {inspectNativeDrawing} from "../public/native-drawing-receipt.js";

test("native scene receipt requires accurate primitive geometry, style, labels and no phantom objects",()=>{
  const expected=[
    {id:"a",type:"ellipse",x:0,y:0,width:220,height:120,strokeColor:"#112233",label:{id:"__label_a",text:"A",fontSize:16}},
    {id:"p",type:"line",x:300,y:300,points:[[0,0],[20,10]],strokeWidth:4},
    {id:"t",type:"text",x:0,y:300,text:"caption",fontFamily:2,fontSize:18},
  ];
  const native=[
    {...expected[0],index:"a0",boundElements:[{type:"text",id:"__label_a"}]},
    {id:"__label_a",index:"a1",type:"text",containerId:"a",text:"A",fontSize:16,x:90,y:40,width:30,height:20},
    {...expected[1],index:"a2",width:20,height:10},
    {...expected[2],index:"a3",width:60,height:25},
  ];
  assert.equal(inspectNativeDrawing(expected,native,3).matches,true);
  for(const mutation of [
    n=>{n[0].width=221;},n=>{n[0].angle=0.1;},n=>{n[0].strokeColor="#332211";},
    n=>{n[0].boundElements=[];},n=>{n[1].containerId="wrong";},
    n=>{n[1].fontSize=18;},n=>{n[1].x=-30;},
    n=>{n[2].points=[[0,0],[20,15]];},n=>{n[3].fontFamily=3;},
    n=>{n[2].index="a0";},n=>{[n[1],n[2]]=[n[2],n[1]];},
    n=>{n.push({id:"phantom",type:"rectangle"});},
  ]){
    const altered=structuredClone(native); mutation(altered);
    assert.equal(inspectNativeDrawing(expected,altered,3).matches,false);
  }
});

test("native receipt rejects structured group, frame, freehand pressure, lock and layer divergence",()=>{
  const expected=[
    {id:"a",type:"rectangle",x:10,y:10,width:100,height:80,groupIds:["g"],frameId:"f",locked:true,label:{id:"__label_a",text:"A"}},
    {id:"ink",type:"freedraw",x:20,y:120,width:30,height:20,points:[[0,0],[30,20]],pressures:[0.2,0.8],simulatePressure:false,groupIds:["g"],frameId:"f"},
    {id:"f",type:"frame",name:"Frame",x:0,y:0,width:200,height:200,children:["a","ink"]},
  ];
  const native=[
    {...expected[0],index:"a0",boundElements:[{type:"text",id:"__label_a"}]},
    {id:"__label_a",index:"a1",type:"text",containerId:"a",text:"A",x:40,y:25,width:20,height:20,groupIds:["g"],frameId:"f",locked:true},
    {...expected[1],index:"a2"},
    {...expected[2],index:"a3"},
  ];
  assert.equal(inspectNativeDrawing(expected,native,1).matches,true);
  for(const mutate of [n=>{n[1].locked=false;},n=>{n[2].frameId=null;},n=>{n[0].groupIds=[];},n=>{n[2].pressures=[0.1,0.8];},n=>{n[3].name="Wrong";},n=>{n[3].width=199;},n=>{[n[2],n[3]]=[n[3],n[2]];}])
    {const altered=structuredClone(native);mutate(altered);assert.equal(inspectNativeDrawing(expected,altered,1).matches,false);}
});

test("image receipt requires native file identity, bytes and geometry",()=>{
 const fileId="a".repeat(64),expected=[{id:"image",type:"image",fileId,x:0,y:0,width:120,height:80,scale:[1,1],crop:null,status:"saved"}];
 const actual=[{...expected[0],index:"a0"}],asset={id:fileId,mimeType:"image/png",dataURL:"data:image/png;base64,dGVzdA=="};
 assert.equal(inspectNativeDrawing(expected,actual,1,{[fileId]:asset},{[fileId]:asset}).matches,true);
 assert.equal(inspectNativeDrawing(expected,actual,1,{[fileId]:asset},{}).matches,false);
 assert.equal(inspectNativeDrawing(expected,actual,1,{[fileId]:asset},{[fileId]:{...asset,dataURL:"different"}}).matches,false);
 assert.equal(inspectNativeDrawing(expected,[{...actual[0],x:2}],1,{[fileId]:asset},{[fileId]:asset}).matches,false);
});

test("native receipt distinguishes explicit adaptive zero and nondefault values from sharp/default or altered metadata",()=>{
 for(const expectedRadius of [{type:3,value:0},{type:3,value:24.5}]){
  const shape={id:"r",type:"rectangle",x:0,y:0,width:120,height:80,roundness:expectedRadius};
  const actual={...shape,index:"a0"};
  assert.equal(inspectNativeDrawing([shape],[actual],1).matches,true);
  for(const invalid of [null,{type:3},{type:3,value:32},{type:2,value:expectedRadius.value},{...expectedRadius,extra:0}]){
   assert.equal(inspectNativeDrawing([shape],[{...actual,roundness:invalid}],1).matches,false);
  }
 }
});
