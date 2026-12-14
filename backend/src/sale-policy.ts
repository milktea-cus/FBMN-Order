import type {ProductLine} from "@prisma/client";
export const maxSalePrice=1_000_000_000_000n;
export type SaleBase={retailEnabled:boolean;unit:string;group:{line:ProductLine|null}};
export function retailAllowed(product:SaleBase,price:bigint):boolean {
  // Unclassified legacy fixtures/history retain their old semantics. Production
  // catalog must be classified by the operator before activation (LOT 05/07).
  return product.retailEnabled && product.group.line!=="NOTEBOOK" &&
    (product.group.line===null || (product.unit!=="Thùng"&&price>0n)) &&
    price>=0n&&price<=maxSalePrice;
}
export const packUnits:readonly string[]=["Thùng","Cây","Bao","Hộp"];
export function allowedPackUnit(line:ProductLine|null,unit:string){
  return line==="NOTEBOOK"?unit==="Thùng":packUnits.includes(unit);
}
export const lineLabel=(line:ProductLine|null)=>line==="NOTEBOOK"?"Tập Vở":line==="STATIONERY"?"VPP":"Chưa xác định nhóm lớn";
