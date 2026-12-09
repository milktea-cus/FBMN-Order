import {PrismaClient} from "@prisma/client";
import {PrismaLibSQL} from "@prisma/adapter-libsql";
export function createDb(url:string,authToken?:string){
  return new PrismaClient({adapter:new PrismaLibSQL({url,...(authToken?{authToken}:{})})});
}
