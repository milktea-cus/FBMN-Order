import test from 'node:test';
import assert from 'node:assert/strict';
import {noLive} from './prisma-first-schema-reconcile.mjs';
const pin={serviceId:'cps_fixture'},row={id:pin.serviceId,name:'fbmn-order',region:{id:'ap-southeast-1'},latestDeploymentId:null};
test('reserved provider hostname is not a live deployment',()=>{
 for(const domain of [null,undefined,'reserved.prisma.build','https://reserved.prisma.app/'])
  assert.equal(noLive({...row,appEndpointDomain:domain},pin,row.name),true);
 for(const domain of ['','https://evil.invalid','https://reserved.prisma.build@evil.invalid','https://reserved.prisma.build/path'])
  assert.equal(noLive({...row,appEndpointDomain:domain},pin,row.name),false);
 assert.equal(noLive({...row,latestDeploymentId:'cpv_live',appEndpointDomain:null},pin,row.name),false);
 assert.equal(noLive({...row,latestDeploymentId:undefined,appEndpointDomain:null},pin,row.name),false);
 assert.equal(noLive({...row,id:'cps_other'},pin,row.name),false);
});
