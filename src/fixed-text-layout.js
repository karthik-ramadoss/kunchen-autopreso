// The canonical descriptor contains explicit original text, width and native
// font request. Only a correlated renderer observation may supply line layout.
import {matchingWrappedContent} from "../public/wrapped-text-content.js";
import {containsIndicText,qualifiedIndicText} from "../public/indic-text-layout.js";
export {matchingWrappedContent};
// The native detached wrapping oracle uses the pinned renderer's line-break
// rules. Retain NFC and a bounded script/emoji vocabulary; actual font
// readiness and native source/line geometry still gate every operation.
export function qualifiedTypedText(text){
 if(typeof text!=="string"||!text.trim()||text.normalize("NFC")!==text)return false;
 const glyphs=new Intl.Segmenter(undefined,{granularity:"grapheme"});
 return text.split("\n").every(line=>line.split(" ").every(token=>{
  if(containsIndicText(token)&&!qualifiedIndicText(token))return false;
  if(/^[\x21-\x7e\u00c0-\u024f\p{Script=Arabic}\p{Script=Tamil}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3001-\u303f\uff01-\uff60\u0900-\u097f\u0c00-\u0c7f\p{Mark}]*$/u.test(token))return true;
  return /\p{Extended_Pictographic}/u.test(token)&&[...glyphs.segment(token)].length===1;
 }));
}
import {textStyleCopyTargets,changesTextFont} from "./drawing-primitives.js";
import {scaledTextFontSize} from "./drawing-geometry.js";
export function fixedTextLayoutRequests(elements,operations){
 const requests=[];
 function admit(candidate){
  const {id,text,fixedWidth}=candidate,fontSize=candidate.fontSize??20,fontFamily=candidate.fontFamily??5;
  const primary=[1,2,3,5,6,7,8,9].includes(fontFamily)&&(fontFamily===5||/^[\x20-\x7e\u00c0-\u024f\p{Script=Greek}\p{Script=Cyrillic}\n]+$/u.test(text));
  if(!qualifiedTypedText(text)||!primary||!Number.isInteger(fontSize)||fontSize<12||fontSize>64||
     !Number.isInteger(fixedWidth)||fixedWidth<64||fixedWidth>1000)
   throw new Error("Typed fixed-width text reflow is not qualified for this content, font or geometry.");
  requests.push({id,text,fixedWidth,fontSize,fontFamily});
 }
 for(const op of operations){
  if(op.type==="apply_style_from"){
   for(const candidate of textStyleCopyTargets(elements,op)){
    const previous=elements.find(e=>e.id===candidate.id);
    if(candidate.fixedWidth!==undefined&&changesTextFont(previous,candidate))admit(candidate);
   }
   continue;
  }
  if(op.type==="scale_group"||op.type==="scale_selection"){
   for(const e of elements.filter(e=>e.type==="text"&&e.fixedWidth!==undefined&&(op.type==="scale_group"?e.groupIds?.includes(op.groupId):op.ids.includes(e.id)))){
    const fixedWidth=Math.round(e.fixedWidth*op.factor*1e6)/1e6;
    admit({...e,fixedWidth,fontSize:scaledTextFontSize(e,op.factor)});
   }
   continue;
  }
  const current=elements.find(e=>e.id===op.id&&e.type==="text");
  let candidate;
  if(op.type==="add_text"&&op.fixedWidth!==undefined)
   candidate={id:op.id,text:op.text,fixedWidth:op.fixedWidth,fontSize:20,fontFamily:5,...op.typography};
  else if(op.type==="resize_text_width"&&current)
   candidate={...current,fixedWidth:op.width};
  else if(current?.fixedWidth!==undefined&&op.type==="set_text")
   candidate={...current,...op.typography,text:op.text};
  else if(current?.fixedWidth!==undefined&&op.type==="resize_text")
   candidate={...current,fontSize:op.fontSize};
  if(!candidate)continue;
  admit(candidate);
 }
 if(requests.length&&operations.length!==1)throw new Error("Fixed-width text layout requires a single operation at the current revision.");
 return requests;
}
export function validFixedTextLayout(request,layout){
 return !!layout&&layout.id===request.id&&layout.width===request.fixedWidth&&Number.isFinite(layout.height)&&layout.height>0&&
   matchingWrappedContent(request.text,layout.wrappedText)&&layout.height<=layout.wrappedText.split("\n").length*request.fontSize*1.5;
}
export function withFixedTextLayout(element,requests,layouts){
 const request=requests.find(r=>r.id===element.id),layout=layouts?.get(element.id);
 if(!request||!validFixedTextLayout(request,layout))throw new Error("Fixed-width text requires an actual native-metric wrap observation.");
 return {...element,fontSize:request.fontSize,fontFamily:request.fontFamily,fixedWidth:request.fixedWidth,wrappedText:layout.wrappedText};
}
