"use client";
import {useCallback,useEffect,useState} from "react";
import {getFirestoreDocument,listFirestoreCollection,setFirestoreDocument} from "./firebase-firestore-rest";
import {useFirebaseSessionOptional} from "./firebase-session-context";
import {useWorkspace} from "./workspace-context";
export type VisibilityKind="order"|"invoice"|"payment";
type Marker={id:string;kind:VisibilityKind;recordId:string;hidden:boolean;actorUid:string;reason:string;updatedAt:string};
const collection="adminRecordVisibility";
const key=(kind:VisibilityKind,id:string)=>kind+"-"+id;
export function useAdminRecordVisibility(kind:VisibilityKind){
 const {currentUser}=useWorkspace();
 const firebase=useFirebaseSessionOptional();
 const uid=firebase?.session?.uid;
 const enabled=currentUser?.role==="Administrator"&&Boolean(uid)&&currentUser.id===uid;
 const [markers,setMarkers]=useState<Marker[]>([]);
 const [showHidden,setShowHidden]=useState(false);
 const [ready,setReady]=useState(false);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState("");
 useEffect(()=>{
  let alive=true;
  setMarkers([]);setReady(false);setShowHidden(false);setNotice("");
  if(enabled)void listFirestoreCollection<Marker>(collection).then(rows=>{
   if(alive){setMarkers(rows.filter(row=>row.kind===kind));setReady(true);}
  }).catch(()=>{if(alive)setNotice("Record visibility could not load. All records remain visible.");});
  return()=>{alive=false;};
 },[kind,enabled,uid]);
 const hidden=useCallback((id:string)=>enabled&&markers.some(row=>row.recordId===id&&row.hidden===true),[enabled,markers]);
 const visible=useCallback((id:string)=>!enabled||!ready||hidden(id)===showHidden,[enabled,ready,hidden,showHidden]);
 const change=async(id:string)=>{
  if(!enabled||!ready||!uid||busy)return;
  const next=!hidden(id);
  const reason=window.prompt((next?"Hide":"Restore")+" this record in Administrator directories only. No cancellation, deletion, inventory or accounting adjustment occurs. Enter a reason:");
  if(!reason||reason.trim().length<8||reason.trim().length>500){setNotice("Visibility unchanged. Enter a reason of 8–500 characters.");return;}
  setBusy(true);setNotice("");
  try{
   const marker:Marker={id:key(kind,id),kind,recordId:id,hidden:next,actorUid:uid,reason:reason.trim(),updatedAt:new Date().toISOString()};
   const path=collection+"/"+marker.id;
   await setFirestoreDocument(path,marker);
   const saved=await getFirestoreDocument<Marker>(path);
   if(!saved||saved.id!==marker.id||saved.hidden!==next||saved.actorUid!==uid||saved.updatedAt!==marker.updatedAt)
    throw Error("Visibility change not confirmed. Reload before retrying.");
   setMarkers(old=>[...old.filter(row=>row.id!==saved.id),saved]);
   setNotice(next?"Record hidden from the active Administrator directory. Source data is unchanged.":"Record restored to the active Administrator directory.");
  }catch(error){setNotice(error instanceof Error?error.message:"Visibility change not confirmed.");}
  finally{setBusy(false);}
 };
 return{enabled,ready,busy,notice,showHidden,setShowHidden,hidden,visible,change};
}
