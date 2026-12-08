import {createDb} from "../../src/db";
import {readConfig} from "../../src/config";
// Only the disposable local regression database is enabled for existing fixtures.
// Production startup never calls this helper.
async function main(){
  const config=readConfig(process.env);
  if(process.env.NODE_ENV==="production"||!config.url.startsWith("file:")||config.authToken)throw Error("local test database required");
  const db=createDb(config);
  try{await db.nppAccessState.update({where:{id:"local"},data:{paused:false}});}
  finally{await db.$disconnect();}
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
