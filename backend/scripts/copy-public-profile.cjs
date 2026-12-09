'use strict';
const {existsSync,lstatSync,readFileSync,writeFileSync,rmSync}=require('node:fs');
const {resolve}=require('node:path');
const {readPublicProfile}=require('../dist/src/public-runtime');
const input=resolve(__dirname,'../instance.public.json');
const output=resolve(__dirname,'../dist/instance.public.json');
try {
  if(!existsSync(input)) {
    rmSync(output,{force:true});
  } else {
    const stat=lstatSync(input);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)throw Error('invalid');
    const profile=readPublicProfile(JSON.parse(readFileSync(input,'utf8')));
    writeFileSync(output,JSON.stringify(profile)+'\n',{mode:0o644});
  }
}catch {
  rmSync(output,{force:true});
  console.error('Public instance profile validation failed; no configuration or secret value was logged');
  process.exitCode=1;
}
