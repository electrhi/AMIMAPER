// Local identity-compatibility candidate. This reserved domain is NOT a
// production account domain. A deterministic alias is not a credential.
// Never link by email, permit self-provisioning, or copy a legacy password.
export async function legacyIdPreviewEmail(identifier){
 if(typeof identifier!=="string")throw Error("Invalid login identifier");
 const id=identifier.trim(),bytes=new TextEncoder().encode(id);
 if(!id||bytes.length>64||/[\x00-\x1f\x7f]/.test(id))throw Error("Invalid login identifier");
 const digest=await crypto.subtle.digest("SHA-256",bytes);
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")+"@amimaper.example.com";
}
export async function signInWithLegacyIdPreview(client,identifier,password){
 const email=await legacyIdPreviewEmail(identifier);
 return client.auth.signInWithPassword({email,password});
}
