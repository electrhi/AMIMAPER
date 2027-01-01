// Candidate adapter: not imported by legacy UI. No direct-write fallback.
export function createWorkRpcPreview(client, enabled = false) {
  if (!enabled) throw new Error("Work RPC preview disabled");
  async function call(name, args) {
    const verified = await client.auth.getUser();
    if (verified.error || !verified.data?.user) throw new Error("Authentication required");
    const {data,error} = await client.rpc(name,args);
    if(error) throw error;
    return data;
  }
  return {
    saveStatus(file, rows, status, noCoord = false) {
      return call("amimaper_save_status", {p_file:file,p_rows:rows.map(({meter_id,address,lat,lng})=>({meter_id,address,lat:lat??null,lng:lng??null})),p_status:status,p_no_coord:noCoord});
    },
    writeMarker(file, marker) {
      return call("amimaper_marker_write",{p_file:file,p_id:marker.id,p_lat:marker.lat,p_lng:marker.lng,p_text:marker.text??""});
    },
    deleteMarker(file,id) {
      return call("amimaper_marker_delete",{p_file:file,p_id:id});
    },
    adminLocations() {
      return call("amimaper_admin_locations",{});
    }
  };
}
