import assert from "node:assert/strict";
import {test} from "node:test";
import {applyDotsDrawingBatch as apply} from "../src/dots-drawing.js";
import {matchesArrowLabelLayout} from "../public/native-drawing-receipt.js";
test("curved even arrow label is allowed but cannot pass without fresh native projection receipt",()=>{
 const scene=apply([],[{type:"add_line",kind:"arrow",id:"curve",points:[[0,0],[100,100],[200,120],[300,0]],style:{roundness:"round",roughness:2}},{type:"set_label",id:"curve",label:"Curve"}]);
 const arrow={...scene[0],seed:99},label={id:"__label_curve",text:"Curve",originalText:"Curve",fontSize:18,width:40,height:25,x:133,y:96,angle:0,autoResize:true,textAlign:"center",verticalAlign:"middle"};
 const projected={id:"__label_curve",seed:99,x:133,y:96,width:40,height:25};
 assert.equal(matchesArrowLabelLayout(arrow,label,arrow.label),false);
 assert.equal(matchesArrowLabelLayout(arrow,label,arrow.label,projected),true);
 assert.equal(matchesArrowLabelLayout(arrow,{...label,y:110},arrow.label,projected),false);
 assert.equal(matchesArrowLabelLayout({...arrow,seed:100},label,arrow.label,projected),false);
});
import {captureCurveLabelGeometry,curveSeedFor} from "../public/native-arrow-label.js";
import {projectNativeDrawing} from "../public/native-drawing-projection.js";
test("curve native projection snapshot is detached from renderer mutation and includes only typed deterministic seed",()=>{
 const scene=apply([],[{type:"add_line",kind:"arrow",id:"curve",points:[[0,0],[100,100],[200,120],[300,0]],style:{roundness:"round"}},{type:"set_label",id:"curve",label:"Curve"}]);
 const n=projectNativeDrawing(scene,skeletons=>{
  const [a]=skeletons;assert.equal(a.seed,curveSeedFor("curve"));assert.equal(Object.hasOwn(a.label,"wrap"),false);
  return [{...a,id:"curve"},{id:"__label_curve",type:"text",containerId:"curve",x:122,y:88,width:40,height:30}];
 });
 const snapshot=captureCurveLabelGeometry(scene,n);const label=n.find(e=>e.containerId);
 assert.equal(snapshot.get("curve").x,122);
 label.x=999;assert.equal(snapshot.get("curve").x,122);
});
