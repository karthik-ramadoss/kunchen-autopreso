import assert from "node:assert/strict";
import {test} from "node:test";
import {createRenderedExport,renderedExportAppearance} from "../public/native-rendered-export.js";

const appearance=renderedExportAppearance({viewBackgroundColor:"#fffdf8",theme:"light",frameRendering:{enabled:true,name:true,clip:true,outline:true},scrollX:200,zoom:{value:0.5}});
const box={id:"box",type:"rectangle",x:0,y:0,width:100,height:80};
const text={id:"caption",type:"text",fontFamily:5,originalText:"Caption"};
const deps=()=>{let calls=0;return {get calls(){return calls;},fontFamilies:{Helvetica:2,Excalifont:5},fontSet:{ready:Promise.resolve(),status:"loaded",check:()=>false,*[Symbol.iterator](){}},
  getCommonBounds:()=>[0,0,100,80],exportToBlob:async()=>{calls++;throw new Error("Unexpected native render");},exportToSvg:async()=>{calls++;throw new Error("Unexpected native render");},serializeSvg:()=>""};};
const input=(format,native,extra={})=>({format,native,files:{},appearance,current:()=>true,...extra});

test("rendered export appearance is finite and excludes editable scene, viewport and arbitrary app state",()=>{
  assert.deepEqual(appearance,{exportBackground:true,viewBackgroundColor:"#fffdf8",exportWithDarkMode:false,exportEmbedScene:false,exportScale:1,frameRendering:{enabled:true,outline:true,name:true,clip:true}});
  assert.deepEqual(renderedExportAppearance({viewBackgroundColor:"#123456",theme:"dark",frameRendering:{enabled:true,name:false,clip:false,outline:false}}),{exportBackground:true,viewBackgroundColor:"#123456",exportWithDarkMode:true,exportEmbedScene:false,exportScale:1,frameRendering:{enabled:true,outline:false,name:false,clip:false}});
  assert.throws(()=>renderedExportAppearance({viewBackgroundColor:"transparent",theme:"light"}),/appearance/);
});
test("empty, out-of-bounds and portable text/font-dependent scenes reject before native export",async()=>{
  const d=deps();
  await assert.rejects(()=>createRenderedExport(input("png",[]),d),/Empty drawing/);
  await assert.rejects(()=>createRenderedExport(input("png",[box]),{...d,getCommonBounds:()=>[-100,0,8000,100]}),/Natural export bounds/);
  await assert.rejects(()=>createRenderedExport(input("svg",[box,text]),d),/Portable SVG with text/);
  await assert.rejects(()=>createRenderedExport(input("svg",[{id:"frame",type:"frame"}]),d),/Portable SVG with text/);
  await assert.rejects(()=>createRenderedExport(input("png",[text]),d),/font is not already ready/);
  assert.equal(d.calls,0);
});
test("font readiness is a read-only precondition and stale context cancels before native rendering",async()=>{
  let release=()=>{};const d=deps(),fontSet={ready:new Promise(resolve=>{release=()=>resolve(undefined);}),status:"loaded",check:()=>true,*[Symbol.iterator](){yield {family:"Excalifont"};yield {family:"Xiaolai"};}};
  let current=true;
  const pending=createRenderedExport(input("png",[text],{current:()=>current}),{...d,fontSet});
  current=false;release();await assert.rejects(()=>pending,/Current drawing or export appearance changed/);assert.equal(d.calls,0);
});

test("unrecognized generated rounded image clipping fails closed before SVG serialization",async()=>{
  const d=deps(),image={id:"photo",type:"image",width:100,height:80,roundness:{type:3},crop:null};
  let serialized=false;
  await assert.rejects(()=>createRenderedExport(input("svg",[image]),{...d,exportToSvg:async()=>({querySelectorAll:()=>[]}),serializeSvg:()=>{serialized=true;return "";}}),/rounded image SVG clipping could not be qualified/);
  assert.equal(serialized,false);
});
