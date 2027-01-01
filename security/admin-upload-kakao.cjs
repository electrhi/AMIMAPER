// REVIEW ONLY: server-only Kakao Local adapter, based on deployed processor v7.
// Network disabled unless explicitly enabled; never use production customer data in tests.
const safe=v=>String(v??"").trim();
const normalize=v=>safe(v).replace(/\u3000/g," ").replace(/\s+/g," ");
const base="https://dapi.kakao.com/v2/local/";
const hints=["아파트","APT","오피스텔","빌라","맨션","주상복합","단지","상가","빌딩","타워","센터","플라자","프라자","몰","백화점","회관","마트","주유소","학교","교회","성당","사무소","정미소","농협","새마을","회사","공업사","슈퍼","식당","펜션","모텔","공장","산업","창고","의원","약국","병원","정비","카센터"];
const badGroups=new Set(["FD6","CE7"]);
class GeocoderUnavailable extends Error{
 constructor(){super("GEOCODER_UNAVAILABLE");this.code="GEOCODER_UNAVAILABLE";}
}
const fatal=e=>e?.code==="GEOCODER_UNAVAILABLE";
function queries(address){
 const v=normalize(address);return v?[...new Set([v,v.replace(/\s*번지$/g,"").trim(),v.replace(/번지/g,"").replace(/\s+/g," ").trim(),v.replace(/-0(\b|$)/g,"$1").trim(),v.replace(/\s+/g,"").trim()])].filter(Boolean):[];
}
function pickBestPlace(docs){
 let best=null,bestScore=-1000000;
 for(const d of docs){
  const name=safe(d?.place_name);if(!name)continue;
  const dist=Number.parseInt(String(d?.distance??"999999"),10),distance=Number.isFinite(dist)?dist:999999;
  const category=safe(d?.category_name),group=safe(d?.category_group_code);
  let score=Math.max(0,200-distance);
  if(hints.some(h=>name.includes(h)||category.includes(h)))score+=250;
  if(badGroups.has(group))score-=120;
  if(distance>150)score-=500;
  if(score>bestScore){bestScore=score;best={place_name:name,category_name:category,distance_m:distance,place_url:safe(d?.place_url)};}
 }
 return best;
}
function coords(doc){return !!doc?.x&&!!doc?.y&&Number.isFinite(Number(doc.x))&&Number.isFinite(Number(doc.y))&&Math.abs(Number(doc.x))<=180&&Math.abs(Number(doc.y))<=90;}
function createKakaoLookup(env,transport=fetch){
 if(env.AMIMAPER_LOCAL_KAKAO_ENABLED!=="true")return undefined;
 // Separate opt-in for outbound geocoding. Only approved synthetic input.
 if(env.AMIMAPER_LOCAL_KAKAO_TEST_DATA!=="confirmed")throw Error("KAKAO_TEST_DATA_CONFIRMATION_REQUIRED");
 const key=env.AMIMAPER_LOCAL_KAKAO_REST_API_KEY||"";
 if(!/^[A-Za-z0-9_-]{16,128}$/.test(key))throw Error("KAKAO_LOCAL_KEY_REQUIRED");
 return async address=>{
  if(typeof address!=="string"||Buffer.byteLength(address)>2048||!normalize(address))return null;
  const deadline=AbortSignal.timeout(15000);
  async function get(path,params){
   if(!["search/address.json","search/keyword.json","geo/coord2address.json"].includes(path))throw new GeocoderUnavailable();
   try{
    const u=new URL(base+path);u.search=new URLSearchParams(params).toString();
    const res=await transport(u,{method:"GET",headers:{Authorization:"KakaoAK "+key},redirect:"error",signal:AbortSignal.any([deadline,AbortSignal.timeout(5000)])});
    if(!res.ok){await res.body?.cancel();if(res.status===400)return null;throw new GeocoderUnavailable();}
    if(!res.body)throw new GeocoderUnavailable();
    const parts=[];let n=0;for await(const c of res.body){n+=c.byteLength;if(n>1024*1024)throw new GeocoderUnavailable();parts.push(Buffer.from(c));}
    const js=JSON.parse(Buffer.concat(parts,n).toString("utf8"));
    if(!Array.isArray(js?.documents))throw new GeocoderUnavailable();
    return js.documents;
   }catch{throw new GeocoderUnavailable();}
  }
  let info=null;
  const variants=queries(address);
  for(const query of variants){
   const doc=(await get("search/address.json",{query}))?.[0];
   if(coords(doc)){info={lat:String(doc.y),lng:String(doc.x),road_address:safe(doc.road_address?.address_name),building_name:safe(doc.road_address?.building_name),source:"address"};break;}
  }
  if(!info)for(const query of variants){
   const doc=(await get("search/keyword.json",{query,size:"1",sort:"accuracy"}))?.[0];
   if(coords(doc)){info={lat:String(doc.y),lng:String(doc.x),road_address:safe(doc.road_address_name),building_name:safe(doc.place_name),source:"keyword"};break;}
  }
  if(!info)return null;
  let road=info.road_address,name=info.building_name,source=info.source,placeMeta;
  if(!road||!name){
   const docs=await get("geo/coord2address.json",{x:info.lng,y:info.lat,input_coord:"WGS84"});
   if(docs===null)return null; // preserve individual-address failure semantics
   const r=docs[0]?.road_address??{};
   if(!road)road=safe(r.address_name);
   if(!name&&safe(r.building_name)){name=safe(r.building_name);source="coord2address";}
  }
  if(!name){
   const first=normalize(road||address),candidates=new Set();
   if(first)candidates.add(first);
   if(first.split(" ").length>=5)candidates.add(first.split(" ").slice(-4).join(" "));
   for(const q of variants.slice(0,3))candidates.add(q);
   for(const query of candidates){
    const docs=await get("search/keyword.json",{query,x:info.lng,y:info.lat,radius:"150",sort:"distance",size:"15"});
    const place=pickBestPlace(docs??[]);
    if(place&&place.distance_m<=120){name=safe(place.place_name);source="places";placeMeta=place;break;}
   }
  }
  return {lat:info.lat,lng:info.lng,road_address:road,building_name:name,building_source:info.source==="keyword"?(name&&source==="places"?"keyword_places":name?"keyword_coord2address":"keyword"):(name&&source==="places"?"places":name&&source==="coord2address"?"coord2address":"address"),...(placeMeta?{place_meta:placeMeta}:{})};
 };
}
module.exports={createKakaoLookup,GeocoderUnavailable,fatal,queries,pickBestPlace};
