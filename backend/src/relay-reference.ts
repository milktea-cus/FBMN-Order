// NPP storage retains a scoped installation/revision reference, never a shared
// Customer Firebase token, signing key, nonce, or Relay provider credential.
export const relayPrefix="relay/";
export function relayReference(installationId:string,revision:number):string {
  if(!/^[a-f0-9]{64}$/.test(installationId)||!Number.isSafeInteger(revision)||revision<1||revision>2147483647)
    throw Error("Invalid Customer Relay reference");
  return `${relayPrefix}${installationId}/${revision}`;
}
export function decodeRelayReference(value:string):{installationId:string;revision:number}|null {
  const match=/^relay\/([a-f0-9]{64})\/([1-9][0-9]{0,9})$/.exec(value);
  if(!match)return null;
  const revision=Number(match[2]);
  if(revision>2147483647)return null;
  return {installationId:match[1]!,revision};
}
