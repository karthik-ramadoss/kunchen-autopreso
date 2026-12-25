import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply,drawingBatchSchema,validateCombinedDrawing} from "../src/dots-drawing.js";
const shape=(id,x,y,extras={})=>({type:"add_shape",id,kind:"rectangle",x,y,width:200,height:160,...extras});
const safe=operations=>drawingBatchSchema.safeParse({generation:randomUUID(),connectionId:randomUUID(),sessionId:1,revision:0,requestId:"overlap",operations});
test("intentional pair overlap is explicit, retained, and not transferable",()=>{
 const a=shape("a",0,0),b=shape("b",100,0);const base=apply([],[a]);
 assert.throws(()=>apply(base,[b]),/gap/);
 assert.equal(safe([{...b,allowOverlap:true}]).success,true);
 let scene=apply(base,[{...b,allowOverlap:true}]);assert.equal(scene.length,2);
 assert.doesNotThrow(()=>validateCombinedDrawing(scene));
 scene=apply(scene,[{type:"move",id:"b",x:120,y:0}]);
 assert.throws(()=>apply(scene,[shape("c",50,0)]),/gap/);
 assert.throws(()=>apply(scene,[{type:"duplicate",items:[{id:"b",newId:"c"}],dx:10,dy:0}]),/gap/);
 scene=apply(scene,[{type:"move",id:"b",x:300,y:0}]);
 assert.throws(()=>apply(scene,[{type:"move",id:"b",x:120,y:0}]),/gap/);
 assert.doesNotThrow(()=>apply(scene,[{type:"move",id:"b",x:120,y:0,allowOverlap:true}]));
});
test("native bound label wrap and placement are shape-only and bounded",()=>{
 const operation=shape("a",0,0,{label:"Purposeful label with several words",labelStyle:{fontSize:16,verticalAlign:"bottom",wrap:true}});
 const parsed=safe([operation]);assert.equal(parsed.success,true);
 let scene=apply([],parsed.data.operations);assert.equal(scene[0].label.verticalAlign,"bottom");assert.equal(scene[0].label.wrap,true);
 assert.throws(()=>apply([],[{...operation,labelStyle:{fontSize:16}}]),/Label does not fit/);
 assert.equal(safe([{type:"add_text",id:"t",x:0,y:0,text:"text",typography:{verticalAlign:"bottom"}}]).success,false);
 scene=apply(scene,[{type:"set_label",id:"a",label:"New label",labelStyle:{verticalAlign:"top"}}]);
 assert.equal(scene[0].label.verticalAlign,"top");assert.equal(scene[0].label.wrap,true);
 assert.throws(()=>apply(scene,[{type:"set_label",id:"a",label:"A long label that will not fit in a tiny rectangle",labelStyle:{fontSize:64}}]),/Label does not fit/);
});
import {matchesBoundLabelLayout,matchesWrappedLabelText} from "../public/native-drawing-receipt.js";
import {projectNativeDrawing} from "../public/native-drawing-projection.js";
test("native receipt rejects unfaithful label placement and content",()=>{
 const rect={type:"rectangle",x:10,y:20,width:200,height:150};
 const expected={verticalAlign:"bottom",textAlign:"right"};
 const actual={textAlign:"right",verticalAlign:"bottom",autoResize:true,width:50,height:30,x:155,y:135,text:"A wrapped\nlabel",originalText:"A wrapped label"};
 assert.equal(matchesBoundLabelLayout(rect,actual,expected),true);
 assert.equal(matchesBoundLabelLayout(rect,{...actual,y:95},expected),false);
 assert.equal(matchesBoundLabelLayout(rect,{...actual,verticalAlign:"top"},expected),false);
 assert.equal(matchesBoundLabelLayout(rect,{...actual,width:250},expected),false);
 assert.equal(matchesWrappedLabelText("A wrapped label",actual),true);
 assert.equal(matchesWrappedLabelText("A wrapped label",{...actual,text:"A wrong label"}),false);
 assert.equal(matchesWrappedLabelText("A wrapped label",{...actual,originalText:"Other"}),false);
 const scene=apply([],[shape("a",0,0),shape("b",100,0,{allowOverlap:true,label:"Label",labelStyle:{wrap:true,verticalAlign:"top"}})]);
 projectNativeDrawing(scene,(skeletons)=>{
   assert.equal(Object.hasOwn(skeletons[1],"overlapWith"),false);
   assert.equal(Object.hasOwn(skeletons[1].label,"wrap"),false);
   assert.equal(skeletons[1].label.verticalAlign,"top");
   return skeletons;
 });
});
test("whole-group overlap authorization respects bounds and stable pair identity",()=>{
 let scene=apply([],[shape("a",0,0),shape("b",300,0),shape("c",650,0),{type:"group",groupId:"g",ids:["a","b"]}]);
 assert.throws(()=>apply(scene,[{type:"move_group",groupId:"g",dx:250,dy:0}]),/gap/);
 scene=apply(scene,[{type:"move_group",groupId:"g",dx:250,dy:0,allowOverlap:true}]);
 assert.deepEqual(scene.find(e=>e.id==="b").overlapWith,["c"]);
 assert.throws(()=>apply(scene,[{type:"move_group",groupId:"g",dx:-11000,dy:0,allowOverlap:true}]),/bounds/);
 scene=apply(scene,[{type:"move_group",groupId:"g",dx:-250,dy:0}]);
 assert.equal(scene.find(e=>e.id==="b").overlapWith,undefined);
 assert.throws(()=>apply(scene,[{type:"move_group",groupId:"g",dx:250,dy:0}]),/gap/);
});

test("native wrapped labels preserve internal whitespace and permit only actual line boundaries",()=>{
 const wrap=(originalText,text)=>matchesWrappedLabelText(originalText,{originalText,text});
 assert.equal(wrap("Start Stop","Start\nStop"),true);assert.equal(wrap("Two  spaces","Two\nspaces"),true);
 assert.equal(wrap("LongToken","Long\nToken"),true);assert.equal(wrap("A  B","A  B"),true);
 for(const text of ["S tartStop","StartStop","Start  Stop","Start\tStop"])assert.equal(wrap("Start Stop",text),false);
});
