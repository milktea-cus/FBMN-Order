// LOT BB-01: classify only explicitly reviewed packaging families.
// Names below are generic classification rules, never production SKU/price rows.
// The production audit returns counts only. No writes or automatic activation.
const normalize=value=>String(value??"").normalize("NFD").replace(/\p{M}/gu,"").replace(/Đ/g,"D").replace(/đ/g,"d").toUpperCase().trim().replace(/\s+/g," ");
const enabled=value=>value===1||value===1n||value===true;
const zero=value=>value===0||value===0n;
const positive=value=>(typeof value==="bigint"||typeof value==="number")&&value>0;
const category=value=>/^(?:BAO BI|LY\s*(?:\/|&|VA)?\s*BAO BI)$/.test(normalize(value));

const colors=["DEN","TRANG","DO","HONG","VANG","XANH"];
const sizes=["6","8","12"];
const rules=[
  {key:"blackStraws",parent:/^(?:ONG )?HUT DEN$/,pattern:/^(?:ONG )?HUT DEN PHI (6|8|12)$/,values:sizes,unit:"BICH"},
  {key:"whiteStraws",parent:/^(?:ONG )?HUT TRANG$/,pattern:/^(?:ONG )?HUT TRANG PHI (6|8|12)$/,values:sizes,unit:"BICH"},
  {key:"blackWrappedStraws",parent:/^(?:ONG )?HUT DEN (?:BOC )?MANG$/,pattern:/^(?:ONG )?HUT DEN (?:BOC )?MANG (?:PHI )?(8|12)$/,values:["8","12"],unit:"BICH"},
  {key:"whiteWrappedStraws",parent:/^(?:ONG )?HUT TRANG (?:BOC )?MANG$/,pattern:/^(?:ONG )?HUT TRANG (?:BOC )?MANG (?:PHI )?(6|8|12)$/,values:sizes,unit:"BICH"},
  {key:"ukpCups",parent:/^LY UKP$/,pattern:/^LY (500|650|700)(?:\s*ML)? UKP$/,values:["500","650","700"],unit:"CAY"},
  {key:"longSpoons",parent:/^MUONG DAI$/,pattern:/^MUONG DAI (DEN|TRANG|DO|HONG|VANG|XANH)$/,values:colors,unit:"BICH"},
  {key:"shortSpoons",parent:/^MUONG NGAN$/,pattern:/^MUONG NGAN (DEN|TRANG|HONG|VANG|XANH)$/,values:["DEN","TRANG","HONG","VANG","XANH"],unit:"BICH"},
  {key:"doubleSpoons",parent:/^MUONG DAI DOI$/,pattern:/^MUONG DAI (DEN|TRANG) DOI$/,values:["DEN","TRANG"],unit:"BICH"},
  {key:"horizontalCupBags",parent:/^BAO LY NGANG$/,pattern:/^BAO (1|2) LY NGANG$/,values:["1","2"],unit:"KG"},
  {key:"sealingRolls",parent:/^CUON EP$/,pattern:/^CUON EP (HINH|TRONG)$/,values:["HINH","TRONG"],unit:"CUON"},
  {key:"ukpRoundCups",parent:/^LY BAU UKP$/,pattern:/^LY BAU (500|700)(?:\s*ML)? UKP$/,values:["500","700"],unit:"THUNG"},
  {key:"printedCups",parent:/^LY IN$/,pattern:/^LY IN (360|500|650|700|800)(?:\s*ML)?$|^LY (500|700)(?:\s*ML)? IN$/,values:["360","500","650","700","800"],unit:"THUNG"},
  {key:"thickPrintedCups",parent:/^LY IN DAY$/,pattern:/^LY IN (500|700)(?:\s*ML)? DAY$/,values:["500","700"],unit:"THUNG"},
];

export function classify(name) {
  const label=normalize(name);
  for(const rule of rules) {
    const match=rule.pattern.exec(label);
    if(match)return {rule,option:match[1]??match[2]};
    if(rule.parent.test(label))return {rule,option:null};
  }
  return null;
}
export function scopedRetail(groups,products,packs){
  const groupIds=new Set(groups.filter(g=>category(g.name)).map(g=>g.id));
  const cartons=new Set(packs.map(p=>p.cartonProductId));
  return products.filter(p=>groupIds.has(p.groupId)&&!cartons.has(p.id));
}
const kinds=["orderItems","carts","checkoutSnapshots","orderRevisions","homeContent"];
function referenceCounters(){return Object.fromEntries(kinds.map(k=>[k,0]));}

// References are conservatively detected by exact JSON string values. A false
// positive merely requires more investigation, never permits a destructive edit.
// Offline devices are not observable from the DB and remain an explicit unknown.
export async function readPackagingReferences(tx,ids){
  if(!ids.length)return {references:[],malformedDocuments:0};
  const input=JSON.stringify(ids);
  const references=[];
  const get=async(kind,sql)=>{
    const result=await tx.execute({sql,args:[input]});
    for(const row of result.rows)references.push({productId:row.productId,kind});
  };
  await get("orderItems","SELECT DISTINCT productId FROM order_items WHERE productId IN (SELECT value FROM json_each(?))");
  const documents=[
    ["carts","customer_carts","linesJson"],
    ["checkoutSnapshots","order_checkouts","snapshotJson"],
    ["orderRevisions","order_revisions","beforeJson"],
    ["orderRevisions","order_revisions","afterJson"],
    ["homeContent","home_content","draftJson"],
    ["homeContent","home_content","publishedJson"],
  ];
  let malformedDocuments=0;
  for(const [kind,table,column] of documents){
    // All identifiers are fixed literals above; only candidate IDs are parameters.
    const result=await tx.execute("SELECT count(*) AS n FROM "+table+" WHERE "+column+" IS NOT NULL AND NOT json_valid("+column+")");
    malformedDocuments+=Number(result.rows[0].n);
    await get(kind,"SELECT DISTINCT j.value AS productId FROM "+table+
      " AS t CROSS JOIN json_tree(CASE WHEN json_valid(t."+column+") THEN t."+column+" ELSE 'null' END) AS j"+
      " WHERE j.type='text' AND j.value IN (SELECT value FROM json_each(?))");
  }
  return {references,malformedDocuments};
}

export function analyzePackaging(groups,products,variants,packs,references=[],malformedDocuments=0){
  const groupCount=groups.filter(g=>category(g.name)).length;
  const retail=scopedRetail(groups,products,packs);
  const productsById=new Map(products.map(p=>[p.id,p]));
  const variantsByProduct=new Map();
  for(const v of variants){
    if(!variantsByProduct.has(v.productId))variantsByProduct.set(v.productId,[]);
    variantsByProduct.get(v.productId).push(v);
  }
  const packsByBase=new Map();
  for(const p of packs){
    if(!packsByBase.has(p.baseProductId))packsByBase.set(p.baseProductId,[]);
    packsByBase.get(p.baseProductId).push(p);
  }
  const refsById=new Map();
  for(const r of references){
    if(!refsById.has(r.productId))refsById.set(r.productId,new Set());
    refsById.get(r.productId).add(r.kind);
  }
  const families=Object.fromEntries(rules.map(rule=>[rule.key,{
    expectedOptions:rule.values.length,standaloneProducts:0,existingFamilyProducts:0,
    existingVariants:0,unclassifiedParentProducts:0,distinctStandaloneOptions:0,
    duplicateStandaloneOptions:0,unitMismatches:0,packLinks:0,referencedProducts:0,
    references:referenceCounters(),
  }]));
  const options=new Map(rules.map(rule=>[rule.key,new Map()]));
  const counts={categoryMatches:groupCount,retailProducts:retail.length,retailIdentities:0,
    linkedCartons:0,zeroRetailIdentities:0,activeZeroRetailIdentities:0,disabledRetailIdentities:0,
    zeroPriceCartons:0,activeZeroPriceCartons:0,zeroRetailWithPositiveActiveCarton:0,
    matchedRetailProducts:0,unmatchedRetailProducts:0,malformedDocuments,
    offlineReferencesUnknown:true};
  for(const p of retail){
    const children=variantsByProduct.get(p.id)??[];
    const links=packsByBase.get(p.id)??[];
    counts.linkedCartons+=links.length;
    for(const link of links){
      const carton=productsById.get(link.cartonProductId);
      if(carton&&zero(carton.priceVnd)){
        counts.zeroPriceCartons++;
        if(enabled(carton.active))counts.activeZeroPriceCartons++;
      }
    }
    const identities=children.length?children.map(v=>({
      variantId:v.id,price:v.priceVnd??p.priceVnd,active:enabled(p.active)&&enabled(v.active),
    })):[{variantId:null,price:p.priceVnd,active:enabled(p.active)}];
    for(const item of identities){
      counts.retailIdentities++;
      if(!item.active)counts.disabledRetailIdentities++;
      if(zero(item.price)){
        counts.zeroRetailIdentities++;
        if(item.active)counts.activeZeroRetailIdentities++;
        // Stopping a base may also stop a positive-priced carton through the
        // existing packAvailable rule. Report these separately before mutation.
        if(links.some(link=>{
          const carton=productsById.get(link.cartonProductId);
          return link.baseVariantId===item.variantId&&carton&&enabled(carton.active)&&positive(carton.priceVnd);
        }))counts.zeroRetailWithPositiveActiveCarton++;
      }
    }
    const match=classify(p.name);
    if(!match){counts.unmatchedRetailProducts++;continue;}
    counts.matchedRetailProducts++;
    const {rule,option}=match,f=families[rule.key];
    if(normalize(p.unit)!==rule.unit)f.unitMismatches++;
    f.packLinks+=links.length;
    const refs=refsById.get(p.id)??new Set();
    if(refs.size)f.referencedProducts++;
    for(const kind of kinds)if(refs.has(kind))f.references[kind]++;
    if(children.length){f.existingFamilyProducts++;f.existingVariants+=children.length;continue;}
    if(!option){f.unclassifiedParentProducts++;continue;}
    f.standaloneProducts++;
    const seen=options.get(rule.key);
    seen.set(option,(seen.get(option)??0)+1);
  }
  for(const rule of rules){
    const seen=options.get(rule.key),f=families[rule.key];
    f.distinctStandaloneOptions=seen.size;
    f.duplicateStandaloneOptions=[...seen.values()].reduce((n,v)=>n+Math.max(0,v-1),0);
  }
  return {counts,families};
}

export async function auditPackaging(tx,groups,products,variants){
  const packs=(await tx.execute("SELECT cartonProductId,baseProductId,baseVariantId,unitsPerCarton FROM product_packs")).rows;
  const ids=scopedRetail(groups,products,packs).map(p=>p.id);
  const {references,malformedDocuments}=await readPackagingReferences(tx,ids);
  return analyzePackaging(groups,products,variants,packs,references,malformedDocuments);
}
