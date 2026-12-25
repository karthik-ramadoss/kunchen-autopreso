import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { startServer } from "../src/server.js";
import { connectManualFixture } from "./manual-input-helpers.js";
const crc32=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
function chunk(type,data){const name=Buffer.from(type),buf=Buffer.alloc(data.length+12);buf.writeUInt32BE(data.length);name.copy(buf,4);data.copy(buf,8);buf.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length);return buf;}
function raster(red=255){const header=Buffer.alloc(13);header.writeUInt32BE(2);header.writeUInt32BE(2,4);header[8]=8;header[9]=6;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),chunk("IDAT",deflateSync(Buffer.from([0,red,0,0,255,0,255,0,255,0,0,0,255,255,255,255,0,255]))),chunk("IEND",Buffer.alloc(0))]);}
test("selected local image insertion is atomic, content-addressed and survives semantic history",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const bytes=raster(),data=bytes.toString("base64"),assetId=createHash("sha256").update(bytes).digest("hex");
 const request={revision:0,requestId:"select",id:"photo",x:10,y:20,width:120,height:120,data};
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const bad=await post("/api/preso/image",{...request,data:"aGVsbG8="});assert.equal(bad.status,400);assert.equal((await get()).revision,0);
  const good=await post("/api/preso/image",request);assert.equal(good.status,200);const first=await get();
  assert.equal(first.revision,1);assert.equal(first.elements[0].type,"image");assert.equal(first.elements[0].fileId,assetId);assert.equal(first.assets[assetId].id,assetId);assert.equal(first.assets[assetId].bytes,bytes.length);assert.equal(first.assets[assetId].dataURL,undefined);
  assert.equal((await(await post("/api/preso/image",request)).json()).duplicate,true);assert.equal((await get()).revision,1);
  const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
  assert.equal((await op(1,"move",[{type:"move",id:"photo",x:250,y:150},{type:"resize",id:"photo",width:200,height:160}])).status,200);
  assert.equal((await op(2,"delete",[{type:"delete",ids:["photo"]}])).status,200);assert.deepEqual((await get()).assets,{});
  assert.equal((await op(3,"undo",[{type:"undo"}])).status,200);const restored=await get();assert.equal(restored.elements[0].width,200);assert.deepEqual(restored.assets,first.assets);
  assert.equal((await op(4,"redo",[{type:"redo"}])).status,200);assert.deepEqual((await get()).elements,[]);
  assert.equal((await post("/api/session/reset",{})).status,200);const reset=await get();assert.equal(reset.revision,0);assert.deepEqual(reset.assets,{});assert.deepEqual(reset.history,{undo:0,redo:0});
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("image admission rejects stale, invalid raster, hidden raw data and missing asset without changing history",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const bytes=raster(),data=bytes.toString("base64"),request={revision:0,requestId:"select",id:"photo",x:10,y:20,width:120,height:120,data};
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  const initial=await get(),corrupt=Buffer.from(bytes);corrupt[29]^=1;
  for(const invalid of [{...request,data:corrupt.toString("base64")},{...request,data:"data:image/png;base64,"+data},{...request,path:"not-a-file"},{...request,data:"https://example.invalid/file.png"},{...request,width:0}]){
   assert.equal((await post("/api/preso/image",invalid)).status,400);assert.deepEqual(await get(),initial);
  }
  assert.equal((await post("/api/preso/drawing",{revision:0,requestId:"unknown",operations:[{type:"add_image",id:"unknown",assetId:"a".repeat(64),x:0,y:0,width:120,height:120}]})).status,400);assert.deepEqual(await get(),initial);
  assert.equal((await post("/api/preso/image",request)).status,200);const accepted=await get();
  assert.equal((await post("/api/preso/image",{...request,requestId:"stale",id:"second"})).status,409);assert.deepEqual(await get(),accepted);
  assert.equal((await post("/api/preso/drawing",{revision:1,requestId:"atomic",operations:[{type:"move",id:"photo",x:250,y:200},{type:"add_image",id:"bad",assetId:"b".repeat(64),x:0,y:0,width:100,height:100}]})).status,400);assert.deepEqual(await get(),accepted);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("bounded assets retire after last history reference and reject excess distinct images atomically",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const add=(revision,n,assetNumber=n)=>post("/api/preso/image",{revision,requestId:"image"+n,id:"photo"+n,x:0,y:0,width:100,height:100,data:raster(assetNumber).toString("base64")});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  for(let i=0;i<32;i++)assert.equal((await add(i,i)).status,200);const capped=await get();assert.equal(Object.keys(capped.assets).length,32);
  assert.equal((await add(32,32)).status,400);assert.deepEqual(await get(),capped);
  assert.equal((await op(32,"delete-first",[{type:"delete",ids:["photo0"]}])).status,200);
  assert.equal((await add(33,32)).status,400,"undo history retains first asset");
  // Once 32 further accepted revisions evict every snapshot that references
  // it, the deleted first asset can no longer be reused and admission frees space.
  for(let i=0;i<32;i++)assert.equal((await op(33+i,"move"+i,[{type:"move",id:"photo1",x:i,y:0}])).status,200);
  const retired=await get();assert.equal(retired.revision,65);
  const id0=createHash("sha256").update(raster(0)).digest("hex");
  assert.equal((await op(65,"retired",[{type:"add_image",id:"old",assetId:id0,x:0,y:0,width:100,height:100}])).status,400);assert.deepEqual(await get(),retired);
  assert.equal((await add(65,32)).status,200);const reopened=await get();assert.equal(Object.keys(reopened.assets).length,32);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("image outcome readback distinguishes accepted, still uncertain and definitively stale without reapplication",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});
 const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const check=async(revision,requestId)=>await(await post("/api/preso/image-status",{revision,requestId})).json();
 const add=(revision,requestId,id)=>post("/api/preso/image",{revision,requestId,id,x:0,y:0,width:100,height:100,data:raster().toString("base64")});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await check(0,"image-first")).status,"unconfirmed");
  assert.equal((await add(0,"image-first","photo")).status,200);
  assert.equal((await check(0,"image-first")).status,"accepted");
  assert.equal((await check(0,"image-never")).status,"not-accepted");
  assert.equal((await check(1,"image-never")).status,"unconfirmed");
  assert.equal((await post("/api/preso/drawing",{revision:1,requestId:"delete",operations:[{type:"delete",ids:["photo"]}]})).status,200);
  assert.equal((await check(0,"image-first")).status,"accepted","accepted ledger survives deletion");
  assert.equal((await check(1,"image-never")).status,"not-accepted");
  assert.equal((await(await add(0,"image-first","photo")).json()).duplicate,true);
  const scene=await(await fetch(url+"/api/preso/drawing")).json();assert.equal(scene.revision,2);assert.deepEqual(scene.elements,[]);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("integrated image scope rejects unsupported properties and allows proven ordinary structure",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await post("/api/preso/image",{revision:0,requestId:"img",id:"photo",x:10,y:20,width:120,height:120,data:raster().toString("base64")})).status,200);
  assert.equal((await op(1,"shape",[{type:"add_box",id:"box",label:"Box",x:300,y:300,width:160,height:100}])).status,200);
  const initial=await get();
  for(const [n,action] of [
    {type:"set_image_crop",id:"photo",crop:{x:0,y:0,width:2,height:2,naturalWidth:4,naturalHeight:4}},
    {type:"set_style",id:"photo",style:{strokeWidth:5}},
    {type:"set_style",id:"photo",style:{fillStyle:"hachure"}}
  ].entries()){
   assert.equal((await op(2,"held"+n,[{type:"move",id:"photo",x:20,y:30},action])).status,400);
   assert.deepEqual(await get(),initial,"held transform rolls back whole batch");
  }
  assert.equal((await op(2,"ordinary",[{type:"add_frame",id:"panel",name:"Panel",x:0,y:0,width:250,height:250,ids:["photo"]},{type:"set_layer",ids:["photo"],position:"front"},{type:"set_lock",ids:["photo"],locked:true}])).status,200);
  const locked=await get(),img=locked.elements.find(e=>e.id==="photo");assert.equal(img.frameId,"panel");assert.equal(img.locked,true);
  assert.equal((await op(3,"locked",[{type:"move",id:"photo",x:50,y:50}])).status,400);
  assert.deepEqual(await get(),locked);
  assert.equal((await op(3,"unlocked",[{type:"set_lock",ids:["photo"],locked:false},{type:"move",id:"panel",x:50,y:50}])).status,200);
  const moved=await get();assert.deepEqual([moved.elements.find(e=>e.id==="photo").x,moved.elements.find(e=>e.id==="photo").y],[60,70]);
  assert.equal((await op(4,"release",[{type:"delete",ids:["panel"]}])).status,200);
  assert.equal((await get()).elements.find(e=>e.id==="photo").frameId,undefined);
  assert.equal((await op(5,"undo-release",[{type:"undo"}])).status,200);
  assert.deepEqual((await get()).elements,moved.elements);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("native image transforms retain one admitted asset, crop dimensions and independent copies",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await post("/api/preso/image",{revision:0,requestId:"img",id:"photo",x:100,y:100,width:240,height:240,data:raster().toString("base64")})).status,200);
  const origin=await get(),assetId=origin.elements[0].fileId;
  const crop={x:1,y:0,width:1,height:2,naturalWidth:2,naturalHeight:2};
  assert.equal((await op(1,"transform",[{type:"rotate",id:"photo",degrees:90},{type:"flip",ids:["photo"],axis:"horizontal"},{type:"set_image_crop",id:"photo",crop},{type:"set_style",id:"photo",style:{opacity:50,roundness:"round"}}])).status,200);
  const transformed=await get(),e=transformed.elements[0];
  assert.equal(e.fileId,assetId);assert.deepEqual(e.scale,[-1,1]);assert.equal(e.angle,Math.PI*1.5);
  assert.deepEqual(e.crop,crop);assert.deepEqual([e.x,e.y,e.width,e.height],[160,100,120,240]);assert.equal(e.opacity,50);assert.deepEqual(e.roundness,{type:3});assert.deepEqual(transformed.assets,origin.assets);
  for(const [n,bad] of [{type:"set_image_crop",id:"photo",crop:{...crop,naturalWidth:3}},{type:"set_image_crop",id:"photo",crop:{...crop,x:2}},{type:"set_style",id:"photo",style:{strokeColor:"#123456"}}].entries()){
   assert.equal((await op(2,"invalid"+n,[{type:"move",id:"photo",x:200,y:100},bad])).status,400);assert.deepEqual(await get(),transformed);
  }
  assert.equal((await op(2,"duplicate",[{type:"duplicate",items:[{id:"photo",newId:"copy"}],dx:320,dy:0}])).status,200);
  const duplicated=await get(),copy=duplicated.elements[1];assert.equal(copy.fileId,assetId);assert.deepEqual(copy.crop,crop);assert.deepEqual(copy.scale,[-1,1]);assert.equal(Object.keys(duplicated.assets).length,1);
  assert.equal((await op(3,"uncrop",[{type:"set_image_crop",id:"copy",crop:null}])).status,200);
  const opened=await get();assert.deepEqual(opened.elements[0],e);assert.deepEqual([opened.elements[1].width,opened.elements[1].height],[240,240]);assert.equal(opened.elements[1].crop,null);
  assert.equal((await op(4,"undo",[{type:"undo"}])).status,200);assert.deepEqual((await get()).elements,duplicated.elements);
  assert.equal((await op(5,"group",[{type:"group",groupId:"photos",ids:["photo","copy"]},{type:"rotate_group",groupId:"photos",degrees:90},{type:"flip_group",groupId:"photos",axis:"vertical"},{type:"scale_group",groupId:"photos",factor:0.75}])).status,200);
  const grouped=await get();assert.equal(grouped.elements.length,2);assert.deepEqual(grouped.elements.map(e=>e.fileId),[assetId,assetId]);assert.deepEqual(grouped.elements.map(e=>e.groupIds),[["photos"],["photos"]]);assert.deepEqual(grouped.elements.map(e=>e.width),[90,90]);
  assert.equal((await op(6,"ungroup",[{type:"ungroup",groupId:"photos"},{type:"align",ids:["photo","copy"],mode:"left"}])).status,200);
  const aligned=await get();assert.equal(aligned.elements[0].x,aligned.elements[1].x);
  assert.equal((await op(7,"distribute",[{type:"move",id:"photo",x:0,y:0},{type:"move",id:"copy",x:800,y:0},{type:"duplicate",items:[{id:"photo",newId:"middle"}],dx:90,dy:0},{type:"distribute",ids:["photo","middle","copy"],axis:"horizontal"}])).status,200);
  const spaced=await get();const byId=id=>spaced.elements.find(e=>e.id===id);assert.equal(byId("middle").x,400);assert.equal(Object.keys(spaced.assets).length,1);
  assert.equal((await op(8,"groups-layout",[{type:"duplicate",items:[{id:"photo",newId:"d"}],dx:0,dy:300},{type:"group",groupId:"firstPair",ids:["photo","d"]},{type:"group",groupId:"secondPair",ids:["middle","copy"]},{type:"align_groups",groupIds:["firstPair","secondPair"],mode:"top"}])).status,200);
  assert.equal((await get()).elements.length,4);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("integrated structured image duplicate keeps one admitted asset, crop, refs, history and locks",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url),bytes=raster(),assetId=createHash("sha256").update(bytes).digest("hex");
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json(),batch=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);assert.equal((await post("/api/preso/image",{revision:0,requestId:"select",id:"photo",x:0,y:0,width:200,height:160,data:bytes.toString("base64")})).status,200);
  const crop={x:1,y:0,width:1,height:2,naturalWidth:2,naturalHeight:2};
  assert.equal((await batch(1,"structure",[{type:"set_image_crop",id:"photo",crop},{type:"rotate",id:"photo",degrees:90},{type:"set_style",id:"photo",style:{opacity:50,roundness:"round"}},{type:"add_shape",kind:"rectangle",id:"box",x:300,y:0,width:140,height:100},{type:"group",groupId:"g",ids:["photo","box"]},{type:"add_frame",id:"f",name:"Panel",x:-100,y:-100,width:700,height:500,ids:["photo","box"]},{type:"connect",id:"photoEdge",from:"photo",to:"box"}])).status,200);
  const before=await get(),operation={type:"duplicate_structure",items:["photo","box","photoEdge","f"].map(id=>({id,newId:"c_"+id})),groups:[{id:"g",newId:"c_g"}],dx:100,dy:1000};
  const response=await batch(2,"clone",[operation]);assert.equal(response.status,200,JSON.stringify(await response.json()));const after=await get(),source=before.elements.find(e=>e.id==="photo"),copy=after.elements.find(e=>e.id==="c_photo");
  assert.deepEqual([copy.fileId,copy.crop,copy.scale,copy.angle,copy.opacity,copy.roundness],[source.fileId,source.crop,source.scale,source.angle,source.opacity,source.roundness]);assert.equal(copy.frameId,"c_f");assert.deepEqual(copy.groupIds,["c_g"]);const copiedEdge=after.elements.find(e=>e.id==="c_photoEdge");assert.deepEqual([copiedEdge.start.id,copiedEdge.end.id,copiedEdge.frameId],["c_photo","c_box","c_f"]);assert.equal(Object.keys(after.assets).length,1);assert.deepEqual(after.assets[assetId],before.assets[assetId]);
  assert.equal((await batch(3,"undo",[{type:"undo"}])).status,200);assert.deepEqual((await get()).elements,before.elements);assert.equal((await batch(4,"redo",[{type:"redo"}])).status,200);assert.deepEqual((await get()).elements,after.elements);
  assert.equal((await batch(5,"lock",[{type:"set_lock",ids:["f"],locked:true}])).status,200);const locked=await get();const nextCopy={...operation,items:operation.items.map(i=>({...i,newId:"d_"+i.id})),groups:[{id:"g",newId:"d_g"}],dy:2000};assert.equal((await batch(6,"locked-copy",[nextCopy])).status,400);assert.deepEqual(await get(),locked);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});

test("proportional image resize and source-anchored crop retain asset and exact rotated mirrored placement",async()=>{
 const {httpServer,url,state}=await startServer({host:"127.0.0.1",port:0,dotsDrawing:true});const {ws,proof}=await connectManualFixture(url);
 const post=(p,body)=>fetch(url+p,{method:"POST",headers:{"content-type":"application/json",origin:url},body:JSON.stringify({...proof,sessionId:state.session.id,...body})});
 const get=async()=>await(await fetch(url+"/api/preso/drawing")).json();
 const op=(revision,requestId,operations)=>post("/api/preso/drawing",{revision,requestId,operations});
 const pose=e=>[e.x,e.y,e.width,e.height];
 try{
  assert.equal((await post("/api/preso/start",{stagingElements:[]})).status,200);
  assert.equal((await post("/api/preso/image",{revision:0,requestId:"img",id:"photo",x:100,y:100,width:240,height:160,data:raster().toString("base64")})).status,200);
  const initial=await get(),assetId=initial.elements[0].fileId;
  assert.equal((await op(1,"current-ratio",[{type:"resize_image",id:"photo",axis:"width",size:300,aspect:"current"}])).status,200);
  assert.deepEqual(pose((await get()).elements[0]),[100,100,300,200]);
  assert.equal((await op(2,"source-ratio",[{type:"resize_image",id:"photo",axis:"height",size:300,aspect:"source"},{type:"rotate",id:"photo",degrees:90},{type:"flip",ids:["photo"],axis:"horizontal"}])).status,200);
  const full=await get();assert.deepEqual(pose(full.elements[0]),[100,100,300,300]);
  const crop={x:1,y:0,width:1,height:2,naturalWidth:2,naturalHeight:2};
  assert.equal((await op(3,"anchor",[{type:"set_image_crop",id:"photo",crop,placement:"source"}])).status,200);
  const cut=await get();assert.deepEqual(pose(cut.elements[0]),[175,175,150,300]);assert.equal(cut.elements[0].fileId,assetId);assert.deepEqual(cut.assets,initial.assets);
  assert.equal((await op(4,"uncrop-anchor",[{type:"set_image_crop",id:"photo",crop:null,placement:"source"}])).status,200);
  assert.deepEqual((await get()).elements,full.elements);
  assert.equal((await op(5,"undo",[{type:"undo"}])).status,200);assert.deepEqual((await get()).elements,cut.elements);
  assert.equal((await op(6,"crop-source-ratio",[{type:"resize_image",id:"photo",axis:"width",size:200,aspect:"source"}])).status,200);
  const resized=await get();assert.deepEqual(pose(resized.elements[0]),[175,175,200,400]);assert.deepEqual(resized.elements[0].crop,crop);
  for(const [n,bad] of [
   {type:"resize_image",id:"photo",axis:"width",size:1000,aspect:"source"},
   {type:"set_image_crop",id:"photo",crop:{...crop,naturalWidth:3},placement:"source"},
   {type:"set_image_crop",id:"photo",crop,placement:"unknown"},
   {type:"resize_image",id:"photo",axis:"height",size:300,aspect:"source",width:300}
  ].entries()){
   assert.equal((await op(7,"bad"+n,[{type:"move",id:"photo",x:300,y:100},bad])).status,400);assert.deepEqual(await get(),resized);
  }
  assert.equal((await op(7,"lock",[{type:"set_lock",ids:["photo"],locked:true}])).status,200);const locked=await get();
  assert.equal((await op(8,"locked-anchor",[{type:"set_image_crop",id:"photo",crop:null,placement:"source"}])).status,400);
  assert.equal((await op(8,"locked-resize",[{type:"resize_image",id:"photo",axis:"width",size:250,aspect:"current"}])).status,400);assert.deepEqual(await get(),locked);
  assert.equal((await op(8,"frame",[{type:"set_lock",ids:["photo"],locked:false},{type:"add_frame",id:"panel",name:"Panel",x:50,y:250,width:450,height:250,ids:["photo"]}])).status,200);const framed=await get();
  assert.equal((await op(9,"rejected-frame-anchor",[{type:"set_image_crop",id:"photo",crop:null,placement:"source"}])).status,400);
  assert.equal((await op(9,"rejected-frame-resize",[{type:"resize_image",id:"photo",axis:"width",size:300,aspect:"source"}])).status,400);assert.deepEqual(await get(),framed);
  assert.equal((await op(9,"group",[{type:"delete",ids:["panel"]},{type:"duplicate",items:[{id:"photo",newId:"copy"}],dx:600,dy:0},{type:"group",groupId:"pair",ids:["photo","copy"]}])).status,200);const grouped=await get();
  assert.equal((await op(10,"rejected-group-anchor",[{type:"set_image_crop",id:"photo",crop:null,placement:"source"}])).status,400);
  assert.equal((await op(10,"rejected-group-resize",[{type:"resize_image",id:"photo",axis:"width",size:300,aspect:"source"}])).status,400);assert.deepEqual(await get(),grouped);
 }finally{ws.terminate();await new Promise(resolve=>httpServer.close(resolve));}
});
