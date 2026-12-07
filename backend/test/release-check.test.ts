import assert from "node:assert/strict";
import {test} from "node:test";
import {once} from "node:events";
import {createApi} from "../src/server";
import type {AddressInfo} from "node:net";

test("release identity and edge proof require the configured issuer, not a browser session",async()=>{
  const revision="a".repeat(40),edgeKey="b".repeat(64),origin="https://auth.example.invalid";
  for(const webPushReady of [true,false]){
    const server=createApi(async()=>{},undefined,{revision,edgeKey,origin,webPushReady});
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const base="http://127.0.0.1:"+(server.address() as AddressInfo).port;
    const headers={"X-Tando-Client":"web",Origin:origin,"X-Tando-Push-Edge":edgeKey};
    try{
      const health=await fetch(base+"/healthz");
      assert.equal(health.headers.get("x-tando-revision"),revision);
      assert.deepEqual(await health.json(),{status:"ok",service:"tando-api"});
      const rejectedHeaders:Record<string,string>[]=[{},{...headers,"X-Tando-Push-Edge":"c".repeat(64)},
        {...headers,Origin:"https://bad.invalid"},{...headers,Cookie:"fixture"},
        {...headers,Authorization:"Bearer fixture"}];
      for(const h of rejectedHeaders){
        const denied=await fetch(base+"/api/v1/release-check",{headers:h});
        assert.equal(denied.status,403);await denied.text();
      }
      const proof=await fetch(base+"/api/v1/release-check",{headers});
      assert.equal(proof.status,200);assert.match(proof.headers.get("cache-control")!,/no-store/);
      assert.deepEqual(await proof.json(),{revision,webPush:webPushReady?"ready":"paused"});
      const post=await fetch(base+"/api/v1/release-check",{method:"POST",headers});
      assert.equal(post.status,405);await post.text();
    }finally{
      await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    }
  }
});
