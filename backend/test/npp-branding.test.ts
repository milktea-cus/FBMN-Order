import assert from "node:assert/strict";
import {once} from "node:events";
import {test} from "node:test";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {createApi} from "../src/server";
import {NeonAuth,ApiError} from "../src/neon-auth";
import {nppBrandingRoutes,parseBranding} from "../src/npp-branding-routes";
import {createFixtureOwner} from "./support/access-fixtures";

const image="12345678-1234-4123-8123-123456789abc.png";
test("NPP branding accepts only bounded names and local immutable image keys",()=>{
  assert.deepEqual(parseBranding({shortName:"  Văn  phòng Phương Nam  ",logoKey:image}),
    {shortName:"Văn phòng Phương Nam",logoKey:image});
  assert.deepEqual(parseBranding({shortName:"",logoKey:null}),{shortName:"",logoKey:null});
  for(const invalid of [
    {shortName:"Một hai ba bốn năm",logoKey:null},{shortName:"x".repeat(33),logoKey:null},
    {shortName:"Tên\nkhác",logoKey:null},{shortName:"Tên\u202e",logoKey:null},
    {shortName:"NPP",logoKey:"https://evil.invalid/a.png"},
    {shortName:"NPP",logoKey:"../image.png"},{shortName:"NPP"},
    {shortName:"NPP",logoKey:null,origin:"https://evil.invalid"},
  ])assert.throws(()=>parseBranding(invalid),ApiError);
});
test("branding owner write, revision fence, staff and customer denial, customer reads and separate home slot",async()=>{
  const cfg=readConfig(process.env);assert.ok(cfg.url.startsWith("file:"));
  const db=createDb(cfg);
  const prefix="NPPBRANDTEST";
  const email=(k:string)=>k+"@nppbranding.example.invalid";
  const neon=new NeonAuth({baseUrl:"https://ep-example.neonauth.c-2.us-east-2.aws.neon.tech/neondb/auth",origin:"https://app.example.invalid"},async(_url,init)=>{
    const key=new Headers(init?.headers).get("cookie")?.split("=")[1]?.split(".")[0];
    if(!key||!["owner","staff","customer"].includes(key))return Response.json(null);
    return Response.json({user:{id:prefix+key,email:email(key),name:key,emailVerified:true},
      session:{userId:prefix+key,expiresAt:new Date(Date.now()+60000).toISOString()}});
  });
  const verified:(string|null|undefined)[][]=[];
  const routes=nppBrandingRoutes(db,neon,async keys=>{verified.push(keys);if(keys.some(k=>k!==null&&k!==image))throw new ApiError(400,"invalid_image");});
  const server=createApi(async()=>{},routes);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const addr=server.address();assert.ok(addr&&typeof addr!=="string");
  const root="http://127.0.0.1:"+addr.port+"/api/v1";
  const admin="/admin/settings/npp-branding",customer="/me/npp-branding";
  async function call(path:string,who?:string,method="GET",body?:object){
    const r=await fetch(root+path,{method,headers:{"X-Tando-Client":"android",
      ...(who?{Authorization:"Bearer "+who+".signed"}:{}),...(body?{"Content-Type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    assert.equal(r.headers.get("cache-control"),"no-store");
    return {status:r.status,data:await r.json()};
  }
  try{
    await createFixtureOwner(db,{data:{authSubject:prefix+"owner",email:email("owner"),role:"ADMIN"}});
    const staff=await db.user.create({data:{authSubject:prefix+"staff",email:email("staff"),role:"ADMIN"}});
    await db.adminGrant.create({data:{userId:staff.id,role:"STAFF",sessionValidAfter:new Date(0)}});
    const home=await db.homeContent.findUnique({where:{id:"home"}});
    assert.equal((await call(customer)).status,401);
    assert.deepEqual((await call(customer,"customer")).data,{revision:0,shortName:"",logoKey:null});
    const input={revision:0,shortName:"Văn phòng Phương Nam",logoKey:image};
    assert.equal((await call(admin,"staff")).status,403);
    assert.equal((await call(admin,"staff","PUT",input)).status,403);
    assert.equal((await call(admin,"customer","PUT",input)).status,403);
    assert.equal((await call(customer,"customer","PUT",input)).status,405);
    assert.equal(verified.length,0);
    assert.equal((await call(admin,"owner","PUT",{...input,logoKey:"87654321-1234-4123-8123-123456789abc.png"})).status,400);
    const saved=await call(admin,"owner","PUT",input);
    assert.equal(saved.status,200);
    assert.deepEqual(saved.data,{...input,revision:1});
    assert.deepEqual((await call(customer,"customer")).data,saved.data);
    assert.equal((await call(admin,"owner","PUT",input)).status,409);
    assert.deepEqual(await db.homeContent.findUnique({where:{id:"home"}}),home);
    const reset=await call(admin,"owner","PUT",{revision:1,shortName:"",logoKey:null});
    assert.deepEqual(reset.data,{revision:2,shortName:"",logoKey:null});
    assert.deepEqual((await call(customer,"customer")).data,reset.data);
  }finally{
    server.close();
    try{
      await db.$transaction(async tx=>{
        await tx.homeContent.deleteMany({where:{id:"npp-branding"}});
        const users=await tx.user.findMany({where:{authSubject:{in:[prefix+"owner",prefix+"staff"]}},select:{id:true}});
        const ids=users.map(user=>user.id);
        await tx.adminGrant.deleteMany({where:{userId:{in:ids}}});
        await tx.user.deleteMany({where:{id:{in:ids}}});
      });
    }finally{await db.$disconnect();}
  }
});
