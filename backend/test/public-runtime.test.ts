import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync,writeFileSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {readConfig,readDatabaseUrl,readImageOrigin} from "../src/config";
import {readConnectorConfig} from "../src/control-connector";
import {readNeonConfig} from "../src/neon-auth";
import {readPublicProfile,applyPublicProfile,loadPublicRuntime} from "../src/public-runtime";

const inventory={repoId:1001,repoOwnerId:100,releaseIssue:2,repoFullName:"fixture/npp-a",repoOwnerType:"User",releaseActorId:100,
  displayName:"NPP A",prismaWorkspaceId:"workspace-fixture",prismaProjectId:"project-a",prismaServiceId:"service-a",
  apiOrigin:"https://api-a.example.com",tursoUrl:"libsql://npp-a.turso.io",databaseProjectId:"group-a",databaseId:"db-a",
  neonAuthUrl:"https://ep-npp-a.neonauth.us-east-1.aws.neon.build/neondb/auth",neonProjectId:"neon-a",
  cloudflareAccountId:"a".repeat(32),pagesProject:"npp-a",pagesOrigin:"https://npp-a.pages.dev",
  imageWorker:"img-a",imageBucket:"img-a",imageOrigin:"https://img-a.example.com",
  releaseWorker:"apk-a",releaseBucket:"apk-a",releaseOrigin:"https://apk-a.example.com",
  firebaseAdminProjectId:"firebase-a",firebaseAdminAppId:"1:100000:android:abcdef1234567890",
  adminApplicationId:"vn.fbmn.nppa",adminSignerSha256:"a".repeat(64)};
const profile={schemaVersion:1,instanceId:"npp-a",controlOrigin:"https://control.example.com",inventory};
const trusted={FBMN_CONTROL_ORIGIN:profile.controlOrigin};

test("DATABASE_URL is canonical, legacy remains compatible, divergent or empty targets fail closed",()=>{
  assert.equal(readDatabaseUrl({DATABASE_URL:"file:./a.db"}),"file:./a.db");
  assert.equal(readDatabaseUrl({TURSO_DATABASE_URL:"file:./a.db"}),"file:./a.db");
  assert.equal(readDatabaseUrl({DATABASE_URL:" file:./a.db ",TURSO_DATABASE_URL:"file:./a.db"}),"file:./a.db");
  assert.throws(()=>readDatabaseUrl({DATABASE_URL:"file:./a.db",TURSO_DATABASE_URL:"file:./b.db"}),/Conflicting/);
  assert.throws(()=>readDatabaseUrl({DATABASE_URL:"",TURSO_DATABASE_URL:"file:./a.db"}));
  assert.throws(()=>readDatabaseUrl({}));
  assert.equal(readConfig({NODE_ENV:"test",DATABASE_URL:"file:./a.db"}).url,"file:./a.db");
  assert.throws(()=>readConfig({NODE_ENV:"test",DATABASE_URL:inventory.tursoUrl}));
});

test("one profile supplies actual public targets, not production authority, build provenance or credentials",()=>{
  const input={NODE_ENV:"production",TURSO_AUTH_TOKEN:"fixture-private-token",...trusted};
  const configured=applyPublicProfile(input,profile);
  assert.equal(configured.DATABASE_URL,inventory.tursoUrl);
  assert.equal(configured.TURSO_DATABASE_URL,undefined);
  assert.equal(configured.NEON_AUTH_BASE_URL,inventory.neonAuthUrl);
  assert.equal(configured.TURSO_AUTH_TOKEN,input.TURSO_AUTH_TOKEN);
  assert.deepEqual(input,{NODE_ENV:"production",TURSO_AUTH_TOKEN:"fixture-private-token",...trusted});
  for(const key of ["FBMN_PRODUCTION_ENABLED","FBMN_BUILD_SHA","FBMN_EXPECTED_TURSO_URL","FBMN_EXPECTED_NEON_AUTH_URL",
    "FBMN_EXPECTED_AUTH_ORIGIN","FBMN_EXPECTED_IMAGE_ORIGIN","FBMN_CONTROL_WRAP_KEY","FBMN_CONTROL_ENROLLMENT_SECRET"])
    assert.equal(configured[key],undefined);
  assert.throws(()=>readConfig(configured));
  assert.throws(()=>readConnectorConfig(configured));
  const authorized={...configured,FBMN_PRODUCTION_ENABLED:"true",FBMN_EXPECTED_TURSO_URL:inventory.tursoUrl,
    FBMN_EXPECTED_NEON_AUTH_URL:inventory.neonAuthUrl,FBMN_EXPECTED_AUTH_ORIGIN:inventory.pagesOrigin,
    FBMN_EXPECTED_IMAGE_ORIGIN:inventory.imageOrigin,FBMN_BUILD_SHA:"a".repeat(40),FBMN_CONTROL_WRAP_KEY:randomBytes(32).toString("base64url")};
  assert.equal(readConfig(authorized).url,inventory.tursoUrl);
  assert.equal(readNeonConfig(authorized)?.baseUrl,inventory.neonAuthUrl);
  assert.equal(readImageOrigin(authorized),inventory.imageOrigin);
  assert.equal(readConnectorConfig(authorized)?.inventory.prismaWorkspaceId,"workspace-fixture");
  assert.throws(()=>readConfig({...authorized,FBMN_EXPECTED_TURSO_URL:"libsql://npp-b.turso.io"}));
});

test("first enrollment cannot trust a profile-supplied Control destination even with all other gates and secrets",()=>{
  const input:NodeJS.ProcessEnv={NODE_ENV:"production",FBMN_PRODUCTION_ENABLED:"true",
    DATABASE_URL:inventory.tursoUrl,TURSO_AUTH_TOKEN:"fixture-private-token",
    FBMN_EXPECTED_TURSO_URL:inventory.tursoUrl,FBMN_EXPECTED_NEON_AUTH_URL:inventory.neonAuthUrl,
    FBMN_EXPECTED_AUTH_ORIGIN:inventory.pagesOrigin,FBMN_EXPECTED_IMAGE_ORIGIN:inventory.imageOrigin,
    FBMN_BUILD_SHA:"a".repeat(40),FBMN_CONTROL_WRAP_KEY:randomBytes(32).toString("base64url"),
    FBMN_CONTROL_ENROLLMENT_SECRET:randomBytes(32).toString("base64url")};
  const wrong={...profile,controlOrigin:"https://wrong-control.example.com"};
  for(const value of [undefined,"","  ","https://other.example.com"]){
    assert.throws(()=>applyPublicProfile({...input,FBMN_CONTROL_ORIGIN:value},profile),/Invalid or conflicting/);
  }
  assert.throws(()=>applyPublicProfile(input,wrong),/Invalid or conflicting/);
  assert.throws(()=>applyPublicProfile({...input,...trusted},wrong),/Invalid or conflicting/);
  assert.equal(input.FBMN_CONTROL_ORIGIN,undefined);
  const configured=applyPublicProfile({...input,...trusted},profile);
  assert.equal(configured.FBMN_CONTROL_ORIGIN,trusted.FBMN_CONTROL_ORIGIN);
  assert.ok(readConnectorConfig(configured));
  assert.equal(applyPublicProfile({...input,FBMN_CONTROL_ORIGIN:` ${trusted.FBMN_CONTROL_ORIGIN} `},profile).FBMN_CONTROL_ORIGIN,
    trusted.FBMN_CONTROL_ORIGIN);
});

test("profiles reject secret injection and target drift instead of overriding protected configuration",()=>{
  assert.deepEqual(readPublicProfile(profile),profile);
  for(const key of ["TURSO_AUTH_TOKEN","pairingSecret","privateKey","FBMN_PRODUCTION_ENABLED"]){
    assert.throws(()=>readPublicProfile({...profile,[key]:"bad"}));
    assert.throws(()=>readPublicProfile({...profile,inventory:{...inventory,[key]:"bad"}}));
  }
  assert.throws(()=>applyPublicProfile({...trusted,DATABASE_URL:"libsql://npp-b.turso.io"},profile));
  assert.throws(()=>applyPublicProfile({...trusted,TURSO_DATABASE_URL:"libsql://npp-b.turso.io"},profile));
  assert.throws(()=>applyPublicProfile({...trusted,FBMN_INSTANCE_ID:"npp-b"},profile));
  assert.throws(()=>applyPublicProfile({FBMN_CONTROL_ORIGIN:"https://other.example.com"},profile));
  assert.throws(()=>applyPublicProfile({...trusted,FBMN_CONTROL_INVENTORY_JSON:JSON.stringify({...inventory,repoId:2000})},profile));
  const reversed=Object.fromEntries(Object.entries(inventory).reverse());
  assert.equal(applyPublicProfile({...trusted,FBMN_CONTROL_INVENTORY_JSON:JSON.stringify(reversed)},profile).FBMN_INSTANCE_ID,"npp-a");
  assert.throws(()=>readPublicProfile({...profile,controlOrigin:inventory.imageOrigin}));
  assert.throws(()=>readPublicProfile({...profile,inventory:{...inventory,repoOwnerType:"User",releaseActorId:200}}));
});

test("runtime loads a bounded regular public file only for production; local tests retain isolated databases",()=>{
  const dir=mkdtempSync(join(tmpdir(),"fbmn-public-profile-")),file=join(dir,"instance.public.json"),link=join(dir,"link.json");
  try{
    writeFileSync(file,JSON.stringify(profile));
    const local={NODE_ENV:"test",DATABASE_URL:"file:./local.db"};
    assert.deepEqual(loadPublicRuntime(local,file),local);
    const production={NODE_ENV:"production",...trusted};
    assert.throws(()=>loadPublicRuntime({NODE_ENV:"production"},file),/Invalid or conflicting/);
    assert.equal(loadPublicRuntime(production,file).DATABASE_URL,inventory.tursoUrl);
    assert.deepEqual(loadPublicRuntime({NODE_ENV:"production"},join(dir,"absent.json")),{NODE_ENV:"production"});
    symlinkSync(file,link);assert.throws(()=>loadPublicRuntime(production,link));
    writeFileSync(file," ".repeat(32769));assert.throws(()=>loadPublicRuntime(production,file));
    writeFileSync(file,JSON.stringify({...profile,credential:"private"}));assert.throws(()=>loadPublicRuntime(production,file));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
