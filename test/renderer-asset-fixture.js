/* Synthetic offline public renderer fixture only. It never changes app
 * source, browser TLS policy, user session, or arbitrary network routes.
 * The accepted test fixture consumes the exact official esm.sh bytes in
 * the separately verified asset manifest. Missing/nonmatching assets fail.
 */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile,realpath,stat} from "node:fs/promises";
import path from "node:path";
import {WebSocket} from "ws";

const manifestPath=process.env.AUTOPRESO_PUBLIC_ASSET_MANIFEST;
export const rendererFixtureStartURL=url=>manifestPath?"about:blank":url;
let manifestPromise;
const sha=b=>createHash("sha256").update(b).digest("hex");
async function containedAssetFile(root,name){
 assert.ok(typeof name==="string"&&!path.isAbsolute(name));
 const local=await realpath(path.join(root,name)),relative=path.relative(root,local);
 assert.ok(relative&&!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative));
 return local;
}
function finalOfficialHeaders(raw){
 const blocks=raw.toString("latin1").split(/\r?\n\r?\n/).filter(b=>/^HTTP\/\S+\s+\d+/i.test(b));
 const lines=blocks.at(-1)?.split(/\r?\n/)??[];
 const status=Number(lines.shift()?.match(/^HTTP\/\S+\s+(\d+)/i)?.[1]);
 const fields=new Map();
 for(const line of lines){
  const m=line.match(/^([^:]+):\s*(.*)$/);if(!m)continue;
  const key=m[1].toLowerCase(),values=fields.get(key)??[];values.push(m[2].trim());fields.set(key,values);
 }
 function single(key){const values=fields.get(key)??[];assert.ok(values.length<=1,"Unexpected duplicate official response "+key);return values[0]??null;}
 return {status,contentType:single("content-type"),accessControlAllowOrigin:single("access-control-allow-origin"),cacheControl:single("cache-control"),contentEncoding:single("content-encoding")};
}
async function loadAssetManifest(){
 const p=await realpath(manifestPath),root=path.dirname(p);
 const raw=await readFile(p),rows=JSON.parse(raw.toString("utf8"));
 assert.ok(Array.isArray(rows)&&rows.length>0&&rows.length<=4096);
 const m=new Map();let total=0;
 for(const row of rows){
  const url=new URL(row.url);
  assert.equal(url.origin,"https://esm.sh");assert.ok(!url.username&&!url.password&&!url.hash);
  assert.equal(row.status,200,"Only exact successful official asset bodies are admitted.");
  assert.equal(row.effectiveUrl,row.url,"Redirected assets require an explicit official redirect receipt.");
  assert.ok(!m.has(row.url)&&/^[0-9a-f]{64}$/.test(row.sha256));
  const local=await containedAssetFile(root,row.file),headers=await readFile(await containedAssetFile(root,row.headersFile));
  assert.ok(/^[0-9a-f]{64}$/.test(row.headersSha256));assert.equal(sha(headers),row.headersSha256,"Official response headers differ: "+row.url);
  const response=finalOfficialHeaders(headers);
  assert.equal(response.status,row.status);assert.equal(response.contentType,row.contentType);
  assert.equal(response.accessControlAllowOrigin,row.accessControlAllowOrigin??null);
  assert.equal(response.cacheControl,row.cacheControl??null);
  assert.ok(!response.contentEncoding||response.contentEncoding==="identity"||row.bodyDecoded===true&&/^(gzip|deflate|br|zstd)$/i.test(response.contentEncoding),"Encoded fixture bytes need explicit decoded-body evidence.");
  const st=await stat(local);assert.ok(st.isFile()&&st.size===row.bytes&&st.size<=32*1024*1024&&row.bytes>=0);
  total+=st.size;assert.ok(total<=256*1024*1024,"Synthetic renderer fixture exceeds local bound.");
  const bytes=await readFile(local);assert.equal(sha(bytes),row.sha256,"Official fixture bytes differ: "+row.url);
  assert.ok(typeof row.contentType==="string"&&row.contentType.length>0&&row.contentType.length<256&&!/[\r\n]/.test(row.contentType));
    const responseHeaders=[{name:"Content-Type",value:response.contentType},
   ...(response.accessControlAllowOrigin?[{name:"Access-Control-Allow-Origin",value:response.accessControlAllowOrigin}]:[]),
   ...(response.cacheControl?[{name:"Cache-Control",value:response.cacheControl}]:[])];
  m.set(row.url,{...row,local,responseHeaders});
 }
 console.log("Verified exact official offline renderer manifest",sha(raw),m.size,total);
 return m;
}
export async function enablePublicRendererFixture(tab,url,t){
 if(!manifestPath)return;
 const assets=await(manifestPromise??=loadAssetManifest()),missing=new Set(),used=new Set();
 const ws=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.once("open",resolve);ws.once("error",reject);});
 let seq=0;const pending=new Map();
 function send(method,params={}){
  const id=++seq;
  return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}),err=>{if(err){pending.delete(id);reject(err);}});});
 }
 async function fulfill(p){
  const row=assets.get(p.request.url);
  if(!row||p.request.method!=="GET"){
    missing.add(p.request.url);
    await send("Fetch.failRequest",{requestId:p.requestId,errorReason:"BlockedByClient"});return;
  }
  const bytes=await readFile(row.local);assert.equal(sha(bytes),row.sha256);
  used.add(row.url);
  await send("Fetch.fulfillRequest",{requestId:p.requestId,responseCode:200,responseHeaders:row.responseHeaders,body:bytes.toString("base64")});
 }
 ws.on("message",raw=>{
  const msg=JSON.parse(String(raw));
  if(msg.id&&pending.has(msg.id)){
    const p=pending.get(msg.id);pending.delete(msg.id);
    if(msg.error)p.reject(Error(msg.error.message));else p.resolve(msg.result);
  }else if(msg.method==="Fetch.requestPaused")void fulfill(msg.params).catch(err=>{
    missing.add(msg.params.request.url+" [exact fixture failure: "+String(err.message).slice(0,240)+"]");
    void send("Fetch.failRequest",{requestId:msg.params.requestId,errorReason:"Failed"}).catch(()=>{});
  });
 });
 ws.on("close",()=>{for(const p of pending.values())p.reject(Error("Synthetic fixture socket closed"));pending.clear();});
 t.after(()=>{ws.close();console.log("Official offline renderer URLs used",used.size);assert.deepEqual([...missing],[],"Missing or invalid exact public renderer assets.");});
 await send("Fetch.enable",{patterns:[{urlPattern:"https://esm.sh/*",requestStage:"Request"}]});
 await send("Page.navigate",{url});
}
