import type {FirebaseAuthSession} from "./firebase-auth-rest";
import {firebaseFunctionUrl} from "./firebase-functions";
import {getFirestoreSnapshot} from "./firebase-firestore-rest";

export type ConnectedCustomerContactPatch=Partial<{
 billingContactName:string;billingEmail:string;billingPhone:string;
 accountsPayableContactName:string;accountsPayableEmail:string;
 accountsPayablePhone:string;
 onboardingPackageStatus:"Not started"|"Prepared";
}>;
export type ConnectedCustomerUpdate={
 accountId:string;customerId:string;expectedRevision:number;
 patch:ConnectedCustomerContactPatch;
};
export type ConnectedCustomerUpdateReceipt={
 accountId:string;customerId:string;revision:number;updatedAt:string;
 replayed:boolean;readbackVerified:boolean;
};

/** Non-sensitive account setup only; cannot sign forms, approve tax status,
 * change credit limits, or place financial orders.
 */
export async function saveConnectedCustomerContacts(
 session:FirebaseAuthSession,input:ConnectedCustomerUpdate,requestId:string,
):Promise<ConnectedCustomerUpdateReceipt>{
 let response:Response;
 try{
  response=await fetch(firebaseFunctionUrl("updateCustomerContacts"),{
   method:"POST",
   headers:{"content-type":"application/json",authorization:"Bearer "+session.idToken},
   body:JSON.stringify({update:input,requestId}),
  });
 }catch{
  throw new Error("Connected customer contacts unavailable. Retain the same request ID and verify source before retry.");
 }
 const data=await response.json().catch(()=>null) as
  {ok?:boolean;message?:string;accountId?:string;customerId?:string;
   revision?:number;updatedAt?:string;replayed?:boolean}|null;
 if(!response.ok||data?.ok!==true||data.accountId!==input.accountId||
  data.customerId!==input.customerId||
  !Number.isSafeInteger(data.revision)||!data.updatedAt)
  throw new Error(data?.message||"Contact save not confirmed by server.");
 let readbackVerified=false;
 try{
  const snap=await getFirestoreSnapshot<{
   items?:Array<{id?:string;contactRevision?:number;contactUpdatedBy?:string}&Record<string,unknown>>;
  }>("domains/workspace/fields/customers");
  readbackVerified=Boolean(snap.exists&&snap.data?.items?.some(row=>
   row.id===input.customerId&&row.contactRevision===data.revision&&Object.entries(input.patch).every(([key,value])=>row[key]===value)));
 }catch{
  // A server receipt is not a substitute for connected source readback.
 }
 return{accountId:input.accountId,customerId:input.customerId,
  revision:data.revision!,updatedAt:data.updatedAt,
  replayed:Boolean(data.replayed),readbackVerified};
}

export const LOCATION_CONTACT_FIELDS=["locationName","contactName","contactRole","phone","mobilePhone","fax","email"] as const;
export type LocationContactField=typeof LOCATION_CONTACT_FIELDS[number];
export type LocationContactValues=Partial<Record<LocationContactField,string>>;
export type ConnectedLocationUpdate={accountId:string;expected:LocationContactValues;patch:LocationContactValues};

/** Uses the same authenticated contact Function but a distinct location-only
 * request and audit receipt. A successful response alone is not readback. */
export async function saveConnectedLocationContacts(
 session:FirebaseAuthSession,input:ConnectedLocationUpdate,requestId:string,
):Promise<{readbackVerified:boolean}>{
 const response=await fetch(firebaseFunctionUrl("updateCustomerContacts"),{
  method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+session.idToken},
  body:JSON.stringify({locationUpdate:input,requestId}),
 });
 const result=await response.json().catch(()=>null) as {ok?:boolean;accountId?:string;eventId?:string;updatedAt?:string;message?:string}|null;
 if(!response.ok||result?.ok!==true||result.accountId!==input.accountId||!result.eventId||!result.updatedAt)
  throw new Error(result?.message??"Location contact update not confirmed. Retry the same request after checking the record.");
 try{
  const snapshot=await getFirestoreSnapshot<{items?:Array<Record<string,unknown>>}>("domains/workspace/fields/accounts");
  const account=snapshot.data?.items?.find(row=>row.id===input.accountId);
  return{readbackVerified:Boolean(snapshot.exists&&account&&Object.entries(input.patch).every(([key,value])=>account[key]===value))};
 }catch{return{readbackVerified:false};}
}
