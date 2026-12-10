// Use the existing reviewed 13-migration plan, not a legacy Turso recipe.
import {readFileSync} from 'node:fs';
import {baselinePlan} from './fbmn-baseline.mjs';
export function orderPlan(sourceSha){
 const manifest=JSON.parse(readFileSync(new URL('../../config/instance.json',import.meta.url),'utf8'));
 if(manifest.instanceId!=='fbmn-order'||manifest.productionEnabled!==false||
   manifest.repository?.fullName!=='milktea-cus/FBMN-Order'||manifest.repository?.id!==1487165614||
   manifest.backend?.prismaProjectId!=='ljz0slruw02mndemnp92loz2'||
   manifest.backend?.prismaServiceId!=='cps_mzp3zeom4lzm4lze5j4c71y3'||
   manifest.backend?.tursoUrl!=='libsql://fbmn-order-milktea.aws-ap-southeast-1.turso.io'||
   !/^[a-f0-9]{40}$/.test(sourceSha??''))throw Error('Order bootstrap target mismatch');
 return {instance:'fbmn-order',sourceSha,...baselinePlan()};
}
