import {containsIndicText} from "./indic-text-layout.js";
// Exact unmodified SIL OFL 1.1 regular faces in the local picker. Restrict
// each registration to its script: it must never displace native Latin or punctuation.
export const indicFaces=new Map([
 ["79a470365ccb210fa3c7d8d8ff2e005ef9d983cfd067f735a0caf7e15070ca9f",{family:"Noto Sans Devanagari",filename:"NotoSansDevanagari-Regular.ttf",unicodeRange:"U+0900-097F",lo:0x900,hi:0x97f}],
 ["cb3165071121b1e80c55a041d0c1f79b3bbc68e4b0eab37b0d881958dfc3ed7a",{family:"Noto Sans Telugu",filename:"NotoSansTelugu-Regular.ttf",unicodeRange:"U+0C00-0C7F",lo:0xc00,hi:0xc7f}],
 ["a7bb7f92f165479af2f0556c4fd669b74c5959f464f603e18389b532f4d07a71",{family:"Noto Sans Tamil",filename:"NotoSansTamil-Regular.ttf",unicodeRange:"U+0B80-0BFF",lo:0xb80,hi:0xbff,tamil:true}],
]);

export const PORTABLE_INDIC_PROFILE="noto-indic-v1";
export const PORTABLE_INDIC_TAMIL_PROFILE="noto-indic-v2";
export const sha256=async bytes=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
// A capability of a newly launched process only. Load before the first render;
// watch for switches by rejecting incompatible editable imports, never restyling them.
export async function loadPortableIndic(doc,profile=PORTABLE_INDIC_PROFILE){
 if(![PORTABLE_INDIC_PROFILE,PORTABLE_INDIC_TAMIL_PROFILE].includes(profile))throw Error("Unknown AutoPreso text profile.");
 const faces=[],files=[];
 for(const [digest,info] of indicFaces){
  if(info.tamil&&profile!==PORTABLE_INDIC_TAMIL_PROFILE)continue;
  const response=await fetch("/fonts/indic/"+info.filename,{credentials:"same-origin",redirect:"error"});
  if(!response.ok)throw Error("Portable Indic font missing: "+info.family);
  const bytes=await response.arrayBuffer();if(await sha256(bytes)!==digest)throw Error("Portable Indic font identity mismatch: "+info.family);
  const face=await new FontFace("Excalifont",bytes,{unicodeRange:info.unicodeRange,weight:"400"}).load();
  const named=await new FontFace(info.family,bytes,{weight:"400"}).load();
  faces.push(face,named);files.push(new File([bytes],info.filename,{type:"font/ttf"}));
 }
 for(const f of faces)doc.fonts.add(f);return files;
}
// Native document import uses Excalifont (5) for an omitted family in
// both standalone and bound-label records. Both source and visible text matter.
function hasProfileScript(elements,contains){
 return Array.isArray(elements)&&elements.some(e=>e&&!e.isDeleted&&e.type==="text"&&
  (e.fontFamily===5||e.fontFamily===undefined)&&(contains(e.originalText)||contains(e.text)));
}
export const hasIndicElements=elements=>hasProfileScript(elements,containsIndicText);
const containsTamil=text=>typeof text==="string"&&/[\u0b80-\u0bff]/u.test(text);
export const hasTamilElements=elements=>hasProfileScript(elements,containsTamil);
export function documentNeedsProfile(elements,profile){
 return hasIndicElements(elements)||profile===PORTABLE_INDIC_TAMIL_PROFILE&&hasTamilElements(elements);
}
export function checkDocumentProfile(doc,profile){
 const tag=doc?.autoPresoTextProfile??null;
 if(doc?.autoPresoTextProfile!==undefined&&![PORTABLE_INDIC_PROFILE,PORTABLE_INDIC_TAMIL_PROFILE].includes(tag))throw Error("Unknown AutoPreso text profile; document not imported.");
 if(tag===profile)return;
 // V1 and v2 use identical verified Hindi/Telugu faces. Only v2
 // registers Tamil. Native/v1 retain their established Tamil fallback.
 const changesTamil=(tag===PORTABLE_INDIC_TAMIL_PROFILE||profile===PORTABLE_INDIC_TAMIL_PROFILE)&&hasTamilElements(doc?.elements);
 const changesHindiTelugu=(tag===null||profile===null)&&hasIndicElements(doc?.elements);
 if(changesTamil||changesHindiTelugu)throw Error("Indic text profile differs. Open this document in its original native or portable Indic session; no text was changed.");
}
