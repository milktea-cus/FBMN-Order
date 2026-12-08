import {createFixtureOwner} from "./support/access-fixtures";
import assert from "node:assert/strict";
import {test} from "node:test";
import {randomUUID} from "node:crypto";
import {createDb} from "../src/db";
import {readConfig} from "../src/config";
import {enqueuePush,startPushLoop} from "../src/push-worker";

function fakeTimers(){
  let next:{delay:number;callback:()=>void}|undefined;
  return {
    schedule(delay:number,callback:()=>void){
      assert.equal(next,undefined,"only one pending worker timer");
      const timer={delay,callback};next=timer;
      return ()=>{if(next===timer)next=undefined;};
    },
    get delay(){return next?.delay;},
    async fire(){
      assert.ok(next);
      const timer=next;next=undefined;timer.callback();
      // Flush asynchronous completion and scheduling, not wall-clock time.
      await Promise.resolve();await Promise.resolve();await Promise.resolve();
    }
  };
}

test("LOT 08D worker backs off idle polls, wakes promptly and stops",async()=>{
  const timers=fakeTimers();
  let polls=0,worked=false;
  const loop=startPushLoop(async()=>{polls++;return worked;},timers.schedule);
  assert.equal(timers.delay,0);
  await timers.fire();assert.equal(timers.delay,30000);
  await timers.fire();assert.equal(timers.delay,60000);
  await timers.fire();assert.equal(timers.delay,60000);
  assert.equal(polls,3);
  loop.wake();loop.wake();assert.equal(timers.delay,250);
  worked=true;await timers.fire();assert.equal(timers.delay,15000);
  loop.stop();loop.wake();assert.equal(timers.delay,undefined);
  assert.equal(polls,4);
});

test("LOT 08D worker remembers a wake during in-flight work; errors back off",async()=>{
  const timers=fakeTimers();
  let complete:((v:boolean)=>void)|undefined,errors=0,polls=0;
  const loop=startPushLoop(async()=>{
    polls++;
    if(polls===1)return new Promise<boolean>(resolve=>{complete=resolve;});
    throw Error("synthetic");
  },timers.schedule,()=>{errors++;});
  await timers.fire();
  assert.equal(timers.delay,undefined);
  loop.wake();loop.wake();assert.equal(polls,1);
  complete!(false);await Promise.resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(timers.delay,250);
  await timers.fire();assert.equal(errors,1);assert.equal(timers.delay,30000);
  await timers.fire();assert.equal(errors,2);assert.equal(timers.delay,60000);
  loop.stop();assert.equal(timers.delay,undefined);
});

test("LOT 08D bulk outbox keeps existing delivery state and excludes read or rebound devices",async()=>{
  const config=readConfig(process.env);assert.ok(config.url.startsWith("file:"));
  const db=createDb(config),id=randomUUID(),userId="quota-"+id;
  const now=new Date(),before=new Date(now.getTime()-10000),after=new Date(now.getTime()+10000);
  try{
    await createFixtureOwner(db,{data:{id:userId,authSubject:userId,email:userId+"@example.invalid",role:"ADMIN"}});
    await db.deviceToken.createMany({data:[
      {id:id+"-d1",userId,token:id+"-token-1",channel:"ADMIN",updatedAt:before},
      {id:id+"-d2",userId,token:id+"-token-2",channel:"ADMIN",updatedAt:before},
      {id:id+"-late",userId,token:id+"-token-late",channel:"ADMIN",updatedAt:after},
      {id:id+"-inactive",userId,token:id+"-token-off",channel:"ADMIN",updatedAt:before,active:false}
    ]});
    await db.notification.createMany({data:Array.from({length:3},(_,i)=>({
      id:id+"-n"+i,userId,kind:"ORDER_NEW",title:"Synthetic",body:"Synthetic",dedupeKey:"n"+i,
      createdAt:now,...(i===2?{readAt:now}:{})
    }))});
    await db.pushDelivery.create({data:{notificationId:id+"-n0",deviceId:id+"-d1",state:"SENT",attempts:2,sentAt:now}});
    await enqueuePush(db,now);
    // Other tests may have left a backlog. Bounded discovery eventually
    // reaches our fixture; don't assert unrelated users' counts.
    for(let i=0;i<20;i++){
      if(await db.pushDelivery.count({where:{notificationId:{startsWith:id}}})===4)break;
      await enqueuePush(db,now);
    }
    const rows=await db.pushDelivery.findMany({where:{notificationId:{startsWith:id}}});
    assert.equal(rows.length,4);
    assert.ok(rows.every(row=>row.notificationId!==id+"-n2"&&[id+"-d1",id+"-d2"].includes(row.deviceId)));
    const sent=rows.find(row=>row.notificationId===id+"-n0"&&row.deviceId===id+"-d1");
    assert.equal(sent?.state,"SENT");assert.equal(sent?.attempts,2);
    const pending=rows.filter(row=>row.state==="PENDING");
    assert.equal(pending.length,3);assert.ok(pending.every(row=>row.nextAttemptAt.getTime()===now.getTime()));
    await enqueuePush(db,now);
    assert.equal(await db.pushDelivery.count({where:{notificationId:{startsWith:id}}}),4);
  }finally{
    await db.pushDelivery.deleteMany({where:{notificationId:{startsWith:id}}});
    await db.notification.deleteMany({where:{userId}});
    await db.deviceToken.deleteMany({where:{userId}});
    await db.adminGrant.deleteMany({where:{userId}});
    await db.user.deleteMany({where:{id:userId}});
    await db.$disconnect();
  }
});
