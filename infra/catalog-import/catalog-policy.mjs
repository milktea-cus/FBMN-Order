// No public data path. Pin input to a single protected owner run and expiry.
export const audience=()=>"fbmn-catalog-import";
export function validPolicy(p,now=Math.floor(Date.now()/1000)){
 return !!p&&p.schema===1&&["fbmn-instance-production","fbmn-catalog-read"].includes(p.environment)&&
  p.repository?.fullName==="milktea-cus/FBMN-Order"&&p.repository?.id===1487165614&&
  p.repository?.ownerId===301684921&&p.repository?.releaseActorId===301684921&&
  /^[a-f0-9]{40}$/.test(p.sourceSha??"")&&/^[0-9]{1,20}$/.test(p.authorizedRunId??"")&&
  /^[a-f0-9]{64}$/.test(p.encodedSha256??"")&&Number.isSafeInteger(p.expiresAt)&&
  p.expiresAt>now&&p.expiresAt<=now+3600;
}
