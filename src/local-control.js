import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_BYTES = 65536;
const NAME = /^request-([a-f0-9-]{36})\.json$/;
const ID = /^[a-f0-9-]{36}$/;
const script = fileURLToPath(new URL("./local-control-directory.ps1", import.meta.url));

const linux=process.platform==="linux";

// A Linux directory is created atomically under a verified local temporary
// root. Do not trust a caller-controlled temporary-root override.
function linuxTempRoot(){
  const root="/tmp", stat=fs.lstatSync(root), uid=process.geteuid();
  if(!stat.isDirectory()||stat.isSymbolicLink()||![0,uid].includes(stat.uid)||
    ((stat.mode&0o022)!==0&&(stat.mode&0o1000)===0))
    throw new Error("Could not verify the Linux local command temporary root.");
  return root;
}
function verifyMailboxDirectory(directory){
  const status=fs.lstatSync(directory);
  if(!status.isDirectory()||status.isSymbolicLink())throw new Error("Invalid local command directory.");
  if(linux&&(path.dirname(directory)!==linuxTempRoot()||status.uid!==process.geteuid()||(status.mode&0o7777)!==0o700))
    throw new Error("Could not verify the owner-only local command directory.");
  return status;
}
function readRegular(file) {
  if(linux){
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const status=fs.fstatSync(fd);
      if(!status.isFile()||status.uid!==process.geteuid()||(status.mode&0o7777)!==0o600||status.nlink!==1||status.size>MAX_BYTES)throw new Error("Invalid local control file");
      return JSON.parse(fs.readFileSync(fd,"utf8"));
    }finally{fs.closeSync(fd);}
  }
  const status = fs.lstatSync(file);
  if (!status.isFile() || status.isSymbolicLink() || status.size > MAX_BYTES) throw new Error("Invalid local control file");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
const exclusiveFileOptions=()=>linux?{flag:"wx",mode:0o600}:{flag:"wx"};

export function startLocalMailbox(handle) {
  if (!linux&&process.platform !== "win32") throw new Error("Local command control currently requires Windows or Linux.");
  const name = "autopreso-local-" + randomUUID().replaceAll("-", "");
  let directory;
  if(linux){
    directory=path.join(linuxTempRoot(),name);
    fs.mkdirSync(directory,{mode:0o700});
    try{verifyMailboxDirectory(directory);}
    catch(error){try{fs.rmdirSync(directory);}catch{}throw error;}
  }else{
    const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", script, "-Name", name],
      { encoding: "utf8", windowsHide: true, timeout: 10000 });
    if (result.status !== 0 || !result.stdout?.trim()) throw new Error("Could not create a verified owner-only local command directory.");
    directory = result.stdout.trim();
  }
  if (path.basename(directory) !== name || !path.isAbsolute(directory)) throw new Error("Invalid local control directory.");
  const identity=verifyMailboxDirectory(directory);
  const verifyCurrentDirectory=()=>{
    if(!linux)return;
    const current=verifyMailboxDirectory(directory);
    if(current.dev!==identity.dev||current.ino!==identity.ino)throw new Error("Local command directory changed.");
  };
  let stopped = false;
  let running = false;
  const interval = setInterval(async () => {
    if (stopped || running) return;
    try {
      verifyCurrentDirectory();
      const entries = fs.readdirSync(directory);
      if (entries.length > 512) return; // Fail closed on an abandoned or flooded mailbox.
      running = true;
      for (const name of entries.filter(n => NAME.test(n)).slice(0, 1)) {
        const id = NAME.exec(name)[1];
        const request = path.join(directory, name);
        const response = path.join(directory, "response-" + id + ".json");
        let value;
        try { verifyCurrentDirectory();value = readRegular(request); }
        catch { continue; } // Do not follow non-regular paths or process incomplete files.
        try {
          verifyCurrentDirectory();
          if (fs.existsSync(response)) continue;
          // Only the isolated, authenticated OS user can write here.
          // Response correlation is separate from drawing request idempotency.
          const reply = await handle(value);
          verifyCurrentDirectory();
          const tmp = response + ".tmp";
          fs.writeFileSync(tmp, JSON.stringify(reply), exclusiveFileOptions());
          fs.renameSync(tmp, response);
        } catch { /* No retry or silent re-execution on ambiguous delivery. */ }
        try { verifyCurrentDirectory();fs.unlinkSync(request); } catch { /* leave inaccessible evidence */ }
      }
    } catch { /* A missing or inaccessible mailbox does not authorize a write. */ } finally {running = false;}
  }, 25);
  interval.unref();
  return { directory, close() {
    stopped = true;
    clearInterval(interval);
    // Never recursively delete user files; remove only an empty task-owned directory.
    try { verifyCurrentDirectory();fs.rmdirSync(directory); } catch { /* pending evidence must remain */ }
  } };
}

export async function callLocalMailbox(directory, value, timeoutMs = 3000) {
  if (!path.isAbsolute(directory) || !/^autopreso-local-[a-f0-9]{32}$/.test(path.basename(directory))) throw new Error("Supply the enrolled local command directory.");
  const identity = verifyMailboxDirectory(directory);
  const verifyCurrentDirectory=()=>{if(linux){const current=verifyMailboxDirectory(directory);if(current.dev!==identity.dev||current.ino!==identity.ino)throw new Error("Local command directory changed.");}};
  const id = randomUUID();
  if (!ID.test(id)) throw new Error("Invalid local request identity.");
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > MAX_BYTES) throw new Error("Drawing command too large.");
  const request = path.join(directory, "request-" + id + ".json");
  const response = path.join(directory, "response-" + id + ".json");
  verifyCurrentDirectory();
  fs.writeFileSync(request + ".tmp", bytes, exclusiveFileOptions());
  fs.renameSync(request + ".tmp", request);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    verifyCurrentDirectory();
    if (fs.existsSync(response)) {
      const result = readRegular(response);
      fs.unlinkSync(response);
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Local drawing completion uncertain; inspect current scene before you retry.");
}
