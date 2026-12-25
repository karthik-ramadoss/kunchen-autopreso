import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {callLocalMailbox,startLocalMailbox} from "../src/local-control.js";

const linux=process.platform==="linux";

test("Linux local mailbox creates private owner directory and consumes one correlated request",{skip:!linux},async()=>{
  let mailbox;
  let observed;
  try {
    mailbox=startLocalMailbox(async value=>{
      const name=fs.readdirSync(mailbox.directory).find(n=>n.startsWith("request-"));
      assert.ok(name);
      const file=fs.lstatSync(path.join(mailbox.directory,name));
      observed={mode:file.mode&0o777,uid:file.uid};
      return {ok:true,echo:value.fixture};
    });
    const d=fs.lstatSync(mailbox.directory);
    assert.equal(d.uid,process.geteuid());assert.equal(d.mode&0o777,0o700);
    assert.deepEqual(await callLocalMailbox(mailbox.directory,{fixture:"synthetic"}),{ok:true,echo:"synthetic"});
    assert.deepEqual(observed,{mode:0o600,uid:process.geteuid()});
    assert.deepEqual(fs.readdirSync(mailbox.directory),[]);
  }finally{mailbox?.close();}
  assert.equal(fs.existsSync(mailbox.directory),false);
});

test("Linux local mailbox rejects non-private directory rather than using it",{skip:!linux},async()=>{
  const directory=path.join("/tmp","autopreso-local-"+randomUUID().replaceAll("-",""));
  fs.mkdirSync(directory,{mode:0o755});
  try {
    assert.equal(fs.lstatSync(directory).mode&0o777,0o755);
    await assert.rejects(callLocalMailbox(directory,{fixture:"never written"},50),/owner-only local command directory/);
    assert.deepEqual(fs.readdirSync(directory),[]);
  }finally{fs.rmdirSync(directory);}
});
