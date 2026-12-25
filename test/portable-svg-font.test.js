import assert from "node:assert/strict";
import {test} from "node:test";
import {inspectPortableFont} from "../public/portable-svg-font.js";

// Minimal synthetic table seam; real font loading and glyph rendering are
// exercised in the actual native browser fixture, never inferred here.
function fixture(fsType=8){
 const a=new Uint8Array(128),v=new DataView(a.buffer);
 v.setUint32(0,0x00010000);v.setUint16(4,2);
 for(const {i,tag,offset,length} of [{i:0,tag:"OS/2",offset:44,length:10},{i:1,tag:"cmap",offset:56,length:40}]){
  for(let j=0;j<4;j++)a[12+i*16+j]=tag.charCodeAt(j);
  v.setUint32(12+i*16+8,offset);v.setUint32(12+i*16+12,length);
 }
 v.setUint16(52,fsType);v.setUint16(58,1);v.setUint16(60,3);v.setUint16(62,10);v.setUint32(64,12);
 v.setUint16(68,12);v.setUint32(72,28);v.setUint32(80,1);v.setUint32(84,65);v.setUint32(88,90);v.setUint32(92,1);
 return a;
}
test("explicit local font must permit document embedding and cover each rendered glyph",()=>{
 const font=inspectPortableFont(fixture());assert.equal(font.format,"truetype");assert.equal(font.covers("A Z"),true);assert.equal(font.covers("A?"),false);
 for(const flags of [2,4,0x200,0x208])assert.throws(()=>inspectPortableFont(fixture(flags)),/embedding/);
 assert.throws(()=>inspectPortableFont(new Uint8Array(50)),/font/i);
});

import {readFile} from "node:fs/promises";
import path from "node:path";
import {PINNED_NATIVE_FONTS,inspectPinnedNativeFont,fontNotice,PINNED_WOFF2_SOURCE_COUNT} from "../public/pinned-native-fonts.js";
test("pinned WOFF2 identities, permitted embedding and notices",async()=>{
 const hashes=new Set(PINNED_NATIVE_FONTS.map(f=>f.sha256));assert.equal(hashes.size,PINNED_NATIVE_FONTS.length);
 assert.ok(PINNED_NATIVE_FONTS.every(f=>/^[0-9a-f]{64}$/.test(f.sha256)&&/^[0-9a-f]{40}$/.test(f.blob)&&[0,8].includes(f.fsType)&&["OFL-1.1","MIT","GPL-2.0-with-font-exception"].includes(f.license)&&f.source.endsWith(f.filename)));
 assert.ok(PINNED_NATIVE_FONTS.some(f=>f.family==="Liberation Sans"&&f.license==="GPL-2.0-with-font-exception"));
 for(const family of new Set(PINNED_NATIVE_FONTS.map(f=>f.family)))assert.match(fontNotice(family),family==="Comic Shanns"?/MIT License/:family==="Liberation Sans"?/LICENSE AGREEMENT AND LIMITED PRODUCT WARRANTY/:/SIL OPEN FONT LICENSE/);
 await assert.rejects(inspectPinnedNativeFont(new Uint8Array([119,79,70,50,...new Array(80).fill(0)])),/exact pinned native WOFF2/);
});
test("explicit pinned WOFF2 assets match exact bytes and declared AND actual glyph coverage",{skip:!process.env.AUTOPRESO_NATIVE_FONT_DIR},async()=>{
 const dir=process.env.AUTOPRESO_NATIVE_FONT_DIR;
 const fonts=[];for(const record of PINNED_NATIVE_FONTS){
  const bytes=new Uint8Array(await readFile(path.join(dir,record.filename))),actual=await inspectPinnedNativeFont(bytes);fonts.push(actual);
  assert.equal(actual.sha256,record.sha256);assert.equal(actual.family,record.family);assert.equal(actual.bytes,record.bytes);
  const changed=bytes.slice();changed[changed.length-1]^=1;await assert.rejects(inspectPinnedNativeFont(changed),/exact pinned native WOFF2/);
 }
 const get=(family,text)=>fonts.find(f=>f.family===family&&f.covers(text));
 assert.ok(get("Excalifont","Native text"));assert.ok(get("Excalifont","Γ"));assert.ok(get("Excalifont","Ж"));
 assert.equal(get("Excalifont","Ω"),undefined);assert.equal(get("Excalifont","中"),undefined);assert.ok(get("Xiaolai","中文"));assert.ok(get("Xiaolai","测试"));
 assert.ok(get("Liberation Sans","Liberation Sans"));assert.ok(get("Comic Shanns","Comic Shanns"));assert.ok(get("Virgil","Virgil"));assert.ok(get("Nunito","Nunito"));assert.ok(get("Cascadia","Cascadia"));assert.ok(get("Lilita One","Lilita"));
});

import { XIAOLAI_SOURCE_SHARDS, XIAOLAI_INDEX_BLOB } from "../public/pinned-xiaolai-source.js";

test("complete pinned Xiaolai source identity set has 209 unique ordered files",()=>{
 assert.equal(XIAOLAI_INDEX_BLOB,"17fd71831923865911e5a9d36201547a84c8921c");assert.equal(XIAOLAI_SOURCE_SHARDS.length,209);assert.equal(PINNED_WOFF2_SOURCE_COUNT,230);assert.equal(new Set(XIAOLAI_SOURCE_SHARDS.map(x=>x[4])).size,209);assert.ok(XIAOLAI_SOURCE_SHARDS.every(x=>x[5]===0&&x[6]&&/^[0-9a-f]{64}$/.test(x[4])));
 assert.equal(new Set(XIAOLAI_SOURCE_SHARDS.map(x=>x[1])).size,209);assert.equal(XIAOLAI_SOURCE_SHARDS.reduce((n,x)=>n+x[2],0),12667492);
});
test("new selected pinned Xiaolai shards validate exact blob, rights, and actual cmap from prequalified exact source metadata",{skip:!process.env.AUTOPRESO_XIAOLAI_FIXTURE_DIR},async()=>{
 const dir=process.env.AUTOPRESO_XIAOLAI_FIXTURE_DIR;
 for(const [order,text,excluded] of [[170,"世界","中"],[140,"こんにちは","カ"],[141,"カタカナ","こ"],[5,"한","글"],[50,"글","한"]]){
  const [name,blob,size]=XIAOLAI_SOURCE_SHARDS[order];const bytes=new Uint8Array(await readFile(path.join(dir,name)));
  const actual=await inspectPinnedNativeFont(bytes);
  assert.equal(actual.family,"Xiaolai");assert.equal(actual.order,order);assert.equal(actual.blob,blob);assert.equal(actual.bytes,size);assert.match(actual.sha256,/^[0-9a-f]{64}$/);assert.equal(actual.fsType,0);assert.equal(actual.covers(text),true);assert.equal(actual.covers(excluded),false);
  const changed=bytes.slice();changed[changed.length-1]^=1;await assert.rejects(inspectPinnedNativeFont(changed),/exact pinned native WOFF2/);
 }
});
