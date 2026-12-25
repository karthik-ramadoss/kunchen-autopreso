import assert from "node:assert/strict";
import {test} from "node:test";
import {normalizeRenderedExportOptions,selectRenderedContent} from "../public/rendered-export-scope.js";

const scene=[{id:"frame",type:"frame"},{id:"a",type:"rectangle",frameId:"frame"},{id:"label",type:"text",containerId:"a",frameId:"frame"},{id:"b",type:"rectangle",frameId:"frame"},{id:"edge",type:"arrow",frameId:"frame",startBinding:{elementId:"a"},endBinding:{elementId:"b"}},{id:"outside",type:"rectangle"}];
test("render export selection preserves supplied order and native label/frame dependencies without implicit unrelated objects",()=>{
 assert.deepEqual(selectRenderedContent(scene,["a"],"selected").elements.map(e=>e.id),["a","label"]);
 assert.deepEqual(selectRenderedContent(scene,["frame"],"selected").elements.map(e=>e.id),["frame","a","label","b","edge"]);
 const frame=selectRenderedContent(scene,["frame"],"frame");assert.equal(frame.frameId,"frame");assert.deepEqual(frame.elements.map(e=>e.id),["frame","a","label","b","edge"]);
 for(const [ids,scope] of [[[],"selected"],[["label"],"selected"],[["edge"],"selected"],[["a","edge"],"selected"],[["a"],"frame"],[["frame","outside"],"frame"]]){assert.throws(()=>selectRenderedContent(scene,ids,scope));}
 assert.deepEqual(selectRenderedContent(scene,["outside"],"whole").elements,scene);
});
test("render export controls are explicit native 1/2/3x scales and bounded padding, with frame-only native overrides",()=>{
 assert.deepEqual(normalizeRenderedExportOptions({scope:"selected",scale:2,padding:20,background:false,frame:{name:false}}),{scope:"selected",scale:2,padding:20,background:false,frame:{name:false}});
 assert.deepEqual(normalizeRenderedExportOptions({scope:"frame",scale:3,padding:20,background:false,frame:{name:true,outline:true}}),{scope:"frame",scale:3,padding:0,background:false,frame:{enabled:true,name:false,outline:false,clip:true}});
 const invalid=/** @type {any[]} */ ([{scale:0},{scale:1.5},{padding:-1},{padding:2049},{background:"false"},{scope:"other"},{frame:{clip:1}}]);
 for(const option of invalid)assert.throws(()=>normalizeRenderedExportOptions(option));
});
