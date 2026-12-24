const fs=require("node:fs"),path=require("node:path");
let match;
function matchRows(cache,rows){
 if(!match){
  const load=name=>{
   const source=fs.readFileSync(path.join(__dirname,"..",name),"utf8");
   // Only checked-in build plugins, never uploaded data, are executable.
   const names=[...source.matchAll(/export const (\w+)\s*=/g)].map(m=>m[1]);
   return new Function(source.replace(/export const /g,"const ")+"\nreturn {"+names.join(",")+"};")();
  };
  const core=Object.values(load("vite.performance-core.js")).find(v=>typeof v==="function");
  const safe=load("vite.safe-address-match.js").amimapSafeAddressMatchPlugin;
  const id="/src/main.jsx",source=fs.readFileSync(path.join(__dirname,"../src/main.jsx"),"utf8");
  const transformed=safe().transform(core().transform(source,id).code,id).code;
  const start=transformed.indexOf("    const normalizeAddr = (str) =>",transformed.indexOf("geoCache 매칭 —"));
  const end=transformed.indexOf("    const changed = matchedData.some",start);
  if(start<0||end<=start)throw Error("Map matcher extraction failed");
  match=new Function("geoCache","sourceData",transformed.slice(start,end)+"return matchedData;");
 }
 return match(cache,rows);
}
module.exports={matchRows};
