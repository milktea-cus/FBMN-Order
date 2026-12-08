import type {Prisma,PrismaClient} from "@prisma/client";
import {readConfig} from "../../src/config";
// Legacy regression files share the same disposable database, sequentially.
// Only one explicit OWNER fixture may exist at a time. Historical actors/orders remain.
export async function createFixtureOwner(db:PrismaClient,args:{data:Prisma.UserCreateArgs["data"]}){
  const config=readConfig(process.env);
  if(process.env.NODE_ENV==="production"||!config.url.startsWith("file:")||config.authToken)throw Error("local test database required");
  return db.$transaction(async tx=>{
    await tx.adminGrant.deleteMany({where:{role:"OWNER"}});
    const user=await tx.user.create({data:args.data});
    await tx.adminGrant.create({data:{userId:user.id,role:"OWNER",ownerSlot:"OWNER",sessionValidAfter:new Date(0)}});
    return user;
  });
}
