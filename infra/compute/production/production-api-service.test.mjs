import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyInitialApiService,verifyLiveApiService,previousControl} from './production-api-service.mjs';
const expected={id:'cps_fixture',projectId:'proj_fixture',name:'fbmn-control',region:'ap-southeast-1'};
const initial={...expected,latestDeploymentId:null,appEndpointDomain:null};
const domains=[null,undefined,'reserved.prisma.build','cps-fixture.ap-southeast-1.prisma.app','https://reserved.prisma.build','https://reserved.prisma.app/'];
const invalidDomains=['secret-fixture','',false,0,{},[],'https://evil.example','reserved.prisma.app.evil.example','https://reserved.prisma.app@evil.example','http://reserved.prisma.app','https://reserved.prisma.app:444','https://reserved.prisma.app/path','https://reserved.prisma.app?token=secret-fixture','https://reserved.prisma.app#secret-fixture','https://reserved.prisma.app\\evil.example',' reserved.prisma.app','prisma.app','-bad.prisma.app','bad-.prisma.app'];
test('no live deployment accepts absent or safely assigned provider hostname',()=>{
  for(const latestDeploymentId of [null,undefined]){
    for(const appEndpointDomain of domains){
      assert.doesNotThrow(()=>verifyInitialApiService({...initial,latestDeploymentId,appEndpointDomain},expected));
    }
  }
  assert.doesNotThrow(()=>verifyInitialApiService({...expected},expected));
});
test('observed production case reproduces the old false live-version rejection',()=>{
  const observed={...initial,appEndpointDomain:'reserved.prisma.build'};
  assert.equal(observed.latestDeploymentId==null&&observed.appEndpointDomain==null,false);
  assert.doesNotThrow(()=>verifyInitialApiService(observed,expected));
});
test('any actual live ID or malformed live state is refused regardless of domain',()=>{
  for(const appEndpointDomain of domains){
    for(const latestDeploymentId of ['cpv_live','',false,0,{},[]]){
      assert.throws(()=>verifyInitialApiService({...initial,latestDeploymentId,appEndpointDomain},expected),/unexpected_live_version/);
    }
  }
});
test('assigned hostname must remain within the existing provider-origin boundary',()=>{
  for(const appEndpointDomain of invalidDomains){
    assert.throws(()=>verifyInitialApiService({...initial,appEndpointDomain},expected),/deployment_origin_invalid/);
  }
});
test('service identity checks remain exact with fixed diagnostics',()=>{
  for(const [field,code] of [['id','service_id_mismatch'],['projectId','service_project_mismatch'],['name','service_name_mismatch'],['region','service_region_mismatch']]){
    for(const value of [undefined,null,'other-target','secret-fixture']){
      assert.throws(()=>verifyInitialApiService({...initial,[field]:value},expected),error=>error.message===code);
    }
  }
  for(const value of [null,undefined,{},false])assert.throws(()=>verifyInitialApiService(value,expected),/service_id_mismatch/);
});
test('live-state diagnostics expose classifications only, never domain values',()=>{
  const lines=[],saved=console.info;
  console.info=line=>lines.push(line);
  try{
    for(const [value,label] of [[null,'null'],[undefined,'omitted'],['secret-fixture','present'],['reserved.prisma.app','present'],['','empty'],[false,'invalid'],[{token:'secret-fixture'},'invalid']]){
      try{verifyInitialApiService({...initial,appEndpointDomain:value},expected);}catch(error){assert.equal(error.message,'deployment_origin_invalid');}
      assert.equal(lines.at(-1),'FBMN SDK live-state: '+JSON.stringify({latestDeploymentId:'null',appEndpointDomain:label}));
    }
    assert.equal(lines.length,7);
    assert.ok(lines.every(line=>!line.includes('secret-fixture')&&!line.includes('reserved.prisma.app')));
  }finally{console.info=saved;}
});

test('update requires exact predecessor id, service identity and canonical provider origin',()=>{
 const live={id:'cpv_fixture',origin:'https://control.prisma.build'};
 const app={...initial,latestDeploymentId:live.id,appEndpointDomain:'control.prisma.build'};
 verifyLiveApiService(app,expected,live);
 for(const value of [{...app,latestDeploymentId:null},{...app,latestDeploymentId:'cpv_other'},{...app,appEndpointDomain:'other.prisma.build'},{...app,appEndpointDomain:'https://control.prisma.build/path'},{...app,id:'cps_other'}])
  assert.throws(()=>verifyLiveApiService(value,expected,live));
});

test('auth-only recovery update pins the actual observed live predecessor, not retired commissioning version',()=>{
 assert.equal(previousControl.id,'cpv_rc8nfhdo25hdd7e4dgab0ghz');
 assert.equal(previousControl.sourceSha,'c365700ec2c0104454d0bd6bf106b7317b2dd642');
 assert.equal(previousControl.authEnabled,true);
 const app={...initial,latestDeploymentId:previousControl.id,appEndpointDomain:previousControl.origin};
 verifyLiveApiService(app,expected,previousControl);
 assert.throws(()=>verifyLiveApiService({...app,latestDeploymentId:'cpv_z7mi83eh0a2z2v8thvd5m50v'},expected,previousControl),/unexpected_live_version/);
});
