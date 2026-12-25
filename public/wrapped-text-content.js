import {containsIndicText,qualifiedIndicText} from "./indic-text-layout.js";
// Shared browser/server validation: only native line breaks may consume
// adjacent literal spaces; never strip or move internal whitespace.
export function matchingWrappedContent(original,wrapped){
 if(typeof original!=="string"||typeof wrapped!=="string"||wrapped.length>192||!wrapped.trim()||
    /[\u0000-\u0009\u000b-\u001f\u007f]/.test(wrapped)||wrapped.split("\n").length>32)return false;
 // For admitted Indic scripts, a native line break cannot sever a
 // grapheme/conjunct or a dependent vowel. Preserve all existing whitespace
 // rules, including explicit original line breaks.
 const indic=containsIndicText(original);
 if(indic&&!qualifiedIndicText(original))return false;
 const boundaries=indic?new Set([...new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(original)].map(s=>s.index).concat(original.length)):null;
 let cursor=0;
 for(const ch of wrapped){
  if(ch==="\n"){
   if(boundaries&&!boundaries.has(cursor))return false;
   while(original[cursor]===" ")cursor++;
   if(original[cursor]==="\n")cursor++;
  }else{
   if(original.slice(cursor,cursor+ch.length)!==ch)return false;
   cursor+=ch.length;
  }
 }
 while(original[cursor]===" ")cursor++;
 return cursor===original.length;
}
