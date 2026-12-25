import {readFile,writeFile} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {fontNotice} from "../public/pinned-native-fonts.js";
import {createHash} from "node:crypto";
// Same-viewer reference: native Excalidraw geometry and original family stack.
// Add *only* independently specified original source font faces so file://
// can render the source typography without the app document's FontFaceSet.
export async function nativeOfflineReference(nativeMarkup,svgFile) {
 const fonts=[
  ["Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2","e4423b318e11432aff2e6e865e300b7ca270f92321a3f56632268fede01c1b48","U+20-7E"],
  ["NotoSansDevanagari-Regular.ttf","79a470365ccb210fa3c7d8d8ff2e005ef9d983cfd067f735a0caf7e15070ca9f","U+0900-097F"],
  ["NotoSansTelugu-Regular.ttf","cb3165071121b1e80c55a041d0c1f79b3bbc68e4b0eab37b0d881958dfc3ed7a","U+0C00-0C7F"]
 ];
 const tamil=/[\u0b80-\u0bff]/u.test(nativeMarkup);
 if(tamil)fonts.push(["NotoSansTamil-Regular.ttf","a7bb7f92f165479af2f0556c4fd669b74c5959f464f603e18389b532f4d07a71","U+0B80-0BFF"]);
 const css=["Excalifont","Noto Sans Devanagari","Noto Sans Telugu",...(tamil?["Noto Sans Tamil"]:[])].map(f=>"/* "+fontNotice(f)+" */");
 for(const [name,digest,range] of fonts){const fmt=name.endsWith("ttf")?"truetype":"woff2";const b=await readFile(path.join(fmt==="woff2"?process.env.AUTOPRESO_NATIVE_FONT_DIR:process.env.AUTOPRESO_INDIC_SVG_FONT_DIR,name));assert.equal(createHash("sha256").update(b).digest("hex"),digest);
 css.push(`@font-face{font-family:Excalifont;src:url(data:font/${fmt==="woff2"?"woff2":"ttf"};base64,${b.toString("base64")}) format('${fmt}');unicode-range:${range};font-weight:400;}`);
 }
 const p=path.join(path.dirname(svgFile),"native-reference.svg");assert.ok(!nativeMarkup.includes("AutoPresoPinned"));await writeFile(p,nativeMarkup.replace(/<svg\b[^>]*>/,tag=>tag+"<style>"+css.join("\n").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")+"</style>"));return pathToFileURL(p).href;
}
