import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as core from "../vite.performance-core.js";
import {amimapSafeAddressMatchPlugin} from "../vite.safe-address-match.js";
const factory=Object.values(core).find(v=>typeof v==="function");
const id="/src/main.jsx";
const source=readFileSync(new URL("../src/main.jsx",import.meta.url),"utf8");
const transformed=amimapSafeAddressMatchPlugin().transform(factory().transform(source,id).code,id).code;
const start=transformed.indexOf("    const normalizeAddr = (str) =>",transformed.indexOf("geoCache 매칭 —"));
const end=transformed.indexOf("    const changed = matchedData.some",start);
assert.ok(start>=0&&end>start);
const match=new Function("geoCache","sourceData",transformed.slice(start,end)+"return matchedData;");
const row={address:"가상동 93-5",lat:36,lng:127};
assert.equal(match({"가상동 93-51":{lat:37,lng:128}},[row])[0].lat,36);
assert.equal(match({"가상동 93-52":{lat:37,lng:128}},[row])[0].lat,36);
assert.equal(match({"가상시 가상동 93-5":{lat:37,lng:128}},[row])[0].lat,37);
assert.equal(match({"가상동　93-5 번지":{lat:37,lng:128}},[row])[0].lat,37);
assert.equal(match({"가상동 93-5":{lat:"bad",lng:128}},[row])[0].lat,36);
console.log("PASS actual Vite safe address transform");

import server from "./inventory-sync.cjs";
import XLSX from "xlsx";
const wb=XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([["계기번호","주소","위도","경도"],["001",row.address,36,127]]),"test");
const bytes=XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
for(const cache of [{},{"가상동 93-51":{lat:37,lng:128}},{"가상시 가상동 93-5":{lat:37,lng:128}},{"가상동　93-5 번지":{lat:37,lng:128}},{"가상동 93-5":{lat:"bad",lng:128}}]){
 const expected=match(cache,[row])[0],actual=server.coordinates(bytes,Buffer.from(JSON.stringify(cache)))[0];
 assert.deepEqual([actual.lat,actual.lng],[expected.lat,expected.lng]);
}
console.log("PASS server and map coordinate parity");
