"use client";

import {useState,useRef,type FormEvent} from "react";
import {useFirebaseSessionOptional} from "../../lib/firebase-session-context";
import {useRuntimeMode} from "../../lib/runtime-mode";
import {useWorkspace} from "../../lib/workspace-context";
import {LOCATION_CONTACT_FIELDS,saveConnectedLocationContacts,type LocationContactValues} from "../../lib/firebase-customer-contact";
import {momentumStorage} from "../../lib/persistence";
import type {Account} from "../../lib/types";

const labels={locationName:"Store / location name",contactName:"Primary contact",contactRole:"Contact role",phone:"Business phone",mobilePhone:"Mobile phone",fax:"Fax",email:"Business email"};

export function CrmLocationContactEditor({account}:{account:Account}){
 const {currentUser,data}=useWorkspace();
 const firebase=useFirebaseSessionOptional();
 const runtime=useRuntimeMode();
 const [saving,setSaving]=useState(false),[message,setMessage]=useState("");
 const request=useRef<{fingerprint:string;id:string}|null>(null);
 const managerOwns=Boolean(currentUser&&currentUser.role==="Sales Manager"&&
  (account.ownerId===currentUser.id||data.users.some(u=>u.id===account.ownerId&&u.role==="Sales Representative"&&u.managerId===currentUser.id&&u.team==="Sales"&&u.employmentStatus!=="Separated")));
 const canEdit=Boolean(!runtime.isDemo&&firebase?.session&&currentUser&&
  (currentUser.role==="Administrator"||managerOwns||(currentUser.role==="Sales Representative"&&account.ownerId===currentUser.id)));
 if(!canEdit||!firebase?.session)return null;
 const submit=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();if(saving)return;
  const form=new FormData(event.currentTarget);
  const expected:LocationContactValues={},patch:LocationContactValues={};
  for(const key of LOCATION_CONTACT_FIELDS){
   const value=String(form.get(key)??"").trim(),previous=String(account[key]??"").trim();
   if(value!==previous){expected[key]=previous;patch[key]=value;}
  }
  if(!Object.keys(patch).length){setMessage("No contact changes to save.");return;}
  const input={accountId:account.id,expected,patch};
  const fingerprint=JSON.stringify(input);
  if(!request.current||request.current.fingerprint!==fingerprint)request.current={fingerprint,id:crypto.randomUUID().replaceAll("-","")};
  setSaving(true);setMessage("");
  try{
   const receipt=await saveConnectedLocationContacts(firebase.session!,input,request.current.id);
   if(!receipt.readbackVerified){setMessage("Server receipt received, but source readback is not confirmed. Check the account before retrying.");return;}
   const refreshed=await momentumStorage.refreshKeys(["momentum-demo-workspace-v5","momentum-commercial-controls-v1"]);
   if(!refreshed.ok){setMessage("Contacts saved in the source, but workspace sync is incomplete. Refresh before another edit.");return;}
   request.current=null;setMessage("Location contacts saved and source-verified.");
  }catch(error){setMessage(error instanceof Error?error.message:"Location contact save unconfirmed.");}
  finally{setSaving(false);}
 };
 return <section className="prototype-panel"><h2>Edit location contacts</h2>
  <form key={JSON.stringify(LOCATION_CONTACT_FIELDS.map(key=>account[key]??""))} aria-label="Edit location contacts" onSubmit={submit}>
   <div className="prototype-columns">{LOCATION_CONTACT_FIELDS.map(key=><label key={key}>{labels[key]} <input name={key} maxLength={160} type={key==="email"?"email":key==="phone"||key==="mobilePhone"||key==="fax"?"tel":"text"} defaultValue={account[key]??""} disabled={saving}/></label>)}</div>
   <p className="prototype-note">Only this location is edited. Legal identity, address, assigned owner, financial terms and bonus evidence are not changed here.</p>
   <button type="submit" disabled={saving}>{saving?"Verifying location…":"Save location contacts"}</button>
   {message&&<p role="status">{message}</p>}
  </form>
 </section>;
}
