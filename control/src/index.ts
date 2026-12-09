import {createDb} from "./db";
import {Registry} from "./registry";
import {Connector} from "./connector";
import {AdminAuth} from "./admin-auth";
import {controlService,resolverService} from "./service";
import {checkedOrigin,secret} from "./validation";
async function main(env:NodeJS.ProcessEnv){
  if(env.NODE_ENV==="production"||env.FBMN_CONTROL_PRODUCTION_ENABLED)throw Error("Production locked");
  const role=env.FBMN_CONTROL_ROLE,port=Number(env.PORT??8080);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error("Invalid port");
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
