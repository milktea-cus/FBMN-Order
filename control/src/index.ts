import {createDb} from "./db";
import {Relay,relayService} from "./relay";
import {readFileSync} from "node:fs";
import {Registry} from "./registry";
import {Connector} from "./connector";
import {AdminAuth} from "./admin-auth";
import {controlService,resolverService} from "./service";
import {checkedOrigin,secret} from "./validation";
async function main(env:NodeJS.ProcessEnv){
  if(env.NODE_ENV==="production"||env.FBMN_CONTROL_PRODUCTION_ENABLED)throw Error("Production locked");
  const role=env.FBMN_CONTROL_ROLE,port=Number(env.PORT??8080);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid port");
  if(role==="relay"){
    if(!env.FBMN_RELAY_DB_URL?.startsWith("file:")||env.FBMN_RELAY_DB_URL===env.DATABASE_URL)throw Error("Separate local relay database required");
    const {createClient}=await import("@libsql/client");
    const db=createClient({url:env.FBMN_RELAY_DB_URL});
    const control=await db.execute("SELECT name FROM sqlite_master WHERE name='Instance'");
    if(control.rows.length)throw Error("Registry cannot store push tokens");
    await db.executeMultiple(readFileSync("relay/schema.sql","utf8"));
    const relay=new Relay(db,JSON.parse(env.FBMN_RELAY_SCOPES_JSON??"null"),Buffer.from(secret(env.FBMN_RELAY_WRAP_KEY),"base64url"),async()=>"retry");
    // Local-only runtime never calls a real Firebase project.
    const s=relayService(relay);s.listen(port,"127.0.0.1");
    process.once("SIGTERM",()=>s.close(()=>db.close()));return;
  }
  const key=secret(env.FBMN_RESOLVER_LOOKUP_KEY);
  if(role==="resolver"){
    const s=resolverService(checkedOrigin(env.FBMN_CONTROL_ORIGIN),key);
    s.listen(port,"127.0.0.1");return;
  }
  if(role!=="control"||!env.DATABASE_URL?.startsWith("file:"))throw Error("Local control database required");
  const db=createDb(env.DATABASE_URL);
  await db.instance.count();
  const admin=new AdminAuth(String(env.FBMN_CONTROL_NEON_AUTH_URL),checkedOrigin(env.FBMN_CONTROL_ORIGIN),JSON.parse(env.FBMN_CONTROL_SUPER_ADMINS_JSON??"null"));
  const registry=new Registry(db,checkedOrigin(env.FBMN_LINK_ORIGIN));
  const s=controlService(registry,new Connector(db),admin,key);
  s.listen(port,"127.0.0.1");
  const stop=()=>s.close(()=>{void db.$disconnect();});
  process.once("SIGTERM",stop);process.once("SIGINT",stop);
}
void main(process.env).catch(()=>{console.error("FBMN Control startup refused");process.exit(1);});
