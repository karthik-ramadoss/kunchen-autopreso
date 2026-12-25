import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {parseCliArgs} from "../src/cli-options.js";
import {PORTABLE_INDIC_PROFILE as profile,checkDocumentProfile,indicFaces} from "../public/noto-indic-profile.js";
import {inspectPortableFont} from "../public/portable-svg-font.js";
import {fontNotice} from "../public/pinned-native-fonts.js";
test("portable Indic is an explicit new drawing process; default stays native",()=>{
 assert.equal(parseCliArgs([],{}).portableIndic,undefined);assert.deepEqual(parseCliArgs(["--dots-portable-indic","--dots-local-control"],{}),{host:"127.0.0.1",port:3210,openBrowser:true,dotsDrawing:true,dotsLocalControl:true,portableIndic:true});assert.throws(()=>parseCliArgs(["--text-input","--dots-portable-indic"],{}),/mutually exclusive/);
});
test("no untagged or mismatched Indic source enters a different text profile",()=>{
 for(const s of ["क्षेत्र","క్షేత్రం"]){const legacy={elements:[{type:"text",fontFamily:5,originalText:s}]};
  checkDocumentProfile(legacy,null);assert.throws(()=>checkDocumentProfile(legacy,profile),/profile differs/);
  const tagged={...legacy,autoPresoTextProfile:profile};checkDocumentProfile(tagged,profile);assert.throws(()=>checkDocumentProfile(tagged,null),/profile differs/);
 }
 checkDocumentProfile({elements:[{type:"text",fontFamily:5,text:"ordinary English"}]},profile);
 assert.throws(()=>checkDocumentProfile({autoPresoTextProfile:"other"},null),/Unknown/);
});
test("pinned source contains both original licensed regular files and actual character maps",async()=>{
 const lic=await readFile(new URL("../public/fonts/indic/OFL.txt",import.meta.url),"utf8");assert.match(lic,/SIL OPEN FONT LICENSE Version 1.1/);assert.ok(lic.includes("Copyright 2018 The Noto Project Authors (github.com/googlei18n/noto-fonts)"));
 for(const [digest,f] of indicFaces){const bytes=await readFile(new URL("../public/fonts/indic/"+f.filename,import.meta.url));assert.equal(createHash("sha256").update(bytes).digest("hex"),digest);assert.ok(inspectPortableFont(bytes).covers(f.lo===0x900?"क्षेत्र":f.lo===0xc00?"క్షేత్రం":"முடிவு"));assert.ok(lic.includes(fontNotice(f.family).split("\n")[0]));assert.ok(fontNotice(f.family).includes("Copyright 2018 The Noto Project Authors (github.com/googlei18n/noto-fonts)"));}
});
